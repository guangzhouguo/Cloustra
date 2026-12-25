import {afterEach,expect,it,vi} from 'vitest';
import {apiPost} from '../src/client/api';
import {comparePlans,reselectChoice} from '../src/client/itinerary/service-plans';
import {marketSearch} from '../src/client/itinerary/market-search';
import {directIntent} from '../src/client/itinerary/round-trip';
import {blankPlan} from '../src/client/itinerary/planning';
import type {TravelQuery,TravelResponse} from '../src/shared/trip-services';

vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const request=vi.mocked(apiPost);
const config={revision:1,archive:'a'.repeat(64),entries:[],sources:[],serviceSearch:true,serviceRefresh:true};
const today='2026-12-14',date='2027-01-09';
const query:TravelQuery={date,from:'TFU',to:'NKG',mode:'飞机',people:2,bag:false};
const hotel={city:'南京',checkIn:date,checkOut:'2027-01-12',rooms:1,people:2,maxNight:400};
const response=(queries:TravelQuery[],age=0):TravelResponse=>({results:queries.map(query=>({
  query,checkedAt:new Date(Date.now()-age).toISOString(),notices:[],
  offers:[{source:'同程旅行',operator:'测试',number:'CA1234',price:420,seat:'经济舱',date:query.date,
    days:0,from:query.from,to:query.to,depart:'11:30',arrive:'14:30',url:'https://m.ly.com/'}],
}))});
const lookup=(refresh=false,serviceRefresh=true,signal=new AbortController().signal)=>
  marketSearch({...config,serviceRefresh},signal,refresh,()=>signal.throwIfAborted());
afterEach(()=>vi.clearAllMocks());

it('only starts a direct search for unambiguous dates, endpoints, modes and preferences',()=>{
  const base=blankPlan(today);
  expect(directIntent('1月9日从成都天府机场飞南京禄口机场，两人，需托运行李。',today,base)?.draft)
    .toMatchObject({date,people:2,origin:'成都天府机场',legs:[{to:'南京禄口机场',mode:'飞机',bag:true}]});
  expect(directIntent('2027-01-09 上海虹桥站到杭州东站，高铁，4人',today,base)?.draft)
    .toMatchObject({date,people:4,legs:[{mode:'高铁',to:'杭州东站'}]});
  for(const question of ['1月9日从成都天府机场飞南京禄口机场，1月11日回','1月9日从成都飞广州转机到南京',
    '1月9日从成都市春熙路飞南京','1月9日成都到南京','2月30日成都飞南京','去年1月9日从TFU飞NKG','1月9日从TFU飞NKG，最晚12时到']){
    expect(directIntent(question,today,base)).toBeUndefined();
  }
  expect(directIntent('1月9日从TFU飞NKG',today,{...base,preferences:{excluded:['飞机']}})).toBeUndefined();
});

it('shares in-flight searches but only returns matching dated groups and does not turn an expired quote into a new price',async()=>{
  const run=lookup();
  const later={...query,date:'2027-01-10'};
  request.mockResolvedValueOnce(response([query,later])).mockResolvedValueOnce(response([{...query,people:3}],16*60000));
  const [early,final]=await Promise.all([
    run({queries:[query,later],hotels:[]}),
    run({queries:[{...query,to:'南京禄口机场'},{...query,people:3}],hotels:[]}),
  ]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]).toMatchObject({queries:[{...query,people:3}]});
  expect(early.results).toHaveLength(2);
  expect(final.results.map(r=>r.query.date)).toEqual([date,date]);
  expect(final.results[0].checkedAt).toBe(early.results[0].checkedAt);
  expect(final.results[1].offers).toEqual([]);
  expect(final.results[1].notices.join()).toContain('已过期');
});

