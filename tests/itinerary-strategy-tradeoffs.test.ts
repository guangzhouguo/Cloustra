import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute,queryFor,reselectChoice,visibleStrategies,type Choice} from '../src/client/itinerary/service-plans';
import {comfortFactors} from '../src/client/itinerary/strategy-options';
import {schedulePlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer} from '../src/shared/trip-services';

const date='2099-06-12',checkedAt=new Date().toISOString();
const rail:TripPlan={...blankPlan(date),origin:'上海虹桥站',legs:[newLeg('杭州东站')]};
const plane:TripPlan={...rail,origin:'TFU',people:2,legs:[{...newLeg('NKG'),mode:'飞机',bag:true}]};
function offer(number:string,depart:string,arrive:string,price:number,details:Partial<ServiceOffer>={}):ServiceOffer{
  return {source:'同程旅行',url:'https://m.ly.com/',operator:'中国铁路',seat:'二等座',
    date,number,depart,arrive,price,days:0,from:rail.origin,to:rail.legs[0].to,...details};
}
function compare(p:TripPlan,offers:ServiceOffer[]){
  const market={results:[{query:queryFor(p,0)!,offers,notices:[],checkedAt}]};
  return comparePlans([describeRoute(p)],market);
}
const number=(c:Choice)=>c.draft.legs[0].ticket?.offer.number;
const winners=(picks:Choice[])=>Object.fromEntries(picks.flatMap(c=>c.strategies?.map(tag=>[tag,number(c)])??[]));

it('separates an early arrival, a much shorter ride and a cheaper train while respecting an arrival deadline',()=>{
  const fares=[offer('G1','08:00','09:35',120),offer('G2','10:00','11:00',110),offer('G3','14:30','16:05',80)];
  for(const pool of [fares,fares.toReversed()]){
    expect(winners(compare(rail,pool))).toEqual({'时间优先':'G1','舒适优先':'G2','价格优先':'G3'});
    expect(compare({...rail,deadline:date+'T10:00'},pool).map(number)).toEqual(['G1']);
  }
  expect(winners(compare(rail,[fares[0],offer('G4','09:30','11:00',120)]))).toEqual({'时间优先':'G1'});
});

