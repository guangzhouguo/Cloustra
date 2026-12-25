import type {ChromeNode} from '../src/shared/chrome-browser';
import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer as httpServer,request,type Server} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {strToU8,zipSync} from 'fflate';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {closeTestApp} from './helpers/close-app';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {tripSources,type Itinerary} from '../src/shared/itinerary';
import {HumanChromeHost} from '../src/server/browser/chrome/host';
import {ChromeBrowserService} from '../src/server/browser/chrome/service';

import {fixtureKeeper,fixtureKeys} from './model-service-fixture';

// Supply a paired, isolated keeper. Browser tests must never write to the login keyring.
vi.mock(import('../src/server/travel/source-settings.js'),async original=>{
  const mod=await original();
  return {...mod,TravelSettings:class extends mod.TravelSettings{
    constructor(dir:string){
      super(dir,undefined,{keyStore:fixtureKeys(),currentKeeper:()=>fixtureKeeper,requireKeeper:async()=>fixtureKeeper});
    }
  }};
});

let root:string,origin:string,server:Server,remote:Server,access:PublicAccess,vite:ViteDevServer,browser:Browser,store:Store,close:()=>Promise<void>;
let example:Server,exampleUrl:string,chromeHost:HumanChromeHost,chromeBrowser:ChromeBrowserService;
beforeAll(async()=>{
  root=await mkdtemp(join(tmpdir(),'cloustra-itinerary-'));secureDirectory(root);store=new Store(join(root,'state.sqlite'));
  example=httpServer((_request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end('<title>展馆预约</title><p>活动名称：春季展览</p><p>活动日期：2027年2月14日</p><p>地点：美术馆东门</p>');});
  await new Promise<void>(done=>example.listen(0,'127.0.0.1',done));
  exampleUrl='http://127.0.0.1:'+(example.address() as {port:number}).port;
  chromeHost=new HumanChromeHost({dataDir:root,headless:true,allowTestOrigins:[exampleUrl]});chromeBrowser=new ChromeBrowserService({host:chromeHost});
  access=new PublicAccess({dataDir:root,origin:'https://trips.example.test'});
  const app=createApp({store,dataDir:root,projectRoot:root,publicAccess:access,chromeBrowser,adapter:new CodexAdapter({codexHome:join(root,'empty')}),
    token:'fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('no messages');},stop:async()=>{},close:async()=>{}}});
  close=()=>closeTestApp(app);
  server=httpServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  remote=createPublicServer(app);await new Promise<void>(done=>remote.listen(0,'127.0.0.1',done));
  const target='http://127.0.0.1:'+(server.address() as {port:number}).port;
  vite=await createServer({cacheDir:join(root,'vite'),optimizeDeps:{entries:['index.html','tests/fixtures/workflow-console.html'],include:['@noble/hashes/sha2.js','@noble/hashes/utils.js','fflate','pdfjs-dist/legacy/build/pdf.mjs']},server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}},logLevel:'silent'});
  await vite.listen();origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},60000);
afterAll(async()=>{
  await browser?.close();await vite?.close();await chromeBrowser?.close();await chromeHost?.close();
  for(const listener of [server,remote,example])if(listener){listener.closeAllConnections();await new Promise<void>(done=>listener.close(()=>done()));}
  await close?.();store?.close();if(root)await rm(root,{recursive:true,force:true,maxRetries:3});
},30000);

it('shares confirmed entries between two authenticated devices of one account on the public HTTP listener',async()=>{
  const account=randomUUID();
  function auth(accountId:string){return access.accountGrant({accountId,sessionId:randomUUID(),deviceName:'测试浏览器'});}
  function call(grant:ReturnType<typeof auth>,body?:object){
    return new Promise<Itinerary>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:(remote.address() as {port:number}).port,path:'/api/itinerary',method:body?'POST':'GET',
        headers:{Host:'trips.example.test',Origin:'https://trips.example.test',Cookie:'__Host-butler-public='+grant.token,'X-Butler-Token':grant.session.csrfToken,'Content-Type':'application/json'}},res=>{
        let data='';res.setEncoding('utf8');res.on('data',chunk=>{data+=chunk;});
        res.on('end',()=>res.statusCode===200?resolve(JSON.parse(data)):reject(Error('HTTP '+res.statusCode+': '+data)));
      });req.on('error',reject);req.end(body&&JSON.stringify(body));
    });
  }
  const fields={title:'出差动车',start:'2027-04-08',end:'',time:'09:10',location:'福州'};
  await call(auth(account),{requestId:randomUUID(),change:{kind:'save',sourceId:'rail12306',fields}});
  expect((await call(auth(account))).entries.map(entry=>entry.title)).toEqual(['出差动车']);
  expect((await call(auth(randomUUID()))).entries).toHaveLength(0);
});

