import {createHash,randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
import {createServer,type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser,type Page} from 'playwright-core';
import {createServer as viteServer,type ViteDevServer} from 'vite';
import {afterAll,afterEach,beforeAll,expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {CodexAdapter} from '../src/server/adapters/codex';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import type {SuggestedPlan} from '../src/shared/trip-plan';
import type {TransferQuery,TravelQuery} from '../src/shared/trip-services';

let root:string,origin:string,server:Server,vite:ViteDevServer,browser:Browser,store:Store,close:()=>Promise<void>;
const archive=createHash('sha256').update('local').digest('hex');
beforeAll(async()=>{
  root=privateTemp(join(tmpdir(),'itinerary-dates-'));
  store=new Store(join(root,'state.sqlite'));
  const app=createApp({store,dataDir:root,projectRoot:root,token:'fixture-token',credentialConfigured:false,
    adapter:new CodexAdapter({codexHome:join(root,'empty')}),
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  close=()=>closeTestApp(app);
  server=createServer(app);
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const target='http://127.0.0.1:'+(server.address() as {port:number}).port;
  vite=await viteServer({cacheDir:join(root,'vite'),logLevel:'silent',
    optimizeDeps:{entries:['index.html','tests/fixtures/workflow-console.html'],include:['@noble/hashes/sha2.js','@noble/hashes/utils.js','fflate','pdfjs-dist/legacy/build/pdf.mjs']},
    server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}}});
  await vite.listen();
  origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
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

async function fixture(page:Page,existing:boolean,provider?:'百度'|'高德',amapPins=false){
  page.setDefaultTimeout(12000);
  const errors:string[]=[],prompts:{question:string;today:string}[]=[],queries:TravelQuery[][]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
  await page.addLocatorHandler(welcome,()=>welcome.click());
  // Use the most recent Jan 27 and the next Jan 27 in the browser's local
  // calendar (China Standard Time). On Jan 27 itself use Jan 26 so neither date is today.
  const {today,past,future,when}=await page.evaluate(()=>{
    const now=new Date(),year=now.getFullYear(),month=now.getMonth()+1,day=now.getDate();
    const target=month===1&&day===27?26:27;
    const previous=month===1&&day<target?year-1:year;
    return {today:[year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-'),
      past:previous+'-01-'+target,future:(previous+1)+'-01-'+target,when:'1月'+target+'日'};
  });
  const first='成都天府国际机场',hub='广州白云国际机场',last='海口美兰机场';
  const route:SuggestedPlan={date:past,start:'06:00',origin:'成都华阳滨河华阳',people:1,budget:null,deadline:'',
    title:'广州中转',reason:'白云机场预留两小时',legs:[
      {to:first,mode:'地铁',buffer:10,travel:60,stay:0,at:'',bag:false},
      {to:hub,mode:'飞机',buffer:90,travel:130,stay:0,at:'',bag:false},
      {to:last,mode:'飞机',buffer:120,travel:95,stay:0,at:'',bag:false},
      {to:'海口市区酒店',mode:'打车',buffer:25,travel:40,stay:0,at:'',bag:false},
    ]};
  if(existing){
    const plan={...blankPlan(past),origin:route.origin,start:route.start,legs:route.legs.map(l=>({...newLeg(),...l}))};
    store.itinerary.change('local',{requestId:randomUUID(),change:{kind:'save-plan',archive,plan}});
  }
  const original=store.itinerary.list('local').plans;
  const expected:TravelQuery[]=[{from:first,to:hub},{from:hub,to:last}].map(pair=>({...pair,mode:'飞机',date:future,bag:false,people:1}));
  const flights=[
    {number:'3U6711',operator:'四川航空',depart:'09:30',arrive:'11:40',price:530},
    {number:'CZ3123',operator:'南方航空',depart:'14:10',arrive:'15:45',price:380},
  ];
  if(provider)await page.route('**/api/itinerary',async r=>{
    const response=await r.fetch();
    return r.fulfill({response,json:{...await response.json(),mapSearch:true,mapProvider:provider,amapPins}});
  });
  const transfers:TransferQuery[]=[];
  await page.route('**/api/itinerary/assistant',r=>{
    prompts.push(r.request().postDataJSON());
    return r.fulfill({json:{mode:'plan',options:[route]}});
  });
  await page.route('**/api/itinerary/services',r=>{
    const input=r.request().postDataJSON();
    if(input.transfers?.length){
      transfers.push(...input.transfers);
      return r.fulfill({json:{results:[],transfers:input.transfers.map((t:TransferQuery)=>({...t,checkedAt:new Date().toISOString(),
        fare:t.taxi?78:8,minutes:t.taxi?30:60,detail:t.taxi?'打车估价':'地铁换乘',...(!t.taxi&&{walkMeters:110,maxWalkMeters:100,changes:1,modes:['地铁']})}))}});
    }
    queries.push(input.queries);
    const results=expected.map((query,i)=>({query,checkedAt:new Date().toISOString(),notices:[],
      offers:[{...flights[i],from:query.from,to:query.to,date:future,days:0,source:'同程旅行',url:'https://m.ly.com/flight/',seat:'经济舱'}]}));
    return r.fulfill({json:{results}});
  });
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
  await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
  const app=page.getByRole('main',{name:'我的行程',exact:true});
  const button=(name:string)=>app.getByRole('button',{name,exact:true});
  async function checkConnection(){
    const compare=app.getByRole('region',{name:'方案对比'});
    await compare.waitFor();
    expect(queries).toEqual([expected]);
    expect(await app.getByLabel('出行日期',{exact:true}).inputValue()).toBe(future);
    const tickets=compare.locator('.tc-ticket');
    expect(await tickets.count()).toBe(2);
    for(const [i,offer] of flights.entries()){
      const text=await tickets.nth(i).innerText();
      for(const field of [offer.number,offer.depart,offer.arrive,'¥'+offer.price])expect(text).toContain(field);
    }
    const connection=compare.locator('.tc-route > li').nth(2);
    expect(await connection.innerText()).toContain('预留 120 分钟');
    expect(await connection.innerText()).toContain('扣除预留后余量 30 分钟');
    expect(store.itinerary.list('local').plans).toEqual(original);
    expect(errors).toEqual([]);
  }
  return {app,button,transfers,queries,prompts,today,past,future,when,original,checkConnection};
}

it('asks before looking up an expired itinerary, then updates both flights only on explicit save',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:1260,height:940}});
  try{
    const t=await fixture(page,true);
    await t.button('查班次·出方案').click();
    await t.app.getByText(/出行日期已过/).first().waitFor();
    const date=t.app.getByLabel('新的出行日期');
    expect(await date.inputValue()).toBe(t.future);
    expect(t.queries).toEqual([]);
    expect(store.itinerary.list('local').plans?.[0].date).toBe(t.past);
    await t.button('按新日期查票').click();
    await t.checkConnection();
    expect(t.prompts).toEqual([]);
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    const saved=store.itinerary.list('local').plans![0];
    expect(saved).toMatchObject({id:t.original![0].id,date:t.future,version:t.original![0].version+1});
    expect(saved.legs.slice(1,3).map(l=>l.at)).toEqual([t.future+'T09:30',t.future+'T14:10']);
    expect(saved.legs.slice(1,3).map(l=>l.ticket?.offer.number)).toEqual(['3U6711','CZ3123']);
  }finally{await page.close();}
},60000);

it('resolves a yearless request to the upcoming date before searching even if the model returned a past year',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  try{
    const t=await fixture(page,false);
    await t.button('智能规划').click();
    const question=t.when+'早上六点从成都华阳滨河华阳出发，到天府机场飞广州白云，中转飞海口美兰，再打车去市区酒店。';
    await t.app.getByLabel('告诉小舱你的出行要求').fill(question);
    await t.button('让小舱规划').click();
    await t.checkConnection();
    expect(t.prompts).toMatchObject([{today:t.today,question}]);
    expect(await t.button('按新日期查票').count()).toBe(0);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }finally{await page.close();}
},60000);

