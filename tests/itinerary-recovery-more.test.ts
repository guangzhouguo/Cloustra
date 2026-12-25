import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute,queriesFor,transferFor,type Draft} from '../src/client/itinerary/service-plans';
import {recoverRoutes} from '../src/client/itinerary/route-recovery';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import {searchKey,type TravelQuery,type TravelResponse} from '../src/shared/trip-services';

const today='2099-02-07',date='2099-02-09';
const ride=(to:string)=>({...newLeg(to),mode:'打车' as const,travel:30});
const rail=(to:string)=>({...newLeg(to),travel:90,buffer:25});
const flight=(to:string)=>({...newLeg(to),mode:'飞机' as const,buffer:90,travel:120});
const base:TripPlan={...blankPlan(date),people:2,origin:'上海人民广场',legs:[ride('上海站'),rail('南京站'),ride('南京夫子庙')]};
function group(query:TravelQuery,price:number,depart='10:00',arrive='12:00'){
  return {query,checkedAt:new Date().toISOString(),notices:[],offers:[{date:query.date,from:query.from,to:query.to,depart,arrive,price,days:0,
    number:query.mode==='飞机'?'MU1234':query.mode==='高铁'?'G120':'K182',operator:'测试',source:'同程旅行',seat:query.mode==='飞机'?'经济舱':'二等座',url:'https://m.ly.com/'}]};
}
const queries=(route:Draft)=>queriesFor([route],false).queries;
function recover(p:TripPlan,question='上海人民广场到南京夫子庙',maps=true,results:TravelResponse['results']=[]){
  const seed=describeRoute(p);
  return recoverRoutes([seed],comparePlans([seed],{results}),{today,searched:queries(seed),question,maps});
}

it('replaces only flexible internal stations and verifies the newly timed last mile before including the option',()=>{
  const alternatives=recover(base,'上海人民广场坐高铁到南京夫子庙');
  expect(alternatives.queries.every(q=>q.mode==='高铁'&&q.people===2&&q.date===date)).toBe(true);
  const switched=alternatives.extra.find(r=>r.draft.legs[0].to==='上海虹桥站'&&r.draft.legs[1].to==='南京南站')!;
  expect(switched.draft.origin).toBe(base.origin);
  expect(switched.draft.legs.at(-1)?.to).toBe(base.legs.at(-1)?.to);
  const [q]=queries(switched),results=[group(q,100)];
  expect(comparePlans([switched],{results})).toEqual([]);
  const first=transferFor(switched.draft,0,'高德')!;
  const [mapped]=comparePlans([switched],{results},'综合推荐',{candidates:true});
  const end=transferFor(mapped.draft,2,'高德')!;
  expect(first).toMatchObject({from:base.origin,to:'上海虹桥站'});
  expect(end).toMatchObject({from:'南京南站',to:'南京夫子庙',time:'12:00'});
  const transfers=[first,end].map(t=>({...t,detail:'打车',fare:26,minutes:35,checkedAt:new Date().toISOString()}));
  expect(comparePlans([switched],{results,transfers:transfers.slice(0,1)})).toEqual([]);
  expect(comparePlans([switched],{results,transfers:[{...transfers[0],minutes:120},transfers[1]]})).toEqual([]);
  const [selected]=comparePlans([switched],{results,transfers});
  expect(tripPlan.safeParse(selected.draft).success).toBe(true);
  expect(schedulePlan(selected.draft)).toMatchObject({missing:0,subtotal:252});
});

it('may try a flight with required buffers after a missing rail price, preserving named stations, budget and hard preferences',()=>{
  const p={...base,budget:480};
  const options=recover(p);
  expect(options.queries.length).toBeLessThanOrEqual(6);
  expect(new Set(options.queries.map(searchKey)).size).toBe(options.queries.length);
  const flight=options.extra.find(r=>r.draft.legs[1].mode==='飞机')!;
  expect(flight.draft.legs[1]).toMatchObject({buffer:90,to:'南京禄口国际机场'});
  expect(flight.draft.legs[2].buffer).toBeGreaterThanOrEqual(25);
  expect(flight.draft.budget).toEqual(480);
  const named=recover(base,'从上海站出发到南京夫子庙');
  expect(named.extra.every(r=>r.draft.legs[0].to==='上海站')).toBe(true);
  for(const q of ['从上海坐高铁到南京','上海去南京，不坐飞机','上海到南京乘火车'])expect(recover(base,q).queries.some(v=>v.mode==='飞机')).toBe(false);
  expect(recover({...p,preferences:{excluded:['飞机']}}).queries.some(v=>v.mode==='飞机')).toBe(false);
  expect(recover(base,undefined,false).queries.every(q=>q.from==='上海站'&&q.to==='南京站')).toBe(true);
  const pinned={...base,legs:[{...base.legs[0],dropoff:'上海站南广场'},base.legs[1],base.legs[2]]};
  expect(recover(pinned).queries.every(q=>q.from==='上海站')).toBe(true);
});

