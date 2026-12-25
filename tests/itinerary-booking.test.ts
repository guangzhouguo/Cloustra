import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {checkoutDelta,flightCheckout,hotelCheckout,reservations} from '../src/client/itinerary/booking-options';
import {blankPlan,newLeg,possibleOrders} from '../src/client/itinerary/planning';
import type {TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,TravelQuery,TravelResponse} from '../src/shared/trip-services';
import type {HotelOffer,HotelQuery} from '../src/shared/trip-hotels';

const date='2028-03-10',checkedAt='2028-02-21T00:00:00.000Z',from='成都天府国际机场',to='南京禄口机场';
const q:TravelQuery={from,to,date,people:2,mode:'飞机',bag:false};
const params={tt:'1',dcn:'成都',acn:'南京',dcc:'CTU',acc:'NKG',dac:'TFU',aac:'NKG',dd:date,
  depDateTime:date+' 10:00',fn:'3U6911',pt:'0',dct:'1',an:'2',cn:'0',baby:'0',cabin:'0'};
const flight:ServiceOffer={from:'天府 T2',to:'禄口 T1',number:params.fn,operator:'四川航空',source:'同程旅行',date,
  depart:'10:00',arrive:'12:00',days:0,seat:'经济舱',price:710,url:'https://m.ly.com/ft/touch/book15?'+new URLSearchParams(params)};
const stay:HotelQuery={city:'南京',checkIn:date,checkOut:'2028-03-12',people:2,rooms:1,maxNight:500};
const room:HotelOffer={source:'Trip.com',name:'示例酒店（车站店）',kind:'exact',nightly:330,total:660,
  url:'https://hk.trip.com/hotels/detail/?checkin='+date+'&checkout=2028-03-12&curr=CNY&adult=2&roomquantity=1&hotelId=123'};
