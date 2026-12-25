import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fliggyFlights,fliggyHotels,fliggyRail,FliggyRateLimit} from '../src/server/travel/fliggy.js';
import * as transport from '../src/server/travel/fliggy-search.js';
import {flyaiPath} from '../src/server/travel/flyai-cli.js';
import {withTravelSettings} from '../src/server/travel/source-context.js';
import {serviceMinutes,type TravelQuery} from '../src/shared/trip-services.js';

vi.mock('../src/server/travel/flyai-cli.js',()=>({flyaiPath:vi.fn(()=>{throw Error('No external CLI in tests');})}));
beforeEach(()=>{vi.stubEnv('CLOUSTRA_FLYAI_LIVE','1');});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();});
const link='https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2Fexample';
const invalid=link.replace('router.feizhu.com%2F','example.org%2F');
const q:TravelQuery={mode:'飞机',from:'北京首都国际机场',to:'首尔仁川国际机场',people:2,bag:false,date:'2027-01-11'};
const flight={depStationName:'首都国际机场',arrStationName:'仁川国际机场',depStationCode:'PEK',arrStationCode:'ICN',
  depTerm:'T2',arrTerm:'T2',depDateTime:'2027-01-11 17:30:00',arrDateTime:'2027-01-11 20:25:00',duration:'115',
  transportType:'飞机',seatClassName:'经济舱',marketingTransportName:'大韩航空',marketingTransportNo:'KE862',
  quantity:'9',stopInfos:null};
const record=(segment:object,fields:object)=>({jumpUrl:link,journeys:[{journeyType:'直达',segments:[segment]}],...fields});
const plane=(changes={},fields={})=>record({...flight,...changes},{ticketPrice:'826.00',tags:null,...fields});

it('queries only codes and date and verifies local airport times, group inventory, links and direct fare',async()=>{
  const client=vi.spyOn(transport,'searchFlyai').mockResolvedValue([
    plane(),plane({depStationCode:'PKX'}),plane({arrStationCode:'GMP'}),plane({seatClassName:'商务舱'}),
    plane({depDateTime:'2027-01-10 17:30:00'}),plane({duration:'175'}),plane({quantity:'1'}),plane({quantity:'0'}),
    plane({stopInfos:[{}]}),plane({},{currency:'KRW'}),plane({},{tags:['会员专享']}),plane({},{jumpUrl:invalid}),
    plane({},{journeys:[{journeyType:'直达',segments:[flight,flight]}]}),
    plane({},{ticketPrice:'HKD 800'}),plane({},{ticketPrice:'0'}),plane({},{ticketPrice:'¥8xx'}),
    plane({},{ticketPrice:undefined,adultPrice:'¥880.5'}),plane({},{ticketPrice:'¥300起'}),
  ]);
  const signal=new AbortController().signal;
  const results=await fliggyFlights(q,signal);
  expect(client).toHaveBeenCalledWith('search-flight',['--origin','PEK','--destination','ICN','--dep-date',q.date,
    '--journey-type','1','--sort-type','3'],signal);
  expect(results.map(o=>o.price)).toEqual([826,null,880.5]);
  expect(results[0]).toMatchObject({number:'KE862',operator:'大韩航空',source:'飞猪',from:'PEK T2',to:'ICN T2',url:link,
    fromZone:'Asia/Shanghai',toZone:'Asia/Seoul',days:0});
  expect(serviceMinutes(results[0])).toBe(115);
  expect(results[1].seat).toBe('仅供时刻参考');
  expect(await fliggyFlights({...q,from:'--dep-date'},signal)).toEqual([]);
  expect(client).toHaveBeenCalledTimes(1);
  expect(await fliggyFlights({...q,from:'北京首都国际机场 T3'},signal)).toEqual([]);
  expect((await fliggyFlights({...q,from:'北京首都国际机场 T2'},signal)).length).toBe(3);
});

