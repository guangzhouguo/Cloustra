import {DatabaseSync} from 'node:sqlite';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {tripPlan,type TripPlan} from '../src/shared/trip-plan';
import type {TicketChoice,TravelResponse} from '../src/shared/trip-services';
import type {HotelChoice} from '../src/shared/trip-hotels';
import {ItineraryStore} from '../src/server/itinerary';
import {digest} from '../src/server/personal/records';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {TripBackground,tripWatchBatch} from '../src/server/trip-background';

const date='2027-01-03',checkedAt='2027-01-01T00:00:00.000Z',now=Date.parse(checkedAt),period=1800000;
const ticket:TicketChoice={
  query:{mode:'高铁',from:'义乌站',to:'杭州东站',date,people:1,bag:false},checkedAt,
  offer:{source:'去哪儿',url:'https://www.qunar.com/',operator:'中国铁路',from:'义乌',to:'杭州东',number:'G1234',date,depart:'09:00',arrive:'10:00',days:0,seat:'二等座',price:60},
};
const lodging={city:'杭州市西湖区测试路1号',checkIn:date,checkOut:'2027-01-05',rooms:1,maxNight:350};
const hotel:HotelChoice={
  query:{...lodging,people:1},checkedAt,
  offer:{source:'Trip.com',url:'https://hk.trip.com/hotels/detail/?hotelId=1',name:'私密酒店',kind:'exact',nightly:300,total:600,detail:'标准间'},
};
const plan=tripPlan.parse({...blankPlan(date),origin:ticket.query.from,legs:[
  {...newLeg(ticket.query.to),at:date+'T09:00',travel:60,ticket},
  {...newLeg('私人接驳点'),mode:'打车',travel:20,estimate:80},
  {...newLeg('私密酒店'),mode:'住宿',travel:0,hotel,lodging},
]});
const owner='account:one',archive=digest(owner),body={id:plan.id,archive,version:1};
const start={...body,action:'start'},stop={...body,action:'stop'},status={...body,action:'status'};
const reply=(price:number|null):TravelResponse=>({results:[{query:ticket.query,offers:[{...ticket.offer,price}],checkedAt:new Date().toISOString(),notices:[]}]});
let db:DatabaseSync,store:ItineraryStore,monitor:TripBackground,host:string;
const lookup=vi.fn<ConstructorParameters<typeof TripBackground>[0]['lookup']>();
const deliver=vi.fn();
function save(p:TripPlan){
  store.change(owner,{requestId:crypto.randomUUID(),change:{kind:'save-plan',archive,plan:p}});
}
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(now);
  db=new DatabaseSync(':memory:');store=new ItineraryStore(db);save(plan);
  lookup.mockReset().mockImplementation(async()=>reply(40));deliver.mockReset();host=owner;
  monitor=new TripBackground({
    host:()=>host?{owner:host,binding:'registration'}:undefined,
    plan:(o,id)=>store.savedPlan(o,id),lookup,records:()=>store.personal,deliver,
  });
});
afterEach(async()=>{await monitor.close();db.close();vi.useRealTimers();});
it('does not accept unsaved, stale, cross-account or free-form queries, and sends no personal data',async()=>{
  expect(isAllowedPublicRequest('POST','/api/itinerary/background')).toBe(false);
  expect(monitor.request(status)).toEqual({count:2});
  for(const change of [{id:crypto.randomUUID()},{version:2},{archive:digest('account:two')},{queries:[ticket.query]},{owner}])
    expect(()=>monitor.request({...start,...change})).toThrow();
  expect(lookup).not.toHaveBeenCalled();
  monitor.request(start);await monitor.scan();
  expect(lookup.mock.calls[0][0]).toEqual({archive,queries:[ticket.query],hotels:[{...hotel.query,city:'杭州',maxNight:null}]});
  expect(lookup.mock.calls[0][2]).toBe(owner);
  expect(store.personal.all('account:two','alert')).toEqual([]);
  const rows=store.personal.all('account:one','alert');
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).toContain('降 ¥20');
  expect(JSON.stringify(rows)).not.toMatch(/义乌|杭州|私人|私密|测试路/);
  expect(deliver).toHaveBeenCalledWith(owner);
});
it('skips linked orders, unrecognised stations, expired tickets and reference-only room rates',()=>{
  const p=structuredClone(plan);
  p.origin=p.legs[0].ticket!.query.from='义乌市测试街道8号';
  p.legs[2].hotel!.offer.kind='reference';
  expect(tripWatchBatch(p,archive,now).targets).toHaveLength(0);
  const booked=structuredClone(plan);
  booked.legs[0].entry={id:crypto.randomUUID(),updatedAt:checkedAt};
  expect(tripWatchBatch(booked,archive,now).input.queries).toEqual([]);
  expect(tripWatchBatch(plan,archive,Date.parse(date+'T01:00Z')).targets).toHaveLength(0);
});
it('requires equivalent terms, ignores stale quotes and compares full-stay totals',async()=>{
  const quote=tripWatchBatch(plan,archive,now);
  const rate={...hotel.offer,nightly:250,total:500};
  const result=reply(30);
  result.hotels=[{query:quote.input.hotels[0],checkedAt,offers:[rate],notices:[]}];
  result.results[0].offers[0].seat='商务座';
  expect(quote.targets[0].quote(result,now)).toBeNull();
  expect(quote.targets[1].quote(result,now+900000)).toBeUndefined();
  lookup.mockResolvedValueOnce(result);
  monitor.request(start);await monitor.scan();
  expect(monitor.request(status).summary).toContain('整单比保存时降 ¥100');
  rate.terms={room:'景观房'};
  expect(quote.targets[1].quote(result,now)).toBeNull();
  expect(deliver).toHaveBeenCalledTimes(1);
});
it('does not bypass cooldown on repeated toggles, deduplicates alerts and expires in 24 hours',async()=>{
  monitor.request(start);await monitor.scan();
  monitor.request(stop);monitor.request(start);await monitor.scan();
  expect(lookup).toHaveBeenCalledTimes(1);
  vi.setSystemTime(now+period);await monitor.scan();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(deliver).toHaveBeenCalledTimes(1);
  vi.setSystemTime(now+86400000);await monitor.scan();
  expect(monitor.request(status)).toEqual({count:2});
  expect(lookup).toHaveBeenCalledTimes(2);
});
it('reports a returning quote but never claims a sell-out when a source fails',async()=>{
  lookup.mockResolvedValueOnce({results:[]}).mockImplementationOnce(async()=>reply(60))
    .mockImplementationOnce(async()=>reply(null)).mockImplementationOnce(async()=>reply(60));
  monitor.request(start);await monitor.scan();
  vi.setSystemTime(now+period);await monitor.scan();
  expect(deliver).not.toHaveBeenCalled();
  vi.setSystemTime(now+2*period);await monitor.scan();
  vi.setSystemTime(now+3*period);await monitor.scan();
  expect(monitor.request(status).summary).toContain('重新查到报价');
  expect(deliver).toHaveBeenCalledTimes(1);
});
it.each(['stop','switch','disconnect','edit','delete'])('cancels an in-flight check after %s and discards late results',async action=>{
  let finish!:(r:TravelResponse)=>void;
  lookup.mockImplementationOnce(()=>new Promise<TravelResponse>(resolve=>{finish=resolve;}));
  monitor.request(start);
  if(action==='stop')monitor.request(stop);
  if(action==='switch')host='account:two';
  if(action==='disconnect')host='';
  if(action==='edit')save({...plan,version:1,budget:1200});
  if(action==='delete')store.change(owner,{requestId:crypto.randomUUID(),change:{kind:'delete-plan',...body}});
  monitor.reconcile();
  expect(lookup.mock.calls[0][1].aborted).toBe(true);
  finish(reply(10));await monitor.scan();
  host=owner;vi.setSystemTime(now+period);await monitor.scan();
  expect(deliver).not.toHaveBeenCalled();
  expect(lookup).toHaveBeenCalledTimes(1);
});
it('uses a canonical international airport with terminal and respects the local departure time',()=>{
  const flight:TicketChoice={checkedAt,query:{...ticket.query,mode:'飞机',from:'东京成田机场T1',to:'上海浦东国际机场'},
    offer:{...ticket.offer,from:'NRT',to:'PVG',fromZone:'Asia/Tokyo',toZone:'Asia/Shanghai',number:'9C6218'}};
  const p=tripPlan.parse({...plan,origin:flight.query.from,legs:[{...newLeg(flight.query.to),mode:'飞机',at:date+'T09:00',travel:120,ticket:flight}]});
  const departure=Date.parse(date+'T00:00:00Z');
  expect(tripWatchBatch(p,archive,departure-1).input.queries[0]).toMatchObject({from:'NRTT1',to:'PVG'});
  expect(tripWatchBatch(p,archive,departure).input.queries).toEqual([]);
});
it('does not mistake another platform replying for the original source becoming unavailable',async()=>{
  const other=reply(50);other.results[0].offers[0].source='携程火车票';
  lookup.mockResolvedValueOnce(other).mockImplementationOnce(async()=>reply(60));
  monitor.request(start);await monitor.scan();
  vi.setSystemTime(now+period);await monitor.scan();
  expect(deliver).not.toHaveBeenCalled();
});
it('limits simultaneous watches, preserves cooldown for a stopped plan, and shuts down cleanly',async()=>{
  monitor.request(start);await monitor.scan();
  const ids=Array.from({length:3},()=>crypto.randomUUID());
  for(const id of ids)save({...plan,id});
  for(const id of ids.slice(0,2)){monitor.request({...start,id});await monitor.scan();}
  expect(()=>monitor.request({...start,id:ids[2]})).toThrow('三份计划');
  await monitor.close();
  expect(()=>monitor.request(start)).toThrow();
  vi.setSystemTime(now+period);await monitor.scan();
  expect(lookup).toHaveBeenCalledTimes(3);
});