it('plans with Astra low on a capable host, keeps ticket comparison and remembers switching back to the default model',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  try{
    await page.route('**/api/itinerary',async r=>{
      const response=await r.fetch();
      return r.fulfill({response,json:{...await response.json(),astraLowPlanning:true}});
    });
    const t=await fixture(page,false);
    await t.button('智能规划').click();
    const model=t.app.getByRole('combobox',{name:'规划模型',exact:true});
    expect(await model.inputValue()).toBe('astra-low');
    expect(await model.locator('option:checked').innerText()).toBe('GPT-6.3 Astra · 低档');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    const question=t.when+'从成都华阳出发，广州转机去海口。';
    const plan=async()=>{
      await t.app.getByLabel('告诉小舱你的出行要求').fill(question);
      await t.button('让小舱规划').click();
      await t.app.getByRole('region',{name:'方案对比'}).waitFor();
    };
    await plan();
    await t.checkConnection();
    expect(t.prompts).toMatchObject([{question,planner:'astra-low'}]);
    expect(t.prompts[0]).not.toHaveProperty('model');
    expect(t.prompts[0]).not.toHaveProperty('effort');
    await model.selectOption('default');
    await t.button('返回行程').click();
    await t.button('智能规划').click();
    expect(await model.inputValue()).toBe('default');
    expect(await model.locator('option:checked').innerText()).toBe('小舱默认模型');
    await plan();
    expect(t.prompts).toHaveLength(2);
    expect(t.prompts[1]).not.toHaveProperty('planner');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }finally{await page.close();}
},60000);

