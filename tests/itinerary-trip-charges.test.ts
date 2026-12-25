import {randomUUID} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ChargeEditor} from '../src/client/itinerary/ChargeEditor';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {taxiRouteResult} from '../src/server/travel/transit-routes';
import {applyTransfers,choiceStrengths,clearIncompatible,describeRoute,queryFor,rerank,transferFor,withOffer} from '../src/client/itinerary/service-plans';
import {charges,chargeScope,setCharge} from '../src/shared/trip-charges';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer} from '../src/shared/trip-services';

const date='2099-01-03',checkedAt=new Date().toISOString();
const offer:ServiceOffer={source:'同程旅行',url:'https://m.ly.com/',operator:'测试航空',number:'AB123',seat:'经济舱',
  date,from:'TFU',to:'NKG',depart:'09:30',arrive:'12:00',days:0,price:420.15};
function flight(changes:Partial<ServiceOffer>={},bag=true){
  const seed:TripPlan={...blankPlan(date),origin:'TFU',people:4,legs:[{...newLeg('NKG'),mode:'飞机',bag}]};
  return withOffer(seed,0,queryFor(seed,0)!,checkedAt,{...offer,...changes});
}
const editor=(plan:TripPlan)=>renderToStaticMarkup(createElement(ChargeEditor,{plan,times:schedulePlan(plan),disabled:false,change:()=>{}}));
function stay():TripPlan{
  const lodging={city:'南京',rooms:2,checkIn:date,checkOut:'2099-01-06',maxNight:500};
  const hotel={query:{...lodging,people:4},checkedAt,offer:{name:'示例酒店',source:'Trip.com',kind:'exact' as const,
    nightly:490,total:2940,url:'https://hk.trip.com/hotels/'}};
  return {...blankPlan(date),people:4,budget:3000,origin:'南京站',legs:[{...newLeg('南京酒店'),mode:'住宿',travel:0,hotel,lodging}]};
}

it('仅接受精确到分的非负金额，拒绝超限和额外字段，写入无效值时保留原计划',()=>{
  const p=flight(),scope=chargeScope(p,0);
  for(const amount of [-1,0.001,0.005,10000000.01,Infinity,NaN]){
    expect(charges.safeParse({scope,tax:amount}).success).toBe(false);
    expect(setCharge(p,0,'tax',amount)).toBe(p);
  }
  expect(charges.safeParse({scope,tax:0,baggage:0.01,toll:10000000}).success).toBe(true);
  for(const invalid of [{scope:''},{scope,tax:'1.00'},{scope,toll:null},{scope,unknown:42}]){
    expect(charges.safeParse(invalid).success).toBe(false);
  }
  expect(setCharge(p,1,'tax',12)).toBe(p);
});

it('机票按人数计算，税费与托运按全员一次补录，保存再读取仍精确到分',()=>{
  const p=flight();
  expect(schedulePlan(p)).toMatchObject({subtotal:1680.6,added:0,unconfirmed:2,rows:[{extras:{due:['tax','baggage']}}]});
  const taxed=setCharge(p,0,'tax',100.1);
  const all=setCharge(taxed,0,'baggage',80.2);
  const loaded=tripPlan.parse(JSON.parse(JSON.stringify(all)));
  expect(schedulePlan(loaded)).toMatchObject({subtotal:1860.9,quoted:1680.6,estimated:0,added:180.3,unconfirmed:0,
    rows:[{baseCost:1680.6,cost:1860.9}]});
  expect(schedulePlan(setCharge(loaded,0,'tax',101.1)).subtotal).toBe(1861.9);
  expect(schedulePlan(taxed)).toMatchObject({added:100.1,unconfirmed:1});
  expect(p.legs[0].charges).toBeUndefined();
});

