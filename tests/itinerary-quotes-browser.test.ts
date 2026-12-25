import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser,type Page,type Request} from 'playwright-core';
import {createServer as viteServer,type ViteDevServer} from 'vite';
import {afterAll,afterEach,beforeAll,expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {CodexAdapter} from '../src/server/adapters/codex';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import type {HotelQuery} from '../src/shared/trip-hotels';
import type {TripPlan} from '../src/shared/trip-plan';
import {travelRequest,type ServiceOffer,type TravelQuery,type TravelResponse} from '../src/shared/trip-services';

let root:string,origin:string,server:Server,vite:ViteDevServer,browser:Browser,store:Store,close:()=>Promise<void>;
const archive=createHash('sha256').update('local').digest('hex');
const checkedAt='2026-12-16T03:00:00.000Z',date='2027-01-30';

beforeAll(async()=>{
  root=await mkdtemp(join(tmpdir(),'itinerary-quotes-'));
  store=new Store(join(root,'state.sqlite'));
  const app=createApp({store,dataDir:root,projectRoot:root,token:'fixture-token',credentialConfigured:false,
    adapter:new CodexAdapter({codexHome:join(root,'empty')}),
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  close=()=>app.locals.closeUploadTransfers();
  server=createServer(app);
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const target='http://127.0.0.1:'+(server.address() as {port:number}).port;
  vite=await viteServer({cacheDir:join(root,'vite'),logLevel:'silent',
    optimizeDeps:{entries:['index.html','tests/fixtures/workflow-console.html'],include:['@noble/hashes/sha2.js','@noble/hashes/utils.js','fflate','pdfjs-dist/legacy/build/pdf.mjs']},
    server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}}});
  await vite.listen();
  origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  browser=await chromium.launch({channel:'chrome',headless:true});
},60000);
afterEach(()=>{
  for(const {id,version} of store.itinerary.list('local').plans??[])
    store.itinerary.change('local',{requestId:randomUUID(),change:{kind:'delete-plan',archive,id,version}});
});
afterAll(async()=>{
  await browser?.close();await vite?.close();
  if(server){server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
  await close?.();store?.close();
  if(root)await rm(root,{recursive:true,force:true,maxRetries:3});
},30000);

type RequestBody=ReturnType<typeof travelRequest.parse>;
async function open(page:Page,plan:TripPlan|undefined,entry:string,respond:(body:RequestBody,index:number)=>Promise<TravelResponse>|TravelResponse,connectionSearch=false,correctCity=false){
  if(plan)store.itinerary.change('local',{requestId:randomUUID(),change:{kind:'save-plan',archive,plan}});
  const original=store.itinerary.list('local').plans;
  const calls:RequestBody[]=[],errors:string[]=[];
  const requests:Request[]=[],finished=new Set<Request>();
  page.setDefaultTimeout(12000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.setFixedTime(new Date(checkedAt));
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  // A local developer's provider configuration must not change this fixture.
  await page.route('**/api/itinerary',async r=>{
    const response=await r.fetch();
    return r.fulfill({response,json:{...await response.json(),connectionSearch}});
  });
  await page.route('**/api/itinerary/assistant',r=>{
    errors.push('比价不应触发智能规划');
    return r.abort();
  });
  await page.route('**/api/itinerary/services',async r=>{
    const body=travelRequest.parse(r.request().postDataJSON());
    if(body.previewOnly)return r.fulfill({json:{results:[]}});
    calls.push(body);requests.push(r.request());
    const json=await respond(body,calls.length);
    await r.fulfill({json});
    finished.add(r.request());
  });
  const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
  await page.addLocatorHandler(welcome,()=>welcome.click());
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
  await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
  const app=page.getByRole('main',{name:'我的行程',exact:true});
  const button=(name:string)=>app.getByRole('button',{name,exact:true});
  await button(entry).waitFor();
  expect(calls).toEqual([]);
  await button(entry).click();
  const panel=app.getByRole('region',{name:'比价购票',exact:true});
  const live=panel.locator('.tq-live');
  await (plan&&!correctCity?live:panel).waitFor();
  const text=async()=>(await live.innerText()).replace(/[,，\s]/gu,'').replaceAll('￥','¥');
  return {app,button,panel,live,text,calls,requests,finished,errors,original};
}

// The same synthetic flight from two sellers, each quoted per traveller.
const flight:TravelQuery={from:'成都天府国际机场',to:'大阪关西国际机场',mode:'飞机',date,people:4,bag:true};
const lodging={city:'大阪',checkIn:date,checkOut:'2027-02-01',rooms:2,maxNight:500};
const hotel:HotelQuery={...lodging,people:4};
function flights(base:number):TravelResponse{
  const offer:ServiceOffer={source:'同程旅行',url:'https://m.ly.com/flight/',number:'3U3999',operator:'四川航空',seat:'经济舱',
    from:'TFU',to:'KIX',date,depart:'10:00',arrive:'15:00',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',days:0,
    price:base,bag:'含托运 1 件 20 公斤',taxIncluded:true};
  return {results:[{query:flight,checkedAt,notices:[],offers:[offer,
    {...offer,source:'携程',url:'https://flights.ctrip.com/',price:base+200,bag:undefined}]}]};
}

it('looks up the selected flight on entry, compares party totals in place and drops a late refresh after switching to a stay',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:1280,height:900}});
  const plan:TripPlan={...blankPlan(date),origin:'成都南站',start:'06:00',people:4,legs:[
    {...newLeg(flight.from),mode:'地铁',travel:60},
    {...newLeg(flight.to),mode:'飞机',bag:true,travel:240,buffer:90},
    {...newLeg('大阪市区酒店'),mode:'打车',travel:50},
    {...newLeg('大阪市区酒店'),mode:'住宿',travel:0,stay:2880,lodging},
  ]};
  let release!:()=>void;
  const delayed=new Promise<void>(done=>{release=done;});
  try{
    const t=await open(page,plan,'比价购票',async(body,index)=>{
      if(body.hotels?.length)return {results:[],hotels:[{query:hotel,checkedAt,notices:[],offers:[{
        name:'大阪测试旅馆',source:'Trip.com',url:'https://hk.trip.com/hotels/',kind:'exact',nightly:300,total:1200,taxIncluded:true,
      }]}]};
      if(index===3)await delayed;
      return flights(index===1?1000:index===2?1050:1500);
    });
    const checkFlight=async(first:number,second:number)=>{
      await expect.poll(t.text,{timeout:10000}).toContain('¥'+second);
      const group=t.live.getByRole('article');
      expect(await group.count()).toBe(1);
      expect(await group.getByRole('heading').innerText()).toContain('3U3999');
      const rows=group.locator('.tql-row');
      expect(await rows.count()).toBe(2);
      for(const [source,total] of [['同程旅行',first],['携程',second]] as const){
        const row=rows.filter({hasText:source});
        expect((await row.innerText()).replace(/[,，\s]/gu,'')).toContain('4人参考¥'+total);
      }
      expect(await rows.filter({hasText:'同程旅行'}).innerText()).toContain('含托运 1 件 20 公斤');
      expect(await rows.filter({hasText:'携程'}).innerText()).toContain('托运费用待核');
      expect(await t.button('比价购票').getAttribute('aria-pressed')).toBe('true');
      expect(await t.panel.locator('.tq-query').innerText()).toMatch(/4\s*人/u);
      expect(await t.panel.getByRole('checkbox',{name:/托运/}).isChecked()).toBe(true);
    };
    await checkFlight(4000,4800);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({archive,queries:[flight]});
    expect(t.calls[0].refresh).toBeUndefined();
    expect(t.calls[0].hotels??[]).toEqual([]);
    expect(t.calls[0].transfers??[]).toEqual([]);
    const refresh=t.button('查航班与票价');
    await refresh.click();
    await checkFlight(4200,5000);
    expect(t.calls[1]).toMatchObject({queries:[flight],refresh:true});
    expect(await t.text()).not.toContain('¥4800');

    await refresh.click();
    await expect.poll(()=>t.calls.length).toBe(3);
    const segment=t.app.getByRole('combobox',{name:'比价行程段'});
    expect(await segment.inputValue()).toBe('1');
    await segment.selectOption('3');
    await t.live.getByText(/大阪测试旅馆/).first().waitFor();
    expect(t.calls[3]).toMatchObject({queries:[],hotels:[hotel]});
    expect(t.calls[3].refresh).toBeUndefined();
    expect(await t.text()).toContain('¥1200');
    expect(await t.text()).toContain('¥300/间夜×2间×2晚');
    const stale=t.requests[2];
    await expect.poll(()=>stale.failure()).toBeTruthy();
    release();
    await expect.poll(()=>t.finished.has(stale)).toBe(true);
    await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    expect(await segment.inputValue()).toBe('3');
    expect(await t.button('查酒店与房价').isEnabled()).toBe(true);
    expect(await t.text()).toContain('大阪测试旅馆');
    expect(await t.text()).not.toMatch(/3U3999|¥6000|¥6800/);
    expect(t.calls).toHaveLength(4);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    expect(t.errors).toEqual([]);
  }finally{release();await page.close();}
},60000);

