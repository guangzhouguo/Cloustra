import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {choiceStrengths,comparePlans,describeRoute,queryFor,rerank} from '../src/client/itinerary/service-plans';
import {schedulePlan,type TripPlan} from '../src/shared/trip-plan';
import type {ServiceOffer,TravelResponse} from '../src/shared/trip-services';

const date='2030-04-12';
const checkedAt=new Date().toISOString();
const empty:TravelResponse={results:[]};
function route(via:string,minutes:number,cost:number|null){
  const legs=[...via?[{...newLeg(via),mode:'打车' as const,travel:10,estimate:10}]:[],
    {...newLeg('会场'),mode:'打车' as const,travel:minutes-(via?10:0),estimate:cost===null?null:cost-(via?10:0)}];
  return describeRoute({...blankPlan(date),origin:'车站',legs},via||'直达');
}
const cheap=route('西门',100,30),fast=route('北门',40,90),direct=route('',80,70),middle=route('南门',60,40);
const routes=[middle,cheap,fast,direct];

it('preserves the cost, time and low-transfer winners even if a fourth option is a better price-time compromise',()=>{
  const choices=comparePlans(routes,empty);
  const labels=choiceStrengths(choices);
  expect(Object.fromEntries(choices.map((c,i)=>[c.option.title,labels[i]]))).toEqual({
    '西门':['参考总价最低'],'北门':['用时最短'],'直达':['换乘最少'],
  });
  expect(comparePlans(routes,empty,'费用优先')[0].option.title).toBe('西门');
  expect(comparePlans(routes,empty,'时间优先')[0].option.title).toBe('北门');
  expect(comparePlans(routes,empty,'舒适优先')[0].option.title).toBe('直达');
  expect(comparePlans(routes,empty,'综合推荐',{candidates:true})).toHaveLength(4);
  expect(rerank(choices,'少换乘')[0].option.title).toBe('直达');
});

it('does not reserve a budget violation, a prohibited mode or an unpriced leg as the comfortable alternative',()=>{
  const over={...direct,draft:{...direct.draft,budget:69}};
  const excluded={...direct,draft:{...direct.draft,preferences:{excluded:['打车' as const]}}};
  for(const invalid of [over,excluded]){
    const choices=comparePlans([middle,cheap,fast,invalid],empty);
    expect(choices).toHaveLength(3);
    expect(choices.every(c=>c.option.title!=='直达')).toBe(true);
  }
  const partial=comparePlans([middle,cheap,fast,route('',80,null)],empty);
  expect(partial.every(c=>c.label!=='舒适优先')).toBe(true);
});

it('withholds claims for ties, lone options, missing amounts, unverified starting prices and different group sizes',()=>{
  const list=comparePlans([cheap,route('东门',100,30)],empty);
  expect(choiceStrengths(list)).toEqual([[],[]]);
  expect(choiceStrengths([list[0]])).toEqual([[]]);
  const options=comparePlans([cheap,fast,route('',20,null)],empty);
  expect(choiceStrengths(options).flat()).not.toContain('参考总价最低');
  expect(choiceStrengths([list[0],{...list[1],draft:{...list[1].draft,people:2}}])).toEqual([[],[]]);
  const {draft}=list[0];
  const lodging={city:'北京',rooms:1,maxNight:300,checkIn:date,checkOut:'2030-04-13'};
  const hotel={query:{...lodging,people:1},checkedAt,offer:{kind:'reference' as const,source:'同程旅行',url:'https://m.ly.com/',name:'分店甲',nightly:90}};
  const choices=options.slice(0,2).map(c=>({...c,draft:{...draft,legs:[...c.draft.legs,
    {...newLeg('北京酒店'),mode:'住宿' as const,travel:0,hotel,lodging}]}}));
  expect(choiceStrengths(choices).flat()).not.toContain('参考总价最低');
  expect(choiceStrengths(choices).flat()).toContain('用时最短');
});

it('normalizes repeated hotel spellings while retaining genuinely different branches',()=>{
  const lodging={city:'重庆',rooms:1,maxNight:300,checkIn:date,checkOut:'2030-04-13'};
  const stay:TripPlan={...blankPlan(date),origin:'重庆',legs:[{...newLeg('重庆市区酒店'),mode:'住宿',travel:0,lodging}]};
  const names=['重庆宾馆（东门店）','重慶賓館 (東門店)','重庆宾馆东门店','重庆宾馆（西门店）','悦来酒店'];
  const offers=names.map((name,i)=>({name,source:'Trip.com',url:'https://hk.trip.com/hotels/',kind:'exact' as const,
    total:100+i,nightly:100+i}));
  const choices=comparePlans([describeRoute(stay)],{results:[],hotels:[{query:{...lodging,people:1},offers,checkedAt,notices:[]}]});
  expect(choices.map(c=>c.draft.legs[0].hotel?.offer.name)).toEqual([names[0],names[3],names[4]]);
});

it('folds equivalent airport names and prizes a daylight service when comfort is preferred',()=>{
  const p:TripPlan={...blankPlan(date),start:'03:00',origin:'TFU',legs:[{...newLeg('NKG'),mode:'飞机'}]};
  const alias:TripPlan={...p,origin:'成都天府国际机场',legs:[{...p.legs[0],to:'南京禄口国际机场'}]};
  const query=queryFor(p,0)!;
  const early:ServiceOffer={date,from:'TFU',to:'NKG',operator:'测试航空',number:'AB123',source:'TourMind',
    url:'https://www.google.com/travel/flights',seat:'经济舱',price:480,depart:'05:00',arrive:'07:00',days:0};
  const later={...early,number:'AB124',depart:'06:00',arrive:'08:00',price:530};
  const market={results:[{query,notices:[],checkedAt,offers:[early,later]}]};
  const choices=comparePlans([describeRoute(p),describeRoute(alias)],market,'舒适优先');
  expect(choices).toHaveLength(2);
  expect(choices.map(c=>schedulePlan(c.draft).subtotal)).toEqual([530,480]);
  expect(choiceStrengths(choices)[0]).toContain('无凌晨班次');
  expect(choiceStrengths(choices.map(c=>({...c,draft:{...c.draft,legs:c.draft.legs.map(l=>({...l,
    ticket:{...l.ticket!,checkedAt:'2000-01-01T00:00:00Z'}}))}})))).toEqual([[],[]]);
});

it('retains the resolved ride for a repeated airport when the undetermined estimate came first',()=>{
  const ride=(from:string,estimate:number|null)=>describeRoute({...blankPlan(date),origin:from,
    legs:[{...newLeg('火车站'),mode:'打车',travel:30,estimate}]});
  const options=comparePlans([ride('TFU',null),ride('成都天府国际机场',100),ride('TFU',120)],empty);
  expect(options).toHaveLength(1);
  expect(schedulePlan(options[0].draft)).toMatchObject({subtotal:100,missing:0});
  expect(comparePlans([ride('TFU T1',100),ride('TFU T2',120)],empty)).toHaveLength(2);
});