it('外币票价保存时字段顺序变化不会丢失税费，汇率或原价改变需要重新核对',()=>{
  const seed:TripPlan={...blankPlan(date),origin:'LHR',people:2,legs:[{...newLeg('FRA'),mode:'飞机'}]};
  const price:ServiceOffer={...offer,from:'LHR',to:'FRA',price:576,source:'Trip.com 国际站',
    url:'https://www.trip.com/flights/airport-lhr-fra/?curr=GBP',
    foreign:{amount:72,asOf:date,currency:'GBP',rate:8}};
  const query=queryFor(seed,0)!;
  const p=setCharge(withOffer(seed,0,query,checkedAt,price),0,'tax',15.2);
  const loaded=tripPlan.parse(JSON.parse(JSON.stringify(p)));
  expect(schedulePlan(loaded)).toMatchObject({estimated:1152,quoted:0,subtotal:1167.2,added:15.2,unconfirmed:0});
  const changed=withOffer(loaded,0,query,checkedAt,{...price,foreign:{currency:'GBP',amount:64,rate:9,asOf:date}});
  expect(schedulePlan(changed)).toMatchObject({subtotal:1152,added:0,unconfirmed:1});
});

it('已含税时只核托运，零元代表已含，取消补录后恢复待核',()=>{
  const p=flight({taxIncluded:true});
  expect(schedulePlan(p).rows[0].extras.due).toEqual(['baggage']);
  const included=setCharge(p,0,'baggage',0);
  expect(schedulePlan(tripPlan.parse(included))).toMatchObject({added:0,unconfirmed:0,subtotal:1680.6});
  const clear=setCharge(included,0,'baggage',undefined);
  expect(clear.legs[0].charges).toBeUndefined();
  expect(schedulePlan(clear)).toMatchObject({unconfirmed:1,subtotal:1680.6});
  expect(schedulePlan(flight({taxIncluded:true},false)).unconfirmed).toBe(0);
  const both=setCharge(setCharge(flight(),0,'tax',0),0,'baggage',30);
  expect(schedulePlan(setCharge(both,0,'tax',undefined))).toMatchObject({unconfirmed:1,added:30});
});

it('仅明确的成人托运额度免核，超额托运可按全员补录，撤销后仍保留原额度',()=>{
  const p=flight({source:'TourMind',taxIncluded:true,bag:'含托运 1 件 23 公斤'});
  expect(schedulePlan(p)).toMatchObject({unconfirmed:0,subtotal:1680.6,rows:[{extras:{includedBag:true,due:[]}}]});
  expect(editor(p)).toContain('超额托运费（选填）');
  expect(editor(p)).not.toContain('0 元</button>');
  const paid=tripPlan.parse(setCharge(p,0,'baggage',150.07));
  expect(schedulePlan(paid)).toMatchObject({subtotal:1830.67,unconfirmed:0,added:150.07});
  expect(editor(paid)).toContain('撤销确认');
  expect(schedulePlan(setCharge(paid,0,'baggage',undefined))).toMatchObject({subtotal:1680.6,unconfirmed:0,added:0});
  expect(schedulePlan(flight({bag:'含托运 20 公斤',taxIncluded:true})).unconfirmed).toBe(0);
  for(const bag of ['不含免费托运','含手提 1 件','含托运 0 件','含托运 1 件','含托运 15 公斤','含托运 20 公斤，须另购','含托运']){
    const pending=flight({bag,taxIncluded:false});
    expect(schedulePlan(pending)).toMatchObject({added:0,unconfirmed:2});
    expect(editor(pending)).toContain('票价未含全部税费');
  }
  expect(editor(flight({taxIncluded:true,bag:'不含免费托运'}))).toContain('票价不含免费托运');
});

it('更换航班、舱位、来源、票价或行李条件时旧补录失效，重新核实相同报价保留',()=>{
  const p=setCharge(setCharge(flight(),0,'tax',80),0,'baggage',60);
  const select=(changes:Partial<ServiceOffer>)=>withOffer(p,0,queryFor(p,0)!,new Date().toISOString(),{...offer,...changes});
  expect(schedulePlan(select({})).added).toBe(140);
  for(const change of [{number:'AB124'},{seat:'商务舱'},{source:'飞猪'},{price:400},{bag:'含 1 件行李'},{taxIncluded:true}]){
    const changed=select(change);
    expect(schedulePlan(changed).added).toBe(0);
    expect(clearIncompatible(changed,p).legs[0].charges).toBeUndefined();
    expect(schedulePlan(setCharge(changed,0,'baggage',15)).added).toBe(15);
  }
  for(const changed of [{...p,people:3},{...p,date:'2099-01-04'},{...p,origin:'CTU'},
    {...p,legs:[{...p.legs[0],bag:false}]},{...p,legs:[{...p.legs[0],to:'CAN'}]}]){
    const clean=clearIncompatible(changed,p);
    expect(clean.legs[0].charges).toBeUndefined();
    expect(schedulePlan(clean)).toMatchObject({subtotal:0,missing:1,added:0});
  }
});

