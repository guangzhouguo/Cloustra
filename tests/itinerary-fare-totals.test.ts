import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ChargeEditor} from '../src/client/itinerary/ChargeEditor';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {queryFor,withOffer} from '../src/client/itinerary/service-plans';
import {fareTerms} from '../src/server/travel/fare-terms';
import {lookupRoute} from '../src/server/travel/lookup';
import {fareVariantKey,setCharge,taxSupplement} from '../src/shared/trip-charges';
import {schedulePlan,tripPlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer} from '../src/shared/trip-services';

const date='2099-01-30',checkedAt=new Date().toISOString();
const base:ServiceOffer={date,source:'同程旅行',url:'https://m.ly.com/',operator:'测试航司',number:'AB123',seat:'经济舱',
  from:'TFU',to:'NKG',depart:'09:30',arrive:'12:00',days:0,price:427.16};
const draft:TripPlan={...blankPlan(date),people:4,origin:base.from,legs:[{...newLeg(base.to),mode:'飞机',bag:true}]};
const query=queryFor(draft,0)!;
const form=(plan:TripPlan)=>renderToStaticMarkup(createElement(ChargeEditor,{plan,times:schedulePlan(plan),change:()=>{},disabled:false}));
const flight=(overrides:Partial<ServiceOffer>={})=>withOffer(draft,0,query,checkedAt,{...base,...overrides});

it('deducts the whole party fare exactly once even when a tax and a separate bag fee were already confirmed',()=>{
  const plan=setCharge(setCharge(flight(),0,'tax',100),0,'baggage',22.67);
  const {baseCost}=schedulePlan(plan).rows[0];
  expect(baseCost).toBe(1708.64);
  expect(form(plan)).toContain('原价合计 ¥1708.64');
  const tax=taxSupplement('1912.73',baseCost!);
  expect(tax).toBe(204.09);
  const saved=tripPlan.parse(setCharge(plan,0,'tax',tax));
  expect(schedulePlan(saved)).toMatchObject({subtotal:1935.4,added:226.76,unconfirmed:0});
  expect(taxSupplement('1912.73',schedulePlan(saved).rows[0].baseCost!)).toBe(tax);
  expect(taxSupplement('1708.64',baseCost!)).toBe(0);
  for(const total of ['1708.63','1708.649','3e3','NaN','','0','-1','10001708.65'])
    expect(taxSupplement(total,baseCost!)).toBeUndefined();
  for(const bad of [NaN,Infinity,0,-1,120.009])expect(taxSupplement('3000',bad)).toBeUndefined();
});

it('only offers tax subtraction on confirmed CNY base amounts, including exact room totals',()=>{
  const lodging={city:'南京',checkIn:date,checkOut:'2099-02-01',rooms:2,maxNight:500};
  const hotel={query:{...lodging,people:4},checkedAt,offer:{name:'示例酒店',kind:'exact' as const,
    source:'Trip.com',url:'https://hk.trip.com/hotels/',nightly:450,total:1800}};
  const plan={...draft,legs:[{...newLeg('南京市区酒店'),mode:'住宿' as const,hotel,lodging,travel:0}]};
  expect(form(plan)).toContain('原价合计 ¥1800.00');
  expect(schedulePlan(setCharge(plan,0,'tax',taxSupplement('2000.01',1800))).warnings.join()).toContain('超过每间每晚房价上限');
  const reference={...plan,legs:[{...plan.legs[0],hotel:{...hotel,offer:{...hotel.offer,kind:'reference' as const,total:undefined}}}]};
  const converted=flight({foreign:{currency:'GBP',amount:50,rate:8,asOf:date},price:400});
  const stale=flight();
  stale.legs[0].ticket!.checkedAt='2001-01-01T00:00:00Z';
  for(const p of [reference,converted,flight({taxIncluded:true}),stale,flight({price:null})])
    expect(form(p)).not.toContain('按含税总价补差');
});

it('accepts explicit tax and checked-bag clauses, never a personal item or a combined multi-bag weight',()=>{
  expect(fareTerms(['已包含全部稅費','免費託運行李額：20kg'])).toEqual({taxIncluded:true,bag:'含托运 20 公斤'});
  expect(fareTerms(['All taxes & fees included','1 checked bag included (up to 23 kg)']))
    .toEqual({taxIncluded:true,bag:'含托运 1 件 23 公斤'});
  expect(fareTerms(['不包含机建燃油费','含托运行李2件（23kg/件）'])).toEqual({taxIncluded:false,bag:'含托运 2 件 23 公斤'});
  for(const label of ['2 checked bags included (30 kg)','托运行李额20kg','免费托运 1 件 20 公斤，限会员','含手提行李20kg'])
    expect(fareTerms([label]).bag).toBeUndefined();
  for(const term of ['燃油另计','机场建设费另收','Mandatory fees not included'])
    expect(fareTerms(['含税',term]).taxIncluded).toBeUndefined();
});

it('keeps different terms for the same seller and cabin, replacing only duplicates with the lower verified price',async()=>{
  const included={...base,price:500,taxIncluded:true,bag:'含托运 20 公斤'};
  const bare={...base,taxIncluded:false};
  const result=await lookupRoute(query,new AbortController().signal,[['同程旅行',async()=>[
    {...bare,price:null},bare,included,{...included,price:520},{...bare,price:390},base,
  ]]]);
  expect(result.offers).toEqual([{...bare,price:390},base,included]);
  expect(result.providers).toMatchObject([{count:3,priced:3}]);
  expect(fareVariantKey(base)).toBe(fareVariantKey({...base,price:390}));
  for(const change of [included,bare,{...base,bag:'含托运 20 公斤'},{...base,from:'TFU T1'},{...base,source:'飞猪'}])
    expect(fareVariantKey(base)).not.toBe(fareVariantKey(change));
});