it('国际机票仅凭对应单一报价的明确条款确认税费和免费托运，不将成人票价直接当作含税价',async()=>{
  const tags=['含税','含免费托运 1 件'];
  vi.spyOn(transport,'searchFlyai').mockResolvedValue([
    plane({},{tags}),plane({},{tags:['不含税','无免费托运']}),
    plane({},{ticketPrice:undefined,adultPrice:'830'}),plane({},{tags,adultPrice:'900'}),plane({},{tags,ticketPrice:'8xx'}),
  ]);
  const [yes,no,...unknown]=await fliggyFlights(q,new AbortController().signal);
  expect(yes).toMatchObject({taxIncluded:true,bag:'含托运 1 件'});
  expect(no).toMatchObject({taxIncluded:false,bag:'不含免费托运'});
  expect(unknown.map(o=>o.price)).toEqual([830,826,null]);
  expect(unknown.every(o=>o.taxIncluded===undefined&&o.bag===undefined)).toBe(true);
});

it('checks overnight railway stations, train class and available seats without inferring hidden fares',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('@a|上海虹桥|AOH|shanghaihongqiao||||上海@b|深圳北|IOQ|shenzhenbei||||深圳')));
  const rail={depStationName:'上海虹桥站',arrStationName:'深圳北站',transportType:'火车',marketingTransportNo:'D941',
    depDateTime:'2026-12-18 20:00:00',arrDateTime:'2026-12-19 07:00:00',duration:'660',seatClassName:'二等座',quantity:'2'};
  const train=(changes={},fields={})=>record({...rail,...changes},{price:'552',...fields});
  const client=vi.spyOn(transport,'searchFlyai').mockResolvedValue([
    train(),train({quantity:null},{price:'5xx'}),train({quantity:'1'}),train({arrStationName:'深圳站'}),
    train({marketingTransportNo:'K11'}),train({},{tags:['候补']}),train({depStationName:'上海站'}),
    train({arrDateTime:'2026-12-18 07:00:00'}),train({},{jumpUrl:invalid}),
  ]);
  const result=await fliggyRail({...q,mode:'高铁',date:'2026-12-18',from:'上海虹桥站',to:'深圳北站'},new AbortController().signal);
  expect(client.mock.calls[0][1].slice(0,4)).toEqual(['--origin','上海虹桥','--destination','深圳北']);
  expect(result.map(r=>r.price)).toEqual([552,null]);
  expect(result[0]).toMatchObject({number:'D941',days:1,depart:'20:00',arrive:'07:00'});
  client.mockResolvedValue([train({marketingTransportNo:'Z164',seatClassName:'硬卧'}),train()]);
  const all=await fliggyRail({...q,mode:'火车',date:'2026-12-18',from:'上海虹桥站',to:'深圳北站'},new AbortController().signal);
  expect(all).toMatchObject([{number:'Z164',seat:'硬卧',price:552},{number:'D941',seat:'二等座',price:552}]);
});

it('excludes masked, wrong-date, out-of-budget and ambiguous multi-night hotel prices',async()=>{
  const stay={city:'拉萨市区酒店',checkIn:'2027-01-07',checkOut:'2027-01-08',rooms:2,people:4,maxNight:500};
  const hotel=(price:string,changes={})=>({name:'测试酒店',detailUrl:link,price,...changes});
  const client=vi.spyOn(transport,'searchFlyai').mockResolvedValue([
    hotel('¥1xx'),hotel('¥599'),hotel('¥199'),hotel('¥180/晚'),hotel('¥101',{checkInDate:'2027-01-06'}),
    hotel('¥100',{cityName:'上海'}),hotel('¥90',{currency:'JPY'}),hotel('¥299',{detailUrl:invalid}),
  ]);
  const signal=new AbortController().signal;
  const results=await fliggyHotels(stay,signal);
  expect(client).toHaveBeenCalledWith('search-hotel',['--dest-name','拉萨','--check-in-date',stay.checkIn,'--check-out-date',stay.checkOut,'--sort','price_asc'],signal);
  expect(results.map(h=>[h.nightly,h.kind,h.total])).toEqual([[199,'reference',undefined],[180,'reference',undefined]]);
  expect((await fliggyHotels({...stay,checkOut:'2027-02-15'},signal)).map(h=>h.nightly)).toEqual([180]);
});