it('checks mode limits before querying, sends approved preferences only and remembers them per archive',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:860}});
  try{
    const t=await fixture(page,false,'百度');
    await t.button('智能规划').click();
    expect(await t.button('让 Astra 规划').count()).toBe(0);
    expect(await t.app.getByRole('combobox',{name:'规划模型'}).count()).toBe(0);
    const prefs=t.app.getByRole('group',{name:'出行偏好'});
    const option=(name:string)=>prefs.getByRole('button',{name,exact:true});
    await option('少换乘').click();
    await prefs.locator('summary').click();
    await option('排除').click();await option('打车').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.when+'从成都华阳出发，广州转机去海口。');
    await t.button('让小舱规划').click();
    await t.app.getByText(/与出行方式限制冲突/).waitFor();
    expect(t.queries).toEqual([]);expect(t.transfers).toEqual([]);
    expect(t.prompts[0]).toMatchObject({preferences:{priority:'少换乘',excluded:['打车']}});
    expect(t.prompts[0]).not.toHaveProperty('planner');
    await option('排除 · 打车').click();
    await option('优先').click();await option('地铁').click();
    await prefs.getByLabel('最少用车数').fill('2');
    await prefs.getByLabel('每次候车').fill('10');
    await option('设为本机默认').click();
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('让小舱规划').click();
    await t.checkConnection();
    expect(t.transfers).toEqual([]);
    await t.app.getByRole('checkbox',{name:/本次允许.*百度/}).check();
    await t.button('重新查询').click();
    const panel=t.app.getByRole('region',{name:'方案对比'});
    await panel.getByText(/每辆约 ¥78/).waitFor();
    expect(t.transfers.find(q=>q.taxi)).toMatchObject({from:'海口美兰机场',provider:'百度'});
    expect(t.transfers.find(q=>!q.taxi)).toMatchObject({strategy:'地铁优先',provider:'百度'});
    expect(await panel.innerText()).toContain('地图参考 ¥156');
    expect(await panel.innerText()).toContain('地图参考 ¥8');
    const last=panel.locator('.tc-route > li').last();
    await last.getByText('按单车费用换算').click();
    await last.getByLabel('每辆费用（元）').fill('43.12');
    await last.getByRole('button',{name:'计入 2 辆车费用'}).click();
    expect(await last.getByLabel('全员估价（元）').inputValue()).toBe('86.24');
    await last.getByText(/调整接驳与本段估价/).click();
    await last.getByLabel('下车点').fill('海口市人民公园南门');
    const previous=t.transfers.length;
    await last.getByRole('button',{name:'用百度重查本段'}).click();
    await t.button('让小舱规划').waitFor();
    expect(t.transfers.slice(previous)).toMatchObject([{to:'海口市人民公园南门',taxi:true}]);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    const saved=store.itinerary.list('local').plans![0];
    expect(saved.preferences).toMatchObject({preferred:['地铁'],taxiWait:10,cars:2});
    expect(saved.legs.at(-1)).toMatchObject({dropoff:'海口市人民公园南门',estimate:156,transfer:{provider:'百度',vehicles:2}});
    await t.button('智能规划').click();
    expect(await option('少换乘').getAttribute('aria-pressed')).toBe('true');
    expect(await t.app.getByRole('checkbox',{name:/本次允许.*百度/}).isChecked()).toBe(false);
  }finally{await page.close();}
},90000);

