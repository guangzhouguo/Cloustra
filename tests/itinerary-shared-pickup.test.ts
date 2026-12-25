import {expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {describeRoute,type Choice} from '../src/client/itinerary/service-plans';
import {pickupPeers,shareConfirmedPickup} from '../src/client/itinerary/shared-pickup';
import {mappedLeg,transferFor} from '../src/client/itinerary/transfer-plans';
import {schedulePlan,type TripPlan} from '../src/shared/trip-plan';
import type {TransferQuery,TravelResponse} from '../src/shared/trip-services';

const stop='火车南站地铁站';
function choice(start='08:00',to='成都天府国际机场',back=false):Choice{
  const ride={...newLeg(to),mode:'打车' as const,travel:45,stay:back?60:0};
  const draft={...blankPlan('2031-01-20'),people:2,origin:'成都',start,
    legs:back?[ride,{...ride,to:'成都',stay:0}]:[ride]};
  return {...describeRoute(draft),label:'备选路线',notes:[]};
}
const reply=(q:TransferQuery,fare:number|null=105,minutes=35):TravelResponse=>({results:[],transfers:[
  {...q,checkedAt:new Date().toISOString(),minutes,fare,detail:'按车估算'},
]});
function confirm(c:Choice,back=false){
  const plan:TripPlan={...c.draft,legs:c.draft.legs.map((l,i)=>i===0?{...l,pickup:stop}:back?{...l,dropoff:stop}:l)};
  const first=reply(transferFor(plan,0,'高德')!);
  const priced=mappedLeg(plan,0,first);
  if(!back)return {priced,first};
  const second=reply(transferFor(priced,1,'高德')!,122);
  return {priced:mappedLeg(priced,1,second),first,second};
}

it('shares a confirmed pickup only with missing new legs for the same date, party and origin',()=>{
  const a=choice(),b=choice(),p=b.draft,l=p.legs[0];
  const protectedPlans=[{...p,origin:'成都东站'},{...p,version:2},{...p,people:3},{...p,date:'2031-01-21'},
    ...[{pickup:'成都南站'},{dropoff:'T2'},{estimate:0},{estimate:35},{mode:'步行' as const},{at:'2031-01-20T10:00'},
      {entry:{id:crypto.randomUUID(),updatedAt:new Date().toISOString()}}].map(overrides=>({...p,legs:[{...l,...overrides}]}))];
  expect(pickupPeers([a,b,{...b,adjusted:true},...protectedPlans.map(draft=>({...b,draft}))],0)).toEqual([1]);
});

it('reuses the identical ride only, prices the other airport separately and keeps the source untouched',async()=>{
  const choices=[choice(),choice(),choice('09:00','成都双流机场')];
  const {first,priced}=confirm(choices[0]);
  const fetch=vi.fn(async(q:TransferQuery[])=>reply(q[0],26));
  const shared=await shareConfirmedPickup(choices,0,priced,'高德',false,[first],fetch);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toMatchObject([{time:'09:00',to:'成都双流机场',from:stop,provider:'高德'}]);
  expect(shared.updated).toBe(2);
  expect(shared.result.slice(1).map(c=>schedulePlan(c.draft).subtotal)).toEqual([105,26]);
  expect(choices.every(c=>!c.draft.legs[0].pickup)).toBe(true);
});

it('prices the return only on request at the recalculated departure time of that specific alternative',async()=>{
  const choices=[choice('08:00','成都东站',true),choice('09:00','成都东站',true)];
  const {priced,first,second}=confirm(choices[0],true);
  for(const back of [false,true]){
    const fetch=vi.fn(async(q:TransferQuery[])=>reply(q[0],q[0].from===stop?65:40,28));
    const shared=await shareConfirmedPickup(choices,0,priced,'高德',back,[first,second!],fetch);
    expect(fetch).toHaveBeenCalledTimes(back?2:1);
    if(back)expect(fetch.mock.calls[1][0]).toMatchObject([{from:'成都东站',to:stop,time:'10:28'}]);
    expect(schedulePlan(shared.result[1].draft).subtotal).toBe(back?105:65);
  }
});

it('preserves a peer when the pickup is unpriced, blocked, stale, from a different map or too late',async()=>{
  const a=choice(),b=choice('09:00');
  b.draft.deadline='2031-01-20T10:00';
  const {first,priced}=confirm(a);
  const q={...transferFor(b.draft,0,'高德')!,from:stop};
  const stale=reply(q);
  stale.transfers![0].checkedAt='2020-01-01T00:00:00Z';
  for(const bad of [stale,reply(q,null),reply(q,30,90),reply({...q,provider:'百度'}),reply({...q,time:'08:59'}),
    {...reply(q),transferIssues:[{query:q,blocked:true,reason:'额度不足'}]}]){
    const outcome=await shareConfirmedPickup([a,b],0,priced,'高德',false,[first],async()=>bad);
    expect(outcome.result[1]).toBe(b);
    expect(outcome.skipped).toBe(1);
  }
});
