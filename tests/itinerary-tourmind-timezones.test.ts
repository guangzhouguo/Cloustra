import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {tourmindFlights} from '../src/server/travel/tourmind-flights';
import {tourmindPost} from '../src/server/travel/tourmind';
import {serviceMinutes,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/tourmind',()=>({tourmindPost:vi.fn()}));
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-16T01:00:00Z'));});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});

const query:TravelQuery={mode:'飞机',from:'新加坡樟宜机场',to:'曼谷素万那普机场',date:'2027-01-20',people:1,bag:false};
const route={departure_airport:'SIN',arrival_airport:'BKK',duration_minutes:95};
const example={...route,index:1,group:1,cabin_class:'Y',available_seats:5,airline:'TR',flight_no:'636',
  departure_time:'2027-01-20 17:40',arrival_time:'2027-01-20 19:15'};
const second={...example,flight_no:'610',departure_time:'2027-01-20 16:00',arrival_time:'2027-01-20 17:35'};
function fare(s:typeof example){
  const {departure_airport,arrival_airport,duration_minutes}=s;
  const journey={index:1,departure_airport,arrival_airport,transfer_count:0,duration_minutes};
  return {adults:1,children:0,infants:0,currency:'CNY',adult_tax:'353.65',adult_fare:'246.08',total_price:'599.73',
    journeys:[journey],segments:[s]};
}
function run(offers:ReturnType<typeof fare>[],q=query){
  vi.mocked(tourmindPost).mockResolvedValueOnce({code:0,data:{offers,total:offers.length}});
  return tourmindFlights(q,new AbortController().signal);
}
it('uses the actual elapsed time when multiple services from one airline use local clock differences',async()=>{
  const out=await run([fare(example),fare(second),fare({...second,airline:'TG'}),fare({...second,arrival_airport:'DMK'})]);
  expect(out).toMatchObject([{number:'TR636',depart:'17:40',arrive:'19:15',days:0,from:'SIN',to:'BKK',price:599.73,taxIncluded:true},
    {number:'TR610',depart:'16:00',arrive:'17:35',days:0}]);
  expect(out.map(serviceMinutes)).toEqual([155,155]);
  expect(out.every(o=>o.policy?.includes('时区'))).toBe(true);
});
it('requires exact clock evidence from independent departures, never counting fare variants or rejected rows',async()=>{
  const base=fare(second);
  for(const other of [fare(example),fare({...second,flight_no:'0636'}),fare({...example,flight_no:'785'}),
    fare({...second,airline:'TG'}),fare({...second,arrival_airport:'DMK'}),fare({...second,arrival_time:'2027-01-20 17:36'}),
    fare({...second,available_seats:0}),{...base,total_price:'599.72'},
    {...base,journeys:[{...base.journeys[0],duration_minutes:155}]}]){
    expect(await run([fare(example),other])).toEqual([]);
  }
  const [normal]=await run([fare({...example,duration_minutes:155})]);
  expect(serviceMinutes(normal)).toBe(155);
  expect(normal.policy).not.toContain('时区');
});
it('retains the arrival date crossing midnight going east and rejects DST folds and skipped times',async()=>{
  const back={...example,departure_airport:'BKK',arrival_airport:'SIN',duration_minutes:215,
    departure_time:'2027-01-20 22:20',arrival_time:'2027-01-21 01:55'};
  const day={...back,flight_no:'611',departure_time:'2027-01-20 18:35',arrival_time:'2027-01-20 22:10'};
  const out=await run([fare(back),fare(day)],{...query,from:'BKK',to:'SIN'});
  expect(out.map(o=>o.days)).toEqual([1,0]);
  expect(out.map(serviceMinutes)).toEqual([155,155]);
  for(const [date,hour] of [['2027-11-07','01'],['2027-03-14','02']]){
    const rows=['10','20'].map((n,i)=>fare({...example,flight_no:String(102+i),departure_airport:'JFK',arrival_airport:'LHR',
      duration_minutes:720,departure_time:date+' '+hour+':'+n,arrival_time:date+' '+(Number(hour)+12)+':'+n}));
    expect(await run(rows,{...query,from:'JFK',to:'LHR',date})).toEqual([]);
  }
});