it('手工全包报价优先，已关联订单、无价或过期机票不重复叠加补录',()=>{
  const p=setCharge(setCharge(flight(),0,'tax',80),0,'baggage',60);
  const quote={id:randomUUID(),people:4,product:'AB123 经济舱',seller:'航司',policy:'不可退改',
    base:1500,extra:40.1,baggage:30.2,checked:true,at:checkedAt};
  const manual={...p,legs:[{...p.legs[0],quotes:[quote]}]};
  expect(schedulePlan(tripPlan.parse(manual))).toMatchObject({subtotal:1570.3,quoted:1570.3,added:0,unconfirmed:0});
  const booked=clearIncompatible({...manual,legs:[{...manual.legs[0],estimate:1600,entry:{id:randomUUID(),updatedAt:checkedAt}}]},p);
  expect(setCharge(booked,0,'tax',100)).toBe(booked);
  expect(schedulePlan(booked)).toMatchObject({subtotal:1600,unconfirmed:0,added:0});
  const expired={...p,legs:[{...p.legs[0],ticket:{...p.legs[0].ticket!,checkedAt:'2000-01-01T00:00:00Z'}}]};
  for(const unavailable of [expired,setCharge(flight({price:null}),0,'tax',80)]){
    expect(schedulePlan(unavailable)).toMatchObject({subtotal:0,missing:1,unconfirmed:0,added:0});
  }
});

it('多人打车按车数估算，地图通行费待核，全车合计只补一次，手填费用和失效地图不叠加',()=>{
  const p:TripPlan={...blankPlan(date),people:5,origin:'华阳',legs:[{...newLeg('天府机场'),mode:'打车'}]};
  const ride={...transferFor(p,0,'高德')!,fare:105.55,toll:15,minutes:55,detail:'地图估算',checkedAt};
  const mapped=applyTransfers(p,{results:[],transfers:[ride]});
  expect(mapped.legs[0].transfer).toMatchObject({vehicles:2,toll:15,amount:211.1});
  expect(schedulePlan(mapped)).toMatchObject({subtotal:211.1,added:0,unconfirmed:1,rows:[{extras:{due:['toll']}}]});
  const paid=setCharge(mapped,0,'toll',30);
  expect(schedulePlan(tripPlan.parse(paid))).toMatchObject({mapCost:211.1,estimated:211.1,subtotal:241.1,added:30,unconfirmed:0});
  expect(schedulePlan(setCharge(paid,0,'toll',0))).toMatchObject({subtotal:211.1,added:0,unconfirmed:0});
  const changed=applyTransfers(paid,{results:[],transfers:[{...ride,toll:18}]});
  expect(schedulePlan(changed)).toMatchObject({added:0,unconfirmed:1});
  expect(schedulePlan({...paid,start:'09:00'})).toMatchObject({subtotal:0,missing:1,added:0,unconfirmed:0});
  const manual={...paid,legs:[{...paid.legs[0],estimate:200}]};
  expect(schedulePlan(manual)).toMatchObject({subtotal:200,mapCost:0,added:0,unconfirmed:0});
});

it.each(['高德','百度'] as const)('%s 的明确零通行费与未返回分开，只有正数提供按车数另计选项',provider=>{
  const p:TripPlan={...blankPlan(date),people:5,origin:'华阳',legs:[{...newLeg('天府机场'),mode:'打车'}]};
  const mapped=(amount:unknown)=>{
    const raw=provider==='高德'?{taxi_cost:'120',paths:[{duration:'600',tolls:amount}]}:{routes:[{duration:600,taxi_fee:120,toll:amount}]};
    const ride=taxiRouteResult(transferFor(p,0,provider)!,provider,raw)!;
    return tripPlan.parse(applyTransfers(p,{results:[],transfers:[ride]}));
  };
  for(const amount of [0,'0.00']){
    const free=mapped(amount);
    expect(free.legs[0].transfer?.toll).toBe(0);
    expect(free.legs[0].detail).toContain('通行费 ¥0');
    expect(schedulePlan(free)).toMatchObject({subtotal:240,added:0,unconfirmed:0});
    expect(editor(free)).toBe('');
  }
  for(const amount of [undefined,null,-1,'','未知',[]]){
    const unknown=mapped(amount);
    expect(unknown.legs[0].transfer?.toll).toBeUndefined();
    expect(schedulePlan(unknown)).toMatchObject({subtotal:240,added:0,unconfirmed:1});
    expect(editor(unknown)).toContain('地图未返回通行费');
    expect(editor(unknown)).not.toContain('辆另计');
    const paid=setCharge(unknown,0,'toll',0);
    expect(schedulePlan(paid).unconfirmed).toBe(0);
    expect(schedulePlan(setCharge(paid,0,'toll',undefined)).unconfirmed).toBe(1);
  }
  expect(editor(mapped('10.05'))).toContain('按 2 辆另计 ¥20.1');
});