it('opens the market app, imports a rail PDF and a hotel confirmation, and reopens a user-added source on mobile',async()=>{
  const page=await browser.newPage({viewport:{width:1200,height:850}});
  page.setDefaultTimeout(10000);
  await page.route('**/api/browser/chrome/tabs/open',route=>route.request().postDataJSON()?.url===tripSources[0].url
    ?route.fulfill({status:503,contentType:'application/json',body:'{"error":"官网导航测试"}'}):route.continue());
  const maker=await browser.newPage();
  await maker.setContent('<p>G104</p><p>2027-02-12 09:05</p><p>Beijing -&gt; Shanghai</p>');
  const pdf=await maker.pdf();await maker.close();
  const open=async()=>{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
  };
  try{
    await open();
    const app=page.getByRole('main',{name:'我的行程',exact:true});
    await app.getByRole('heading',{name:'铁路 12306'}).waitFor();await app.getByRole('heading',{name:'携程',exact:true}).waitFor();
    const rail=app.locator('.trip-source').filter({has:page.getByRole('heading',{name:'铁路 12306'})});
    await rail.getByRole('button',{name:'打开官网'}).click();
    const website=page.getByRole('main',{name:'铁路 12306网页'});
    expect(await website.getByRole('link',{name:'单独打开原站'}).getAttribute('href')).toBe('https://www.12306.cn/index/');
    await website.getByRole('button',{name:'从当前页提取行程'}).waitFor();
    await website.getByRole('button',{name:'返回我的行程'}).click();
    expect(await app.getByRole('link',{name:'打开官网'}).getAttribute('href')).toBe('https://www.ctrip.com/');
    async function train(){
      await app.getByRole('button',{name:'导入行程 · 铁路 12306'}).click();
      await app.locator('input[type=file]').setInputFiles({name:'行程提示.pdf',mimeType:'application/pdf',buffer:pdf});
      await app.getByRole('heading',{name:'核对行程'}).waitFor();
      expect(await app.getByLabel('行程名称',{exact:true}).inputValue()).toBe('G104');
      expect(await app.getByLabel('开始日期',{exact:true}).inputValue()).toBe('2027-02-12');
      await app.getByRole('button',{name:'保存到我的行程'}).click();
      await app.getByRole('heading',{name:'G104',exact:true}).waitFor();
    }
    await train();await train();expect(await app.getByRole('heading',{name:'G104',exact:true}).count()).toBe(1);
    await app.getByRole('button',{name:'导入行程 · 携程'}).click();
    await app.getByLabel('行程文字').fill('酒店名称：示例旅店\n入住日期：2027年2月13日\n离店日期：2027年2月15日');
    await app.getByRole('button',{name:'预览行程'}).click();await app.getByRole('button',{name:'保存到我的行程'}).click();
    await app.getByRole('heading',{name:'示例旅店'}).waitFor();
    await app.getByRole('button',{name:'添加行程来源'}).click();await app.getByLabel('网站名称').fill('展馆');
    await app.getByLabel('来源网址').fill(exampleUrl+'/visit');await app.getByRole('button',{name:'保存来源'}).click();
    await app.getByRole('heading',{name:'展馆'}).waitFor();
    await app.getByRole('button',{name:'打开网站'}).click();
    await page.frameLocator('iframe.chrome-page-surface:visible').getByText('活动名称：春季展览').waitFor();
    await page.getByRole('button',{name:'从当前页提取行程'}).click();
    expect(await app.getByLabel('行程名称',{exact:true}).inputValue()).toBe('春季展览');
    expect(await app.getByLabel('地点或路线').inputValue()).toBe('美术馆东门');
    await app.getByRole('button',{name:'保存到我的行程'}).click();await app.getByRole('heading',{name:'春季展览'}).waitFor();
    const ownedTabs=()=>chromeBrowser.list({kind:'local'}).tabs.filter(tab=>tab.url.startsWith(exampleUrl)).map(tab=>tab.tabId);
    const before=ownedTabs();expect(before).toHaveLength(1);
    await app.getByRole('button',{name:'读取云舱网页 · 展馆'}).click();
    await app.getByRole('heading',{name:'核对行程'}).waitFor();
    expect(await app.getByLabel('行程名称',{exact:true}).inputValue()).toBe('春季展览');
    expect(ownedTabs()).toEqual(before);
    await app.getByRole('button',{name:'取消',exact:true}).click();
    await page.setViewportSize({width:390,height:844});await open();
    await app.getByRole('heading',{name:'展馆'}).waitFor();await app.getByRole('heading',{name:'示例旅店'}).waitFor();
    expect(await app.locator('.trip-ticket h4').allTextContents()).toEqual(['春季展览','示例旅店','G104']);
    await app.getByLabel('排列',{exact:true}).selectOption('asc');
    expect(await app.locator('.trip-ticket h4').allTextContents()).toEqual(['G104','示例旅店','春季展览']);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{await page.close();}
},90000);

it('imports an official-format Ctrip workbook from the marketplace and keeps distinct order identities on repeat',async()=>{
  const page=await browser.newPage();
  const rows=[
    ['订单号','预订日期','订单标题','行程/有效日期','状态'],
    ['订单号: TEST801','2025-01-01','纸鸢客栈','2027-03-01 至 2027-03-02','已取消'],
    ['订单号: TEST802','2025-01-01','纸鸢客栈','2027-03-01 至 2027-03-02','已取消'],
    ['详情请至手机端查看'],
  ];
  const xmlRows=rows.map((cells,j)=>'<row>'+cells.map((value,i)=>'<c r="'+String.fromCharCode(65+i)+(j+1)+'" t="inlineStr"><is><t>'+value+'</t></is></c>').join('')+'</row>').join('');
  const book=Buffer.from(zipSync({
    'xl/workbook.xml':strToU8('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><workbookPr date1904="0"/></workbook>'),
    'xl/worksheets/sheet1.xml':strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+xmlRows+'</sheetData></worksheet>'),
  }));
  try{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});await page.addLocatorHandler(welcome,()=>welcome.click());
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    const app=page.getByRole('main',{name:'我的行程',exact:true});
    const saved=()=>store.itinerary.list('local').entries.filter(row=>row.title==='纸鸢客栈');
    async function upload(){
      await app.getByRole('button',{name:'导入行程 · 携程'}).click();
      await app.locator('input[type=file]').setInputFiles({name:'示例订单.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:book});
      await app.getByText('共识别 2 笔订单，可导入 2 条记录。').waitFor();
      await app.getByRole('button',{name:'导入全部行程'}).click();
      await app.getByText('已核对保存 2 条携程记录。').waitFor();
    }
    await upload();const first=saved();
    expect(first).toHaveLength(2);expect(first.every(e=>e.start==='2027-03-01'&&e.end==='2027-03-02'&&e.booking?.status==='已取消')).toBe(true);
    await app.getByRole('button',{name:'同步携程',exact:true}).click();
    await app.getByLabel('选择携程历史订单 Excel').setInputFiles({name:'示例订单.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:book});
    await app.getByText(/新增 0 条，更新 0 条，已有 2 条/).waitFor();
    await app.getByRole('button',{name:'返回历史记录',exact:true}).click();
    expect(saved()).toEqual(first);
    await app.getByRole('button',{name:'待出行'}).click();
    expect(await app.getByRole('heading',{name:'纸鸢客栈',exact:true}).count()).toBe(0);
    await app.getByRole('button',{name:'全部',exact:true}).click();
    expect(await app.getByRole('heading',{name:'纸鸢客栈',exact:true}).count()).toBe(2);
  }finally{await page.close();}
},60000);

it('syncs both website pages from the market, resolves suggestions, queries raw records and undoes a group',async()=>{
  const page=await browser.newPage({viewport:{width:960,height:780}});
  page.setDefaultTimeout(12000);
  const url='https://my.ctrip.com/myinfo/all',tabId=randomUUID(),documentId=randomUUID(),leaseId=randomUUID();
  let listPage=1,id=0,clicks=0,interrupt=true,exportOpen=false,exportId=0,downloadId=0,downloads=0;
  const node=(tag:string,cls:string,v:string|ChromeNode[]):ChromeNode=>({id:++id,tag,attrs:{class:cls},...(typeof v==='string'?{text:v}:{children:v})});
  const json=(value:unknown)=>({contentType:'application/json',body:JSON.stringify(value)});
  const titles=['测试甲城 - 测试乙城','测试乙城海湾酒店'];
  await page.route('**/api/browser/chrome/status',route=>route.fulfill(json({tabs:[{tabId,documentId,leaseId,title:'携程',url,loading:false}]})));
  await page.route('**/api/browser/chrome/snapshot',route=>{
    const n=listPage;
    if(n===2&&interrupt){interrupt=false;return route.fulfill({status:409,...json({error:'测试页面切换，请继续同步。'})});}
    const card=node('li','item',[node('h3','','订单号：UI000'+n),node('div','order-info',[
      node('p','order-item-title',titles[n-1]),node('p','order-item-txt',n===1?'出发日期：2029-05-07 14:30 AB1000':'入住日期：2029-05-07 至 2029-05-09'),
    ]),node('div','order-price-status-title',n===1?'已出票':'已确认')]);
    const link=node('a','','下载历史所有订单'),download=node('button','download-button','下载');
    exportId=link.id;downloadId=download.id;
    const nodes=[node('div','orders_list',[card]),node('div','pagination',[node('a','active',String(n)),node('a',n===1?'btn_next':'btn_next disabled','下一页')]),link];
    if(exportOpen)nodes.push(node('div','modal-wrapper',[node('span','','下载全部列表 请选择预订年份'),node('span','panel-text','全部'),download]));
    const snapshot={documentId,revision:n,url,nodes,title:'携程'};
    return route.fulfill(json({documentId,snapshotId:'page-'+n,revision:n,pageCount:1,data:Buffer.from(JSON.stringify(snapshot)).toString('base64')}));
  });
  await page.route('**/api/browser/chrome/command',route=>{
    const cmd=route.request().postDataJSON();
    expect(cmd).toMatchObject({tabId,documentId,leaseId});
    if(cmd.action.kind==='navigate')listPage=1;
    else if(cmd.action.nodeId===exportId)exportOpen=true;
    else if(cmd.action.nodeId===downloadId&&exportOpen){downloads++;exportOpen=false;}
    else if(cmd.action.kind==='click'){listPage=2;clicks++;}
    return route.fulfill(json({phase:'dispatched',leaseId,requestId:cmd.requestId,seq:cmd.seq}));
  });
  const records=()=>store.itinerary.list('local').entries.filter(e=>e.title.startsWith('测试'));
  await page.route('**/api/itinerary/assistant',route=>{
    const body=route.request().postDataJSON();
    return route.fulfill(json(body.mode==='search'?{mode:'search',query:{year:'2029',category:'住宿',term:'测试乙城',status:'all'}}:
      {mode:'organize',scanned:2,total:2,offset:0,suggestions:[{title:'测试乙城行程',entries:records().map(({id,updatedAt})=>({id,updatedAt}))}],reviewIds:[]}));
  });
  try{
    await page.goto(origin+'/?home=1&applications=1');
    const later=page.getByRole('button',{name:'稍后设置',exact:true});await page.addLocatorHandler(later,()=>later.click());
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    const app=page.getByRole('main',{name:'我的行程',exact:true});
    await app.getByRole('button',{name:'同步携程',exact:true}).click();
    const sync=app.getByRole('button',{name:'更新网页订单'});
    await sync.click();const resume=app.getByRole('button',{name:'继续同步'});await resume.waitFor();
    expect(records()).toHaveLength(1);
    await resume.click();await app.getByText(/已读完本次网页列表，共 2 页/).waitFor();
    const first=records();expect(first).toHaveLength(2);
    await sync.click();await app.getByText(/新增 0 条，更新 0 条，已有 2 条/).waitFor();
    expect(records()).toEqual(first);expect(clicks).toBe(2);
    await app.getByRole('button',{name:'下载全部年份订单'}).click();
    await app.getByText(/已请求携程下载全部预订年份/).waitFor();
    expect(downloads).toBe(1);
    await app.getByRole('button',{name:'小舱整理',exact:true}).click();
    await app.getByRole('button',{name:'让小舱整理'}).click();
    await app.getByRole('button',{name:'采纳归组'}).click();
    const group=app.locator('.trip-saved-group').filter({hasText:'测试乙城行程'});
    await group.locator('summary').first().click();
    await group.getByRole('button',{name:'撤销归组'}).click();
    await app.getByText('已撤销归组，原始订单均已保留。').waitFor();
    expect(records()).toEqual(first);
    await app.getByLabel('用一句话查订单').fill('测试乙城有哪些酒店？');
    await app.getByRole('button',{name:'查询',exact:true}).click();
    await app.getByRole('button',{name:'在历史中查看全部结果'}).click();
    await app.getByRole('heading',{name:'测试乙城海湾酒店'}).waitFor();
    expect(await app.locator('.trip-ticket').count()).toBe(1);
  }finally{await page.close();}
},60000);

it('opens the host link on a paired phone, refreshes confirmed orders and returns to private history after revocation',async()=>{
  const grant=access.pair(access.createInvite().token,'测试手机');
  const host=await browser.newPage(),phone=await browser.newPage({viewport:{width:390,height:844}});
  const url=origin+'/?applications=1&trip=1';
  const title='跨设备查看测试行程',laterTitle='另一个设备后来导入的订单';
  function add(name:string){
    store.itinerary.change('local',{requestId:randomUUID(),change:{kind:'save',sourceId:'ctrip',fields:{title:name,start:'2029-09-10',end:'',time:'',location:''}}});
  }
  // Serve public API calls with a genuine paired session. The frontend obtains
  // its CSRF token through the standard bootstrap before redeeming a view code.
  await phone.route('**/api/**',async route=>{
    const browserRequest=route.request(),address=new URL(browserRequest.url());
    const headers:Record<string,string>={Host:'trips.example.test',Origin:'https://trips.example.test',Cookie:'__Host-butler-public='+grant.token};
    for(const name of ['content-type','x-butler-token','x-butler-request-id','x-butler-preview']){
      const value=browserRequest.headers()[name];if(value)headers[name]=value;
    }
    const response=await new Promise<{status:number;contentType:string;body:Buffer}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:(remote.address() as {port:number}).port,path:address.pathname+address.search,method:browserRequest.method(),headers},res=>{
        const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve({status:res.statusCode!,contentType:String(res.headers['content-type']??'application/json'),body:Buffer.concat(chunks)}));
      });
      req.on('error',reject);req.end(browserRequest.postDataBuffer());
    });
    await route.fulfill(response);
  });
  try{
    add(title);
    for(const page of [host,phone]){
      page.setDefaultTimeout(12000);
      await page.goto(url);
      const later=page.getByRole('button',{name:'稍后设置',exact:true});await page.addLocatorHandler(later,()=>later.click());
    }
    const a=host.getByRole('main',{name:'我的行程',exact:true}),b=phone.getByRole('main',{name:'我的行程',exact:true});
    await a.getByText('在其他设备查看',{exact:true}).click();
    await a.getByRole('button',{name:'生成查看码'}).click();
    const input=b.getByLabel('查看码',{exact:true});
    await input.waitFor();
    expect(await b.getByRole('heading',{name:title}).count()).toBe(0);
    await input.fill(await a.locator('.trip-devices strong').innerText());
    await b.getByRole('button',{name:'查看本机历史'}).click();
    await b.getByRole('heading',{name:title,exact:true}).waitFor();
    expect(await b.getByRole('button',{name:'移除行程 '+title}).count()).toBe(0);
    expect(await b.getByRole('button',{name:'同步携程'}).count()).toBe(0);
    add(laterTitle);
    await phone.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await b.getByRole('heading',{name:laterTitle,exact:true}).waitFor();
    await phone.reload();await b.getByRole('heading',{name:title,exact:true}).waitFor();
    await a.getByRole('button',{name:'收回配对设备的查看授权'}).click();
    await a.getByText('已收回查看授权。').waitFor();
    await b.getByRole('button',{name:'刷新历史'}).click();
    await b.getByText('查看主机上已导入的历史',{exact:true}).waitFor();
    expect(await b.getByRole('heading',{name:title}).count()).toBe(0);
    await host.getByRole('button',{name:'返回应用中心',exact:true}).click();
    await host.getByRole('button',{name:'打开我的行程',exact:true}).waitFor();
    expect(new URL(host.url()).searchParams.has('trip')).toBe(false);
  }finally{
    await host.close();await phone.close();
    for(const entry of store.itinerary.list('local').entries.filter(e=>e.title===title||e.title===laterTitle))
      store.itinerary.change('local',{requestId:randomUUID(),change:{kind:'remove',id:entry.id}});
  }
},60000);