function gate(){
  let resolve!:()=>void;
  const promise=new Promise<void>(done=>{resolve=done;});
  return {promise,resolve};
}

it('shows priced alternatives before a delayed model, lets the user stop early and ignores the late answer',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:360,height:820}});
  const release=gate();
  try{
    const t=await fixture(page,false);
    await t.button('智能规划').click();
    const from='成都天府机场',to='南京禄口机场',date=t.future;
    const requests:{queries:TravelQuery[];refresh?:boolean}[]=[];
    let answered=false;
    await page.route('**/api/itinerary/assistant',async route=>{
      await release.promise;
      answered=true;
      await route.fulfill({json:{mode:'plan',options:[],question:'延迟返回，不可覆盖已采用的报价'}}).catch(()=>{});
    });
    await page.route('**/api/itinerary/services',async route=>{
      const body=route.request().postDataJSON();
      requests.push(body);
      const results=body.queries.map((query:TravelQuery)=>({query,checkedAt:new Date().toISOString(),notices:[],
        offers:[{number:'3U6789',operator:'测试航空',from,to,date,depart:'11:20',arrive:'13:40',days:0,
          seat:'经济舱',source:'同程旅行',url:'https://m.ly.com/',price:requests.length===1?480:520}]}));
      await route.fulfill({json:{results}});
    });
    await t.app.getByLabel('告诉小舱你的出行要求').fill(date+'从'+from+'飞'+to+'，两人，需托运行李。');
    const start=Date.now();
    await t.button('让小舱规划').click();
    const panel=t.app.getByRole('region',{name:'查价预览'});
    await panel.getByText(/3U6789/).waitFor();
    const elapsed=Date.now()-start;
    console.info('单程查价预览（本地模拟，模型等待中）',elapsed,'ms');
    expect(elapsed).toBeLessThan(10000);
    expect(answered).toBe(false);
    expect(requests).toHaveLength(1);
    expect(requests[0].queries).toEqual([{from,to,date,people:2,mode:'飞机',bag:true}]);
    expect(await panel.innerText()).toContain('¥960');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('先用这套，停止补查').click();
    release.resolve();
    const results=t.app.getByRole('region',{name:'方案对比'});
    await results.getByText(/3U6789/).first().waitFor();
    await t.button('重新查询').click();
    await results.getByText(/¥520/).first().waitFor();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({refresh:true});
    expect(await t.app.innerText()).not.toContain('延迟返回');
    expect(store.itinerary.list('local').plans).toEqual(t.original);
  }finally{release.resolve();await page.close();}
},60000);

