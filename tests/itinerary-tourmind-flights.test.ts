import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {tourmindPost} from '../src/server/travel/tourmind';
import {supportsTourmindFlights,tourmindFlights} from '../src/server/travel/tourmind-flights';
import {serviceMinutes,serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/tourmind',()=>({tourmindPost:vi.fn()}));
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-14T01:00:00Z'));});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
const signal=new AbortController().signal;
const query:TravelQuery={mode:'飞机',from:'上海浦东国际机场',to:'东京成田国际机场',date:'2027-01-17',people:2,bag:false};
const journey={index:1,departure_airport:'PVG',arrival_airport:'NRT',transfer_count:0,duration_minutes:185};
const segment={...journey,index:1,group:1,airline:'IJ',flight_no:'6',cabin_class:'Y',available_seats:9,
  departure_time:'2027-01-17 08:55',arrival_time:'2027-01-17 13:00',departure_terminal:'',arrival_terminal:''};
const bag={segment_index:1,passenger_type:'adult',type:'checked',pieces:0,weight_kg:0};
const row={offer_id:'private-offer',currency:'CNY',total_price:'2520.28',adult_fare:'714.14',adult_tax:'546',
  adults:2,children:0,infants:0,journeys:[journey],segments:[segment],baggage:[bag]};
function reply(...offers:unknown[]){
  vi.mocked(tourmindPost).mockResolvedValueOnce({code:0,data:{offers,total:offers.length}});
}
it('sends only the itinerary and full adult count, reconciles the party total and links to a separate public search',async()=>{
  reply({...row,total_price:'2522',adult_fare:'715'},row,row);
  const offers=await tourmindFlights(query,signal);
  expect(tourmindPost).toHaveBeenCalledWith('search_flights',{
    trip_type:'one_way',flight_type:'direct',cabin_class:'Y',adults:2,children:0,infants:0,
    legs:[{departure:'PVG',arrival:'NRT',departure_date:'2027-01-17'}],
  },signal);
  expect(offers).toHaveLength(1);
  const o=serviceOffer.parse(offers[0]);
  expect(o).toMatchObject({number:'IJ6',source:'TourMind',price:1260.14,taxIncluded:true,bag:'不含免费托运',days:0});
  expect(serviceMinutes(o)).toBe(185);
  expect(o.policy).toMatch(/Google Flights/);
  expect(new URL(o.url).searchParams.get('q')).toContain('PVG to NRT on 2027-01-17');
  expect(JSON.stringify(o)).not.toContain('private-offer');
});
it('checks terminal restrictions and prefers a fare with verified adult checked baggage when requested',async()=>{
  const s={...segment,departure_terminal:'T2',arrival_terminal:'1'};
  const included={...row,segments:[s],total_price:'2800',adult_fare:'854',baggage:[{...bag,pieces:1,weight_kg:20}]};
  reply({...row,segments:[s]}, {...included,baggage:[{...bag,passenger_type:'child',pieces:1}]},
    {...included,baggage:[{...bag,segment_index:2,pieces:1}]},{...included,baggage:[]},included);
  const q={...query,bag:true,from:'上海浦东国际机场二号航站楼',to:'NRT T1'};
  expect(await tourmindFlights(q,signal)).toMatchObject([{price:1400,from:'PVG T2',to:'NRT T1',bag:'含托运 1 件 20 公斤'}]);
  reply(row,included);
  expect(await tourmindFlights({...q,from:'PVG T1'},signal)).toEqual([]);
});
it('托运时优先满足 20 公斤的同班报价，另付或额度待核时保留已核含税价',async()=>{
  const q={...query,bag:true};
  const light={...row,baggage:[{...bag,pieces:1,weight_kg:15}]};
  const included={...row,adult_fare:'854',total_price:'2800',baggage:[{...bag,weight_kg:20}]};
  for(const offers of [[light,included],[included,light]]){
    reply(...offers);
    expect(await tourmindFlights(q,signal)).toMatchObject([{price:1400,bag:'含托运 20 公斤'}]);
  }
  reply(row);
  expect(await tourmindFlights(q,signal)).toMatchObject([{price:1260.14,bag:'不含免费托运',taxIncluded:true}]);
  reply({...row,baggage:[{...bag,passenger_type:'child',weight_kg:20}]});
  const [unknown]=await tourmindFlights(q,signal);
  expect(unknown.price).toBe(1260.14);
  expect(unknown.bag).toBeUndefined();
});
it('preserves local overnight dates and rejects incoherent durations across zones',async()=>{
  const night={...segment,departure_time:'2027-01-17 23:55',arrival_time:'2027-01-18 04:00'};
  reply({...row,segments:[night]});
  const [o]=await tourmindFlights({...query,from:'上海',to:'东京'},signal);
  expect(o).toMatchObject({depart:'23:55',arrive:'04:00',days:1,fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo'});
  expect(serviceMinutes(o)).toBe(185);
  expect(vi.mocked(tourmindPost).mock.calls[0][1]).toMatchObject({legs:[{departure:'SHA',arrival:'TYO'}]});
  reply({...row,segments:[{...night,duration_minutes:245}],journeys:[{...journey,duration_minutes:245}]});
  expect(await tourmindFlights(query,signal)).toEqual([]);
});
it('retains negative arrival offsets across the date line and excludes same-day flights that have departed',async()=>{
  const route={departure_airport:'NRT',arrival_airport:'HNL',duration_minutes:435};
  reply({...row,journeys:[{...journey,...route}],segments:[{...segment,...route,
    departure_time:'2027-01-17 00:30',arrival_time:'2027-01-16 12:45'}]});
  const [o]=await tourmindFlights({...query,from:'NRT',to:'HNL'},signal);
  expect(o.days).toBe(-1);
  expect(serviceMinutes(o)).toBe(435);
  vi.setSystemTime(new Date('2027-01-17T01:00:00Z'));
  reply(row);
  expect(await tourmindFlights(query,signal)).toEqual([]);
});
it('rejects unsupported currencies, malformed fares, insufficient seats, mismatched legs, connections and stale dates',async()=>{
  reply(...[{currency:'USD'},{children:1},{infants:1},{adults:1},{adult_tax:'-1'},{total_price:'2520.29'},
    {total_price:'2.5e3'},{adult_fare:'714.141'},{journeys:[journey,journey]},{segments:[segment,segment]},
    {journeys:[{...journey,transfer_count:1}]},{journeys:[{...journey,arrival_airport:'HND'}]},
    {journeys:[{...journey,departure_airport:'SHA'}],segments:[{...segment,departure_airport:'SHA'}]}]
    .map(diff=>({...row,...diff})),...[{available_seats:1},{flight_no:'<script>'},{airline:'??'},{cabin_class:'C'},
      {group:2},{departure_time:'2027-01-16 08:55'},{arrival_time:'2027-01-17 13:01'},{arrival_time:'2027-02-30 13:00'}]
      .map(diff=>({...row,segments:[{...segment,...diff}]})));
  expect(await tourmindFlights(query,signal)).toEqual([]);
});
it('limits outbound searches to valid dates at the departure airport, and honours cancellation',async()=>{
  for(const q of [{...query,to:'浦东机场'},{...query,from:'未知'},{...query,mode:'火车' as const},
    {...query,date:'2026-12-13'},{...query,date:'2027-12-15'},{...query,date:'2027-02-29'},{...query,people:0}]){
    expect(supportsTourmindFlights(q)).toBe(false);
    expect(await tourmindFlights(q,signal)).toEqual([]);
  }
  expect(supportsTourmindFlights({...query,date:'2027-12-14'})).toBe(true);
  await expect(tourmindFlights(query,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(tourmindPost).not.toHaveBeenCalled();
});
it('distinguishes an empty inventory from a refusal or a malformed response and does not expose upstream data',async()=>{
  reply();
  expect(await tourmindFlights(query,signal)).toEqual([]);
  vi.mocked(tourmindPost).mockResolvedValueOnce({code:401,message:'private',data:{offers:[row],total:1}})
    .mockResolvedValueOnce({code:0,data:{offers:'invalid',total:1}});
  for(let n=0;n<2;n++)await expect(tourmindFlights(query,signal)).rejects.toThrow('TourMind 暂时无法核实航班。');
});
