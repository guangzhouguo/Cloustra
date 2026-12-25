import {COMMUNITY_HALL_ID} from '../src/client/town/workspace-buildings';
import {FUEL_BUILDING_ID} from '../src/shared/fuel';
import {COLLABORATION_BUILDING_ID} from '../src/shared/collaboration';
import {antigravityModelCatalog} from '../src/shared/antigravity-models';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';
import {mkdir} from 'node:fs/promises';
import type {LibraryPage} from '../src/shared/host-library';
import {OFFICE_WORKSPACE_ID} from '../src/shared/office-workspace';
import {emptyTownLayout,townLayoutWriteSchema} from '../src/shared/town-layout';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {DeviceWorkspaces}=require('../native/desktop/device-workspaces.mjs'),{targetPartition}=require('../native/desktop/browser-target.mjs');
const project='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222',b='33333333-3333-4333-8333-333333333333',native='44444444-4444-4444-8444-444444444444',nativeB='55555555-5555-4555-8555-555555555555',pending='66666666-6666-4666-8666-666666666666',zcode='77777777-7777-4777-8777-777777777777';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});},30000);
afterAll(async()=>{
 try{await browser?.close();}
 finally{await server?.close();}
},60000);
async function open(width=1440,app:boolean|'desktop'|'tabs'|'workbench'|'browser'=false,long=false,archived=false,android=false,{engine=browser,hasTouch=false,entry,withQuestion=false,deferOpen=false}:{engine?:Browser;hasTouch?:boolean;entry?:'saved'|'link';withQuestion?:boolean;deferOpen?:boolean}={}){
 const page=await engine.newPage({viewport:{width,height:1000},hasTouch,userAgent:android?'CloustraWorkspaceAndroid/1':app==='desktop'?'Mozilla/5.0 Chrome/140.0 Electron/38.0':undefined});page.setDefaultTimeout(8000);const errors:string[]=[],writes:string[]=[],reads:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 // Pin the user's web layout when testing a particular navigation model, even after resize or reload.
 if(app==='tabs'||app==='workbench')await page.addInitScript(layout=>localStorage.setItem('cloustra:web-layout',layout),app==='tabs'?'tabs':'desktop');
 const state={fail:false,saved:false,interrupted:false,text:'正在整理实验结果',version:1};
 const summary=(id:string,title:string)=>({id,provider:'codex',title,cwd:'/fixture',model:'gpt',updatedAt:'2026-11-05T00:00:00Z',archived:false,state:'idle',stateSource:'native',latestTurn:{id:'turn',status:'inProgress'},capabilities:{read:true,send:true,interrupt:true}});
 const sessions=[{id:a,projectId:project,title:long?'模型对比实验'+('超长任务标题'.repeat(60)):'模型对比实验',nativeThreadId:native},{id:b,projectId:project,title:'文献整理支线',nativeThreadId:nativeB},{id:pending,projectId:project,title:'尚未连接支线',nativeThreadId:null}].map(s=>({...s,cwd:'/fixture',agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'2026-11-05T00:00:00Z',summary:s.nativeThreadId?summary(s.nativeThreadId,s.title):null}));
 sessions.push({...sessions[0],id:zcode,title:'ZCode 支线',nativeThreadId:'88888888-8888-4888-8888-888888888888',agent:'zcode',summary:null});
 if(archived)for(const session of sessions)session.archived=true;
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url());reads.push(url.pathname+url.search);if(route.request().method()!=='GET')writes.push(url.pathname);
  // Account switching mounts the same host APIs under each computer's URL.
  url.pathname=url.pathname.replace(/^\/computers\/[^/]+(?=\/api\/)/,'');
  if(url.pathname==='/api/files')return route.fulfill({json:{
   items:[],breadcrumbs:[],total:0,nextOffset:null,counts:{files:0,photos:0,backups:0,trash:0},uploadLimit:1024,
  } satisfies LibraryPage});
  if(url.pathname==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:long?'PROJECT'+('LongUnbrokenName'.repeat(30)):'Decision 实验室',roots:['/fixture'],nativeProjectId:null}],sessions,observedAt:'now',sync:{available:!state.saved,note:state.saved?'目录暂未更新，显示保存记录。':''}}});
  if(url.pathname.includes(pending))return route.fulfill({status:409,json:{error:'会话尚未连接 Agent。'}});
  if(url.pathname.endsWith('/sync')){
   if(state.fail)return route.fulfill({status:503,json:{error:'主机暂时离线'}});
   const session=url.pathname.includes(a)?sessions[0]:sessions[1];
   return route.fulfill({json:{type:'snapshot',cursor:'v'+state.version,detail:{workspace:{sessionId:session.id,projectId:project,source:state.saved?'saved':'live'},session:summary(session.nativeThreadId??session.id,session.title),items:[...(withQuestion?[{id:'user',role:'user',kind:'userMessage',text:'整理实验记录',timestamp:null}]:[]),{id:'message',role:'assistant',kind:'agentMessage',text:state.text,timestamp:null}],latestTurn:{id:'turn',status:state.interrupted?'interrupted':'inProgress'},coverage:'complete',coverageNote:'',totalItems:withQuestion?2:1,usage:{source:'fixture',note:''},observedAt:'now'}}});
  }
  if(url.pathname===`/api/workspace/sessions/${zcode}`)return route.fulfill({json:{session:{...summary('88888888-8888-4888-8888-888888888888','ZCode 支线'),provider:'zcode'},items:[{id:'z',role:'assistant',kind:'agentMessage',text:'ZCode 真实进度',timestamp:null}],totalItems:1,coverage:'complete',coverageNote:'',usage:{source:'fixture',note:''},observedAt:'now'}});
  if(url.pathname.endsWith('/manager/preferences'))return route.fulfill({json:{revision:0,grouping:'all'}});
  if(url.pathname.endsWith('/manager'))return route.fulfill({json:{items:[{id:'saved:'+a+':report',key:'a'.repeat(64),name:'真实实验报告.pdf',threadId:a,sourcePath:'/fixture/report.pdf',available:true,type:'document',apps:[]}],total:1,nextOffset:null,settings:{revision:0,pins:[],collections:[]},apps:[],collections:[],types:[],discoveryAvailable:true}});
  if(app){
   const path=url.pathname,bootstrap={csrfToken:'fixture-csrf',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'Fixture',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:'2026-11-05'},adapters:[],messages:[],tasks:[]};
   const value=path==='/api/bootstrap'?bootstrap:path==='/api/mobile/access'?{mode:'local',paired:true,enabled:true}:path==='/api/apps/codex/bridge'?{state:'ready',canSend:true,reason:'',interruptCurrentTurn:withQuestion}:path.endsWith('/deliveries')?[]:path==='/api/host/capabilities'?{observedAt:'now',checking:false,features:[]}:{csrfToken:'fixture-csrf',computers:[],devices:[]};return route.fulfill({json:value});
  }
  return route.fulfill({status:404,json:{error:'unhandled fixture route'}});
 });
 if(entry==='saved'){await page.route(origin+'/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/office-entry.tsx"></script></body></html>'}));await page.addInitScript(({id,old})=>{localStorage.setItem('butler:town-position',JSON.stringify({place:'office',desk:true,projectId:'',filesSession:'',sessionId:old,overview:false}));localStorage.setItem('butler:last-application','codex');localStorage.setItem('butler:last-home-surface','workflow');localStorage.setItem('butler:workspace-session',JSON.stringify({id,nativeThreadId:null}));},{id:a,old:b});}
 if(entry==='link')await page.addInitScript(id=>sessionStorage.setItem('butler:last-session:codex',id),nativeB);
 const path=entry==='saved'?'/':entry==='link'?'/tests/fixtures/workflow-console.html?view=app&app=codex&workspaceSession='+a:
  app==='tabs'||app==='browser'?'/':app==='desktop'||app==='workbench'?'/?town=1':app?'/tests/fixtures/workflow-console.html?view=app&town=1':'/tests/fixtures/town-workspace.html';
 if(!deferOpen){
  await page.goto(origin+path,{waitUntil:'domcontentloaded',timeout:30000});
  await page.getByRole('main',{name:app==='tabs'||app==='browser'?'会话':'云舱城镇',exact:true}).waitFor();
 }
 return {page,state,sessions,reads,writes,errors};
}
for(const width of [1440,390])it(`drills into the counted town activity and opens its original session at ${width}px`,async()=>{
 const {page,sessions,writes}=await open(width);
 try{
  const running=page.getByRole('button',{name:'运行中会话，2 条',exact:true});
  const scene=page.locator('.town-scene');
  const before=await scene.boundingBox();
  await running.click({timeout:4000});
  const list=page.getByRole('region',{name:'运行中会话',exact:true});
  await list.waitFor();
  expect(await scene.boundingBox()).toEqual(before);
  const trigger=(await running.boundingBox())!,dropdown=(await list.boundingBox())!;
  expect(dropdown.y).toBeCloseTo(trigger.y+trigger.height+6,0);
  expect(dropdown.x).toBeGreaterThanOrEqual(0);
  expect(dropdown.x+dropdown.width).toBeLessThanOrEqual(width);
  await page.keyboard.press('Escape');
  expect(await list.isVisible()).toBe(false);
  expect(await running.evaluate(el=>el===document.activeElement)).toBe(true);
  await running.click();
  expect(await list.getByRole('button').allTextContents()).toEqual([
   expect.stringContaining('模型对比实验'),expect.stringContaining('文献整理支线')
  ]);
  expect(await list.getByText('Decision 实验室',{exact:false}).count()).toBe(2);
  const waiting=page.getByRole('button',{name:'待回复会话，0 条',exact:true});
  await waiting.focus();await page.keyboard.press('Enter');
  const pendingList=page.getByRole('region',{name:'待回复会话',exact:true});
  await pendingList.getByText('目前没有待回复的会话。').waitFor();
  expect(await list.count()).toBe(0);
  Object.assign(sessions[1],{pendingInteractionCount:2});
  Object.assign(sessions[0].summary!,{stateSource:'persisted'});
  Object.assign(sessions[0],{nativeRunState:'inactive'});
  await page.getByRole('button',{name:'测试更新',exact:true}).click();
  expect(await pendingList.isVisible()).toBe(false);
  await page.getByRole('button',{name:'待回复会话，1 条'}).click();
  const row=pendingList.getByRole('button',{name:/文献整理支线/});
  await row.waitFor();
  expect(await pendingList.getByRole('button').count()).toBe(1);
  expect(await page.getByRole('button',{name:'运行中会话，0 条'}).count()).toBe(1);
  expect(await page.getByRole('button',{name:'待回复会话，1 条'}).getAttribute('aria-expanded')).toBe('true');
  await row.click();expect(await page.locator('output').textContent()).toBe(b);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);
async function openWorkspaceSearch(page:Page){
 const search=page.getByRole('button',{name:'找功能',exact:true});
 if(!await search.first().isVisible())return page.getByRole('button',{name:'搜索云舱',exact:true}).first().click();
 await search.first().click();
}
async function openSessionSettings(page:Page){
 await openWorkspaceSearch(page);
 const finder=page.getByRole('dialog',{name:'找功能',exact:true});
 expect(await finder.getByRole('button',{name:'会话交互',exact:true}).count()).toBe(1);
 await finder.getByRole('button',{name:'会话设置',exact:true}).click();
}
async function appearanceSettings(page:Page){
 await openWorkspaceSearch(page);
 const search=page.getByRole('dialog',{name:'找功能',exact:true});
 await search.getByRole('searchbox').fill('主题');
 await search.getByRole('button',{name:'外观',exact:true}).click();
 return page.getByRole('dialog',{name:'外观设置',exact:true});
}
async function townTool(page:Page,name:string){
 await page.getByRole('button',{name,exact:true}).click();
}
async function openOfficeDirectory(page:Page){
 const directory=page.getByRole('button',{name:'办公室目录',exact:true});
 if(!await directory.isVisible())await openWorkspaceSearch(page);
 await directory.click();
}
async function openPhoneCopilot(page:Page){
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'找功能'}).click();
 const finder=page.getByRole('dialog',{name:'找功能'});
 await finder.getByRole('searchbox').fill('小舱');
 await finder.getByRole('button',{name:/小舱/}).click();
}
async function add(page:Page,name:string){
 const addButton=page.getByRole('button',{name:'添加任务窗口',exact:true});
 if(await addButton.isVisible())await addButton.click();
 else if(await page.getByRole('button',{name:'添加办公室会话',exact:true}).isVisible())await page.getByRole('button',{name:'添加办公室会话',exact:true}).click();
 else await page.getByRole('button',{name:'选择任务支线',exact:true}).click();
 await page.getByRole('dialog',{name:'选择任务支线'}).getByRole('button',{name:'添加 '+name,exact:true}).click();
}
for(const width of [1440,390])it(`opens applications from town without duplicate desktop rail entries at ${width}px`,async()=>{
 const {page,errors}=await open(width,true);try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const rail=page.getByRole('navigation',{name:'应用切换',exact:true,includeHidden:true});
  expect(await rail.getByText('工作台',{exact:true}).count()).toBe(0);
  for(const name of ['打开邮箱','打开 PS','打开 项目','打开应用中心','打开 Codex Server','打开 Multi Agent 工作台'])expect(await rail.getByRole('button',{name,exact:true,includeHidden:true}).count()).toBe(0);
  const town=page.getByRole('main',{name:'云舱城镇'});
  const switcher=town.getByRole('button',{name:'切换工作区',exact:true});
  const apps=page.getByRole('dialog',{name:'切换工作区',exact:true});
  const menu=rail.getByRole('button',{name:'更多应用与工具'});
  if(width===390){
   await switcher.click();
   await apps.waitFor();
   for(const name of ['切换到项目','切换到ZCode 历史','切换到 Codex Server','切换到 Multi Agent'])expect(await apps.getByRole('button',{name,exact:true}).isVisible()).toBe(true);
   for(const name of ['切换到应用中心','切换到云舱城镇'])expect(await apps.getByRole('button',{name,exact:true}).count()).toBe(0);
   expect(await apps.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   await page.keyboard.press('Escape');
  }else{
   await town.waitFor();
   expect(await switcher.count()).toBe(0);
   await menu.click();
   for(const name of ['全部项目','应用中心','任务','打开云舱会议'])expect(await rail.getByRole('button',{name,exact:true}).isVisible()).toBe(true);
   await page.keyboard.press('Escape');
  }
  await mkdir('.local/town-primary',{recursive:true});await page.screenshot({path:`.local/town-primary/apps-${width}.png`});
  await town.getByRole('button',{name:'打开应用中心',exact:true}).click();
  await page.getByRole('main',{name:'应用中心',exact:true}).waitFor();expect(await apps.count()).toBe(0);
  await page.getByRole('button',{name:'打开PS 图片编辑',exact:true}).click();
  await page.getByRole('button',{name:'切换绘画应用',exact:true}).click();
  await page.locator('.paint-navigation').getByRole('button',{name:'切换到云舱城镇',exact:true}).click();await town.waitFor();
  await town.getByRole('button',{name:'打开应用中心',exact:true}).click();
  await page.getByRole('button',{name:'返回城镇',exact:true}).click();await town.waitFor();
  if(width===390){await switcher.click();await apps.getByRole('button',{name:'切换到邮箱',exact:true}).click();}
  else{await menu.click();await rail.getByRole('button',{name:'邮箱',exact:true}).click();}
  await page.getByRole('main',{name:'轻量邮箱',exact:true}).getByRole('button',{name:'返回城镇',exact:true}).click();await town.waitFor();
  await mkdir('.local/town-primary',{recursive:true});await page.screenshot({path:`.local/town-primary/town-${width}.png`,fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);
it.each([true,false])('fills a desktop window after connection layout changes (touch=%s)',async hasTouch=>{
 const {page,errors,writes}=await open(1244,true,false,false,false,{hasTouch});try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.locator('.workspace-body').evaluate(el=>{const banner=document.createElement('div');banner.id='connection-layout-fixture';banner.style.height='160px';banner.textContent='正在连接主机';el.prepend(banner);});
  await townTool(page,'我的办公室');await add(page,'模型对比实验');
  const input=page.getByRole('textbox',{name:'给 Codex 会话 模型对比实验 发送消息',exact:true});await input.waitFor();
  await page.locator('#connection-layout-fixture').evaluate(el=>el.remove());
  await expect.poll(()=>page.locator('.codex-composer-wrap:visible').evaluate(el=>Math.abs(innerHeight-el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(1);
  const before=await input.boundingBox();await input.click();
  await expect.poll(async()=>(await input.boundingBox())!.y).toBe(before!.y);
  await input.fill('保留未发送草稿');await input.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(3,3));
  for(const height of [875,1100]){
   await page.setViewportSize({width:1244,height});
   await expect.poll(()=>page.locator('.codex-composer-wrap:visible').evaluate(el=>Math.abs(innerHeight-el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(1);
   expect(await input.evaluate(el=>({focused:el===document.activeElement,start:(el as HTMLTextAreaElement).selectionStart,text:(el as HTMLTextAreaElement).value,scroll:document.scrollingElement!.scrollTop}))).toEqual({focused:true,start:3,text:'保留未发送草稿',scroll:0});
  }
  expect(errors).toEqual([]);expect(writes.filter(path=>path.includes('/messages')||path.includes('/deliveries'))).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([390,1440])('shares the app tabs, project sessions and browser history at %ipx',async width=>{
 const {page,writes,errors}=await open(width,'tabs');
 try{
  const nav=page.getByRole('navigation',{name:'主导航',exact:true});
  expect(await nav.getByRole('button').allTextContents()).toEqual(width<800?['会话','项目','枢纽','我']:['会话','项目','我的城镇','枢纽','我']);
  await page.getByRole('main',{name:'会话',exact:true}).getByRole('button',{name:/文献整理支线/}).waitFor();
  await nav.getByRole('button',{name:'项目',exact:true}).click();
  const projects=page.getByRole('main',{name:'项目',exact:true});
  await projects.getByRole('button',{name:/Decision 实验室/}).click();
  const list=page.getByRole('main',{name:'Decision 实验室的会话',exact:true});
  await list.waitFor();
  await page.reload();
  const row=list.getByRole('button',{name:/文献整理支线/});
  await row.click();
  const composer=page.getByRole('textbox',{name:'给 Codex 会话 文献整理支线 发送消息',exact:true});
  await composer.fill('稍后继续整理');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  const back=page.getByRole('button',{name:'返回项目',exact:true});
  await back.click();
  await row.waitFor();expect(new URL(page.url()).searchParams.get('workspaceProject')).toBe(project);
  await page.goForward();await composer.waitFor();
  expect(await composer.inputValue()).toBe('稍后继续整理');
  await page.goBack();await row.waitFor();
  await page.getByRole('button',{name:'返回项目列表'}).click();await projects.waitFor();
  expect(new URL(page.url()).searchParams.has('workspaceProject')).toBe(false);
  await nav.getByRole('button',{name:'枢纽',exact:true}).click();
  await page.getByRole('button',{name:'文件中心',exact:true}).click();
  await page.getByRole('heading',{name:'文件中心',exact:true}).first().waitFor();
  expect(new URL(page.url()).searchParams.get('files')).toBe('1');
  await page.reload();
  await page.getByRole('button',{name:'返回枢纽'}).click();
  await nav.getByRole('button',{name:'我',exact:true}).click();
  expect(await page.getByRole('button',{name:/账号与设备/}).isVisible()).toBe(true);
  expect(await page.locator('a[href*="/_cloustra/android/"]').count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.goto(origin+'/?app=codex&workspaceSession='+a);
  await page.getByRole('textbox',{name:'给 Codex 会话 模型对比实验 发送消息',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回会话'}).click();await nav.waitFor();
  expect(new URL(page.url()).searchParams.has('workspaceSession')).toBe(false);
  expect(writes.filter(path=>path.endsWith('/messages'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},45000);

it.each(['Chrome','WebKit'])('keeps the desktop web tabs and conversation list on rotating touch tablets in %s',async name=>{
 const engine=name==='WebKit'?await webkit.launch():browser;
 const {page,errors}=await open(768,'browser',false,false,false,{engine,hasTouch:true});
 try{
  const nav=page.getByRole('navigation',{name:'主导航'});
  const buttons=nav.getByRole('button');
  const desktopTabs=['会话','项目','我的城镇','枢纽','我'];
  expect(await buttons.allTextContents()).toEqual(desktopTabs);
  await page.getByRole('main',{name:'会话',exact:true}).getByRole('button',{name:/文献整理支线/}).waitFor();
  expect(await page.locator('.phone-source').count()).toBe(0);
  expect(await page.locator('.chat-device').isVisible()).toBe(true);
  if(engine===browser){
   const screen=await page.context().newCDPSession(page);
   await screen.send('Emulation.setDeviceMetricsOverride',{width:460,height:1024,screenWidth:768,screenHeight:1024,deviceScaleFactor:1,mobile:true});
   expect(await buttons.allTextContents()).toEqual(desktopTabs);
   await screen.send('Emulation.clearDeviceMetricsOverride');
  }
  await nav.getByRole('button',{name:'枢纽',exact:true}).tap();
  const discover=page.getByRole('main',{name:'枢纽',exact:true});
  await discover.waitFor();
  for(const [width,height] of [[1024,768],[834,1194],[1194,834],[600,960],[1440,900],[844,390],[390,844],[768,1024]]){
   const phone=Math.min(width,height)<600;
   await page.setViewportSize({width,height});
   await expect.poll(()=>buttons.allTextContents()).toEqual(phone?['会话','项目','枢纽','我']:desktopTabs);
   expect(await discover.getByRole('button',{name:'我的城镇'}).count()).toBe(phone?1:0);
   expect(await nav.locator('[aria-current=page]').innerText()).toBe('枢纽');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(await page.evaluate(()=>localStorage.getItem('cloustra:web-layout'))).toBeNull();
  expect(errors).toEqual([]);
 }finally{await page.close();if(engine!==browser)await engine.close();}
},30000);

it('uses the visible desktop workbench toolbar on a touch tablet when selected',async()=>{
 const {page}=await open(768,'workbench',false,false,false,{hasTouch:true});
 try{
  await page.getByRole('button',{name:'稍后设置'}).click();
  const nav=page.getByRole('navigation',{name:'应用切换',exact:true});
  for(const [width,height] of [[768,1024],[1024,768],[834,1194],[1280,900]]){
   await page.setViewportSize({width,height});
   expect(await nav.getByRole('button',{name:'找功能',exact:true}).isVisible()).toBe(true);
   expect(await page.locator('.phone-workspace-nav:visible,.mobile-workspace-navigation:visible').count()).toBe(0);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(await page.evaluate(()=>localStorage.getItem('cloustra:web-layout'))).toBe('desktop');
 }finally{await page.close();}
},30000);

it('restores Android town links and the selected tab after a host switch at startup',async()=>{
 const {page,errors}=await open(390,true,false,false,true,{hasTouch:true});
 try{
  const entry=origin+'/_cloustra/mobile-ui/#mobile-tab=';
  const nav=page.getByRole('navigation',{name:'主导航'});
  await page.goto(entry+'town');
  await page.getByRole('button',{name:'稍后设置'}).click();
  await page.getByRole('region',{name:'城镇地图'}).waitFor();
  expect(await nav.locator('[aria-current=page]').innerText()).toBe('枢纽');
  expect(new URL(page.url()).hash).toBe('');
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));
  await page.getByRole('main',{name:'枢纽'}).getByRole('button',{name:'我的城镇'}).waitFor();
  await page.setViewportSize({width:1024,height:768});
  await nav.getByRole('button',{name:'我的城镇',exact:true}).tap();
  await page.getByRole('region',{name:'城镇地图'}).waitFor();
  expect(await nav.locator('[aria-current=page]').innerText()).toBe('我的城镇');
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));
  await page.getByRole('main',{name:'会话',exact:true}).waitFor();
  expect(await page.locator('.chat-device').isVisible()).toBe(true);
  await page.setViewportSize({width:390,height:844});
  await page.goto('about:blank');
  await page.goto(entry+'me');
  await page.getByRole('main',{name:'我',exact:true}).waitFor();
  expect(await nav.locator('[aria-current=page]').innerText()).toBe('我');
  expect(new URL(page.url()).hash).toBe('');
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each(['web','android'])('shares the desktop tools in Hub and keeps Me personal on %s',async platform=>{
 const android=platform==='android';
 const {page,errors}=await open(390,true,false,false,android,{hasTouch:true});
 try{
  await page.goto(origin+(android?'/_cloustra/mobile-ui/#mobile-tab=discover':'/?workspaceTab=discover'));
  if(android)await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  const nav=page.getByRole('navigation',{name:'主导航'});
  await nav.waitFor();
  expect(await nav.getByRole('button').allTextContents()).toContain('枢纽');
  const hub=page.getByRole('main',{name:'枢纽',exact:true});
  await hub.waitFor();
  expect(await hub.getByRole('button').first().innerText()).toBe('我的城镇');
  expect(await hub.getByRole('button',{name:/^(任务|工作总览|更多选项|主机锁屏)$/}).count()).toBe(0);
  const town=await hub.getByRole('button',{name:'我的城镇',exact:true}).boundingBox();
  const files=await hub.getByRole('button',{name:'文件中心',exact:true}).boundingBox();
  const apps=await hub.getByRole('button',{name:'应用中心',exact:true}).boundingBox();
  expect(town!.y+town!.height).toBeLessThan(files!.y);
  expect(town!.x).toBeLessThanOrEqual(files!.x);
  expect(town!.x+town!.width).toBeGreaterThanOrEqual(apps!.x+apps!.width);
  for(const name of ['我的城镇','文件中心','应用中心','云舱会议','小舱','剪贴板','功能状态','账号与密钥','外观','未来方向']){
   expect(await hub.getByText(name,{exact:true}).count(),name).toBe(1);
  }
  const locale=hub.getByRole('combobox',{name:'界面语言'});
  await locale.waitFor();
  for(const title of ['关于云舱Cloustra','About Cloustra']){
   const entry=page.getByRole('button',{name:title,exact:true});
   await entry.tap({timeout:2500});
   const about=page.getByRole('dialog',{name:title,exact:true});
   expect(await about.getByRole('button').count()).toBe(1);
   expect(await about.innerText()).toMatch(/\d+\.\d+\.\d+/);
   expect(await about.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
   expect(await about.innerText()).toContain(title==='About Cloustra'?'Workspace version':'工作台版本');
   if(title==='About Cloustra')expect(await about.innerText()).not.toMatch(/\p{Script=Han}/u);
   await about.getByRole('button').tap();
   await page.getByRole('combobox',{name:/^(界面语言|Language)$/}).selectOption(title==='About Cloustra'?'zh-CN':'en');
  }
  await hub.getByRole('button',{name:'未来方向'}).tap();
  const future=page.getByRole('dialog',{name:'未来方向'});
  for(const name of ['邮箱','云舱助手','图片编辑'])await future.getByRole('button',{name,exact:true}).waitFor();
  await future.getByRole('button',{name:'返回枢纽'}).tap();
  await hub.getByText('功能状态',{exact:true}).tap();
  const status=page.getByRole('dialog',{name:'功能状态',exact:true});
  await status.locator('[data-setup-step=codex]').waitFor();
  expect(await status.locator('[data-setup-step=documents]').count()).toBe(0);
  await status.getByRole('button',{name:'关闭功能状态'}).tap();
  await nav.getByRole('button',{name:'我',exact:true}).tap();
  const me=page.getByRole('main',{name:'我',exact:true});
  await me.getByRole('button',{name:/账号与设备/}).waitFor();
  expect(await me.getByRole('button',{name:/账号与密钥|外观|设置|功能状态|剪贴板/}).count()).toBe(0);
  expect(await me.getByRole('link',{name:/备份/}).count()).toBe(android?1:0);
  expect(await me.locator('.android-group:empty').count()).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('moves town between Hub and the tab bar when resizing the web workspace on WebKit',async()=>{
 const engine=await webkit.launch();
 try{
  const {page}=await open(320,'tabs',false,false,false,{engine});
  const nav=page.getByRole('navigation',{name:'主导航'});
  expect(await nav.getByRole('button').allTextContents()).toEqual(['会话','项目','枢纽','我']);
  await nav.getByRole('button',{name:'枢纽',exact:true}).click();
  const discoverTown=page.getByRole('main',{name:'枢纽'}).getByRole('button',{name:'我的城镇',exact:true});
  await discoverTown.click();
  const actions=page.locator('.android-detail-mast .android-actions');
  await actions.getByRole('button',{name:'搜索云舱',exact:true}).waitFor();
  expect(await actions.getByRole('button').count()).toBe(1);
  await page.getByRole('button',{name:'返回枢纽',exact:true}).click();
  await discoverTown.waitFor();
  await page.setViewportSize({width:1024,height:768});
  const townTab=nav.getByRole('button',{name:'我的城镇',exact:true});
  await townTab.waitFor();
  expect(await discoverTown.count()).toBe(0);
  await townTab.click();
  await page.getByRole('main',{name:'云舱城镇',exact:true}).waitFor();
  await actions.getByRole('button',{name:'搜索云舱',exact:true}).waitFor();
  expect(await actions.getByRole('button').count()).toBe(1);
  await page.goBack();
  await page.getByRole('main',{name:'枢纽',exact:true}).waitFor();
  const box=await nav.boundingBox();
  expect(box!.x).toBeGreaterThan(0);
  expect(box!.y+box!.height).toBeLessThanOrEqual(769);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await engine.close();}
},30000);

it('keeps the web tab and appearance when switching computers, failing and retrying',async()=>{
 const {page}=await open(1440,'tabs');
 const hosts=[{id:a,name:'第一台'},{id:b,name:'第二台'}].map(h=>({...h,url:origin+'/computers/'+h.id+'/',platform:'linux',online:true}));
 let available=false;
 try{
  await page.route('**/api/account/session',route=>{
   const hostId=new URL(route.request().url()).pathname.split('/')[2];
   if(hostId===b&&!available)return route.fulfill({status:503,json:{error:'暂时离线'}});
   return route.fulfill({json:{account:{id:project,email:'user@example.test'},session:{id:native},csrfToken:'fixture',hostId,hosts}});
  });
  await page.goto(hosts[0].url+'?app=codex');
  const nav=page.getByRole('navigation',{name:'主导航',exact:true});
  await page.getByRole('main',{name:'会话',exact:true}).waitFor();
  await page.getByRole('button',{name:'连接设备 · 第一台'}).click();
  const devices=page.getByRole('dialog',{name:'我的云舱设备'});
  expect(await devices.getByRole('link',{name:/第二台/}).isVisible()).toBe(true);
  await devices.getByRole('button',{name:'收起设备图'}).click();
  await nav.getByRole('button',{name:'枢纽',exact:true}).click();
  await page.getByRole('button',{name:'外观',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'外观设置'});
  await settings.getByRole('combobox',{name:'明暗模式'}).selectOption('dark');
  await settings.getByRole('radio',{name:'林间小径',exact:true}).check();
  await settings.getByRole('button',{name:'关闭外观设置'}).click();
  await nav.getByRole('button',{name:'我',exact:true}).click();
  await page.getByRole('button',{name:/账号与设备/}).click();
  const target=page.getByRole('dialog',{name:'账号与设备'}).getByRole('link',{name:/第二台/});
  const link=new URL((await target.getAttribute('href'))!);
  expect(link.pathname).toBe('/computers/'+b+'/');
  expect([...link.searchParams.keys()]).toEqual(['workspaceTab']);
  expect(link.hash).toBe('#mobile-view=me,dark,classic');
  await target.click();
  await page.getByRole('alert').waitFor();
  expect(await nav.getByRole('button',{name:'我',exact:true}).getAttribute('aria-current')).toBe('page');
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
  expect(await page.locator('html').getAttribute('data-interface-theme')).toBe('classic');
  expect(await page.locator('html').getAttribute('data-town-scenery')).toBe('forest');
  expect(new URL(page.url()).hash).toBe('');
  await nav.getByRole('button',{name:'项目',exact:true}).click();
  expect(await page.getByRole('button',{name:/Decision 实验室/}).count()).toBe(0);
  available=true;
  await page.getByRole('button',{name:'重新连接'}).click();
  await page.getByRole('main',{name:'项目',exact:true}).getByRole('button',{name:/Decision 实验室/}).waitFor();
  expect(new URL(page.url()).pathname).toBe('/computers/'+b+'/');
 }finally{await page.close();}
},35000);

it('keeps the recent session and street entrances in reach on a phone',async()=>{
 const {page}=await open(390,'workbench');
 try{
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const map=page.getByRole('region',{name:'城镇地图'});
  const indicators=await page.locator('.town-day-stats>span,.town-day-stats>button').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node,'::before').backgroundColor));
  expect(new Set(indicators).size).toBe(2);
  const recent=await page.locator('.town-resume').boundingBox();
  expect(recent!.y+recent!.height).toBeLessThan(page.viewportSize()!.height);
  expect(await map.getByRole('combobox',{name:'建筑目录'}).count()).toBe(0);
  expect(await map.getByRole('button',{name:/^(收起|展开)地图$/}).count()).toBe(0);
  for(const name of ['AI中心','协作中心','邮局','小镇集市','LLM额度中心','邻里会馆']){
   const landmark=map.getByRole('button',{name:'进入 '+name,exact:true});
   const hit=(await landmark.boundingBox())!;
   expect(hit.width).toBeGreaterThanOrEqual(44);
   expect(hit.height).toBeGreaterThanOrEqual(44);
   await landmark.click({trial:true});
  }
  expect(await map.getByRole('button',{name:'进入建筑',exact:true}).count()).toBe(0);
  const illustrations=await map.locator('.town-building-art').evaluateAll(images=>images.map(image=>image.getAttribute('href')));
  expect(await map.getByRole('button',{name:'进入 邻里会馆',exact:true}).count()).toBe(1);
  expect(illustrations).toHaveLength(6);
  expect(illustrations.every(Boolean)).toBe(true);
  expect(new Set(illustrations).size).toBe(illustrations.length);
  await page.getByRole('button',{name:'图书馆与文件',exact:true}).click();
  await page.getByRole('button',{name:'打开 真实实验报告.pdf',exact:true}).waitFor();
 }finally{await page.close();}
},30000);

it.each([true,false])('uses one shortcut row and fills the remaining phone height with the map (Android=%s)',async android=>{
 const {page,errors}=await open(411,android?true:'tabs',true,!android,android,{hasTouch:true});
 try{
  const screen=await page.context().newCDPSession(page);
  await screen.send('Emulation.setSafeAreaInsetsOverride',{insets:{top:52,topMax:52}});
  if(android)await page.getByRole('button',{name:'稍后设置'}).tap();
  else{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'枢纽'}).tap();
   await page.getByRole('main',{name:'枢纽'}).getByRole('button',{name:'我的城镇',exact:true}).tap();
  }
  const resume=page.locator('.town-resume');
  await page.locator('.town-scene').waitFor();
  await resume.getByText(android?/模型对比实验|文献整理支线/:/尚无最近会话/).waitFor();
  expect(await resume.isDisabled()).toBe(!android);
  for(const [width,height] of [[411,840],[390,790],[390,844],[320,720],[800,1120]]){
   await page.setViewportSize({width,height});
   const layout=await page.locator('.town-workspace').evaluate(el=>{
    const box=(selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
    const mast=box('.android-detail-mast'),stats=box('.town-day-stats button');
    const resume=box('.town-resume'),office=box('.town-office-shortcut');
    const map=box('.campus-map'),street=box('.town-scene'),tabs=box('.android-tabs');
    return {headerGap:stats.top-mast.bottom,touch:stats.height,top:resume.top-office.top,
     equalHeight:resume.height-office.height,overlap:resume.right>office.left,
     mapGap:map.top-office.bottom,bottom:tabs.top-street.bottom,overflow:el.scrollWidth-el.clientWidth,
     scroll:el.scrollHeight-el.clientHeight};
   });
   if(width>=600){
    expect(await page.locator('.town-action-label').isVisible()).toBe(true);
    expect(layout.overflow).toBe(0);
    expect(layout.overlap).toBe(false);
    await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'我的城镇'}).waitFor();
    continue;
   }
   expect(await page.locator('.town-action-label').isVisible()).toBe(false);
   expect(layout.headerGap).toBeGreaterThanOrEqual(0);
   expect(layout.headerGap).toBeLessThanOrEqual(6);
   expect(layout.touch).toBeGreaterThanOrEqual(44);
   expect(layout.overlap).toBe(false);
   expect(layout.top).toBe(0);
   expect(layout.equalHeight).toBe(0);
   expect(layout.mapGap).toBeGreaterThanOrEqual(0);
   expect(layout.mapGap).toBeLessThanOrEqual(10);
   expect(layout.bottom).toBeGreaterThanOrEqual(0);
   expect(layout.bottom).toBeLessThanOrEqual(16);
   expect(layout.overflow).toBe(0);
   expect(layout.scroll).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('keeps Android town actions in the header and unwinds a menu, rename and edit before leaving',async()=>{
 const {page,errors}=await open(360,true,false,false,true,{hasTouch:true});
 const back=()=>page.evaluate(()=>!window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{layout:emptyTownLayout(),revision:1}}));
  await page.reload();
  await button('稍后设置').tap();
  await button('编辑建筑').waitFor();
  expect(await button('切换工作区').count()).toBe(0);
  expect(await button('打开应用中心').count()).toBe(0);
  await button('工作区').tap();
  await button('刷新城镇目录').waitFor();
  expect(await back()).toBe(true);
  await button('运行中会话，2 条').tap();
  const list=page.getByRole('region',{name:'运行中会话',exact:true});
  await list.waitFor();
  expect(await back()).toBe(true);
  await list.waitFor({state:'hidden'});
  await button('编辑建筑').tap();
  await button('修改建筑名称 AI中心').tap();
  const field=page.getByRole('textbox',{name:'建筑名称'});
  await field.fill('放弃改名');
  expect(await back()).toBe(true);
  await field.waitFor({state:'hidden'});
  await button('修改建筑名称 AI中心').waitFor();
  expect(await back()).toBe(true);
  await button('进入 AI中心').tap();
  await page.getByRole('searchbox',{name:'搜索主题房间'}).fill('不存在的房间');
  await button('清除搜索').waitFor();
  expect(await back()).toBe(true);
  await button('清除搜索').waitFor({state:'hidden'});
  await button('新建主题房间').waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('shows one Android town heading and keeps all six map entrances accessible after returning',async()=>{
 const {page}=await open(390,true,false,false,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const title=page.getByRole('heading',{name:'我的城镇',exact:true});
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const entrances=map.getByRole('button',{name:/^进入 /});
  await map.waitFor();
  expect(await title.count()).toBe(1);
  const cards=page.getByRole('region',{name:'城镇快捷入口'}).locator('.town-resume,.town-office-shortcut');
  expect(await cards.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).boxShadow))).toEqual(['none','none']);
  expect(await page.getByRole('group',{name:'建筑视图'}).count()).toBe(0);
  expect(await map.getByRole('radio').count()).toBe(0);
  expect(await entrances.count()).toBe(6);
  const mapLabels=page.locator('.town-scene .map-pin rect');
  expect(await mapLabels.evaluateAll(labels=>labels.every(label=>getComputedStyle(label).boxShadow==='none'))).toBe(true);
  for(const entrance of await entrances.all())await entrance.click({trial:true});
  await map.getByRole('button',{name:'进入 小镇集市',exact:true}).click();
  await page.getByRole('button',{name:'返回我的城镇',exact:true}).click();
  await map.waitFor();
  expect(await title.count()).toBe(1);
  expect(await entrances.count()).toBe(6);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},30000);

for(const width of [390,1280])it(`opens the town market from the map and returns to the same entrance at ${width}px`,async()=>{
 const {page,writes}=await open(width,true);
 try{
  if(width===390){
   const layout={...emptyTownLayout(),buildings:{
    office:{name:'AI中心',kind:'office',x:360,y:250},
    'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee':{name:'手作工坊',kind:'school',x:535,y:1200},
   }};
   await page.route('**/town-layout?*',route=>route.request().method()==='GET'?route.fulfill({json:{revision:3,layout}}):route.fallback());
   await page.reload({waitUntil:'domcontentloaded'});
  }
  const names=['本周工作计划.docx','集市收支表.xlsx','展位平面图.pdf','活动日程.docx'];
  await page.route(`**/api/uw/codex/sessions/${OFFICE_WORKSPACE_ID}/documents?*`,route=>route.fulfill({json:{items:names.map((name,i)=>({
   id:`10000000-0000-4000-8000-00000000000${i}`,name,threadId:OFFICE_WORKSPACE_ID,revision:1,kind:i===2?'pdf':'file',pageCount:i===2?1:0,
  }))}}));
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.setViewportSize({width,height:width<700?844:900});
  const map=page.getByRole('region',{name:'城镇地图',exact:true}),market=map.getByRole('button',{name:'进入 小镇集市',exact:true});
  await market.waitFor();
  const officePin=map.locator('g[data-building-id=office]');
  if(width===390)await map.getByRole('button',{name:'进入 手作工坊',exact:true}).waitFor();
  await expect.poll(()=>map.locator('.town-scene').evaluate(svg=>(svg as SVGSVGElement).viewBox.baseVal.height===svg.clientHeight)).toBe(true);
  const originalPosition=await officePin.getAttribute('transform');
  const shortcuts=page.getByRole('region',{name:'城镇快捷入口'});
  expect(await shortcuts.getByRole('button').count()).toBe(2);
  const resume=(await shortcuts.locator('.town-resume-section').boundingBox())!;
  const office=(await shortcuts.getByRole('button',{name:'我的办公室',exact:true}).boundingBox())!;
  const row=(await shortcuts.boundingBox())!,mapBox=(await map.boundingBox())!;
  expect(mapBox.y).toBeGreaterThanOrEqual(row.y+row.height);
  expect(mapBox.width).toBeCloseTo(row.width,0);
  expect(office.x).toBeGreaterThanOrEqual(resume.x+resume.width);
  expect(office.y).toBeCloseTo(resume.y,0);
  expect(office.height).toBeCloseTo(resume.height,0);
  expect(await map.getByRole('button',{name:'进入建筑',exact:true}).count()).toBe(0);
  expect(await map.getByRole('button',{name:/^(收起|展开)地图$/}).count()).toBe(0);
  expect(await page.locator('main.town-workspace').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);
  expect(await map.locator('.town-building-entry').evaluateAll(entries=>{
   const boxes=entries.map(el=>el.getBoundingClientRect());
   return boxes.every((b,i)=>b.top>=0&&b.bottom<=innerHeight&&b.left>=0&&b.right<=innerWidth&&
    boxes.every((a,j)=>i===j||a.right<=b.left||a.left>=b.right||a.top>=b.bottom||a.bottom<=b.top));
  })).toBe(true);
  const pinColors=await map.locator('.map-pin').evaluateAll(pins=>pins.map(pin=>{
   const background=getComputedStyle(pin.querySelector('rect')!);
   return [background.fill,background.stroke,getComputedStyle(pin.querySelector('text')!).fill].join('|');
  }));
  expect(new Set(pinColors).size).toBe(1);
  await mkdir('.local/town-market',{recursive:true});
  await page.screenshot({path:`.local/town-market/town-${width}.png`});
  await market.click();
  const center=page.getByRole('main',{name:'应用中心',exact:true});
  await center.getByRole('navigation',{name:'当前位置'}).getByText('小镇集市').waitFor();
  expect(await page.getByRole('heading',{name:'应用中心',level:1,exact:true}).count()).toBe(1);
  if(width===390){
   const pins=center.getByRole('region',{name:'已固定'}).getByRole('article');
   for(const viewport of [{width:600,height:400},{width:740,height:360},{width,height:844}]){
    await page.setViewportSize(viewport);
    const geometry=await pins.evaluateAll(cards=>cards.map(card=>{
     const icon=card.querySelector('.market-folio')!,label=card.querySelector('strong')!;
     const frame=card.getBoundingClientRect(),art=icon.getBoundingClientRect(),text=label.getBoundingClientRect();
     return {transform:getComputedStyle(icon).transform,fits:art.top>=frame.top&&art.bottom<=text.top&&text.bottom<=frame.bottom+1};
    }));
    expect(geometry).toHaveLength(3);
    for(const card of geometry)expect(card).toEqual({transform:'none',fits:true});
   }
  }
  const recent=center.getByRole('region',{name:'文档空间最近文件'}),pane=center.getByRole('group',{name:'浏览内容'});
  if(width<700)await pane.getByRole('button',{name:'最近文件'}).click();
  await recent.getByRole('button',{name:'打开 '+names[0],exact:true}).waitFor();
  expect(await recent.getByRole('button',{name:'打开 '+names[3],exact:true}).count()).toBe(0);
  await recent.getByRole('button',{name:'查看全部'}).click();
  await recent.getByRole('button',{name:'打开 '+names[3],exact:true}).waitFor();
  await recent.getByRole('button',{name:'收起'}).click();
  if(width<700)await pane.getByRole('button',{name:'更多应用'}).click();
  const catalog=center.getByRole('region',{name:'更多应用',exact:true});
  const positions=await catalog.getByRole('article').evaluateAll(cards=>cards.map(card=>{
   const {left,top}=card.getBoundingClientRect();return {left,top};
  }));
  expect(positions[0].top).toBe(positions[1].top);
  expect(positions[0].left).toBeLessThan(positions[1].left);
  expect(positions[2].left).toBe(positions[0].left);
  expect(positions[2].top).toBeGreaterThan(positions[0].top);
  expect(await catalog.locator('article small').count()).toBe(0);
  await page.screenshot({path:`.local/town-market/center-${width}.png`});
  await center.getByRole('button',{name:'沟通',exact:true}).click();
  expect(await catalog.getByRole('article').count()).toBe(2);
  const search=center.getByRole('searchbox',{name:'搜索应用'});
  await search.fill('.XLSX');
  await center.getByRole('button',{name:'打开Excel 表格',exact:true}).waitFor();
  expect(await center.getByRole('button',{name:'打开邮箱',exact:true}).count()).toBe(0);
  await search.fill('');
  const pin=catalog.getByRole('button',{name:'邮箱，固定到应用中心',exact:true});
  expect(await pin.getAttribute('aria-pressed')).toBe('false');
  await pin.click();
  await expect.poll(()=>pin.getAttribute('aria-pressed')).toBe('true');
  await center.getByRole('button',{name:'全部',exact:true}).click();
  const pins=center.getByRole('region',{name:'已固定'});
  await pins.getByRole('button',{name:'打开邮箱',exact:true}).waitFor();
  await center.getByRole('button',{name:'返回城镇',exact:true}).click();
  await map.waitFor();
  expect(await page.getByRole('radio',{name:/^(目录|地图)$/}).count()).toBe(0);
  if(width===390)await map.getByRole('button',{name:'进入 手作工坊',exact:true}).waitFor();
  await market.click();
  await pins.getByRole('button',{name:'打开邮箱',exact:true}).waitFor();
  await center.getByRole('button',{name:'返回城镇',exact:true}).click();
  await map.waitFor();
  await expect.poll(()=>officePin.getAttribute('transform')).toBe(originalPosition);
  await market.focus();
  await market.press('Enter');
  await center.getByRole('button',{name:'打开Word 文档',exact:true}).click();
  await page.getByRole('main',{name:'Word 文档开始页',exact:true}).waitFor();
  expect(writes.filter(path=>path.endsWith('/town-layout'))).toEqual([]);
 }finally{await page.close();}
},45000);

it('prepares a task from the phone sheet with enlarged text and reduced motion',async()=>{
 const {page,writes}=await open(320,'workbench');
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>{document.documentElement.style.fontSize='20px';});
  await page.route('**/api/orchestration/overview',route=>route.fulfill({json:{version:1,tasks:[],observedAt:Date.now(),available:{text:true,code:true,plan:true},warnings:[]}}));
  await page.getByRole('button',{name:'新建任务',exact:true}).click();
  const form=page.getByRole('dialog',{name:'新建任务'}),submit=form.getByRole('button',{name:'准备任务'});
  expect(await submit.isDisabled()).toBe(true);
  expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await form.evaluate(el=>getComputedStyle(el).animationName)).toBe('task-sheet-fade');
  const kind=form.getByRole('radio',{name:'文字与资料'});await kind.check();
  expect((await kind.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const objective='核对周报中的三处数据';await form.getByRole('textbox').fill(objective);await submit.click();
  await expect.poll(()=>page.locator('textarea:visible').evaluateAll(nodes=>nodes.map(node=>(node as HTMLTextAreaElement).value))).toContain(objective);
  expect(writes.some(path=>path.endsWith('/messages'))).toBe(false);
 }finally{await page.close();}
},30000);

it.each([320,390])('keeps the first room above the web workbench navigation at %ipx',async width=>{
 const {page}=await open(width,'workbench');
 try{
  await page.setViewportSize({width,height:width===320?568:844});
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  const town=page.getByRole('main',{name:'云舱城镇',exact:true});
  const room=town.getByRole('button',{name:'进入房间 Decision 实验室',exact:true});
  const dock=page.getByRole('navigation',{name:'主导航',exact:true});
  await room.waitFor();
  expect(await town.locator('.town-mobile-nav:visible,.building-links:visible,.town-topbar:visible').count()).toBe(0);
  const row=(await room.boundingBox())!,nav=(await dock.boundingBox())!;
  expect(row.y).toBeGreaterThanOrEqual(0);
  expect(row.y+row.height).toBeLessThan(nav.y);
  expect(nav.y+nav.height).toBeLessThanOrEqual(page.viewportSize()!.height+1);
  await room.click();
  await page.getByRole('region',{name:'房间会话 Decision 实验室',exact:true}).waitFor();
 }finally{await page.close();}
},30000);

it.each([320,390])('puts rooms in the first phone viewport and keeps the layout tools reachable at %ipx',async width=>{
 const {page,writes}=await open(width,'desktop');
 try{
  await page.setViewportSize({width,height:width===320?568:844});
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  const town=page.getByRole('main',{name:'云舱城镇'});
  const room=town.getByRole('button',{name:'进入房间 Decision 实验室',exact:true});
  const arrange=town.getByRole('button',{name:'安排已有项目',exact:true});
  const switcher=town.getByRole('navigation',{name:'切换应用',exact:true});
  await room.waitFor();
  expect(await town.locator('.building-links:visible,.town-topbar:visible').count()).toBe(0);
  const row=await room.boundingBox(),nav=await switcher.boundingBox();
  expect(nav!.y+nav!.height).toBeLessThanOrEqual(row!.y);
  expect(row!.y+row!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(await town.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  for(const button of [room,arrange,town.getByRole('button',{name:'新建主题房间'})]){
   expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await town.getByRole('searchbox',{name:'搜索主题房间'}).fill('没有这个房间');
  await town.getByRole('button',{name:'清除搜索'}).click();
  await room.waitFor();
  await town.getByRole('button',{name:'新建主题房间'}).click();
  await page.getByRole('dialog',{name:'新建主题房间'}).getByRole('button',{name:'关闭创建窗口'}).click();
  await arrange.click();
  await page.getByRole('dialog',{name:'安排建筑项目'}).getByRole('button',{name:'完成整理'}).click();
  await town.locator('.town-room-map').waitFor();
  expect(await town.getByRole('button',{name:/查看房间地图|返回房间列表/}).count()).toBe(0);
  await room.click();
  await page.getByRole('region',{name:'房间会话 Decision 实验室',exact:true}).waitFor();
  expect(writes.filter(path=>path==='/api/workspace/town-room-layout'||path.endsWith('/messages'))).toEqual([]);
 }finally{await page.close();}
},45000);

it('removes and restores a room from the phone map with a live language switch',async()=>{
 const {page,sessions,errors}=await open(320,'desktop',false,false,false,{hasTouch:true,deferOpen:true});
 const name='Decision 实验室',room={id:project,name,roots:['/fixture'],nativeProjectId:null};
 const ungrouped={id:'00000000-0000-4000-8000-000000000001',name:'未分组',systemGroup:'ungrouped',roots:[],nativeProjectId:null};
 let removed=false;
 const writes:string[]=[];
 await page.route('**/api/workspace/directory*',route=>route.fulfill({json:{
  projects:[removed?ungrouped:room],sessions:sessions.map(session=>({...session,projectId:removed?ungrouped.id:project})),
  capabilities:{projectRemoval:true,projectRename:true},observedAt:'now',sync:{available:true,note:''},
 }}));
 await page.route('**/api/workspace/projects/*/rename',route=>{
  writes.push(new URL(route.request().url()).pathname);
  room.name=route.request().postDataJSON().name;
  return route.fulfill({json:{projectId:project,name:room.name}});
 });
 await page.route('**/api/workspace/projects/*/{remove,restore}',route=>{
  const path=new URL(route.request().url()).pathname;
  writes.push(path);removed=path.endsWith('/remove');
  return route.fulfill({json:{projectId:project,removed,preservedSessions:sessions.length}});
 });
 try{
  await page.setViewportSize({width:320,height:568});
  await page.goto(origin+'/?town=1');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').tap();
  await button('进入 AI中心').tap();
  const map=page.locator('.office-room-map');
  const manage=map.getByRole('button',{name:'管理房间 '+name});
  await manage.waitFor();
  const box=(await manage.boundingBox())!;
  expect(Math.min(box.width,box.height)).toBeGreaterThanOrEqual(44);
  await manage.tap();
  await button('移除房间 '+name).tap();
  await page.getByRole('dialog',{name:'移除房间「'+name+'」？'}).waitFor();
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  const dialog=page.getByRole('dialog',{name:'Remove room “'+name+'”?'});
  await dialog.waitFor();
  expect(await dialog.innerText()).toContain('Ungrouped');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await button('Remove room and keep chats').tap();
  await map.waitFor({state:'hidden'});
  await button('Undo removal').tap();
  await map.getByRole('button',{name:'Manage room '+name}).tap();
  await button('Rename room '+name).tap();
  const rename=page.getByRole('dialog',{name:'Rename room '+name});
  await rename.getByLabel('Room name').fill('Project Atlas');
  expect(await rename.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await button('Save name').tap();
  await map.getByRole('button',{name:'Manage room Project Atlas'}).waitFor();
  expect(await map.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(writes).toEqual([`/api/workspace/projects/${project}/remove`,`/api/workspace/projects/${project}/restore`,`/api/workspace/projects/${project}/rename`]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([1440,390])('returns directly from a room or building to the map at %ipx',async width=>{
 const {page}=await open(width,'workbench');
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const nav=page.getByRole('navigation',{name:width<800?'主导航':'应用切换',exact:true});
  const townTab=nav.getByRole('button',{name:width<800?'我的城镇':'打开云舱城镇',exact:true});
  const building=page.getByRole('button',{name:'进入 AI中心',exact:true});
  await building.click();
  expect(await townTab.getAttribute('aria-current')).toBe('page');
  await page.getByRole('button',{name:'进入房间 Decision 实验室',exact:true}).click();
  await page.getByRole('region',{name:'房间会话 Decision 实验室',exact:true}).waitFor();
  await townTab.click();
  await building.waitFor();
  expect(await townTab.getAttribute('aria-current')).toBe('page');
  await building.click();
  await townTab.click();
  await building.waitFor();
 }finally{await page.close();}
},30000);
it.each([1440,820,390])('shares the same conversation and unsent draft between town and projects at %ipx',async width=>{
 const {page,writes,errors}=await open(width,'workbench');
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await townTool(page,'我的办公室');
  await add(page,'模型对比实验');
  const nav=page.getByRole('navigation',{name:width<800?'主导航':'应用切换',exact:true});
  const input=page.getByRole('textbox',{name:'给 Codex 会话 模型对比实验 发送消息',exact:true});
  await input.fill('两处共用的未发送草稿');
  const original=await input.elementHandle();
  expect(original).toBeTruthy();
  const checkToolbar=async(reading=false)=>{
   const bar=page.getByRole('toolbar',{name:'工作区工具栏',exact:true});
   expect(await bar.getByText('城镇工具',{exact:true}).count()).toBe(0);
   expect(await bar.getByRole('button',{name:/返回上一级|办公室会话列表|房间会话列表/}).count()).toBe(0);
   if(width<800&&reading){
    const actions=bar.getByRole('navigation',{name:'会话导航'});
    expect(await actions.getByRole('button',{name:'返回项目'}).count()).toBe(1);
    expect(await actions.getByRole('button',{name:'打开 Mspace'}).count()).toBe(1);
    expect(await actions.getByRole('button').count()).toBe(2);
   }
   const bounds=await bar.boundingBox();
   const title=bar.getByRole('heading',{name:'模型对比实验',exact:true});
   if(width>=800)expect(await title.count()).toBe(0);
   for(const name of ['刷新会话历史','会话交互','打开小舱','更多']){
    expect(await bar.getByRole('button',{name,exact:true}).count()).toBe(0);
   }
   expect(await page.getByRole('button',{name:'找功能',exact:true}).count()).toBe(1);
   expect(await nav.getByRole('button',{name:'找功能',exact:true}).isVisible()).toBe(true);
   for(const control of width<800?[title]:await nav.getByRole('button').all()){
    const box=await control.boundingBox();expect(box).toBeTruthy();
    expect(box!.y).toBeGreaterThanOrEqual(bounds!.y-1);expect(box!.y+box!.height).toBeLessThanOrEqual(bounds!.y+bounds!.height+1);
   }
   expect(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   const embeddedHeader=page.locator('.office-inline-session .main>.topbar');
   if(width<800)expect(await embeddedHeader.count()).toBe(0);
   else{
    // The desktop sidebar supplies the visible title. Its screen-reader heading is clipped, not display:none.
    expect(await embeddedHeader.getByRole('heading',{name:'模型对比实验',exact:true}).count()).toBe(1);
    expect(await embeddedHeader.evaluate(el=>getComputedStyle(el).clipPath)).toBe('inset(50%)');
    expect(await embeddedHeader.locator('button:visible').count()).toBe(0);
   }
  };
  await checkToolbar();
  if(width>760){
   const board=page.getByRole('region',{name:'多任务办公室',exact:true});
   const sidebar=board.getByRole('complementary',{name:'办公室会话',exact:true});
   const conversation=board.locator('.office-inline-session:visible');
   const before=(await conversation.boundingBox())!;
   await board.getByRole('button',{name:'收起会话栏',exact:true}).click();
   const expand=board.getByRole('button',{name:'展开会话栏',exact:true});
   expect(await expand.getAttribute('aria-expanded')).toBe('false');
   expect(await sidebar.isVisible()).toBe(false);
   expect((await conversation.boundingBox())!.width).toBeGreaterThan(before.width+180);
   expect(await input.evaluate((node,first)=>node===first,original)).toBe(true);
   await expand.click();
   await sidebar.waitFor();
   expect((await conversation.boundingBox())!.width).toBeCloseTo(before.width);
   expect(await input.inputValue()).toBe('两处共用的未发送草稿');
  }else expect(await page.getByRole('button',{name:'收起会话栏',exact:true}).count()).toBe(0);
  await input.evaluate((el:HTMLTextAreaElement)=>el.setSelectionRange(2,6));
  const checkDraft=async()=>{
   expect(await input.inputValue()).toBe('两处共用的未发送草稿');
   expect(await input.evaluate((node,first)=>node===first,original)).toBe(true);
   expect(await input.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd])).toEqual([2,6]);
  };
  await openOfficeDirectory(page);
  await page.getByRole('button',{name:'进入会话 模型对比实验',exact:true}).click();
  const destination=page.getByRole('region',{name:'主题房间 Decision 实验室',exact:true});
  await destination.locator('textarea:visible').first().waitFor();
  await checkDraft();
  await checkToolbar(true);
  const townTab=nav.getByRole('button',{name:width<800?'我的城镇':'打开云舱城镇',exact:true});
  const mapEntrance=page.getByRole('button',{name:'进入 AI中心',exact:true});
  await townTab.click();
  await mapEntrance.waitFor();
  expect(new URL(page.url()).searchParams.get('town')).toBe('1');
  await townTool(page,'我的办公室');
  await page.getByRole('region',{name:'多任务办公室',exact:true}).locator('.project-conversation-surface textarea:visible').waitFor();
  expect(await townTab.getAttribute('aria-current')).toBe(width<800?null:'page');
  await townTab.click();
  await mapEntrance.waitFor();
  expect(await page.getByRole('button',{name:'办公室会话列表',exact:true}).isVisible()).toBe(false);
  await townTool(page,'我的办公室');
  await page.getByRole('region',{name:'多任务办公室',exact:true}).locator('.project-conversation-surface textarea:visible').waitFor();
  await checkDraft();
  expect(await page.locator('.project-conversation-surface textarea[aria-label^="给 Codex 会话"]').count()).toBe(1);
  expect(writes.filter(path=>path.includes('/messages')||path.includes('/deliveries'))).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('keeps library files available when all connected sessions are archived',async()=>{
 const {page,writes,reads}=await open(1440,false,false,true);try{
  await page.getByRole('button',{name:/查找资料/}).click();
  await page.getByRole('button',{name:'打开 真实实验报告.pdf',exact:true}).waitFor();
  expect(reads.some(path=>path.includes('/'+native+'/')&&path.includes('/manager?')&&path.includes('scope=computer'))).toBe(true);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);
it('opens real building projects, reassigns without file writes and browses host files',async()=>{
 const {page,writes,reads,errors}=await open();try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{revision:1,layout:{...emptyTownLayout(),buildings:{research:{kind:'research',name:'科研研究所',x:550,y:745}}}}}));
  await page.reload();
  await mkdir('.local/town-workspace',{recursive:true});await page.screenshot({path:'.local/town-workspace/town-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await page.getByRole('button',{name:'安排已有项目',exact:true}).click();
  await page.getByLabel('Decision 实验室 所属建筑',{exact:true}).selectOption('research');await page.getByRole('button',{name:'完成整理',exact:true}).click();
  expect(await page.getByRole('button',{name:'进入房间 Decision 实验室',exact:true}).count()).toBe(1);
  await page.reload();await page.getByRole('button',{name:'进入房间 Decision 实验室',exact:true}).waitFor({timeout:4000});
  await page.getByRole('button',{name:'进入房间 Decision 实验室',exact:true}).click();
  await page.getByRole('region',{name:'主题房间 Decision 实验室',exact:true}).waitFor();
  await page.reload();await page.getByRole('region',{name:'主题房间 Decision 实验室',exact:true}).waitFor({timeout:4000});
  await page.getByRole('navigation',{name:'城镇与办公室'}).getByRole('button',{name:'城镇',exact:true}).click();await page.getByRole('button',{name:/查找资料/}).click();
  await page.getByRole('button',{name:'打开 真实实验报告.pdf',exact:true}).waitFor();expect(reads.some(p=>p.includes('/manager?')&&p.includes('scope=computer'))).toBe(true);expect(writes).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);




it('removes a conversation from the desktop office sidebar and can add it again after reload',async()=>{
 const {page,writes}=await open(1440,true);
 try {
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');await add(page,'文献整理支线');
  const sidebar=page.getByRole('complementary',{name:'办公室会话',exact:true});
  expect(await sidebar.getByRole('button',{name:/移出办公室/}).count()).toBe(0);
  const target=sidebar.getByRole('link',{name:'查看 文献整理支线',exact:true});
  const other=sidebar.getByRole('link',{name:'查看 模型对比实验',exact:true});
  await other.click();
  await target.click({button:'right'});
  const menu=page.getByRole('menu',{name:'文献整理支线的操作'});
  await menu.waitFor();expect(await other.getAttribute('aria-current')).toBe('page');
  await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});
  await target.press('Shift+F10');await menu.getByRole('menuitem',{name:'移出办公室'}).click();
  await sidebar.getByRole('link',{name:'查看 模型对比实验',exact:true}).waitFor();
  expect(await sidebar.getByRole('link',{name:'查看 文献整理支线',exact:true}).count()).toBe(0);
  await page.reload();await sidebar.waitFor();
  expect(await sidebar.getByRole('link',{name:'查看 文献整理支线',exact:true}).count()).toBe(0);
  await add(page,'文献整理支线');await sidebar.getByRole('link',{name:'查看 文献整理支线',exact:true}).waitFor();
  expect(writes.some(path=>path.endsWith('/delete')||path.endsWith('/archive'))).toBe(false);
 }finally{await page.close();}
},30000);

it('removes the last office session on a phone while retaining the original project session',async()=>{
 const {page}=await open(390,true);
 try {
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');
  await page.getByRole('button',{name:'办公室会话列表',exact:true}).click();
  const catalog=page.getByRole('dialog',{name:'办公室目录',exact:true});
  const target=catalog.getByRole('link',{name:'查看 模型对比实验',exact:true});
  expect(await catalog.getByRole('button',{name:/移除任务窗口/}).count()).toBe(0);
  const box=await target.boundingBox();if(!box)throw Error('未显示会话行');
  const x=box.x+box.width/2,y=box.y+box.height/2;
  const touch=await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  const point=(x:number,y:number)=>[{x,y,id:1}];
  const menu=page.getByRole('menu',{name:'模型对比实验的操作'});
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(x,y)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point(x,y-34)});
  await page.waitForTimeout(560);
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect(await menu.count()).toBe(0);
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(x,y)});
  await menu.waitFor();
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect(await catalog.isVisible()).toBe(true);
  const action=await menu.getByRole('menuitem',{name:'移出办公室'}).boundingBox();if(!action)throw Error('未显示移出办公室选项');
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(action.x+action.width/2,action.y+action.height/2)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await page.reload();
  await page.getByText('你的办公桌，准备好了',{exact:true}).waitFor();
  await add(page,'模型对比实验');
  await page.getByRole('heading',{name:'模型对比实验',exact:true,level:1}).waitFor();
 }finally{await page.close();}
},30000);

it('opens the exact saved workspace from the town entrance in the full application',async()=>{
 const {page}=await open(1440,true);try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'尚未连接支线');
  await page.getByRole('link',{name:'查看 尚未连接支线',exact:true}).click();
  await page.getByRole('heading',{name:'尚未连接支线',exact:true,level:1}).waitFor();
  await page.getByRole('button',{name:'连接 Codex',exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(pending);
  expect(new URL(page.url()).searchParams.has('town')).toBe(false);
  await page.reload();await page.locator('.office-inline-session').getByRole('heading',{name:'尚未连接支线',exact:true,level:1}).waitFor();
  await add(page,'模型对比实验');
  await page.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  await page.getByRole('heading',{name:'模型对比实验',exact:true,level:1}).waitFor();
  await page.locator('.workspace-host:not([hidden])').getByText('正在整理实验结果',{exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
 }finally{await page.close();}
},30000);

it('returns the desktop website tab to the same conversation and keeps it on reload',async()=>{
 const {page}=await open(1440,true),shell=await browser.newPage();
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'模型对比实验');
  await page.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  const projectView=page.locator('.workspace-host:not([hidden])');
  await projectView.getByRole('heading',{name:'模型对比实验',exact:true,level:1}).waitFor();
  const composer=projectView.locator('.codex-composer textarea');
  await composer.fill('返回城镇后继续编辑');
  const sessionURL=new URL(page.url());
  expect(sessionURL.searchParams.get('app')).toBe('codex');expect(sessionURL.searchParams.get('workspaceSession')).toBe(a);
  const documentId=await page.evaluate(()=>performance.timeOrigin);
  const target={id:origin,url:origin+'/'},device={id:origin,target,available:true};
  const context={id:targetPartition(target),target,mode:'connected'};
  const consoleTab={id:'console',deviceId:device.id,context,workspace:true,url:page.url(),view:{webContents:{
   isDestroyed:()=>false,executeJavaScript:(script:string)=>page.evaluate(script)
  }}};
  const catalog={selectedId:device.id,get:()=>device,select:()=>device,resolve:(id:string)=>id,save:async()=>{}};
  const tabs={items:[consoleTab,{id:'website',deviceId:device.id,context,workspace:false}],active:'website',current:()=>tabs.items.find(tab=>tab.id===tabs.active),select:(id:string)=>{tabs.active=id;},layout(){}};
  const manager=new DeviceWorkspaces({catalog,tabs,onChange(){}});manager.consoleContexts.set(device.id,context);
  manager.contexts.set(device.id,context);
  const canReturnToWorkspace=!!manager.consoleTab&&manager.isWorkspaceWebTab(tabs.current());
  expect(canReturnToWorkspace).toBe(true);
  await shell.exposeFunction('desktopAction',(action:{type:string})=>{
   if(action.type==='return-workspace'&&manager.consoleTab&&manager.isWorkspaceWebTab(tabs.current())){
    manager.show(manager.consoleTab);manager.display();
   }
  });
  await shell.addInitScript((canReturnToWorkspace:boolean)=>{
   Object.assign(window,{butlerBrowser:{action:Reflect.get(window,'desktopAction'),onAddress(){},onState:(render:(state:unknown)=>void)=>render({
    unified:true,hasLocalHost:true,appearance:{design:'guo',color:'light'},workspaceSide:'connected',connectionDevice:{name:'Guo 前台'},canReturnToWorkspace,
    devices:[],tabs:[],downloads:[]
   })}});
  },canReturnToWorkspace);
  await shell.goto(new URL('../native/desktop/shell.html',import.meta.url).href);
  await shell.getByRole('button',{name:'返回会话',exact:true}).click({timeout:5000});
  await expect.poll(()=>tabs.active).toBe(consoleTab.id);
  await projectView.getByRole('heading',{name:'模型对比实验',exact:true,level:1}).waitFor({timeout:4000});
  expect(page.url()).toBe(sessionURL.href);
  expect(await composer.inputValue()).toBe('返回城镇后继续编辑');expect(await page.evaluate(()=>performance.timeOrigin)).toBe(documentId);
  await page.reload();
  await page.getByRole('heading',{name:'模型对比实验',exact:true,level:1}).waitFor({timeout:4000});
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
 }finally{await shell.close();await page.close();}
},30000);

for(const width of [390,1440])it(`opens an Office shortcut in the retained project workspace without reloading or writing layout at ${width}px`,async()=>{
 const {page,state,writes}=await open(width,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  const chat=office.locator('.application-workspace');
  await chat.getByText('正在整理实验结果',{exact:true}).waitFor({timeout:3000});
  // The shared conversation surface is mounted on first visit, then moves between hosts.
  await chat.evaluate(el=>el.setAttribute('data-workspace-witness','from-project'));
  const aside=office.locator('aside.office-session-sidebar');
  expect(await aside.isVisible()).toBe(width>760);
  if(width>760){
   const left=await aside.boundingBox(),right=await chat.boundingBox();
   expect(left!.width).toBeLessThan(width/3);
   expect(right!.x).toBeGreaterThanOrEqual(left!.x+left!.width-1);
  }else await office.getByRole('button',{name:'办公室会话列表',exact:true}).click();
  expect(await office.locator('iframe').count()).toBe(0);
  const link=office.getByRole('link',{name:'查看 模型对比实验',exact:true});
  const address=new URL((await link.getAttribute('href'))!,page.url());
  expect(address.searchParams.get('workspaceSession')).toBe(a);
  expect(address.searchParams.get('app')).toBe('codex');
  const before=await page.evaluate(()=>performance.timeOrigin);
  await link.click();
  const projectView=page.locator('.workspace-host:not([hidden]) .application-workspace');
  const reply=projectView.getByText('正在整理实验结果',{exact:true});
  await reply.waitFor();
  expect(await projectView.getAttribute('data-workspace-witness')).toBe('from-project');
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-open-town',{cancelable:true})));
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  state.fail=true;
  if(width<=760)await office.getByRole('button',{name:'办公室会话列表',exact:true}).click();
  const layoutWrites=writes.filter(path=>path.endsWith('/town-layout')).length;
  await link.click();
  expect(await reply.isVisible()).toBe(true);
  expect(await projectView.getAttribute('data-workspace-witness')).toBe('from-project');
  expect(await page.evaluate(()=>performance.timeOrigin)).toBe(before);
  expect(writes.filter(path=>path.endsWith('/town-layout')).length).toBe(layoutWrites);
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  await projectView.evaluate(el=>{
   const host=el.closest<HTMLElement>('.workspace-host')!;
   host.style.flex='none';host.style.height='340px';
  });
  const fills=()=>projectView.evaluate(el=>Math.abs(el.getBoundingClientRect().bottom-el.closest('.workspace-host')!.getBoundingClientRect().bottom)<2);
  expect(await fills()).toBe(true);
  await projectView.evaluate(el=>el.closest<HTMLElement>('.workspace-host')!.style.height='465px');
  expect(await fills()).toBe(true);
 }finally{await page.close();}
},30000);

it('preserves room links and migrates a legacy standalone address into the office',async()=>{
 const {page}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  await page.getByRole('button',{name:'进入房间 Decision 实验室',exact:true}).click();
  const room=page.getByRole('region',{name:'主题房间 Decision 实验室',exact:true});
  await room.waitFor();
  await page.waitForURL(url=>url.searchParams.has('workspaceSession'));
  const roomSession=new URL(page.url()).searchParams.get('workspaceSession');
  await page.reload();await room.waitFor();
  await page.waitForURL(url=>url.searchParams.get('workspaceSession')===roomSession);
  await page.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  const session=page.locator('.workspace-host:not([hidden]) .application-workspace');
  await session.getByText('正在整理实验结果',{exact:true}).waitFor();
  const original=page.url();
  expect(new URL(original).searchParams.get('workspaceSession')).toBe(a);
  await page.reload();await room.waitFor();
  await page.waitForURL(url=>url.searchParams.get('workspaceSession')===a);
  await page.evaluate(async()=>{
   const {rememberOfficeView}=await new Function('return import("/src/client/application-routing.ts")')();
   rememberOfficeView(false);
   const legacy={...history.state.cloustraOffice};delete legacy.view;
   const state={...history.state,cloustraOffice:legacy};delete state.cloustraTown;
   history.replaceState(state,'');
  });
  await page.reload();
  await session.getByText('正在整理实验结果',{exact:true}).waitFor();
  expect(await page.locator('.town-office:visible').count()).toBe(1);
  expect(page.url()).toBe(original);
 }finally{await page.close();}
},30000);

it('restores an empty office on reload and clears that choice when returning to town',async()=>{
 const {page}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  await office.waitFor();await page.reload();await office.waitFor();
  await page.getByRole('button',{name:'城镇总览',exact:true}).click();
  await page.reload();await page.getByRole('button',{name:'进入 AI中心',exact:true}).waitFor();
  expect(await office.isVisible()).toBe(false);
 }finally{await page.close();}
},30000);

it('keeps the full application town entry accessible on a phone',async()=>{
 const {page}=await open(390,true);try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const town=page.getByRole('main',{name:'云舱城镇'});
  await town.getByRole('button',{name:'切换工作区',exact:true}).click();
  const switcher=page.getByRole('dialog',{name:'切换工作区',exact:true}).getByRole('navigation',{name:'切换应用',exact:true});
  expect(await switcher.getByRole('button',{name:'切换到云舱城镇',exact:true}).count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'.local/town-workspace/full-town-phone.png',fullPage:true});
  await switcher.getByRole('button',{name:'切换到工作流',exact:true}).click();
  expect(new URL(page.url()).searchParams.has('town')).toBe(false);
  await page.locator('.workflow-home').getByRole('button',{name:'我的城镇',exact:true}).click();
  await page.getByRole('main',{name:'云舱城镇'}).waitFor();
 }finally{await page.close();}
},30000);


it('keeps task entry and project close reachable with long titles on phones',async()=>{
 const {page}=await open(390,false,true);try{
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await page.getByRole('button',{name:'选择任务支线',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:/^添加 模型对比实验/}).click();
  const card=page.locator('.office-session-window'),footer=page.getByRole('button',{name:'办公室会话列表',exact:true});
  const bounds=await card.boundingBox(),entry=await footer.boundingBox();expect(entry!.y+entry!.height).toBeLessThanOrEqual(bounds!.y+bounds!.height);
  await footer.click();await page.getByRole('button',{name:/^进入会话 模型对比实验/}).waitFor();await page.getByRole('button',{name:'返回城镇总览',exact:true}).click();await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:/^进入房间 PROJECT/}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const detail=page.locator('.town-project-detail');await page.getByRole('button',{name:'房间会话列表',exact:true}).click();await detail.getByRole('button',{name:'返回房间目录',exact:true}).click();expect(await detail.count()).toBe(0);
 }finally{await page.close();}
},30000);

it('keeps projects and ZCode reachable through the Android office workspace switcher',async()=>{
 const {page,errors}=await open(390,true,false,false,true,{hasTouch:true});
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  await page.getByRole('button',{name:'我的办公室',exact:true}).tap();
  const town=page.getByRole('main',{name:'云舱城镇',exact:true});
  await town.getByRole('region',{name:'多任务办公室',exact:true}).waitFor();
  expect(await town.getByRole('navigation',{name:'切换应用',exact:true}).count()).toBe(0);
  await town.getByRole('button',{name:'切换工作区',exact:true}).tap();
  const menu=page.getByRole('dialog',{name:'切换工作区',exact:true});
  await menu.getByRole('button',{name:'切换到项目',exact:true}).tap({trial:true});
  await menu.getByRole('button',{name:'切换到ZCode 历史',exact:true}).tap();
  await expect.poll(()=>new URL(page.url()).searchParams.get('app')).toBe('zcode');
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

// Embedded workspaces without the Android shell use the horizontal application strip.
it('swipes the embedded phone office navigation to projects and ZCode without scrolling the office vertically',async()=>{
 const {page,errors}=await open(390,true,false,false,false,{hasTouch:true});try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();await townTool(page,'我的办公室');
  const town=page.getByRole('main',{name:'云舱城镇'}),nav=town.getByRole('navigation',{name:'切换应用',exact:true});
  expect(await nav.getByRole('button',{name:'切换到项目',exact:true}).count()).toBe(1);expect(await nav.getByRole('button',{name:/^切换到ZCode/}).count()).toBe(1);
  const box=(await nav.boundingBox())!,top=await town.evaluate(el=>el.scrollTop),cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width-25,y:box.y+22,id:1}]});
  for(let i=1;i<=8;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+box.width-25-i*32,y:box.y+22,id:1}]});await page.waitForTimeout(25);}
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});const travel=await nav.evaluate(el=>el.scrollWidth-el.clientWidth);
  expect(travel).toBeGreaterThan(0);
  await expect.poll(()=>nav.evaluate(el=>el.scrollLeft)).toBeGreaterThanOrEqual(Math.min(100,travel-1));
  const zcode=nav.getByRole('button',{name:/^切换到ZCode/}),zbox=(await zcode.boundingBox())!;expect(zbox.x).toBeGreaterThanOrEqual(box.x);expect(zbox.x+zbox.width).toBeLessThanOrEqual(box.x+box.width);expect(await town.evaluate(el=>el.scrollTop)).toBe(top);
  await zcode.click();expect(new URL(page.url()).searchParams.get('app')).toBe('zcode');expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('retires an in-flight directory read on workspace switch and refreshes on return',async()=>{
 const {page}=await open();
 try{
  await page.getByRole('button',{name:'刷新城镇目录'}).waitFor();
  let reads=0;
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/workspace/directory?**',async route=>{
   if(++reads===1){await held;await route.fulfill({status:503,json:{error:'旧连接已关闭'}}).catch(()=>{});}
   else await route.fallback();
  });
  const surface=(active:boolean)=>page.evaluate(async value=>{
   const visibility=await(new Function('return import("/src/client/app-surface-visibility.ts")'))();
   visibility.setAppSurfaceActive(value);
  },active);
  await page.getByRole('button',{name:'刷新城镇目录'}).click();
  await expect.poll(()=>reads).toBe(1);
  await surface(false);release();
  await page.getByRole('button',{name:'测试更新'}).click();
  await page.waitForTimeout(350);
  expect(reads).toBe(1);
  expect(await page.getByText(/目录同步暂缓/).count()).toBe(0);
  await surface(true);
  await expect.poll(()=>reads,{timeout:2500}).toBe(2);
  expect(await page.getByText(/目录同步暂缓/).count()).toBe(0);
 }finally{await page.close();}
});

for(const width of [1440,390])it('opens the independent copilot directly from the town at '+width,async()=>{
 const {page}=await open(width,true);
 try {
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  if(width===390){
   expect(await page.locator('button.copilot-entry:visible').count()).toBe(0);
   await page.getByLabel('更多工具').filter({visible:true}).first().click();
  }else await page.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await page.getByRole('button',{name:'打开小舱',exact:true}).click();
  const panel=page.getByRole('dialog',{name:'小舱',exact:true});
  await panel.waitFor();
  expect(await panel.getByRole('textbox').isVisible()).toBe(true);
  expect(await panel.getByRole('button',{name:/语音/}).first().isVisible()).toBe(true);
  await panel.getByRole('button',{name:'关闭小舱'}).click();
  expect(await panel.count()).toBe(0);
 } finally {await page.close();}
},30000);

it('keeps the phone session composer clear and opens Xiaocang from its office menu',async()=>{
 const {page}=await open(390,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  await office.getByText('正在整理实验结果',{exact:true}).waitFor();
  const composer=office.locator('textarea:visible').last();
  expect(await composer.evaluate(el=>{
   const box=el.getBoundingClientRect();
   return document.elementFromPoint(box.left+15,box.top+box.height/2)===el;
  })).toBe(true);
  await office.getByRole('button',{name:'办公室会话列表',exact:true}).click();
  await page.getByLabel('更多工具').filter({visible:true}).last().click();
  await page.getByRole('button',{name:'打开小舱',exact:true}).click();
  await page.getByRole('dialog',{name:'小舱',exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭小舱',exact:true}).click();
  expect(await composer.isVisible()).toBe(true);
 }finally{await page.close();}
},30000);

for(const scenario of ['empty','missing','known','legacy','link'] as const)it(`keeps the project catalog manual during desktop navigation (${scenario})`,async()=>{
 const {page,errors,writes}=await open(1440,'desktop',false,false,false,{deferOpen:true});
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 try{
  const english=scenario==='missing'||scenario==='legacy';
  const saved=scenario==='known'?a:scenario==='missing'?'99999999-9999-4999-8999-999999999999':'';
  await page.addInitScript(({scenario,saved,english})=>{
   if(saved)sessionStorage.setItem('butler:workspace-session',JSON.stringify({id:saved,nativeThreadId:null}));
   window.cloustraWorkspaceBar={setEnabled:async()=>true,setInline:async()=>true,show:async()=>true,
    onCommand:run=>{
     const search=()=>run('search');
     window.addEventListener('test-open-finder',search);
     return ()=>window.removeEventListener('test-open-finder',search);
    }};
   window.cloustraWorkspaceView={
    read:async()=>({preferences:{design:'classic',language:english?'en':'zh-CN'},openFeatureStatus:false,
     surface:scenario==='link'?undefined:scenario==='legacy'?'projects':'codex'}),
    surface:async value=>{if(value==='projects')document.documentElement.dataset.projectReports='1';},update:async()=>{},onApply:()=>()=>{},
   };
  },{scenario,saved,english});
  if(scenario==='known')await page.route('**/api/workspace/directory*',async route=>{await gate;await route.fallback();});
  await page.goto(origin+(scenario==='link'?'/?app=codex':'/?town=1'));
  const directory=page.getByRole('dialog',{name:english?'All projects':'全部项目',exact:true});
  const oldPage=page.getByRole('heading',{name:english?'Projects and chats':'项目与会话',exact:true});
  await page.locator('.town-workspace').first().waitFor({state:'attached',timeout:15000});
  if(scenario==='known'){
   expect(await oldPage.count()).toBe(0);
   expect(await directory.count()).toBe(0);
   release();
   await page.locator('.town-workspace.is-room-conversation').waitFor();
   await expect.poll(()=>new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  }else if(scenario==='legacy')await page.locator('.town-scene').first().waitFor();
  else await page.getByRole('region',{name:english?'Multi-task office':'多任务办公室',exact:true}).waitFor();
  expect(await oldPage.count()).toBe(0);
  expect(await directory.count()).toBe(0);
  if(scenario==='missing'){
   await page.evaluate(()=>window.dispatchEvent(new Event('test-open-finder')));
   await page.getByRole('dialog',{name:'Find tools'}).getByRole('button',{name:'All projects',exact:true}).click();
   await directory.getByRole('button',{name:'Manage projects and chats'}).click();
   await directory.getByRole('button',{name:'New project',exact:true}).waitFor();
   expect(await page.locator('html').getAttribute('data-project-reports')).toBeNull();
   await page.keyboard.press('Escape');
   await directory.waitFor({state:'hidden'});
   await page.getByRole('region',{name:'Multi-task office'}).waitFor();
  }
  expect(writes.filter(path=>path.includes('/messages')||path.includes('/town/layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},30000);

for(const entry of ['saved','link'] as const)it(`opens ${entry} legacy project entry in the office without changing shared desk membership`,async()=>{
 const {page,writes,errors}=await open(1440,true,false,false,false,{entry});
 try{
  if(entry==='saved')await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  await office.getByText('正在整理实验结果',{exact:true}).waitFor({timeout:5000});
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  expect(await page.getByRole('heading',{name:'项目与会话',exact:true}).isVisible()).toBe(false);
  await page.reload();await office.getByText('正在整理实验结果',{exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  expect(writes.filter(path=>path.includes('/town/layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('switches colors without reloading the directory or changing the active office session',async()=>{
 const {page,reads,writes,errors}=await open(1440,true,false,false,false,{withQuestion:true});
 try {
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const settings=page.locator('.application-rail').getByRole('button',{name:'外观设置'});
  const choose=(name:string)=>page.getByRole('radio',{name,exact:true}).check();
  const close=()=>page.getByRole('button',{name:'关闭外观设置'}).click();
  const directoryReads=()=>reads.filter(r=>r.startsWith('/api/workspace/directory')).length;
  await page.locator('.town-map').waitFor();
  const initial=directoryReads(),before=writes.length;
  await page.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await settings.click();
  expect(await page.getByRole('radio',{name:'河湾街道'}).isChecked()).toBe(true);
  await choose('杏花广场');
  await choose('河湾街道');
  await page.locator('.campus-map').waitFor({state:'attached'});
  await choose('林间小径');
  await page.getByLabel('明暗模式').selectOption('dark');
  await close();
  await page.getByRole('region',{name:'城镇地图',exact:true}).waitFor();
  expect(await page.getByRole('radio',{name:/^(目录|地图)$/}).count()).toBe(0);
  expect(directoryReads()).toBe(initial);
  expect(writes.slice(before)).toEqual([]);
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
  await page.locator('.town-quick').getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');
  const composer=page.locator('.office-session-page textarea:visible').last();
  await composer.fill('保留这份草稿');
  const controls=page.locator('.office-session-page form.codex-composer:visible').last();
  expect(await controls.getByRole('combobox').count()).toBe(3);
  await page.getByRole('button',{name:'打开 Mspace',exact:true}).click();
  await page.getByRole('dialog',{name:/^Magic Space · /}).waitFor();
  expect(await page.locator('.companion-actions').count()).toBe(0);
  await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();
  const current=directoryReads();
  await page.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await settings.click();
  expect(await page.getByLabel('会话工具',{exact:true}).count()).toBe(0);
  const bubble=page.locator('.office-session-page:visible .message.user .message-bubble').first();
  const primary=page.locator('.office-session-sidebar>.town-primary').first();
  for(const mode of ['light','dark']){
   await page.getByLabel('明暗模式').selectOption(mode);
   const colors=new Set<string>(),borders=new Set<string>();
   for(const name of ['河湾街道','林间小径','杏花广场']){
    await choose(name);
    const accent=await primary.evaluate(el=>getComputedStyle(el).backgroundColor);
    colors.add(accent);
    borders.add(await controls.evaluate(el=>getComputedStyle(el).borderColor));
    expect(await controls.locator('.session-compose-send[type=submit]').evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).toBe(accent);
    expect(await bubble.evaluate(el=>{
     const style=getComputedStyle(el);
     return [style.backgroundColor,style.borderColor,getComputedStyle(el.querySelector('.message-text')!).color];
    })).toEqual([accent,accent,'rgb(255, 255, 255)']);
   }
   expect([colors.size,borders.size]).toEqual([3,3]);
  }
  await close();
  expect(await controls.getByRole('combobox').count()).toBe(3);
  expect(await composer.inputValue()).toBe('保留这份草稿');
  expect(directoryReads()).toBe(current);
  expect(errors).toEqual([]);
 } finally {await page.close();}
},35000);

it('keeps Chen navigation, app pins and phone room tools on the selected computer',async()=>{
 const {page,errors}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const rail=page.locator('.application-rail');
  await rail.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await rail.getByRole('button',{name:'外观设置'}).click();
  await page.getByRole('radio',{name:'林间小径',exact:true}).check();
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  await rail.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await rail.getByRole('button',{name:'应用中心',exact:true}).click();
  await page.getByRole('button',{name:'沟通',exact:true}).click();
  const pin=page.getByRole('button',{name:'邮箱，固定到应用中心',exact:true});
  await pin.click();
  await expect.poll(()=>pin.getAttribute('aria-pressed')).toBe('true');
  await page.getByRole('button',{name:'全部',exact:true}).click();
  await page.getByRole('region',{name:'已固定'}).getByRole('button',{name:'打开邮箱'}).waitFor();
  await page.getByRole('button',{name:'返回城镇',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  await page.getByRole('searchbox',{name:'搜索主题房间'}).fill('不存在的房间');
  await page.getByRole('button',{name:'清除搜索'}).click();
  await page.getByRole('region',{name:'房间布局'}).waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('uses one native settings reader and the original send path for Chen office and separate session settings',async()=>{
 const {page,errors,reads}=await open(1440,true);
 page.on('console',msg=>{if(msg.type()==='error'&&msg.text().includes('same key'))errors.push(msg.text());});
 const path='/api/apps/codex/sessions/'+native+'/settings';
 const models=['gpt','other'].map(model=>({id:model,model,displayName:model,description:'',defaultReasoningEffort:'low',supportedReasoningEfforts:['low','high'].map(reasoningEffort=>({reasoningEffort,description:''}))}));
 let view={threadId:native,model:'gpt',reasoningEffort:'low',revision:'a'.repeat(64),canEdit:true,models,permissions:{mode:'workspace',profileId:'workspace',approvalPolicy:'on-request',canEdit:true,options:[{id:'workspace',label:'工作区',description:''},{id:'read-only',label:'只读',description:''}]}};
 let gets=0;const saves:unknown[]=[],sent:unknown[]=[];
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**'+path,async route=>{
  if(route.request().method()==='GET'){gets++;return route.fulfill({json:view});}
  const body=route.request().postDataJSON();saves.push(body);await gate;
  view={...view,reasoningEffort:body.effort,revision:'b'.repeat(64)};
  return route.fulfill({json:{status:'updated',threadId:native,settings:view}});
 });
 await page.route('**/api/**/messages',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  sent.push(route.request().postDataJSON());
  return route.fulfill({status:409,json:{error:'测试拒绝，保留草稿'}});
 });
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const appearance=page.locator('.application-rail').getByRole('button',{name:'外观设置'});
  await page.getByRole('button',{name:'更多应用与工具',exact:true}).click();
  await appearance.click();await page.getByRole('radio',{name:'林间小径',exact:true}).check();
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  await page.locator('.town-quick').getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');
  const form=page.locator('.office-session-page form.codex-composer:visible').last();
  await form.locator('textarea').fill('保留草稿');
  const field=(name:string)=>form.getByRole('combobox',{name,exact:true});
  expect(await form.locator('[aria-label^="会话交互"],[aria-label="会话设置"]').count()).toBe(0);
  expect(await form.getByRole('combobox').count()).toBe(3);
  await expect.poll(()=>field('权限模式').isEnabled()).toBe(true);
  expect(await field('模型').inputValue()).toBe('gpt');
  expect(await form.getByRole('button',{name:'开始语音聊天'}).count()).toBe(1);
  await page.setViewportSize({width:390,height:844});
  await form.getByRole('button',{name:'更多输入功能'}).click();
  await form.getByRole('button',{name:'粘贴图片'}).waitFor();
  expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await form.getByRole('button',{name:'收起输入功能'}).click();
  await page.setViewportSize({width:1440,height:900});
  await field('思考强度').waitFor();
  const dirCount=reads.filter(x=>x.startsWith('/api/workspace/directory')).length;
  await openSessionSettings(page);
  const settings=page.getByRole('dialog',{name:/^会话设置 · /});
  await settings.waitFor();
  const uwEffort=settings.getByRole('combobox',{name:'思考强度',exact:true});
  await uwEffort.waitFor();expect(await uwEffort.inputValue()).toBe('low');
  expect(reads.filter(x=>x.startsWith('/api/workspace/directory')).length).toBe(dirCount);
  await page.evaluate(`import('/src/client/sync-events.ts').then(({dispatchSyncEvent})=>{
   for(let i=0;i<12;i++)dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'${native}'});
  })`);
  // Wait beyond the normal 200 ms notification merge window.
  await page.waitForTimeout(350);
  expect(gets).toBe(1);
  await uwEffort.selectOption('high');
  await expect.poll(()=>saves.length).toBe(1);
  expect(saves[0]).toMatchObject({effort:'high',revision:'a'.repeat(64)});
  expect(await page.locator('.uw-composer').count()).toBe(0);
  const submit=form.locator('button[type=submit]');
  expect(await submit.isDisabled()).toBe(true);release();
  await expect.poll(()=>field('思考强度').inputValue()).toBe('high');
  expect(await form.locator('textarea').inputValue()).toBe('保留草稿');
  await page.getByRole('button',{name:'关闭会话设置',exact:true}).click();
  await submit.click();
  await expect.poll(()=>sent.length).toBe(1);
  expect(sent[0]).toMatchObject({text:'保留草稿',requestId:expect.any(String)});
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},30000);

it('keeps the same room, draft and directory when the classic session sidebar is collapsed',async()=>{
 const {page,reads,writes,errors}=await open(1440,true,false,false,false,{withQuestion:true});
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();
  await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  const side=page.locator('.office-session-sidebar:visible');
  await side.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  const chat=page.locator('.office-session-page:visible');
  const composer=chat.locator('form.codex-composer textarea:visible').last();
  await composer.fill('准备发送的记录');
  const requests=()=>reads.filter(path=>path.startsWith('/api/workspace/directory')).length;
  const before=[requests(),writes.length],url=page.url();
  expect(await side.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
  expect(await chat.locator('.message.user .message-bubble').first().evaluate(el=>{
   const style=getComputedStyle(el);return [style.backgroundColor,style.color];
  })).toEqual([await side.locator('.town-primary').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)']);
  expect((await chat.locator('.topbar[data-compact-session]').boundingBox())!.height).toBeLessThan(2);
  await button('收起会话栏').click();
  expect(await side.count()).toBe(0);
  await button('展开会话栏').click();
  await side.getByRole('button',{name:/切换项目/}).click();
  expect(await side.getByRole('button',{name:'房间目录',exact:true}).count()).toBe(0);
  await side.getByRole('button',{name:/^返回/}).waitFor();
  await page.keyboard.press('Escape');
  expect(await chat.locator('.main-body .session-details').count()).toBe(0);
  expect([requests(),writes.length]).toEqual(before);
  await openSessionSettings(page);
  const pane=page.locator('.uw-settings-pane:visible');
  await pane.getByText('会话详情',{exact:true}).click();
  await pane.getByText('查看会话来源',{exact:true}).waitFor();
  expect(await pane.getByText('上下文与 token 用量',{exact:true}).count()).toBe(0);
  await pane.getByText('查看会话来源',{exact:true}).click();
  expect(await pane.locator('.session-identity').innerText()).toContain(native);
  expect(await composer.inputValue()).toBe('准备发送的记录');
  expect(page.url()).toBe(url);
  expect(writes.length).toBe(before[1]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('keeps voice, text, stop and follow-up controls on one row in the compact phone layout',async()=>{
 const {page,errors}=await open(320,true,false,false,false,{withQuestion:true,hasTouch:true});
 try{
  await page.addInitScript(()=>localStorage.setItem('mac-butler.session-tools','guo'));
  await page.reload();
  await page.getByRole('button',{name:'稍后设置'}).click();
  await page.goto(origin+'/tests/fixtures/workflow-console.html?view=app&app=codex&workspaceSession='+a);
  const form=page.locator('form.codex-composer:visible'),input=form.locator('textarea');
  const stop=form.getByRole('button',{name:'停止当前回合'}),send=form.locator('button[type=submit]');
  await stop.waitFor();
  for(const draft of ['', '继续']){
   await input.fill(draft);
   await stop.tap({trial:true});
   const slot=(await stop.boundingBox())!,voice=(await form.locator('.codex-voice-trigger').boundingBox())!;
   expect((await input.boundingBox())!.width).toBeGreaterThanOrEqual(80);
   expect(voice.y).toBeCloseTo(slot.y,0);
   const launcher=page.locator('.companion-launcher .uw-bubble:visible');
   await expect.poll(async()=> (await launcher.boundingBox())!.y+(await launcher.boundingBox())!.height<=(await form.boundingBox())!.y).toBe(true);
   expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   if(!draft){expect(await send.count()).toBe(0);continue;}
   await send.tap({trial:true});
   const submit=(await send.boundingBox())!;
   expect(submit.y).toBeCloseTo(slot.y,0);
   expect(submit.x).toBeGreaterThanOrEqual(slot.x+slot.width);
  }
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('uses the empty send slot to stop a turn and keeps both actions available for a follow-up',async()=>{
 const {page,errors,state,writes}=await open(1440,true,false,false,false,{withQuestion:true});
 const stops:{expectedTurnId:string;requestId:string}[]=[];
 await page.route('**/api/apps/codex/sessions/*/stop',route=>{
  const body=route.request().postDataJSON();stops.push(body);
  return route.fulfill({json:{threadId:native,turnId:'turn',requestId:body.requestId,status:'accepted'}});
 });
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();
  await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  await page.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  const form=page.locator('form.codex-composer:visible');
  const stop=form.getByRole('button',{name:'停止当前回合'}),send=form.locator('button[type=submit]');
  await stop.waitFor();
  const status=page.locator('.main-body [data-session-history]:visible > .native-activity-status');
  await status.waitFor();
  expect(await page.locator('.native-activity-status').count()).toBe(1);
  expect(await page.locator('.codex-composer-wrap .native-activity-status').count()).toBe(0);
  expect(await status.locator('.native-turn-stop').count()).toBe(0);
  const transcript=page.locator('[data-session-history]:visible .session-history');
  expect(await status.evaluate(el=>!el.parentElement!.querySelector('.history-bottom')||
   el.nextElementSibling?.matches('.history-bottom'))).toBe(true);
  expect(await form.locator('.native-turn-stop').count()).toBe(1);
  expect(await stop.getAttribute('type')).toBe('button');
  const input=form.locator('textarea');
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900});
   await input.fill('');
   expect(await send.count()).toBe(0);
   await stop.click({trial:true});
   const historyBox=(await transcript.boundingBox())!,statusBox=(await status.boundingBox())!;
   expect(statusBox.y).toBeGreaterThanOrEqual(historyBox.y+historyBox.height-1);
   expect(statusBox.y+statusBox.height).toBeLessThanOrEqual((await form.boundingBox())!.y);
   expect(await stop.evaluate(el=>getComputedStyle(el.querySelector('rect')!).fill!==getComputedStyle(el,'::before').backgroundColor)).toBe(true);
   const slot=(await stop.boundingBox())!;
   expect(Math.min(slot.width,slot.height)).toBeGreaterThanOrEqual(44);
   await input.fill('保留下一条');
   await send.waitFor();
   expect(await send.isEnabled()).toBe(true);
   const sendSlot=(await send.boundingBox())!,stopSlot=(await stop.boundingBox())!;
   expect(sendSlot.x+sendSlot.width).toBeCloseTo(slot.x+slot.width,0);
   expect(stopSlot.x+stopSlot.width).toBeLessThanOrEqual(sendSlot.x);
   expect(stopSlot.y).toBeCloseTo(sendSlot.y,0);
   expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await input.fill('');
  await stop.click();
  await button('已提交停止请求').waitFor();
  expect(stops.map(s=>s.expectedTurnId)).toEqual(['turn']);
  expect(writes.some(path=>path.endsWith('/messages'))).toBe(false);
  await input.fill('保留下一条');
  state.interrupted=true;state.version++;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>form.locator('.native-turn-stop').count(),{timeout:8000}).toBe(0);
  expect(await status.count()).toBe(0);
  expect(await input.inputValue()).toBe('保留下一条');
  expect(await send.isEnabled()).toBe(true);
  expect(stops).toHaveLength(1);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('switches the project directory in place and opens a filtered session after returning from management',async()=>{
 const {page,writes,errors}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.evaluate(()=>localStorage.setItem('cloustra:web-layout','desktop'));
  await page.goto(origin+'/?home=1');
  await page.locator('.application-rail').getByRole('button',{name:'找功能',exact:true}).click();
  await page.getByRole('dialog',{name:'找功能'}).getByRole('button',{name:'全部项目',exact:true}).click();
  const directory=page.getByRole('dialog',{name:'全部项目',exact:true});
  const search=directory.getByRole('searchbox');
  const projectName=directory.getByText('Decision 实验室',{exact:true});
  await projectName.waitFor();
  await search.fill(' decision ');
  expect(await projectName.count()).toBe(1);
  await search.fill('文献整理');
  const match=directory.getByRole('button',{name:/文献整理支线/});
  expect(await match.count()).toBe(1);
  await directory.getByRole('button',{name:'管理项目与会话',exact:true}).click();
  expect(await search.inputValue()).toBe('文献整理');
  expect(await match.count()).toBe(1);
  expect(await directory.locator('.town-choice-list').count()).toBe(0);
  expect(await directory.getByRole('button',{name:'新建项目',exact:true}).isVisible()).toBe(true);
  await directory.getByRole('button',{name:'返回项目列表',exact:true}).click();
  expect(await search.inputValue()).toBe('文献整理');
  expect(await directory.getByRole('button',{name:'新建项目',exact:true}).count()).toBe(0);
  await match.click();
  await directory.waitFor({state:'hidden'});
  await expect.poll(()=>new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  expect(writes.filter(path=>path.endsWith('/messages')||path.includes('town-layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('opens the selected project from search even when the room has no sessions',async()=>{
 const {page,writes,errors}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.route('**/api/workspace/directory*',route=>route.fulfill({json:{
   projects:[{id:project,name:'尚未开启的项目',roots:[],nativeProjectId:null}],sessions:[],
   observedAt:'now',sync:{available:true,note:''},
  }}));
  await page.evaluate(()=>localStorage.setItem('cloustra:web-layout','desktop'));
  await page.goto(origin+'/?home=1');
  await page.locator('.application-rail').getByRole('button',{name:'找功能',exact:true}).click();
  const finder=page.getByRole('dialog',{name:'找功能'});
  await finder.getByRole('searchbox').fill('尚未开启');
  await finder.getByRole('button',{name:'打开项目 尚未开启的项目',exact:true}).click();
  await page.getByRole('region',{name:'主题房间 尚未开启的项目',exact:true}).waitFor();
  expect(writes.filter(path=>path.includes('/sessions')||path.includes('town-layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('opens a room from global search and returns to its unsent draft from another web tool',async()=>{
 const {page,writes,errors}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.route(/\/api\/files\?/,route=>route.fulfill({json:{items:[],breadcrumbs:[],total:0,nextOffset:null,counts:{files:0,photos:0,backups:0,trash:0},uploadLimit:1048576}}));
  await page.evaluate(()=>localStorage.setItem('cloustra:web-layout','desktop'));
  await page.goto(origin+'/?home=1');
  const rail=page.locator('.application-rail');
  async function lookup(term:string){
   await rail.getByRole('button',{name:'找功能',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'找功能'});
   await dialog.getByRole('searchbox').fill(term);
   await dialog.getByRole('button',{name:term,exact:true}).click();
  }
  await lookup('模型对比实验');
  const room=page.locator('.town-workspace.is-room-conversation');
  const input=room.locator('form.codex-composer textarea:visible').last();
  await input.fill('暂存一条草稿');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  await lookup('全部项目');
  const directory=page.getByRole('dialog',{name:'全部项目',exact:true});
  await directory.waitFor();
  await page.keyboard.press('Escape');
  await directory.waitFor({state:'hidden'});
  expect(await input.inputValue()).toBe('暂存一条草稿');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  await lookup('文件中心');
  await page.getByRole('main',{name:'主机文件中心'}).waitFor();
  await rail.getByRole('button',{name:'新建网页标签'}).click();
  const backToFiles=rail.getByRole('button',{name:'返回文件中心',exact:true});
  await backToFiles.waitFor();
  expect(await rail.getByRole('button',{name:'返回会话',exact:true}).count()).toBe(0);
  await backToFiles.click();
  await page.getByRole('main',{name:'主机文件中心'}).waitFor();
  expect(await rail.locator('.work-web-tab').count()).toBe(1);
  await page.getByRole('button',{name:'返回会话',exact:true}).click();
  await input.waitFor();
  expect(await input.inputValue()).toBe('暂存一条草稿');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  expect(writes.filter(path=>path.endsWith('/messages')||path.includes('town-layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

for(const design of ['classic','guo','navigator'])it(`keeps one phone town title, reachable building actions and the first room above 260px (${design})`,async()=>{
 const {page,errors}=await open(390,true,false,false,false,{hasTouch:true});
 try{
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(design=>localStorage.setItem('mac-butler.interface-theme',design),design);
  await page.goto(origin+'/?workspaceTab=discover');
  await page.getByRole('button',{name:'我的城镇',exact:true}).tap();
  const town=page.getByRole('main',{name:'云舱城镇'});
  const title=page.locator('.android-detail-mast h1');
  await town.getByRole('button',{name:'待回复会话，0 条'}).waitFor();
  expect(await title.textContent()).toBe('我的城镇');
  expect(await town.locator('.town-mobile-nav').count()).toBe(0);
  for(const width of [320,390]){
   await page.setViewportSize({width,height:844});
   expect(await town.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
   expect(await town.getByRole('button',{name:'打开应用中心',exact:true}).count()).toBe(0);
   expect(await town.getByRole('button',{name:'切换工作区',exact:true}).count()).toBe(0);
   const header=page.locator('.android-detail-mast');
   expect(await header.getByRole('button',{name:'工作区',exact:true}).count()).toBe(0);
   expect(await header.getByRole('button',{name:'搜索云舱',exact:true}).isVisible()).toBe(true);
   expect(await header.getByRole('button',{name:'返回枢纽',exact:true}).isVisible()).toBe(true);
  }
  const office=town.getByRole('button',{name:'进入 AI中心',exact:true});
  await office.tap();
  const room=town.getByRole('button',{name:'进入房间 Decision 实验室',exact:true});
  await room.waitFor();
  const roomY=(await room.boundingBox())!.y;
  expect(roomY).toBeGreaterThanOrEqual(52);
  expect(roomY).toBeLessThanOrEqual(260);
  const create=town.getByRole('button',{name:'新建主题房间',exact:true});
  expect(await create.evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await title.textContent()).toBe('AI中心');
  expect(await page.getByRole('heading',{name:'AI中心',exact:true}).count()).toBe(1);
  expect(await town.locator('.town-topbar,.town-welcome,.town-mobile-nav').count()).toBe(0);
  expect(await town.locator('.office-room-map').count()).toBe(1);
  expect(await town.getByRole('button',{name:'查看房间地图'}).count()).toBe(0);
  for(const name of ['全部项目','安排已有项目','恢复双螺旋排列']){
   expect(await town.getByRole('button',{name,exact:true}).count()).toBe(1);
  }
  await page.getByRole('button',{name:'返回我的城镇',exact:true}).tap();
  await office.waitFor();
  expect(await title.textContent()).toBe('我的城镇');
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('matches phone session avatar colors in the desktop sidebar and directory',async()=>{
 const {page}=await open(1440,true);
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();
  await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  const side=page.locator('.office-session-sidebar:visible');
  await side.getByRole('link',{name:'查看 模型对比实验',exact:true}).click();
  const colors=async(row:string,avatar:string)=>Promise.all(['模型对比实验','文献整理支线'].map(title=>
   page.locator(row).filter({hasText:title}).locator(avatar).evaluate(el=>{
    const style=getComputedStyle(el);
    return [style.backgroundColor,style.color,el.querySelector('[data-agent]')?.getAttribute('data-agent'),el.textContent];
   })));
  const desktop=await colors('.office-sidebar-session','.office-session-avatar');
  expect(desktop[0][0]).not.toBe(desktop[1][0]);
  expect(desktop[0].slice(2)).toEqual(['codex','']);
  expect(await side.locator('.office-session-avatar [data-agent=zcode]').count()).toBe(1);
  const logos=side.locator('.office-session-avatar .session-logo img');
  await expect.poll(()=>logos.evaluateAll(images=>images.filter(image=>(image as HTMLImageElement).naturalWidth>0).length)).toBe(4);
  expect(await logos.evaluateAll(images=>new Set(images.map(image=>(image as HTMLImageElement).src)).size)).toBe(2);
  await side.getByRole('button',{name:/切换项目/}).click();
  expect(await side.getByRole('button',{name:'房间目录',exact:true}).count()).toBe(0);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/?workspaceTab=chats');
  expect(await colors('.android-list-row','.android-avatar')).toEqual(desktop);
 }finally{await page.close();}
},30000);

it('uses one running badge per active room session without reviving stale desktop turns on avatars',async()=>{
 const {page,sessions,errors}=await open(1440,true);
 try{
  for(const [index,nativeRunState] of ['inactive','active','unknown'].entries()){
   const id=sessions[index].nativeThreadId??'77777777-7777-4777-8777-777777777777';
   Object.assign(sessions[index],{nativeThreadId:id,nativeRunState,
    summary:{...sessions[0].summary,id,title:sessions[index].title,stateSource:'persisted'}});
  }
  Object.assign(sessions[3],{nativeThreadId:null,desktopLinked:true,
   summary:{...sessions[0].summary,id:zcode,title:sessions[3].title,provider:'zcode',state:'running',stateSource:'app',latestTurn:null}});
  await page.reload();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  const side=page.locator('.office-session-sidebar:visible');
  const row=(i:number)=>side.getByRole('link',{name:'查看 '+sessions[i].title,exact:true});
  await row(1).click();
  await row(0).locator('.office-session-avatar').waitFor();
  await row(1).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  expect(await row(1).evaluate(el=>[el.matches(':focus-visible'),getComputedStyle(el).outlineStyle,
   getComputedStyle(el.querySelector('strong')!).textDecorationLine])).toEqual([true,'none','underline']);
  expect(await side.locator('.office-session-avatar').getByRole('img',{name:'运行中',exact:true}).count()).toBe(0);
  for(const i of [0,2]){
   expect(await row(i).getByText('运行中',{exact:true}).count()).toBe(0);
   expect(await row(i).getByRole('img',{name:'运行中'}).count()).toBe(0);
  }
  for(const i of [1,3]){
   const badge=row(i).getByText('运行中',{exact:true});
   expect(await badge.count()).toBe(1);
   expect(await badge.locator('svg').count()).toBe(1);
   expect(await badge.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(9, 101, 69)');
   const name=await row(i).locator('.office-session-name').boundingBox();
   expect((await badge.boundingBox())!.x).toBeGreaterThanOrEqual(name!.x+name!.width);
  }
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('keeps the desktop running indicator clear of phone session details',async()=>{
 const {page,sessions}=await open(390,true,true);
 try{
  Object.assign(sessions[1],{pendingInteractionCount:1});
  await page.goto(origin+'/?workspaceTab=chats');
  const rows=page.locator('.android-list-row');
  const running=rows.filter({hasText:'模型对比实验'});
  const waiting=rows.filter({hasText:'文献整理支线'});
  await running.waitFor();
  expect(await running.locator('.android-session-info').textContent()).toContain(' · GPT');
  expect(await waiting.locator('.android-waiting').innerText()).toBe('等待你的回复');
  expect(await rows.filter({hasText:'尚未连接支线'}).getByText('运行中').count()).toBe(0);
  for(const width of [390,320]){
   await page.setViewportSize({width,height:844});
   for(const row of [running,waiting]){
    const badge=row.getByText('运行中',{exact:true});
    const bounds=await badge.boundingBox();
    const info=await row.locator('.android-session-info').boundingBox();
    const time=await row.locator('time').boundingBox();
    expect(bounds!.x).toBeGreaterThan(info!.x+info!.width);
    expect(bounds!.x+bounds!.width).toBeCloseTo(time!.x+time!.width,0);
    expect(await badge.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(9, 101, 69)');
   }
  }
  await page.emulateMedia({colorScheme:'dark'});
  await expect.poll(()=>running.getByText('运行中').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(131, 225, 175)');
  await page.evaluate(()=>localStorage.setItem('mac-butler.interface-theme','guo'));
  await page.reload();
  await running.getByText('运行中').waitFor();
  expect(await page.locator('html').getAttribute('data-interface-theme')).toBe('classic');
 }finally{await page.close();}
},30000);

it('filters phone conversations by office, building or room without copying sessions',async()=>{
 const {page,errors,sessions}=await open(390,true);
 const tower='12345678-1234-4234-8234-123456789abc';
 const room='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const projects=[{id:project,name:'Decision 实验室'},{id:room,name:'文献室'}];
 sessions.find(s=>s.id===b)!.projectId=room;
 await page.route('**/api/workspace/directory*',route=>route.fulfill({json:{
  projects:projects.map(p=>({...p,roots:['/fixture'],nativeProjectId:null})),sessions,observedAt:'now',sync:{available:true,note:''}
 }}));
 const layout={...emptyTownLayout(),windows:[b],assignments:{[project]:tower,[room]:tower},
  buildings:{[tower]:{name:'资料楼',kind:'library',x:300,y:520}}};
 const methods:string[]=[];
 await page.route('**/town-layout?*',route=>{
  methods.push(route.request().method());
  return route.fulfill({json:{revision:1,layout}});
 });
 try{
  await page.goto(origin+'/?workspaceTab=chats');
  const rows=page.locator('.android-list-row'),source=page.getByRole('button',{name:/^会话来源/});
  await rows.first().waitFor();
  expect(await rows.count()).toBe(sessions.length);
  expect(methods).toEqual([]);
  expect(await source.innerText()).toBe('经典');
  const picker=page.getByRole('dialog',{name:'会话来源'});
  const pick=(name:RegExp)=>picker.getByRole('button',{name}).click();
  const select=async(name:RegExp)=>{await source.click();await pick(name);};
  await select(/^办公室/);
  expect(await rows.count()).toBe(1);
  expect(await rows.innerText()).toContain('文献整理支线');
  await rows.click();
  await expect.poll(()=>new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  await page.getByRole('button',{name:'返回会话',exact:true}).click();
  await rows.first().waitFor();
  expect(await rows.count()).toBe(1);
  await select(/^AI中心/);
  await picker.getByText('这栋大楼还没有房间').waitFor();
  await pick(/^整栋大楼/);
  expect(await rows.count()).toBe(0);
  await select(/^资料楼/);
  await pick(/^整栋大楼.*4$/);
  expect(await rows.count()).toBe(sessions.length);
  await select(/^资料楼/);
  await pick(/^文献室.*1$/);
  await page.reload();
  await rows.first().waitFor();
  expect(await source.getAttribute('aria-label')).toBe('会话来源，当前资料楼，文献室');
  expect(await rows.innerText()).toContain('文献整理支线');
  await rows.click();
  await expect.poll(()=>new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  await page.getByRole('button',{name:'返回会话',exact:true}).click();
  await rows.first().waitFor();
  expect(await rows.count()).toBe(1);
  await select(/^资料楼/);
  expect(await picker.getByRole('button',{pressed:true}).innerText()).toContain('文献室');
  await pick(/^返回会话来源/);
  await pick(/^城镇/);
  await page.reload();
  await rows.first().waitFor();
  expect(await source.getAttribute('aria-label')).toBe('会话来源，当前城镇');
  expect(await rows.count()).toBe(sessions.length);
  await select(/^经典/);
  expect(await rows.count()).toBe(sessions.length);
  expect(methods.every(method=>method==='GET')).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([360,1440])('uses the appropriate town and chat controls while preserving browser history at %ipx',async width=>{
 const phone=width<800;
 const {page,errors,sessions}=await open(width,true);
 try{
  await page.goto(origin+'/');
  const nav=page.getByRole('navigation',{name:'主导航'});
  const tab=(name:string)=>nav.getByRole('button',{name,exact:true});
  await page.locator('.android-list-row').first().waitFor();
  expect(await page.locator('.android-list-row').count()).toBe(sessions.length);
  const source=page.getByRole('button',{name:'会话来源，当前经典',exact:true});
  const device=page.locator('.chat-device');
  expect(await page.locator('.android-mast img').count()).toBe(0);
  expect(await source.count()).toBe(phone?1:0);
  expect(await device.count()).toBe(phone?0:1);
  await tab('枢纽').click();
  const discoverTown=page.getByRole('main',{name:'枢纽'}).getByRole('button',{name:'我的城镇',exact:true});
  const town=tab('我的城镇');
  expect(await discoverTown.count()).toBe(phone?1:0);
  expect(await town.count()).toBe(phone?0:1);
  await (phone?discoverTown:town).click();
  const map=page.getByRole('region',{name:'城镇地图'});
  await map.waitFor();
  const active=phone?tab('枢纽'):town;
  expect(await active.getAttribute('aria-current')).toBe('page');
  expect(await device.isVisible()).toBe(false);
  expect(await source.isVisible()).toBe(false);
  if(!phone){
   const box=(await town.boundingBox())!;
   expect(Math.abs(box.x+box.width/2-width/2)).toBeLessThan(1);
  }
  await page.reload();
  await map.waitFor();
  await map.getByRole('button',{name:'进入 AI中心'}).click();
  await page.getByRole('button',{name:'返回我的城镇'}).click();
  await map.waitFor();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await page.getByRole('button',{name:'返回我的城镇',exact:true}).waitFor();
  await page.goBack();
  await map.waitFor();
  await page.goForward();
  await page.getByRole('button',{name:'返回我的城镇',exact:true}).click();
  await map.waitFor();
  await page.locator('.town-resume').click();
  await page.waitForURL(/workspaceSession=/);
  await page.goBack();
  await map.waitFor();
  await tab('项目').click();
  await page.getByRole('main',{name:'项目'}).waitFor();
  await page.goBack();
  await map.waitFor();
  await page.goBack();
  await page.getByRole('main',{name:'枢纽'}).waitFor();
  await tab('会话').click();
  await (phone?source:device).waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each(['web','android'])('keeps only back and Mspace beside the %s chat title while other sessions run',async platform=>{
 const android=platform==='android';
 const {page,errors,writes}=await open(390,true,false,false,android,{hasTouch:true});
 try{
  await page.goto(origin+(android?'/_cloustra/mobile-ui/#mobile-tab=chats':'/?workspaceTab=chats'));
  if(android)await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  await page.locator('.android-list-row').filter({hasText:'模型对比实验'}).tap();
  const mast=page.locator('.android-session-mast');
  const back=mast.getByRole('button',{name:'返回会话',exact:true});
  const files=mast.getByRole('button',{name:'打开 Mspace',exact:true});
  await files.waitFor();
  const body=page.locator('.application-workspace .main-body:visible');
  expect((await body.boundingBox())?.y).toBe(48);
  expect(await page.getByRole('heading',{name:'模型对比实验',exact:true}).count()).toBe(1);
  expect(await body.locator('.session-details').count()).toBe(0);
  for(const width of [390,320,820,1280]){
   await page.setViewportSize({width,height:844});
   expect(await mast.getByRole('button').count()).toBe(2);
   expect(await back.isVisible()).toBe(true);
   expect(await files.isVisible()).toBe(true);
   expect(await mast.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await page.setViewportSize({width:390,height:844});
  await files.tap();
  await page.getByRole('dialog',{name:/^Magic Space · /}).waitFor();
  await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).tap();
  await back.tap();
  await page.locator('.android-list-row').filter({hasText:'文献整理支线'}).tap();
  await mast.getByRole('heading',{name:'文献整理支线',exact:true}).waitFor();
  expect(await mast.getByRole('button').count()).toBe(2);
  expect(writes.filter(path=>path.endsWith('/messages'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

function townGeometry(page:Page){
 return page.locator('.town-map-scroll .town-scene').evaluate((scene,collaboration)=>{
  const rect=(el:Element)=>{
   const {x,y,width,height}=el.getBoundingClientRect();
   return {x,y,width,height};
  };
  const building=(id:string)=>scene.querySelector(`[data-building-id="${id}"]`)!;
  const width=(id:string)=>rect(building(id).querySelector('.town-building-art')!).width;
  const label=(id:string)=>{
   const pin=building(id).querySelector('.map-pin')!;
   const {width,height}=rect(pin.querySelector('rect')!);
   // SVG text boxes depend on glyph hinting. Measure the rendered font size through the SVG transform.
   const fonts=[...pin.querySelectorAll('text')].map(text=>parseFloat(getComputedStyle(text).fontSize)*text.getScreenCTM()!.a);
   return [width,height,...fonts];
  };
  const viewport=scene.closest('.town-map-scroll')!;
  const fixed={
   scene:rect(scene),viewBox:scene.getAttribute('viewBox'),ground:rect(scene.querySelector(':scope > rect')!),
   roads:[...scene.querySelectorAll(':scope > path')].map(rect),
   left:viewport.scrollLeft,top:scene.closest('.town-workspace')!.scrollTop,
   buildings:[...scene.querySelectorAll<SVGGElement>('.town-building')].map(item=>{
    const {e:x,f:y}=item.getCTM()!;
    // Only the upper row can shift vertically to keep the roof in view.
    const upper=['office',collaboration,'post-office'].includes(item.dataset.buildingId!);
    return {x,y:upper?null:y};
   })
  };
  return {fixed,office:width('office'),research:width(collaboration),labels:{office:label('office'),research:label(collaboration)}};
 },COLLABORATION_BUILDING_ID);
}

for(const theme of ['river','forest'])it(`resizes all buildings or one building on a fixed narrow town map (${theme})`,async()=>{
 const {page,errors}=await open(360,true,false,false,false,{hasTouch:true});
 try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{layout:emptyTownLayout(),revision:1}}));
  await page.setViewportSize({width:360,height:480});
  await page.evaluate(value=>localStorage.setItem('mac-butler.town-scenery',value),theme);
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const button=(name:string)=>map.getByRole('button',{name,exact:true});
  const choose=map.getByRole('combobox',{name:'选择要调整大小的建筑'});
  const viewport=map.locator('.town-map-scroll');
  expect(await choose.count()).toBe(0);
  await button('进入 AI中心').waitFor({state:'visible'});
  await button('编辑建筑').tap();
  await map.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  await viewport.evaluate(el=>{el.scrollLeft=36;});
  const plus=button('放大建筑'),reset=button('重置建筑大小');
  const origin=(await plus.boundingBox())!;
  const initial=await townGeometry(page);
  expect(await choose.inputValue()).toBe('');
  expect(await reset.innerText()).toBe('100%');
  async function check(office:number,research=office){
   await expect.poll(async()=>{
    const current=await townGeometry(page);
    return [Math.round(current.office/initial.office*100),Math.round(current.research/initial.research*100)];
   }).toEqual([office,research]);
   const current=await townGeometry(page);
   expect(current.fixed).toEqual(initial.fixed);
   for(const id of ['office','research'] as const){
    const factor=(id==='office'?office:research)/100;
    expect(current.labels[id]).toHaveLength(3);
    current.labels[id].forEach((value,i)=>expect(value).toBeCloseTo(initial.labels[id][i]*factor,2));
   }
   expect(await reset.innerText()).toBe(office+'%');
   const box=(await plus.boundingBox())!;
   expect(Math.abs(box.y-origin.y)).toBeLessThan(2);
   expect(Math.abs(box.x-origin.x)).toBeLessThan(2);
  }
  for(const [action,percent] of [['缩小建筑',90],['放大建筑',100],['放大建筑',110],['重置建筑大小',100]] as const){
   await button(action).tap();await check(percent);
  }
  for(let i=0;i<5;i++)await button('缩小建筑').tap();
  await check(50);
  expect(await button('缩小建筑').isDisabled()).toBe(true);
  expect(await button('进入 AI中心').count()).toBe(0);
  await button('移动建筑 AI中心').waitFor();
  await reset.tap();await check(100);
  await button('移动建筑 AI中心').tap();
  await expect.poll(()=>choose.inputValue()).toBe('office');
  for(let i=0;i<3;i++)await plus.tap();
  await check(130,100);
  expect(await plus.isDisabled()).toBe(true);
  await page.reload();
  await map.waitFor();
  const setup=page.getByRole('button',{name:'稍后设置',exact:true});
  if(await setup.isVisible())await setup.tap();
  await button('编辑建筑').tap();
  await choose.selectOption('office');
  await expect.poll(async()=>(await townGeometry(page)).office).toBeCloseTo(initial.office*1.3,0);
  expect((await townGeometry(page)).research).toBeCloseTo(initial.research,0);
  await reset.tap();
  await expect.poll(async()=>(await townGeometry(page)).office).toBeCloseTo(initial.office,0);
  await map.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  await viewport.evaluate(el=>{el.scrollLeft=0;});
  const start=await viewport.evaluate(el=>{
   const b=el.getBoundingClientRect();
   for(let y=b.top+90;y<innerHeight-50;y+=30)for(let x=b.left+100;x<b.right-30;x+=40){
    const node=document.elementFromPoint(x,y);
    if(node&&el.contains(node)&&!node.closest('.town-building'))return {x,y,left:el.scrollLeft};
   }
   throw Error('No draggable ground visible');
  });
  await page.mouse.move(start.x,start.y);await page.mouse.down();
  await page.mouse.move(start.x-45,start.y);await page.mouse.up();
  expect(await viewport.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

for(const theme of ['river','forest'])it(`moves a building to the top edge and keeps its roof visible after reload and resize (${theme})`,async()=>{
 const {page,errors}=await open(720,true);
 try{
  let layout=emptyTownLayout(),saves=0;
  layout.buildings={office:{name:'AI中心',kind:'office',x:315,y:300}};
  await page.route('**/town-layout?*',route=>{
   if(route.request().method()==='POST'){
    const input=townLayoutWriteSchema.safeParse(route.request().postDataJSON());
    if(!input.success)return route.fulfill({status:400,json:{error:'Invalid layout'}});
    layout=input.data.layout;saves++;
   }
   return route.fulfill({json:{layout,revision:saves}});
  });
  await page.evaluate(value=>localStorage.setItem('mac-butler.town-scenery',value),theme);
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const grip=map.getByRole('button',{name:'移动建筑 AI中心',exact:true});
  const scene=map.locator('.town-scene');
  const roofGap=()=>scene.evaluate(svg=>{
   const ground=svg.getBoundingClientRect(),art=svg.querySelector('[data-building-id="office"] .town-building-art')!.getBoundingClientRect();
   return (art.top-ground.top)*(svg as SVGSVGElement).viewBox.baseVal.width/ground.width;
  });
  const atTop=()=>expect.poll(async()=>Math.abs(await roofGap()-8)).toBeLessThan(2);
  const savedY=()=>layout.buildings?.office?.y;
  async function reload(){
   await page.reload();
   await map.waitFor();
   const setup=page.getByRole('button',{name:'稍后设置',exact:true});
   if(await setup.isVisible())await setup.click();
   await map.getByRole('button',{name:'编辑建筑',exact:true}).click();
   await expect.poll(()=>grip.isEnabled()).toBe(true);
   await map.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  }
  await reload();
  await expect.poll(roofGap).toBeGreaterThan(15);
  const gripBox=(await grip.boundingBox())!,ground=(await scene.boundingBox())!;
  const x=gripBox.x+gripBox.width/2;
  await page.mouse.move(x,gripBox.y+gripBox.height/2);await page.mouse.down();
  await page.mouse.move(x,ground.y-4,{steps:8});await page.mouse.up();
  await page.mouse.move(1,1);
  await expect.poll(savedY).toBe(200);
  expect((await grip.boundingBox())!.x).toBeCloseTo(gripBox.x,0);
  await atTop();
  await reload();await atTop();
  for(let i=0;i<5;i++)await map.getByRole('button',{name:'缩小建筑'}).click();
  await atTop();
  await grip.press('ArrowDown');
  await expect.poll(savedY).toBeGreaterThan(200);
  await expect.poll(roofGap).toBeGreaterThan(16);
  await grip.press('ArrowUp');
  await expect.poll(savedY).toBe(200);
  await atTop();
  await map.getByRole('button',{name:'重置建筑大小'}).click();
  for(let i=0;i<3;i++)await map.getByRole('button',{name:'放大建筑'}).click();
  await atTop();
  expect(saves).toBe(3);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('uses Ctrl+wheel to resize the selected buildings without scaling the town or the road',async()=>{
 const {page,errors}=await open(1280,true);
 try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{layout:emptyTownLayout(),revision:1}}));
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const scene=map.locator('.town-scene');
  await map.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  const wheel=(deltaY:number)=>scene.evaluate((el,deltaY)=>{
   const rect=el.getBoundingClientRect(),x=Math.round(rect.left+rect.width*.37),y=Math.round(rect.top+rect.height*.32);
   return !el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,ctrlKey:true,deltaY,clientX:x,clientY:y}));
  },deltaY);
  const before=await townGeometry(page);
  await wheel(-110);
  expect(await townGeometry(page)).toEqual(before);
  await map.getByRole('button',{name:'编辑建筑',exact:true}).click();
  const initial=await townGeometry(page);
  expect(await wheel(-110)).toBe(true);
  await expect.poll(async()=>(await townGeometry(page)).office).toBeGreaterThan(initial.office);
  const all=await townGeometry(page);
  expect(all.research).toBeGreaterThan(initial.research);
  expect(all.fixed).toEqual(initial.fixed);
  await map.getByRole('combobox',{name:'选择要调整大小的建筑'}).selectOption('office');
  expect(await wheel(110)).toBe(true);
  await expect.poll(async()=>(await townGeometry(page)).office).toBeLessThan(all.office);
  const selected=await townGeometry(page);
  expect(selected.research).toBeCloseTo(all.research,0);
  expect(selected.fixed).toEqual(initial.fixed);
  await map.getByRole('combobox',{name:'选择要调整大小的建筑'}).selectOption('');
  await map.getByRole('button',{name:'重置建筑大小'}).click();
  await expect.poll(()=>townGeometry(page)).toEqual(initial);
  await map.getByRole('button',{name:'放大建筑'}).click();
  await expect.poll(async()=>(await townGeometry(page)).research).toBeCloseTo(initial.research*1.1,0);
  expect((await townGeometry(page)).office).toBeCloseTo(initial.office*1.1,0);
  await map.getByRole('button',{name:'完成编辑',exact:true}).click();
  const overview=map.locator('.town-map-scroll');
  expect(await overview.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await map.getByRole('button',{name:/^(缩小建筑|放大建筑|重置建筑大小)$/}).count()).toBe(0);
  expect(await map.getByRole('combobox',{name:'选择要调整大小的建筑'}).count()).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('pinches to resize the selected building without scaling the map, moving or entering a building',async()=>{
 const {page,errors}=await open(360,true,false,false,false,{hasTouch:true});
 try{
  let saves=0;
  await page.route('**/town-layout?*',route=>{
   if(route.request().method()==='POST')saves++;
   return route.fulfill({json:{layout:emptyTownLayout(),revision:saves}});
  });
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const grip=map.getByRole('button',{name:'移动建筑 AI中心',exact:true});
  await map.getByRole('button',{name:'编辑建筑',exact:true}).tap();
  await grip.tap();
  await expect.poll(()=>map.getByRole('combobox',{name:'选择要调整大小的建筑'}).inputValue()).toBe('office');
  await grip.evaluate(el=>el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}));
  const initial=await townGeometry(page),box=(await grip.boundingBox())!,x=box.x+box.width/2,y=box.y+box.height/2;
  const touch=await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  const points=(delta:number)=>[{id:1,x:x+delta,y},{id:2,x:x-70-delta,y}];
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0).slice(0,1)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0)});
  for(const delta of [10,20,30])await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(delta)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect.poll(async()=>(await townGeometry(page)).office).toBeGreaterThan(initial.office*1.2);
  const after=await townGeometry(page);
  expect(after.research).toBeCloseTo(initial.research,2);
  expect(after.fixed).toEqual(initial.fixed);
  expect(await page.evaluate(()=>visualViewport?.scale)).toBe(1);
  expect(await map.isVisible()).toBe(true);
  expect(saves).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

for(const [theme,color] of [['forest','dark'],['square','light']] as const)it(`keeps touch controls independent of building size and opens the intended action (${theme})`,async()=>{
 const {page,errors}=await open(360,true,false,false,false,{hasTouch:true});
 try{
  let layout=emptyTownLayout(),saves=0;
  await page.route('**/town-layout?*',route=>{
   if(route.request().method()==='POST'){layout=route.request().postDataJSON().layout;saves++;}
   return route.fulfill({json:{layout,revision:saves}});
  });
  await page.evaluate(({theme,color})=>{
   localStorage.setItem('mac-butler.town-scenery',theme);localStorage.setItem('mac-butler.theme',color);
  },{theme,color});
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).tap();
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const grip=map.getByRole('button',{name:'移动建筑 AI中心',exact:true});
  const rename=map.getByRole('button',{name:'修改建筑名称 AI中心',exact:true});
  const checkControl=async(name:string)=>{
   const button=page.getByRole('button',{name,exact:true});
   const metrics=await button.evaluate(element=>{
    function luminance(rgb:string){
     const [r,g,b]=rgb.match(/\d+/g)!.slice(0,3).map(raw=>{
      const n=Number(raw)/255;
      return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;
     });
     return .2126*r+.7152*g+.0722*b;
    }
    let background=element;
    while(background.parentElement&&getComputedStyle(background).backgroundColor==='rgba(0, 0, 0, 0)')background=background.parentElement;
    const fg=luminance(getComputedStyle(element).color),bg=luminance(getComputedStyle(background).backgroundColor);
    const {width,height}=element.getBoundingClientRect();
    return {size:Math.min(width,height),contrast:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};
   });
   expect(metrics.size).toBeGreaterThanOrEqual(44);
   expect(metrics.contrast).toBeGreaterThanOrEqual(4.5);
  };
  await checkControl('刷新城镇目录');
  await checkControl('编辑建筑');
  await map.getByRole('button',{name:'编辑建筑',exact:true}).tap();
  await expect.poll(()=>grip.isEnabled()).toBe(true);
  for(const [width,direction] of [[360,'缩小建筑'],[920,'放大建筑'],[920,'放大建筑'],[360,'缩小建筑']] as const){
   await page.setViewportSize({width,height:1000});
   await map.getByRole('button',{name:direction}).tap();
   const tools=map.getByRole('button',{name:/^(缩小建筑|重置建筑大小|放大建筑|完成编辑)$/});
   await expect.poll(async()=>tools.evaluateAll(items=>items.length===4&&items.every(item=>{
    const {width,height}=item.getBoundingClientRect();
    return width>=44&&height>=44;
   }))).toBe(true);
   expect(await map.evaluate(item=>item.scrollWidth<=item.clientWidth)).toBe(true);
  }
  const obscured=await map.getByRole('button',{name:/^(移动建筑|修改建筑名称) /}).evaluateAll(items=>items.filter(item=>{
   item.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
   const {x,y,width,height}=item.getBoundingClientRect();
   return !item.contains(document.elementFromPoint(x+width/2,y+height/2));
  }).map(item=>item.getAttribute('aria-label')));
  expect(obscured).toEqual([]);
  await map.locator('[data-building-id="office"] .map-pin').tap();
  const name=page.getByRole('textbox',{name:'建筑名称',exact:true});
  expect(await name.inputValue()).toBe('AI中心');
  expect(await page.getByRole('dialog',{name:'修改建筑名称'}).count()).toBe(0);
  await name.fill('放弃改名');
  await name.press('Escape');
  await rename.waitFor();
  expect(saves).toBe(0);
  const oldX=(await grip.boundingBox())!.x;
  await grip.focus();await page.keyboard.press('ArrowRight');
  await expect.poll(async()=>Math.round((await grip.boundingBox())!.x-oldX)).toBe(12);
  await expect.poll(()=>saves).toBe(1);
  await map.getByRole('button',{name:'完成编辑',exact:true}).tap();
  await map.getByRole('button',{name:'进入 AI中心',exact:true}).tap();
  await checkControl('城镇总览');
  await page.getByRole('button',{name:'城镇总览',exact:true}).tap();
  await map.waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('refreshes quota automatically when returning to Me without a duplicate action',async()=>{
 const page=await browser.newPage({viewport:{width:320,height:720},isMobile:true,hasTouch:true});
 page.setDefaultTimeout(8000);
 try{
  let reads=0;
  await page.route('**/api/apps/codex/account',route=>route.fulfill({json:{account:null,usageError:'额度请求 '+(++reads)}}));
  await page.goto(origin+'/tests/fixtures/android-workspace.html');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'我',exact:true}).tap();
  const refresh=page.getByRole('button',{name:'刷新额度',exact:true});
  await page.getByText('额度请求 1',{exact:true}).waitFor();
  expect(await refresh.count()).toBe(0);
  const tabs=page.getByRole('navigation',{name:'主导航'});
  await tabs.getByRole('button',{name:'枢纽',exact:true}).tap();
  await tabs.getByRole('button',{name:'我',exact:true}).tap();
  await page.getByText('额度请求 2',{exact:true}).waitFor();
  expect(reads).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},30000);

for(const design of ['classic','guo'])it(`localizes all five moved system buildings and keeps user names untouched (${design})`,async()=>{
 const {page,errors}=await open(1280,'workbench');
 try{
  const layout={...emptyTownLayout(),buildings:{
   office:{kind:'office',name:'温玲大楼',x:195,y:225},
   'post-office':{kind:'post-office',name:'旧邮局',x:900,y:225},
   [FUEL_BUILDING_ID]:{kind:'research',name:'旧额度',x:550,y:485},
   [COLLABORATION_BUILDING_ID]:{kind:'research',name:'旧协作',x:550,y:225},
   [COMMUNITY_HALL_ID]:{kind:'library',name:'旧会馆',x:900,y:485},
  },marketPosition:{x:195,y:485},hiddenBuildings:['market','post-office',FUEL_BUILDING_ID,COLLABORATION_BUILDING_ID,COMMUNITY_HALL_ID]};
  await page.route('**/town-layout?*',route=>route.fulfill({json:{layout,revision:1}}));
  await page.evaluate(theme=>{
   localStorage.setItem('mac-butler.interface-theme',theme);
   localStorage.setItem('cloustra:market-name','旧市场');
  },design);
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const labels=()=>page.locator('[data-building-id] .map-pin text:first-of-type').allTextContents().then(values=>values.sort());
  const zh=['协作中心','LLM额度中心','邻里会馆','邮局','小镇集市','温玲大楼'].sort();
  const changeLanguage=(language:string)=>page.evaluate(value=>{
   localStorage.setItem('cloustra:language',value);
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:value}));
  },language);
  await expect.poll(labels).toEqual(zh);
  await changeLanguage('en');
  await page.locator('html[lang="en"]').waitFor();
  await expect.poll(labels).toEqual(['Collaboration Hub','LLM Quota Center','Community Hall','Post Office','Town Market','温玲大楼'].sort());
  const overflow=await page.locator('[data-building-id] .map-pin').evaluateAll(pins=>pins.filter(pin=>
   pin.querySelector('text')!.getComputedTextLength()>pin.querySelector('rect')!.width.baseVal.value-4
  ).map(pin=>pin.textContent));
  expect(overflow).toEqual([]);
  await page.getByRole('button',{name:'Edit buildings',exact:true}).click();
  expect(await page.locator('.town-building-rename').count()).toBe(1);
  await changeLanguage('zh-CN');
  await expect.poll(labels).toEqual(zh);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('edits building names inline and keeps individual sizes after finishing and reloading',async()=>{
 const {page,errors}=await open(1280,true);
 try{
  let layout=emptyTownLayout(),saves=0;
  await page.route('**/town-layout?*',route=>{
   if(route.request().method()==='POST'){
    layout=townLayoutWriteSchema.parse(route.request().postDataJSON()).layout;
    saves++;
   }
   return route.fulfill({json:{layout,revision:saves}});
  });
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const button=(name:string)=>map.getByRole('button',{name,exact:true});
  const input=page.getByRole('textbox',{name:'建筑名称',exact:true});
  const pin=map.locator('[data-building-id="office"] .map-pin');
  const tools=map.getByRole('button',{name:/^(修改建筑名称 |移动建筑 |放大建筑|缩小建筑)/});
  async function reload(){
   await page.reload();
   await map.waitFor();
   const setup=page.getByRole('button',{name:'稍后设置',exact:true});
   if(await setup.isVisible())await setup.click();
   await expect.poll(()=>button('编辑建筑').isEnabled()).toBe(true);
   await map.evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
  }
  await reload();
  expect(await tools.count()).toBe(0);
  const initial=await townGeometry(page);
  const office=button('进入 AI中心'),box=(await office.boundingBox())!;
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(box.x+box.width+42,y,{steps:6});await page.mouse.up();
  await office.press('ArrowRight');
  expect(saves).toBe(0);
  await button('编辑建筑').click();
  expect(await map.locator('.town-building-grip,.town-rename-icon').count()).toBe(0);
  await button('移动建筑 AI中心').click();
  await button('放大建筑').click();
  await pin.getByText('AI中心',{exact:true}).click();
  expect(await input.inputValue()).toBe('AI中心');
  await input.fill('  项目总部  ');
  await input.press('Enter');
  await expect.poll(()=>layout.buildings?.office?.name).toBe('项目总部');
  expect(layout.buildings?.office).toMatchObject({kind:'office',x:195,y:225});
  await button('移动建筑 协作中心').click();
  await button('缩小建筑').click();
  expect(await button('修改建筑名称 协作中心').count()).toBe(0);
  expect(await button('删除建筑').count()).toBe(0);
  await button('移动建筑 协作中心').press('ArrowLeft');
  await button('完成编辑').click();
  await expect.poll(()=>layout.buildings?.[COLLABORATION_BUILDING_ID]?.name).toBe('协作中心');
  await button('进入 项目总部').waitFor();
  expect(await tools.count()).toBe(0);
  await reload();
  await button('进入 协作中心').waitFor();
  expect(await pin.textContent()).toContain('项目总部');
  const current=await townGeometry(page);
  expect(current.office).toBeCloseTo(initial.office*1.1,1);
  expect(current.research).toBeCloseTo(initial.research*.9,1);
  expect(saves).toBe(2);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('drags a resized building directly and still enters on a single click',async()=>{
 const {page}=await open(1280,true);
 try{
  let layout=emptyTownLayout(),saves=0;
  await page.route('**/town-layout?*',route=>{
   if(route.request().method()==='POST'){layout=route.request().postDataJSON().layout;saves++;}
   return route.fulfill({json:{layout,revision:saves}});
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const map=page.getByRole('region',{name:'城镇地图',exact:true});
  const button=(name:string)=>map.getByRole('button',{name,exact:true});
  await button('编辑建筑').click();
  const market=button('移动建筑 小镇集市');
  await market.click();
  await expect.poll(()=>map.getByRole('combobox',{name:'选择要调整大小的建筑'}).inputValue()).toBe('market');
  await button('放大建筑').click();
  async function press(){
   await market.scrollIntoViewIfNeeded();const box=(await market.boundingBox())!;
   const x=box.x+box.width/2,y=box.y+box.height/2;
   await page.mouse.move(x,y);await page.mouse.down();return {x,y};
  }
  const first=await press();await page.mouse.move(first.x-80,first.y-26,{steps:6});
  await page.keyboard.press('Escape');await page.mouse.up();
  expect(await map.isVisible()).toBe(true);expect(layout.marketPosition).toBeUndefined();
  const from=await press();await page.mouse.move(from.x-90,from.y-38,{steps:8});await page.mouse.up();
  await expect.poll(()=>layout.marketPosition?.x).toBeDefined();
  const moved=(await market.boundingBox())!;
  expect(moved.x+moved.width/2).toBeLessThan(from.x);
  expect(saves).toBe(1);expect(await map.isVisible()).toBe(true);
  const {x}=layout.marketPosition!;
  const placed=()=>map.locator('[data-building-id="market"]').evaluate(el=>el.getAttribute('transform'));
  const edited=await placed();
  await page.reload({waitUntil:'domcontentloaded'});
  await map.waitFor();
  const setup=page.getByRole('button',{name:'稍后设置',exact:true});
  if(await setup.isVisible())await setup.click();
  await button('编辑建筑').click();
  await expect.poll(placed).toEqual(edited);
  const center=()=>market.evaluate(el=>{const rect=el.getBoundingClientRect();return rect.x+rect.width/2;});
  const origin=await center();
  await market.focus();await page.keyboard.press('ArrowLeft');
  await expect.poll(()=>layout.marketPosition?.x).toBeLessThan(x);
  expect(Math.abs(await center()-origin+12)).toBeLessThan(1);
  expect(await button('修改建筑名称 小镇集市').count()).toBe(0);
  expect(await button('删除建筑').count()).toBe(0);
  await button('完成编辑').click();
  await button('进入 小镇集市').click();
  await page.getByRole('main',{name:'应用中心',exact:true}).waitFor();
  expect(saves).toBe(2);
 }finally{await page.close();}
},30000);

for(const width of [1440,390])it(`shows ordinary page links above the active Office composer at ${width}px`,async()=>{
 const {page}=await open(width,true);
 try{
  await page.evaluate(()=>{(window as any).cloustraPages={show:async(id:string)=>{document.body.dataset.page=id;}};});
  await page.route('**/api/browser/human',route=>route.fulfill({json:{requests:[a,b,native,undefined].map((sessionId,index)=>({
   id:'request-'+index,sessionId,label:'测试页 '+index
  }))}}));
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await townTool(page,'我的办公室');
  await add(page,'模型对比实验');
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  await office.getByRole('button',{name:'打开网页 · 测试页 0',exact:true}).waitFor();
  expect(await page.locator('.workspace-body > .session-pages,.main > .session-pages').count()).toBe(0);
  expect(await office.locator('form .session-pages,.session-pages-trigger').count()).toBe(0);
  const cards=office.locator('.codex-composer-wrap > .session-pages');
  const composer=office.locator('.codex-composer-wrap > form').first();
  await cards.getByText('测试页 0',{exact:true}).waitFor();
  const card=(await cards.boundingBox())!,form=(await composer.boundingBox())!;
  expect(card.y+card.height).toBeLessThanOrEqual(form.y+1);
  expect(card.x).toBeGreaterThanOrEqual(0);expect(card.x+card.width).toBeLessThanOrEqual(width+1);
  await office.locator('.codex-composer-wrap').first().screenshot({path:'.local/town-workspace/page-prompt-'+width+'.png'});
  expect(await page.locator('.session-pages .session-page-prompt').count()).toBe(1);
  expect(await page.getByRole('button',{name:/^关闭提示 · 测试页/}).count()).toBe(1);
  if(width<=760)await office.getByRole('button',{name:'办公室会话列表',exact:true}).click();
  await add(page,'文献整理支线');
  await office.getByRole('button',{name:'打开网页 · 测试页 1',exact:true}).waitFor();
  expect(await page.locator('.session-pages .session-page-prompt').count()).toBe(1);
  expect(await page.getByRole('button',{name:/^关闭提示 · 测试页/}).count()).toBe(1);
  expect(await page.getByRole('button',{name:'打开网页 · 测试页 0',exact:true}).count()).toBe(0);
 }finally{await page.close();}
},30000);

it('keeps the Office, selected session and draft when a legacy login tab also sends return-session',async()=>{
 const {page}=await open(1440,true);
 try{
  await page.addInitScript(()=>{
   const handlers=new Set<(message:unknown)=>void>();
   Object.assign(window,{cloustraWorkspaceBar:{onCommand:(fn:(message:unknown)=>void)=>{handlers.add(fn);return ()=>handlers.delete(fn);}},
    legacyReturn:(sessionId:string)=>handlers.forEach(fn=>fn({kind:'return-session',sessionId}))});
  });
  await page.reload();
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await townTool(page,'我的办公室');await add(page,'模型对比实验');
  const office=page.getByRole('region',{name:'多任务办公室',exact:true});
  const input=office.locator('.codex-composer textarea:visible');
  await input.fill('保留办公室里的草稿');
  const before=page.url();
  await page.evaluate(async id=>{
   Reflect.get(window,'legacyReturn')(id);
   await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
  },a);
  expect(page.url()).toBe(before);
  expect(await office.isVisible()).toBe(true);
  expect(await input.inputValue()).toBe('保留办公室里的草稿');
 }finally{await page.close();}
},30000);

it('renames a native session by right click in the office without switching or losing its name on reload',async()=>{
 const {page,sessions}=await open(1440,true);
 try{
  const renamed=sessions.find(s=>s.nativeThreadId===nativeB)!;
  await page.route('**/api/apps/codex/sessions/*/rename',route=>{
   expect(new URL(route.request().url()).pathname).toBe('/api/apps/codex/sessions/'+nativeB+'/rename');
   const {title}=route.request().postDataJSON();renamed.title=title;if(renamed.summary)renamed.summary.title=title;
   return route.fulfill({json:{threadId:nativeB,title,status:'renamed'}});
  });
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'模型对比实验');await add(page,'文献整理支线');
  const sidebar=page.getByRole('complementary',{name:'办公室会话',exact:true});
  const other=sidebar.getByRole('link',{name:'查看 模型对比实验',exact:true});
  await other.click();
  await sidebar.getByRole('link',{name:'查看 文献整理支线',exact:true}).click({button:'right'});
  await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
  const input=page.getByLabel('会话新名称',{exact:true});
  expect(await input.inputValue()).toBe('文献整理支线');
  await input.fill('  ');expect(await page.getByRole('button',{name:'保存名称'}).isDisabled()).toBe(true);
  await input.fill('  阅读笔记  ');await input.press('Enter');
  const link=sidebar.getByRole('link',{name:'查看 阅读笔记',exact:true});
  await link.waitFor();await input.waitFor({state:'hidden'});
  expect(await other.getAttribute('aria-current')).toBe('page');
  await page.reload();await link.waitFor();
 }finally{await page.close();}
},30000);

it('uses only three color themes without tinting the workspace, changing navigation or writing a layout',async()=>{
 const {page,errors,writes}=await open(1440,true);
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const town=page.locator('.town-workspace');
  const street=town.locator('.street-landscape');
  const radio=(name:string)=>page.getByRole('radio',{name,exact:true});
  await page.setViewportSize({width:1280,height:720});
  const images=new Set<string|null>(),colors=new Set<string>(),positions=new Set<string|null>();
  await street.waitFor();
  await appearanceSettings(page);
  expect(await radio('河湾街道').isChecked()).toBe(true);
  const settings=page.getByRole('dialog',{name:'外观设置',exact:true});
  expect(await settings.getByRole('radio').count()).toBe(3);
  const borders=new Set<string>(),backgrounds=new Set<string>();
  for(const [name,id] of [['河湾街道','river'],['林间小径','forest'],['杏花广场','square']]){
   await radio(name).check();
   expect(await town.getAttribute('data-town-scenery')).toBe(id);
   expect(await page.locator('html').getAttribute('data-interface-theme')).toBe('classic');
   expect(await page.locator('html').getAttribute('data-town-scenery')).toBe(id);
   borders.add(await settings.evaluate(el=>getComputedStyle(el).borderColor));
   backgrounds.add(await town.evaluate(el=>getComputedStyle(el).backgroundColor));
   images.add(await street.getAttribute('href'));
   colors.add(await town.locator('.town-continue').evaluate(el=>getComputedStyle(el).backgroundColor));
   positions.add(await town.locator('.town-building[data-building-id=office]').getAttribute('transform'));
   const entries=town.locator('.town-building-entry');
   expect(await entries.count()).toBe(6);
   expect(await entries.evaluateAll(nodes=>{
    const map=nodes[0].closest('svg')!.getBoundingClientRect();
    const boxes=nodes.map(node=>node.getBoundingClientRect());
    return boxes.every((b,i)=>b.top>=map.top&&b.bottom<=map.bottom&&b.left>=map.left&&b.right<=map.right&&
      boxes.every((a,j)=>i===j||a.right<=b.left||a.left>=b.right||a.top>=b.bottom||a.bottom<=b.top));
   })).toBe(true);
  }
  expect([images.size,colors.size,positions.size,borders.size,backgrounds.size]).toEqual([3,3,3,3,1]);
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  await page.reload();
  await street.waitFor();
  expect(await town.getAttribute('data-town-scenery')).toBe('square');
  await appearanceSettings(page);
  expect(await radio('杏花广场').isChecked()).toBe(true);
  expect(writes.filter(url=>url.includes('town-layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('chooses a host folder for the new room without typing a path',async()=>{
 const {page,errors}=await open(1440,true);
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.route('**/api/workspace/folders?*',route=>{
    const path=new URL(route.request().url()).searchParams.get('path')??'';
    return route.fulfill({json:{path,folders:path?[]:['选定目录'],more:false}});
  });
  await button('稍后设置').click();await button('进入 AI中心').click();
  await button('新建主题房间').click();
  const dialog=page.getByRole('dialog',{name:'新建主题房间'});
  expect(await dialog.getByRole('textbox').count()).toBe(1);
  await dialog.getByRole('textbox').fill('初稿');
  await dialog.getByText('~/Projects/初稿',{exact:true}).waitFor();
  await button('选择文件夹').click();await button('选定目录').click();await button('使用此文件夹').click();
  await dialog.getByRole('textbox').fill('定稿');
  await dialog.getByText('~/选定目录',{exact:true}).waitFor();
  await page.route('**/api/workspace/projects',route=>route.fulfill({status:409,json:{error:'fixture'}}));
  const post=page.waitForRequest(r=>r.url().endsWith('/api/workspace/projects')&&r.method()==='POST');
  await button('创建房间').click();
  expect((await post).postDataJSON()).toMatchObject({path:'~/选定目录',name:'定稿',createDirectory:false});
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each(['shared','resume','history'])('offers exact ZCode desktop opening only with a shared connection (mode=%s)',async(mode)=>{
 const {page,sessions,errors}=await open(1440,true);
 try{
  const record=sessions.find(s=>s.id===zcode)!;
  Object.assign(record,{nativeThreadId:null,desktopLinked:true});
  const requests:unknown[]=[];
  await page.route('**/api/workspace/zcode/native/status',route=>route.fulfill({json:{state:mode==='history'?'unavailable':'ready',desktop:mode,models:[]}}));
  await page.route('**/api/apps/zcode/open',route=>{
   requests.push(route.request().postDataJSON());
   return route.fulfill({json:{opened:true,exactSession:true}});
  });
  await page.reload();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();
  await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  const sidebar=page.locator('.office-session-sidebar:visible');
  const openDesktop=page.getByRole('menuitem',{name:'在 ZCode 中打开',exact:true});
  await sidebar.getByRole('link',{name:'查看 模型对比实验',exact:true}).click({button:'right'});
  expect(await openDesktop.count()).toBe(0);
  await page.keyboard.press('Escape');
  await sidebar.getByRole('link',{name:'查看 ZCode 支线',exact:true}).click({button:'right'});
  if(mode==='shared'){
   await openDesktop.click();
   await expect.poll(()=>requests).toEqual([{sessionId:zcode}]);
  }else{
   expect(await openDesktop.count()).toBe(0);
   expect(requests).toEqual([]);
   await page.keyboard.press('Escape');
  }
  await page.getByRole('menu').waitFor({state:'hidden'});
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([
 ['zcode','ZCode','sess_existing','zcodeSessionId'],
 ['antigravity','Antigravity','d34fc2dd-c3a7-4ca9-b5bd-c908778b2a9c','sourceSessionId']
])('allows linking existing chats but blocks new sessions when %s only has local history',async(agent,label,source,field)=>{
 const {page,errors,sessions}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 try{
  await page.route('**/api/workspace/'+agent+'/native/status',r=>r.fulfill({json:{state:'unavailable',desktop:'history',models:[]}}));
  await page.route('**/api/workspace/projects/*/'+agent,r=>r.fulfill({json:{available:true,sessions:[{id:source,title:'已有记录'}]}}));
  const id='deadda2c-c92a-49c2-a3ac-390fa5fdd0b6';
  await page.route('**/api/workspace/sessions',route=>{
   const created={...sessions[0],id,title:'历史会话',agent,nativeThreadId:null,summary:null};
   sessions.push(created);
   return route.fulfill({json:{session:created,connected:false,note:''}});
  });
  const session={id,title:'历史会话',provider:agent,state:'idle',archived:false,cwd:'/fixture',capabilities:{send:true,read:true,interrupt:false}};
  const detail={session,items:[{id:'managed-1',role:'assistant',kind:'agentMessage',text:'历史回复',timestamp:null}],coverage:'visible',totalItems:1,coverageNote:'',observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+id+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'live',detail}}));
  await page.route('**/api/workspace/sessions/'+id,r=>r.fulfill({json:detail}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const form=page.getByRole('dialog',{name:'新建会话'});
  await form.getByLabel('会话应用').selectOption(agent);
  await form.getByLabel('会话名称').fill('空白会话');
  await form.getByText('可查看已有会话。').waitFor();
  expect(await button('关联会话').isDisabled()).toBe(true);
  const link=form.getByLabel('关联会话');
  await link.waitFor();
  expect(await link.innerText()).not.toContain('新建');
  await link.selectOption(source);
  const post=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
  await button('关联会话').click();
  expect((await post).postDataJSON()).toMatchObject({agent,[field]:source});
  const reply=page.locator('.message.assistant:visible').filter({has:page.getByText('历史回复',{exact:true})});
  await reply.waitFor();
  const composer=page.locator('.codex-composer-wrap:visible');
  await composer.getByLabel('给 '+label+' 发送消息').fill('不可发送');
  expect(await composer.locator('button[type=submit]').isDisabled()).toBe(true);
  expect(await composer.getByRole('button',{name:/安装|连接|打开文件夹/}).count()).toBe(0);
  expect(await reply.locator('.message-heading').innerText()).toContain(label);
  expect(await reply.locator('.session-logo').count()).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it('links an existing Antigravity session from another room into a local GPT room with read-only history and Mspace',async()=>{
 const {page,errors,sessions,writes}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const other='a1182379-29af-46d5-90ad-89e70c913bbb',source='d34fc2dd-c3a7-4ca9-b5bd-c908778b2a9c',id='deadda2c-c92a-49c2-a3ac-390fa5fdd0b6';
 const projects=[{id:project,name:'Decision 实验室',roots:['/fixture'],nativeProjectId:'gpt-import'},{id:other,name:'原项目',roots:['/work/research'],nativeProjectId:null}];
 const chat={...sessions[0],id,agent:'antigravity',desktopLinked:true,projectId:other,title:'原始研究记录',cwd:'/work/research',nativeThreadId:null,summary:null};
 sessions.push(chat);
 const requests:unknown[]=[];
 try{
  await page.route('**/api/workspace/directory**',r=>r.fulfill({json:{projects,sessions,observedAt:'now',sync:{available:true,note:''}}}));
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'unavailable',desktop:'history',models:[]}}));
  await page.route('**/api/workspace/projects/'+project+'/antigravity',r=>r.fulfill({json:{available:true,scope:'all',
   sessions:[{id:source,title:chat.title,projectName:'原项目',folder:'research',workspaceSessionId:id}]}}));
  await page.route('**/api/workspace/sessions',r=>{
   requests.push(r.request().postDataJSON());
   Object.assign(chat,{linkedProjectIds:[project]});
   return r.fulfill({json:{session:chat,connected:false,note:''}});
  });
  const session={id,provider:'antigravity',title:chat.title,cwd:chat.cwd,state:'idle',archived:false,capabilities:{read:true,send:false,interrupt:false}};
  const detail={session,items:[{id:'original',role:'assistant',kind:'agentMessage',text:'原项目历史回复',timestamp:null}],coverage:'visible',totalItems:1,coverageNote:'',observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+id+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
  await page.route('**/api/workspace/sessions/'+id,r=>r.fulfill({json:detail}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const form=page.getByRole('dialog',{name:'新建会话'});
  await form.getByLabel('会话应用').selectOption('antigravity');
  const picker=form.getByLabel('关联会话');
  await picker.selectOption(source);
  expect(await picker.locator('option:checked').innerText()).toContain(chat.title+' · 原项目 · research');
  expect(await form.getByLabel('会话名称').isEditable()).toBe(false);
  expect(await form.getByRole('button',{name:'新建',exact:true}).isDisabled()).toBe(true);
  await button('关联会话').click();
  const history=page.locator('[data-session-history="antigravity:'+id+'"]:visible');
  await history.getByText('原项目历史回复',{exact:true}).waitFor();
  expect(requests).toEqual([{projectId:project,title:chat.title,agent:'antigravity',sourceSessionId:source,requestId:expect.any(String)}]);
  const sidebar=page.locator('.office-session-sidebar:visible');
  expect(await sidebar.getByRole('link',{name:'查看 '+chat.title,exact:true}).count()).toBe(1);
  const composer=page.locator('form.codex-composer:visible');
  const input=composer.getByLabel('给 Antigravity 发送消息',{exact:true});
  expect(await composer.getByRole('combobox').evaluateAll(fields=>fields.map(field=>[field.getAttribute('aria-label'),field.matches(':disabled')]))).toEqual([
   ['模型',true],['思考强度',true],['权限模式',true]
  ]);
  await sidebar.getByRole('link',{name:'查看 '+chat.title,exact:true}).click({button:'right'});
  await page.getByRole('menuitem',{name:'仅在云舱归档',exact:true}).waitFor();
  await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
  await page.getByText('仅更改云舱中的名称。Antigravity 原会话保留原名。',{exact:true}).waitFor();
  await page.getByLabel('会话新名称',{exact:true}).press('Escape');
  await input.fill('只读测试');
  expect(await composer.locator('button[type=submit]').isDisabled()).toBe(true);
  await input.press('Enter');
  await button('打开 Mspace').click();
  await page.getByRole('dialog',{name:/^Magic Space · 原始研究记录/}).waitFor();
  expect(writes.filter(path=>path.endsWith('/messages'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it.each([[true,'flash'],[true,'default'],[true,'gemini-4-neon-xhigh'],[false,'']] as const)('uses the shared Antigravity connection for room creation and model selection (canCreateHere=%s, model=%s)',async(canCreateHere,choice)=>{
 const {page,errors,sessions,reads}=await open(1440,choice==='default'?'workbench':true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const id='deadda2c-c92a-49c2-a3ac-390fa5fdd0b6',title='Antigravity 研究',source='d34fc2dd-c3a7-4ca9-b5bd-c908778b2a9c';
 const neon=choice==='gemini-4-neon-xhigh',initialModel=neon?choice:'pro';
 const models=neon?antigravityModelCatalog:antigravityModelCatalog.slice(0,3);
 let images=true;
 const creations:unknown[]=[];
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,models:models.slice(0,3),antigravityModels:models,antigravityImages:images,antigravityModelIds:neon,antigravityFolderMismatch:neon}}));
  await page.route('**/api/workspace/projects/'+project+'/antigravity',r=>r.fulfill({json:{available:true,scope:'all',canCreateHere,
   sessions:[{id:source,title:'原始研究记录'}]}}));
  const chat={...sessions[0],id,title,agent:'antigravity',nativeThreadId:null,summary:null};
  await page.route('**/api/workspace/sessions',r=>{
   creations.push(r.request().postDataJSON());
   sessions.push(chat);
   return r.fulfill({json:{session:chat,connected:true,note:''}});
  });
  const session={id,provider:'antigravity',cwd:chat.cwd,title,state:'idle',archived:false,capabilities:{read:true,send:true,interrupt:false}};
  const detail={session,antigravityModel:initialModel,items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'};
  const steerTarget='a'.repeat(64);
  await page.route('**/api/workspace/sessions/'+id+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:session.state,detail}}));
  await page.route('**/api/workspace/sessions/'+id,r=>r.fulfill({json:detail}));
  const endpoint='/api/apps/codex/sessions/'+id;
  const receipts:import('../src/shared/codex-sync').CodexDelivery[]=[];
  await page.route('**'+endpoint+'/deliveries*',r=>r.fulfill({json:receipts}));
  await page.route('**'+endpoint+'/messages',async r=>{
   const {requestId,text,model,steerTarget:target}=r.request().postDataJSON(),now=new Date().toISOString();
   if(neon){
    await pending;
    session.state='running';
    Object.assign(session.capabilities,{send:false,steerTarget});
   }
   receipts.push({id:requestId,threadId:id,requestId,text,model,steerTarget:target,status:'accepted',turnId:requestId,createdAt:now,updatedAt:now,error:null});
   return r.fulfill({status:202,json:receipts.at(-1)});
  });
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  const english=choice==='default';
  if(english){
   await page.evaluate(()=>{
    localStorage.setItem('cloustra:language','en');
    window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
   });
   await page.locator('html[lang="en"]').waitFor();
  }
  await button(english?'New room chat':'新建房间会话').click();
  const form=page.getByRole('dialog',{name:english?'New chat':'新建会话'});
  await form.getByLabel(english?'App':'会话应用',{exact:true}).selectOption('antigravity');
  await form.getByLabel(english?'Chat name':'会话名称').fill(title);
  const settings=form.locator('.session-creation-settings');
  if(!canCreateHere){
   await form.getByText('此房间与 Antigravity 的授权文件夹不一致。',{exact:true}).waitFor();
   expect(await settings.count()).toBe(0);
   expect(await button('创建会话').isDisabled()).toBe(true);
   await button('关联已有会话').click();
   await form.getByLabel('关联会话').selectOption(source);
   expect(await button('关联会话').isEnabled()).toBe(true);
   expect(creations).toEqual([]);
   expect(errors).toEqual([]);
   return;
  }
  const effort=(scope:typeof settings)=>scope.getByLabel(english?'Reasoning effort':'思考强度',{exact:true});
  const checkPermissions=async(scope:typeof settings)=>{
   const permissions=scope.getByRole('combobox',{name:english?'Permissions':'权限模式',exact:true});
   const info=scope.locator('.antigravity-permissions');
   const inherited=await permissions.locator('option:checked').textContent();
   for(const [value,label] of [['request-review','Request Review'],['auto','Auto'],['turbo','Turbo'],['native','']] as const){
    if(english&&label)expect(await permissions.locator(`option[value="${value}"]`).textContent()).toContain(label);
    await permissions.selectOption(value);
    await info.waitFor();
    if(value==='native')await info.getByText(english?/shield/i:/盾牌/).waitFor();
    else{
     expect(await info.locator('strong').innerText()).toContain(label);
     expect(await info.innerText()).toContain(english?'Permissions are unchanged':'权限尚未更改');
    }
    if(english)expect(await info.innerText()).not.toMatch(/[一-鿿]/);
    await info.getByRole('button',{name:english?'Open Antigravity':'打开 Antigravity',exact:true}).waitFor();
    // The fixture reports no native switching capability. Opening instructions
    // must neither grant a permission nor display it as the current mode.
    expect(await permissions.inputValue()).toBe('');
    expect(await permissions.locator('option:checked').textContent()).toBe(inherited);
    await info.getByRole('button',{name:english?'Close':'关闭',exact:true}).click();
    await info.waitFor({state:'hidden'});
   }
   expect(reads.filter(path=>path.includes('/api/host/antigravity-'))).toEqual([]);
  };
  const checkFixedEffort=async(scope:typeof settings)=>{
   expect(await effort(scope).isDisabled()).toBe(true);
   expect(await effort(scope).locator('option:checked').textContent()).toBe(english?'Not adjustable':'不可调整');
  };
  const model=settings.getByLabel(english?'Model':'模型',{exact:true});
  const family=neon?'gemini-4-neon':'pro';
  await model.selectOption(family);
  if(neon){
   expect(await model.locator('option:checked').textContent()).toBe('Gemini Neon');
   expect(await effort(settings).inputValue()).toBe('high');
   await effort(settings).selectOption('xhigh');
   expect(await effort(settings).locator('option:checked').textContent()).toBe('极高');
   await model.selectOption('gemini-helium');
   expect(await effort(settings).inputValue()).toBe('xhigh');
   await model.selectOption(family);
  }else{
   expect(await model.locator('option').allTextContents()).toEqual([english?'Host default':'主机默认','Flash Lite','Flash','Pro']);
   await checkFixedEffort(settings);
  }
  await checkPermissions(settings);
  expect(creations).toEqual([]);
  await button(english?'Create chat':'创建会话').click();
  const composer=page.locator('form.codex-composer:visible');
  const input=composer.getByLabel(english?'Message Antigravity':'给 Antigravity 发送消息',{exact:true});
  const selected=composer.getByLabel(english?'Model':'模型',{exact:true});
  await input.waitFor();
  await selected.waitFor();
  await expect.poll(()=>selected.inputValue()).toBe(family);
  expect(creations).toEqual([{projectId:project,title,agent:'antigravity',model:initialModel,requestId:expect.any(String)}]);
  if(neon){
   expect(await effort(composer).inputValue()).toBe('xhigh');
   await page.reload();
   await selected.waitFor();
   await expect.poll(()=>selected.inputValue()).toBe(family);
   expect(await effort(composer).inputValue()).toBe('xhigh');
   await selected.selectOption('gemini-helium');
   expect(await effort(composer).inputValue()).toBe('xhigh');
   await selected.selectOption('gemini-4-carbon');
   expect(await effort(composer).inputValue()).toBe('medium');
   await selected.selectOption(family);
   expect(await effort(composer).inputValue()).toBe('medium');
  }else{
   await selected.selectOption(choice==='default'?'':choice);
   if(choice==='default'){
    expect(await effort(composer).isDisabled()).toBe(true);
    expect(await effort(composer).locator('option:checked').textContent()).toBe(english?'Select a model':'先选择模型');
   }else await checkFixedEffort(composer);
  }
  expect(await composer.getByLabel(english?'Paste image':'粘贴图片',{exact:true}).isEnabled()).toBe(true);
  await checkPermissions(composer);
  if(neon){
   const grants:unknown[]=[];
   await page.route('**/api/host/antigravity-read-request',route=>{
    grants.push(route.request().postDataJSON());
    return route.fulfill({json:{requested:true,changed:true}});
   });
   const permissions=composer.getByRole('combobox',{name:'权限模式',exact:true});
   await permissions.selectOption('read');
   const panel=composer.locator('.antigravity-permissions');
   await panel.getByText(/项目文件夹和当前连接的文件夹不同/).waitFor();
   await panel.getByText('read_file(*)',{exact:true}).waitFor();
   expect(grants).toHaveLength(0);
   await panel.getByRole('button',{name:'为新会话申请跨文件夹读取'}).click();
   await panel.getByText(/已提交读取申请/).waitFor();
   expect(grants).toEqual([{request:'read-all-files'}]);
   await panel.getByRole('button',{name:'关闭',exact:true}).click();
   expect(await permissions.inputValue()).toBe('');
   expect(receipts).toHaveLength(0);
  }
  const question=english?'What is Cloustra Mspace?':neon?'你不知道云舱的Mspace?':'你现在知道云舱了没';
  await input.fill(question);
  if(english){
   const paste=composer.getByRole('button',{name:'Paste image',exact:true}),send=composer.getByRole('button',{name:'Send to Antigravity',exact:true});
   await page.route('**/api/upload-transfers',r=>r.fulfill({status:404,json:{error:'unavailable'}}));
   await page.route('**/api/codex-images*',r=>r.fulfill({json:{id:a,name:'test.png',size:68,mimeType:'image/png',url:'/api/attachments/'+a}}));
   const choosing=page.waitForEvent('filechooser');
   await composer.getByRole('button',{name:'Add image or file',exact:true}).click();
   await button('Choose from this device').click();
   await (await choosing).setFiles({name:'test.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=','base64')});
   await composer.locator('.codex-draft-image.ready').waitFor();
   expect(await composer.locator('p.town-muted:visible').count()).toBe(0);
   await expect.poll(()=>send.isEnabled()).toBe(true);
   images=false;
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   await expect.poll(()=>paste.isDisabled()).toBe(true);
   expect(await send.isDisabled()).toBe(true);
   await input.press('Enter');
   await composer.getByText('Update Cloustra on the host to send images.',{exact:true}).waitFor();
   await composer.getByRole('button',{name:'Remove image test.png'}).click();
   expect(await send.isEnabled()).toBe(true);
  }
  expect(await input.inputValue()).toBe(question);
  expect(await composer.getByRole('checkbox').count()).toBe(0);
  expect(await composer.locator('p.town-muted:visible').count()).toBe(0);
  expect(await composer.getByText(english?'Preview info':'预览说明',{exact:true}).count()).toBe(0);
  expect(await composer.getByRole('button',{name:english?'Add Cloustra product info':'添加云舱产品说明',exact:true}).count()).toBe(0);
  expect(receipts).toHaveLength(0);
  const sent=page.waitForRequest(r=>r.url().endsWith('/messages')&&r.method()==='POST');
  await composer.locator('button[type=submit]').click();
  const request=await sent;
  expect(new URL(request.url()).pathname).toBe(endpoint+'/messages');
  expect(request.postDataJSON()).toEqual({agent:'antigravity',model:neon?'gemini-4-neon-medium':choice,
   text:question,requestId:expect.any(String)});
  const bubble=page.locator('[data-session-history="antigravity:'+id+'"]:visible .message.user').filter({hasText:question});
  await bubble.waitFor();
  if(neon){
   expect(await input.inputValue()).toBe('');
   expect(receipts).toHaveLength(0);
   await input.fill('另一条草稿');
   release();
   expect((await request.response())?.status()).toBe(202);
  }
  await expect.poll(()=>receipts.length).toBe(1);
  await expect.poll(()=>bubble.count()).toBe(1);
  expect(await input.inputValue()).toBe(neon?'另一条草稿':'');
  if(neon){
   const follow=composer.getByRole('button',{name:'追问当前任务'});
   await expect.poll(()=>follow.isEnabled(),{timeout:8000}).toBe(true);
   expect(await input.getAttribute('placeholder')).toBeNull();
   await selected.selectOption('gemini-helium');
   await effort(composer).selectOption('low');
   expect(await composer.locator('.composer-setting-group select:disabled').count()).toBe(0);
   const next=page.waitForRequest(r=>r.url().endsWith('/messages')&&r.method()==='POST');
   await input.fill('我们电脑上的');
   await input.press('Enter');
   const followUp=await next;
   expect(new URL(followUp.url()).pathname).toBe(endpoint+'/messages');
   expect(followUp.postDataJSON()).toEqual({agent:'antigravity',text:'我们电脑上的',requestId:expect.any(String),steerTarget});
   expect(followUp.postDataJSON().requestId).not.toBe(request.postDataJSON().requestId);
   expect((await followUp.response())?.status()).toBe(202);
   await expect.poll(()=>receipts.length).toBe(2);
   expect(receipts[0].status).toBe('accepted');
   await page.locator('[data-session-history="antigravity:'+id+'"]:visible .message.user').filter({hasText:'我们电脑上的'}).waitFor();
   expect(await selected.inputValue()).toBe('gemini-helium');
   expect(await effort(composer).inputValue()).toBe('low');
   expect(await input.inputValue()).toBe('');
   await input.fill('再补充');
   expect(await follow.isDisabled()).toBe(true);
  }
  expect(errors).toEqual([]);
 }finally{release();await page.context().close();}
},30000);

it('remembers the Antigravity model and effort per host and linked session for the next ordinary turn',async()=>{
 const {page,errors,sessions}=await open(1440,'tabs',false,false,false,{deferOpen:true});
 const hosts=[a,b].map(id=>({id,name:'Host '+id,url:origin+'/computers/'+id+'/',platform:'darwin',online:true}));
 const id=crypto.randomUUID(),other=crypto.randomUUID();
 try{
  await page.route('**/api/account/session',r=>r.fulfill({json:{account:{id:project,email:'user@example.test'},
   session:{id:native},csrfToken:'fixture',hostId:new URL(r.request().url()).pathname.split('/')[2],hosts}}));
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,
   models:antigravityModelCatalog.slice(0,3),antigravityModelIds:true,antigravityModels:antigravityModelCatalog}}));
  for(const sessionId of [id,other]){
   const chat={...sessions[0],id:sessionId,title:'Linked '+sessionId,agent:'antigravity',nativeThreadId:null,desktopLinked:true,summary:null};
   sessions.push(chat);
   // A linked conversation no longer returns the creation draft's model.
   const session={id:sessionId,title:chat.title,provider:'antigravity',cwd:chat.cwd,state:'idle',archived:false,
    capabilities:{read:true,send:true,interrupt:false}};
   const detail={session,items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'};
   await page.route('**/api/workspace/sessions/'+sessionId+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
   await page.route('**/api/workspace/sessions/'+sessionId,r=>r.fulfill({json:detail}));
  }
  const endpoint='/computers/'+a+'/api/apps/codex/sessions/'+id+'/messages';
  await page.route('**'+endpoint,r=>{
   const body=r.request().postDataJSON(),now=new Date().toISOString();
   return r.fulfill({status:200,json:{...body,id:body.requestId,threadId:id,status:'completed',turnId:body.requestId,createdAt:now,updatedAt:now,error:null}});
  });
  const composer=page.locator('form.codex-composer:visible');
  const model=composer.getByLabel('模型',{exact:true}),effort=composer.getByLabel('思考强度',{exact:true});
  const enter=async(host:number,sessionId:string)=>{
   await page.goto(hosts[host].url+'?app=codex&workspaceSession='+sessionId);
   await page.locator('[data-session-history="antigravity:'+sessionId+'"]:visible').waitFor();
   await expect.poll(()=>model.isEnabled()).toBe(true);
  };
  await enter(0,id);
  await model.selectOption('gemini-4-neon');
  await effort.selectOption('xhigh');
  await page.reload();
  await page.locator('[data-session-history="antigravity:'+id+'"]:visible').waitFor();
  await expect.poll(()=>model.inputValue(),{timeout:8000}).toBe('gemini-4-neon');
  expect(await effort.inputValue()).toBe('xhigh');
  await enter(0,other);
  expect(await model.inputValue()).toBe('');
  await model.selectOption('flash');
  await enter(1,id);
  expect(await model.inputValue()).toBe('');
  await model.selectOption('pro');
  await enter(0,id);
  expect(await model.inputValue()).toBe('gemini-4-neon');
  expect(await effort.inputValue()).toBe('xhigh');
  const input=composer.getByLabel('给 Antigravity 发送消息',{exact:true});
  await input.fill('继续原会话');
  const send=page.waitForRequest(r=>r.url().endsWith('/messages')&&r.method()==='POST');
  await input.press('Enter');
  const request=await send;
  expect(new URL(request.url()).pathname).toBe(endpoint);
  expect(request.postDataJSON()).toEqual({agent:'antigravity',model:'gemini-4-neon-xhigh',text:'继续原会话',requestId:expect.any(String)});
  expect((await request.response())?.status()).toBe(200);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},35000);

it('keeps the phone Antigravity toolbar and sends an image follow-up only to the verified running turn',async()=>{
 const {page,sessions,errors}=await open(390,true,false,false,false,{hasTouch:true});
 try{
  const id=crypto.randomUUID(),title='Research',steerTarget='a'.repeat(64),imageId=crypto.randomUUID();
  sessions.push({...sessions[0],id,title,agent:'antigravity',nativeThreadId:null,summary:null});
  const session={id,title,provider:'antigravity',cwd:'/fixture',state:'running',archived:false,capabilities:{read:true,send:false,interrupt:false,steerTarget}};
  const detail={session,antigravityModel:'gemini-4-neon-high',items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'};
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,models:antigravityModelCatalog,antigravityImages:true}}));
  await page.route('**/api/workspace/sessions/'+id+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
  await page.route('**/api/workspace/sessions/'+id,r=>r.fulfill({json:detail}));
  await page.route('**/api/upload-transfers',r=>r.fulfill({status:404,json:{error:'unavailable'}}));
  await page.route('**/api/codex-images*',r=>r.fulfill({json:{id:imageId,name:'test.png',size:68,mimeType:'image/png',url:'/api/attachments/'+imageId}}));
  const endpoint='/api/apps/codex/sessions/'+id+'/messages';
  await page.route('**'+endpoint,r=>{
   const body=r.request().postDataJSON(),now=new Date().toISOString();
   return r.fulfill({status:202,json:{...body,id:body.requestId,threadId:id,status:'accepted',turnId:body.requestId,createdAt:now,updatedAt:now,error:null}});
  });
  await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  await page.goto(origin+'/?workspaceTab=chats');
  await page.locator('.android-list-row').filter({hasText:title}).tap();
  const composer=page.locator('form.codex-composer:visible'),input=composer.getByLabel('Message Antigravity',{exact:true});
  const send=composer.getByRole('button',{name:'Follow up on the current task',exact:true});
  const text='Check the image';
  await send.waitFor();
  expect(await input.getAttribute('placeholder')).toBeNull();
  await input.fill(text);
  await composer.getByRole('button',{name:'More input functions',exact:true}).tap();
  expect(await composer.getByRole('button',{name:'Paste image',exact:true}).isEnabled()).toBe(true);
  for(const width of [390,320]){
   await page.setViewportSize({width,height:844});
   expect(await composer.evaluate(el=>el.scrollWidth<=el.clientWidth+2)).toBe(true);
   expect(await composer.locator('.composer-setting-group select:enabled').evaluateAll(items=>items.map(el=>el.clientWidth))).toEqual([44,44,44]);
  }
  for(const label of ['Model','Reasoning effort']){
   const hint=composer.getByLabel(label,{exact:true}).locator('option[value="next-turn"]');
   expect(await hint.textContent()).toBe('Applies to the next task');
   expect(await hint.getAttribute('disabled')).not.toBeNull();
  }
  await composer.getByLabel('Model',{exact:true}).selectOption('gemini-4-carbon');
  await composer.getByLabel('Reasoning effort',{exact:true}).selectOption('low');
  const choosing=page.waitForEvent('filechooser');
  await composer.getByRole('button',{name:'Add image or file',exact:true}).tap();
  await page.getByRole('button',{name:'Choose from this device',exact:true}).tap();
  await (await choosing).setFiles({name:'test.png',mimeType:'image/png',
   buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=','base64')});
  await composer.locator('.codex-draft-image.ready').waitFor();
  expect(await composer.locator('p.town-muted:visible').count()).toBe(0);
  const sent=page.waitForRequest(r=>r.url().endsWith(endpoint));
  await send.tap();
  expect((await sent).postDataJSON()).toEqual({agent:'antigravity',steerTarget,text,attachmentIds:[imageId],requestId:expect.any(String)});
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it.each(['shared','resume','resume-create'])('creates a ZCode session in a room and reuses its identity and composer in the office (%s)',async mode=>{
 const {page,errors,sessions}=await open(1440,true);
 const id='ded46022-b0c7-46f8-8f63-cb2b47e99291',title='ZCode 房间笔记';
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 let rejectFirst!:()=>void,acceptRetry!:()=>void;
 const firstResponse=new Promise<void>(resolve=>{rejectFirst=resolve;});
 const retryResponse=new Promise<void>(resolve=>{acceptRetry=resolve;});
 try{
  let connected=true;
  const linkOnly=mode==='resume';
  const ready=mode==='shared'?{state:'ready',desktop:'shared',model:'z/m',models:[{id:'z/m',name:'Model A'}]}:
   {state:'ready',desktop:'resume',models:[],...(linkOnly?{}:{canCreate:true})};
  const launches:string[]=[];
  await page.route('**/api/apps/zcode/**',r=>{launches.push(r.request().url());return r.abort();});
  await page.route('**/api/workspace/zcode/native/status',route=>route.fulfill({json:connected?ready:{state:'ready',desktop:'authorization',models:[]}}));
  await page.route('**/api/workspace/projects/*/zcode',route=>route.fulfill({json:{available:true,sessions:[{id:'sess_existing',title:'已有记录'}]}}));
  await page.route('**/api/workspace/sessions',route=>{
    const created={...sessions[0],id,title,agent:'zcode',nativeThreadId:null,summary:null,desktopLinked:linkOnly};
    sessions.push(created);
    return route.fulfill({json:{session:created,connected:true,note:''}});
  });
  const detail={desktopIndex:linkOnly?'indexed':undefined,session:{id,provider:'zcode',cwd:'/fixture/zcode-work',title,state:'idle',capabilities:{read:true,send:true,interrupt:false}},items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+id+'/sync**',route=>route.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
  await page.route('**/api/workspace/sessions/'+id,route=>route.fulfill({json:detail}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const form=page.getByRole('dialog',{name:'新建会话'});
  await form.getByLabel('会话应用').selectOption('zcode');
  await form.getByLabel('会话名称').fill(title);
  await form.getByRole('button',{name:'关联已有会话',exact:true}).waitFor();
  expect(await form.getByRole('button',{name:/打开|连接|安装/}).count()).toBe(0);
  if(linkOnly){
   expect(await form.getByLabel('关联会话').innerText()).not.toContain('新建');
   expect(await form.getByRole('button',{name:'关联会话'}).isDisabled()).toBe(true);
  }else{
   expect(await form.getByLabel('关联会话').count()).toBe(0);
   if(mode==='resume-create')await form.getByText('发送第一条消息后，会话会保存到 ZCode。',{exact:true}).waitFor();
   await button('关联已有会话').click();
   expect(await button('关联会话').isDisabled()).toBe(true);
  }
  await form.getByLabel('会话名称').fill('');
  await form.getByLabel('关联会话').selectOption('sess_existing');
  expect(await form.getByLabel('会话名称').inputValue()).toBe('已有记录');
  if(!linkOnly)await form.getByRole('button',{name:'新建',exact:true}).click();
  await form.getByLabel('会话名称').fill(title);
  const settings=form.locator('.session-creation-settings');
  if(linkOnly)expect(await settings.count()).toBe(0);
  else{
   await settings.getByLabel('模型',{exact:true}).waitFor();
   expect(await settings.getByLabel('思考强度',{exact:true}).isDisabled()).toBe(true);
   expect(await settings.getByLabel('权限模式',{exact:true}).isEnabled()).toBe(mode==='resume-create');
  }
  const post=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
  await button(linkOnly?'关联会话':'创建会话').click();
  expect((await post).postDataJSON()).toEqual({projectId:project,title,agent:'zcode',requestId:expect.any(String),...(linkOnly?{zcodeSessionId:'sess_existing'}:{})});
  const composer=page.getByLabel('给 ZCode 发送消息');
  await composer.fill('草稿');
  expect(await composer.locator('xpath=ancestor::form').evaluate(el=>el.classList.contains('codex-composer'))).toBe(true);
  await page.locator('.codex-composer:visible input[type=file]').first().waitFor({state:'attached'});
  if(linkOnly){
   await openWorkspaceSearch(page);
   const finder=page.getByRole('dialog',{name:'找功能',exact:true});
   await finder.getByRole('button',{name:'会话设置',exact:true}).click();
   const pane=page.getByRole('dialog',{name:/^会话设置 · /});
   await pane.getByText('会话详情',{exact:true}).click();
   await pane.getByText('ZCode 桌面版已收录',{exact:true}).waitFor();
   await pane.getByText('/fixture/zcode-work',{exact:true}).waitFor();
   expect(await pane.getByText(/Codex 账户|Codex 原会话/).count()).toBe(0);
   await button('关闭会话设置').click();
  }
  await button('打开云舱城镇').click();
  await button('我的办公室').click();
  await add(page,title);
  await composer.waitFor();
  expect(await composer.inputValue()).toBe('草稿');
  await button('打开 Mspace').click();
  await page.getByRole('dialog',{name:/^Magic Space · ZCode 房间笔记/}).waitFor();
  await button('关闭 Magic Space').click();
  const selectModel=page.locator('.office-session-page form.codex-composer:visible select[aria-label="模型"]');
  if(mode==='shared')await selectModel.selectOption('z/m');
  else{
   await page.getByText(linkOnly?'继续原会话。请勿同时在 ZCode 中发送消息。':'发送第一条消息后，会话会保存到 ZCode。',{exact:true}).first().waitFor();
   // A host with no model catalog still supports sending with its own settings.
   expect(await selectModel.isDisabled()).toBe(true);
   expect(await page.locator('.office-session-page form.codex-composer:visible').getByLabel('思考强度',{exact:true}).isDisabled()).toBe(true);
  }
  let attempts=0,original='';
  let receipts:import('../src/shared/codex-sync').CodexDelivery[]=[];
  await page.route('**/api/apps/codex/sessions/'+id+'/deliveries*',route=>route.fulfill({json:receipts}));
  await page.route('**/api/apps/codex/sessions/'+id+'/messages',async route=>{
    const {requestId,text,model}=route.request().postDataJSON(),now=new Date().toISOString();
    const record={id:requestId,threadId:id,requestId,text,model,createdAt:now,updatedAt:now,error:null};
    if(!attempts++){
      await firstResponse;
      connected=false;original=requestId;receipts=[{...record,status:'failed',turnId:null}];
      return route.fulfill({status:409,json:{error:'ZCode 未连接。'}});
    }
    await retryResponse;
    detail.session.state='running';detail.session.capabilities.interrupt=true;
    receipts=[{...record,status:'accepted',turnId:requestId}];
    return route.fulfill({status:202,json:receipts[0]});
  });
  await page.route('**/api/workspace/sessions/'+id+'/zcode/stop',route=>{
    detail.session.state='idle';detail.session.capabilities.interrupt=false;return route.fulfill({json:{accepted:true}});
  });
  const history=page.locator('[data-session-history="zcode:'+id+'"]:visible');
  const wrap=page.locator('.office-session-page .codex-composer-wrap:visible');
  const rows=history.locator('.message.user .message-bubble').filter({hasText:'草稿'});
  // Even a transient processing indicator must follow the outgoing bubble.
  const order=await history.evaluateHandle(root=>{
   let valid=true;
   const observer=new MutationObserver(()=>{
    const activity=root.querySelector('.native-activity-status'),bubble=root.querySelector('.message.user .message-bubble');
    if(activity&&(!bubble||!(bubble.compareDocumentPosition(activity)&Node.DOCUMENT_POSITION_FOLLOWING)))valid=false;
   });
   observer.observe(root,{childList:true,subtree:true});
   return ()=>{observer.disconnect();return valid;};
  });
  const checkPreview=async()=>{
   await expect.poll(()=>composer.inputValue(),{timeout:1800}).toBe('');
   await expect.poll(()=>rows.count(),{timeout:1800}).toBe(1);
   await rows.waitFor();
   expect(await page.getByText(/发送第一条消息后，会话会保存到 ZCode。|继续原会话。请勿同时在 ZCode 中发送消息。/).filter({visible:true}).count()).toBe(0);
   expect(await history.locator('.native-activity-status').count()).toBe(0);
  };
  await composer.press('Enter');
  await expect.poll(()=>attempts).toBe(1);
  await checkPreview();
  rejectFirst();
  await history.getByText('未发送',{exact:true}).waitFor();
  await history.getByText(/^(请在功能状态中重新连接 ZCode。|ZCode 未连接。)$/).first().waitFor();
  expect(await rows.count()).toBeLessThanOrEqual(1);
  expect(attempts).toBe(1);
  expect(await wrap.locator('.send-status-detail,.session-delivery-feedback,.native-activity-status').count()).toBe(0);
  expect(await wrap.innerText()).not.toMatch(/未发送|草稿已保留|ZCode 未连接/);
  await page.getByText('请在功能状态中重新连接 ZCode。',{exact:true}).first().waitFor();
  expect(await page.locator('.codex-composer-wrap:visible').getByRole('button',{name:/连接|安装/}).count()).toBe(0);
  expect(await composer.inputValue()).toBe('草稿');
  connected=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  if(mode==='shared')await selectModel.selectOption('');
  await button('发送记录').click();
  const sent=page.waitForRequest(r=>r.url().endsWith('/api/apps/codex/sessions/'+id+'/messages'));
  await button('重试发送').click();
  const message=(await sent).postDataJSON();
  expect(message).toMatchObject({agent:'zcode',text:'草稿',requestId:original});
  expect(message.model).toBe(mode==='shared'?'z/m':undefined);
  expect(message.zcodeSettings).toBeUndefined();
  await button('关闭发送记录').click();
  await expect.poll(()=>attempts).toBe(2);
  await checkPreview();
  const next='下一条还在写';
  await composer.fill(next);
  await composer.press('Enter');
  expect(await composer.inputValue()).toBe(next);
  expect(attempts).toBe(2);
  acceptRetry();
  const stop=page.locator('.office-session-page form.codex-composer:visible').getByRole('button',{name:'停止任务'});
  await stop.waitFor();
  await history.locator(':scope > .native-activity-status .native-activity-label').getByText('ZCode 正在处理',{exact:true}).waitFor();
  expect(await history.locator('.session-delivery-feedback').count()).toBe(0);
  expect(await wrap.locator('.native-activity-status').count()).toBe(0);
  expect(await order.evaluate(check=>check())).toBe(true);
  // The accepted preview stays visible until the native history catches up.
  expect(await rows.count()).toBe(1);
  expect(await composer.inputValue()).toBe(next);
  // Preserve both genuine sends even when legacy history lacks a request ID.
  const row={role:'user',kind:'userMessage',text:'草稿',timestamp:new Date().toISOString()};
  Object.assign(detail,{items:[{...row,id:'u1'},{...row,id:'u2',...(mode==='resume-create'?{clientRequestId:original}:{})},{id:'a1',role:'assistant',kind:'agentMessage',text:'来自原会话的回复',timestamp:row.timestamp}],totalItems:3});
  await expect.poll(()=>rows.count(),{timeout:4000}).toBe(2);
  expect(await rows.evaluateAll(nodes=>nodes.map(node=>node.closest('[data-session-item-key]')?.getAttribute('data-session-item-key')))).toEqual([':u1',':u2']);
  const reply=history.locator('.uw-history .session-history .message.assistant');
  await reply.getByText('来自原会话的回复',{exact:true}).waitFor();
  expect(await reply.locator('.message-heading').innerText()).toContain('ZCode');
  expect(await reply.locator('.session-logo').count()).toBe(0);
  expect(await history.innerText()).not.toContain('请勿同时在 ZCode 中发送消息');
  await stop.click();
  await stop.waitFor({state:'hidden'});
  await history.locator(':scope > .native-activity-status').waitFor({state:'hidden'});
  expect(await rows.count()).toBe(2);
  expect(attempts).toBe(2);
  expect(launches).toEqual([]);
  expect(await composer.inputValue()).toBe(next);
  expect(errors).toEqual([]);
 }finally{rejectFirst();acceptRetry();await page.close();}
},35000);

it.each([1440,390])('sends native ZCode composer settings on the original session at %ipx',async width=>{
 const phone=width===390;
 const {page,sessions,errors}=await open(width,true,false,false,false,{hasTouch:phone});
 try{
  const record=sessions.find(s=>s.id===zcode)!;
  Object.assign(record,{nativeThreadId:null,desktopLinked:true});
  const models=[
   {id:'z/one',name:'One',reasoningLevels:['low','high'],defaultReasoningLevel:'low'},
   {id:'z/two',name:'Two'}
  ];
  const session={id:zcode,provider:'zcode',cwd:record.cwd,title:record.title,state:'idle',archived:false,capabilities:{read:true,send:true,interrupt:false}};
  const detail={session,...(phone?{zcodeAccess:'read-only',zcodeModel:{model:'z/one',reasoningLevel:'high'}}:{}),items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'};
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',models:[]}}));
  await page.route('**/api/workspace/projects/'+project+'/zcode/models',r=>r.fulfill({json:{models}}));
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'live',detail}}));
  await page.route('**/api/workspace/sessions/'+zcode,r=>r.fulfill({json:detail}));
  const endpoint='/api/apps/codex/sessions/'+zcode;
  const receipts:import('../src/shared/codex-sync').CodexDelivery[]=[];
  await page.route('**'+endpoint+'/deliveries*',r=>r.fulfill({json:receipts}));
  await page.route('**'+endpoint+'/messages',r=>{
   const {requestId,text,zcodeSettings}=r.request().postDataJSON(),now=new Date().toISOString();
   receipts.push({id:requestId,threadId:zcode,requestId,text,zcodeSettings,status:'accepted',turnId:requestId,createdAt:now,updatedAt:now,error:null});
   return r.fulfill({status:202,json:receipts[0]});
  });
  if(phone){
   await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
   await page.goto(origin+'/?workspaceTab=chats');
   await page.locator('.android-list-row').filter({hasText:record.title}).tap();
  }else{
   await page.reload();
   const button=(name:string)=>page.getByRole('button',{name,exact:true});
   await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
   await page.locator('.office-session-sidebar:visible').getByRole('link',{name:'查看 '+record.title,exact:true}).click();
  }
  const composer=page.locator('form.codex-composer:visible');
  const input=composer.getByLabel(phone?'Message ZCode':'给 ZCode 发送消息',{exact:true});
  await input.fill('Check this session');
  const settings=composer.locator('.composer-setting-group');
  const model=settings.getByLabel(phone?'Model':'模型',{exact:true});
  const effort=settings.getByLabel(phone?'Reasoning effort':'思考强度',{exact:true});
  const access=settings.getByLabel(phone?'Permissions':'权限模式',{exact:true});
  await expect.poll(()=>model.isEnabled()).toBe(true);
  expect(await settings.locator('label.composer-setting svg').count()).toBe(3);
  expect(await composer.evaluate(el=>el.scrollWidth<=el.clientWidth+2)).toBe(true);
  expect(await effort.isDisabled()).toBe(!phone);
  if(phone){
   expect(await model.inputValue()).toBe('z/one');
   expect(await effort.inputValue()).toBe('high');
   expect(await settings.evaluate(el=>Array.from(el.querySelectorAll('option'),o=>o.textContent).join(' '))).not.toMatch(/[一-鿿]/);
  }
  expect(await access.inputValue()).toBe(phone?'read-only':'default');
  if(!phone)await access.selectOption('read-only');
  await model.selectOption('z/one');
  await effort.selectOption('high');
  await model.selectOption('z/two');
  expect(await effort.isDisabled()).toBe(true);
  expect(await effort.locator('option[value="high"]').count()).toBe(0);
  await model.selectOption('z/one');
  expect(await effort.inputValue()).not.toBe('high');
  await effort.selectOption('high');
  expect(await access.inputValue()).toBe('read-only');
  const sent=page.waitForRequest(r=>r.url().endsWith('/messages')&&r.method()==='POST');
  await composer.locator('button[type=submit]').click();
  const request=await sent;
  expect(new URL(request.url()).pathname).toBe(endpoint+'/messages');
  expect(request.postDataJSON()).toEqual({agent:'zcode',requestId:expect.any(String),text:'Check this session',
   zcodeSettings:{model:'z/one',reasoningLevel:'high',access:'read-only'}});
  await page.locator('[data-session-history="zcode:'+zcode+'"]:visible .message.user').getByText('Check this session',{exact:true}).waitFor();
  expect(await input.inputValue()).toBe('');
  expect(receipts).toHaveLength(1);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it.each(['shared','resume'])('opens the shared English composer, live history and Mspace for a managed phone session (%s)',async mode=>{
 const {page,sessions,errors}=await open(390,true,false,false,false,{hasTouch:true});
 try{
  const record=sessions.find(s=>s.id===zcode)!;
  Object.assign(record,{nativeThreadId:null,desktopLinked:true});
  await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  const ready={state:'ready',model:'p/m',models:[{id:'p/m',name:'Model'}]};
  let connected=false;
  let writable=false;
  await page.route('**/api/workspace/zcode/native/status',async r=>{
    if(connected){
      // Allow an immediate foreground history refresh to return the stale
      // read-only snapshot before the provider is connected.
      await new Promise(resolve=>setTimeout(resolve,150));
      writable=true;
    }
    return r.fulfill({json:writable?mode==='shared'?{...ready,desktop:'shared'}:{state:'ready',desktop:'resume',models:[]}:ready});
  });
  const now=new Date().toISOString();
  await page.route('**/api/apps/codex/sessions/'+zcode+'/deliveries*',route=>route.fulfill({json:[
   {id:a,requestId:a,threadId:zcode,text:'My prompt',status:'completed',turnId:a,createdAt:now,updatedAt:now,error:null},
   {id:b,requestId:b,threadId:zcode,text:'Another prompt',status:'failed',turnId:null,createdAt:now,updatedAt:now,error:'ZCode 没有接受这条消息。'}
  ]}));
  const session={id:zcode,title:record.title,provider:'zcode',state:'needs_attention',archived:false,cwd:'/fixture',capabilities:{send:true,read:true,interrupt:false}};
  const detail={session,items:[{id:'msg-id',role:'assistant',kind:'agentMessage',text:'Agent reply',timestamp:null}],coverage:'visible',totalItems:1,coverageNote:'',observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>{
    session.capabilities.send=writable;
    return r.fulfill({json:{type:'snapshot',cursor:writable?'live':'history',detail}});
  });
  await page.goto(origin+'/?workspaceTab=chats');
  await page.locator('.android-list-row').filter({hasText:record.title}).tap();
  const input=page.getByLabel('Message ZCode',{exact:true});
  await input.fill('Test');
  await page.getByText('Agent reply',{exact:true}).first().waitFor();
  await page.getByText('Reconnect ZCode in Feature status.',{exact:true}).first().waitFor();
  const composer=page.locator('.codex-composer-wrap:visible');
  expect(await composer.getByRole('button',{name:/Connect|Install|Open ZCode/}).count()).toBe(0);
  const submit=composer.locator('button[type=submit]');
  expect(await submit.isDisabled()).toBe(true);
  expect(await submit.getAttribute('aria-label')).toBe('Send to ZCode');
  connected=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>submit.isEnabled()).toBe(true);
  const history=page.locator('[data-session-history="zcode:'+zcode+'"]:visible');
  await history.getByText('ZCode is waiting for confirmation.',{exact:true}).waitFor();
  expect(await history.innerText()).not.toContain('Continue the original chat.');
  expect(await composer.locator('.session-delivery-feedback,.send-status-detail').count()).toBe(0);
  await composer.getByRole('button',{name:'Delivery history'}).tap();
  const deliveryLog=composer.locator('.composer-deliveries-panel');
  await deliveryLog.getByText('ZCode finished the task.').waitFor();
  expect(await deliveryLog.innerText()).toContain('ZCode did not accept this message.');
  expect(await deliveryLog.innerText()).not.toMatch(/Codex|[一-鿿]/);
  await composer.getByRole('button',{name:'Close delivery history'}).tap();
  await page.route('**/api/codex-images*',r=>r.fulfill({json:{id:a,name:'test.png',size:68,mimeType:'image/png',url:'/api/attachments/'+a}}));
  await input.evaluate(el=>{
    const data=new DataTransfer();
    const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVDcAAAAASUVORK5CYII='),char=>char.charCodeAt(0));
    data.items.add(new File([png],'test.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}));
  });
  const preview=composer.locator('.codex-draft-image');
  await preview.waitFor();
  expect(await composer.locator('p.town-muted:visible').count()).toBe(0);
  await composer.getByRole('button',{name:'Remove image test.png'}).tap();
  await preview.waitFor({state:'detached'});
  const mast=page.locator('.android-session-mast');
  const files=mast.getByRole('button',{name:'Open Mspace',exact:true});
  await files.waitFor();
  for(const width of [390,320,820]){
   await page.setViewportSize({width,height:844});
   expect(await page.locator('.codex-composer:visible').evaluate(el=>el.scrollWidth<=el.clientWidth+2)).toBe(true);
  }
  await files.tap();
  await page.getByRole('dialog',{name:/Magic Space/}).waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('does not probe the old ZCode extension or subscribe to an old host on opening a chat',async()=>{
 const {page,sessions}=await open(390,true,false,false,false,{hasTouch:true});
 try{
  const record=sessions.find(s=>s.id===zcode)!;
  Object.assign(record,{nativeThreadId:null,desktopLinked:true});
  const legacy:string[]=[];
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({status:404,json:{error:'接口不存在。'}}));
  for(const path of ['zcode/status','zcode/connect','sessions/'+zcode+'/sync**','sessions/'+zcode+'/zcode/messages']){
   await page.route('**/api/workspace/'+path,route=>{
    legacy.push(path);
    return route.fulfill({json:{state:'ready',desktop:'shared',models:[{id:'z/m',name:'Model'}]}});
   });
  }
  await page.goto(origin+'/?workspaceTab=chats');
  await page.locator('.android-list-row').filter({hasText:record.title}).tap();
  await page.getByText('会话来源不可用。',{exact:true}).first().waitFor();
  expect(legacy).toEqual([]);
 }finally{await page.close();}
},30000);

it('does not send an unlinked ZCode draft through a resume-only connection',async()=>{
 const {page,sessions,writes}=await open(390,true,false,false,false,{hasTouch:true});
 try{
  const record=sessions.find(s=>s.id===zcode)!;
  record.nativeThreadId=null;
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',models:[]}}));
  const session={id:zcode,title:record.title,provider:'zcode',state:'idle',archived:false,cwd:'/fixture',capabilities:{send:true,read:true,interrupt:false}};
  const detail={session,items:[],coverage:'visible',totalItems:0,coverageNote:'',observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'live',detail}}));
  await page.goto(origin+'/?workspaceTab=chats');
  await page.locator('.android-list-row').filter({hasText:record.title}).tap();
  await page.getByText('请先关联已有的 ZCode 会话。',{exact:true}).first().waitFor();
  const input=page.getByLabel('给 ZCode 发送消息',{exact:true});
  await input.fill('草稿');
  expect(await page.locator('.codex-composer-wrap:visible button[type=submit]').isDisabled()).toBe(true);
  await input.press('Enter');
  expect(writes.filter(path=>path.endsWith('/messages'))).toEqual([]);
 }finally{await page.close();}
},30000);


it.each(['link','new'] as const)('links an existing ZCode chat or offers ZCode project folders in a GPT room (%s)',async mode=>{
 const {page,errors,sessions}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const other='a1182379-29af-46d5-90ad-89e70c913bbb',source='sess_existing',folder='sess_folder';
 const chat=sessions.find(s=>s.id===zcode)!;
 Object.assign(chat,{title:'原会话',projectId:other,cwd:'/work/research',nativeThreadId:null,desktopLinked:true});
 const projects=[{id:project,name:'Decision 实验室',roots:['/fixture'],nativeProjectId:'gpt-import'},{id:other,name:'原项目',roots:['/work/research'],nativeProjectId:null}];
 try{
  await page.route('**/api/workspace/directory**',r=>r.fulfill({json:{projects,sessions,observedAt:'now',sync:{available:true,note:''}}}));
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',canCreate:true,models:[]}}));
  await page.route('**/api/workspace/projects/*/zcode',r=>r.fulfill({json:{available:true,scope:'all',projects:[{id:folder,folder:'research'},
    {id:'sess_old',folder:'archive',title:'备份'},{id:'sess_new',folder:'archive',title:'新版'}],
   sessions:mode==='link'?[{id:source,title:chat.title,projectName:'原项目',folder:'research',workspaceSessionId:zcode}]:[]}}));
  await page.route('**/api/workspace/sessions',r=>{
   if(mode==='new')return r.fulfill({status:409,json:{error:'fixture'}});
   Object.assign(chat,{linkedProjectIds:[project]});
   return r.fulfill({json:{session:chat,connected:true,note:''}});
  });
  const detail={session:{id:zcode,provider:'zcode',title:chat.title,state:'idle',capabilities:{read:true,send:true,interrupt:false}},items:[{id:'linked',role:'assistant',kind:'agentMessage',text:'来自原项目',timestamp:null}],coverage:'visible',coverageNote:'',totalItems:1,observedAt:'now'};
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
  await page.route('**/api/workspace/sessions/'+zcode,r=>r.fulfill({json:detail}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const form=page.getByRole('dialog',{name:'新建会话'});
  await form.getByLabel('会话应用').selectOption('zcode');
  await form.getByLabel('会话名称').fill('新会话');
  const folderPicker=form.getByLabel('ZCode 项目文件夹');
  if(mode==='new')await page.setViewportSize({width:390,height:844});
  await folderPicker.selectOption(folder);
  expect(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await folderPicker.innerText()).toContain('archive · 备份');
  expect(await folderPicker.innerText()).toContain('archive · 新版');
  expect(await folderPicker.locator('option:checked').innerText()).toBe('research');
  await button('关联已有会话').click();
  expect(await folderPicker.count()).toBe(0);
  expect(await button('关联会话').isDisabled()).toBe(true);
  if(mode==='link'){
   const picker=form.getByLabel('关联会话');
   expect(await picker.innerText()).toContain('原会话 · 原项目 · research');
   await picker.selectOption(source);
   expect(await form.getByLabel('会话名称').inputValue()).toBe(chat.title);
   expect(await form.getByLabel('会话名称').isEditable()).toBe(false);
  }else{
   await form.getByText('没有可关联的 ZCode 会话。').waitFor();
   await form.getByRole('button',{name:'新建',exact:true}).click();
   await folderPicker.selectOption(folder);
  }
  const post=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
  await button(mode==='link'?'关联会话':'创建会话').click();
  expect((await post).postDataJSON()).toEqual({projectId:project,agent:'zcode',requestId:expect.any(String),...(mode==='link'?{title:chat.title,zcodeSessionId:source}:{title:'新会话',folderSessionId:folder})});
  if(mode==='link'){
   await page.getByText('来自原项目',{exact:true}).first().waitFor();
   const room=page.getByRole('region',{name:'主题房间 Decision 实验室'});
   await room.waitFor();
   await room.getByText('原会话',{exact:true}).first().waitFor();
   await page.reload();
   if(await button('稍后设置').isVisible())await button('稍后设置').click();
   await room.waitFor();
   await room.getByText('原会话',{exact:true}).first().waitFor();
  }
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it.each(['new','link'] as const)('on a connected host selects the authorized Antigravity folder explicitly or links the original (%s)',async mode=>{
 const {page,errors}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const base='/computers/'+b,source='d34fc2dd-c3a7-4ca9-b5bd-c908778b2a9c';
 const grant={id:'a'.repeat(64),folder:'Authorized folder'};
 try{
  await page.addInitScript(path=>history.replaceState(null,'',path+'/'+location.search),base);
  await page.route('**/api/account/session',route=>route.fulfill({json:{account:{id:project,email:'user@example.test'},
   session:{id:native},csrfToken:'fixture',hostId:b,hosts:[{id:b,name:'测试主机',url:origin+base+'/',platform:'darwin',online:true}]}}));
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,models:[{id:'flash',name:'Flash'}]}}));
  await page.route('**/api/workspace/projects/*/antigravity',r=>r.fulfill({json:{available:true,scope:'all',canCreateHere:false,
   antigravityWorkspace:grant,sessions:[{id:source,title:'Original',folder:grant.folder}]}}));
  await page.route('**/api/workspace/sessions',r=>r.fulfill({status:409,json:{error:'fixture'}}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const dialog=page.getByRole('dialog',{name:'新建会话'});
  await dialog.getByLabel('会话应用').selectOption('antigravity');
  const folder=dialog.getByLabel('Antigravity 授权文件夹');
  await folder.waitFor();
  expect(await button('创建会话').isDisabled()).toBe(true);
  expect(await folder.locator('option').allTextContents()).toEqual(['请选择文件夹',grant.folder]);
  await folder.selectOption(grant.id);
  await dialog.getByLabel('模型',{exact:true}).selectOption('flash');
  expect(await button('创建会话').isEnabled()).toBe(true);
  await button('关联已有会话').click();
  expect(await folder.count()).toBe(0);
  await dialog.getByText('仅列出主机上尚未加入此房间的本地会话，不含云端会话。').waitFor();
  if(mode==='new'){
   await dialog.getByRole('button',{name:'新建',exact:true}).click();
   expect(await folder.inputValue()).toBe('');
   expect(await button('创建会话').isDisabled()).toBe(true);
   await folder.selectOption(grant.id);
   await dialog.getByLabel('模型',{exact:true}).selectOption('flash');
  }else await dialog.getByLabel('关联会话').selectOption(source);
  await page.setViewportSize({width:390,height:844});
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  const sent=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
  await button(mode==='new'?'创建会话':'关联会话').click();
  expect((await sent).postDataJSON()).toEqual({projectId:project,agent:'antigravity',requestId:expect.any(String),
   ...(mode==='new'?{title:'新会话',antigravityWorkspace:grant.id,model:'flash'}:{title:'Original',sourceSessionId:source})});
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it('matches the Codex new chat layout and English defaults when creating a ZCode session',async()=>{
 const {page,errors}=await open(1440,'workbench');
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 try{
  await page.route('**/api/workspace/projects/*/session-options*',r=>r.fulfill({json:{
   models:[{id:'x',model:'x',displayName:'Example',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}],
   permissions:[{id:'full-access',label:'完全访问',description:''}],defaults:{permissionMode:'full-access'}
  }}));
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',canCreate:true,
   zcodeModes:true,models:[{id:'z/one',name:'One',reasoningLevels:['low','high']}]}}));
  await page.route('**/api/workspace/projects/*/zcode',r=>r.fulfill({json:{available:true,sessions:[]}}));
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{
   state:'unavailable',desktop:'history',hasHistory:false,models:[]
  }}));
  await page.route('**/api/workspace/projects/*/antigravity',r=>r.fulfill({json:{available:true,scope:'all',sessions:[]}}));
  await page.reload();
  await button('稍后设置').click();
  await button('进入 AI中心').click();
  await button('进入房间 Decision 实验室').click();
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await page.locator('html[lang="en"]').waitFor();
  await button('New room chat').click();
  const dialog=page.getByRole('dialog',{name:'New chat'}),settings=dialog.locator('.session-creation-settings');
  const model=settings.getByLabel('Model',{exact:true}),effort=settings.getByLabel('Reasoning effort',{exact:true});
  const access=settings.getByLabel('Permissions',{exact:true});
  const layout=async()=>{
   const [m,e,p]=await Promise.all([model,effort,access].map(async field=>(await field.boundingBox())!));
   expect(m.y+m.height).toBeLessThan(e.y);
   expect(Math.abs(e.y-p.y)).toBeLessThan(1);
   expect(e.x+e.width).toBeLessThan(p.x);
   expect(m.width).toBeGreaterThan(e.width+p.width);
   return [m.width,e.width,p.width];
  };
  await expect.poll(()=>access.locator('option:checked').textContent()).toBe('Default · Full access');
  expect(await model.locator('option:checked').textContent()).toBe('Host default');
  const codexLayout=await layout();
  await dialog.getByLabel('App',{exact:true}).selectOption('zcode');
  await access.locator('option[value="read-only"]').waitFor({state:'attached'});
  expect(await layout()).toEqual(codexLayout);
  expect(await model.locator('option:checked').textContent()).toBe('Host default');
  expect(await effort.isDisabled()).toBe(true);
  await expect.poll(()=>access.locator('option').allTextContents()).toEqual(['ZCode default','Read-only','Plan mode','Ask before changes','Autonomous mode','Full access']);
  await access.selectOption('full');
  await dialog.getByText(/Full access reduces confirmation prompts/).waitFor();
  await model.selectOption('z/one');
  expect(await effort.isEnabled()).toBe(true);
  expect(await settings.textContent()).not.toMatch(/[一-鿿]/);
  await access.selectOption('read-only');
  await effort.selectOption('high');
  await page.setViewportSize({width:390,height:844});
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await access.inputValue()).toBe('read-only');
  await dialog.getByLabel('App',{exact:true}).selectOption('antigravity');
  await dialog.getByText('No Antigravity sessions are available to link.').waitFor();
  expect(await settings.count()).toBe(0);
  expect(await dialog.getByRole('button',{name:'New',exact:true}).isDisabled()).toBe(true);
  expect(await dialog.locator('button[type=submit]').isDisabled()).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it.each(['connection','project','unavailable'] as const)('creates an untitled ZCode session on the connected device and sends only its selected settings (%s)',async catalog=>{
 const {page,errors}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const base='/computers/'+b;
 const models=[
  {id:'z/one',name:'Remote One',reasoningLevels:['disabled','enabled','low','high'],defaultReasoningLevel:'high'},
  {id:'z/two',name:'Remote Two',reasoningLevels:['low']},
 ],modelPaths:string[]=[];
 let release!:()=>void;
 const pendingModels=new Promise<void>(done=>{release=done;});
 try{
  await page.addInitScript(path=>history.replaceState(null,'',path+'/'+location.search),base);
  await page.route('**/api/account/session',route=>route.fulfill({json:{account:{id:project,email:'user@example.test'},
   session:{id:native},csrfToken:'fixture',hostId:b,hosts:[{id:b,name:'测试主机',url:origin+base+'/',platform:'darwin',online:true}]}}));
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',canCreate:true,zcodeModes:catalog==='project',models:catalog==='connection'?models:[]}}));
  await page.route('**/api/workspace/projects/*/zcode/models',async r=>{
   modelPaths.push(new URL(r.request().url()).pathname);
   await pendingModels;
   await (catalog==='unavailable'&&modelPaths.length===1?r.fulfill({status:404,json:{error:'old host'}}):r.fulfill({json:{models}}));
  });
  await page.route('**/api/workspace/projects/*/zcode',r=>r.fulfill({json:{available:true,sessions:[{id:'sess_other',title:'另一条记录'}]}}));
  await page.route('**/api/workspace/sessions',r=>r.fulfill({status:409,json:{error:'fixture'}}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const dialog=page.getByRole('dialog',{name:'新建会话'});
  const provider=dialog.getByLabel('会话应用');
  expect(modelPaths).toEqual([]);
  await provider.selectOption('zcode');
  await dialog.getByText('发送第一条消息后，会话会保存到 ZCode。',{exact:true}).waitFor();
  const settings=dialog.locator('.session-creation-settings');
  const model=settings.getByLabel('模型',{exact:true}),effort=settings.getByLabel('思考强度',{exact:true});
  const access=settings.getByLabel('权限模式',{exact:true});
  expect(await effort.isDisabled()).toBe(true);
  expect(await access.inputValue()).toBe('default');
  await access.selectOption('read-only');
  expect(await model.inputValue()).toBe('');
  expect(await dialog.getByLabel('会话名称').inputValue()).toBe('');
  expect(await button('创建会话').isEnabled()).toBe(true);
  expect(await dialog.getByLabel('ZCode 项目文件夹').count()).toBe(0);
  const submit=async(name:string)=>{
   const pending=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
   await button(name).click();
   const req=await pending;
   expect(new URL(req.url()).pathname).toBe(base+'/api/workspace/sessions');
   return req.postDataJSON();
  };
  if(catalog!=='connection'){
   await expect.poll(()=>modelPaths).toEqual([base+'/api/workspace/projects/'+project+'/zcode/models']);
   expect(await model.isDisabled()).toBe(true);
   expect(await button('创建会话').isEnabled()).toBe(true);
  }
  const response=catalog==='unavailable'?page.waitForResponse(r=>r.url().endsWith('/zcode/models')):undefined;
  release();
  if(response){
   expect((await response).status()).toBe(404);
   await dialog.getByText('暂时无法读取 ZCode 模型列表。').waitFor();
   expect(await model.isDisabled()).toBe(true);
   expect(await access.locator('option').allTextContents()).toEqual(['沿用 ZCode','只读']);
   await dialog.getByRole('button',{name:'重试加载'}).click();
   await expect.poll(()=>model.isEnabled()).toBe(true);
   expect(modelPaths.length).toBe(2);
   expect(await effort.isDisabled()).toBe(true);
   expect(await submit('创建会话')).toEqual({projectId:project,agent:'zcode',title:'新会话',access:'read-only',requestId:expect.any(String)});
   expect(errors).toEqual([]);
   return;
  }
  await model.selectOption('z/one');
  expect(await effort.inputValue()).toBe('');
  expect(await effort.locator('option').allTextContents()).toEqual(['主机默认','已停用','已启用','低','高']);
  await effort.selectOption('high');
  await model.selectOption('z/two');
  expect(await effort.isDisabled()).toBe(true);
  expect(await access.inputValue()).toBe('read-only');
  await model.selectOption('z/one');
  expect(await effort.inputValue()).toBe('');
  await effort.selectOption('enabled');
  const lookups=modelPaths.length;
  await button('关联已有会话').click();
  expect(await model.count()).toBe(0);
  expect(await effort.count()).toBe(0);
  expect(await access.count()).toBe(0);
  await dialog.getByLabel('关联会话').selectOption('sess_other');
  expect(await submit('关联会话')).toEqual({projectId:project,agent:'zcode',title:'另一条记录',zcodeSessionId:'sess_other',requestId:expect.any(String)});
  expect(modelPaths).toHaveLength(lookups);
  await dialog.getByRole('button',{name:'新建',exact:true}).click();
  expect(await access.inputValue()).toBe('default');
  await access.selectOption('read-only');
  expect(await dialog.getByLabel('会话名称').inputValue()).toBe('');
  await provider.selectOption('codex');
  await provider.selectOption('zcode');
  await model.waitFor();
  expect(await access.inputValue()).toBe('default');
  expect(await model.inputValue()).toBe('');
  await model.selectOption('z/one');
  expect(await effort.inputValue()).toBe('');
  if(catalog==='project'){
   await effort.selectOption('high');
   for(const value of ['plan','ask','autonomous','full'])await access.selectOption(value);
  }
  expect(await submit('创建会话')).toEqual({projectId:project,agent:'zcode',title:'新会话',model:'z/one',
   ...(catalog==='project'?{reasoningLevel:'high',access:'full'}:{}),requestId:expect.any(String)});
  if(catalog==='connection')expect(modelPaths).toEqual([]);
  expect(errors).toEqual([]);
 }finally{release();await page.context().close();}
},35000);

it.each(['known','concurrent'] as const)('offers Codex linking only on demand and keeps the selected chat in the target room after a legacy host retry (%s)',async imported=>{
 const {page,errors,sessions}=await open(1440,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const other='a1182379-29af-46d5-90ad-89e70c913bbb';
 const chat=sessions.find(s=>s.id===b)!;
 chat.projectId=other;
 const projects=[{id:project,name:'Decision 实验室',roots:['/fixture'],nativeProjectId:'gpt-import'},{id:other,name:'原项目',roots:['/work'],nativeProjectId:null}];
 let loads=0,posts=0;
 try{
  await page.route('**/api/workspace/directory**',r=>r.fulfill({json:{projects,sessions,observedAt:'now',sync:{available:true,note:''}}}));
  await page.route('**/api/workspace/projects/'+project+'/codex/sessions',r=>++loads===1?r.fulfill({status:404,json:{error:'old host'}}):
    r.fulfill({json:{available:true,sessions:[{id:nativeB,title:chat.title,...(imported==='known'?{projectName:'原项目',workspaceSessionId:b}:{})}]}}));
  await page.route('**/api/workspace/sessions',r=>{
   posts++;
   Object.assign(chat,{linkedProjectIds:[project]});
   return r.fulfill({json:{session:chat,connected:true,note:''}});
  });
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const dialog=page.getByRole('dialog',{name:'新建会话'}),name=dialog.getByLabel('会话名称');
  await dialog.locator('.session-creation-settings').waitFor();
  expect(await button('创建会话').isEnabled()).toBe(true);
  await name.fill('我的新会话');
  expect(loads).toBe(0);
  await button('关联已有会话').click();
  await dialog.getByText('此主机暂不支持关联 Codex 会话。').waitFor();
  expect(await dialog.locator('.session-creation-settings').count()).toBe(0);
  expect(await button('关联会话').isDisabled()).toBe(true);
  expect(await button('创建会话').count()).toBe(0);
  expect(posts).toBe(0);
  await dialog.getByRole('button',{name:'刷新列表'}).click();
  await dialog.getByLabel('关联会话').selectOption(nativeB);
  expect(await name.inputValue()).toBe(chat.title);
  expect(await name.isEditable()).toBe(false);
  await dialog.getByRole('button',{name:'新建',exact:true}).click();
  expect(await name.inputValue()).toBe('我的新会话');
  await button('关联已有会话').click();
  await dialog.getByLabel('关联会话').selectOption(nativeB);
  const post=page.waitForRequest(r=>r.url().endsWith('/api/workspace/sessions')&&r.method()==='POST');
  await button('关联会话').click();
  expect((await post).postDataJSON()).toEqual({agent:'codex',projectId:project,title:chat.title,sourceSessionId:nativeB,requestId:expect.any(String)});
  const room=page.getByRole('region',{name:'主题房间 Decision 实验室'});
  await room.getByText(chat.title,{exact:true}).first().waitFor();
  await room.getByLabel('给 Codex 会话 '+chat.title+' 发送消息').waitFor();
  expect(posts).toBe(1);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},35000);

it('recovers the ZCode composer catalog without sending and checks native permissions again after a refused send',async()=>{
 const {page,sessions,errors}=await open(1440,true);
 const record=sessions.find(s=>s.id===zcode)!;
 Object.assign(record,{nativeThreadId:null,desktopLinked:true});
 const detail={session:{id:zcode,title:record.title,provider:'zcode',state:'idle',archived:false,cwd:record.cwd,
  capabilities:{send:true,read:true,interrupt:false}},zcodeAccess:'autonomous',items:[],coverage:'visible',totalItems:0,coverageNote:'',observedAt:'now'};
 const endpoint='/api/apps/codex/sessions/'+zcode;
 const messages:Array<{requestId:string;zcodeSettings:unknown}>=[];
 let loads=0,modes=true;
 let release!:()=>void;
 const blocked=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',zcodeModes:modes,models:[]}}));
  await page.route('**/api/workspace/projects/'+project+'/zcode/models',async r=>{
   if(++loads===1)return r.fulfill({status:409,json:{error:'offline'}});
   await blocked;
   return r.fulfill({json:{models:[{id:'z/one',name:'One',reasoningLevels:['low','high']}]}});
  });
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'live',detail}}));
  await page.route('**/api/workspace/sessions/'+zcode,r=>r.fulfill({json:detail}));
  await page.route('**'+endpoint+'/messages',r=>{
   const message=r.request().postDataJSON(),now=new Date().toISOString();
   messages.push(message);
   if(messages.length===1){modes=false;return r.fulfill({status:409,json:{error:'permission mode unavailable'}});}
   return r.fulfill({status:202,json:{...message,id:message.requestId,threadId:zcode,status:'accepted',turnId:message.requestId,createdAt:now,updatedAt:now,error:null}});
  });
  await page.reload();
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await page.locator('.office-session-sidebar:visible').getByRole('link',{name:'查看 '+record.title,exact:true}).click();
  const form=page.locator('form.codex-composer:visible');
  const input=form.getByLabel('给 ZCode 发送消息',{exact:true});
  const access=form.getByLabel('权限模式',{exact:true});
  const model=form.getByLabel('模型',{exact:true});
  await form.locator('.composer-settings-feedback').filter({hasText:'暂时无法读取 ZCode 模型列表。'}).waitFor();
  await input.fill('保留这条草稿');
  await form.getByRole('button',{name:'重试加载'}).click();
  await form.locator('.composer-settings-feedback').filter({hasText:'正在读取模型设置…'}).waitFor();
  expect(await model.isDisabled()).toBe(true);
  release();
  await expect.poll(()=>model.isEnabled()).toBe(true);
  expect(messages).toEqual([]);
  expect(await access.locator('option').allTextContents()).toEqual(['沿用 ZCode','只读','计划模式','变更前确认','自主模式','完全访问']);
  expect(await access.inputValue()).toBe('autonomous');
  await access.selectOption('full');
  await form.getByText('完全访问会减少操作前的确认。').waitFor();
  await model.selectOption('z/one');
  await form.getByLabel('思考强度',{exact:true}).selectOption('high');
  await input.press('Enter');
  await form.getByText('此主机不支持之前选择的权限模式，请重新选择。').waitFor();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({agent:'zcode',text:'保留这条草稿',zcodeSettings:{access:'full',model:'z/one',reasoningLevel:'high'}});
  expect(await input.inputValue()).toBe('保留这条草稿');
  expect(await access.locator('option[value="full"]').count()).toBe(0);
  expect(await form.locator('button[type=submit]').isDisabled()).toBe(true);
  await access.selectOption('read-only');
  await input.press('Enter');
  await expect.poll(()=>messages.length).toBe(2);
  expect(messages[1].requestId).not.toBe(messages[0].requestId);
  expect(messages[1].zcodeSettings).toEqual({access:'read-only',model:'z/one',reasoningLevel:'high'});
  expect(errors).toEqual([]);
 }finally{release();await page.context().close();}
},30000);

it('sends an explicit ZCode draft permission once without attaching it to subsequent model changes',async()=>{
 const {page,sessions,errors}=await open(390,true,false,false,false,{hasTouch:true});
 const chat=sessions.find(s=>s.id===zcode)!;
 Object.assign(chat,{nativeThreadId:null,desktopLinked:false});
 const session={id:zcode,provider:'zcode',title:chat.title,cwd:chat.cwd,state:'idle',archived:false,capabilities:{read:true,send:true,interrupt:false}};
 const messages:Array<{zcodeSettings:unknown}>=[];
 const detail=()=>({session,...(!messages.length?{zcodeAccess:'full'}:{}),items:[],coverage:'visible',coverageNote:'',totalItems:0,observedAt:'now'});
 try{
  await page.route('**/api/workspace/zcode/native/status',r=>r.fulfill({json:{state:'ready',desktop:'resume',canCreate:true,zcodeModes:true,
   models:[{id:'z/one',name:'One'},{id:'z/two',name:'Two'}]}}));
  await page.route('**/api/workspace/sessions/'+zcode+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'live'+messages.length,detail:detail()}}));
  await page.route('**/api/workspace/sessions/'+zcode,r=>r.fulfill({json:detail()}));
  await page.route('**/api/apps/codex/sessions/'+zcode+'/messages',r=>{
   const message=r.request().postDataJSON(),now=new Date().toISOString();
   messages.push(message);
   Object.assign(chat,{desktopLinked:true});
   return r.fulfill({status:200,json:{...message,id:message.requestId,threadId:zcode,status:'completed',turnId:message.requestId,createdAt:now,updatedAt:now,error:null}});
  });
  await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  await page.goto(origin+'/?workspaceTab=chats');
  await page.locator('.android-list-row').filter({hasText:chat.title}).tap();
  const form=page.locator('form.codex-composer:visible');
  const input=form.getByLabel('Message ZCode',{exact:true});
  const permissions=form.getByLabel('Permissions',{exact:true});
  const model=form.getByLabel('Model',{exact:true});
  await form.getByText('Full access reduces confirmation prompts.').waitFor();
  expect(await permissions.locator('option').allTextContents()).toEqual(['ZCode default','Read-only','Plan mode','Ask before changes','Autonomous mode','Full access']);
  await model.selectOption('z/one');
  await input.fill('First');
  await form.locator('button[type=submit]').tap();
  await expect.poll(()=>permissions.inputValue(),{timeout:6000}).toBe('default');
  expect(messages[0].zcodeSettings).toEqual({model:'z/one',access:'full'});
  await model.selectOption('z/two');
  await input.fill('Second');
  await form.locator('button[type=submit]').tap();
  await expect.poll(()=>messages.length).toBe(2);
  expect(messages[1].zcodeSettings).toEqual({model:'z/two'});
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it('sets up Antigravity from the local room once and verifies the native connection before creation',async()=>{
 const {page,errors}=await open(1440,'workbench');
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 let shared=false;
 const requests:unknown[]=[];
 try{
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:shared?
   {state:'ready',desktop:'shared',canCreate:true,models:[{id:'flash',name:'Flash'}]}:{state:'unavailable',models:[]}}));
  await page.route('**/api/host/antigravity-sidecar',r=>{
   requests.push(r.request().postDataJSON());
   return r.fulfill({json:{registered:true,roomFolder:true,opened:true}});
  });
  await page.route('**/api/workspace/projects/'+project+'/antigravity',r=>r.fulfill({json:{available:true,scope:'all',canCreateHere:true,sessions:[]}}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await button('新建房间会话').click();
  const dialog=page.getByRole('dialog',{name:'新建会话'});
  await dialog.getByLabel('会话应用',{exact:true}).selectOption('antigravity');
  const connect=dialog.getByRole('button',{name:'连接',exact:true});
  await connect.waitFor();
  expect(requests).toEqual([]);
  await connect.click();
  await dialog.getByText(/确认房间文件夹的访问权限/).waitFor();
  expect(requests).toEqual([{projectId:project}]);
  expect(await button('创建会话').isDisabled()).toBe(true);
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  const form=page.getByRole('dialog',{name:'New chat'});
  await form.getByText(/review access to this room’s folder/).waitFor();
  shared=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>button('Create chat').isEnabled()).toBe(true);
  await form.getByLabel('Model',{exact:true}).selectOption('flash');
  expect(requests).toEqual([{projectId:project}]);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},35000);

it('shows verified Antigravity activity in the shared conversation and localizes progress without exposing raw tool data',async()=>{
 const {page,errors,sessions}=await open(1440,'workbench');
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const id='872ebc02-f527-4b27-b3c9-c7ff2c53c565',title='原生工具进度';
 try{
  const chat={...sessions[0],id,title,agent:'antigravity',nativeThreadId:null,summary:null};
  sessions.push(chat);
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,models:antigravityModelCatalog}}));
  const session={id,title,provider:'antigravity',cwd:'/fixture',state:'running',archived:false,capabilities:{read:true,send:false,interrupt:false}};
  const observedAt=new Date().toISOString();
  const latestTurn={id:'msg',status:'inProgress',ordinal:0};
  Object.assign(chat,{desktopLinked:true,summary:{...session,latestTurn,stateSource:'antigravity',updatedAt:observedAt}});
  const images=['a','b','c'].map(id=>({id,name:id+'.jpg',thumbnail:true,url:'/api/session-images/'+id.repeat(43),sourceUrl:'file:///fixture/'+id+'.jpg'}));
  await page.route('**/api/session-images/**',r=>r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVDcAAAAASUVORK5CYII=','base64')}));
  const detail={session,latestTurn,antigravityModel:'gemini-4-neon-high',observedAt,coverage:'visible',totalItems:4,coverageNote:'',
   nativeActivity:{threadId:id,turnId:null,phase:'executing',observedAt},
   items:[{id:'pictures',role:'assistant',kind:'text',text:images.map(image=>'['+image.name+']('+image.sourceUrl+')').join('、'),timestamp:observedAt,images},
     {id:'msg',role:'user',kind:'text',text:'看下文档',timestamp:observedAt},
     {id:'t1',role:'tool',kind:'commandExecution',activityStatus:'failed',text:'运行命令',timestamp:observedAt},
     {id:'t2',role:'tool',kind:'webSearch',activityStatus:'inProgress',text:'网页搜索',timestamp:observedAt}]};
  await page.route('**/api/workspace/sessions/'+id+'/sync**',r=>r.fulfill({json:{type:'snapshot',cursor:'v1',detail}}));
  await page.route('**/api/workspace/sessions/'+id,r=>r.fulfill({json:detail}));
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  await page.getByText(title,{exact:true}).first().click();
  const history=page.locator('[data-session-history="antigravity:'+id+'"]:visible');
  await history.getByText('Antigravity 正在执行',{exact:true}).waitFor();
  const row=page.locator('.office-session-sidebar:visible').getByRole('link',{name:'查看 '+title,exact:true});
  await row.getByText('运行中',{exact:true}).waitFor();
  const thumbnails=history.locator('.generated-image-choices img');
  await expect.poll(()=>thumbnails.evaluateAll(nodes=>nodes.filter(node=>(node as HTMLImageElement).naturalWidth>0).length)).toBe(3);
  expect(await history.locator('.conversation-generated-images .synced-image-thumbnail img').count()).toBe(1);
  expect(await history.locator('.message-artifact-link').count()).toBe(3);
  expect(await history.locator('.uw-pdf-card').count()).toBe(0);
  expect(await row.locator('.office-session-avatar').getByRole('img',{name:'运行中'}).count()).toBe(0);
  await history.locator('.conversation-activity > summary').last().click();
  await history.getByText('命令运行失败',{exact:true}).waitFor();
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await history.getByText('Antigravity is running a tool…',{exact:true}).waitFor();
  await history.getByText('Command failed',{exact:true}).waitFor();
  await history.getByText('Web search',{exact:true}).waitFor();
  const composer=page.locator('form.codex-composer:visible');
  await composer.getByLabel('Message Antigravity',{exact:true}).fill('Later');
  expect(await composer.getByRole('combobox').evaluateAll(fields=>fields.map(field=>[field.getAttribute('aria-label'),field.matches(':disabled')]))).toEqual([
   ['Model',true],['Reasoning effort',true],['Permissions',false]
  ]);
  const access=composer.getByLabel('Permissions',{exact:true});
  expect(await access.locator('option[value="read"]').getAttribute('disabled')).not.toBeNull();
  await access.selectOption('turbo');
  const panel=composer.locator('.antigravity-permissions');
  await panel.waitFor();
  expect(await access.inputValue()).toBe('');
  await panel.getByRole('button',{name:'Close',exact:true}).click();
  expect(await composer.getByRole('button',{name:'Send to Antigravity'}).isDisabled()).toBe(true);
  expect(await history.locator('.conversation-activity').last().innerText()).not.toMatch(/[一-鿿]/);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},35000);
it('preserves the Antigravity completion dot in the real room until the focused history shows the reply',async()=>{
 const {page,errors,sessions}=await open(1440,'workbench');
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const id='872ebc02-f527-4b27-b3c9-c7ff2c53c565',title='Ang1',start=Date.now();
 const chat={...sessions[0],id,title,agent:'antigravity',nativeThreadId:null,summary:null,desktopLinked:true};
 const replies:{sessionId:string;ordinal:number;turnId:string}[]=[];
 let done=false;
 const summary=()=>({id,title,provider:'antigravity',cwd:'/fixture',state:done?'idle':'running',archived:false,
  capabilities:{read:true,send:done,interrupt:false},stateSource:'antigravity',updatedAt:new Date().toISOString(),
  latestTurn:done?{id:'answer',ordinal:112,status:'completed',completedAt:new Date().toISOString()}:{id:'prompt',ordinal:111,status:'inProgress'}});
 try{
  await page.route('**/api/workspace/session-reads',r=>{
   if(r.request().method()==='POST')replies.push(...r.request().postDataJSON().receipts);
   return r.fulfill({json:{receipts:replies}});
  });
  await page.route('**/api/workspace/directory*',r=>r.fulfill({json:{projects:[{id:project,name:'Decision 实验室',roots:['/fixture'],nativeProjectId:null}],
   sessions:[...sessions,{...chat,summary:summary()}],observedAt:new Date(start).toISOString(),sync:{available:true,note:''}}}));
  await page.route('**/api/workspace/antigravity/native/status',r=>r.fulfill({json:{state:'ready',desktop:'shared',canCreate:true,models:antigravityModelCatalog}}));
  await page.route('**/api/workspace/sessions/'+id+'**',r=>{
   const session=summary();
   const detail={session,latestTurn:session.latestTurn,observedAt:session.updatedAt,coverage:'visible',totalItems:2,coverageNote:'',
    items:[{id:'prompt',role:'user',kind:'text',text:'请核对',timestamp:session.updatedAt},
     ...(done?[{id:'answer',role:'assistant',kind:'text',text:'已经核对',timestamp:session.updatedAt}]:[])]};
   return r.fulfill({json:r.request().url().includes('/sync')?{type:'snapshot',cursor:done?'v2':'v1',detail}:detail});
  });
  await page.reload();
  await button('稍后设置').click();await button('进入 AI中心').click();await button('进入房间 Decision 实验室').click();
  const row=page.locator('.office-session-sidebar:visible').getByRole('link',{name:'查看 '+title,exact:true});
  await row.getByText('运行中',{exact:true}).waitFor();
  await page.evaluate(()=>Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false}));
  done=true;
  await row.click();
  const history=page.locator('[data-session-history="antigravity:'+id+'"]:visible');
  await history.getByText('已经核对',{exact:true}).waitFor();
  const dot=row.locator('.office-session-avatar .session-unread-dot');
  await dot.waitFor({timeout:12000});
  expect(replies.filter(r=>r.sessionId==='antigravity:'+id)).toEqual([]);
  await page.evaluate(()=>{
   Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});
   window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(()=>replies.filter(r=>r.sessionId==='antigravity:'+id)).toEqual([{sessionId:'antigravity:'+id,ordinal:112,turnId:'answer'}]);
  await dot.waitFor({state:'detached'});
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},35000);

it.each(['room','project','recent','recent-page','phone'] as const)('renames the connected host Antigravity workspace entry in the %s list',async surface=>{
 const {page,errors,sessions}=await open(surface==='phone'?390:1440,true,false,false,false,{deferOpen:true});
 const id='5d845644-5d72-4b56-8677-1691de06204a',title='主机原会话',next='远程改名',base='/computers/'+b;
 const english=surface==='phone';
 const chat={...sessions[0],id,title,agent:'antigravity',desktopLinked:true,antigravityTitle:'Desktop name',nativeThreadId:null,summary:null};
 sessions.unshift(chat);
 const calls:{path:string;body:unknown}[]=[];
 try{
  await page.addInitScript(({base,id,english})=>{
   if(english)localStorage.setItem('cloustra:language','en');
   history.replaceState(null,'',base+'/'+location.search);
   localStorage.setItem(base+':butler:codex-recent-sessions:v1',JSON.stringify([id]));
  },{base,id,english});
  await page.route('**/api/account/session',r=>r.fulfill({json:{account:{id:project,email:'user@example.test'},
   session:{id:native},csrfToken:'fixture',hostId:b,hosts:[{id:b,name:'测试主机',url:origin+base+'/',platform:'darwin',online:true}]}}));
  await page.route('**/api/**/rename',r=>{
   const req=r.request(),path=new URL(req.url()).pathname,body=req.postDataJSON();
   calls.push({path,body});chat.title=body.title;
   return r.fulfill({json:{threadId:id,title:body.title,status:'renamed'}});
  });
  await page.goto(origin+(surface==='room'?'/tests/fixtures/workflow-console.html?view=app&town=1':
   surface==='recent-page'?'/tests/fixtures/workflow-console.html?view=app&recents=1':
   surface==='phone'?'/':'/tests/fixtures/project-order.html?mode=cloud'));
  if(surface==='room'||surface==='recent-page')await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  if(surface==='room')for(const name of ['进入 AI中心','进入房间 Decision 实验室'])await page.getByRole('button',{name,exact:true}).click();
  const list=page.locator(surface==='room'?'.office-session-sidebar:visible':surface==='phone'?'.android-landing:visible':
   surface==='recent-page'?'.recent-sessions-page':surface==='recent'?'.codex-recent-sessions':'.codex-project-threads');
  const row=list.getByText(title,{exact:true});
  await row.click({button:'right'});
  const menu=page.getByRole('menu',{name:title+(english?' actions':'的操作'),exact:true});
  await menu.waitFor();
  const rename=menu.getByRole('menuitem',{name:english?'Rename':'重命名',exact:true});
  expect(await rename.count()).toBe(1);
  await rename.click();
  const dialog=page.getByRole('dialog',{name:english?'Rename chat':'重命名会话',exact:true});
  const editor=dialog.getByLabel(english?'New chat name':'会话新名称');
  await dialog.getByRole('button',{name:english?'Use the Antigravity name':'使用 Antigravity 原名',exact:true}).click();
  expect(await editor.inputValue()).toBe(chat.antigravityTitle);
  expect(calls).toEqual([]);
  await editor.fill(next);
  await dialog.getByRole('button',{name:english?'Save name':'保存名称',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await list.getByText(next,{exact:true}).waitFor();
  expect(calls).toEqual([{path:base+'/api/workspace/sessions/'+id+'/rename',body:{title:next,expectedTitle:title}}]);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);

it('offers the workspace rename for linked ZCode rows while connected, without touching archived entries',async()=>{
 const {page,errors,sessions,writes}=await open(1440,true,false,false,false,{deferOpen:true});
 const chat={...sessions[0],id:'ec1c217d-08d6-4ee8-82ef-1614562bfeab',title:'已关联 ZCode',agent:'zcode',desktopLinked:true,nativeThreadId:null,summary:null};
 sessions.unshift(chat,{...chat,id:'11316fa8-8d41-4410-a155-353beb068c37',title:'已归档 ZCode',archived:true});
 try{
  await page.goto(origin+'/tests/fixtures/project-order.html');
  const list=page.locator('.codex-project-threads'),row=list.getByText(chat.title,{exact:true});
  await row.click({button:'right'});
  expect(await list.getByText('已归档 ZCode',{exact:true}).count()).toBe(0);
  const menu=page.getByRole('menu',{name:chat.title+'的操作',exact:true});
  await menu.getByRole('menuitem',{name:'重命名',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'重命名会话',exact:true});
  expect(await dialog.getByRole('button',{name:'同步到 ZCode'}).isEnabled()).toBe(true);
  await dialog.getByLabel('会话新名称').fill('新名称');
  expect(await dialog.getByRole('button',{name:'保存名称'}).isEnabled()).toBe(true);
  await dialog.getByRole('button',{name:'取消'}).click();
  await page.getByRole('button',{name:'断开连接',exact:true}).click();
  await row.click({button:'right'});
  await menu.waitFor();
  expect(await menu.getByRole('menuitem',{name:'重命名',exact:true}).count()).toBe(0);
  expect(writes.filter(path=>path.endsWith('/rename'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.context().close();}
},30000);