it('shares a return lookup across the assistant and the early search, then enriches the same fares with a delayed hotel',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:1220,height:920}});
  const model=gate(),hotel=gate();
  try{
    const t=await fixture(page,false);
    await t.button('智能规划').click();
    const checkout=new Date(Date.parse(t.future)+2*86400000).toISOString().slice(0,10);
    const ticketKeys:string[]=[],rooms:string[]=[];
    await page.route('**/api/itinerary/assistant',async route=>{
      await model.promise;
      await route.fulfill({json:{mode:'plan',options:[],question:'正在核实'}}).catch(()=>{});
    });
    await page.route('**/api/itinerary/services',async route=>{
      const body=route.request().postDataJSON();
      if(body.hotels){
        rooms.push(JSON.stringify(body.hotels));
        await hotel.promise;
        return route.fulfill({json:{results:[],hotels:body.hotels.map((query:unknown)=>({query,notices:[],checkedAt:new Date().toISOString(),
          offers:[{name:'测试市区酒店',source:'Trip.com',kind:'exact',url:'https://hk.trip.com/',nightly:300,total:600}]}))}});
      }
      const results=body.queries.map((query:TravelQuery)=>{
        ticketKeys.push(JSON.stringify(query));
        return {query,notices:[],checkedAt:new Date().toISOString(),offers:[{number:query.date===t.future?'CA6789':'CA6790',
          operator:'测试航空',depart:'12:00',arrive:'14:30',date:query.date,days:0,from:query.from,to:query.to,
          seat:'经济舱',source:'同程旅行',url:'https://m.ly.com/',price:560}]};
      });
      return route.fulfill({json:{results}});
    });
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.future+'从南京到北京，两人，'+checkout+'回，住酒店。');
    const start=Date.now();
    await t.button('让小舱规划').click();
    const panel=t.app.getByRole('region',{name:'查价预览'});
    await panel.getByText(/CA6790/).first().waitFor();
    const elapsed=Date.now()-start;
    console.info('往返查价预览（本地模拟，模型及酒店等待中）',elapsed,'ms');
    expect(elapsed).toBeLessThan(30000);
    expect(rooms.length).toBe(1);
    model.resolve();
    await t.app.getByText(/正在分段比价/).waitFor();
    await panel.getByText(/CA6789/).first().waitFor();
    hotel.resolve();
    const results=t.app.getByRole('region',{name:'方案对比'});
    await results.getByText(/测试市区酒店/).first().waitFor();
    expect(await results.innerText()).toContain('CA6790');
    expect(rooms.length).toBe(1);
    expect(new Set(ticketKeys).size).toBe(ticketKeys.length);
    expect(ticketKeys.length).toBeGreaterThanOrEqual(2);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
  }finally{model.resolve();hotel.resolve();await page.close();}
},60000);

it('automatically replaces a failed nonstop with two priced connections and saves only on confirmation',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:900}});
  try{
    const t=await fixture(page,false),date=t.future,seen:TravelQuery[]=[];
    const from='义乌机场',to='拉萨贡嘎机场';
    const option:SuggestedPlan={title:'直达',reason:'先查直达',origin:from,date,start:'06:00',people:2,budget:1500,deadline:'',
      legs:[{to,mode:'飞机',travel:180,buffer:90,stay:0,bag:true,at:''}]};
    let calls=0;
    await page.route('**/api/itinerary/assistant',r=>{
      calls++;
      return r.fulfill({json:{mode:'plan',options:[option]}});
    });
    await page.route('**/api/itinerary/services',r=>{
      const body=r.request().postDataJSON();
      const results=body.queries.map((query:TravelQuery)=>{
        seen.push(query);
        const first=query.from===from;
        const offers=(first?query.to:query.from).includes('江北')?[{
          date:query.date,operator:'测试',number:first?'AB123':'CD456',depart:first?'09:00':'13:00',arrive:first?'10:30':'16:00',
          days:0,seat:'经济舱',from:query.from,to:query.to,price:first?300:400,source:'同程旅行',url:'https://m.ly.com/',
        }]:[];
        return {query,checkedAt:new Date().toISOString(),notices:[],offers};
      });
      return r.fulfill({json:{results}});
    });
    await t.button('智能规划').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(date+'从义乌到拉萨，2人托运行李，总预算1500元');
    await t.button('让小舱规划').click();
    const result=t.app.getByRole('region',{name:'方案对比',exact:true});
    await result.getByText(/AB123/).first().waitFor();
    expect(await result.innerText()).toContain('CD456');
    expect(await result.innerText()).toMatch(/1,?400/);
    expect(await t.app.innerText()).toContain('已按新报价重新规划');
    expect(seen.filter(q=>q.from===from&&q.to===to)).toHaveLength(1);
    expect(seen.every(q=>q.people===2&&q.bag&&q.date===date)).toBe(true);
    expect(calls).toBe(1);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    const plan=store.itinerary.list('local').plans![0];
    expect(plan.legs.map(l=>l.ticket?.offer.number)).toEqual(['AB123','CD456']);
    expect(plan.legs[1].buffer).toBeGreaterThanOrEqual(120);
    expect(plan).toMatchObject({people:2,budget:1500,date});
  }finally{await page.close();}
},60000);