it('uses the request key and distinguishes a no-inventory direct search from a rejected credential or malformed reply',async()=>{
  const root=await mkdtemp(join(tmpdir(),'flyai-empty-'));
  try{
    const path=join(root,'cli.cjs');
    vi.mocked(flyaiPath).mockReturnValue(path);
    vi.stubEnv('MAC_BUTLER_DATA_DIR',root);
    vi.stubEnv('CLOUSTRA_FLYAI_KEY','unrelated');
    await writeFile(path,`
      if(process.env.FLYAI_API_KEY!=='local-sample'){
        console.error('MCP HTTP 401: '+process.env.FLYAI_API_KEY);
        process.exit(1);
      }
      const message=process.argv[3]==='short'?'机票：本次查询范围内暂无票源':process.argv[3]==='empty'?'机票：本次查询范围内暂无票源。已下发筛选条件仅直飞，可能影响结果':'invalid';
      console.log(JSON.stringify({status:1,message,data:null}));
    `);
    const search=(key:string,arg:string)=>withTravelSettings({CLOUSTRA_FLYAI_KEY:key},()=>
      transport.searchFlyai('search-flight',[arg],new AbortController().signal));
    await expect(search('local-sample','empty')).resolves.toEqual([]);
    await expect(search('local-sample','short')).resolves.toEqual([]);
    await expect(search('local-sample','unknown')).rejects.toThrow(/^飞猪暂时无法核实。$/);
    await expect(search('bad-sample','empty')).rejects.toMatchObject({httpStatus:401,message:'飞猪授权未通过。'});
  }finally{await rm(root,{recursive:true,force:true});}
});

it('isolates the official CLI, cancels queued queries and stops at a provider refusal',async()=>{
  const root=await mkdtemp(join(tmpdir(),'flyai-test-'));
  try{
    const path=join(root,'echo.cjs');
    vi.mocked(flyaiPath).mockReturnValue(path);
    vi.stubEnv('MAC_BUTLER_DATA_DIR',root);
    vi.stubEnv('CLOUSTRA_FLYAI_KEY','test-value');
    vi.stubEnv('UNRELATED_SECRET','keep-local');
    await writeFile(path,`
      const e=process.env;
      require('node:fs').appendFileSync('calls',process.argv[2]+'\\n');
      if(process.argv[2]==='search-hotel'){
        console.error('MCP HTTP 403: '+e.FLYAI_API_KEY);
        process.exit(1);
      }
      console.log(JSON.stringify({status:0,data:{itemList:[e.HOME,e.FLYAI_API_KEY==='test-value',e.UNRELATED_SECRET??null]}}));
    `);
    const signal=new AbortController().signal,controller=new AbortController();
    const first=transport.searchFlyai('search-flight',[],signal);
    const canceled=transport.searchFlyai('search-train',[],controller.signal);
    controller.abort();
    await expect(canceled).rejects.toThrow();
    const home=join(root,'travel-flyai');
    expect(await first).toEqual([home,true,null]);
    const attempts=await Promise.allSettled([transport.searchFlyai('search-hotel',[],signal),transport.searchFlyai('search-train',[],signal)]);
    for(const item of attempts){
      expect(item.status).toBe('rejected');
      if(item.status==='rejected'){
        expect(item.reason).toBeInstanceOf(FliggyRateLimit);
        expect(item.reason.httpStatus).toBe(403);
        expect(item.reason.message).not.toContain('test-value');
      }
    }
    await expect(transport.searchFlyai('search-flight',[],signal)).rejects.toBeInstanceOf(FliggyRateLimit);
    expect(await readFile(join(home,'calls'),'utf8')).toBe('search-flight\nsearch-hotel\n');
  }finally{await rm(root,{recursive:true,force:true});}
});
