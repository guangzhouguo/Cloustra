import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {airAlternatives,roundIntent} from '../src/client/itinerary/round-trip';
import {applyTransfers,clearIncompatible,comparePlans,describeRoute,preferenceConflict,queriesFor,queryFor,transferFor} from '../src/client/itinerary/service-plans';
import {hotelQueries} from '../src/client/itinerary/stays';
import {planContext,schedulePlan,tripPlan,type TripMode,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,TransferResult,TravelResponse} from '../src/shared/trip-services';

const date='2030-05-09',checkedAt=new Date().toISOString();
const leg=(mode:TripMode,to:string,travel=30)=>({...newLeg(to),mode,travel});
const base:TripPlan={...blankPlan(date),origin:'杭州东站',people:3,legs:[leg('打车','萧山机场'),leg('飞机','南京禄口机场',70)]};
const taxi=(plan:TripPlan,i=0):TransferResult=>({...transferFor(plan,i,'高德')!,detail:'高德估价',checkedAt,minutes:40,fare:32.1});
const flight=(number:string,depart:string,arrive:string,price:number):ServiceOffer=>({number,date,days:0,from:'萧山机场',to:'南京禄口机场',
  source:'同程旅行',operator:'测试航空',url:'https://m.ly.com/',seat:'经济舱',depart,arrive,price});
const market=(plan:TripPlan,offers:ServiceOffer[],transfers?:TransferResult[]):TravelResponse=>({
  results:[{query:queryFor(plan,1)!,offers,checkedAt,notices:[]}],transfers});

it('uses the mapped first-mile duration and independently budgeted wait before choosing a flight',()=>{
  const draft={...base,preferences:{cars:2,taxiWait:15,largeBags:4}};
  const early=flight('XY12','08:50','10:00',200),later=flight('XY16','09:45','10:55',300);
  const choices=comparePlans([describeRoute(draft)],market(draft,[early,later],[taxi(draft)]));
  expect(choices).toHaveLength(1);
  const plan=tripPlan.parse(choices[0].draft);
  expect(plan.legs[1].ticket?.offer).toEqual(later);
  expect(plan.preferences).toEqual(draft.preferences);
  expect(planContext(plan)).not.toHaveProperty('preferences');
  expect(schedulePlan(plan)).toMatchObject({mapCost:64.2,quoted:900,estimated:64.2,subtotal:964.2,changes:1});
  expect(schedulePlan(plan).rows[0]).toMatchObject({wait:15,arrive:date+'T08:55',mapped:true});
  expect(schedulePlan(draft).rows[0].arrive).toBe(date+'T08:45');
  expect(choices[0].notes.join('')).toContain('大行李');
});

it('invalidates a mapped fare when timing, vehicle count, passengers or a custom pin changes and keeps a manual override',()=>{
  const p={...base,legs:[{...base.legs[0],pickup:'杭州东站西广场',dropoff:'萧山机场 T4'}]};
  const t=taxi(p);
  expect(t).toMatchObject({from:'杭州东站西广场',to:'萧山机场 T4',taxi:true});
  const priced=applyTransfers(p,{results:[],transfers:[t]});
  for(const edit of [{people:7},{preferences:{cars:3}},{start:'08:15'},{legs:[{...priced.legs[0],dropoff:'萧山机场 T3'}]}]){
    const changed={...priced,...edit};
    expect(schedulePlan(changed).subtotal).toBe(0);
    expect(clearIncompatible(changed,priced).legs[0]).toMatchObject({estimate:null,travel:30});
  }
  const manual=clearIncompatible({...priced,legs:[{...priced.legs[0],estimate:120}]},priced);
  expect(schedulePlan(applyTransfers(manual,{results:[],transfers:[t]}))).toMatchObject({mapCost:0,estimated:120,subtotal:120});
  const expired=applyTransfers(p,{results:[],transfers:[{...t,checkedAt:new Date(Date.now()-910000).toISOString()}]});
  expect(schedulePlan(expired).missing).toBe(1);
});

it('applies independent outbound and inbound rules, and excludes violating routes without touching the original',()=>{
  const p:TripPlan={...base,origin:'南京南站',legs:[leg('高铁','合肥南站'),leg('火车','南京南站')],
    preferences:{only:['高铁','地铁'],inbound:{only:['火车']},direct:true}};
  expect(preferenceConflict(p)).toBeUndefined();
  expect(preferenceConflict({...p,preferences:{only:['高铁']}})).toContain('第 2 段');
  expect(preferenceConflict({...p,legs:[...p.legs.slice(0,1),leg('火车','武汉站')]})).toContain('第 2 段');
  expect(comparePlans([describeRoute({...base,preferences:{excluded:['打车']}})],{results:[]})).toEqual([]);
  expect(preferenceConflict({...base,preferences:{direct:true},legs:[...base.legs,leg('飞机','成都天府机场')]})).toContain('中转');
  expect(base.legs[0].mode).toBe('打车');
});

it('rejects red-eye departures, connecting services and hidden high-speed tickets when only ordinary rail is selected',()=>{
  const p:TripPlan={...base,start:'02:00',preferences:{direct:true,redEyeAvoid:true}};
  const via={...flight('AB11','07:00','09:00',70),via:'经停'};
  const overnight=flight('AB12','05:59','07:00',100);
  expect(comparePlans([describeRoute(p)],market(p,[via,overnight]))).toHaveLength(0);
  const ok=flight('AB16','06:00','08:00',200);
  const found=comparePlans([describeRoute(p)],market(p,[via,overnight,ok]));
  expect(found.map(x=>x.draft.legs[1].ticket?.offer.number)).toEqual(['AB16']);
  const rail:TripPlan={...base,legs:[base.legs[0],leg('火车','南京站')],preferences:{only:['火车']}};
  const trains=market(rail,[flight('G11','09:10','10:10',180),flight('K82','10:30','16:00',84)]);
  expect(comparePlans([describeRoute(rail)],trains)[0].draft.legs[1].ticket?.offer.number).toBe('K82');
});

