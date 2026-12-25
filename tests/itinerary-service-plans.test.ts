import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {applyTransfers,clearIncompatible,comparePlans,describeRoute,prepareRoute,queriesFor,queryFor,withOffer} from '../src/client/itinerary/service-plans';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,TravelResponse} from '../src/shared/trip-services';

const date='2029-05-29',origin='成都天府国际机场',to='南京禄口国际机场';
function initial():TripPlan{
  return {...blankPlan(date),people:2,origin,legs:[
    {...newLeg(to),mode:'飞机',buffer:90,bag:true,travel:150},
    {...newLeg('南京南站'),mode:'其他',buffer:10,travel:35},
    {...newLeg('南京大学仙林校区'),mode:'其他',buffer:10,travel:45},
  ]};
}
function flight(depart:string,arrive:string,price:number|null,number='CA1000'):ServiceOffer{
  return {source:'同程旅行',url:'https://m.ly.com/',number,date,operator:'测试航司',from:origin,to,depart,arrive,
    days:Number(arrive<depart),price,seat:'经济舱'};
}
function reply(offers:ServiceOffer[],plan=initial()):TravelResponse{
  return {results:[{query:queryFor(plan,0)!,offers,notices:[],checkedAt:new Date().toISOString()}]};
}
const pool=[flight('09:00','11:30',100,'CA1111'),flight('09:45','11:55',400),flight('10:30','13:00',380,'CA2000'),
  flight('13:00','15:30',390,'CA3000'),flight('22:10','00:35',200,'CA4000')];

it('ranks reachable daytime trips ahead of impossible airport and late subway connections, budgeting one through fare',()=>{
  const p=prepareRoute(initial());
  const choices=comparePlans([describeRoute(p)],reply(pool));
  expect(choices.map(c=>c.draft.legs[0].ticket?.offer.number)).toEqual(['CA1000','CA2000','CA3000']);
  const t=schedulePlan(choices[0].draft);
  expect(t).toMatchObject({arrival:date+'T14:45',missing:0,subtotal:824,reference:true});
  expect(t.rows[1]).toMatchObject({depart:date+'T12:35',cost:24});
  expect(t.rows[2].metro).toBe('included');
  expect(t.warnings).toHaveLength(0);
  const night=comparePlans([describeRoute(p)],reply([pool[4]]))[0];
  expect(schedulePlan(night.draft).warnings[0]).toContain('首末班车');
  expect(schedulePlan(night.draft).arrival).toBe('2029-05-30T03:25');
  expect(night.label).toBe('需核对');
  p.legs[1].stay=120;
  expect(schedulePlan(p).rows[1].cost).toBeNull();
});

it('prefers different viable routes and does not count resellers as different journeys',()=>{
  const p=prepareRoute(initial());
  const alt=structuredClone(p);
  alt.legs[2].mode='打车';
  const rail=structuredClone(p);
  rail.legs[0].mode='高铁';
  const market=reply([...pool,{...pool[1],source:'Google Flights',price:320}]);
  market.results.push(...reply([flight('09:40','16:10',300,'G102')],rail).results);
  const c=comparePlans([describeRoute(p,'直飞'),describeRoute(alt,'打车'),describeRoute(rail,'动车')],market);
  expect(c.map(v=>v.option.title)).toEqual(['直飞','动车','打车']);
  expect(c[0].draft.legs[0].ticket!.offer.price).toBe(320);
  expect(comparePlans([describeRoute(p)],reply([pool[1],{...pool[1],source:'Google Flights'}]))).toHaveLength(1);
});

it('never fabricates a fare or replaces a fixed departure or linked order',()=>{
  const p=prepareRoute(initial());
  p.legs[0].at=date+'T12:00';
  const c=comparePlans([describeRoute(p)],reply(pool))[0];
  expect(c.draft.legs[0].ticket).toBeUndefined();
  expect(schedulePlan(c.draft).rows[0].cost).toBeNull();
  p.legs[0].entry={id:randomUUID(),updatedAt:new Date().toISOString()};
  expect(queriesFor([describeRoute(p)],false)).toEqual({queries:[],transfers:[]});
  expect(comparePlans([describeRoute(p)],reply(pool))[0].draft.legs[0]).toEqual(p.legs[0]);
});