it.each([false,true])('waits for a pickup choice before Amap repricing and shares it with the return only on opt-in (%s)',async share=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  try{
    const t=await fixture(page,false,'高德');
    const home='义乌市后宅街道',airport='义乌机场',chosen='义乌站北广场';
    const option:SuggestedPlan={title:'机场接送',reason:'接人后原路返回',origin:home,date:t.future,start:'08:00',
      people:2,budget:null,deadline:'',legs:[
        {to:airport,mode:'打车',travel:40,buffer:0,stay:120,at:'',bag:false},
        {to:home,mode:'打车',travel:40,buffer:0,stay:0,at:'',bag:false},
      ]};
    await page.route('**/api/itinerary/assistant',r=>r.fulfill({json:{mode:'plan',options:[option]}}));
    const calls:TransferQuery[][]=[];
    await page.route('**/api/itinerary/services',r=>{
      const requests:TransferQuery[]=r.request().postDataJSON().transfers;
      calls.push(requests);
      const transferIssues=requests.filter(q=>q.from===home||q.to===home).map(query=>({
        query,reason:'请确认具体地点。',endpoint:query.from===home?'from':'to',candidates:['义乌站南广场',chosen],
      }));
      const transfers=requests.filter(q=>q.from===chosen||q.to===chosen).map(q=>({...q,checkedAt:new Date().toISOString(),
        fare:q.from===chosen?15:13,minutes:q.from===chosen?16:18,detail:'打车估价'}));
      return r.fulfill({json:{results:[],transferIssues,transfers}});
    });
    await t.button('智能规划').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.when+'从义乌市后宅街道打车到义乌机场，停留两小时后打车返回原处。');
    await t.app.getByRole('checkbox',{name:/本次允许.*高德/}).check();
    await t.button('让小舱规划').click();
    const panel=t.app.getByRole('region',{name:'方案对比'}),legs=panel.locator('.tc-route > li');
    const first=legs.first(),last=legs.last(),link=first.getByRole('checkbox',{name:'同时用作返程下车点'});
    await first.getByText('确认上车点后重查').waitFor();
    await last.getByText('确认下车点后重查').waitFor();
    expect(await link.isChecked()).toBe(false);
    expect(await last.getByRole('checkbox',{name:'同时用作返程下车点'}).count()).toBe(0);
    expect(calls.flat()).toMatchObject([{from:home,to:airport,time:'08:00'},{from:airport,to:home,time:'10:40'}]);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    const before=calls.length;
    if(share)await link.check();
    expect(calls).toHaveLength(before);
    await first.getByRole('button',{name:chosen,exact:true}).click();
    await first.getByText(/每辆约 ¥15/).waitFor();
    if(share)await last.getByText(/每辆约 ¥13/).waitFor();
    const common={date:t.future,provider:'高德',taxi:true};
    expect(calls.slice(before)).toEqual([
      [{...common,from:chosen,to:airport,time:'08:00'}],
      ...(share?[[{...common,from:airport,to:chosen,time:'10:16'}]]:[]),
    ]);
    expect(await panel.locator('.tc-card').innerText()).toContain(share?'¥28':'¥15');
    expect(store.itinerary.list('local').plans).toEqual(t.original);
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    const saved=store.itinerary.list('local').plans![0];
    expect(saved.origin).toBe(home);
    expect(saved.legs[0]).toMatchObject({to:airport,pickup:chosen,estimate:15,travel:16,transfer:{provider:'高德',amount:15}});
    expect(saved.legs[1].to).toBe(home);
    if(share)expect(saved.legs[1]).toMatchObject({dropoff:chosen,estimate:13,travel:18,transfer:{provider:'高德',amount:13}});
    else{
      expect(saved.legs[1].dropoff).toBeUndefined();
      expect(saved.legs[1].estimate).toBeNull();
    }
  }finally{await page.close();}
},60000);

