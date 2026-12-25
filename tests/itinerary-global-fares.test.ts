import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {globalDeals,supportsGlobalDeals} from '../src/server/travel/flight-providers';
import {currencyRate} from '../src/server/travel/currency-rate';
import {publicPage} from '../src/server/travel/public-page';
import {bookingUrl,serviceOffer,ticketChoice,type TravelQuery} from '../src/shared/trip-services';
import {quoteSites} from '../src/client/itinerary/quote-sources';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
const page=vi.mocked(publicPage),signal=new AbortController().signal;
const query:TravelQuery={mode:'飞机',from:'伦敦希思罗机场',to:'法兰克福机场',date:'2027-01-18',people:1,bag:true};
const base='https://www.trip.com/flights/',url=base+'airport-lhr-fra/';
const rates='https://api.frankfurter.dev/v2/rates?base=CNY';
const link=base+'london-to-frankfurt/tickets-lon-fra/?ddate=2027-01-18&flighttype=s&recentviewflt=ba910&recentviewprice=72&dairportcode=LHR&aairportcode=FRA';
const flight={'@type':'Flight','@id':url+'#flight-ba910-20270118112500000',flightNumber:'BA910',isNonstop:true,
  provider:{name:'British Airways',iataCode:'BA'},departureAirport:{'@id':base+'#airport/LHR'},arrivalAirport:{'@id':base+'#airport/FRA'},
  departureTime:'2027-01-18T11:25:00.000Z',arrivalTime:'2027-01-18T14:05:00.000Z',estimatedFlightDuration:'PT1H40M',
  offers:{'@type':'Offer',price:72,priceCurrency:'GBP',url:link,availability:'https://schema.org/InStock',validFrom:'2026-12-14',priceValidUntil:'2026-12-15'}};
const graph=(rows:unknown[])=>'<script type="application/ld+json">'+JSON.stringify({'@graph':rows})+'</script>';
const rate={date:'2026-12-14',base:'CNY',quote:'GBP',rate:0.125};
let serial=0;
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(Date.parse('2026-12-15T00:30:00Z')+(++serial)*3600001);
  vi.stubEnv('CLOUSTRA_GLOBAL_DEALS_LIVE','1');
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.resetAllMocks();});

it('keeps GBP, reference date and CNY estimate bound to a single nonstop fare and both named airports',async()=>{
  page.mockResolvedValueOnce(graph([flight])).mockResolvedValueOnce(JSON.stringify([rate]));
  const [offer]=await globalDeals(query,signal);
  expect(page.mock.calls.map(c=>c[0])).toEqual([url+'?curr=GBP',rates]);
  expect(offer).toMatchObject({source:'Trip.com 国际站',from:'LHR',to:'FRA',date:query.date,depart:'19:25',arrive:'22:05',
    price:576,foreign:{currency:'GBP',amount:72,asOf:rate.date,rate:8}});
  expect(offer.bag).toBeUndefined();
  expect(ticketChoice.safeParse({query,offer,checkedAt:new Date().toISOString()}).success).toBe(true);
  for(const change of [{price:72},{source:'LCCjp'},{url:offer.url+'&debug=1'},{url:url+'?curr=EUR'},{from:'LGW'},
    {foreign:{...offer.foreign,rate:undefined}},{foreign:{...offer.foreign,amount:72.001}}])
    expect(serviceOffer.safeParse({...offer,...change}).success).toBe(false);
  expect(bookingUrl(url+'?curr=GBP&key=test')).toBe(false);
});
it('rejects changed airports, cross-storefront references, stale dates, inconsistencies and round-trip teaser links',async()=>{
  page.mockResolvedValue(graph([{...flight,isNonstop:false},{...flight,estimatedFlightDuration:'PT2H40M'},
    {...flight,departureAirport:{'@id':'https://hk.trip.com/flights/#airport/LHR'}},
    ...[{priceCurrency:'USD'},{price:73},{priceValidUntil:'2026-12-13'},{url:link+'&rdate=2027-02-01'},
      {url:link+'&ddate=2027-01-18'},{url:link.replace('=LHR','=LGW')},{url:link.replace('=s&','=r&')}]
      .map(change=>({...flight,offers:{...flight.offers,...change}}))]));
  expect(await globalDeals(query,signal)).toEqual([]);
  expect(page).toHaveBeenCalledTimes(1);
  for(const addition of [{from:'伦敦'},{from:'不明小区'},{date:'2027-02-29'},{from:'上海浦东机场',to:'北京首都机场'}])
    expect(supportsGlobalDeals({...query,...addition})).toBe(false);
});
it('preserves the original amount but no CNY when a reference rate cannot be verified',async()=>{
  page.mockResolvedValueOnce(graph([flight])).mockResolvedValueOnce(JSON.stringify([{...rate,date:'2026-12-01'}]));
  const [o]=await globalDeals(query,signal);
  expect(o.price).toBeNull();
  expect(o.foreign).toEqual({amount:72,currency:'GBP'});
  expect(serviceOffer.safeParse(o).success).toBe(true);
});
it('shares one table across concurrent requests without sending currencies or locations',async()=>{
  page.mockResolvedValue(JSON.stringify([rate,{...rate,quote:'JPY',rate:20},{...rate,quote:'EUR',date:'2099-01-01'},
    {...rate,quote:'CAD',rate:0},{...rate,quote:'HKD'},{...rate,quote:'HKD',rate:1}]));
  const values=await Promise.all(['GBP','JPY','EUR','CAD','HKD','BAD','private address'].map(c=>currencyRate(c,signal)));
  expect(values.map(r=>r?.rate)).toEqual([8,0.05,undefined,undefined,undefined,undefined,undefined]);
  expect(page.mock.calls.map(c=>c[0])).toEqual([rates]);
  expect((await currencyRate('GBP',signal))?.rate).toBe(8);
  expect(page).toHaveBeenCalledTimes(1);
  await expect(currencyRate('GBP',AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
});
it('links to relevant official airline forms without forwarding text or implying a confirmed fare',()=>{
  for(const [from,to,host] of [['MFM','TFU','www.airmacau.com.mo'],['LHR','FRA','www.lufthansa.com'],['LAX','JFK','www.jetblue.com']]){
    const site=quoteSites('飞机',from,to,query.date,[]).find(s=>new URL(s.url).hostname===host);
    expect(site?.url).toBe('https://'+host+'/');
    expect(site).not.toHaveProperty('price');
    expect(site).not.toHaveProperty('prefill');
  }
});