it('uses elapsed flight time across time zones, never counting a connection as a single direct ride',()=>{
  const p={...plane,origin:'PVG',legs:[{...plane.legs[0],to:'NRT'}]};
  const fare=offer('MU101','11:00','15:30',1050,{from:'PVG',to:'NRT',seat:'经济舱',operator:'测试航空',
    fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo'});
  for(const [leg,expected] of [[fare,210],[{...fare,via:'经首尔转机'},null],[{...fare,number:'MU11+MU12'},null]] as const){
    const {draft}=compare(p,[leg])[0];
    expect(comfortFactors(draft,schedulePlan(draft)).directMinutes).toBe(expected);
  }
});

it('rejects a combined flight number on a direct-only journey even if the stop field is absent',()=>{
  const p={...plane,preferences:{direct:true}};
  const through=offer('MU11 + MU12','11:00','14:00',220,{from:'TFU',to:'NKG',seat:'经济舱',operator:'测试航空'});
  expect(compare(p,[through])).toHaveLength(0);
  expect(compare(p,[through,{...through,number:'MU123',price:440}]).map(number)).toEqual(['MU123']);
  expect(compare(plane,[through]).map(number)).toEqual(['MU11 + MU12']);
});

it('keeps a useful price-time compromise ahead of a later train with neither advantage',()=>{
  const pool=[offer('G1','08:00','09:00',120),offer('G2','08:15','09:15',110),offer('G3','11:00','12:00',80),
    offer('G4','09:00','10:00',120)];
  expect(compare(rail,pool).map(number).sort()).toEqual(['G1','G2','G3']);
});

it('retains later distinct departure windows when many same-price services leave in the first 20 minutes',()=>{
  const early=Array.from({length:22},(_,i)=>offer('G'+(100+i),'08:'+String(i).padStart(2,'0'),'09:'+String(i).padStart(2,'0'),80));
  const pool=[...early,offer('G2','10:30','11:30',80),offer('G3','13:00','14:00',80)];
  expect(compare(rail,pool).map(number)).toEqual(['G100','G2','G3']);
  expect(winners(compare(rail,pool))).toEqual({'时间优先':'G100'});
});

it('uses one complete seller quote per flight and leaves a cheaper incomplete fare available under a strict budget',()=>{
  const low=offer('MU101','11:00','14:00',460,{from:'TFU',to:'NKG',seat:'经济舱',operator:'测试航空'});
  const clear={...low,source:'飞猪',price:510,taxIncluded:true,bag:'含托运 20 公斤'};
  const partial={...low,source:'TourMind',price:470,taxIncluded:true};
  for(const sales of [[low,clear,partial],[partial,clear,low]]){
    const result=compare(plane,sales);
    expect(result).toHaveLength(1);
    expect(result[0].draft.legs[0].ticket?.offer).toEqual(clear);
    expect(schedulePlan(result[0].draft)).toMatchObject({subtotal:1020,unconfirmed:0});
    const tight=compare({...plane,budget:930},sales);
    expect(tight).toHaveLength(1);
    expect(schedulePlan(tight[0].draft)).toMatchObject({subtotal:920,unconfirmed:2});
  }
});

it('only preserves the same departure and fare terms on refresh, even when another variant now costs less',()=>{
  const prior=offer('MU101','11:00','14:00',520,{from:'TFU',to:'NKG',seat:'经济舱',operator:'测试航空',
    taxIncluded:true,bag:'含托运 20 公斤'});
  const initial=compare(plane,[prior])[0];
  const refresh=(offers:ServiceOffer[])=>reselectChoice(initial,describeRoute(plane),{
    results:[{query:queryFor(plane,0)!,offers,notices:[],checkedAt}],
  },compare(plane,offers),'综合推荐');
  const other={...prior,bag:'不含免费托运',price:440};
  expect(refresh([other])).toBeUndefined();
  expect(refresh([other,{...prior,price:570}])?.[0].draft.legs[0].ticket?.offer.price).toBe(570);
});

it('recomputes the cards after an adjustment in place, excluding expired, conflicting or forbidden options',()=>{
  const fares=[offer('G1','08:00','09:35',120),offer('G2','10:00','11:00',110),offer('G3','14:30','16:05',80)];
  const picks=compare(rail,fares).sort((a,b)=>number(b)!.localeCompare(number(a)!));
  const before=picks.map(number);
  const {draft}=picks[0];
  const old={...draft,legs:[{...draft.legs[0],ticket:{...draft.legs[0].ticket!,checkedAt:'2000-01-01T00:00:00Z'}}]};
  for(const change of [old,{...draft,budget:2},{...draft,deadline:date+'T10:30'},{...draft,preferences:{excluded:['高铁' as const]}}]){
    const options=[{...picks[0],draft:change,adjusted:true},...picks.slice(1)];
    const tags=visibleStrategies(options);
    expect(tags[0]).toEqual([]);
    expect(tags[1]).toContain('价格优先');
    expect(tags[2]).toContain('时间优先');
    expect(options.map(number)).toEqual(before);
  }
});

it('keeps a real price/time compromise beyond both crowded ends of a rail timetable',()=>{
  const pool=[...Array.from({length:12},(_,i)=>offer('G'+(100+i),'08:'+String(30+i),'09:'+String(30+i),400)),
    offer('G555','09:00','10:00',145),
    ...Array.from({length:12},(_,i)=>offer('G'+(200+i),'18:'+String(30+i),'19:'+String(30+i),100))];
  for(const fares of [pool,pool.toReversed()]){
    const list=compare(rail,fares);
    expect(list.map(number)).toContain('G555');
    expect(winners(list)).toMatchObject({'时间优先':'G100','价格优先':'G200'});
  }
});

it('prefers a confirmed seat to the same train at the same unknown-class minimum',()=>{
  const seat=offer('G100','09:00','10:00',119);
  const teaser={...seat,seat:'单人起价 · 席别待核',source:'携程火车票'};
  for(const fares of [[teaser,seat],[seat,teaser]]){
    expect(compare(rail,fares)[0].draft.legs[0].ticket?.offer.seat).toBe('二等座');
  }
});