it('drops stale prices but preserves the selected service, clears outdated tickets after edits and rejects mismatched records',()=>{
  const p=prepareRoute(initial()),q=queryFor(p,0)!;
  const plan=withOffer(p,0,q,new Date(Date.now()-900001).toISOString(),pool[1]);
  expect(tripPlan.parse(plan).legs[0].at).toBe(date+'T09:45');
  expect(schedulePlan(plan).rows[0].cost).toBeNull();
  const moved={...plan,people:1};
  expect(tripPlan.safeParse(moved).success).toBe(false);
  for(const change of [moved,{...plan,date:'2029-05-30'},{...plan,origin:'成都双流机场'}]){
    const leg=clearIncompatible(change,plan).legs[0];
    expect(leg.ticket).toBeUndefined();
    expect(leg.at).toBe('');
    expect(leg.travel).toBeNull();
  }
});

it('applies only the exact transfer time, suppresses obsolete alternatives and recalculates later connections',()=>{
  const p=prepareRoute(initial());
  const plan=comparePlans([describeRoute(p)],reply(pool))[0].draft;
  const {transfers}=queriesFor([describeRoute(plan)],true);
  const next=applyTransfers(plan,{results:[],transfers:transfers.map(t=>({...t,detail:'公交线路',fare:4,minutes:55}))});
  expect(next.legs[1]).toMatchObject({mode:'公交',estimate:8,travel:55});
  expect(next.legs[2].mode).toBe('地铁');
  expect(schedulePlan(next).arrival).toBe(date+'T14:55');
});

it('keeps different departures when several platforms offer many fares for the fastest service',()=>{
  const p=prepareRoute(initial());
  const variants=Array.from({length:10},(_,i)=>({...pool[1],source:'平台'+i,price:300-i}));
  const choices=comparePlans([describeRoute(p)],reply([...variants,pool[2],pool[3]]));
  expect(choices.map(c=>c.draft.legs[0].ticket?.offer.number)).toEqual(['CA1000','CA2000','CA3000']);
  expect(choices[0].draft.legs[0].ticket?.offer.price).toBe(291);
});

it('retains a mid-priced connection that fits the onward departure and whole-trip budget',()=>{
  const p:TripPlan={...blankPlan(date),origin,budget:350,legs:[
    {...newLeg(to),mode:'飞机',travel:100},
    {...newLeg('南京南站'),mode:'打车',travel:30,estimate:30},
    {...newLeg('上海虹桥站'),mode:'高铁',travel:90,buffer:20},
  ]};
  const feeders=Array.from({length:8},(_,i)=>[
    flight('08:0'+i,'10:0'+i,800,'AB10'+i),flight('12:0'+i,'14:0'+i,40,'AB20'+i),
  ]).flat();
  const market=reply([...feeders,flight('10:10','12:00',220,'AB300')],p);
  const train={...flight('13:00','14:30',100,'G100'),from:'南京南站',to:'上海虹桥站'};
  market.results.push({query:queryFor(p,2)!,notices:[],checkedAt:new Date().toISOString(),offers:[train]});
  const [best]=comparePlans([describeRoute(p)],market);
  expect(best.draft.legs[0].ticket?.offer.number).toBe('AB300');
  expect(schedulePlan(best.draft)).toMatchObject({subtotal:350,missing:0,warnings:[]});
});