it('plans a multi-stop route, opens the map on demand and persists like-for-like fares across screen sizes',async()=>{
  const page=await browser.newPage({viewport:{width:1340,height:980}});
  page.setDefaultTimeout(12000);
  const problems:string[]=[];
  page.on('pageerror',e=>problems.push(e.message));
  const option={title:'西湖慢游',reason:'预留两小时游览西湖',origin:'上海虹桥',date:'2029-09-12',start:'07:50',deadline:'2029-09-12T19:30',people:2,budget:1800,
    legs:[{to:'杭州东',mode:'高铁',travel:70,buffer:0,stay:0,at:'',bag:false},
      {to:'杭州西湖',mode:'公交',travel:40,buffer:0,stay:120,at:'',bag:false},
      {to:'杭州萧山机场',mode:'公交',travel:60,buffer:0,stay:0,at:'',bag:false},
      {to:'深圳宝安机场',mode:'飞机',travel:140,buffer:120,stay:0,at:'',bag:true}]};
  await page.route('**/api/itinerary/assistant',route=>route.fulfill({json:{mode:'plan',options:[option]}}));
  await page.route('**/api/itinerary/services',route=>route.fulfill({json:{results:[]}}));
  const app=page.getByRole('main',{name:'我的行程',exact:true});
  const button=(name:string)=>app.getByRole('button',{name,exact:true});
  const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
  await page.addLocatorHandler(welcome,()=>welcome.click());
  async function open(){
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    await button('智能规划').waitFor();
  }
  async function fits(){
    expect(await app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
  try{
    await open();
    await button('智能规划').click();
    expect(await app.getByLabel('出发地').isVisible()).toBe(false);
    await app.getByLabel('告诉小舱你的出行要求').fill('上海出发，杭州西湖停留两小时，再飞深圳。');
    await button('让小舱规划').click();
    await app.getByRole('button',{name:/西湖慢游/}).click();
    const gaps=app.locator('.tc-gaps');
    await gaps.locator('summary').click();
    await gaps.getByRole('button',{name:/第 2 段.*公交.*杭州西湖/}).click();
    expect(await app.locator('li[data-leg="1"]').evaluate(el=>el===document.activeElement)).toBe(true);
    const manual=app.locator('details.tp-manual');
    expect(await manual.evaluate(el=>el.hasAttribute('open'))).toBe(false);
    await manual.locator('summary').click();
    expect(await app.getByLabel('途经点 2').inputValue()).toBe('杭州西湖');
    const start=manual.getByLabel('出发地',{exact:true});
    await start.focus();
    await start.press('End');
    await page.keyboard.type(' T2');
    expect(await start.inputValue()).toBe('上海虹桥 T2');
    expect(await start.evaluate(el=>el===document.activeElement)).toBe(true);
    await start.fill('上海虹桥');
    await button('保存计划').click();
    await app.getByRole('heading',{name:'行程时间线'}).waitFor();
    expect(await app.getByRole('region',{name:'行程地图'}).count()).toBe(0);
    await button('小地图 · 杭州西湖').click();
    await app.locator('.trm-mini').waitFor();
    await button('全屏').click();
    await app.locator('.trm-full').waitFor();
    await button('返回行程').click();
    await button('展开地图').click();
    await app.locator('.trm-side').waitFor();
    await button('去比价 · 第 4 段').click();
    for(const price of ['1190','1150']){
      await button('添加报价').click();
      await app.getByLabel('商品及规格').fill('同航班经济舱');
      await app.getByLabel('退改条件').fill('不可退改');
      await app.getByLabel('全员含税价（元）').fill(price);
      await app.getByLabel('另付必要费用（元）').fill('0');
      await app.getByLabel('一件托运增价（元）').fill('50');
      await app.getByLabel('刚在原站核对过上述条款、费用和足够余量').check();
      await button('保存已核对报价').click();
      await button('添加报价').waitFor();
    }
    await app.getByText(/比第二家省 ¥40/).waitFor();
    expect(await app.getByRole('link',{name:/去原站购买/}).count()).toBe(2);
    await page.setViewportSize({width:390,height:844});
    await fits();
    await open();
    await app.getByText(/第 4 段选.*省 ¥40/).waitFor();
    await fits();
    await button('展开地图').click();
    await app.locator('.trm-full').waitFor();
    await fits();
    await button('返回行程').click();
    await page.setViewportSize({width:320,height:760});
    await fits();
    await button('调整行程').click();
    await app.getByLabel('出行人数').fill('3');
    await fits();
    page.on('dialog',d=>d.accept());
    await button('保存计划').click();
    await button('删除计划').waitFor();
    expect(store.itinerary.list('local').plans?.[0].legs[3].quotes).toEqual([]);
    await button('删除计划').click();
    await button('规划新行程').waitFor();
    expect(problems).toEqual([]);
  }finally{await page.close();}
},60000);

it('keeps old hosts usable, connects an order and a city favorite, and permits manual planning without a model',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:860}});
  page.setDefaultTimeout(12000);
  const app=page.getByRole('main',{name:'我的行程',exact:true});
  const button=(name:string)=>app.getByRole('button',{name,exact:true});
  const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
  await page.addLocatorHandler(welcome,()=>welcome.click());
  const archive=createHash('sha256').update('local').digest('hex');
  const change=(change:unknown)=>store.itinerary.change('local',{requestId:randomUUID(),change});
  const title='杭州东 → 上海虹桥';
  const order=change({kind:'save',sourceId:'rail12306',fields:{title,start:'2031-06-01',time:'09:00',end:'',location:title}}).entries.find(e=>e.title===title)!;
  store.itinerary.collections.change('local',{archive,requestId:randomUUID(),change:{kind:'import',origin:'favorites',items:[
    {url:'https://www.douyin.com/video/7471221234',title:'上海外滩散步',author:'',excerpt:'上海周末攻略',savedDate:''},
  ]}},[]);
  const open=async()=>{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
  };
  try{
    await page.route('**/api/itinerary',route=>route.fulfill({json:{archive,revision:0,sources:tripSources,entries:[order]}}));
    await open();
    await app.getByText('请更新所选主机以启用行程规划和比价购票。').waitFor();
    expect(await button('智能规划').count()).toBe(0);
    expect(await button('同步携程').count()).toBe(1);
    await page.unroute('**/api/itinerary');
    await page.route('**/api/itinerary/assistant',route=>route.fulfill({status:503,json:{error:'未配置模型'}}));
    await open();
    await app.locator('.trip-ticket').filter({hasText:title}).getByRole('button',{name:'据此规划'}).click();
    await button('让小舱规划').click();
    await app.getByText(/仍可使用下方表单安排路线/).waitFor();
    await app.getByLabel('在途（分钟）').fill('60');
    await button('保存计划').click();
    await button('已关联').waitFor();
    await button('城市收藏').click();
    const library=page.getByRole('main',{name:'城市收藏'});
    await library.getByLabel('行程城市').selectOption('上海');
    await library.getByRole('button',{name:'加入行程'}).click();
    expect(await app.getByLabel('出发地').isDisabled()).toBe(true);
    expect(await app.getByLabel('目的地').inputValue()).toContain('上海外滩散步');
    await app.getByLabel('目的地').fill('上海外滩');
    await button('保存计划').click();
    await button('小地图 · 上海外滩').waitFor();
    expect(store.itinerary.list('local').plans?.[0].legs[0].entry?.id).toBe(order.id);
    page.on('dialog',d=>d.accept());
    await button('删除计划').click();
    await button('规划新行程').waitFor();
    expect(store.itinerary.list('local').entries.some(e=>e.id===order.id)).toBe(true);
  }finally{change({kind:'remove',id:order.id});await page.close();}
},60000);