it('酒店税费按整段补录，恰好达到多间多晚房价上限不警告，超一分同时提示房价和全程预算',()=>{
  const p=stay();
  expect(schedulePlan(p)).toMatchObject({subtotal:2940,unconfirmed:1,rows:[{extras:{due:['tax']}}]});
  expect(schedulePlan(setCharge(p,0,'tax',60))).toMatchObject({subtotal:3000,unconfirmed:0,warnings:[]});
  const taxed=setCharge(p,0,'tax',60.01);
  const result=schedulePlan(tripPlan.parse(taxed));
  expect(result).toMatchObject({subtotal:3000.01,quoted:2940,added:60.01,unconfirmed:0});
  expect(result.warnings.join()).toContain('房价上限');
  expect(result.warnings.join()).toContain('超预算');
  const hotel=taxed.legs[0].hotel!;
  for(const change of [{name:'另一分店'},{taxIncluded:true}]){
    const other={...taxed,legs:[{...taxed.legs[0],hotel:{...hotel,offer:{...hotel.offer,...change}}}]};
    expect(schedulePlan(other)).toMatchObject({subtotal:2940,added:0,unconfirmed:change.taxIncluded?0:1,warnings:[]});
  }
});

it('四人全程汇总机票、两辆车及两间三晚，取消其中一笔只影响对应段',()=>{
  const air=flight();
  const p:TripPlan={...air,preferences:{cars:2},legs:[...air.legs,{...newLeg('南京酒店'),mode:'打车'},...stay().legs]};
  const ride={...transferFor(p,1,'百度')!,fare:105.55,toll:15,minutes:55,detail:'地图估算',checkedAt};
  const mapped=applyTransfers(p,{results:[],transfers:[ride]});
  expect(schedulePlan(mapped).unconfirmed).toBe(4);
  const tickets=setCharge(setCharge(mapped,0,'tax',20.01),0,'baggage',55.7);
  const paid=tripPlan.parse(setCharge(setCharge(tickets,1,'toll',30),2,'tax',14.29));
  expect(schedulePlan(paid)).toMatchObject({quoted:4620.6,estimated:211.1,mapCost:211.1,subtotal:4951.7,added:120,unconfirmed:0});
  const cleared=schedulePlan(setCharge(paid,1,'toll',undefined));
  expect(cleared).toMatchObject({subtotal:4921.7,added:90,unconfirmed:1});
  expect(cleared.rows.map(row=>row.extras.unconfirmed)).toEqual([0,1,0]);
});

it('费用优先和最低价标签以计入补录后的全程费用为准',()=>{
  const choice=(draft:TripPlan)=>({...describeRoute(draft),notes:[],label:''});
  const a=choice(setCharge(setCharge(flight({price:390}),0,'tax',50),0,'baggage',100));
  const b=choice(flight({price:420,taxIncluded:true,number:'AB456'},false));
  expect(choiceStrengths([a,b])).toEqual([[],['参考总价最低']]);
  expect(rerank([a,b],'费用优先')[0].draft).toBe(b.draft);
  const pending=choice(setCharge(a.draft,0,'baggage',undefined));
  expect(choiceStrengths([pending,b]).flat()).not.toContain('参考总价最低');
  expect(rerank([pending],'费用优先')[0].label).toBe('费用待核');
  const included=choice(setCharge(a.draft,0,'baggage',0));
  expect(rerank([included,b],'费用优先')[0].draft).toBe(included.draft);
});