it('passes local restrictions to the selected provider and ranks using real walking and transfer counts',()=>{
  const routes=['市区甲','市区乙','市区丙'].map(to=>{
    const p:TripPlan={...base,preferences:{maxWalk:500,maxTransfers:2,excluded:['公交'],preferred:['地铁']},
      legs:[leg('地铁',to)]};
    return describeRoute(p,to);
  });
  const queries=queriesFor(routes,true,18,'百度').transfers;
  expect(queries[0]).toMatchObject({maxWalk:500,maxChanges:2,avoid:['公交'],provider:'百度',strategy:'地铁优先'});
  const transfers:TransferResult[]=queries.map((t,i)=>({...t,minutes:36,fare:4,detail:'换乘地铁',modes:['地铁'],
    walkMeters:[650,120,560][i],maxWalkMeters:[330,120,560][i],changes:[0,1,1][i]}));
  const short=comparePlans(routes,{results:[],transfers},'少步行');
  expect(short.map(c=>c.option.title)).toEqual(['市区乙','市区甲']);
  expect(schedulePlan(short[0].draft)).toMatchObject({changes:1,walkMeters:120,subtotal:12});
  expect(comparePlans(routes,{results:[],transfers},'少换乘')[0].option.title).toBe('市区甲');
});

it('queries hotels as real endpoints and lets a shorter ride outweigh a higher confirmed room rate',()=>{
  const hotel={...leg('住宿','杭州市区酒店',0),lodging:{city:'杭州',rooms:1,maxNight:500,checkIn:date,checkOut:'2030-05-10'}};
  const route=describeRoute({...base,people:2,legs:[leg('打车',hotel.to),hotel]});
  const query=hotelQueries([route])[0];
  const offers=['文西酒店','河东酒店'].map((name,i)=>({name,source:'Trip.com',kind:'exact' as const,
    url:'https://hk.trip.com/hotels/',nightly:200+i*20,total:200+i*20}));
  const first:TravelResponse={results:[],hotels:[{query,offers,notices:[],checkedAt}]};
  const options=comparePlans([route],first,'费用优先',{candidates:true});
  const transfers=queriesFor(options,true).transfers.map(q=>({...q,minutes:10,detail:'估价',fare:q.to==='杭州河东酒店'?20:80}));
  expect(transfers.map(t=>t.to)).toEqual(['杭州文西酒店','杭州河东酒店']);
  const selected=comparePlans([route],{...first,transfers},'费用优先')[0].draft;
  expect(selected.legs[1].hotel?.offer.name).toBe('河东酒店');
  expect(schedulePlan(selected)).toMatchObject({mapCost:20,subtotal:240,missing:0});
});

it('resolves more than three connections before final selection, with a bounded map query budget',()=>{
  const p:TripPlan={...base,legs:[...base.legs,leg('打车','南京大学')]};
  const result=market(p,Array.from({length:5},(_,i)=>flight('CA2'+i,'09:'+i+'0','10:'+i+'0',500)));
  const options=comparePlans([describeRoute(p)],result,'费用优先',{candidates:true});
  expect(options).toHaveLength(5);
  const {transfers}=queriesFor(options,true,18,'高德');
  expect(transfers).toHaveLength(6);
  const real=transfers.map(q=>({...q,minutes:30,fare:q.time==='10:40'?10:50,detail:'估价'}));
  const chosen=comparePlans([describeRoute(p)],{...result,transfers:real},'费用优先');
  expect(chosen).toHaveLength(3);
  expect(chosen[0].draft.legs[1].ticket?.offer.number).toBe('CA24');
});

it('keeps generated return suggestions within the requested local modes even when the default route uses taxis',()=>{
  const p:TripPlan={...blankPlan(date),preferences:{direct:true,only:['飞机','机场巴士'],inbound:{only:['飞机','打车']}}};
  const intent=roundIntent('6月7日从义乌市后宅街道出发去拉萨，4人，6月15日返回',date,p)!;
  const routes=airAlternatives(p,intent);
  expect(routes.length).toBeGreaterThan(0);
  for(const route of routes){
    const {legs}=route.draft;
    expect(legs.map(l=>l.mode)).toEqual(['机场巴士','飞机','机场巴士','住宿','打车','飞机','打车']);
    expect(legs[4].estimate).toBeNull();
  }
});

it('respects a soft rail preference before tie-breaking otherwise comparable candidates',()=>{
  const p:TripPlan={...base,preferences:{preferred:['高铁']}};
  const rail={...p,legs:[p.legs[0],leg('高铁','南京南站',110)]};
  const mixed={results:[...market(p,[flight('AB21','09:00','10:10',270)]).results,
    ...market(rail,[flight('G12','09:00','10:50',288)]).results]};
  const options=comparePlans([describeRoute(p),describeRoute(rail)],mixed);
  expect(options.map(c=>c.draft.legs[1].mode)).toEqual(['高铁','飞机']);
});

it('never labels an unpriced taxi leg as the cheapest complete trip',()=>{
  const p:TripPlan={...base,legs:[leg('打车','机场')],preferences:{priority:'费用优先'}};
  const partial=describeRoute(p);
  const complete=describeRoute({...p,legs:[{...p.legs[0],to:'航站楼',estimate:50}]});
  const choices=comparePlans([partial,complete],{results:[]});
  expect(choices[0].draft.legs[0].estimate).toBe(50);
  expect(comparePlans([partial],{results:[]})[0].label).toBe('费用待核');
});
