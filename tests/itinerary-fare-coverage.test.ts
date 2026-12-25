import {afterEach,expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {compareTickets,fareComparison,fareStatus} from '../src/client/itinerary/quote-comparison';
import {queryFor} from '../src/client/itinerary/service-plans';
import {fareTerms} from '../src/server/travel/fare-terms';
import {flightSearch} from '../src/server/travel/flight-search';
import {lookupRoute} from '../src/server/travel/lookup';
import {publicPage} from '../src/server/travel/public-page';
import {withTravelSettings} from '../src/server/travel/source-context';
import {airSearchLink,tongcheng} from '../src/server/travel/tongcheng';
import {type TripPlan} from '../src/shared/trip-plan';
import {serviceOffer,type ServiceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
afterEach(()=>vi.resetAllMocks());
const date='2099-01-14',signal=new AbortController().signal;
const plan:TripPlan={...blankPlan(date),origin:'乌鲁木齐天山机场',people:4,start:'00:00',
  legs:[{...newLeg('阿勒泰雪都机场'),mode:'飞机',bag:true}]};
const q=queryFor(plan,0)!;
const base:ServiceOffer={source:'飞猪',url:'https://www.fliggy.com/',number:'CZ6841',operator:'南航',
  from:'URC',to:'AAT',date,depart:'07:30',arrive:'09:00',days:0,seat:'经济舱',price:100.11,
  taxIncluded:true,bag:'含托运 1 件 20 公斤'};
const other={...base,source:'TourMind',price:110.12};
const card=()=>{
  const params=new URLSearchParams({tt:'1',dcn:'乌鲁木齐',acn:'阿勒泰地区',dcc:'URC',acc:'AAT',dac:'URC',aac:'AAT',dd:date,
    depDateTime:date+' 07:30',fn:'CZ6841',pt:'0',dct:'1',an:'1',cn:'0',baby:'0',cabin:'0'});
  return '<a class="flight-card" href="https://m.ly.com/ft/touch/book15?'+params.toString().replaceAll('&','&amp;')+'">'+
    '<div class="flight-time-col"><span class="time">07:30</span><span class="airport">天山</span></div>'+
    '<span class="airline-tag">南航 CZ6841</span><span class="duration">1h30m</span>'+
    '<div class="flight-time-col"><span class="time">09:00</span><span class="airport">雪都</span></div>'+
    '<div class="cabin-row"><span class="cabin-name">经济舱</span><em class="price">¥570</em></div></a>';
};

it('expands mainland coverage beyond the old alias table and keeps verified short names visible in comparison',async()=>{
  expect(airSearchLink(q)).toBe('https://m.ly.com/travel/flight/URC-AAT?date='+date);
  expect(airSearchLink({...q,to:'BAV'})).toContain('/URC-BAV?');
  for(const to of ['NRT','阿勒泰（PEK）','YVR','未知机场','HKG'])expect(airSearchLink({...q,to})).toBeUndefined();
  vi.mocked(publicPage).mockResolvedValueOnce(card());
  const fares=await tongcheng(q,signal);
  expect(fares).toHaveLength(1);
  const offer=serviceOffer.parse(fares[0]);
  expect(offer).toMatchObject({price:570,number:'CZ6841',to:'AAT'});
  expect(new URL(offer.url).searchParams.get('an')).toBe('4');
  expect(fareStatus(q,offer)).toContain('同行余票待核');
  const checkedAt=new Date().toISOString();
  const groups=compareTickets(plan,0,{query:q,offers:[base,offer],checkedAt,notices:[]});
  expect(groups).toHaveLength(1);
  expect(groups[0].offers).toEqual([base,offer]);
  for(const [field,value] of [['aac=AAT','aac=CAN'],['acc=AAT','acc=CAN'],['雪都','白云'],['雪都','雪都（CAN）']]){
    vi.mocked(publicPage).mockResolvedValueOnce(card().replace(field,value));
    expect(await tongcheng(q,signal)).toEqual([]);
  }
});

it('uses just the best independent seller per eligible fare and compares integer cents for the party',()=>{
  const compare=fareComparison(q,[base,{...base,price:120},other,{...other,price:40,seat:'公务舱'},
    {...base,price:1,source:'同程旅行'},{...base,price:null,source:'仅时刻'}]);
  expect(compare).toMatchObject({sources:3,matched:2,rows:['组内最低',undefined,'比组内最低多 ¥40.04',undefined,undefined,undefined]});
  expect(compare.summary).toContain('4 人参考差额 ¥40.04');
  expect(fareComparison(q,[{...base,source:'Trip.com'},{...other,source:'Trip.com 国际站'}])).toMatchObject({sources:1,matched:0});
});

it('does not infer a discount from incomplete tax, bags, party, different services or converted rates',()=>{
  const changes:Partial<ServiceOffer>[]=[{taxIncluded:false},{taxIncluded:undefined},{bag:'含托运 1 件'},{bag:'含托运 15 公斤'},
    {seat:'经济舱起价'},{seat:'商务舱'},{policy:'单人票价'},{policy:'优惠条件待核'},{number:'CZ6843'},{via:'经停'},{date:'2099-01-15'},
    {foreign:{currency:'JPY',amount:2000,rate:0.05,asOf:date}},{historical:{seenOn:date,price:200}}];
  for(const change of changes)expect(fareComparison(q,[base,{...other,...change}]).matched).toBe(0);
  expect(fareComparison(q,[{...base,from:'URC T1'},{...other,from:'URC T2'}]).matched).toBe(0);
  expect(fareComparison({...q,bag:false},[base,{...other,bag:undefined}]).matched).toBe(2);
});

it('only compares the same rail seat type, excluding a starting fare',()=>{
  const query:TravelQuery={...q,mode:'高铁',from:'杭州东站',to:'南京南站',bag:false};
  const train={...base,from:query.from,to:query.to,source:'携程',number:'G108',operator:'中国铁路',seat:'二等座'};
  const second={...train,source:'去哪儿'};
  expect(fareComparison(query,[train,second]).rows).toEqual(['同价','同价']);
  for(const seat of ['一等座','二等座起价','席别待核'])expect(fareComparison(query,[train,{...second,seat}]).matched).toBe(0);
});

it('accepts explicit direct-flight segment terms only when they agree with fare tags',async()=>{
  expect(fareTerms(['包括所有税费','含20公斤免费托运行李'])).toEqual({taxIncluded:true,bag:'含托运 20 公斤'});
  expect(fareTerms(['免费托运行李1件（23kg）'])).toEqual({bag:'含托运 1 件 23 公斤'});
  for(const tag of ['免费托运行李2件（23kg）','含20公斤免费托运行李，限会员'])expect(fareTerms([tag])).toEqual({});
  const segment={departure_airport:{id:'URC',time:date+' 07:30'},arrival_airport:{id:'AAT',time:date+' 09:00'},
    flight_number:'CZ 6841',airline:'Airline',duration:90,travel_class:'Economy'};
  const fixture=(extensions:unknown)=>({price:530,extensions:['Taxes and fees included'],flights:[{...segment,extensions}]});
  const run=async(extensions:unknown)=>{
    vi.mocked(publicPage).mockResolvedValueOnce(JSON.stringify({search_metadata:{status:'Success'},search_parameters:{
      engine:'google_flights',currency:'CNY',outbound_date:date},best_flights:[fixture(extensions)]}));
    const [row]=await withTravelSettings({CLOUSTRA_SERPAPI_KEY:'only-mocked'},()=>flightSearch(q,signal));
    return row;
  };
  expect(await run(['1 checked bag up to 23 kg included'])).toMatchObject({taxIncluded:true,bag:'含托运 1 件 23 公斤'});
  for(const tags of [['Taxes and fees not included'],[null]])expect((await run(tags)).taxIncluded).toBeUndefined();
});

it('retains alternative prices across the day before duplicate schedules or more cabins from the first seller',async()=>{
  const primary=Array.from({length:215},(_,i)=>({...base,number:'CZ'+(1000+i),depart:i===214?'08:00':'07:30'}));
  const result=await lookupRoute(q,signal,[
    ['飞猪',async()=>[...primary,...primary.map(f=>({...f,price:103,seat:'商务舱'}))]],
    ['同程旅行',async()=>primary.map(f=>({...f,source:'同程旅行',price:null}))],
    ['TourMind',async()=>primary.map(f=>({...f,source:'TourMind',price:105}))],
  ]);
  expect(result.offers).toHaveLength(420);
  expect(result.offers.filter(o=>o.source==='TourMind')).toHaveLength(205);
  expect(result.offers.at(-1)).toMatchObject({source:'TourMind',number:'CZ1214',price:105});
});

it('confirms a rail seat only when direct train data and the visible card agree, without running scripts',async()=>{
  const {rail}=await import('../src/server/travel/rail');
  const query:TravelQuery={date:'2026-12-24',from:'南京南站',to:'上海虹桥站',mode:'高铁',people:2,bag:false};
  const directory='@a|南京南|NKH|nanjingnan|a|1|1|南京|||@b|上海虹桥|AOH|shanghaihongqiao|b|2|2|上海|||';
  const stamp=Date.parse(query.date+'T06:32:00+08:00');
  const state='window.__NUXT__=(function(a,b,c,d,l){l[0]={TrainNumber:"G18",DepartStation:"南京南",ArriveStation:"上海虹桥",'+
    'DepartTime:"06:32",ArriveTime:"08:36",TakeDays:a,IsBookable:c,IsAdjustRoute:b,IsSaleStop:b,'+
    'SeatList:[{SeatName:d,SeatNameForBooking:d,SeatPrice:104,SeatRealPrice:a,ShowSeatPrice:104,SeatBookable:c,'+
    'SeatInventory:9,SeatInventoryForAdult:a,IsHBSeat:b,BookingFee:a,TicketInsufficient:b,DiscountRate:.87}],'+
    'Price:104,ShowPrice:104,SeatName:d,TicketCount:9,DepartTimeStamp:'+stamp+',IsLocked:b};'+
    'return {state:{transferList:[],trainList:l,originTrainList:l}}}(0,false,true,"二等座",Array(1)));';
  const card='<li class="now">12-24 周四</li><li class="train-sel-box"><div class="train-sel-bd">'+
    '<div class="sel-from"><strong>06:32</strong><p>南京南</p></div>'+
    '<div class="sel-checi"><p>2时4分</p><p>G18</p></div>'+
    '<div class="sel-to"><span>08:36+0</span><p>上海虹桥</p></div>'+
    '<div class="sel-price"><span class="train-price">¥104起</span></div></div>'+
    '<ul class="sel-info"><li>二等座:9张</li></ul></li>';
  async function read(script:string){
    vi.mocked(publicPage).mockImplementation(async url=>url.includes('station_name.js')?directory:
      '<link rel="canonical" href="'+url+'">'+card+'<script>'+script+'</script>');
    return (await rail(query,signal))[0];
  }
  const offer=await read(state);
  expect(offer).toMatchObject({number:'G18',seat:'二等座',price:104});
  expect(fareComparison(query,[offer,{...offer,source:'去哪儿'}]).matched).toBe(2);
  for(const [from,to] of [['SeatPrice:104','SeatPrice:105'],['SeatRealPrice:a','SeatRealPrice:106'],['TicketCount:9','TicketCount:8'],
    ['IsHBSeat:b','IsHBSeat:c'],['SeatBookable:c','SeatBookable:b'],['G18','G19'],['二等座','一等座'],['06:32','06:33'],
    [String(stamp),String(stamp+86400000)],['Array(1)','Array(2)'],['trainList:l','trainList:d'],
    ['ShowPrice:104','ShowPrice:104,ShowPrice:104'],['SeatPrice:104','SeatPrice:(globalThis.badTrainScript=true)'],
    ['SeatInventory:9','SeatInventory:1'],['SeatInventoryForAdult:a','SeatInventoryForAdult:1']]){
    const row=await read(state.replace(from,to));
    expect(row.seat,from).toContain('起价');
    expect(fareComparison(query,[row,{...offer,source:'去哪儿'}]).matched).toBe(0);
  }
  expect((await read(state+'</script><script>'+state)).seat).toContain('起价');
  const oversized=state.replace('d,l){','d,l,e){').replace('Array(1)','Array(1),"'+ 'x'.repeat(70000)+'"')
    .replace('TrainNumber:', 'A:e,B:e,TrainNumber:');
  expect((await read(oversized)).seat).toContain('起价');
  expect(globalThis).not.toHaveProperty('badTrainScript');
});
