import {afterEach,expect,it,vi} from 'vitest';
import {lccFlights,readLccFares,supportsLcc} from '../src/server/travel/lcc-flights';
import {serviceMinutes,serviceOffer,ticketChoice,type TravelQuery} from '../src/shared/trip-services';
import {yenRate} from '../src/server/travel/yen-rate';
import {publicPage} from '../src/server/travel/public-page';
import {lookupTravel} from '../src/server/travel/lookup';
import * as lcc from '../src/server/travel/lcc-flights';
import * as trip from '../src/server/travel/flight-providers';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.resetAllMocks();vi.unstubAllEnvs();vi.useRealTimers();});
const q:TravelQuery={mode:'飞机',from:'东京成田机场',to:'新加坡樟宜机场',date:'2027-01-21',people:1,bag:false};
const card={carrier:'スクート',flight:'TR 895',day:'1/21(木)発',clocks:'08:50\nNRT\n15:30\nSIN',
  detail:'7時間40分\n|\n直行便',label:'総額（最安）',price:'¥37,042最安'};
const page={heading:'航空券の検索結果\n\n東京(成田)NRT\n片道\nシンガポールSIN\n\n片道：出発日 2027/01/21(木)\n\n条件を変更',yen:true,cards:[card]};
const rate={rate:0.041442,asOf:'2026-12-11'};
const signal=new AbortController().signal;
it('limits the browser fallback to single airports with a Japanese endpoint and isolates tests by default',async()=>{
  vi.stubEnv('CLOUSTRA_LCC_LIVE',undefined);
  expect(await lccFlights(q,signal)).toEqual([]);
  vi.stubEnv('CLOUSTRA_LCC_LIVE','1');
  expect(supportsLcc(q)).toBe(true);
  for(const changes of [{from:'东京'},{from:'浦东机场'},{to:'NRT'},{to:'虚构机场'},{date:'2027-02-31'}]){
    expect(supportsLcc({...q,...changes})).toBe(false);
  }
  await expect(lccFlights(q,AbortSignal.abort())).rejects.toThrow();
  expect(publicPage).not.toHaveBeenCalled();
});
it('preserves the original yen and explicit rate, retains no CNY quote if the rate was missing',()=>{
  const [row]=readLccFares(q,page,rate);
  expect(serviceOffer.parse(row)).toMatchObject({source:'LCCjp',url:'https://dsk.ne.jp/NRT-SIN/20270121/',
    number:'TR895',date:q.date,from:'NRT',to:'SIN',foreign:{currency:'JPY',amount:37042,...rate},price:Math.round(37042*rate.rate*100)/100});
  expect(serviceMinutes(row)).toBe(460);
  const [original]=readLccFares(q,page);
  expect(original.foreign).toEqual({currency:'JPY',amount:37042});
  expect(original.price).toBeNull();
  for(const o of [{...row,price:37042},{...row,source:'different'},{...row,date:'2027-01-22'},{...original,price:1},
    {...row,url:row.url+'?go=1'},{...row,foreign:{...row.foreign,asOf:undefined}}]){
    expect(serviceOffer.safeParse(o).success).toBe(false);
  }
  expect(ticketChoice.safeParse({query:{...q,to:'HKG'},offer:row,checkedAt:new Date().toISOString()}).success).toBe(false);
});
it('checks local overnight time and rejects wrong dates, currencies, airports, connections and inconsistent clocks',()=>{
  const night={...card,flight:'SQ 11',clocks:'18:50 NRT 01:20 +1 SIN',detail:'7時間30分 | 直行便'};
  expect(readLccFares(q,{...page,cards:[night]},rate)).toMatchObject([{days:1,number:'SQ11',arrive:'01:20'}]);
  for(const x of [{yen:false},{heading:page.heading.replace('2027','2026')},{heading:page.heading.replace('片道','往復')}]){
    expect(readLccFares(q,{...page,...x},rate)).toEqual([]);
  }
  for(const x of [{day:'1/22(金)発'},{clocks:card.clocks.replace('NRT','HND')},{clocks:card.clocks.replace('15:30','16:30')},
    {detail:'7時間40分 | 経由便'},{flight:'TR'},{price:'CN¥37,042'},{price:'¥3,7,042'},{price:'¥37,0xx'},{label:'往復'}]){
    expect(readLccFares(q,{...page,cards:[{...card,...x}]},rate)).toEqual([]);
  }
});
it('fetches one fixed anonymous JPY rate, rejects stale, future and mismatched replies, and caches only valid data',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-14T03:00:00Z'));
  const value={amount:1,base:'JPY',rates:{CNY:0.041442},date:'2026-12-11'};
  for(const changes of [{base:'USD'},{amount:100},{rates:{CNY:0}},{rates:{EUR:0.1}},{date:'2026-12-07'},{date:'2026-12-15'}]){
    vi.mocked(publicPage).mockResolvedValueOnce(JSON.stringify({...value,...changes}));
    expect(await yenRate(signal)).toBeUndefined();
  }
  vi.mocked(publicPage).mockResolvedValueOnce(JSON.stringify(value));
  expect(await yenRate(signal)).toEqual(rate);
  expect(await yenRate(signal)).toEqual(rate);
  expect(publicPage).toHaveBeenCalledTimes(7);
  expect(publicPage).toHaveBeenLastCalledWith('https://api.frankfurter.dev/v1/latest?base=JPY&symbols=CNY',expect.any(AbortSignal));
  vi.setSystemTime(new Date('2026-12-14T04:00:01Z'));
  vi.mocked(publicPage).mockRejectedValueOnce(Error('upstream failed'));
  expect(await yenRate(signal)).toBeUndefined();
});
it('runs LCCjp only after a missed search, keeping original-currency rows out of the priced count if the rate failed',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-14T03:00:00Z'));
  vi.stubEnv('CLOUSTRA_LCC_LIVE','1');
  for(const key of ['CLOUSTRA_GOOGLE_FLIGHTS_LIVE','CLOUSTRA_FLYAI_LIVE','CLOUSTRA_SERPAPI_KEY','CLOUSTRA_TRAVELPAYOUTS_TOKEN'])vi.stubEnv(key,undefined);
  const request={archive:'a'.repeat(64),queries:[q]};
  const priced=readLccFares(q,page,rate);
  const offer={...priced[0],url:'https://hk.trip.com/flights/airport-nrt-sin/?curr=CNY',source:'Trip.com',foreign:undefined,price:1500};
  vi.spyOn(trip,'tripDeals').mockResolvedValueOnce([offer]).mockResolvedValue([]);
  const fallback=vi.spyOn(lcc,'lccFlights').mockResolvedValueOnce(priced).mockResolvedValueOnce(readLccFares(q,page));
  expect((await lookupTravel(request,signal)).results[0].offers[0]?.source).toBe('Trip.com');
  expect(fallback).not.toHaveBeenCalled();
  expect((await lookupTravel(request,signal)).results[0].providers).toContainEqual({name:'LCCjp',priced:1,count:1,failed:false});
  expect((await lookupTravel(request,signal)).results[0].providers).toContainEqual({name:'LCCjp',priced:0,count:1,failed:false});
  expect(fallback).toHaveBeenCalledTimes(2);
});

it('counts a converted fare as an estimate for all passengers and never counts yen as CNY',async()=>{
  const {blankPlan,newLeg}=await import('../src/client/itinerary/planning');
  const {schedulePlan,tripPlan}=await import('../src/shared/trip-plan');
  const query={...q,people:4};
  function price(fx?:typeof rate){
    const [offer]=readLccFares(query,page,fx);
    const ticket={query,offer,checkedAt:new Date().toISOString()};
    const leg={...newLeg(query.to),mode:'飞机',ticket,at:query.date+'T'+offer.depart,travel:serviceMinutes(offer)};
    return schedulePlan(tripPlan.parse({...blankPlan(query.date),people:4,origin:query.from,legs:[leg]}));
  }
  expect(price(rate)).toMatchObject({estimated:6140.36,quoted:0,missing:0});
  expect(price()).toMatchObject({subtotal:0,quoted:0,missing:1});
});
