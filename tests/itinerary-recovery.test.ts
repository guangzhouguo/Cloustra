import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute,queriesFor,transferFor,type Draft} from '../src/client/itinerary/service-plans';
import {recoverRoutes,routeProblem} from '../src/client/itinerary/route-recovery';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {searchKey,type TravelQuery,type TravelResponse} from '../src/shared/trip-services';

const today='2099-01-01',date='2099-01-03';
const checkedAt=new Date().toISOString();
const flight=(to:string)=>({...newLeg(to),mode:'飞机' as const,buffer:90,travel:120});
const ride=(to:string)=>({...newLeg(to),mode:'打车' as const,travel:40});
const direct={...blankPlan(date),origin:'义乌机场',people:2,legs:[{...flight('拉萨贡嘎机场'),bag:true}]};
const seed=describeRoute(direct);
function group(query:TravelQuery,price:number|null,depart='10:00',arrive='12:00'){
  return {query,checkedAt,notices:[],offers:[{date:query.date,from:query.from,to:query.to,depart,arrive,price,days:0,
    number:'AB'+depart.slice(0,2),operator:'测试',source:'同程旅行',seat:'经济舱',url:'https://m.ly.com/'}]};
}
function recover(route:Draft,market:TravelResponse={results:[]},question='从义乌去拉萨',maps=false){
  const searched=queriesFor([route],false).queries;
  return recoverRoutes([route],comparePlans([route],market),{today,searched,question,maps});
}

it('recovers a missing direct fare only after both connecting flights have fresh, reachable prices',()=>{
  const {extra,queries}=recover(seed);
  expect(queries.length).toBeGreaterThanOrEqual(2);
  expect(queries.length).toBeLessThanOrEqual(6);
  expect(new Set(queries.map(searchKey)).size).toBe(queries.length);
  expect(queries.every(q=>q.date===date&&q.people===2&&q.bag)).toBe(true);
  const [a,b]=queriesFor([extra[0]],false).queries;
  expect(a.from).toBe(direct.origin);
  expect(a.to).toBe(b.from);
  expect(b.to).toBe(direct.legs[0].to);
  const first=group(a,280);
  expect(comparePlans(extra,{results:[first]})).toEqual([]);
  expect(comparePlans(extra,{results:[first,group(b,null,'14:00','17:00')]})).toEqual([]);
  expect(comparePlans(extra,{results:[first,group(b,490,'13:59','17:00')]})).toEqual([]);
  expect(comparePlans(extra,{results:[first,{...group(b,490,'14:00','17:00'),checkedAt:'2000-01-01T00:00:00Z'}]})).toEqual([]);
  const [choice]=comparePlans(extra,{results:[first,group(b,490,'14:00','17:00')]});
  expect(tripPlan.safeParse(choice.draft).success).toBe(true);
  expect(schedulePlan(choice.draft)).toMatchObject({subtotal:1540,missing:0,warnings:[]});
  expect(direct.legs).toHaveLength(1);
});

it('reprices an over-budget group by train using the same stations without relaxing user constraints',()=>{
  const plan:TripPlan={...blankPlan(date),origin:'杭州东站',people:3,budget:340,legs:[newLeg('上海虹桥站')]};
  const route=describeRoute(plan),[q]=queriesFor([route],false).queries;
  const market={results:[group(q,150)]};
  const {extra,queries,reason}=recover(route,market,'从杭州东站到上海虹桥站，三人总预算340元');
  expect(reason).toBe('超过全程预算');
  expect(queries).toEqual([{...q,mode:'火车'}]);
  expect(comparePlans(extra,{results:[group(queries[0],120)]})).toEqual([]);
  const [choice]=comparePlans(extra,{results:[group(queries[0],90)]});
  expect(schedulePlan(choice.draft).subtotal).toBe(270);
  expect(recover(route,{results:[group(q,90)]}).queries).toEqual([]);
  expect(recover(route,market,'坐高铁去上海').extra).toEqual([]);
  expect(recover(describeRoute({...plan,preferences:{only:['高铁']}}),market).extra).toEqual([]);
});