function journey():TripPlan{
  const {people,...lodging}=stay;
  return {...blankPlan(date),people,origin:from,legs:[
    {...newLeg(to),mode:'飞机',travel:120,at:date+'T10:00',ticket:{query:q,offer:{...flight},checkedAt}},
    {...newLeg('南京酒店'),mode:'打车',travel:50},
    {...newLeg('南京酒店'),mode:'住宿',travel:0,until:'2028-03-12T11:00',lodging,hotel:{query:stay,offer:{...room},checkedAt}},
  ]};
}
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(Date.parse(checkedAt));});
afterEach(()=>vi.useRealTimers());
it('carries the selected two-person flight and two-night room to separate platform checkouts',()=>{
  const list=reservations(journey());
  expect(list).toHaveLength(2);
  expect(list[0]).toMatchObject({index:0,reference:1420,target:{url:flight.url,direct:true}});
  expect(list[0].terms).toContain('天府 T2');
  expect(list[1]).toMatchObject({index:2,reference:660,target:{url:room.url,direct:true}});
  expect(list[1].when).toContain('2 晚');
});
it('rejects mismatched airports, city, service, time, travel day, party, duplicate fields and redirects',()=>{
  for(const [k,v] of Object.entries({dac:'CTU',dcc:'CAN',dcn:'重庆',aac:'PEK',an:'1',dd:'2028-03-11',fn:'3U6912',depDateTime:date+' 10:05',returnUrl:'https://example.org'})){
    const u=new URL(flight.url);u.searchParams.set(k,v);
    expect(flightCheckout(q,{...flight,url:u.href}),k).toBeUndefined();
  }
  for(const url of [flight.url+'&an=2',flight.url+'#evil',flight.url.replace('m.ly.com','m.ly.com.example.org')])
    expect(flightCheckout(q,{...flight,url})).toBeUndefined();
  expect(flightCheckout(q,{...flight,price:null})).toBeUndefined();
  expect(flightCheckout({...q,from:'成都天府机场T1'},flight)).toBeUndefined();
});
it('checks the hotel dates, room count and guests and rejects a forged nested link',()=>{
  for(const url of [room.url+'&hotelId=2',room.url.replace('=123','=fake'),room.url.replace('=1&','=2&'),room.url.replace('adult=2','adult=4'),room.url.replace('03-12','03-13')])
    expect(hotelCheckout(stay,{...room,url})).toBeUndefined();
  const o={...room,source:'飞猪',url:'https://router.feizhu.com/multi/webview?url='+encodeURIComponent('https://router.feizhu.com/ws/safe-id')};
  expect(hotelCheckout(stay,o)?.direct).toBe(true);
  expect(hotelCheckout(stay,{...o,url:o.url.replace('com%2Fws','com.example.org%2Fws')})).toBeUndefined();
});
it('only accepts another seller for the same flight, airports, terminals and current party',()=>{
  const plan=journey(),o=plan.legs[0].ticket!.offer;
  Object.assign(o,{source:'Google Flights',url:'https://www.google.com/travel/flights',from:'成都天府机场T2',to:'南京禄口机场T1'});
  const result={query:q,checkedAt,offers:[flight],notices:[]};
  const market:TravelResponse={results:[result]};
  expect(reservations(plan,market)[0].target?.hint).toContain('同班另一来源');
  for(const patch of [{from:'天府 T1'},{from:'双流 T2'},{arrive:'13:00'}]){
    result.offers=[{...flight,...patch}];
    expect(reservations(plan,market)[0].target?.direct).toBe(false);
  }
  result.offers=[flight];result.query={...q,people:3};
  expect(reservations(plan,market)[0].target?.direct).toBe(false);
});
it('keeps a personal progress marker across price changes only for that booking',()=>{
  const p=journey(),before=reservations(p).map(r=>r.marker);
  p.legs[0].ticket!.offer.price=850;
  expect(reservations(p).map(r=>r.marker)).toEqual(before);
  p.legs[0].ticket!.offer.number='3U6900';
  p.legs[2].hotel!.offer.name='示例酒店（南门店）';
  expect(reservations(p).every((r,i)=>r.marker&&!before.includes(r.marker)&&r.marker.length===64&&i<2)).toBe(true);
  expect(reservations(journey()).map(r=>r.marker)).not.toEqual(before);
  p.people=3;
  expect(reservations(p).every(r=>!r.marker&&!r.target?.direct)).toBe(true);
});
it('drops direct links at expiry, omits past legs and suppresses purchases for linked orders',()=>{
  const p=journey();
  vi.advanceTimersByTime(900000);
  for(const r of reservations(p)){
    expect(r.expired).toBe(true);
    expect(r.target?.direct).toBe(false);
    expect(r.reference).toBeNull();
  }
  p.legs[0].entry={id:crypto.randomUUID(),updatedAt:checkedAt};
  expect(reservations(p)[0]).toMatchObject({linked:true,target:undefined,marker:undefined});
  vi.setSystemTime(new Date('2028-03-11T05:00:00Z'));
  expect(reservations(p).every(r=>r.past&&!r.target&&!r.alternative)).toBe(true);
});
it('only pre-fills known railway stations, without leaking arbitrary place descriptions',()=>{
  const p:TripPlan={...blankPlan(date),origin:'上海虹桥站',legs:[newLeg('杭州东站')]};
  const href=new URL(reservations(p)[0].target!.url);
  expect(href.hostname).toBe('kyfw.12306.cn');
  expect(href.searchParams.get('date')).toBe(date);
  p.origin='家附近的私人接送点';
  expect(new URL(reservations(p)[0].target!.url).search).toBe('');
});

it('only reconciles positive CNY amounts, down to the cent',()=>{
  expect(checkoutDelta('９９８.５０',1010.51)).toBe(-12.01);
  expect(checkoutDelta('1010.51',1010.51)).toBe(0);
  expect(checkoutDelta('1010.52',1010.51)).toBe(.01);
  for(const value of ['','0','-1','1e4','1.001','USD 20','1234567890123456','0xFF'])expect(checkoutDelta(value,1)).toBeUndefined();
});

it('warns about possible duplicates without linking cancelled, changed, or already used bookings',()=>{
  const plan=journey();
  const ticket={id:'a',sourceId:'ctrip',title:'成都飞南京',start:date,time:'10:00',end:'',location:'',updatedAt:checkedAt,
    booking:{key:'f'.repeat(64),status:'已出票',service:flight.number,category:'机票' as const}};
  const booking={...ticket,id:'b',title:'示例酒店(车站店)',time:'',end:stay.checkOut,
    booking:{...ticket.booking,service:undefined,status:'已确认',category:'住宿' as const}};
  expect(possibleOrders(plan,0,[ticket,booking,{...ticket,time:'11:00'},{...ticket,booking:{...ticket.booking,status:'已取消'}},
    {...ticket,booking:{...ticket.booking,service:'3U6912'}}])).toEqual([ticket]);
  expect(possibleOrders(plan,2,[ticket,booking,{...booking,end:date},{...booking,title:'示例酒店(市中心店)'}])).toEqual([booking]);
  plan.legs[1].entry={id:'b',updatedAt:checkedAt};
  expect(possibleOrders(plan,2,[booking])).toEqual([]);
  expect(plan.legs[0].entry).toBeUndefined();
});