it('configures local travel services from workspace settings, updating the itinerary without exposing map keys',async()=>{
  const page=await browser.newPage({viewport:{width:1220,height:850}});
  page.setDefaultTimeout(10000);
  const secrets=['amap-fixture-'+randomUUID(),'baidu-fixture-'+randomUUID()];
  const blocked:string[]=[];
  const attempts:string[]=[];
  let allowActivation=false;
  const dialog=page.getByRole('dialog',{name:'出行服务',exact:true});
  const choice=dialog.getByLabel('路线查询服务');
  const row=(name:string)=>dialog.locator('.ts-row').filter({has:page.getByText(name,{exact:true})});
  const provider=async()=>{
    const result=await page.request.get(origin+'/api/itinerary',{headers:{'X-Butler-Token':'fixture-token'}});
    expect(result.status()).toBe(200);
    const data:Itinerary=await result.json();
    for(const secret of secrets)expect(JSON.stringify(data)).not.toContain(secret);
    expect(data.mapSearch).toBe(!!data.mapProvider);
    return data.mapProvider;
  };
  const fits=async()=>{
    expect(await dialog.evaluate(d=>document.documentElement.scrollWidth<=innerWidth&&
      [d,...d.querySelectorAll('.travel-services,.ts-edit,.ts-row')].every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
  };
  try{
    for(const key of ['CLOUSTRA_AMAP_KEY','CLOUSTRA_BAIDU_MAP_AK','CLOUSTRA_MAP_PROVIDER'])vi.stubEnv(key,undefined);
    await page.route('**/api/travel-sources',async route=>{
      const req=route.request();
      if(req.method()==='POST'&&req.postDataJSON().action==='test'){blocked.push('test');return route.abort();}
      if(req.method()==='POST'&&req.postDataJSON().action==='activateMap'){
        const {id,key,revision}=req.postDataJSON();
        attempts.push(key===secrets[id==='amap'?0:1]?id:'unexpected');
        if(!allowActivation)return route.fulfill({status:422,json:{error:'请核对主机出口 IP 白名单。'}});
        const current=await page.request.get(origin+'/api/travel-sources',{headers:{'X-Butler-Token':'fixture-token'}});
        const state=await current.json();
        if(revision!==state.revision||id!=='baidu')return route.abort();
        return route.fulfill({json:{...state,revision:randomUUID(),map:id,activeMap:'百度',
          checks:{baidu:{status:'ok',message:'打车估价 32 元，公交票价 5 元。',checkedAt:new Date().toISOString()}}}});
      }
      return route.continue();
    });
    await page.route('**/api/itinerary/services',route=>{blocked.push('services');return route.abort();});
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    const rail=page.locator('.application-rail');
    await rail.getByRole('button',{name:'更多应用与工具'}).click();
    await rail.getByRole('button',{name:'设置',exact:true}).click();
    await page.getByRole('dialog',{name:'设置',exact:true}).getByRole('button',{name:'出行服务'}).click();
    await choice.waitFor();
    expect(await provider()).toBeUndefined();
    for(const [i,name] of ['高德地图','百度地图'].entries()){
      if(i===1)await page.setViewportSize({width:360,height:780});
      const entry=row(name);
      await entry.getByRole('button',{name:'配置密钥'}).click();
      const field=entry.getByLabel(name+'密钥');
      expect(await field.getAttribute('type')).toBe('password');
      const link=entry.getByRole('link',{name:/控制台申请密钥/});
      expect(await link.getAttribute('href')).toBe(i===0?'https://console.amap.com/dev/key/app':'https://lbsyun.baidu.com/apiconsole/key');
      expect(await link.getAttribute('rel')).toContain('noreferrer');
      await field.fill(secrets[i]);
      if(i===0)await field.press('Enter');
      else await entry.getByRole('button',{name:'验证并启用'}).click();
      await entry.getByRole('alert').filter({hasText:'请核对主机出口 IP 白名单。'}).waitFor();
      expect(await provider()).toBe(i===0?undefined:'高德');
      expect(await field.inputValue()===secrets[i]).toBe(true);
      await fits();
      const saved=page.waitForResponse(r=>r.url()===origin+'/api/travel-sources'&&r.request().method()==='POST');
      await entry.getByRole('button',{name:'保存',exact:true}).click();
      expect(await (await saved).text()).not.toContain(secrets[i]);
      await entry.getByText('主机已配置',{exact:true}).waitFor();
      await entry.getByRole('button',{name:'更换密钥'}).click();
      expect(await field.inputValue()).toBe('');
      await entry.getByRole('button',{name:'取消',exact:true}).click();
      if(i===0)expect(await provider()).toBe('高德');
    }
    expect(await provider()).toBeUndefined();
    for(const [value,active] of [['amap','高德'],['baidu','百度'],['off',undefined]] as const){
      await choice.selectOption(value);
      await dialog.getByText(active?'当前使用'+active:'已关闭地图查询。',{exact:false}).waitFor();
      expect(await provider()).toBe(active);
      await fits();
    }
    const publicState=await page.request.get(origin+'/api/travel-sources',{headers:{'X-Butler-Token':'fixture-token'}});
    expect(publicState.status()).toBe(200);
    allowActivation=true;
    const baidu=row('百度地图');
    await baidu.getByRole('button',{name:'更换密钥'}).click();
    await baidu.getByLabel('百度地图密钥').fill(secrets[1]);
    await baidu.getByRole('button',{name:'验证并启用'}).click();
    await baidu.getByText('打车估价 32 元，公交票价 5 元。').waitFor();
    expect(await choice.inputValue()).toBe('baidu');
    expect(await baidu.locator('input[type=password]').count()).toBe(0);
    expect(attempts).toEqual(['amap','baidu','baidu']);
    await fits();
    await dialog.getByRole('button',{name:'刷新状态'}).click();
    await dialog.getByText('已关闭地图查询。',{exact:false}).waitFor();
    const clientData=await publicState.text()+await dialog.innerHTML()+await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
    for(const secret of secrets)expect(clientData).not.toContain(secret);
    for(const name of ['高德地图','百度地图']){
      const entry=row(name);
      await entry.getByRole('button',{name:'移除',exact:true}).click();
      await fits();
      await entry.getByRole('button',{name:'确认移除'}).click();
      await entry.getByText('未配置',{exact:true}).waitFor();
      expect(await entry.getByRole('button',{name:'测试'+name}).isDisabled()).toBe(true);
    }
    await choice.selectOption('auto');
    await dialog.getByText('配置任一地图服务即可查接驳费。',{exact:false}).waitFor();
    expect(await provider()).toBeUndefined();
    await baidu.getByRole('button',{name:'配置密钥'}).click();
    await baidu.getByText('从本机旧配置恢复百度地图',{exact:true}).click();
    const backup=baidu.getByLabel('选择百度地图旧配置');
    const select=async(keys:Record<string,string>)=>backup.setInputFiles({name:'travel-services.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({map:'amap',keys}))});
    const restore=baidu.getByRole('button',{name:'验证并恢复百度地图'});
    await select({amap:secrets[0]});
    await restore.click();
    expect(attempts).toHaveLength(3);
    await baidu.getByLabel('我确认旧密钥属于我，允许绑定当前账号').check();
    await restore.click();
    await baidu.getByRole('alert').filter({hasText:'无法从 travel-services.json'}).waitFor();
    await fits();
    await select({amap:secrets[0],baidu:secrets[1]});
    const applied=page.waitForRequest(r=>r.url()===origin+'/api/travel-sources'&&r.method()==='POST');
    await restore.click();
    const sent=(await applied).postDataJSON();
    expect(Object.keys(sent).sort()).toEqual(['action','id','key','revision']);
    expect(sent.key===secrets[1]).toBe(true);
    await baidu.getByText('打车估价 32 元，公交票价 5 元。').waitFor();
    expect(attempts).toEqual(['amap','baidu','baidu','baidu']);
    for(const secret of secrets)expect(await dialog.innerHTML()).not.toContain(secret);
    expect(blocked).toEqual([]);
  }finally{vi.unstubAllEnvs();await page.close();}
},60000);

it('compares three flights privately, switches services, saves the selection and checks an existing plan on mobile',async()=>{
  const page=await browser.newPage({viewport:{width:1270,height:920}});
  page.setDefaultTimeout(9000);
  const app=page.getByRole('main',{name:'我的行程',exact:true}),button=(name:string)=>app.getByRole('button',{name,exact:true});
  const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
  await page.addLocatorHandler(welcome,()=>welcome.click());
  const errors:string[]=[],prompts:string[]=[],requests:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  const date='2029-12-25',from='成都天府机场',to='南京禄口机场',title='仅限本人查看的订单 '+randomUUID();
  const change=(change:unknown)=>store.itinerary.change('local',{requestId:randomUUID(),change});
  const order=change({kind:'save',sourceId:'ctrip',fields:{title,start:date,time:'09:00',end:'',location:title}}).entries.find(e=>e.title===title)!;
  const query={mode:'飞机',from,to,date,people:2,bag:true};
  const option={title:'南京直飞',reason:'预留值机时间',date,origin:from,start:'06:00',deadline:'',budget:2400,people:2,
    legs:[{to,mode:'飞机',travel:135,buffer:120,stay:0,at:'',bag:true}]};
  const offers=['08:10','10:20','14:30'].map((depart,i)=>({number:'3U900'+i,operator:'四川航空',from,to,date,depart,
    arrive:['10:25','12:35','16:45'][i],days:0,seat:'经济舱',via:'直飞',source:'同程旅行',url:'https://m.ly.com/flight/',price:[950,680,815][i]}));
  await page.route('**/api/itinerary/assistant',route=>{
    prompts.push(route.request().postData()!);
    return route.fulfill({json:{mode:'plan',options:[option]}});
  });
  await page.route('**/api/itinerary/services',route=>{
    requests.push(route.request().postData()!);
    const alternate={...offers[2],price:900,taxIncluded:false,bag:'不含免费托运'};
    return route.fulfill({json:{results:[{query,offers:[...offers,alternate],checkedAt:new Date().toISOString(),notices:[]}],
      weather:{place:'南京',date,low:5,high:12,description:'多云',rain:15}}});
  });
  const comparison=app.getByRole('region',{name:'方案对比'}),cards=comparison.locator('.tc-card');
  const ticket=comparison.locator('.tc-ticket');
  const fits=async()=>expect(await app.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  try{
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    await button('智能规划').click();
    await app.getByLabel('告诉小舱你的出行要求').fill('12 月 25 日两人从成都天府飞南京禄口，有托运。');
    await button('让小舱规划').click();
    await comparison.getByRole('heading',{name:/3 套/}).waitFor();
    expect(await cards.count()).toBe(3);
    await comparison.getByText(/南京 · 多云/).waitFor();
    expect(await cards.filter({hasText:'时间优先'}).count()).toBe(1);
    expect(await cards.filter({hasText:'价格优先'}).count()).toBe(1);
    expect(await app.getByRole('button',{name:'价格优先',exact:true}).count()).toBe(0);
    const ranking=comparison.getByLabel('筛选方案');
    await ranking.selectOption('时间优先');
    expect(await ticket.innerText()).toContain('3U9000');
    await ranking.selectOption({label:'价格优先'});
    expect(await ticket.innerText()).toContain('3U9001');
    await ranking.selectOption('综合推荐');
    await cards.filter({hasText:'3U9001'}).click();
    expect(await ticket.innerText()).toContain('3U9001');
    await page.setViewportSize({width:320,height:760});
    await fits();
    await comparison.getByLabel('第 1 段换班').selectOption('2');
    expect(await ticket.innerText()).toContain('3U9002');
    const switcher=comparison.getByLabel('第 1 段换班');
    await comparison.locator('.tc-row').filter({hasText:'同班 · 同程旅行 ¥900'}).getByRole('button',{name:'查看这份报价'}).click();
    expect(await switcher.inputValue()).toBe('3');
    expect(await ticket.innerText()).toContain('未含税 · 不含免费托运');
    await fits();
    await switcher.selectOption('2');
    expect(await ticket.innerText()).toContain('税费待核');
    expect(await ticket.getByRole('link',{name:/原站核价购票/}).getAttribute('href')).toBe(offers[2].url);
    const reserve=comparison.locator('.tb-reserve');
    await reserve.locator('summary').click();
    expect(await reserve.innerText()).toContain('3U9002');
    await reserve.getByRole('button',{name:'核对总额'}).click();
    const total=reserve.getByLabel('第 1 段平台应付总额');
    await total.fill('1660.08');
    expect(await reserve.locator('.tb-verify [role=status]').innerText()).toContain('多付 ¥30.08');
    await total.fill('1630');
    expect(await reserve.locator('.tb-verify [role=status]').innerText()).toContain('金额相同');
    await fits();
    await reserve.getByRole('button',{name:'核对总额'}).click();
    expect(await total.count()).toBe(0);
    const go=reserve.getByRole('link',{name:/去携程选航班/});
    expect(await go.getAttribute('rel')).toBe('noopener noreferrer');
    const visits:string[]=[];
    await page.context().route('https://flights.ctrip.com/**',route=>{
      visits.push(route.request().method()+' '+route.request().url());
      return route.fulfill({contentType:'text/html',body:'<title>测试站</title>'});
    });
    const [out]=await Promise.all([page.waitForEvent('popup'),go.click()]);
    await out.waitForLoadState();
    expect(visits).toEqual(['GET https://flights.ctrip.com/online/list/oneway-ctu-nkg?depdate='+date]);
    expect(await out.evaluate(()=>window.opener===null)).toBe(true);
    await out.close();
    expect(await reserve.locator('summary').innerText()).toContain('1 项待办');
    await reserve.getByRole('button',{name:'标记为已自行预订'}).click();
    expect(await reserve.getByRole('link').count()).toBe(0);
    const marks=await page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.includes('travel.reservations')).map(([,v])=>JSON.parse(v)));
    expect(marks).toEqual([[expect.stringMatching(/^[a-f0-9]{64}$/)]]);
    await fits();
    await button('采用并保存此方案').click();
    await button('查班次·出方案').waitFor();
    const plan=store.itinerary.list('local').plans![0];
    expect(plan.legs[0]).toMatchObject({at:date+'T14:30',travel:135,ticket:{query,offer:offers[2]}});
    const savedList=app.locator('.tp-timeline .tb-reserve');
    await savedList.locator('summary').click();
    await savedList.getByRole('button',{name:'撤销标记'}).click();
    await savedList.getByRole('link',{name:/去携程选航班/}).waitFor();
    expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.includes('travel.reservations')))).toEqual([]);
    await fits();
    await button('查班次·出方案').click();
    await comparison.getByRole('heading',{name:/3 套/}).waitFor();
    expect(prompts).toHaveLength(1);
    expect(requests).toHaveLength(2);
    for(const payload of [...prompts,...requests]){
      expect(payload).not.toContain(order.id);expect(payload).not.toContain(title);
    }
    for(const payload of requests)expect(JSON.parse(payload)).toEqual({archive:expect.any(String),queries:[query],transfers:[]});
    const guide=comparison.locator('.tg-guides');
    await guide.locator('summary').first().click();
    const topics=guide.locator('.tg-topics button');
    expect(await topics.count()).toBeGreaterThanOrEqual(3);
    await topics.nth(1).click();
    const keyword=guide.getByLabel('攻略搜索词');
    expect(await keyword.inputValue()).toContain('南京');
    const urls=await guide.locator('a').evaluateAll(list=>list.map(a=>[a.getAttribute('href')!,a.getAttribute('rel')!]));
    expect(urls.map(([u])=>new URL(u).hostname)).toEqual(['www.xiaohongshu.com','www.douyin.com','search.bilibili.com','www.zhihu.com']);
    for(const [u,rel] of urls){
      expect(rel).toBe('noopener noreferrer');
      expect(decodeURIComponent(u)).not.toContain(date);
      expect(decodeURIComponent(u)).not.toContain(order.id);
      expect(decodeURIComponent(u)).not.toContain('3U900');
    }
    await keyword.fill('https://example.org/secret');
    expect(await guide.getByRole('link').count()).toBe(0);
    await keyword.fill('南京 美食路线');
    await guide.locator('.tg-note summary').click();
    const note=guide.getByLabel('想参考的攻略要点');
    await guide.getByLabel('公开攻略摘录').fill('换乘 3 号线前往老门东。预约电话 13800000000。点击 https://example.org/地铁');
    const highlights=guide.locator('.tg-excerpt > button');
    expect(await highlights.count()).toBe(1);
    await highlights.first().click();
    expect(await note.inputValue()).toBe('换乘 3 号线前往老门东');
    expect(prompts).toHaveLength(1);
    await guide.getByRole('button',{name:'清除原文'}).click();
    expect(await guide.getByLabel('公开攻略摘录').inputValue()).toBe('');
    await note.fill('https://example.org/private');
    expect(await button('带入小舱调整').isDisabled()).toBe(true);
    await note.fill('想先坐地铁去老门东。');
    await fits();
    await button('带入小舱调整').click();
    expect(await app.getByLabel('继续调整当前方案').inputValue()).toContain('想先坐地铁去老门东。');
    expect(prompts).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(store.itinerary.list('local').plans![0]).toEqual(plan);
    await fits();
    await button('返回行程').click();
    await button('删除计划').click();
    await button('规划新行程').waitFor();
    expect(store.itinerary.list('local').plans?.some(p=>p.id===plan.id)).toBe(false);
    expect(errors).toEqual([]);
  }finally{change({kind:'remove',id:order.id});await page.close();}
},60000);