it('respects explicit dates, stops, linked bookings, fixed times, and no-transfer rules',()=>{
  for(const text of ['必须经过重庆','从义乌机场直飞拉萨','按原路线','途经昆明','指定班次'])expect(recover(seed,undefined,text).extra).toEqual([]);
  expect(recover(describeRoute({...direct,preferences:{direct:true}})).extra).toEqual([]);
  expect(recover(describeRoute({...direct,legs:[{...direct.legs[0],at:date+'T10:30'}]})).extra).toEqual([]);
  expect(recover(describeRoute({...direct,legs:[{...direct.legs[0],entry:{id:crypto.randomUUID(),updatedAt:checkedAt}}]})).extra).toEqual([]);
  expect(recover(describeRoute({...direct,date:'2000-03-01'})).extra).toEqual([]);
});

it('changes only intermediate terminals, keeps dates and endpoints, and does not offer unmapped taxi substitutes',()=>{
  const plan:TripPlan={...blankPlan(date),origin:'成都春熙路',legs:[ride('成都天府国际机场'),flight('南京禄口国际机场'),ride('南京大学仙林校区')]};
  const route=describeRoute(plan);
  const {extra,queries}=recover(route,undefined,'从成都到南京大学仙林校区');
  expect(queries).toContainEqual(expect.objectContaining({mode:'高铁',from:'成都东站',to:'南京南站'}));
  expect(queries).toContainEqual(expect.objectContaining({mode:'飞机',from:'成都双流国际机场'}));
  for(const {draft} of extra){
    expect(draft.origin).toBe(plan.origin);
    expect(draft.legs.at(-1)?.to).toBe(plan.legs.at(-1)?.to);
    expect(draft.legs.some(l=>l.mode==='公交')).toBe(false);
  }
  const pinned=recover(route,undefined,'从成都天府机场直飞南京');
  expect(pinned.extra).toEqual([]);
  const lastMile=describeRoute({...blankPlan(date),origin:'上海站',deadline:date+'T08:35',legs:[ride('人民广场')]});
  const local=recover(lastMile,undefined,'上海站到人民广场',true);
  expect(local.reason).toBe('衔接时间不足');
  expect(local.queries).toEqual([]);
  expect(comparePlans(local.extra,{results:[]})).toEqual([]);
  const query=transferFor(local.extra[0].draft,0,'高德')!;
  const [result]=comparePlans(local.extra,{results:[],transfers:[{...query,minutes:22,fare:4,checkedAt,detail:'公交'}]});
  expect(routeProblem(result.draft)).toBeUndefined();
  expect(schedulePlan(result.draft)).toMatchObject({subtotal:4,missing:0});
});

it('remaps only inferred accommodation when adding a flight and preserves the dates of the return',()=>{
  const stay={...newLeg('拉萨市区酒店'),mode:'住宿' as const,travel:0,until:'2099-01-07T07:00',
    lodging:{checkIn:date,checkOut:'2099-01-07',city:'拉萨',rooms:1,maxNight:500}};
  const route={...describeRoute({...direct,legs:[...direct.legs,ride(stay.to),stay,ride('拉萨贡嘎机场'),flight(direct.origin)]}),autoStays:[2],flexibleCheckout:true};
  const {extra,queries}=recover(route);
  expect(extra[0].autoStays).toEqual([3]);
  expect(extra[0].draft.legs[3]).toEqual(stay);
  expect(extra[0].flexibleCheckout).toBe(true);
  const both=extra.find(r=>r.draft.legs.filter(l=>l.mode==='飞机').length===4);
  expect(both?.draft.legs[3]).toEqual(stay);
  expect(queriesFor([both!],false).queries.map(q=>q.date)).toEqual([date,date,stay.lodging.checkOut,stay.lodging.checkOut]);
  expect(queries.length).toBeLessThanOrEqual(6);
  expect(queries.every(q=>q.date===date||q.date===stay.lodging.checkOut)).toBe(true);
});