it('checks a pasted Amap pin only on demand, remembers and forgets it locally across both directions',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:844}});
  try{
    const t=await fixture(page,false,'高德',true);
    const home='义乌市后宅街道',airport='义乌机场',pin='高德坐标(120.065,29.31)';
    const option:SuggestedPlan={title:'机场接送',reason:'往返',origin:home,date:t.future,start:'08:00',
      people:2,budget:null,deadline:'',legs:[airport,home].map(to=>({to,mode:'打车',travel:30,buffer:0,stay:0,at:'',bag:false}))};
    await page.route('**/api/itinerary/assistant',r=>r.fulfill({json:{mode:'plan',options:[option]}}));
    await t.button('智能规划').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.when+'从义乌市后宅街道打车到义乌机场，再原路打车返回。');
    await t.app.getByRole('checkbox',{name:/本次允许.*高德/}).check();
    await t.button('让小舱规划').click();
    const legs=t.app.locator('.tc-route > li'),first=legs.first(),last=legs.last();
    await first.getByText('调整接驳与本段估价').click();
    const before=t.transfers.length;
    expect(await first.getByRole('link',{name:'打开高德地图选点'}).getAttribute('href')).toBe('https://lbs.amap.com/tools/picker');
    const input=first.getByLabel('上车点',{exact:true}),submit=first.getByRole('button',{name:'用高德重查本段'});
    await input.fill('29.31,120.065');
    expect(await submit.isDisabled()).toBe(true);
    await input.fill('120.065，29.31');
    expect(t.transfers).toHaveLength(before);
    await submit.click();
    await first.getByRole('button',{name:/记住本机上车点/}).click();
    expect(t.transfers.slice(before).map(q=>q.from)).toEqual([pin]);
    await last.getByRole('button',{name:/使用常用下车点并重查/}).click();
    // A failed retry must not discard the successful quote or the paired stop.
    const cost=await t.app.locator('.tc-card[aria-pressed=true]').innerText();
    await page.route('**/api/itinerary/services',r=>r.fulfill({json:{results:[],transfers:[]}}),{times:1});
    if(!await input.isVisible())await first.getByText('调整接驳与本段估价').click();
    await input.fill('120.061,29.311');
    await submit.click();
    await t.app.getByText(/已保留原路线和费用/).waitFor();
    expect(await t.app.locator('.tc-card[aria-pressed=true]').innerText()).toBe(cost);
    await first.getByRole('button',{name:'忘记常用上车点'}).click();
    expect(t.transfers.slice(before).map(q=>q.to)).toEqual([airport,pin]);
    expect(await last.getByRole('button',{name:/忘记常用/}).count()).toBe(0);
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('travel.stops')))).toEqual([]);
    expect(store.itinerary.list('local').plans).toEqual(t.original);
  }finally{await page.close();}
},60000);

it('persists whole-party flight supplements, clears confirmations and retains the total on mobile',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:390,height:884}});
  try{
    const t=await fixture(page,false);
    await t.button('智能规划').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.when+'从成都飞广州转机海口，打车去市区酒店');
    await t.button('让小舱规划').click();
    await t.checkConnection();
    const fees=t.app.locator('.tc-charges');
    await fees.locator(':scope > summary').click();
    const tax=fees.getByLabel('第 2 段 · 税费');
    await tax.fill('25.75');
    await fees.getByRole('button',{name:'已含或免收 · 0 元'}).last().click();
    expect(await fees.innerText()).toContain('已计入 ¥25.75');
    await fees.getByRole('button',{name:'撤销确认'}).last().click();
    expect(await fees.innerText()).toContain('1 项待核');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    expect(store.itinerary.list('local').plans?.[0].legs[1].charges?.tax).toBe(25.75);
    expect(await t.app.locator('.tp-budget').innerText()).toContain('935.75');
  }finally{await page.close();}
},60000);

