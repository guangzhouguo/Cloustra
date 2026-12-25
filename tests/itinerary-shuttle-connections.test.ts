import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {airAlternatives,roundIntent} from '../src/client/itinerary/round-trip';
import {applyTransfers,describeRoute,fitCheckout,queriesFor,queryFor,withOffer} from '../src/client/itinerary/service-plans';
import {completeShuttles} from '../src/client/itinerary/shuttle-connections';
import {hotelQueries,setHotel} from '../src/client/itinerary/stays';
import {transferFor} from '../src/client/itinerary/transfer-plans';
import {preferenceConflict} from '../src/client/itinerary/travel-rules';
import type {HotelOffer,HotelResult} from '../src/shared/trip-hotels';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';

const today='2026-12-14',base=blankPlan(today);
const request='1月7号，从义乌市后宅街道出发去拉萨，4个人，2月15号回，住在拉萨市，一个房间日均房间价格别超过500';
const intent=roundIntent(request,today,base)!;
const routes=airAlternatives(base,intent);
const original=routes[0].draft;
const terminal='拉萨市城关区娘热路1号民航售票处';

it('splits both LXA transfers at the public bus terminal without charging for the hotel connection twice',()=>{
  for(const {draft} of routes){
    const p=completeShuttles(draft),i=p.legs.findIndex(l=>l.mode==='住宿');
    expect(p.legs).toHaveLength(draft.legs.length+2);
    expect(p.legs.slice(i-2,i+3).map(l=>l.mode)).toEqual(['机场巴士','打车','住宿','打车','机场巴士']);
    expect(p.legs[i-2]).toMatchObject({to:terminal,travel:90,buffer:40,estimate:120});
    expect(p.legs[i+2]).toMatchObject({travel:90,buffer:30,estimate:120});
    expect(p.legs[i-1].estimate).toBeNull();
    expect(p.legs[i+1].estimate).toBeNull();
    expect(schedulePlan(p).subtotal).toBe(240);
    expect(p.legs[i].lodging).toEqual({city:'拉萨',rooms:2,maxNight:500,checkIn:intent.date,checkOut:intent.back});
    expect(queriesFor([describeRoute(p)],false).queries).toEqual(queriesFor([describeRoute(draft)],false).queries);
    expect(completeShuttles(p)).toBe(p);
    expect(tripPlan.safeParse(p).success).toBe(true);
  }
});

it('routes to the selected hotel branch in both directions and updates the map endpoints when hotels change',()=>{
  const offer:HotelOffer={source:'Trip.com',name:'甲酒店',kind:'exact',nightly:200,total:15600,url:'https://hk.trip.com/hotels/'};
  const group:HotelResult={query:hotelQueries(routes)[0],offers:[offer],notices:[],checkedAt:new Date().toISOString()};
  let p=completeShuttles(original);
  const i=p.legs.findIndex(l=>l.mode==='住宿');
  for(const name of ['甲酒店','乙酒店']){
    p=setHotel(p,i,group,{...offer,name});
    expect(transferFor(p,i-2,'高德')).toMatchObject({to:terminal,mode:'机场巴士'});
    expect(transferFor(p,i-1,'高德')).toMatchObject({from:terminal,to:'拉萨'+name,taxi:true});
    expect(transferFor(p,i+1,'高德')).toMatchObject({from:'拉萨'+name,to:terminal,taxi:true,date:intent.back});
    expect(transferFor(p,i+2,'高德')).toMatchObject({from:terminal,mode:'机场巴士'});
    expect(schedulePlan(p).subtotal).toBe(15840);
    expect(tripPlan.safeParse(p).success).toBe(true);
    const transfers=[i-1,i+1].map(j=>({...transferFor(p,j,'高德')!,detail:'测试',minutes:15,fare:20}));
    const priced=applyTransfers(p,{results:[],transfers});
    expect(schedulePlan(priced).subtotal).toBe(15880);
  }
});

it('works back from a confirmed flight through the bus, taxi and buffers before moving checkout',()=>{
  const p=completeShuttles({...original,preferences:{taxiWait:10}});
  const i=p.legs.findIndex(l=>l.mode==='住宿'),j=i+3;
  const q=queryFor(p,j)!;
  const booked=withOffer(p,j,q,new Date().toISOString(),{
    date:q.date,from:q.from,to:q.to,number:'AB123',operator:'测试',seat:'经济舱',depart:'14:30',arrive:'17:30',
    price:1000,days:0,source:'同程旅行',url:'https://m.ly.com/',
  });
  const adjusted=fitCheckout(booked);
  expect(adjusted.legs[i].until).toBe(intent.back+'T09:50');
  expect(schedulePlan(adjusted).rows[j].margin).toBe(30);
  expect(tripPlan.safeParse(adjusted).success).toBe(true);
});

it('respects direction-specific restrictions and leaves an unsupported transfer explicitly unpriced',()=>{
  const p=completeShuttles({...original,preferences:{preferred:['公交'],inbound:{only:['打车','机场巴士']}}});
  const i=p.legs.findIndex(l=>l.mode==='住宿');
  expect(p.legs[i-1].mode).toBe('公交');
  expect(p.legs[i+1].mode).toBe('打车');
  expect(preferenceConflict(p)).toBeUndefined();
  const limited=completeShuttles({...original,preferences:{excluded:['打车','公交']}});
  expect(limited.legs[i-1]).toMatchObject({mode:'其他',estimate:null});
  expect(transferFor(limited,i-1,'高德')).toBeUndefined();
});

it('never rewrites saved, manually priced, booked, taxi-only or over-limit plans',()=>{
  const manual=structuredClone(original);
  manual.legs.find(l=>l.mode==='机场巴士')!.estimate=200;
  const saved=structuredClone(original);
  saved.legs[0].entry={id:crypto.randomUUID(),updatedAt:new Date().toISOString()};
  const full:TripPlan={...original,legs:[...original.legs,...Array.from({length:15-original.legs.length},()=>newLeg('额外站点'))]};
  for(const plan of [{...original,version:1},saved,manual,airAlternatives(base,{...intent,taxi:true})[0].draft,full])
    expect(completeShuttles(plan)).toBe(plan);
});
