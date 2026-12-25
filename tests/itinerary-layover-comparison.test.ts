import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute,queriesFor,visibleStrategies} from '../src/client/itinerary/service-plans';
import {StrategyCards} from '../src/client/itinerary/StrategyCards';
import {comfortFactors} from '../src/client/itinerary/strategy-options';
import {connectionLabel,connectionStop} from '../src/shared/trip-connection';
import {schedulePlan} from '../src/shared/trip-plan';
import type {ServiceOffer} from '../src/shared/trip-services';

const date='2031-01-30';
const plan={...blankPlan(date),origin:'TFU',people:4,legs:[{...newLeg('KIX'),mode:'飞机' as const,buffer:90,travel:240,bag:true}]};
const draft=describeRoute(plan),query=queriesFor([draft],false).queries[0];
const flight:ServiceOffer={source:'飞猪',url:'https://www.fliggy.com/',date,number:'HU7348 + HU473',operator:'海航',
  seat:'经济舱',from:'TFU',to:'KIX',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',days:1,depart:'14:30',arrive:'12:35',
  price:1737,via:connectionLabel('PEK',935,true,false)};
const shorter={...flight,depart:'18:30',number:'HU7448 + HU473',via:connectionLabel('PEK',710,true,false)};
const fastest={...flight,depart:'21:05',arrive:'06:55',price:21339,number:'CZ1546 + NH9718',via:connectionLabel('HAN',160,true,true)};

it('reads only complete generated layovers, including minute-only and whole-hour intervals',()=>{
  for(const minutes of [20,60,180,710]){
    expect(connectionStop({...shorter,via:connectionLabel('PEK',minutes,true,true)},900)).toEqual({hub:'PEK',minutes,overnight:true,change:true});
  }
  for(const via of [undefined,'直飞','经 PEK 转机 · 停留 2小时70分','经 PEK 转机 · 停留 2小时起',flight.via])
    expect(connectionStop({...flight,via},900)).toBeUndefined();
  expect(connectionStop({...shorter,number:'HU7448'},900)).toBeUndefined();
});

it('prioritizes a shorter wait for the same price and final arrival and makes the large premium visible',()=>{
  const choices=comparePlans([draft],{results:[{query,checkedAt:new Date().toISOString(),offers:[flight,shorter,fastest],notices:[]}]});
  expect(choices[0].draft.legs[0].ticket?.offer.number).toBe(shorter.number);
  const best=choices[0].draft;
  expect(comfortFactors(best,schedulePlan(best))).toMatchObject({waiting:710,nightTransfer:1,directMinutes:null});
  const costs=choices.map(c=>schedulePlan(c.draft).subtotal);
  expect(costs[0]).toBe(6948);
  expect(costs).toContain(85356);
  const adjusted=choices.map(c=>({...c,adjusted:true,label:'已调整'}));
  const labels=visibleStrategies(adjusted);
  expect(labels[0]).toContain('价格优先');
  const html=renderToStaticMarkup(createElement(StrategyCards,{choices:adjusted,current:0,disabled:false,onSelect:()=>{}}));
  expect(html).toContain('经 PEK 转机 · 停留 11小时50分 · 隔夜');
  expect(html).toContain('12.3 倍');
  expect(html).toContain('税费、托运行李费待核');
});