it('confirms one pickup for three flight choices, reprices once and saves only the selected flight',async()=>{
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:360,height:850}});
  try{
    const t=await fixture(page,false,'高德');
    const from='成都天府国际机场',to='南京禄口国际机场',pickup='成都火车南站';
    const option:SuggestedPlan={title:'成都经天府机场到南京',reason:'从市内打车到机场',origin:'成都市区',date:t.future,
      start:'08:00',people:2,budget:null,deadline:'',legs:[
        {to:from,mode:'打车',travel:60,buffer:0,stay:0,at:'',bag:false},
        {to,mode:'飞机',travel:125,buffer:90,stay:0,at:'',bag:false},
      ]};
    await page.route('**/api/itinerary/assistant',r=>r.fulfill({json:{mode:'plan',options:[option]}}));
    const calls:TransferQuery[]=[];
    await page.route('**/api/itinerary/services',r=>{
      const input=r.request().postDataJSON(),checkedAt=new Date().toISOString();
      const rides:TransferQuery[]=input.transfers??[];
      calls.push(...rides);
      const results=(input.queries??[]).map((query:TravelQuery)=>({query,checkedAt,notices:[],
        offers:[['11:00','13:15',650],['14:00','16:05',520],['17:00','19:20',420]].map(([depart,arrive,price],i)=>({
          from,to,depart,arrive,price,days:0,number:'MU310'+i,operator:'测试',date:t.future,
          taxIncluded:true,seat:'经济舱',source:'同程旅行',url:'https://m.ly.com/flight/',
        })),
      }));
      return r.fulfill({json:{results,
        transfers:rides.filter(q=>q.from===pickup).map(q=>({...q,minutes:50,fare:80,detail:'打车估价',checkedAt})),
        transferIssues:rides.filter(q=>q.from!==pickup).map(query=>({query,endpoint:'from',reason:'请选点',candidates:[pickup]})),
      }});
    });
    await t.button('智能规划').click();
    await t.app.getByLabel('告诉小舱你的出行要求').fill(t.when+'成都出发，打车到天府机场，坐飞机去南京禄口机场，两人。');
    await t.app.getByRole('checkbox',{name:/本次允许.*高德/}).check();
    await t.button('让小舱规划').click();
    const panel=t.app.getByRole('region',{name:'方案对比'}),cards=panel.locator('.tc-card');
    const sync=panel.getByRole('checkbox',{name:/用此上车点补查另 2 套/});
    await sync.waitFor();
    expect(await sync.isChecked()).toBe(false);
    await sync.check();
    expect(calls.some(q=>q.from===pickup)).toBe(false);
    await panel.getByRole('button',{name:pickup,exact:true}).click();
    await t.app.getByText(/另有 2 套已按同一上车点重算/).waitFor();
    expect(calls.filter(q=>q.from===pickup)).toHaveLength(1);
    expect(await cards.count()).toBe(3);
    expect((await cards.allInnerTexts()).join(' ')).not.toContain('段缺价');
    const cheapest=cards.filter({hasText:'MU3102'});
    expect(await cheapest.innerText()).toMatch(/¥920/);
    expect(await cheapest.innerText()).toContain('价格优先');
    expect(await t.app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    await cheapest.click();
    await t.button('采用并保存此方案').click();
    await t.button('查班次·出方案').waitFor();
    const plans=store.itinerary.list('local').plans!;
    expect(plans).toHaveLength(1);
    expect(plans[0].legs[0]).toMatchObject({pickup,estimate:80});
    expect(plans[0].legs[1].ticket?.offer.number).toBe('MU3102');
  }finally{await page.close();}
},60000);
