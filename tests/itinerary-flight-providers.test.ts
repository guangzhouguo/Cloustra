import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {extraFlights,supportsDeals,supportsExtra,tripDeals} from '../src/server/travel/flight-providers';
import {publicPage} from '../src/server/travel/public-page';
import {serviceMinutes,serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-14T01:00:00Z'));});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
const signal=new AbortController().signal;
const query:TravelQuery={mode:'飞机',from:'上海浦东国际机场',to:'东京成田国际机场',date:'2026-12-16',people:2,bag:true};
const base='https://hk.trip.com/flights/shanghai-to-tokyo/airfares-sha-tyo/';
const deal={
  '@type':'Flight','@id':base+'#flight-ij004-20261216093000000',flightNumber:'IJ004',provider:{name:'春秋航空',iataCode:'IJ'},
  departureAirport:{iataCode:'PVG'},arrivalAirport:{iataCode:'NRT'},isNonstop:true,
  departureTime:'2026-12-16T09:30:00.000Z',arrivalTime:'2026-12-16T13:30:00.000Z',estimatedFlightDuration:'PT3H',
  offers:{'@type':'Offer',price:800,priceCurrency:'CNY',availability:'https://schema.org/InStock',validFrom:'2026-12-13',priceValidUntil:'2026-12-14',
    url:'https://hk.trip.com/flights/shanghai-to-tokyo/tickets-sha-tyo/?ddate=2026-12-16&flighttype=s&recentviewflt=ij004&recentviewprice=800&from=seo'},
};
const graph=(rows:unknown[])=>'<script type="application/ld+json">'+JSON.stringify({'@graph':rows})+'</script>';
function spring(dep='PVG',arr='NRT',d='15:00',a='17:40',day='周三'){
  const port=(code:string)=>'<a href="https://flights.ch.com/flight-date/airport-'+code+'/">'+code+'</a>';
  return '<table><tr><td>航线</td><td>'+d+' (起飞) '+a+' (到达)</td><td>'+port(dep)+port(arr)+'</td>'+
    '<td>9C6217</td><td>'+day+'</td><td>2026-10-25 (开始) 2027-03-27 (结束)</td></tr></table>';
}
it('filters unsupported routes locally without opening any site',async()=>{
  for(const q of [{...query,mode:'高铁' as const},{...query,to:'未知地点'},{...query,to:'浦东机场'}]){
    expect(supportsDeals(q)).toBe(false);expect(supportsExtra(q)).toBe(false);
    expect(await tripDeals(q,signal)).toEqual([]);expect(await extraFlights(q,signal)).toEqual([]);
  }
  expect(publicPage).not.toHaveBeenCalled();
});
it('accepts a single dated CNY one-way deal and verifies displayed airport clocks across time zones',async()=>{
  vi.mocked(publicPage).mockResolvedValueOnce(graph([deal,deal]));
  const rows=await tripDeals(query,signal);
  expect(publicPage).toHaveBeenCalledWith(base+'?curr=CNY',signal);
  expect(rows).toHaveLength(1);
  const row=serviceOffer.parse(rows[0]);
  expect(row).toMatchObject({source:'Trip.com',price:800,number:'IJ004',from:'PVG',to:'NRT',depart:'17:30',arrive:'21:30',days:0});
  expect(serviceMinutes(row)).toBe(180);
  expect(row.url).toBe(base+'?curr=CNY');
  expect(publicPage).toHaveBeenCalledTimes(1);
});
it('uses complementary airport-specific dates only on a genuine city listing that misses the requested fare',async()=>{
  const airport='https://hk.trip.com/flights/airport-pvg-nrt/';
  const miss=graph([deal]).replaceAll('2026-12-16','2026-12-17');
  const detail=graph([deal]).replace(base,airport);
  vi.mocked(publicPage).mockResolvedValueOnce(miss).mockResolvedValueOnce(detail);
  const rows=await tripDeals(query,signal);
  expect(publicPage).toHaveBeenNthCalledWith(2,airport+'?curr=CNY',expect.any(AbortSignal));
  expect(rows).toMatchObject([{source:'Trip.com',date:query.date,number:'IJ004',price:800,url:airport+'?curr=CNY'}]);
  vi.mocked(publicPage).mockResolvedValueOnce(miss).mockResolvedValueOnce(detail.replace('recentviewprice=800','recentviewprice=801'));
  expect(await tripDeals(query,signal)).toEqual([]);
  expect(publicPage).toHaveBeenCalledTimes(4);
});
it('never retries on a refused or unrecognized page or guesses a single airport for a city',async()=>{
  vi.mocked(publicPage).mockRejectedValueOnce(Object.assign(Error('refused'),{httpStatus:429}));
  await expect(tripDeals(query,signal)).rejects.toMatchObject({httpStatus:429});
  vi.mocked(publicPage).mockResolvedValueOnce('<html>Verify</html>');
  expect(await tripDeals(query,signal)).toEqual([]);
  vi.mocked(publicPage).mockResolvedValueOnce(graph([deal]).replaceAll('2026-12-16','2026-12-17'));
  expect(await tripDeals({...query,from:'上海',to:'东京'},signal)).toEqual([]);
  expect(publicPage).toHaveBeenCalledTimes(3);
});
it('rejects round trips, calendars, stale or restricted deals, wrong airports, dates, currencies and durations',async()=>{
  const invalid=[{'@type':'AggregateOffer',lowPrice:100},{...deal,'@id':base+'#rt-out-ij004'}, {...deal,isNonstop:false},
    {...deal,arrivalAirport:{iataCode:'HND'}},{...deal,estimatedFlightDuration:'PT4H'},{...deal,departureTime:'2026-12-17T09:30:00.000Z'},
    ...[{priceCurrency:'HKD'},{priceValidUntil:'2026-12-13'},{price:650},{availability:'https://schema.org/SoldOut'},
      {url:deal.offers.url.replace('12-16','12-17')},{url:deal.offers.url.replace('hk.trip.com','untrusted.example')}]
      .map(fields=>({...deal,offers:{...deal.offers,...fields}}))];
  vi.mocked(publicPage).mockResolvedValueOnce(graph(invalid));
  expect(await tripDeals(query,signal)).toEqual([]);
});
it('checks exact airport, operating day and season on the public airline timetable, always leaving price unknown',async()=>{
  vi.mocked(publicPage).mockResolvedValueOnce(spring()+spring('PVG','HND')+spring('PVG','NRT','14:00','16:40','周二')
    +spring('PVG','NRT','08:00','10:40').replace('2027-03-27','2026-12-15'));
  const rows=await extraFlights(query,signal);
  expect(publicPage).toHaveBeenCalledWith('https://flights.ch.com/flight-date/SHA-TYO/',signal);
  expect(rows).toHaveLength(1);
  expect(serviceOffer.parse(rows[0])).toMatchObject({source:'春秋航空',number:'9C6217',price:null,depart:'15:00',arrive:'18:40',days:0});
  expect(serviceMinutes(rows[0])).toBe(160);
});
it('converts a late departure to the next local day before matching the requested date',async()=>{
  vi.mocked(publicPage).mockResolvedValueOnce(spring('NRT','PVG','23:30','03:00','周二').replace('9C6217','9C6218'));
  const rows=await extraFlights({...query,from:'NRT',to:'PVG'},signal);
  expect(rows).toMatchObject([{number:'9C6218',date:'2026-12-16',depart:'00:30',arrive:'03:00',days:0}]);
  expect(serviceMinutes(rows[0])).toBe(210);
});
it('uses the Sapporo city code for a New Chitose flight without substituting the airport or date',async()=>{
  const route={...query,from:'HND',to:'CTS'};
  expect(supportsDeals(route)).toBe(true);
  vi.mocked(publicPage).mockResolvedValueOnce(graph([]));
  await tripDeals(route,signal);
  expect(publicPage).toHaveBeenCalledWith('https://hk.trip.com/flights/tokyo-to-sapporo/airfares-tyo-spk/?curr=CNY',signal);
});

it('can use exact airport pairs beyond the city directory while checking the provider references and booking link',async()=>{
  const route={...query,from:'PVG',to:'OKA'};
  const page='https://hk.trip.com/flights/airport-pvg-oka/';
  const ref='https://hk.trip.com/flights/#airport/';
  const row={...deal,'@id':page+'#flight-ij004',departureAirport:{'@id':ref+'PVG'},arrivalAirport:{'@id':ref+'OKA'},
    offers:{...deal.offers,url:deal.offers.url.replace('to-tokyo','to-okinawa').replace('sha-tyo','sha-oka')+'&dairportcode=PVG&aairportcode=OKA'}};
  vi.mocked(publicPage).mockResolvedValueOnce(graph([row]));
  expect(await tripDeals(route,signal)).toMatchObject([{from:'PVG',to:'OKA',price:800}]);
  expect(publicPage).toHaveBeenCalledWith(page+'?curr=CNY',signal);
  vi.mocked(publicPage).mockResolvedValueOnce(graph([
    {...row,departureAirport:{'@id':ref+'HND',iataCode:'PVG'}},
    {...row,arrivalAirport:{'@id':'https://example.org/#airport/OKA'}},
    {...row,offers:{...row.offers,url:row.offers.url+'&rdate=2026-12-24'}},
    {...row,offers:{...row.offers,url:row.offers.url.replace('aairportcode=OKA','aairportcode=KIX')}},
  ]));
  expect(await tripDeals(route,signal)).toEqual([]);
});
