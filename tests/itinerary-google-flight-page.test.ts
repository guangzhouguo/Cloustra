import {afterEach,expect,it,vi} from 'vitest';
import {chromium} from 'playwright-core';
import {googleFlightPage,readGoogleFares,supportsGooglePage} from '../src/server/travel/google-flight-page';
import {serviceMinutes,serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('playwright-core',()=>({chromium:{launch:vi.fn()}}));
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
const q:TravelQuery={mode:'飞机',from:'东京成田机场',to:'上海浦东国际机场',date:'2027-01-22',people:2,bag:true};
const page='Flight search\nOne way\n1\nEconomy\nPrices include required taxes + fees for 1 adult.\nTrack prices from Tokyo to Shanghai departing '+q.date;
const label='From 1434 Chinese yuan. Nonstop flight with Jetstar. Leaves Narita at 10:20 PM on Friday, January 22 and arrives at Pudong at 1:10 AM on Saturday, January 23. Total duration 3 hr 50 min. Select flight';
const tokens=['Departure','Fri, Jan 22','CN¥1,434','10:20 PM','Narita','(','NRT',')','Travel time: 3 hr 50 min','1:10 AM','+1','Pudong','(','PVG',')','Jetstar','Economy','Airbus A320','GK','35'];
const signal=new AbortController().signal;
const enable=()=>vi.stubEnv('CLOUSTRA_GOOGLE_FLIGHTS_LIVE','1');

it('only enables the optional browser for known air routes outside mainland China and isolates test runs',async()=>{
  vi.stubEnv('CLOUSTRA_GOOGLE_FLIGHTS_LIVE',undefined);
  expect(supportsGooglePage(q)).toBe(false);
  enable();
  for(const input of [{from:'TFU',to:'CAN'},{from:'未知住址'},{from:'NRT',to:'HND'},{date:'2027-01-32'},{mode:'高铁' as const}]){
    expect(await googleFlightPage({...q,...input},signal)).toEqual([]);
  }
  expect(supportsGooglePage({...q,from:'北京首都',to:'香港国际机场'})).toBe(true);
  expect(supportsGooglePage({...q,from:'HND',to:'CTS'})).toBe(true);
  await expect(googleFlightPage(q,AbortSignal.abort())).rejects.toThrow();
  expect(chromium.launch).not.toHaveBeenCalled();
});

it('matches one-adult tax-inclusive prices, exact airports and overnight times to a single expanded card',()=>{
  const offers=readGoogleFares(q,page,[{label,tokens},{label,tokens}]);
  expect(offers).toHaveLength(1);
  const item=serviceOffer.parse(offers[0]);
  expect(item).toMatchObject({number:'GK35',operator:'Jetstar',from:'NRT',to:'PVG',depart:'22:20',arrive:'01:10',days:1,price:1434,taxIncluded:true});
  expect(serviceMinutes(item)).toBe(230);
  const link=new URL(item.url);
  expect(link.origin+link.pathname).toBe('https://www.google.com/travel/flights');
  expect(Object.fromEntries(link.searchParams)).toEqual({q:'One way nonstop flights from NRT to PVG on 2027-01-22',curr:'CNY',hl:'en'});
});
it('不将随身行李视作免费托运，同一张卡片的税费与全页声明冲突时放弃该报价',()=>{
  const read=(line:string)=>readGoogleFares(q,page,[{label,tokens:[...tokens,line]}]);
  expect(read('1 carry-on bag included')[0].bag).toBeUndefined();
  expect(read('Checked baggage for a fee')).toMatchObject([{taxIncluded:true,bag:'不含免费托运'}]);
  expect(read('Taxes and fees not included')).toEqual([]);
});
it('同班同价保留不同托运条款，完全相同的报价仅展示一次',()=>{
  const extra={label,tokens:[...tokens,'Checked baggage for a fee']};
  const included={label,tokens:[...tokens,'1 checked bag included (up to 23 kg)']};
  expect(readGoogleFares(q,page,[extra,included,extra])).toMatchObject([
    {number:'GK35',price:1434,bag:'不含免费托运'},
    {number:'GK35',price:1434,bag:'含托运 1 件 23 公斤'},
  ]);
});

it('识别可含基础经济舱的美国单程页，仍逐项核对明细、机场、时差与托运声明',()=>{
  const query={...q,from:'洛杉矶国际机场',to:'纽约肯尼迪机场',date:'2027-01-19',people:1,bag:false};
  const body=page.replace('Economy','Economy (include Basic)').replace('Tokyo to Shanghai','Los Angeles to New York').replace(q.date,query.date);
  const label='From 1025 Chinese yuan. Nonstop flight with JetBlue. Leaves Los Angeles International Airport at 7:35 AM on Tuesday, January 19 and arrives at John F. Kennedy International Airport at 3:57 PM on Tuesday, January 19. Total duration 5 hr 22 min.   1 carry-on bag included. 0 checked bags included.  Select flight';
  const tokens=['Departure','Tue, Jan 19','471','kg CO2e','+35% emissions','1','0','CN¥1,025',
    '7:35 AM','Los Angeles International Airport','(','LAX',')','Travel time: 5 hr 22 min',
    '3:57 PM','John F. Kennedy International Airport','(','JFK',')','JetBlue','Economy','Airbus A320','B6','2824'];
  const [offer]=readGoogleFares(query,body,[{label,tokens}]);
  expect(serviceOffer.parse(offer)).toMatchObject({number:'B62824',price:1025,from:'LAX',to:'JFK',depart:'07:35',arrive:'15:57',
    seat:'经济舱（可能为基础经济舱）',bag:'不含免费托运',taxIncluded:true,days:0});
  expect(serviceMinutes(offer)).toBe(322);
  for(const cabin of ['Premium Economy','Economy (include Business)','Economy (mixed cabin)'])
    expect(()=>readGoogleFares(query,body.replace('Economy (include Basic)',cabin),[{label,tokens}])).toThrow('Google Flights');
  for(const [from,to] of [['JFK','EWR'],['Economy','Premium Economy'],['B6',''],['CN¥1,025','CN¥1,024']])
    expect(readGoogleFares(query,body,[{label,tokens:tokens.map(t=>t===from?to:t)}])).toEqual([]);
  expect(readGoogleFares(query,body,[{label,tokens:[...tokens,'1 checked bag included']}])[0].bag).toBeUndefined();
  expect(readGoogleFares(query,body,[{label:label.replace('Select flight','Taxes and fees not included.'),tokens}])).toEqual([]);
});

it('still cross-checks the visible fare when labels use grouping and non-breaking spaces',()=>{
  const detail=tokens.map(t=>t==='CN¥1,434'?'CN¥\u00a01,434':t.replace(' PM','\u202fPM'));
  const grouped=label.replace('1434','1,434').replace(' PM','\u202fPM');
  expect(readGoogleFares(q,page,[{label:grouped,tokens:detail}])).toMatchObject([{price:1434,number:'GK35'}]);
  for(const amount of ['1,435','01,434','14,34','1.434','1,434.00','1 434']){
    expect(readGoogleFares(q,page,[{label:grouped.replace('1,434',amount),tokens:detail}])).toEqual([]);
  }
});

it('handles Pacific date-line crossings without inferring a day from the wall clocks',()=>{
  const query={...q,to:'LAX',date:'2027-01-21'};
  const summary='From 2969 Chinese yuan. Nonstop flight with ZIPAIR Tokyo. Leaves Narita at 2:45 PM on Thursday, January 21 and arrives at Los Angeles at 7:40 AM on Thursday, January 21. Total duration 9 hr 55 min.';
  const detail=['CN¥2,969','2:45 PM','Narita','(','NRT',')','Travel time: 9 hr 55 min','Overnight','7:40 AM','Los Angeles','(','LAX',')','ZIPAIR Tokyo','Economy','Boeing 787','ZG','24'];
  const offers=readGoogleFares(query,page.replace(q.date,query.date).replace('Shanghai','Los Angeles'),[{label:summary,tokens:detail}]);
  expect(offers).toMatchObject([{days:0,number:'ZG24',depart:'14:45',arrive:'07:40',price:2969}]);
  expect(serviceMinutes(offers[0])).toBe(595);
});

it('does not accept a verification page, stale year, wrong dates, mixed cabin, guessed flight number, currency or connection',()=>{
  for(const altered of [page+'\nunusual traffic',page+'\ncaptcha',page.replace('1 adult','2 adults'),page.replace('One way','Round trip'),page.replace('2027','2026')]){
    expect(()=>readGoogleFares(q,altered,[{label,tokens}])).toThrow('Google Flights');
  }
  for(const [from,to] of [['Economy','Premium Economy'],['NRT','HND'],['PVG','SHA'],['GK',''],['35','3X'],['CN¥1,434','CN¥1,433'],['10:20 PM','10:25 PM']]){
    expect(readGoogleFares(q,page,[{label,tokens:tokens.map(v=>v===from?to:v)}])).toEqual([]);
  }
  for(const text of ['Price unavailable',label.replace('Chinese yuan','Japanese yen'),label.replace('Nonstop','Connecting'),
    label.replace('January 22','January 21'),label.replace('January 23','January 22'),label.replace('3 hr','4 hr')]){
    expect(readGoogleFares(q,page,[{label:text,tokens}])).toEqual([]);
  }
});

it('launches a sandboxed temporary Chrome without inheriting secrets and keeps network errors private',async()=>{
  enable();
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY','dummy-secret');
  vi.stubEnv('HTTPS_PROXY','http://user:secret@localhost:1234');
  const launch=vi.mocked(chromium.launch);
  launch.mockRejectedValueOnce(Error('private path'));
  await expect(googleFlightPage(q,signal)).rejects.toMatchObject({reason:'launch'});
  expect(launch.mock.calls[0][0]).toMatchObject({headless:true,channel:'chrome',chromiumSandbox:true,proxy:undefined});
  expect(JSON.stringify(launch.mock.calls)).not.toContain('secret');
  const close=vi.fn(async()=>{});
  launch.mockResolvedValueOnce({close,newContext:async()=>{throw Error('internal debug info');}} as unknown as Awaited<ReturnType<typeof chromium.launch>>);
  await expect(googleFlightPage(q,signal)).rejects.toMatchObject({reason:'offline'});
  expect(close).toHaveBeenCalledOnce();
});

it('does not retry a rate-limited search or attempt to continue a challenge',async()=>{
  enable();
  const close=vi.fn(async()=>{});
  const view={goto:async()=>({status:()=>429}),locator:vi.fn()};
  const context={newPage:async()=>view,on:vi.fn(),routeWebSocket:vi.fn(),route:vi.fn()};
  vi.mocked(chromium.launch).mockResolvedValueOnce({close,newContext:async()=>context} as unknown as Awaited<ReturnType<typeof chromium.launch>>);
  for(const input of [q,{...q,to:'HKG'}])await expect(googleFlightPage(input,signal)).rejects.toMatchObject({reason:'limited'});
  expect(chromium.launch).toHaveBeenCalledOnce();
  expect(view.locator).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