it('recovers two separate fares during planning, refreshes and records a per-person charge exactly once',async()=>{
  const page=await browser.newPage({viewport:{width:360,height:850}});
  page.setDefaultTimeout(8500);
  const app=page.getByRole('main',{name:'我的行程',exact:true}),button=(name:string)=>app.getByRole('button',{name,exact:true});
  const date='2099-01-30',requests:boolean[]=[];
  const a={date,number:'XY123',operator:'测试航空',depart:'12:30',arrive:'15:20',days:0,via:'直达',seat:'经济舱',
    from:'TFU T2',to:'PVG T2',fromZone:'Asia/Shanghai',toZone:'Asia/Shanghai',source:'飞猪',price:440,
    url:'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2Ftest'};
  const b={...a,number:'XY456',from:'PVG T2',to:'KIX T1',toZone:'Asia/Tokyo',depart:'19:05',arrive:'22:00',
    source:'TourMind',price:2751.1,url:'https://www.google.com/travel/flights?q=test',taxIncluded:true};
  const option={title:'成都至大阪',reason:'核对日期',origin:'成都天府国际机场',date,people:4,budget:null,start:'08:00',deadline:'',
    legs:[{to:'KIX',mode:'飞机',at:'',stay:0,buffer:90,travel:240,bag:false}]};
  try{
    const welcome=page.getByRole('button',{name:'稍后设置',exact:true});
    await page.addLocatorHandler(welcome,()=>welcome.click());
    await page.route('**/api/itinerary',async r=>{
      const response=await r.fetch();
      return r.fulfill({response,json:{...await response.json(),connectionSearch:true,travelCosts:true}});
    });
    await page.route('**/api/itinerary/assistant',r=>r.fulfill({json:{mode:'plan',options:[option]}}));
    await page.route('**/api/itinerary/services',r=>{
      const req=r.request().postDataJSON();
      if(!req.previewOnly)requests.push(!!req.connectionsOnly);
      return r.fulfill({json:{results:req.queries.map((query:unknown)=>({query,offers:[],checkedAt:new Date().toISOString(),
        notices:[],...req.connectionsOnly&&{splitTickets:[[a,b]]}}))}});
    });
    await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&home=1&applications=1');
    await page.getByRole('button',{name:'打开我的行程',exact:true}).click();
    await button('智能规划').click();
    await app.getByLabel('告诉小舱你的出行要求').fill('2099年1月30日成都天府去大阪关西，4人，允许中转。');
    await button('让小舱规划').click();
    const choices=app.getByRole('region',{name:'方案对比'});
    await choices.locator('.tc-card').filter({hasText:'XY456'}).waitFor();
    await choices.getByRole('button',{name:'重新查询',exact:true}).click();
    await button('让小舱规划').waitFor();
    expect(requests).toEqual([false,true,false,true]);
    expect(await choices.locator('.tc-ticket').count()).toBe(2);
    const fees=choices.locator('.tc-charges');
    await fees.locator('summary').first().click();
    await fees.getByText('按每人金额换算',{exact:true}).click();
    await fees.getByLabel('第 1 段 · 税费每人金额',{exact:true}).fill('89.10');
    await fees.getByRole('button',{name:'确认 4 人合计 ¥356.40'}).click();
    expect(await fees.getByLabel('第 1 段 · 税费',{exact:true}).inputValue()).toBe('356.4');
    expect(await choices.locator('.tc-card').innerText()).toContain('13,120.8');
    // Re-entering a verified total for just the first ticket must replace
    // the same tax, not charge it again or absorb the second ticket's fare.
    await fees.getByText('按含税总价补差',{exact:true}).click();
    const total=fees.getByLabel('第 1 段全员含税总价');
    await total.fill('1759.99');
    expect(await fees.getByRole('button',{name:'确认税费',exact:true}).isDisabled()).toBe(true);
    await total.fill('2116.40');
    await fees.getByRole('button',{name:'确认全员税费 ¥356.40'}).click();
    expect(await choices.locator('.tc-card').innerText()).toContain('13,120.8');
    expect(await fees.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await choices.locator('footer button.primary').click();
    await button('查班次·出方案').waitFor();
    const saved=store.itinerary.list('local').plans?.find(plan=>plan.date===date&&plan.legs[0].ticket?.offer.number==='XY123');
    expect(saved?.legs.map(l=>l.ticket?.offer.number)).toEqual(['XY123','XY456']);
    expect(saved?.legs[0].charges?.tax).toBe(356.4);
  }finally{await page.close();}
},45000);