it('keeps the cheapest and fastest departures alongside the compromise even with different route options',()=>{
  const p:TripPlan={...blankPlan(date),origin,legs:[{...newLeg(to),mode:'飞机'}]};
  const market=reply([flight('08:00','10:00',600,'AB10'),flight('09:00','11:00',250,'AB11'),
    flight('13:00','15:00',200,'AB12')],p);
  const routes=[describeRoute(p),...(['打车','地铁'] as const).map(mode=>describeRoute({...p,legs:[...p.legs,
    {...newLeg('市中心'),mode,travel:120},
  ]}))];
  const choices=comparePlans(routes,market);
  expect(choices.map(c=>c.draft.legs[0].ticket?.offer.number)).toEqual(['AB11','AB12','AB10']);
  expect(choices.map(c=>c.label)).toEqual(['综合推荐','已知费用较低','用时较短']);
  const included=reply(market.results[0].offers.map(o=>({...o,taxIncluded:true})),p);
  expect(comparePlans(routes,included).map(c=>c.label)).toEqual(['综合推荐','总费用较低','用时较短']);
  expect(choices.every(c=>schedulePlan(c.draft).missing===0)).toBe(true);
  for(const priority of ['费用优先','时间优先'] as const){
    const sorted=comparePlans(routes,market,priority);
    expect(sorted.map(c=>c.draft.legs[0].ticket?.offer.number)).toEqual(priority==='费用优先'?['AB12','AB10','AB11']:['AB10','AB12','AB11']);
  }
});

it('keeps checkout policy on refresh and leaves known over-budget or late departures out of feasible suggestions',()=>{
  const p:TripPlan={...blankPlan(date),origin,budget:400,deadline:date+'T14:00',legs:[{...newLeg(to),mode:'飞机'}]};
  const market=reply([flight('08:00','10:00',600,'AB10'),flight('09:00','11:00',250,'AB11'),
    flight('13:00','15:00',200,'AB12')],p);
  const routes=[{...describeRoute(p),flexibleCheckout:true,autoStays:[]}];
  const choices=comparePlans(routes,market);
  expect(choices).toHaveLength(1);
  expect(choices[0]).toMatchObject({flexibleCheckout:true,autoStays:[]});
  expect(choices[0].draft.legs[0].ticket?.offer.number).toBe('AB11');
  expect(comparePlans(routes,market,'综合推荐',{candidates:true})).toHaveLength(3);
});

it('keeps incomplete onward tickets for a date recheck, then hides them when a scheduled route exists',()=>{
  const p:TripPlan={...blankPlan(date),origin,legs:[{...newLeg(to),mode:'飞机'}]};
  const routes=[describeRoute(p),describeRoute({...p,legs:[...p.legs,{...newLeg('上海虹桥机场'),mode:'飞机'}]})];
  const market=reply([pool[1]],p);
  expect(comparePlans(routes,market,'综合推荐',{candidates:true})).toHaveLength(2);
  expect(comparePlans(routes,market)).toHaveLength(1);
});

it('checks each repriced hotel before deduplication and keeps alternatives when the first hotel is rejected',()=>{
  const lodging={city:'南京',checkIn:date,checkOut:'2029-05-30',rooms:1,maxNight:500};
  const p:TripPlan={...blankPlan(date),origin,legs:[{...newLeg('南京市区酒店'),mode:'住宿',travel:0,lodging}]};
  const offers=['甲酒店','乙酒店','丙酒店'].map((name,i)=>({name,source:'Trip.com',kind:'exact' as const,
    url:'https://hk.trip.com/hotels/',nightly:200+i*10,total:200+i*10}));
  const market:TravelResponse={results:[],hotels:[{offers,query:{...lodging,people:1},checkedAt:new Date().toISOString(),notices:[]}]};
  const routes=[{...describeRoute(p,'不可用'),accept:()=>false},
    {...describeRoute(p,'可用'),accept:(plan:TripPlan)=>plan.legs[0].hotel?.offer.name==='乙酒店',autoStays:[0]}];
  const choices=comparePlans(routes,market);
  expect(choices).toHaveLength(1);
  expect(choices[0]).toMatchObject({option:{title:'可用'},autoStays:[0]});
  expect(choices[0].draft.legs[0].hotel?.offer.name).toBe('乙酒店');
  expect(comparePlans(routes,market,'综合推荐',{candidates:true})).toHaveLength(3);
});