it('skips an unnecessary rail connection if the second leg has no fare, retaining required stops and times',()=>{
  const p={...base,origin:'上海虹桥站',legs:[rail('南京南站'),rail('北京南站')]};
  const first=group(queries(describeRoute(p))[0],110);
  const options=recover(p,'上海坐高铁到北京',false,[first]);
  expect(options.queries).toEqual([expect.objectContaining({from:'上海虹桥站',to:'北京南站',mode:'高铁'})]);
  expect(recover(p,'上海经南京到北京坐高铁',false,[first]).queries).toEqual([]);
  for(const legs of [[{...p.legs[0],stay:60},p.legs[1]],[p.legs[0],{...p.legs[1],notBefore:date+'T22:30'}]])
    expect(recover({...p,legs},'上海坐高铁到北京',false,[first]).queries).toEqual([]);
});

it('changes two missing train legs together without moving return day, and keeps the successful leg if one is priced',()=>{
  const p={...base,origin:'上海虹桥站',legs:[{...rail('南京南站'),stay:40},{...rail('上海虹桥站'),notBefore:'2099-02-14T09:00'}]};
  const {extra}=recover(p,'上海到南京往返',false);
  const both=extra.find(r=>r.draft.legs.every(v=>v.mode==='火车'))!;
  const [a,b]=queries(both);
  expect([a.date,b.date]).toEqual([date,'2099-02-14']);
  expect(comparePlans([both],{results:[group(a,60)]})).toHaveLength(0);
  expect(comparePlans([both],{results:[group(a,60),group(b,90)]})).toHaveLength(1);
  const price=group(queries(describeRoute(p))[0],70);
  expect(recover(p,'上海到南京往返',false,[price]).queries).toEqual([{...b,mode:'火车'}]);
});

it('can replace a failed flight connection by another hub without removing a required visit',()=>{
  const p={...base,origin:'义乌机场',legs:[flight('重庆江北国际机场'),flight('拉萨贡嘎国际机场')]};
  const {extra}=recover(p,'从义乌到拉萨',false);
  const change=extra.find(r=>r.draft.legs[0].to==='成都天府国际机场')!;
  const [a,b]=queries(change);
  expect([a.from,a.to,b.from,b.to]).toEqual([p.origin,'成都天府国际机场','成都天府国际机场',p.legs[1].to]);
  expect(comparePlans([change],{results:[group(a,600),group(b,500,'13:59','16:00')]})).toEqual([]);
  expect(comparePlans([change],{results:[group(a,600),group(b,500,'14:00','16:00')]})).toHaveLength(1);
  for(const question of ['从义乌经重庆去拉萨','义乌飞拉萨，重庆江北换乘','义乌途经重庆到拉萨'])
    expect(recover(p,question,false).extra).toEqual([]);
});

it('bypasses only an unrequested same-city cross-station transfer and keeps intentional movement intact',()=>{
  const p={...base,origin:'上海虹桥站',legs:[rail('南京站'),ride('南京南站'),rail('北京南站')]};
  const first=group(queries(describeRoute(p))[0],110);
  const direct=(legs:TripPlan['legs'],q='上海坐高铁到北京')=>recover({...p,legs},q,false,[first]).queries;
  expect(direct(p.legs)).toEqual([expect.objectContaining({from:'上海虹桥站',to:'北京南站',mode:'高铁'})]);
  expect(direct(p.legs,'上海坐高铁到北京，在南京打车换站')).toEqual([]);
  expect(direct([p.legs[0],{...p.legs[1],stay:120},p.legs[2]])).toEqual([]);
  expect(direct([p.legs[0],ride('杭州东站'),p.legs[2]])).toEqual([]);
});

it('does not change modes or add transfers for direct-only requests, with or without structured preferences',()=>{
  const fly={...base,origin:'上海人民广场',legs:[ride('上海虹桥国际机场'),flight('南京禄口国际机场'),ride('南京夫子庙')]};
  const source=recover(fly,'我想从上海直飞南京').extra[0];
  expect(source.draft.preferences?.direct).toBe(true);
  const indirect=group(queries(source)[0],50);
  const result={...indirect,offers:indirect.offers.map(o=>({...o,via:'经停武汉'}))};
  expect(comparePlans([source],{results:[result]},'综合推荐',{candidates:true})).toEqual([]);
  for(const [plan,text] of [[fly,'我想从上海直飞南京'],[fly,'从上海去南京，不转机'],[base,'上海到南京，不换车']] as const){
    for(const options of [recover(plan,text),recover({...plan,preferences:{direct:true}})]){
      for(const {draft} of options.extra)expect(draft.legs.map(l=>l.mode)).toEqual(plan.legs.map(l=>l.mode));
    }
  }
});
