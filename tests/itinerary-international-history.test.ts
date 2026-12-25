import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {bookingUrl,serviceMinutes,serviceOffer,ticketChoice,type TravelResult} from '../src/shared/trip-services';
import {schedulePlan,tripPlan} from '../src/shared/trip-plan';
import {publicPage} from '../src/server/travel/public-page';
import {addFlightHistory} from '../src/server/travel/flight-history';

const signal=new AbortController().signal;
const query={from:'东京成田机场',to:'上海浦东机场',date:'2027-05-04',mode:'飞机' as const,people:1,bag:true};
const link='/search/TYO0405SHA1?expected_price_currency=cny&search_date=13122026&t=never-copy';
const row={
  origin:'TYO',destination:'SHA',origin_airport:'NRT',destination_airport:'PVG',transfers:0,
  airline:'ZZ',flight_number:'423',duration_to:180,duration:180,price:1280,
  departure_at:'2027-05-04T22:40:00+09:00',link,
};
const request=vi.fn<typeof fetch>();
const result=():TravelResult=>({query:{...query},offers:[],providers:[],checkedAt:new Date().toISOString(),notices:[]});
const answer=(data:unknown[],currency='cny')=>request.mockImplementation(async()=>Response.json({success:true,data,currency}));
async function lookup(){
  const market=result();
  await addFlightHistory(market,signal);
  return market;
}
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
  vi.stubEnv('CLOUSTRA_TRAVELPAYOUTS_TOKEN','private-token');
  vi.stubGlobal('fetch',request);
  answer([row]);
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.useRealTimers();request.mockReset();});

it('requires an opted-in single adult international flight with no priced offer before requesting history',async()=>{
  vi.stubEnv('CLOUSTRA_TRAVELPAYOUTS_TOKEN',undefined);
  await lookup();
  vi.stubEnv('CLOUSTRA_TRAVELPAYOUTS_TOKEN','private-token');
  for(const change of [{people:2},{from:'南京禄口机场'},{mode:'高铁' as const}]){
    const market=result();
    market.query={...query,...change};
    await addFlightHistory(market,signal);
  }
  expect(request).not.toHaveBeenCalled();
  const market=await lookup();
  const offer={...market.offers[0],source:'Trip.com',price:2600,historical:undefined,url:'https://hk.trip.com/'};
  market.offers=[offer];
  await addFlightHistory(market,signal);
  expect(request).toHaveBeenCalledTimes(1);
  expect(market.offers).toEqual([offer]);
});

it('retains the observation day separately from retrieval, converts timezones and never counts an old price as a quote',async()=>{
  const market=await lookup(),offer=market.offers[0];
  expect(market.providers).toEqual([{name:'Aviasales',count:1,failed:false,priced:0}]);
  expect(offer).toMatchObject({source:'Aviasales',number:'ZZ423',depart:'22:40',arrive:'00:40',days:1,
    from:'NRT',to:'PVG',price:null,historical:{seenOn:'2026-12-13',price:1280},
    url:'https://www.aviasales.com/search/NRT0405PVG1',bag:expect.stringContaining('待核')});
  expect(serviceMinutes(offer)).toBe(180);
  const ticket={checkedAt:market.checkedAt,query,offer};
  const plan=tripPlan.parse({...blankPlan(query.date),origin:query.from,legs:[
    {...newLeg(query.to),mode:'飞机',bag:true,ticket,travel:180,at:query.date+'T22:40'},
  ]});
  expect(schedulePlan(plan)).toMatchObject({subtotal:0,missing:1});
  expect(serviceOffer.safeParse({...offer,price:1280}).success).toBe(false);
  expect(serviceOffer.safeParse({...offer,historical:undefined,price:1280}).success).toBe(false);
  expect(ticketChoice.safeParse({...ticket,query:{...query,people:2}}).success).toBe(false);
  expect(ticketChoice.safeParse({...ticket,query:{...query,from:'HND'}}).success).toBe(false);
  expect(JSON.stringify(market)).not.toMatch(/private-token|never-copy/);
});

it('only sends credentials in the authorization header to the exact data endpoint, without baggage or user location',async()=>{
  await lookup();
  const [input,init]=request.mock.calls[0],url=new URL(String(input));
  expect(url.origin+url.pathname).toBe('https://api.travelpayouts.com/aviasales/v3/prices_for_dates');
  expect(Object.fromEntries(url.searchParams)).toEqual({origin:'NRT',destination:'PVG',departure_at:query.date,
    currency:'cny',one_way:'true',direct:'true',limit:'30'});
  expect(init).toMatchObject({redirect:'error',credentials:'omit',headers:{'X-Access-Token':'private-token'}});
  for(const source of ['https://api.travelpayouts.com/other','https://api.travelpayouts.com.example/aviasales/v3/prices_for_dates']){
    await expect(publicPage(source,signal)).rejects.toThrow();
  }
  await publicPage('https://m.ly.com/',signal);
  expect(request.mock.calls.at(-1)![1]?.headers).toBeUndefined();
  expect(bookingUrl('https://www.aviasales.com/search/NRT0405PVG1?next=bad')).toBe(false);
});

it('rejects stale, mismatched, multi-party, connecting, wrong-currency, or wrong-date historical records',async()=>{
  const invalid=[
    {link:link.replace('13122026','01122026')},{link:link.replace('13122026','15122026')},
    {link:link.replace('SHA1','SHA2')},{link:link.replace('SHA1','SHA07051')},{link:link.replace('SHA1','SHAc1')},
    {link:link.replace('0405','0505')},{link:link.replace('cny','usd')},{link:'https://example.com'+link},
    {currency:'eur'},{price:0},{duration_to:375},{flight_number:'42A'},{airline:'bad'},{transfers:1},{return_at:'2027-05-09'},
    {origin_airport:'HND'},{destination_airport:'SHA'},{origin:'OSA'},{departure_at:'2027-05-03T22:40:00+09:00'},
    {departure_at:'2027-05-04T22:40:00+06:00'},
  ];
  answer(invalid.map(change=>({...row,...change})));
  expect((await lookup()).offers).toHaveLength(0);
  answer([row],'rub');
  expect((await lookup()).offers).toHaveLength(0);
  request.mockRejectedValueOnce(Error('private-token'));
  const out=await lookup();
  expect(out.providers?.[0].failed).toBe(true);
  expect(JSON.stringify(out)).not.toContain('private-token');
});

it('drops a cached number that conflicts with the current timetable for the flight',async()=>{
  const out=await lookup();
  const other={...out.offers[0],source:'时刻表',url:'https://flights.ch.com/',historical:undefined,depart:'22:45'};
  out.offers=[other];
  await addFlightHistory(out,signal);
  expect(out.offers).toEqual([other]);
});