it('automatically asks for a single connecting fare when no nonstop price is available',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  const query={...flight,to:'KIX'};
  const plan:TripPlan={...blankPlan(date),origin:query.from,people:4,legs:[{...newLeg(query.to),mode:'飞机',bag:true,travel:240}]};
  const via:ServiceOffer={source:'飞猪',url:'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2Ffixture',
    number:'XY1234 + XY456',operator:'测试航空',seat:'经济舱',price:1600.25,from:'TFU',to:'KIX',date,
    depart:'18:30',arrive:'12:35',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',days:1,
    via:'经 PEK 转机 · 停留 11小时50分 · 隔夜',
    policy:'XY1234 2027-01-30 18:30 TFU → 2027-01-30 20:55 PEK。XY456 2027-01-31 08:45 PEK → 2027-01-31 12:35 KIX。均为当地时间。请核实是否联程。'};
  try{
    const t=await open(page,plan,'去比价 · 第 1 段',body=>({results:[{
      query,checkedAt,offers:body.connectionsOnly?[via]:[],notices:body.connectionsOnly?[]:['未查到当日直飞票价。'],
    }]}),true);
    await expect.poll(t.text,{timeout:10000}).toContain('XY456');
    expect(t.calls).toMatchObject([{archive,queries:[query]},{archive,queries:[query],connectionsOnly:true}]);
    expect(t.calls[0].connectionsOnly).toBeUndefined();
    expect(t.calls.every(body=>!body.refresh)).toBe(true);
    const text=await t.text();
    for(const value of ['飞猪','XY1234','XY456','PEK','转机','隔夜','¥6401'])expect(text).toContain(value);
    await t.live.getByText('转机详情与购票说明',{exact:true}).click();
    expect(await t.text()).toContain('2027-01-3020:55PEK');
    expect(await t.text()).toContain('2027-01-3108:45PEK');
    expect(await t.live.getByRole('link',{name:/去飞猪订机票/}).getAttribute('href')).toBe(via.url);
    expect(await t.button('比价购票').getAttribute('aria-pressed')).toBe('true');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('explains an empty rail result on mobile, accepts manual quotes and retries without opening the planner',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  const query:TravelQuery={from:'上海虹桥站',to:'杭州东站',mode:'高铁',date,people:2,bag:false};
  const plan:TripPlan={...blankPlan(date),origin:query.from,people:2,legs:[{...newLeg(query.to),mode:'高铁',travel:60}]};
  try{
    const t=await open(page,plan,'去比价 · 第 1 段',(_,index)=>({results:[{query,checkedAt,
      notices:index===1?['当日尚未开售，请稍后重查。']:[],offers:index===1?[]:[{
        source:'铁路 12306',url:'https://kyfw.12306.cn/',number:'G9999',operator:'铁路',seat:'二等座',from:query.from,to:query.to,
        date,depart:'10:00',arrive:'11:00',days:0,price:61,
      }]}]}));
    await t.live.getByText(/未开售/).first().waitFor();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({archive,queries:[query]});
    const refresh=t.button('查车次与票价');
    expect(await refresh.isEnabled()).toBe(true);
    await t.button('添加报价').click();
    await t.panel.getByLabel('商品及规格').fill('人工样例 二等座');
    await t.panel.getByLabel('退改条件').fill('测试退改条款');
    await t.panel.getByLabel('全员含税价（元）').fill('110');
    await t.panel.getByLabel('另付必要费用（元）').fill('0');
    await t.button('保存待核对').click();
    await t.panel.locator('.tq-group').getByText(/人工样例/).first().waitFor();
    expect(t.calls).toHaveLength(1);
    await refresh.click();
    await t.live.getByText(/G9999/).first().waitFor();
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]).toMatchObject({queries:[query],refresh:true});
    expect(await t.text()).toContain('¥122');
    const url=new URL((await t.live.getByRole('link',{name:/去 12306 购票/}).getAttribute('href'))!);
    expect(url.hostname).toBe('kyfw.12306.cn');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({fs:'上海虹桥,AOH',ts:'杭州东,HGH',date});
    expect(await t.button('比价购票').getAttribute('aria-pressed')).toBe('true');
    expect(await t.panel.locator('.tq-group').innerText()).toContain('人工样例');
    expect(store.itinerary.list('local').plans![0].legs[0].quotes).toMatchObject([{base:110,people:2,checked:false}]);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('rechecks an existing Kyoto Shijo stay by city and only treats position evidence as a district match',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Tokyo',viewport:{width:390,height:844}});
  const stay={city:'京都四条',checkIn:date,checkOut:'2027-02-10',rooms:2,maxNight:null};
  const query:HotelQuery={...stay,city:'京都',people:4};
  const plan:TripPlan={...blankPlan(date),origin:'京都站',people:4,legs:[
    {...newLeg('京都四条附近酒店'),mode:'住宿',travel:0,stay:11*1440,lodging:stay},
  ]};
  const url='https://hk.trip.com/hotels/detail/?checkin='+date+'&checkout='+stay.checkOut+'&curr=CNY&adult=4&roomquantity=2&hotelId=';
  try{
    const t=await open(page,plan,'比价购票',(_,index)=>{
      const nightly=index===1?300:320;
      return {results:[],hotels:[{query,checkedAt,notices:[],offers:[
        {name:'四条测试旅馆',source:'Trip.com',url:url+'101',kind:'exact',nightly:200,total:4400,
          detail:'京都站及周邊 · 雙床房 · 4 成人，2 间 × 11 晚。'},
        {name:'甲旅馆',source:'Trip.com',url:url+'102',kind:'exact',nightly,total:nightly*22,
          detail:'二條城 / 四條 · 雙床房 · 4 成人，2 间 × 11 晚。'},
      ]}]};
    });
    await expect.poll(t.text,{timeout:10000}).toContain('¥6600');
    expect(await t.text()).toContain('¥300/间夜×2间×11晚');
    expect(await t.text()).not.toContain('四条测试旅馆');
    expect(t.calls[0]).toMatchObject({queries:[],hotels:[query]});
    expect(t.calls[0].refresh).toBeUndefined();
    await t.button('查酒店与房价').click();
    await expect.poll(t.text,{timeout:10000}).toContain('¥7040');
    expect(t.calls[1]).toMatchObject({queries:[],hotels:[query],refresh:true});
    expect(await t.text()).not.toContain('¥4400');
    await t.live.getByRole('button',{name:/查看京都全市/}).click();
    await t.live.getByText('四条测试旅馆',{exact:true}).waitFor();
    expect(await t.text()).toContain('¥4400');
    expect(t.calls).toHaveLength(2);
    expect(JSON.stringify(t.calls)).not.toContain('四条');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('opens independent comparisons with no saved itinerary, discards edited results and never saves or plans',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  try{
    const t=await open(page,undefined,'比价购票',body=>{
      if(body.hotels?.length)return {results:[],hotels:[{query:{...hotel,maxNight:null},checkedAt,notices:[],offers:[{
        name:'大阪测试旅馆',source:'Trip.com',url:'https://hk.trip.com/hotels/',kind:'exact',nightly:300,total:1200,
      }]}]};
      if(body.queries[0]?.mode==='高铁')return {results:[{query:body.queries[0],checkedAt,offers:[],notices:['暂未开售。']}]};
      return flights(1000);
    });
    const field=(name:string)=>t.panel.getByLabel(name,{exact:true});
    const mode=t.panel.getByRole('combobox',{name:'比价类型'});
    expect(await t.live.count()).toBe(0);
    await field('出发地').fill(flight.from);
    await field('目的地').fill(flight.to);
    await field('出发日期').fill(date);
    await field('人数').fill('4');
    await field('托运一件 20 kg').check();
    expect(t.calls).toHaveLength(0);
    await t.button('查航班与票价').click();
    await expect.poll(t.text,{timeout:10000}).toContain('¥4800');
    expect(t.calls[0]).toMatchObject({archive,queries:[flight]});
    expect(await t.button('查航班与票价').count()).toBe(1);
    await field('人数').fill('2');
    expect(await t.live.count()).toBe(0);
    await mode.selectOption('住宿');
    expect(await field('出发地').count()).toBe(0);
    expect(await field('托运一件 20 kg').count()).toBe(0);
    await field('入住城市').fill(hotel.city);
    await field('入住日期').fill(date);
    await field('退房日期').fill(hotel.checkOut);
    await field('人数').fill('1');
    await field('房间数').fill('2');
    await t.button('查酒店与房价').click();
    expect(await t.panel.getByRole('alert').innerText()).toContain('房间数');
    expect(t.calls).toHaveLength(1);
    await field('人数').fill('4');
    await t.button('查酒店与房价').click();
    await expect.poll(t.text,{timeout:10000}).toContain('¥1200');
    expect(t.calls[1]).toMatchObject({queries:[],hotels:[{...hotel,maxNight:null}]});
    expect(await t.button('查酒店与房价').count()).toBe(1);
    await field('入住城市').fill('大阪难波');
    await t.button('查酒店与房价').click();
    await expect.poll(t.text,{timeout:10000}).toMatch(/未能核实.*难波/u);
    expect(await t.text()).toContain('¥1200');
    expect(t.calls[2]).toMatchObject({queries:[],hotels:[{...hotel,maxNight:null}]});
    expect(JSON.stringify(t.calls[2])).not.toContain('难波');
    await mode.selectOption('高铁');
    expect(await t.live.count()).toBe(0);
    await field('出发地').fill('上海虹桥站');
    await field('目的地').fill('杭州东站');
    await field('人数').fill('2');
    await t.button('查车次与票价').click();
    await t.live.getByText('暂未开售。').first().waitFor();
    expect(t.calls[3].queries).toEqual([{mode:'高铁',from:'上海虹桥站',to:'杭州东站',date,people:2,bag:false}]);
    expect(t.calls).toHaveLength(4);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(store.itinerary.list('local').plans).toEqual([]);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('respects direct-only, identifies a failed refresh, and removes old prices and purchase links on expiry',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai'});
  const plan:TripPlan={...blankPlan(date),origin:flight.from,people:4,preferences:{direct:true},legs:[
    {...newLeg(flight.to),mode:'飞机',bag:true,travel:240},
  ]};
  try{
    const t=await open(page,plan,'比价购票',(_,n)=>n===2?flights(1000):{
      results:[{query:flight,checkedAt,notices:['仅查直飞，暂无匹配结果。'],offers:[]}],
    },true);
    await t.live.getByText(/仅查直飞/).first().waitFor();
    const query=t.button('查航班与票价');
    await query.click();
    await expect.poll(t.text).toContain('¥4000');
    await query.click();
    await expect.poll(t.text).toContain('保留上次仍有效的报价');
    expect(await t.text()).toContain('¥4000');
    expect(t.calls).toHaveLength(3);
    expect(t.calls.every(r=>!r.connectionsOnly)).toBe(true);
    expect(await t.live.getByRole('link').count()).toBeGreaterThan(0);
    await page.clock.setFixedTime(new Date(Date.parse(checkedAt)+900000));
    await t.live.getByRole('combobox',{name:'报价排序'}).selectOption('duration');
    await expect.poll(t.text).toContain('已过期');
    expect(await t.text()).not.toContain('¥4000');
    expect(await t.live.getByRole('link').count()).toBe(0);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('explains separate nonstop and connection failures in place and combines identical messages',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Tokyo',viewport:{width:360,height:760}});
  const q={...flight,to:'KIX'};
  const plan={...blankPlan(date),origin:q.from,people:q.people,legs:[{...newLeg(q.to),mode:q.mode,bag:q.bag}]};
  const nonstop='飞猪、TourMind、Trip.com、Trip.com 国际站、Google Flights 没有可核对的当日结果。';
  const transfer='飞猪返回了中转组合，但两段均能满足 4 人余位的票价暂时无法核实。';
  const extra='その他の空席状況は航空会社にご確認ください。';
  const common='查询频率受限，请稍后再试。';
  try{
    const t=await open(page,plan,'比价购票',body=>({results:[{query:q,checkedAt,offers:[],
      notices:body.refresh?[common]:body.connectionsOnly?[transfer,extra]:[nonstop],
    }]}),true);
    const reasons=t.live.locator('dl');
    await reasons.getByText(transfer,{exact:true}).waitFor();
    expect(await reasons.locator('dt').allTextContents()).toEqual(['直飞','中转']);
    expect(await reasons.locator('dd').allTextContents()).toEqual([nonstop,transfer]);
    expect(await t.live.getByText(transfer,{exact:true}).count()).toBe(1);
    expect(await t.button('本次允许中转').count()).toBe(0);
    await t.live.getByText('查价来源及说明',{exact:true}).click();
    expect(await t.live.getByText(extra,{exact:true}).isVisible()).toBe(true);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('查航班与票价').click();
    await reasons.getByText(common,{exact:true}).waitFor();
    expect(await reasons.locator('dt').allTextContents()).toEqual(['直飞和中转']);
    expect(await t.live.getByText(common,{exact:true}).count()).toBe(1);
    expect(t.calls.map(body=>!!body.connectionsOnly)).toEqual([false,true,false,true]);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('only relaxes the direct preference when explicitly requested and resets it outside the current comparison',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  const plan:TripPlan={...blankPlan(date),origin:flight.from,people:4,preferences:{direct:true},legs:[
    {...newLeg(flight.to),mode:'飞机',bag:true,travel:240},
  ]};
  const offer={...flights(1400).results[0].offers[0],number:'XY1234 + XY456',via:'经 HKG 转机'};
  try{
    const t=await open(page,plan,'比价购票',body=>({results:[{query:flight,checkedAt,
      offers:body.connectionsOnly?[offer]:[],notices:body.connectionsOnly?[]:['未查到当日直飞票价。'],
    }]}),true);
    const allow=t.button('本次允许中转');
    await allow.waitFor();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0].connectionsOnly).toBeUndefined();
    expect(await t.text()).toContain('仅直飞');
    await allow.click();
    await expect.poll(t.text).toContain('XY456');
    expect(await t.text()).toContain('原行程偏好不变');
    expect(await t.text()).not.toContain('与出行方式或航班偏好不符');
    expect(await t.text()).toContain('¥5600');
    expect(t.calls.filter(body=>body.connectionsOnly)).toHaveLength(1);
    expect(t.calls.at(-1)).toMatchObject({connectionsOnly:true,queries:[flight]});
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    const leg=t.app.getByRole('combobox',{name:'比价行程段'});
    await leg.selectOption('-1');
    await t.panel.getByLabel('比价类型').waitFor();
    await leg.selectOption('0');
    await allow.waitFor();
    expect(t.calls.at(-1)?.connectionsOnly).toBeUndefined();
    expect(t.calls.filter(body=>body.connectionsOnly)).toHaveLength(1);
    expect(await t.text()).not.toContain('XY456');
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('shows unavailable lookup channels without offering an unsupported connection request',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai'});
  const plan={...blankPlan(date),origin:flight.from,people:4,legs:[{...newLeg(flight.to),mode:flight.mode,bag:true}]};
  try{
    const t=await open(page,plan,'比价购票',()=>({results:[{query:flight,checkedAt,offers:[],providers:[],notices:[]}]}));
    await t.live.getByText('当前主机未提供中转查价。',{exact:true}).waitFor();
    expect(await t.text()).toContain('当前没有可用的查价来源');
    expect(await t.button('本次允许中转').count()).toBe(0);
    expect(t.calls).toHaveLength(1);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('compares separate tickets only as a fallback, ranks catchable pairs first and links each quoted leg independently',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  const query={...flight,to:'KIX'};
  const plan:TripPlan={...blankPlan(date),origin:query.from,start:'08:00',people:4,
    legs:[{...newLeg(query.to),mode:'飞机',bag:true,buffer:90,travel:240}]};
  const leg=(number:string,from:string,to:string,depart:string,arrive:string,price:number):ServiceOffer=>({
    source:'飞猪',url:'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2F'+number,
    number,operator:'测试航空',seat:'经济舱',date,days:0,via:'直达',from,to,depart,arrive,price,
    fromZone:'Asia/Shanghai',toZone:to==='KIX'?'Asia/Tokyo':'Asia/Shanghai',
  });
  const splitTickets:[ServiceOffer,ServiceOffer][]=[
    [leg('XY1001','TFU','PEK','06:30','09:30',400),leg('XY1002','PEK','KIX','14:30','18:30',700)],
    [leg('XY2001','TFU','PEK','10:30','13:30',650),leg('XY2002','PEK','KIX','18:30','22:30',950)],
  ];
  try{
    const t=await open(page,plan,'比价购票',body=>({results:[{query,checkedAt,offers:[],
      notices:[body.connectionsOnly?'未取得整段中转报价。':'未取得直飞报价。'],...(body.connectionsOnly&&{splitTickets}),
    }]}),true);
    const groups=t.live.getByRole('article');
    await expect.poll(()=>groups.count(),{timeout:10000}).toBe(2);
    const first=groups.first();
    const text=(await first.innerText()).replace(/[,，\s]/gu,'').replaceAll('￥','¥');
    for(const value of ['分开购票','XY2001','XY2002','¥650','¥950','¥1600','¥6400'])expect(text).toContain(value);
    expect(text).toMatch(/误机|延误|联程|保障|行李/u);
    const links=first.getByRole('link');
    expect(await links.count()).toBe(2);
    expect(await links.evaluateAll(list=>list.map(a=>a.getAttribute('href')))).toEqual(splitTickets[1].map(o=>o.url));
    const second=await groups.nth(1).innerText();
    expect(second).toContain('XY1001');
    expect(second).toContain('XY1002');
    expect(await groups.nth(1).getByRole('button',{name:'预览行程变化'}).count()).toBe(0);
    await t.button('预览行程变化').click();
    expect(await t.text()).toContain('全程已知小计¥6400');
    expect(await t.text()).toContain('4项附加费待核');
    expect(await t.text()).toContain('22:30抵达');
    await t.button('取消').click();
    expect(await t.button('保存到行程').count()).toBe(0);
    expect(t.calls).toHaveLength(2);
    expect(t.calls.map(r=>!!r.connectionsOnly)).toEqual([false,true]);
    expect(await t.button('比价购票').getAttribute('aria-pressed')).toBe('true');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    await t.button('预览行程变化').click();
    await t.button('保存到行程').click();
    await t.app.getByText(/已将两张独立机票分别加入行程/).waitFor();
    const saved=store.itinerary.list('local').plans![0];
    expect(saved.id).toBe(plan.id);
    expect(saved.legs.map(l=>l.ticket?.offer)).toEqual(splitTickets[1]);
    expect(saved.legs.map(l=>l.to)).toEqual(['PEK','KIX']);
    expect(saved.legs.map(l=>l.buffer)).toEqual([90,210]);
    expect(saved.legs.every(l=>l.bag&&!l.entry)).toBe(true);
    const list=t.app.locator('.tp-timeline .tb-reserve');
    await list.locator('summary').click();
    expect(await list.innerText()).toContain('2 项待办');
    expect(await list.getByRole('link',{name:/去飞猪订机票/}).evaluateAll(links=>links.map(a=>a.getAttribute('href'))))
      .toEqual(splitTickets[1].map(o=>o.url));
    expect(t.calls).toHaveLength(2);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('protects a marked flight and keeps an unchanged hotel marked after inserting a split ticket',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:320,height:760}});
  const direct=flights(1500).results[0].offers[0];
  const plan:TripPlan={...blankPlan(date),origin:flight.from,people:4,legs:[
    {...newLeg(flight.to),mode:'飞机',at:date+'T10:00',travel:240,bag:true,ticket:{query:flight,offer:direct,checkedAt}},
    {...newLeg('大阪市区酒店'),mode:'住宿',travel:0,stay:2880,lodging,
      hotel:{query:hotel,checkedAt,offer:{name:'大阪测试旅馆',source:'Trip.com',url:'https://hk.trip.com/hotels/',
        kind:'exact',nightly:300,total:1200,taxIncluded:true}}},
  ]};
  const part={...direct,source:'TourMind',url:'https://www.google.com/travel/flights',via:'直飞'};
  const pair:[ServiceOffer,ServiceOffer]=[
    {...part,number:'AB1001',to:'PVG T2',depart:'10:30',arrive:'13:30',toZone:'Asia/Shanghai',price:400},
    {...part,number:'AB1002',from:'PVG T1',depart:'17:30',arrive:'21:30',price:850},
  ];
  try{
    const t=await open(page,plan,'比价购票',body=>({results:[{query:flight,checkedAt,offers:[],notices:[],
      ...(body.connectionsOnly&&{splitTickets:[pair]})}]}),true);
    const list=t.app.locator('.tp-timeline .tb-reserve');
    await t.button('预览行程变化').waitFor();
    await t.button('返回行程').click();
    await list.locator('summary').click();
    await list.getByRole('button',{name:'标记为已自行预订'}).first().click();
    await list.getByRole('button',{name:'标记为已自行预订'}).click();
    await t.button('比价购票').click();
    await t.button('预览行程变化').click();
    expect(await t.text()).toContain('全程参考合计¥6200');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('保存到行程').click();
    await t.live.getByText(/已标记为自行预订/).waitFor();
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    await t.button('返回行程').click();
    await list.locator('summary').click();
    await list.getByRole('region',{name:'第 1 段预订'}).getByRole('button',{name:'撤销标记'}).click();
    await t.button('比价购票').click();
    await t.button('预览行程变化').click();
    await t.button('保存到行程').click();
    await list.locator('summary').click();
    expect(await list.getByRole('button',{name:'标记为已自行预订'}).count()).toBe(2);
    expect(await list.getByRole('button',{name:'撤销标记'}).count()).toBe(1);
    expect(await list.getByRole('region',{name:'第 3 段预订'}).innerText()).toContain('已自行预订');
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('corrects an unknown hotel city in place without changing the original saved segment',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Tokyo',viewport:{width:390,height:844}});
  const plan:TripPlan={...blankPlan(date),origin:'京都站',people:4,legs:[
    {...newLeg('四条'),mode:'住宿',travel:0,stay:2880,lodging:{...lodging,city:'四条'}},
  ]};
  try{
    const t=await open(page,plan,'比价购票',body=>({results:[],hotels:[{
      query:body.hotels![0],checkedAt,notices:[],offers:[{source:'Trip.com',name:'京都示例旅馆',
        url:'https://hk.trip.com/hotels/',nightly:250,total:1000,kind:'exact',detail:'四條 · 雙床房 · 含已列税费。'}],
    }]}),false,true);
    const field=t.panel.getByLabel('入住城市');
    await field.fill('未识别地址');
    await t.button('查酒店与房价').click();
    await t.panel.getByRole('alert').waitFor();
    expect(t.calls).toHaveLength(0);
    await field.fill('京都四条');
    await t.button('查酒店与房价').click();
    await expect.poll(t.text,{timeout:10000}).toContain('¥1000');
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0].hotels).toEqual([{...hotel,city:'京都'}]);
    await t.button('重新填写本次查价城市').click();
    await field.waitFor();
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);

it('shows per-party same-condition price differences and filters out unmatched sellers in place',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:380,height:860}});
  const plan:TripPlan={...blankPlan(date),origin:flight.from,start:'06:00',people:4,
    legs:[{...newLeg(flight.to),mode:'飞机',travel:240,bag:true,buffer:90}]};
  const quote=flights(900);
  const offers=quote.results[0].offers;
  offers.push({...offers[0],source:'TourMind',url:'https://www.google.com/travel/flights?q=TFU',price:1020},
    {...offers[0],source:'飞猪',url:'https://www.fliggy.com/',price:1050});
  try{
    const t=await open(page,plan,'去比价 · 第 1 段',()=>quote);
    await expect.poll(t.text,{timeout:10000}).toContain('4人参考差额¥120');
    expect(await t.live.locator('.tql-row').count()).toBe(4);
    const filter=t.live.getByRole('checkbox',{name:/只看同条件可比/});
    await filter.check();
    expect(await t.live.locator('.tql-row').count()).toBe(2);
    expect(await t.text()).toContain('组内最低');
    expect(await t.text()).not.toContain('携程');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await filter.uncheck();
    expect(await t.live.locator('.tql-row').count()).toBe(4);
    expect(t.calls).toHaveLength(1);
    expect(t.errors).toEqual([]);
  }finally{await page.close();}
},60000);
