import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {nextOccurrence,requestedDay,travelToday} from '../src/shared/trip-dates';
import {schedulePlan,type TripPlan} from '../src/shared/trip-plan';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {datedOption,moveDraft,moveTripDate} from '../src/client/itinerary/replan-date';
import {comparePlans,connectionQueries,describeRoute,prepareRoute,queriesFor,withOffer} from '../src/client/itinerary/service-plans';
import type {ServiceOffer,TravelResponse} from '../src/shared/trip-services';

const today='2026-12-14',past='2026-01-27',future='2027-01-27';
const origin='成都天府国际机场',hub='广州白云国际机场',to='海口美兰机场';
function route():TripPlan{
  return {...blankPlan(future),origin,legs:[{...newLeg(hub),mode:'飞机',buffer:90,travel:130},
    {...newLeg(to),mode:'飞机',travel:95}]};
}
const first:ServiceOffer={from:origin,to:hub,source:'同程旅行',url:'https://m.ly.com/',date:future,number:'AB1234',seat:'经济舱',
  depart:'21:00',arrive:'23:20',days:0,operator:'测试航司',price:400};
const checkedAt=new Date().toISOString();

it('uses the next occurrence for a month and day but leaves explicit years, history and unrelated dates intact',()=>{
  for(const text of ['1月27日',' 1 月 27 号','成都出发，01/27','1-27 出发','１．２７经广州','1月27日到1月30日'])
    expect(requestedDay(text,past,today)).toBe(future);
  for(const text of ['2026年1月27日','2026-01-27','今年1月27日','历史行程 1月27日','1月26日','原路线换成飞机','1月27日回顾上次行程'])
    expect(requestedDay(text,past,today)).toBe(past);
  expect(requestedDay('2026年1月27日',future,today)).toBe(past);
  expect(requestedDay('明年1月27日',past,today)).toBe(future);
  expect(requestedDay('1月27号',past,past)).toBe(past);
  expect(nextOccurrence('2024-02-29',today)).toBe('2028-02-29');
  expect(travelToday(Date.parse('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
});

it('moves the whole itinerary, removes the stale quote and selected service, and leaves linked tickets and original plan alone',()=>{
  const p=route();
  p.deadline='2027-01-28T13:00';
  p.legs[1].at='2027-01-28T07:30';
  const q=queriesFor([describeRoute(p)],false).queries[0];
  const booked=withOffer(p,0,q,checkedAt,first);
  booked.legs[0].quotes=[{id:randomUUID(),seller:'商家',people:1,checked:true,at:checkedAt,product:'经济舱',policy:'待核',
    base:400,baggage:0,extra:0}];
  const moved=moveDraft(describeRoute(booked),'2027-12-31');
  expect(moved.draft.legs[0]).toMatchObject({at:'',ticket:undefined,quotes:[]});
  expect(moved.draft.legs[1].at).toBe('2028-01-01T07:30');
  expect(moved.draft.deadline).toBe('2028-01-01T13:00');
  expect(booked.legs[0].ticket?.offer.price).toBe(400);
  expect(booked.legs[0].quotes).toHaveLength(1);
  expect(booked.date).toBe(future);
  const stale=moveTripDate(p,past);
  expect(datedOption(describeRoute(stale).option,'1月27日经广州',today).deadline).toBe(p.deadline);
  p.legs[1].entry={id:randomUUID(),updatedAt:checkedAt};
  expect(moveTripDate(p,'2027-12-31').legs[1]).toEqual(p.legs[1]);
});

it('follows an actual arrival into the next day and does not combine two flights that cannot connect',()=>{
  const routes=[describeRoute(prepareRoute(route()))];
  const {queries}=queriesFor(routes,false);
  const reply:TravelResponse={results:queries.map((query,i)=>({query,notices:[],checkedAt,offers:i?[{...first,from:hub,to}]:[first]}))};
  const choices=comparePlans(routes,reply);
  expect(choices[0].draft.legs[1].ticket).toBeUndefined();
  const extra=connectionQueries(choices,queries,today);
  expect(extra).toEqual([{...queries[1],date:'2027-01-28'}]);
  const second={...first,from:hub,to,date:extra[0].date,arrive:'03:10',depart:'01:40',price:870,number:'AB2345'};
  reply.results.push({query:extra[0],notices:[],checkedAt,offers:[{...second,depart:'00:20',price:180},second]});
  const final=comparePlans(routes,reply)[0].draft;
  expect(final.legs[1].ticket?.offer).toEqual(second);
  expect(schedulePlan(final)).toMatchObject({arrival:'2027-01-28T03:10',subtotal:1270,missing:0});
});

it('distinguishes an empty provider response from a fixed time filter',()=>{
  const p=route();p.legs.pop();p.legs[0].at=future+'T10:30';
  const paths=[describeRoute(p)],query=queriesFor(paths,false).queries[0];
  const empty=comparePlans(paths,{results:[{query,checkedAt,notices:['来源未返回数据'],offers:[]}]});
  expect(empty[0].notes.join('')).toContain('来源未返回数据');
  const fixed=comparePlans(paths,{results:[{query,checkedAt,notices:[],offers:[first]}]});
  expect(fixed[0].notes.join('')).toContain('固定出发时间 10:30');
});
