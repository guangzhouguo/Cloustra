import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {tourmindEnabled,tourmindPost} from '../src/server/travel/tourmind';
import {tourmindConnections} from '../src/server/travel/tourmind-connections';
import {serviceMinutes,serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/tourmind',()=>({tourmindEnabled:vi.fn(),tourmindPost:vi.fn()}));
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-16T03:00:00Z'));
  vi.mocked(tourmindEnabled).mockReturnValue(true);
});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
const signal=new AbortController().signal;
const query:TravelQuery={mode:'飞机',from:'成都天府国际机场',to:'KIX',date:'2027-01-30',people:4,bag:true};
const journey={index:1,departure_airport:'TFU',arrival_airport:'KIX',transfer_count:1,duration_minutes:1025};
const a={group:1,index:1,airline:'XY',flight_no:'1234',cabin_class:'Y',available_seats:4,
  departure_airport:'TFU',arrival_airport:'PEK',departure_terminal:'T2',arrival_terminal:'T2',
  departure_time:'2027-01-30 18:30:00',arrival_time:'2027-01-30 20:55',duration_minutes:145};
const b={...a,index:2,flight_no:'456',departure_airport:'PEK',arrival_airport:'KIX',departure_terminal:'3',arrival_terminal:'1',
  departure_time:'2027-01-31 08:45',arrival_time:'2027-01-31T12:35',duration_minutes:170};
const bag={segment_index:1,passenger_type:'adult',type:'checked',pieces:1,weight_kg:23};
const secondBag={...bag,segment_index:2,weight_kg:20};
const row={offer_id:'private-offer',currency:'CNY',total_price:'6401',adult_fare:'1400.25',adult_tax:'200',
  adults:4,children:0,infants:0,journeys:[journey],segments:[a,b],baggage:[bag,secondBag]};
function reply(...offers:unknown[]){
  vi.mocked(tourmindPost).mockResolvedValueOnce({code:0,data:{offers,total:offers.length}});
}

it('requests one four-adult economy connection and preserves both local clocks, combined fare and transfer warnings',async()=>{
  reply(row);
  const offers=await tourmindConnections(query,signal);
  expect(tourmindPost).toHaveBeenCalledExactlyOnceWith('search_flights',{
    trip_type:'one_way',flight_type:'transfer',cabin_class:'Y',adults:4,children:0,infants:0,
    legs:[{departure:'TFU',arrival:'KIX',departure_date:query.date}],
  },signal);
  expect(offers).toHaveLength(1);
  const o=serviceOffer.parse(offers[0]);
  expect(o).toMatchObject({number:'XY1234 + XY456',source:'TourMind',price:1600.25,taxIncluded:true,bag:'含托运 1 件 20 公斤',
    days:1,from:'TFU T2',to:'KIX T1',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',depart:'18:30',arrive:'12:35'});
  expect(serviceMinutes(o)).toBe(1025);
  expect(o.via).toBe('经 PEK 转机 · 停留 11小时50分 · 隔夜 · 换航站楼');
  expect(o.policy).toMatch(/XY1234.*20:55 PEK T2.*XY456.*2027-01-31 08:45 PEK T3.*12:35 KIX T1.*Google Flights/);
  expect(new URL(o.url).searchParams.get('q')).toContain('TFU to KIX via PEK on 2027-01-30');
  expect(JSON.stringify(o)).not.toContain('private-offer');
});

it('excludes insufficient seats, mismatched passenger prices, currency, cabins, tickets and flight times',async()=>{
  reply(...[{adults:3},{children:1},{infants:1},{currency:'USD'},{total_price:'1600.25'},{total_price:'6401.04'},
    {adult_tax:'-1'},{journeys:[journey,journey]},{segments:[a,b,b]},{segments:[a]},{segments:[b,a]}].map(x=>({...row,...x})),
    ...[{transfer_count:0},{transfer_count:2},{duration_minutes:965},{departure_airport:'CTU'}].map(j=>({...row,journeys:[{...journey,...j}]})),
    ...[{group:2},{index:1},{available_seats:3},{departure_airport:'PKX'},{cabin_class:'C'},{duration_minutes:230},
      {departure_time:'2027-01-30 20:55'},{arrival_time:'2027-02-30 12:35'},{arrival_airport:'ITM'},{flight_no:'0000'}]
      .map(s=>({...row,segments:[a,{...b,...s}]})),
    {...row,segments:[{...a,available_seats:3},b]}, {...row,segments:[{...a,departure_time:'2027-01-29 18:30'},b]});
  expect(await tourmindConnections(query,signal)).toEqual([]);
});

it('keeps city searches separate from mandatory airports and terminal restrictions',async()=>{
  reply(row);
  expect(await tourmindConnections({...query,from:'成都',to:'大阪'},signal)).toHaveLength(1);
  expect(vi.mocked(tourmindPost).mock.calls[0][1]).toMatchObject({legs:[{departure:'CTU',arrival:'OSA'}]});
  for(const c of [{from:'成都双流国际机场'},{from:'TFU T1'},{to:'KIX T2'},{date:'2027-01-31'}]){
    reply(row);
    expect(await tourmindConnections({...query,...c},signal)).toEqual([]);
  }
  reply(row);
  expect(await tourmindConnections({...query,from:'TFU T2',to:'KIX T1'},signal)).toHaveLength(1);
});

it('requires an unambiguous adult checked allowance on each leg, prefers 20kg coverage when requested',async()=>{
  const light={...row,total_price:'6000',adult_fare:'1300',baggage:[bag,{...secondBag,weight_kg:15}]};
  for(const offers of [[light,row],[row,light]]){
    reply(...offers);
    expect(await tourmindConnections(query,signal)).toMatchObject([{price:1600.25,bag:'含托运 1 件 20 公斤'}]);
    reply(...offers);
    expect(await tourmindConnections({...query,bag:false},signal)).toMatchObject([{price:1500,bag:'含托运 1 件 15 公斤'}]);
  }
  for(const baggage of [[bag],[bag,secondBag,secondBag],[bag,{...secondBag,passenger_type:'child'}],[bag,{...secondBag,type:'carry_on'}]]){
    reply({...row,baggage});
    expect((await tourmindConnections(query,signal))[0].bag).toBeUndefined();
  }
  reply({...row,baggage:[bag,{...secondBag,pieces:0,weight_kg:0}]});
  expect((await tourmindConnections(query,signal))[0].bag).toBe('不含免费托运');
});

it('honors existing route and provider gates, aborts and rejects stale departures',async()=>{
  vi.mocked(tourmindEnabled).mockReturnValueOnce(false);
  expect(await tourmindConnections(query,signal)).toEqual([]);
  for(const change of [{mode:'高铁'} as const,{to:'TFU'},{date:'2028-02-01'},{date:'2026-12-01'}]){
    expect(await tourmindConnections({...query,...change},signal)).toEqual([]);
  }
  await expect(tourmindConnections(query,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(tourmindPost).not.toHaveBeenCalled();
  vi.setSystemTime(new Date('2027-01-30T10:31:00Z'));
  reply(row);
  expect(await tourmindConnections(query,signal)).toEqual([]);
});

it('distinguishes an empty response from an error without propagating supplier payloads',async()=>{
  reply();
  expect(await tourmindConnections(query,signal)).toEqual([]);
  for(const data of [{code:1,message:'private'}, {code:0,data:{offers:[row],total:0}}]){
    vi.mocked(tourmindPost).mockResolvedValueOnce(data);
    await expect(tourmindConnections(query,signal)).rejects.toThrow(/^TourMind 暂时无法核实中转航班。$/);
  }
});