it('keeps useful results if a parallel batch fails and supports refresh only on compatible hosts',async()=>{
  request.mockResolvedValueOnce(response([query])).mockRejectedValueOnce(new Error('private provider details'));
  const answer=await lookup(true)({queries:[query],hotels:[hotel]});
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.every(([,body])=>(body as {refresh?:boolean}).refresh)).toBe(true);
  expect(answer.results[0].offers[0].price).toBe(420);
  expect(answer.hotels?.[0]).toMatchObject({query:hotel,offers:[],notices:['房价查询未完成，请稍后重查。']});
  request.mockResolvedValueOnce(response([query]));
  await lookup(true,false)({queries:[query],hotels:[]});
  expect(request.mock.calls.at(-1)?.[1]).not.toHaveProperty('refresh');
});

it('ignores incomplete or aborted concurrent lookups and limits pending batches',async()=>{
  const controller=new AbortController(),update=vi.fn();
  const queries=Array.from({length:18},(_,i)=>({...query,people:i+1}));
  request.mockResolvedValue(response(queries));
  const run=lookup(false,true,controller.signal)({queries,hotels:[hotel]},update);
  expect(request).toHaveBeenCalledTimes(4);
  controller.abort();
  await expect(run).rejects.toMatchObject({name:'AbortError'});
  expect(request).toHaveBeenCalledTimes(4);
  expect(update).not.toHaveBeenCalled();
});

it('keeps a chosen departure on refresh at the new price only, and drops a sold-out or expired selection',()=>{
  const seed=directIntent('1月9日从TFU飞NKG，两人',today,blankPlan(today))!;
  const market=response([query]);
  const previous=comparePlans([seed],market)[0];
  const fresh=response([query]);
  const offers=fresh.results[0].offers;
  offers[0].price=580;
  offers.push({...offers[0],number:'CA9876',price:280,depart:'10:00',arrive:'13:00'});
  const top=comparePlans([seed],fresh,'费用优先');
  expect(top[0].draft.legs[0].ticket?.offer.number).toBe('CA9876');
  const retained=reselectChoice(previous,seed,fresh,top,'费用优先')!;
  expect(retained).toHaveLength(2);
  expect(retained[0].draft.legs[0].ticket?.offer).toMatchObject({number:'CA1234',price:580});
  expect(previous.draft.legs[0].ticket?.offer.price).toBe(420);
  offers.shift();
  expect(reselectChoice(previous,seed,fresh,top,'费用优先')).toBeUndefined();
  expect(reselectChoice(previous,seed,response([query],16*60000),top,'费用优先')).toBeUndefined();
});

it('carries over matching early prices immediately while the remaining hotel is pending, without leaking other legs',async()=>{
  const run=lookup();
  const other={...query,people:3};
  let finish!:(value:TravelResponse)=>void;
  request.mockResolvedValueOnce(response([query,other]))
    .mockImplementationOnce(()=>new Promise<TravelResponse>(resolve=>{finish=resolve;}));
  await run({queries:[query,other],hotels:[]});
  const seen:TravelResponse[]=[];
  const final=run({queries:[query],hotels:[hotel]},value=>seen.push(value));
  try{
    expect(seen.map(r=>r.results.map(g=>g.query.people))).toEqual([[2]]);
    expect(request).toHaveBeenCalledTimes(2);
  }finally{
    finish({results:[]});
    await final;
  }
});

it('shares matching partial provider results on handover, coalesces identical peeks and clears them on cancellation',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController(),prices=response([query]),updates=vi.fn();
  const run=marketSearch({...config,marketPreview:true},stop.signal,false,()=>stop.signal.throwIfAborted());
  let finish!:(value:TravelResponse)=>void;
  request.mockImplementationOnce(()=>new Promise<TravelResponse>(resolve=>{finish=resolve;}))
    .mockResolvedValueOnce(prices).mockResolvedValueOnce(prices);
  const early=run({queries:[query],hotels:[]},vi.fn());
  await vi.advanceTimersByTimeAsync(1000);
  const active=run({queries:[query],hotels:[]},updates);
  try{
    expect(updates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(updates).toHaveBeenCalledTimes(1);
    expect(request.mock.calls.filter(([,b])=>!(b as {previewOnly?:boolean}).previewOnly)).toHaveLength(1);
  }finally{
    stop.abort();finish(prices);
    await Promise.allSettled([early,active]);
    vi.useRealTimers();
  }
});
