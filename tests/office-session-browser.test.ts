import sharp from 'sharp';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';
import {existsSync} from 'node:fs';
import {offlineSession} from '../src/client/cloud-session';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',p='33333333-3333-4333-8333-333333333333';
let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
async function fixture(width=1440,long=false,cloud=false,host={revision:0,layout:null as any},sessionBrowser:Browser=browser){const page=await sessionBrowser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(7000);const posts:Array<{path:string;body:any}>=[],reads:Array<{path:string;frame:string}>=[],errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const sessions:AppWorkspaceSession[]=[a,b].map((id,i)=>({id,projectId:p,title:i?'会话 B':'会话 A',nativeThreadId:id,cwd:'/fixture',agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'2026-11-05',summary:null}));
 await page.route('**/api/**',async route=>{const path=new URL(route.request().url()).pathname,record=sessions.find(s=>path.includes(s.id)||s.nativeThreadId&&path.includes(s.nativeThreadId))??sessions[0],id=record.nativeThreadId??record.id;let data:any={};reads.push({path,frame:route.request().frame().url()});if(route.request().method()==='POST'&&path!=='/api/workspace/town-layout')posts.push({path,body:route.request().postDataJSON()});
  if(path.endsWith('/session-options'))data={models:[],permissions:[],defaults:{}};
  else if(path==='/api/workspace/town-layout'){if(route.request().method()==='POST'){const body=route.request().postDataJSON();if(body.revision!==host.revision){await route.fulfill({status:409,json:{error:'conflict'}});return;}host.revision++;host.layout=body.layout;}data=host;}
  else if(path==='/api/workspace/town-room-layout')data={revision:0,layout:{},anchors:{}};
  else if(path==='/api/mobile/access')data={mode:cloud?'public':'local',paired:true,enabled:true,cloudInbox:cloud};
  else if(path==='/api/cloud/state')data={csrfToken:'office-fixture',messages:[],macOnline:true,canExecute:true,threads:sessions.map(s=>({id:s.id,title:s.title}))};
  else if(path==='/api/bootstrap')data={csrfToken:'office-fixture',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'Fixture',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:'now'},adapters:[],messages:[],tasks:[]};
  else if(path==='/api/workspace/directory')data={projects:[{id:p,name:'办公项目',roots:['/fixture'],nativeProjectId:null}],sessions,observedAt:new Date().toISOString(),sync:{available:true,note:''}};
  else if(path==='/api/workspace/sessions'&&route.request().method()==='POST'){const body=route.request().postDataJSON(),id=crypto.randomUUID(),session={...sessions[0],id,nativeThreadId:id,title:body.title,projectId:body.projectId,updatedAt:new Date().toISOString()};sessions.push(session);data={session,connected:true,note:''};}
  else if(path.endsWith('/manager/preferences'))data={revision:0,grouping:'all'};
  else if(path.endsWith('/manager'))data={items:[],total:0,nextOffset:null,settings:{revision:0,pins:[],collections:[]},apps:[],collections:[],types:[],discoveryAvailable:true};
  else if(path.endsWith('/sync')){const detail=offlineSession({id,title:record.title});data={type:'snapshot',cursor:'v1',detail:{...detail,coverage:'complete',latestTurn:record.summary?.latestTurn,workspace:{sessionId:record.id,projectId:p,source:'live'},session:{...detail.session,cwd:'/fixture',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'原始内容 '+record.title,timestamp:null},...(long?[{id:'long',role:'assistant',kind:'agentMessage',text:Array.from({length:90},(_,i)=>`内容段落 ${i}：继续观察任务进展。`).join('\n\n'),timestamp:null}]:[])],totalItems:long?2:1}};}
  else if(path.endsWith('/bridge'))data={state:'ready',canSend:true,reason:''};
  else if(path.endsWith('/deliveries'))data=[];
  else if(path.endsWith('/queue'))data={threadId:id,activeTurnId:null,canSteer:false,items:[]};
  else if(path.endsWith('/interactions'))data={threadId:id,items:[],questionHistory:[]};
  else if(path.endsWith('/messages')){const body=route.request().postDataJSON();data={...body,id:'receipt',threadId:id,status:'accepted',queueId:null,turnId:null,createdAt:'now',updatedAt:'now',error:null};}
  else if(path.endsWith('/fork'))data={id:b,title:'会话 B',cwd:'/fixture',projectId:p,forkedFromId:a};
  else if(path.endsWith('/context'))data={text:'会话 A 的上下文'};
  else if(path.endsWith('/settings'))data={sessionId:id};
  else if(path.startsWith('/api/uw/'))data={threadId:id,messages:[],tasks:[],canSend:true};
  await route.fulfill({json:data});
 });return {page,posts,reads,errors,sessions};}
async function openInteractions(surface:Pick<Page,'getByRole'>){
 const entry=surface.getByRole('button',{name:/^会话交互/});
 const more=surface.getByRole('button',{name:'更多输入功能',exact:true});
 await expect.poll(async()=>await entry.isVisible()||await more.isVisible()).toBe(true);
 if(!await entry.isVisible())await more.click();
 await entry.click();
}
it('opens the original session directly with composer, attachments and interactions, without another application shell',async()=>{const{page,posts,errors}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?officeSession='+a+'&workspaceSession='+a+'&app=codex');
 const surface=page.getByRole('region',{name:'办公室会话'});await surface.waitFor();
 await surface.getByText('原始内容 会话 A',{exact:true}).waitFor();
 expect(await page.getByRole('navigation',{name:'应用切换'}).count()).toBe(0);
 await page.locator('.codex-composer textarea').fill('只发给会话 A');await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
 await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);expect(posts.find(p=>p.path.endsWith('/messages'))?.path).toContain(a);
 await openInteractions(page);
 await page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true}).waitFor();expect(errors).toEqual([]);
 }finally{await page.close();}},25000);
it.each(['codex','discussion'] as const)('opens a mobile %s notification in its exact project session without changing the desk',async source=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}};
 const {page,sessions,posts,errors}=await fixture(390,false,false,host);
 const native='44444444-4444-4444-8444-444444444444';
 sessions[1].nativeThreadId=native;
 sessions[1].pendingInteractionCount=2;
 await page.route('**/sessions/'+native+'/interactions*',route=>{
  const source=new URL(route.request().url()).searchParams.get('source');
  const items=source==='live'?[1,2].map(n=>({id:'approval-'+n,kind:'approval',threadId:native,title:'审批 '+n})):[];
  return route.fulfill({json:{threadId:native,source,items,questionHistory:[]}});
 });
 try{
  await page.goto(origin+'/?notificationSession='+(source==='codex'?native:b)+'&notificationSource='+source);
  const project=page.locator('.workspace-host:not([hidden]) .application-workspace');
  await project.getByText('原始内容 会话 B',{exact:true}).waitFor();
  expect(await page.getByRole('dialog',{name:/UW 助手/}).count()).toBe(0);
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  expect(new URL(page.url()).searchParams.get('app')).toBe('codex');
  expect(new URL(page.url()).searchParams.has('notificationSession')).toBe(false);
  expect(await page.locator('.office-inline-session .application-workspace:visible').count()).toBe(1);
  expect(host.layout.windows).toEqual([a]);
  expect(posts.filter(post=>post.path.endsWith('/messages'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it.each(['completed','inProgress'] as const)('keeps unopened %s sessions summary-only until selected',async status=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[b,a],positions:{}}};
 const {page,sessions}=await fixture(390,false,false,host);
 sessions[1].summary={...offlineSession({id:b,title:'会话 B'}).session,latestTurn:{id:'turn-b',ordinal:2,status,completedAt:new Date().toISOString()}};
 const reads:string[]=[];
 page.on('request',req=>{if(req.url().includes('/sessions/'+b+'/sync'))reads.push(req.method());});
 try{
  await office(page);
  await page.getByText('原始内容 会话 A',{exact:true}).waitFor();
  await page.evaluate(async id=>{
   const {dispatchSyncEvent}=await new Function('return import("/src/client/sync-events.ts")')();
   dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});
  },b);
  await page.waitForTimeout(700);expect(reads).toEqual([]);
  await selectOffice(page,'会话 B');await page.getByText('原始内容 会话 B',{exact:true}).waitFor();
  expect(reads.length).toBeGreaterThan(0);
 }finally{await page.close();}
},20000);

it('renders the saved notified reply on a fresh page before bootstrap or directory sync returns',async()=>{
 const {page,sessions}=await fixture(390);
 const snapshot=offlineSession({id:b,title:'会话 B'});
 const saved={...snapshot,session:{...snapshot.session,stateSource:'native'},items:[{id:'saved',role:'assistant',kind:'agentMessage',text:'已经在设备上的回复',timestamp:null}]};
 await page.addInitScript(({sessions,p,saved})=>{
  localStorage.setItem('butler:workspace-directory',JSON.stringify({projects:[{id:p,name:'办公项目',roots:[],nativeProjectId:null}],sessions,observedAt:new Date().toISOString(),sync:{available:true,note:''}}));
  localStorage.setItem('butler:offline-sessions:v2',JSON.stringify({at:Date.now(),entries:[saved]}));
 },{sessions,p,saved});
 let resume!:()=>void;const stall=new Promise<void>(done=>{resume=done;});
 await page.route(/\/api\/(bootstrap|workspace\/directory)\b/,async route=>{await stall;await route.fallback();});
 try{
  await page.goto(origin+'/?notificationSession='+b+'&notificationSource=codex');
  await page.locator('.workspace-host:not([hidden]) .application-workspace').getByText('已经在设备上的回复',{exact:true}).waitFor({timeout:4000});
 }finally{resume();await page.close();}
},15000);

it('opens the notified pinned session when the saved desk ends with a different session',async()=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[b,a],positions:{}}};
 const {page,sessions,reads}=await fixture(390,false,false,host);
 await page.addInitScript(layout=>localStorage.setItem('butler:town-layout:v1',JSON.stringify(layout)),host.layout);
 const native='44444444-4444-4444-8444-444444444444';
 sessions[1].nativeThreadId=native;
 try{
  // A real desk can arrive while the session directory is still being paged.
  await page.route('**/api/workspace/directory**',async route=>{
   await new Promise(resolve=>setTimeout(resolve,250));
   await route.fallback();
  });
  await page.goto(origin+'/?notificationSession='+native+'&notificationSource=codex');
  const office=page.locator('.workspace-host:not([hidden]) .application-workspace');
  await office.getByText('原始内容 会话 B',{exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  expect(host.layout.windows).toEqual([b,a]);
  expect(reads.filter(read=>read.path.includes(a)&&read.path.endsWith('/sync'))).toEqual([]);
 }finally{await page.close();}
},20000);

it('keeps an unmatched phone notification in the Office without opening another Session',async()=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}};
 const {page,posts}=await fixture(390,false,false,host);
 try{
  await page.goto(origin+'/?notificationSession=99999999-9999-4999-8999-999999999999&notificationSource=codex');
  const notice=page.getByRole('region',{name:'办公室通知'});
  await notice.getByRole('alert').getByText('当前办公室目录中没有这条通知对应的会话。').waitFor();
  expect(await page.locator('.codex-composer:visible').count()).toBe(0);
  await notice.getByRole('button',{name:'返回办公室'}).click();
  await page.locator('.office-inline-session').getByText('原始内容 会话 A',{exact:true}).waitFor();
  expect(host.layout.windows).toEqual([a]);
  expect(posts.filter(post=>post.path.endsWith('/messages'))).toEqual([]);
 }finally{await page.close();}
},20000);
it('does not replace a missing explicit session with the last opened task',async()=>{const{page,posts}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?officeSession=99999999-9999-4999-8999-999999999999&app=codex');
 await page.getByText('此会话已不在当前主机目录中。',{exact:true}).waitFor();expect(await page.locator('.codex-composer').count()).toBe(0);expect(posts).toEqual([]);
 }finally{await page.close();}},15000);

async function office(page:Page,freeWindows=false){await page.goto(origin+'/tests/fixtures/office-sessions.html');await page.getByRole('button',{name:'我的办公室',exact:true}).click();if(freeWindows)await overview(page);}
async function catalog(page:Page){const menu=page.getByRole('button',{name:'办公室会话列表',exact:true});await (await menu.isVisible()?menu:page.getByRole('button',{name:'办公室目录',exact:true})).click();}
async function add(page:Page,name:string){const add=page.getByRole('button',{name:'添加任务窗口',exact:true});if(await add.isVisible())await add.click();else if(await page.getByRole('button',{name:'选择任务支线',exact:true}).isVisible())await page.getByRole('button',{name:'选择任务支线',exact:true}).click();else{await catalog(page);await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'添加任务窗口',exact:true}).click();}await page.getByRole('button',{name:'添加 '+name,exact:true}).click();}
async function selectOffice(page:Page,name:string){await catalog(page);await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'查看 '+name,exact:true}).click();}
async function overview(page:Page){const tab=page.getByRole('tab',{name:'总览',exact:true});if(await tab.isVisible())await tab.click();else{await catalog(page);await page.getByRole('button',{name:'查看办公室总览',exact:true}).click();}}
async function resetPhoneZoom(page:Page){await catalog(page);await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'恢复办公室缩放',exact:true}).click();}
const scale=(page:Page)=>page.locator('.office-desktop').getAttribute('data-office-scale');
const frame=(page:Page,name:string)=>page.frameLocator(`iframe[title="完整会话 ${name}"]`);
const conversation=(page:Page,name:string)=>page.getByRole('article',{name:'任务窗口 '+name,exact:true});
it.each([390,1440])('shows only shared desk membership, not unrelated unread sessions, at width %s',async width=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}};
 const {page,sessions}=await fixture(width,false,false,host);
 sessions[1].title='未命名会话';sessions[1].pendingInteractionCount=1;
 sessions[1].summary={...offlineSession({id:b,title:'未命名会话'}).session,latestTurn:{id:'other-complete',ordinal:2,status:'completed',completedAt:new Date().toISOString()}};
 await page.addInitScript(id=>localStorage.setItem('butler:codex-session-attention:v1',JSON.stringify({version:1,since:1,receipts:[['codex:'+id,{turnId:'before',ordinal:1}]],viewed:[]})),b);
 try{await office(page);await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();await catalog(page);
  const list=page.getByRole('dialog',{name:'办公室目录',exact:true});
  expect(await list.getByRole('button',{name:'查看 会话 A',exact:true}).count()).toBe(1);
  expect(await list.getByRole('button',{name:'查看 未命名会话',exact:true}).count()).toBe(0);
  expect(host.layout.windows).toEqual([a]);
 }finally{await page.close();}
},20000);

it.each([['chromium',false],['chromium',true],['webkit',false]] as const)('%s: acknowledges only a visible completed reply with follow-scroll paused, sharing it with another Office (initially offscreen: %s)',async(engine,initiallyOffscreen)=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[b,a],positions:{}}};
 const phoneBrowser=engine==='webkit'?await webkit.launch({headless:true}):browser;
 const phone=await fixture(390,false,false,host,phoneBrowser),desktop=await fixture(1440,false,false,host);
 if(engine==='webkit')phone.page.setDefaultNavigationTimeout(20000);
 let turn={id:'visible-completion',ordinal:2,status:'inProgress',completedAt:undefined as string|undefined};
 let receipts:any[]=[];let phoneCompletions=0;
 for(const device of [phone,desktop]){
  device.sessions[0].summary={...offlineSession({id:a,title:'会话 A'}).session,latestTurn:turn as any};
  await device.page.route('**/api/workspace/session-reads',async route=>{if(route.request().method()==='POST')receipts=route.request().postDataJSON().receipts;await route.fulfill({json:{receipts}});});
  await device.page.route('**/api/workspace/sessions/'+a+'/sync?*',async route=>{
   if(device===phone&&turn.status==='completed')phoneCompletions++;
   const detail=offlineSession({id:a,title:'会话 A'});
   await route.fulfill({json:{type:'snapshot',cursor:turn.status,detail:{...detail,coverage:'partial',latestTurn:turn,items:[{id:'older',turnId:'old-turn',role:'assistant',kind:'agentMessage',text:'更早的内容\n\n'.repeat(80),timestamp:null},{id:'final',turnId:turn.id,assistantPhase:'final',role:'assistant',kind:'agentMessage',text:'已完成并验证这次任务',timestamp:null}],totalItems:2}}});
  });
 }
 try{
  await office(desktop.page);await conversation(desktop.page,'会话 A').getByText('已完成并验证这次任务',{exact:true}).waitFor();await catalog(desktop.page);
  await office(phone.page);const body=conversation(phone.page,'会话 A');await body.getByText('已完成并验证这次任务',{exact:true}).waitFor();
  await phone.page.addStyleTag({content:'.history-bottom {padding-bottom:180px !important}'});
  const viewport=body.locator('.main-body');
  await viewport.evaluate(el=>{el.scrollTop=el.scrollHeight-el.clientHeight;});
  await viewport.hover();await phone.page.mouse.wheel(0,-80);
  await body.getByRole('button',{name:'回到最新消息',exact:true}).waitFor();
  expect(await body.getByText('已完成并验证这次任务',{exact:true}).evaluate(el=>{const rect=el.getBoundingClientRect(),root=el.closest('.main-body')!.getBoundingClientRect();return rect.top>=root.top&&rect.bottom<=root.bottom;})).toBe(true);
  const visibleTop=await viewport.evaluate(el=>el.scrollTop);
  if(initiallyOffscreen){await phone.page.mouse.wheel(0,-400);await expect.poll(()=>viewport.evaluate(el=>el.scrollTop)).toBeLessThan(visibleTop-300);}
  turn.status='completed';turn.completedAt=new Date().toISOString();
  await desktop.page.evaluate(()=>window.dispatchEvent(new Event('online')));
  const remoteRow=desktop.page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'查看 会话 A',exact:true});
  await expect.poll(()=>remoteRow.getByRole('img',{name:'任务已完成，未查看',exact:true}).count(),{timeout:7000}).toBe(1);
  await phone.page.evaluate(()=>window.dispatchEvent(new Event('online')));
  if(initiallyOffscreen){
   await expect.poll(()=>phoneCompletions,{timeout:7000}).toBeGreaterThan(0);
   await phone.page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   expect(receipts).toEqual([]);
   await viewport.evaluate((el,top)=>{el.scrollTop=top;},visibleTop);
  }
  await expect.poll(()=>receipts,{timeout:7000}).toEqual([{sessionId:'codex:'+a,turnId:turn.id,ordinal:2}]);
  await expect.poll(()=>remoteRow.getByRole('img',{name:'任务已完成，未查看',exact:true}).count(),{timeout:7000}).toBe(0);
 }finally{await phone.page.close();await desktop.page.close();if(phoneBrowser!==browser)await phoneBrowser.close();}
},45000);
it.each([390,1440])('switches Office sessions from the project cache while the host response waits at width %s',async(width)=>{
 const {page,sessions,reads}=await fixture(width,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{}}});
 sessions[0].pendingInteractionCount=3;
 sessions[0].summary={...offlineSession({id:a,title:'会话 A'}).session,latestTurn:{id:'running-a',ordinal:1,status:'inProgress'}};
 let release=()=>{};
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html');
  await page.evaluate(async ids=>{
   const browserImport=(path:string)=>new Function('path','return import(path)')(path);
   const [{workspaceSessionCache},{offlineSession}]=await Promise.all([browserImport('/src/client/workspace-session-cache.ts'),browserImport('/src/client/cloud-session.ts')]);
   for(const [id,title] of ids){
    await workspaceSessionCache().read(id,new AbortController().signal);
    const detail=offlineSession({id,title});
    workspaceSessionCache().remember({...detail,items:[{id:'cached-'+id,role:'assistant',kind:'agentMessage',text:'项目缓存 '+title,timestamp:null}]});
   }
  },[[a,'会话 A'],[b,'会话 B']]);
  await page.route('**/api/**/sync**',async route=>{await waiting;await route.fallback();});
  await page.evaluate(async()=>{const {workspaceSessionCache}=await new Function('return import("/src/client/workspace-session-cache.ts")')();workspaceSessionCache().invalidate('11111111-1111-4111-8111-111111111111');workspaceSessionCache().invalidate('22222222-2222-4222-8222-222222222222');});
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  const conversation=page.locator('.office-session-window:visible');
  await conversation.getByText('项目缓存 会话 B',{exact:true}).waitFor({timeout:2000});
  await catalog(page);
  const row=page.getByRole('button',{name:'查看 会话 A',exact:true});
  expect(await row.getByRole('img',{name:'运行中',exact:true}).count()).toBe(1);
  const badge=row.getByRole('status',{name:'3 项待你处理'});
  expect(await badge.textContent()).toBe('3');
  const size=await badge.boundingBox();
  expect(size?.width).toBeCloseTo(size?.height??0,0);
  expect(await row.getByText('进行中',{exact:true}).count()).toBe(0);
  await row.click();
  await conversation.getByText('项目缓存 会话 A',{exact:true}).waitFor({timeout:1000});
  expect(await page.locator('.office-session-window iframe').count()).toBe(0);
  expect(reads.filter(read=>read.frame.includes('officeSession=')).length).toBe(0);
 }finally{release();await page.close();}
},15000);
it.each([390,1440])('opens the same project Session through Office and a room while refresh waits at width %s',async width=>{
 const {page,reads,posts,errors}=await fixture(width,false,false,{revision:1,layout:{version:1,columns:2,windows:[a,b],positions:{},assignments:{}}});
 let release=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1&drafts=1');
  await page.getByRole('button',{name:'测试项目视图',exact:true}).click();
  const project=page.locator('[data-project-draft]');
  await project.getByText('原始内容 会话 A',{exact:true}).waitFor();
  await project.locator('.codex-composer textarea').fill('项目里的同一份草稿');
  await page.route('**/api/**/sync**',async route=>{await gate;await route.fallback();});
  await page.evaluate(async()=>{const {workspaceSessionCache}=await new Function('return import("/src/client/workspace-session-cache.ts")')();workspaceSessionCache().invalidate('11111111-1111-4111-8111-111111111111');});
  await page.getByRole('button',{name:'测试项目视图',exact:true}).click();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();await selectOffice(page,'会话 A');
  const officeView=conversation(page,'会话 A');
  await officeView.getByText('原始内容 会话 A',{exact:true}).waitFor({timeout:1000});
  expect(await officeView.locator('.codex-composer textarea').inputValue()).toBe('项目里的同一份草稿');
  await officeView.locator('.codex-composer textarea').fill('从办公室接着编辑');
  await catalog(page);await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('navigation',{name:'城镇与办公室'}).getByRole('button',{name:'城镇',exact:true}).click();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();
  await page.getByRole('button',{name:'房间会话列表',exact:true}).click();await page.getByRole('dialog',{name:'房间目录',exact:true}).getByRole('button',{name:'查看 会话 A',exact:true}).click();
  const room=page.locator('.town-room-detail');
  await room.getByText('原始内容 会话 A',{exact:true}).waitFor({timeout:1000});
  expect(await room.locator('.codex-composer textarea').inputValue()).toBe('从办公室接着编辑');
  expect(reads.filter(read=>read.frame.includes('officeSession='))).toEqual([]);
  expect(posts.filter(post=>post.path.endsWith('/messages')||post.path==='/api/workspace/sessions')).toEqual([]);
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},20000);
async function front(page:Page,name:string){await page.getByRole('button',{name:'移动窗口 '+name,exact:true}).click({position:{x:12,y:14}});}
it('uses the surrounding page for freely spread windows instead of a second scrolling box',async()=>{const{page}=await fixture();try{
 await page.addInitScript(({a,b})=>{if(window===window.top)localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,windows:[a,b],positions:{[a]:{x:16,y:16,width:700,height:1200},[b]:{x:1500,y:1400,width:600,height:700}}}));},{a,b});
 await office(page,true);await frame(page,'会话 A').locator('.codex-composer textarea').waitFor();
 const town=page.locator('.town-workspace'),desk=page.locator('.office-desktop');await town.evaluate(el=>{el.scrollTop=0;});
 const bounds=(await desk.boundingBox())!;await page.mouse.move(bounds.x+950,Math.max(360,bounds.y+100));const before=await town.evaluate(el=>el.scrollTop);await page.mouse.wheel(0,350);
 await expect.poll(()=>town.evaluate(el=>el.scrollTop)).toBeGreaterThan(before+100);expect(await desk.evaluate(el=>el.scrollTop)).toBe(0);
 const distant=page.getByRole('button',{name:'移动窗口 会话 B',exact:true});await distant.scrollIntoViewIfNeeded();const target=(await distant.boundingBox())!;
 expect(target.y).toBeGreaterThanOrEqual(0);expect(target.y+target.height).toBeLessThanOrEqual(1000);expect(target.x).toBeGreaterThanOrEqual(0);expect(target.x+target.width).toBeLessThanOrEqual(1440);
 expect(await town.evaluate(el=>el.scrollLeft)).toBeGreaterThan(200);expect(await desk.evaluate(el=>el.scrollLeft)).toBe(0);
 }finally{await page.close();}},20000);
it('lets the town map hand vertical wheel scrolling to its surrounding page',async()=>{const{page}=await fixture(390);try{
 await page.setViewportSize({width:390,height:650});await page.goto(origin+'/tests/fixtures/office-sessions.html',{waitUntil:'domcontentloaded'});
 const map=page.locator('.town-map-scroll'),town=page.locator('.town-workspace');await map.waitFor();
 await map.hover();
 const {top,max}=await town.evaluate(el=>({top:el.scrollTop,max:el.scrollHeight-el.clientHeight}));
 const direction=top>max/2?-1:1;
 // Hover scrolls the map into view. Wheel toward the longer visible scroll range.
 expect(Math.max(top,max-top)).toBeGreaterThan(40);
 await page.mouse.wheel(0,320*direction);
 await expect.poll(async()=>((await town.evaluate(el=>el.scrollTop))-top)*direction).toBeGreaterThan(40);
 }finally{await page.close();}},30000);
it('maps two original sessions with separate composers and interaction owners',async()=>{const{page,posts,errors}=await fixture();try{
 await office(page,true);await add(page,'会话 A');await frame(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();await add(page,'会话 B');await frame(page,'会话 B').getByText('原始内容 会话 B',{exact:true}).waitFor();
 for(const name of ['会话 A','会话 B']){await front(page,name);const child=frame(page,name);await child.locator('.codex-composer textarea').fill(name+' 的要求');await child.getByRole('button',{name:'发送到原会话',exact:true}).click();await openInteractions(child);await child.getByRole('dialog',{name:'会话交互 · '+name,exact:true}).waitFor();}
 await expect.poll(()=>posts.filter(r=>r.path.endsWith('/messages')).length).toBe(2);
 const sent=posts.filter(r=>r.path.endsWith('/messages'));expect(sent[0].path).toContain(a);expect(sent[0].body.text).toBe('会话 A 的要求');expect(sent[1].path).toContain(b);expect(sent[1].body.text).toBe('会话 B 的要求');expect(errors).toEqual([]);
 }finally{await page.close();}},30000);
it('moves and resizes freely, restores after maximizing and keeps the same loaded document',async()=>{const{page,errors}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').fill('保持草稿');
 const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true}),initial=(await win.boundingBox())!;
 const marker=await child.locator('body').evaluate(()=>{(window as any).officeDocumentMarker=Math.random();return (window as any).officeDocumentMarker;});
 const title=(await page.getByRole('button',{name:'移动窗口 会话 A',exact:true}).boundingBox())!;await page.mouse.move(title.x+45,title.y+14);await page.mouse.down();await page.mouse.move(title.x+165,title.y+94,{steps:5});await page.mouse.up();
 const moved=(await win.boundingBox())!;expect(moved.x-initial.x).toBeCloseTo(120,0);expect(moved.y-initial.y).toBeCloseTo(80,0);
 const handle=page.getByRole('button',{name:'调整窗口大小 会话 A 右下',exact:true});await handle.scrollIntoViewIfNeeded();const point=(await handle.boundingBox())!;await page.mouse.move(point.x+point.width/2,point.y+point.height/2);await page.mouse.down();await page.mouse.move(point.x+point.width/2+90,point.y+point.height/2+50,{steps:5});await page.mouse.up();
 const resized=(await win.boundingBox())!;expect(resized.width-moved.width).toBeCloseTo(90,0);expect(resized.height-moved.height).toBeCloseTo(50,0);
 await page.getByRole('button',{name:'放大任务窗口 会话 A',exact:true}).click();await page.getByRole('button',{name:'还原任务窗口 会话 A',exact:true}).click();
 expect((await win.boundingBox())!.width).toBeCloseTo(resized.width,0);expect(await child.locator('.codex-composer textarea').inputValue()).toBe('保持草稿');expect(await child.locator('body').evaluate(()=>(window as any).officeDocumentMarker)).toBe(marker);
 await page.reload();
 // The saved desk opens directly in its selected conversation after a reload.
 await page.getByRole('region',{name:'多任务办公室',exact:true}).waitFor();
 await overview(page);expect((await win.boundingBox())!.width).toBeCloseTo(resized.width,0);expect(errors).toEqual([]);
 }finally{await page.close();}},25000);
it('removes only the mapping and reuses its draft while rejecting unrelated frame messages',async()=>{const{page,posts}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').fill('未发送草稿');await add(page,'会话 B');await frame(page,'会话 B').locator('.codex-composer textarea').waitFor();
 await frame(page,'会话 B').locator('body').evaluate((_,id)=>window.parent.frames[0].postMessage({type:'cloustra-office-active',sessionId:id,active:false},location.origin),a);
 expect(await child.locator('.office-session-page').getAttribute('data-office-active')).toBe('true');
 await front(page,'会话 A');await page.getByRole('button',{name:'移除任务窗口 会话 A',exact:true}).click();expect(await page.getByRole('article',{name:'任务窗口 会话 A'}).isVisible()).toBe(false);
 await expect.poll(()=>child.locator('.office-session-page').getAttribute('data-office-active')).toBe('false');
 await add(page,'会话 A');expect(await child.locator('.codex-composer textarea').inputValue()).toBe('未发送草稿');expect(posts).toEqual([]);
 await page.getByRole('button',{name:'测试办公室可见',exact:true}).click();await expect.poll(()=>child.locator('.office-session-page').getAttribute('data-office-active')).toBe('false');
 }finally{await page.close();}},25000);
it('keeps phone controls reachable and persists keyboard size changes',async()=>{const{page,errors}=await fixture(390);try{
 await office(page);await add(page,'会话 A');await conversation(page,'会话 A').locator('.codex-composer textarea').waitFor();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await overview(page);
 const win=page.getByRole('article',{name:'任务窗口 会话 A'}),before=(await win.boundingBox())!;
 await page.getByRole('button',{name:'调整窗口大小 会话 A 右下',exact:true}).press('ArrowRight');expect((await win.boundingBox())!.width).toBeGreaterThan(before.width);
 await page.getByRole('button',{name:'放大任务窗口 会话 A',exact:true}).click();expect((await win.boundingBox())!.width).toBeLessThanOrEqual(390);expect(errors).toEqual([]);
 }finally{await page.close();}},20000);

it('scrolls a session history under the pointer without scrolling the office',async()=>{const{page}=await fixture(1440,true);try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A'),history=child.locator('.main-body');await child.getByText('内容段落 89', {exact:false}).waitFor();
 await history.evaluate(el=>{el.scrollTop=0;});await history.click({position:{x:80,y:80}});const outer=await page.locator('.town-workspace').evaluate(el=>el.scrollTop);
 await page.mouse.wheel(0,320);await expect.poll(()=>history.evaluate(el=>el.scrollTop)).toBeGreaterThan(100);
 expect(await page.locator('.town-workspace').evaluate(el=>el.scrollTop)).toBe(outer);
 }finally{await page.close();}},20000);
it('keeps a wide session composer inside its window while its history scrolls',async()=>{const{page}=await fixture(1920,true);try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.getByText('内容段落 89',{exact:false}).waitFor();
 const size=await child.locator('.codex-composer').evaluate(el=>({width:innerWidth,height:innerHeight,bottom:el.getBoundingClientRect().bottom}));
 expect(size.width).toBeGreaterThan(820);expect(size.bottom).toBeLessThanOrEqual(size.height);
 const history=child.locator('.main-body');await history.evaluate(el=>{el.scrollTop=0;});await history.click({position:{x:80,y:80}});await page.mouse.wheel(0,300);await expect.poll(()=>history.evaluate(el=>el.scrollTop)).toBeGreaterThan(100);
 }finally{await page.close();}},15000);
it('preserves original context and fork actions without changing the mapped session',async()=>{const{page,posts}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').fill('原会话草稿');
 expect(await child.locator('.codex-composer [aria-label^="会话交互"],.codex-composer [aria-label="会话设置"]').count()).toBe(0);
 await child.locator('.topbar').getByRole('button',{name:'会话设置',exact:true}).click();
 await child.locator('.uw-settings-pane .session-details>summary').click();
 await child.getByRole('button',{name:'复制到云舱草稿',exact:true}).click();await expect.poll(()=>page.locator('body').getAttribute('data-imported-context')).toBe('会话 A 的上下文');
 await child.getByRole('button',{name:'创建会话分支',exact:true}).click();await expect.poll(()=>page.locator('body').getAttribute('data-opened-thread')).toBe(b);
 expect(await child.locator('.codex-composer textarea').inputValue()).toBe('原会话草稿');expect(posts.find(p=>p.path.endsWith('/fork'))?.path).toContain(a);
 }finally{await page.close();}},20000);

it.each([false,true])('pauses retained session and interaction network reads, then resumes the same document (cloud=%s)',async cloud=>{const{page,reads}=await fixture(1440,false,cloud);try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').fill('保留草稿');
 await openInteractions(child);await child.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true}).waitFor();
 await page.getByRole('button',{name:'移除任务窗口 会话 A',exact:true}).click();await expect.poll(()=>child.locator('.office-session-page').getAttribute('data-office-active')).toBe('false');
 await page.waitForTimeout(600);const count=()=>reads.filter(r=>r.frame.includes('officeSession='+a)).length,before=count();
 await page.waitForTimeout(31000);expect(reads.filter(r=>r.frame.includes('officeSession='+a)).slice(before).map(r=>r.path)).toEqual([]);
 await add(page,'会话 A');await expect.poll(count).toBeGreaterThan(before);expect(await child.locator('.codex-composer textarea').inputValue()).toBe('保留草稿');
 }finally{await page.close();}},45000);
it('keeps the interaction window inside the office session',async()=>{const{page}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.getByText('原始内容 会话 A',{exact:true}).waitFor();
 await openInteractions(child);
 const dialog=child.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});await dialog.waitFor();
 expect(await dialog.getByRole('button',{name:/^(独立打开|最大化窗口)$/}).count()).toBe(0);
 await dialog.getByRole('button',{name:'关闭会话交互',exact:true}).click();
 expect(await dialog.count()).toBe(0);
 }finally{await page.close();}},18000);

it('routes original tool navigation to the owning application',async()=>{const{page}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').waitFor();
 await child.locator('body').evaluate("(async () => {const {openChatGptBrowser}=await import('/src/client/chatgpt-browser-navigation.ts');openChatGptBrowser('11111111-1111-4111-8111-111111111111');})()");
 await expect.poll(()=>page.locator('body').getAttribute('data-navigation')).toBe(JSON.stringify({type:'butler:open-chatgpt-browser',detail:{computer:'',sessionId:a}}));
 await child.locator('body').evaluate("(async()=>{const {openInPaint}=await import('/src/client/paint-events.ts');openInPaint({id:'fixture',threadId:'11111111-1111-4111-8111-111111111111',name:'picture.png',downloadUrl:'/api/uw/documents/fixture/download'});})()");
 await expect.poll(async()=>JSON.parse((await page.locator('body').getAttribute('data-navigation'))!).type).toBe('butler-paint-open');
 await child.locator('body').evaluate(()=>window.dispatchEvent(new Event('butler:setup-open')));await expect.poll(async()=>JSON.parse((await page.locator('body').getAttribute('data-navigation'))!).type).toBe('butler:setup-open');
 }finally{await page.close();}},20000);

it('accepts the first composer click without activating the whole window',async()=>{const{page,posts}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A'),input=child.locator('.codex-composer textarea');await input.waitFor();
 const box=(await input.boundingBox())!;await page.mouse.click(box.x+40,box.y+20);await page.keyboard.type('直接输入');
 expect(await input.inputValue()).toBe('直接输入');await child.getByRole('button',{name:'发送到原会话',exact:true}).click();
 await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);expect(posts.find(p=>p.path.endsWith('/messages'))?.body.text).toBe('直接输入');
 }finally{await page.close();}},15000);
it('requires a content click for history scrolling and keeps both history boundaries inside the window',async()=>{const{page}=await fixture(1440,true);try{
 await page.addInitScript(id=>localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,windows:[id],positions:{[id]:{x:8,y:8,width:700,height:650}}})),a);
 await page.setViewportSize({width:1440,height:760});await office(page,true);const child=frame(page,'会话 A'),history=child.locator('.main-body'),town=page.locator('.town-workspace');await child.getByText('内容段落 89',{exact:false}).waitFor();
 // Add outer room without changing the session's viewport or its native scroll container.
 await page.locator('.office-desktop-plane').evaluate(el=>{(el as HTMLElement).style.height='1800px';});
 await history.evaluate(el=>{el.scrollTop=100;});await history.hover();await page.mouse.wheel(0,160);
 await expect.poll(()=>town.evaluate(el=>el.scrollTop)).toBeGreaterThan(60);expect(await history.evaluate(el=>el.scrollTop)).toBe(100);
 await town.evaluate(el=>{el.scrollTop=0;});await history.click({position:{x:80,y:80}});await page.waitForTimeout(450);await page.mouse.wheel(0,180);
 await expect.poll(()=>history.evaluate(el=>el.scrollTop)).toBeGreaterThan(180);expect(await town.evaluate(el=>el.scrollTop)).toBe(0);
 await history.evaluate(el=>{el.scrollTop=el.scrollHeight-el.clientHeight-20;});await page.waitForTimeout(450);await page.mouse.wheel(0,400);await page.waitForTimeout(150);expect(await town.evaluate(el=>el.scrollTop)).toBe(0);
 for(const edge of ['bottom','top']){await history.evaluate((el,edge)=>{el.scrollTop=edge==='bottom'?el.scrollHeight:0;},edge);await page.waitForTimeout(450);await page.mouse.wheel(0,edge==='bottom'?180:-180);await page.waitForTimeout(150);expect(await town.evaluate(el=>el.scrollTop)).toBe(0);}
 await history.evaluate(el=>{el.scrollTop=100;});await child.locator('.codex-composer textarea').hover();await page.waitForTimeout(450);await page.mouse.wheel(0,120);await page.waitForTimeout(150);expect(await history.evaluate(el=>el.scrollTop)).toBe(100);
 await town.evaluate(el=>{el.scrollTop=0;});await history.hover();await page.waitForTimeout(450);await page.mouse.wheel(0,160);await expect.poll(()=>town.evaluate(el=>el.scrollTop)).toBeGreaterThan(60);expect(await history.evaluate(el=>el.scrollTop)).toBe(100);
 await town.evaluate(el=>{el.scrollTop=0;});await history.click({position:{x:80,y:80}});await page.mouse.move(1100,350);await page.waitForTimeout(450);await page.mouse.wheel(0,160);await expect.poll(()=>town.evaluate(el=>el.scrollTop)).toBeGreaterThan(60);expect(await history.evaluate(el=>el.scrollTop)).toBe(100);
 }finally{await page.close();}},20000);
it('commits the first drag of an unfocused window without snapping back after delayed frame focus',async()=>{const{page}=await fixture();try{
 await office(page,true);await add(page,'会话 A');await add(page,'会话 B');await frame(page,'会话 B').locator('.codex-composer textarea').waitFor();
 const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true}),grip=page.getByRole('button',{name:'移动窗口 会话 A',exact:true});
 for(let i=0;i<8;i++){const before=(await win.boundingBox())!,point=(await grip.boundingBox())!;await page.mouse.move(point.x+30,point.y+12);await page.mouse.down();await page.mouse.move(point.x+60,point.y+32,{steps:3});await page.mouse.up();
 await frame(page,'会话 B').locator('body').evaluate((_,id)=>window.parent.postMessage({type:'cloustra-office-focus',sessionId:id},location.origin),b);
 await expect.poll(async()=>Math.round((await win.boundingBox())!.x-before.x)).toBe(30);expect(Math.round((await win.boundingBox())!.y-before.y)).toBe(20);
 }
 }finally{await page.close();}},20000);
it('shares windows and geometry between independent device contexts, including reload and removal',async()=>{
 const host={revision:0,layout:null as any},one=await fixture(1920,false,false,host),two=await fixture(1100,false,false,host);
 try{await office(one.page,true);await add(one.page,'会话 A');const win1=one.page.getByRole('article',{name:'任务窗口 会话 A',exact:true});await expect.poll(()=>host.layout?.windows.length).toBe(1);
 await office(two.page,true);const win2=two.page.getByRole('article',{name:'任务窗口 会话 A',exact:true});await win2.waitFor();expect((await win2.boundingBox())!.width).toBe((await win1.boundingBox())!.width);
 await one.page.getByRole('button',{name:'移动窗口 会话 A',exact:true}).press('ArrowRight');await expect.poll(async()=>win2.evaluate(el=>(el as HTMLElement).style.left),{timeout:7000}).toBe(await win1.evaluate(el=>(el as HTMLElement).style.left));
 await two.page.reload();await two.page.getByRole('region',{name:'多任务办公室',exact:true}).waitFor();await overview(two.page);expect(await win2.evaluate(el=>(el as HTMLElement).style.left)).toBe(await win1.evaluate(el=>(el as HTMLElement).style.left));
 await two.page.getByRole('button',{name:'移除任务窗口 会话 A',exact:true}).click();await expect.poll(()=>win1.isVisible(),{timeout:7000}).toBe(false);
 expect(one.errors).toEqual([]);expect(two.errors).toEqual([]);
 }finally{await one.page.close();await two.page.close();}
},25000);
it('keeps a scrolled window under the pointer on the first drag',async()=>{const{page}=await fixture();try{
 await page.addInitScript(id=>localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,windows:[id],positions:{[id]:{x:8,y:450,width:700,height:1200}}})),a);
 await page.setViewportSize({width:1440,height:700});await office(page,true);await frame(page,'会话 A').locator('.codex-composer textarea').waitFor();const town=page.locator('.town-workspace');await town.evaluate(el=>{el.scrollTop=350;});
 const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true}),grip=page.getByRole('button',{name:'移动窗口 会话 A',exact:true}),before=(await win.boundingBox())!,point=(await grip.boundingBox())!;
 await page.mouse.move(point.x+40,point.y+12);await page.mouse.down();await page.mouse.move(point.x+80,point.y+92,{steps:8});await page.mouse.up();
 await expect.poll(async()=>Math.round((await win.boundingBox())!.y-before.y)).toBe(80);expect(Math.round((await win.boundingBox())!.x-before.x)).toBe(40);
 }finally{await page.close();}},15000);

it('uses phone tabs and the office directory without changing shared window bounds or remounting drafts',async()=>{const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{[a]:{x:120,y:200,width:900,height:700},[b]:{x:1100,y:250,width:800,height:650}}}},original=JSON.stringify(host.layout.positions),{page}=await fixture(390,false,false,host);try{
 await office(page);await selectOffice(page,'会话 A');const child=conversation(page,'会话 A');await child.locator('.codex-composer textarea').fill('手机草稿');await child.locator('.application-workspace').evaluate(()=>{(window as any).phoneMarker='retained';});
 const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true});expect((await win.boundingBox())!.width).toBeLessThanOrEqual(390);
 await selectOffice(page,'会话 B');expect(await win.isVisible()).toBe(false);
 await overview(page);await page.locator('.town-workspace').evaluate(el=>{el.scrollTop=250;el.scrollLeft=250;});
 await page.getByRole('button',{name:'办公室目录',exact:true}).click();await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'查看 会话 A',exact:true}).click();
 expect(await page.locator('.town-workspace').evaluate(el=>[el.scrollTop,el.scrollLeft])).toEqual([0,0]);expect(await child.locator('.codex-composer textarea').inputValue()).toBe('手机草稿');expect(await child.locator('.application-workspace').evaluate(()=>(window as any).phoneMarker)).toBe('retained');expect(JSON.stringify(host.layout.positions)).toBe(original);
 }finally{await page.close();}},20000);
it('zooms from inside a session and keeps desktop drag distances correct at the new scale',async()=>{const{page}=await fixture();try{
 await office(page,true);await add(page,'会话 A');const child=frame(page,'会话 A');await child.locator('.codex-composer textarea').waitFor();
 await child.locator('.main-body').dispatchEvent('wheel',{deltaY:300,ctrlKey:true,bubbles:true,cancelable:true});await expect.poll(()=>page.getByRole('button',{name:'恢复办公室缩放',exact:true}).textContent()).not.toBe('100%');
 const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true}),grip=page.getByRole('button',{name:'移动窗口 会话 A',exact:true}),before=(await win.boundingBox())!,point=(await grip.boundingBox())!;
 await page.mouse.move(point.x+30,point.y+15);await page.mouse.down();await page.mouse.move(point.x+90,point.y+55,{steps:4});await page.mouse.up();expect((await win.boundingBox())!.x-before.x).toBeCloseTo(60,0);expect((await win.boundingBox())!.y-before.y).toBeCloseTo(40,0);
 await page.getByRole('button',{name:'恢复办公室缩放',exact:true}).click();expect(await page.getByRole('button',{name:'恢复办公室缩放',exact:true}).textContent()).toBe('100%');
 await page.evaluate(id=>window.postMessage({type:'cloustra-office-zoom',sessionId:id,factor:2,x:100,y:100},location.origin),a);await page.waitForTimeout(100);expect(await page.getByRole('button',{name:'恢复办公室缩放',exact:true}).textContent()).toBe('100%');
 }finally{await page.close();}},18000);

it('handles real two-finger pinches inside the phone session and overview without a reload or accidental selection',async()=>{const{page,errors}=await fixture(390);try{
 await page.setViewportSize({width:390,height:844});await office(page);await add(page,'会话 A');const child=conversation(page,'会话 A');await child.locator('.codex-composer textarea').fill('双指草稿');
 const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
 const pinch=async(x:number,y:number,start:number,end:number)=>{const touches=(d:number)=>[{x:x-d/2,y,id:1},{x:x+d/2,y,id:2}];await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:touches(start)});for(let i=1;i<=4;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:touches(start+(end-start)*i/4)});await page.waitForTimeout(40);}await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
 const history=(await child.locator('.main-body').boundingBox())!;await pinch(180,history.y+80,100,160);
 await expect.poll(()=>scale(page)).toBe('160');expect(await child.locator('.codex-composer textarea').inputValue()).toBe('双指草稿');
 await resetPhoneZoom(page);await page.screenshot({path:'.superpowers/sdd/2026-11-06-office-mobile/phone.png'});
 await overview(page);const cover=(await page.getByRole('button',{name:'查看 会话 A',exact:true}).boundingBox())!;await pinch(180,cover.y+80,160,100);
 await expect.poll(()=>page.getByRole('button',{name:'恢复办公室缩放',exact:true}).textContent()).toBe('63%');expect(await page.getByRole('tab',{name:'总览',exact:true}).getAttribute('aria-selected')).toBe('true');
 await page.waitForTimeout(420);await page.getByRole('button',{name:'恢复办公室缩放',exact:true}).click();const win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true}),position=await win.evaluate(el=>[(el as HTMLElement).style.left,(el as HTMLElement).style.top]),title=(await page.getByRole('button',{name:'移动窗口 会话 A',exact:true}).boundingBox())!;await pinch(150,title.y+15,80,100);expect(await win.evaluate(el=>[(el as HTMLElement).style.left,(el as HTMLElement).style.top])).toEqual(position);await page.waitForTimeout(420);await page.getByRole('button',{name:'查看 会话 A',exact:true}).click();expect(await win.isVisible()).toBe(true);expect(await page.locator('.town-office').getAttribute('class')).toContain('is-conversation');expect(await child.locator('.codex-composer textarea').inputValue()).toBe('双指草稿');expect(errors).toEqual([]);
 }finally{await page.close();}},25000);

it('puts phone office navigation and tools inside the session drawer and fills the screen',async()=>{const{page}=await fixture(390);try{
 await page.setViewportSize({width:390,height:844});await office(page);await add(page,'会话 A');const child=conversation(page,'会话 A');await child.locator('.codex-composer textarea').fill('菜单切换保留草稿');
 expect(await page.locator('.town-mobile-nav').isVisible()).toBe(false);
 const win=(await page.getByRole('article',{name:'任务窗口 会话 A',exact:true}).boundingBox())!;expect(win.y).toBeLessThan(35);expect(Math.ceil(win.y+win.height)).toBe(844);
 expect(await page.locator('.office-phone-height-handle').count()).toBe(0);expect(await page.locator('.town-workspace').evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
 await catalog(page);const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});await drawer.getByRole('navigation',{name:'切换应用',exact:true}).waitFor();expect(await drawer.getByRole('button',{name:'跨设备剪贴板',exact:true}).isVisible()).toBe(true);await drawer.getByLabel('更多工具',{exact:true}).click();expect(await drawer.locator('.mobile-connection-status').isVisible()).toBe(true);await drawer.getByLabel('更多工具',{exact:true}).click();
 await drawer.getByRole('button',{name:'切换到项目',exact:true}).click();expect(await drawer.isVisible()).toBe(false);expect(await page.locator('body').getAttribute('data-switched-application')).toBe('codex');expect(await child.locator('.codex-composer textarea').inputValue()).toBe('菜单切换保留草稿');await page.screenshot({path:'.local/office-phone-fit/phone.png'});await catalog(page);await page.screenshot({path:'.local/office-phone-fit/menu.png'});
 }finally{await page.close();}},18000);

for(const engine of [process.platform==='win32'?'Edge':'Chrome','WebKit'] as const)it.skipIf(engine==='WebKit'&&!existsSync(webkit.executablePath()))(`${engine}: hides phone office transfer diagnostics while attachment progress remains visible`,async()=>{
 const safari=engine==='WebKit'?await webkit.launch({headless:true}):null,{page,errors}=await fixture(390,false,true,{revision:0,layout:null},safari??browser);try{
  await page.setViewportSize({width:390,height:844});await page.goto(origin+'/tests/fixtures/office-sessions.html?publicOffice=1');await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'会话 A');const child=conversation(page,'会话 A');await child.locator('.codex-composer textarea').waitFor();
  await page.route('**/api/upload-transfers',route=>new Promise<void>(resolve=>{page.once('close',()=>resolve());}));
  await child.getByRole('button',{name:'更多输入功能',exact:true}).click();const picker=page.waitForEvent('filechooser');await child.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();await(await picker).setFiles({name:'image.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPmQAAAAASUVORK5CYII=','base64')});
  const diagnostics=child.getByText(/云端 · image.png · .*已确认 0 字节/);
  const meter=child.getByRole('progressbar',{name:'image.png 上传进度'});
  await meter.waitFor();expect(await diagnostics.count()).toBe(0);
  expect(await meter.isVisible()).toBe(true);expect(await child.getByRole('button',{name:/移除图片/}).isVisible()).toBe(true);
  await page.setViewportSize({width:1200,height:900});expect(await diagnostics.count()).toBe(0);expect(errors).toEqual([]);
 }finally{await page.close();await safari?.close();}
},25000);

it('keeps the office draft editable while its image is enlarged, including after a phone resize',async()=>{
 const {page,errors}=await fixture(1200,false,true,{revision:0,layout:null});
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html?publicOffice=1',{timeout:18000});
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'会话 A');
  const child=conversation(page,'会话 A'),input=child.locator('.codex-composer textarea');
  await page.route('**/api/upload-transfers',()=>new Promise<void>(resolve=>page.once('close',()=>resolve())));
  const picker=page.waitForEvent('filechooser');
  await child.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  const buffer=await sharp({create:{width:1600,height:900,channels:3,background:'#397466'}}).png().toBuffer();
  await(await picker).setFiles({name:'image.png',mimeType:'image/png',buffer});
  await input.fill('看这里');
  await input.press('ArrowLeft');
  await input.press('ArrowLeft');
  const thumb=child.getByRole('button',{name:'放大查看 image.png'});
  const preview=page.getByRole('dialog',{name:/图片预览/});
  await thumb.click();
  await preview.waitFor();
  expect(await preview.evaluate(el=>el.matches(':modal'))).toBe(false);
  await preview.getByRole('button',{name:'放大图片'}).click();
  expect(await input.evaluate(el=>el===document.activeElement)).toBe(true);
  await page.keyboard.insertText('这张图，点');
  expect(await input.inputValue()).toBe('看这张图，点这里');
  for(const [width,height] of [[1200,900],[390,844],[390,460]]){
   await page.setViewportSize({width,height});
   await expect.poll(async()=>{
    const image=await preview.boundingBox(),form=await child.locator('.codex-composer').boundingBox();
    return !!image&&!!form&&image.y+image.height<=form.y&&image.y>=0&&image.x>=0&&image.x+image.width<=width;
   }).toBe(true);
   await expect.poll(()=>preview.locator('img').evaluate(img=>img.getBoundingClientRect().width)).toBeGreaterThan(50);
   await input.click();
   await page.keyboard.insertText('。');
   expect(await preview.isVisible()).toBe(true);
   expect(await preview.evaluate(panel=>{
    const box=panel.getBoundingClientRect();
    return panel.contains(document.elementFromPoint(box.right-24,box.bottom-24));
   })).toBe(true);
   expect((await preview.locator('.image-preview-scroll').boundingBox())!.height).toBeGreaterThan(30);
  }
  const previous=await input.inputValue();
  expect(previous).toHaveLength(11);
  await input.fill('第一行\n第二行\n第三行');
  await expect.poll(()=>preview.evaluate(panel=>panel.getBoundingClientRect().bottom<=panel.parentElement!.querySelector('.codex-composer')!.getBoundingClientRect().top)).toBe(true);
  await input.fill(previous);
  await input.press('Escape');
  await preview.waitFor({state:'detached'});
  expect(await input.inputValue()).toBe(previous);
  await thumb.click();
  await preview.waitFor();
  await page.getByRole('button',{name:'测试办公室可见',exact:true}).click();
  await page.locator('dialog.codex-draft-preview').waitFor({state:'detached'});
  await page.getByRole('button',{name:'测试办公室可见',exact:true}).click();
  await thumb.click();
  await preview.waitFor();
  await child.getByRole('button',{name:/移除图片/}).click();
  await preview.waitFor({state:'detached'});
  expect(await input.inputValue()).toBe(previous);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},35000);

it.each(['cloud image','local file'] as const)('keeps desktop office %s upload progress with its session and clears it on cancel',async transport=>{
 const cloud=transport==='cloud image',name=cloud?'image.png':'notes.txt';
 const {page,errors}=await fixture(1200,false,cloud,{revision:0,layout:null});try{
  await page.addInitScript(()=>{if(window.top===window)window.cloustraConsoleDownloads={uploads:true,async report(_source,rows){document.documentElement.dataset.toolbarTransfers=JSON.stringify(rows);}};});
  await page.setViewportSize({width:1200,height:900});
  await page.goto(origin+'/tests/fixtures/office-sessions.html?publicOffice=1');
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  await add(page,'会话 A');
  const child=conversation(page,'会话 A');
  await child.locator('.codex-composer textarea').waitFor();
  const uploadPath=cloud?'**/api/upload-transfers':'**/api/uw/codex/sessions/*/documents/upload*';
  await page.route(uploadPath,()=>new Promise<void>(resolve=>page.once('close',()=>resolve())));
  const started=page.waitForRequest(uploadPath);
  const picker=page.waitForEvent('filechooser');
  await child.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await(await picker).setFiles({name,mimeType:cloud?'image/png':'text/plain',buffer:cloud?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPmQAAAAASUVORK5CYII=','base64'):Buffer.from('A file attached to the local session')});
  await started;
  await child.getByRole('status',{name:/上传 1 项/}).first().waitFor();
  expect(JSON.parse(await page.locator('html').getAttribute('data-toolbar-transfers')??'[]')).toEqual([]);
  expect(await child.locator('.remote-transfer-status').count()).toBe(0);
  expect(await child.locator('.codex-image-upload-status').count()).toBe(0);
  const meter=child.getByRole('progressbar',{name:name+' 上传进度'});
  expect(await meter.isVisible()).toBe(true);
  const preview=child.locator(cloud?'.codex-draft-image-open':'.draft-file-icon');
  expect(await preview.evaluate(node=>getComputedStyle(node,'::after').clipPath)).not.toBe('none');
  await child.getByRole('button',{name:cloud?/移除图片/:/移除文件/}).click();
  await expect.poll(()=>child.getByRole('status',{name:/上传 1 项/}).count()).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

for(const engine of [process.platform==='win32'?'Edge':'Chrome','WebKit'] as const)it.skipIf(engine==='WebKit'&&!existsSync(webkit.executablePath()))(`${engine}: keeps cached content readable while directory refresh waits, with connection notices in the menu`,async()=>{
 const safari=engine==='WebKit'?await webkit.launch({headless:true}):null,host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}},{page,sessions,errors}=await fixture(390,false,true,host,safari??browser);let resume=()=>{};const directoryGate=new Promise<void>(resolve=>{resume=resolve;});try{
  await page.route('**/api/workspace/directory?**',async route=>{if(route.request().frame()!==page.mainFrame())await directoryGate;await route.fulfill({json:{projects:[{id:p,name:'办公项目',roots:['/fixture'],nativeProjectId:null}],sessions,observedAt:'now',sync:{available:false,note:'此设备已保存的项目目录'}}});});
  await page.setViewportSize({width:390,height:844});await page.goto(origin+'/tests/fixtures/office-sessions.html?publicOffice=1');await page.getByRole('button',{name:'我的办公室',exact:true}).click();const child=conversation(page,'会话 A');await child.getByText('原始内容 会话 A',{exact:true}).waitFor();
  expect(await page.locator('.town-workspace>.town-notice').isVisible()).toBe(false);expect(await child.getByText('正在打开原会话…',{exact:true}).isVisible()).toBe(false);expect(await child.locator('.office-session-notice').count()).toBe(0);
  await catalog(page);const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});await drawer.getByText('连接状态',{exact:true}).click();expect(await drawer.getByText('此设备已保存的项目目录 当前统计为上次状态。',{exact:true}).isVisible()).toBe(true);expect(await drawer.getByRole('button',{name:'云端',exact:true}).isVisible()).toBe(true);await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();resume();await child.getByText('原始内容 会话 A',{exact:true}).waitFor();expect(errors).toEqual([]);
 }finally{resume();await page.close();await safari?.close();}
},25000);

for(const engine of [process.platform==='win32'?'Edge':'Chrome','WebKit'] as const)it.skipIf(engine==='WebKit'&&!existsSync(webkit.executablePath()))(`${engine}: phone office header uses one compact row and the drawer lists sessions before tools`,async()=>{
 const safari=engine==='WebKit'?await webkit.launch({headless:true}):null,{page}=await fixture(390,false,false,{revision:0,layout:null},safari??browser);try{
  await page.setViewportSize({width:390,height:844});await office(page);await add(page,'会话 A');const child=conversation(page,'会话 A');await child.locator('.codex-composer textarea').fill('紧凑头部草稿');
  const header=(await child.locator('.topbar').boundingBox())!,title=(await child.locator('.topbar h1').boundingBox())!,menu=(await page.getByRole('button',{name:'办公室会话列表',exact:true}).boundingBox())!,refresh=(await child.getByRole('button',{name:'刷新会话历史',exact:true}).boundingBox())!;
  expect(header.height).toBeLessThanOrEqual(50);expect(Math.abs(menu.y+menu.height/2-title.y-title.height/2)).toBeLessThanOrEqual(2);expect(Math.abs(refresh.y+refresh.height/2-title.y-title.height/2)).toBeLessThanOrEqual(2);expect((await child.locator('.main-body').boundingBox())!.y).toBeCloseTo(header.y+header.height,0);
  await catalog(page);const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true}),row=(await drawer.getByRole('button',{name:'查看 会话 A',exact:true}).boundingBox())!,apps=(await drawer.getByRole('navigation',{name:'切换应用',exact:true}).boundingBox())!;
  expect(row.y).toBeLessThan(180);expect(apps.y).toBeGreaterThan(row.y+row.height);await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();expect(await child.locator('.codex-composer textarea').inputValue()).toBe('紧凑头部草稿');
 }finally{await page.close();await safari?.close();}
},25000);

it('orders office sessions by running state then conversation modification without replacing the active conversation',async()=>{
 const c='44444444-4444-4444-8444-444444444444',d='55555555-5555-4555-8555-555555555555',host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[d,c,b,a],positions:{}}},{page,sessions}=await fixture(390,false,false,host);
 const summary=(id:string,title:string,time:string)=>({...offlineSession({id,title}).session,updatedAt:time,latestTurn:{id:'turn-'+id,ordinal:1,status:'inProgress' as const}});
 sessions[0].updatedAt='2026-11-08T20:00:00Z';sessions[1].updatedAt='2026-11-08T10:00:00Z';sessions[1].summary=summary(b,'会话 B',sessions[1].updatedAt);sessions.push({...sessions[0],id:c,nativeThreadId:c,title:'会话 C',updatedAt:'2026-11-08T11:00:00Z',summary:summary(c,'会话 C','2026-11-08T11:00:00Z')},{...sessions[0],id:d,nativeThreadId:d,title:'会话 D',updatedAt:'2026-11-08T21:00:00Z'});
 try{await office(page);const child=conversation(page,'会话 A'),input=child.locator('.codex-composer textarea');await input.fill('排序保留草稿');await child.locator('.application-workspace').evaluate(()=>{(window as any).sortDocument='same';});await catalog(page);const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true}),rows=()=>drawer.getByRole('button',{name:/^查看 会话/}).evaluateAll(items=>items.map(item=>item.getAttribute('aria-label')));
  expect(await rows()).toEqual(['查看 会话 C','查看 会话 B','查看 会话 D','查看 会话 A']);sessions[1].summary!.latestTurn!.status='completed';await page.evaluate(()=>window.dispatchEvent(new Event('online')));await expect.poll(rows).toEqual(['查看 会话 C','查看 会话 D','查看 会话 A','查看 会话 B']);await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();expect(await input.inputValue()).toBe('排序保留草稿');expect(await child.locator('.application-workspace').evaluate(()=>(window as any).sortDocument)).toBe('same');expect(host.layout.windows).toEqual([d,c,b,a]);
 }finally{await page.close();}
},20000);

it('uses a phone-sized font in the embedded session composer before and during focus',async()=>{const{page}=await fixture(390);try{
 await office(page);await add(page,'会话 A');
 const input=conversation(page,'会话 A').locator('.codex-composer textarea');
 const fontSize=()=>input.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
 expect(await fontSize()).toBeGreaterThanOrEqual(16);
 await input.focus();
 expect(await fontSize()).toBeGreaterThanOrEqual(16);
 }finally{await page.close();}},15000);

it('fits the phone office conversation above the parent keyboard and restores it without losing the caret',async()=>{const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{[a]:{x:120,y:200,width:900,height:700}}}},original=JSON.stringify(host.layout.positions),{page}=await fixture(390,false,false,host);try{
 await page.setViewportSize({width:390,height:844});await office(page);const child=conversation(page,'会话 A'),input=child.locator('.codex-composer textarea'),win=page.getByRole('article',{name:'任务窗口 会话 A',exact:true});
 await input.fill('键盘打开和关闭时保留草稿');await input.evaluate(el=>{(el as HTMLTextAreaElement).setSelectionRange(4,4);(window as any).phoneKeyboardDocument='same';});
 const viewport=async(height:number,top:number)=>{await page.evaluate(({height,top})=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:height},offsetTop:{configurable:true,value:top}});visualViewport!.dispatchEvent(new Event('resize'));},{height,top});await page.waitForFunction(h=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')===h+'px',height);};
 for(const [height,top]of [[430,64],[280,35],[844,0]]){
  await viewport(height,top);await expect.poll(async()=>{const box=(await win.boundingBox())!;return Math.ceil(box.y+box.height);}).toBe(height+top);
  const box=(await input.boundingBox())!;expect(box.y).toBeGreaterThanOrEqual(top);expect(box.y+box.height).toBeLessThanOrEqual(top+height);
  const send=child.getByRole('button',{name:'发送到原会话',exact:true});const sendBox=(await send.boundingBox())!;expect(sendBox.y+sendBox.height).toBeLessThanOrEqual(top+height);
  expect(await input.evaluate(el=>({focus:document.activeElement===el,start:(el as HTMLTextAreaElement).selectionStart,value:(el as HTMLTextAreaElement).value,marker:(window as any).phoneKeyboardDocument}))).toEqual({focus:true,start:4,value:'键盘打开和关闭时保留草稿',marker:'same'});
  expect(await page.locator('.town-workspace').evaluate(el=>[el.scrollTop,el.scrollHeight<=el.clientHeight+1])).toEqual([0,true]);
 }
 await input.blur();await page.setViewportSize({width:430,height:760});await expect.poll(async()=>Math.round((await win.boundingBox())!.width)).toBe(430);await expect.poll(async()=>{const box=(await win.boundingBox())!;return Math.ceil(box.y+box.height);}).toBe(760);expect(JSON.stringify(host.layout.positions)).toBe(original);
 }finally{await page.close();}},20000);

it('lets a vertical finger swipe on the phone office toolbar scroll the surrounding page',async()=>{const{page}=await fixture(390,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{[a]:{x:16,y:16,width:700,height:1200}}}});try{
 await page.setViewportSize({width:390,height:844});await office(page);await conversation(page,'会话 A').locator('.codex-composer textarea').waitFor();await overview(page);const town=page.locator('.town-workspace'),bar=(await page.locator('.office-view-tools').boundingBox())!;
 expect(await town.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:200,y:bar.y+bar.height-10,id:1}]});
 for(let i=1;i<=5;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:200,y:bar.y+bar.height-10-i*15,id:1}]});await page.waitForTimeout(25);}await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await expect.poll(()=>town.evaluate(el=>el.scrollTop)).toBeGreaterThan(40);expect(await page.getByRole('button',{name:'恢复办公室缩放',exact:true}).textContent()).toBe('100%');
 }finally{await page.close();}},15000);

it('uses a compact phone office with a recent-session drawer while preserving drafts and original documents',async()=>{
 const host={revision:0,layout:null as any},{page,posts,errors}=await fixture(390,false,true,host);try{
  await office(page);await add(page,'会话 A');await add(page,'会话 B');const childB=conversation(page,'会话 B');await childB.locator('.codex-composer textarea').fill('B 的草稿');
  const marker=await childB.locator('.application-workspace').evaluate(()=>{(window as any).officeMarker='same';return 'same';});
  await page.getByRole('button',{name:'办公室会话列表',exact:true}).click();let drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});const drawerBounds=(await drawer.boundingBox())!;expect(drawerBounds.x).toBe(0);expect(drawerBounds.y).toBe(0);await page.screenshot({path:'.local/town-buildings-check/office-drawer.png'});expect(await drawer.getByRole('button',{name:/^查看 会话/}).first().textContent()).toContain('会话 B');await drawer.getByRole('button',{name:'查看 会话 A',exact:true}).click();
  await page.getByRole('button',{name:'办公室会话列表',exact:true}).click();drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});expect(await drawer.getByRole('button',{name:/^查看 会话/}).first().textContent()).toContain('会话 A');await drawer.getByRole('button',{name:'查看 会话 B',exact:true}).click();
  expect(await childB.locator('.codex-composer textarea').inputValue()).toBe('B 的草稿');expect(await childB.locator('.application-workspace').evaluate(()=>(window as any).officeMarker)).toBe(marker);
  expect(await childB.getByRole('button',{name:'云端',exact:true}).isVisible()).toBe(false);expect(await childB.locator('.composer-more').isVisible()).toBe(true);expect(await page.getByRole('navigation',{name:'切换应用',exact:true}).isVisible()).toBe(false);await catalog(page);drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});await drawer.getByRole('navigation',{name:'切换应用',exact:true}).waitFor();await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();
  await childB.getByRole('button',{name:'发送到原会话',exact:true}).click();await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);expect(posts.find(p=>p.path.endsWith('/messages'))!.path).toContain(b);expect(errors).toEqual([]);
  await page.screenshot({path:'.local/town-buildings-check/office-phone.png',fullPage:true});
 }finally{await page.close();}
},30000);

it('updates the recent list without switching away from the phone conversation being used',async()=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{[a]:{x:16,y:16,width:700,height:700},[b]:{x:740,y:16,width:700,height:700}}}}, {page}=await fixture(390,false,false,host);
 try{await office(page);const child=conversation(page,'会话 B');await child.locator('.codex-composer textarea').fill('正在输入的内容');const marker=await child.locator('.application-workspace').evaluate(()=>{(window as any).retainedPhoneDocument='original';return 'original';});
 host.layout.windows=[b,a];host.revision++;await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await page.waitForTimeout(700);
 expect(await page.getByRole('article',{name:'任务窗口 会话 B',exact:true}).isVisible()).toBe(true);expect(await child.locator('.codex-composer textarea').inputValue()).toBe('正在输入的内容');expect(await child.locator('.application-workspace').evaluate(()=>(window as any).retainedPhoneDocument)).toBe(marker);
 await catalog(page);expect(await page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:/^查看 会话/}).first().textContent()).toContain('会话 A');
 }finally{await page.close();}
},15000);

it('shows the shared running badge in the office directory and clears unread only after viewing the original session',async()=>{
 const host={revision:1,layout:{version:1,assignments:{},windows:[a,b],columns:2,positions:{}}};
 const {page,sessions,errors}=await fixture(390,false,false,host);
 const record=sessions[0];record.summary={...offlineSession({id:a,title:record.title}).session,latestTurn:{id:'turn-office',ordinal:1,status:'inProgress'}};
 sessions[1].summary={...offlineSession({id:b,title:'会话 B'}).session,latestTurn:{id:'turn-other',ordinal:1,status:'inProgress'}};
 try{
  await office(page);await conversation(page,'会话 B').getByText('原始内容 会话 B',{exact:true}).waitFor();await catalog(page);
  const row=page.getByRole('dialog',{name:'办公室目录',exact:true}).getByRole('button',{name:'查看 会话 A',exact:true});
  await row.getByRole('img',{name:'运行中',exact:true}).waitFor();
  const running=row.getByText('运行中',{exact:true});
  expect(await running.count()).toBe(1);
  expect(await running.locator('svg').count()).toBe(1);
  expect(await running.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(9, 101, 69)');
  expect(await row.locator('.office-session-avatar').getByRole('img',{name:'运行中'}).count()).toBe(0);
  record.summary.latestTurn={...record.summary.latestTurn!,status:'completed',completedAt:new Date().toISOString()};
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await row.getByRole('img',{name:'任务已完成，未查看',exact:true}).waitFor();
  expect(await running.count()).toBe(0);
  expect(await row.getByRole('img',{name:'任务已完成，未查看',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(40, 124, 245)');
  await page.screenshot({path:'.local/town-buildings-check/office-unread.png'});
  await row.click();await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();
  await expect.poll(()=>page.evaluate(id=>Object.entries(localStorage).some(([key,value])=>key.includes('session-attention')&&JSON.parse(value).receipts.some(([sid,r]:any)=>sid==='codex:'+id&&r.turnId==='turn-office')),a)).toBe(true);
  await catalog(page);expect(await row.getByRole('img',{name:'任务已完成，未查看',exact:true}).count()).toBe(0);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

for(const engine of [process.platform==='win32'?'Edge':'Chrome','WebKit'] as const)it.skipIf(engine==='WebKit'&&!existsSync(webkit.executablePath()))(`${engine}: phone directory search keeps results reachable above the keyboard`,async()=>{
 const safari=engine==='WebKit'?await webkit.launch({headless:true}):null,{page}=await fixture(390,false,false,{revision:0,layout:null},safari??browser);try{
  await page.setViewportSize({width:390,height:844});await office(page);await add(page,'会话 A');await add(page,'会话 B');await catalog(page);
  const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true}),search=drawer.getByRole('searchbox',{name:'搜索会话名称和正文',exact:true});await search.fill('会话 A');
  await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:400},offsetTop:{configurable:true,value:50}});visualViewport!.dispatchEvent(new Event('resize'));});
  await page.waitForFunction(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')==='400px');
  expect(await drawer.locator('.town-choice-list').evaluate(el=>el.clientHeight)).toBeGreaterThan(44);
  const result=drawer.getByRole('button',{name:'查看 会话 A',exact:true});await result.scrollIntoViewIfNeeded();const box=(await result.boundingBox())!;expect(box.y).toBeGreaterThanOrEqual(50);expect(box.y+box.height).toBeLessThanOrEqual(450);await result.click();expect(await drawer.isVisible()).toBe(false);await conversation(page,'会话 A').locator('.codex-composer textarea').waitFor();
 }finally{await page.close();await safari?.close();}
},25000);

it.skipIf(!existsSync(webkit.executablePath()))('WebKit: keeps the embedded phone composer inside the parent keyboard viewport',async()=>{const safari=await webkit.launch({headless:true});const {page}=await fixture(390,false,false,{revision:0,layout:null},safari);try{
 await page.setViewportSize({width:390,height:844});await office(page);await add(page,'会话 A');const child=conversation(page,'会话 A'),input=child.locator('.codex-composer textarea');await input.fill('Safari 保留输入');await input.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(3,3));
 await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:400},offsetTop:{configurable:true,value:50}});visualViewport!.dispatchEvent(new Event('resize'));});
 await expect.poll(async()=>{const r=(await input.boundingBox())!;return r.y+r.height<=450;}).toBe(true);expect(await input.evaluate(el=>document.activeElement===el&&(el as HTMLTextAreaElement).selectionStart===3)).toBe(true);expect(await input.inputValue()).toBe('Safari 保留输入');expect(await page.locator('.town-mobile-nav').isVisible()).toBe(false);
 }finally{await page.close();await safari.close();}},25000);

it('defaults desktop office to the phone conversation layout and keeps sessions when switching through the left directory',async()=>{
 const host={revision:1,layout:{version:1,assignments:{},columns:2,windows:[a,b],positions:{[a]:{x:500,y:900,width:800,height:1200},[b]:{x:1500,y:1600,width:700,height:800}}}},geometry=JSON.stringify(host.layout.positions);
 const {page,errors}=await fixture(1440,false,false,host);
 try{
  await office(page);const childB=conversation(page,'会话 B'),input=childB.locator('.codex-composer textarea');await input.fill('电脑端切换保留');
  const win=page.getByRole('article',{name:'任务窗口 会话 B',exact:true}),town=page.locator('.town-workspace');
  await expect.poll(()=>page.locator('.office-session-window:not([hidden])').count()).toBe(1);
  expect(await win.getAttribute('class')).toContain('is-fitted');
  const bounds=(await win.boundingBox())!,area=(await town.boundingBox())!;
  expect(Math.abs(bounds.width+260-area.width)).toBeLessThan(2);expect(bounds.y+bounds.height).toBeLessThanOrEqual(1000);expect(bounds.height).toBeGreaterThan(850);
  expect(await page.getByRole('button',{name:'移动窗口 会话 B',exact:true}).isVisible()).toBe(false);
  await childB.locator('.application-workspace').evaluate(()=>{(window as any).desktopOfficeDocument='same';});
  const menu=page.getByRole('button',{name:'办公室会话列表',exact:true});await menu.waitFor();
  const header=(await childB.locator('.topbar').boundingBox())!,toggle=(await menu.boundingBox())!,title=(await childB.locator('.topbar h1').boundingBox())!;
  expect(toggle.y).toBeGreaterThanOrEqual(header.y);expect(toggle.y+toggle.height).toBeLessThanOrEqual(header.y+header.height);expect(title.x).toBeGreaterThan(toggle.x+toggle.width);
  await catalog(page);const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});expect((await drawer.boundingBox())!.x).toBe(0);
  await drawer.getByRole('button',{name:'查看 会话 A',exact:true}).click();await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();await selectOffice(page,'会话 B');
  expect(await input.inputValue()).toBe('电脑端切换保留');expect(await childB.locator('.application-workspace').evaluate(()=>(window as any).desktopOfficeDocument)).toBe('same');
  await page.setViewportSize({width:1180,height:760});await expect.poll(async()=>Math.round((await win.boundingBox())!.width)).toBe(920);
  await expect.poll(async()=>Math.abs((await win.boundingBox())!.y+(await win.boundingBox())!.height-760)).toBeLessThan(2);
  await overview(page);await page.getByRole('button',{name:'移动窗口 会话 B',exact:true}).waitFor();expect(await page.locator('.office-session-window:not([hidden])').first().getAttribute('class')).not.toContain('is-fitted');
  await selectOffice(page,'会话 B');expect(await win.getAttribute('class')).toContain('is-fitted');expect(await input.inputValue()).toBe('电脑端切换保留');expect(JSON.stringify(host.layout.positions)).toBe(geometry);
  await page.screenshot({path:'.local/office-desktop-conversation/desktop.png'});await catalog(page);await page.screenshot({path:'.local/office-desktop-conversation/drawer.png'});expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it.each([1440,390])('opens selected building rooms as complete conversations at width %s',async(width)=>{
 const host={revision:0,layout:{version:1,windows:[],positions:{},assignments:{},columns:2}}, {page,posts,reads,errors}=await fixture(width,false,false,host);
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html');await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();
  const menu=page.getByRole('button',{name:'房间会话列表',exact:true});await menu.waitFor();expect(await page.locator('.town-room-detail iframe').count()).toBe(0);
  const child=conversation(page,'会话 B');await child.locator('.codex-composer textarea').fill('留在房间的草稿');const marker=await child.locator('.application-workspace').evaluate(()=>{(window as any).roomMarker=Math.random();return (window as any).roomMarker;});
  await menu.click();const drawer=page.getByRole('dialog',{name:'房间目录',exact:true});await drawer.getByRole('heading',{name:'办公项目',exact:true}).waitFor();expect((await drawer.boundingBox())!.x).toBe(0);
  await drawer.getByRole('button',{name:'查看 会话 A',exact:true}).click();await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();
  await menu.click();await drawer.getByRole('button',{name:'查看 会话 B',exact:true}).click();expect(await child.locator('.codex-composer textarea').inputValue()).toBe('留在房间的草稿');expect(await child.locator('.application-workspace').evaluate(()=>(window as any).roomMarker)).toBe(marker);
  await openInteractions(child);const uw=page.getByRole('dialog',{name:'会话交互 · 会话 B',exact:true});await uw.waitFor();await uw.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  await menu.click();await drawer.getByRole('button',{name:'房间文件',exact:true}).click();await page.getByRole('dialog',{name:'房间文件',exact:true}).waitFor();await expect.poll(()=>reads.some(r=>r.path.includes(a)&&r.path.endsWith('/manager'))).toBe(true);await page.getByRole('button',{name:'关闭房间文件',exact:true}).click();
  await menu.click();await drawer.getByRole('button',{name:'新建会话',exact:true}).click();await page.getByRole('dialog',{name:'新建会话',exact:true}).getByRole('button',{name:'取消',exact:true}).click();
  await menu.click();await drawer.getByRole('button',{name:'返回房间目录',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).waitFor();
  expect(host.layout.windows).toEqual([]);expect(posts.filter(r=>r.path.endsWith('/sessions'))).toEqual([]);expect(errors).toEqual([]);await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();await conversation(page,'会话 B').locator('.codex-composer textarea').waitFor();await page.screenshot({path:`.local/office-desktop-conversation/room-${width}.png`});
 }finally{await page.close();}
},30000);
it.each([390,1280])('creates an ordinary project session from the Office task picker and focuses its pinned window at width %s',async width=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}};
 const {page,posts,sessions,errors}=await fixture(width,false,false,host);
 const ai4s='55555555-5555-4555-8555-555555555555';
 const projects=[
  {id:p,name:'办公项目',roots:['/fixture'],nativeProjectId:null},
  {id:ai4s,name:'AI4S',roots:['/fixture/ai4s'],nativeProjectId:null},
  {id:'66666666-6666-4666-8666-666666666666',name:'协作房间',roots:['/fixture/room'],nativeProjectId:null,collaboration:true},
 ];
 await page.addInitScript(()=>localStorage.setItem('butler:setup-complete','1'));
 await page.route('**/api/host/capabilities',route=>route.fulfill({json:{observedAt:'now',checking:false,archivedConnections:0,features:[]}}));
 await page.route('**/api/workspace/directory*',route=>route.fulfill({json:{projects,sessions,observedAt:new Date().toISOString(),sync:{available:true,note:''}}}));
 try{
  await page.goto(origin+'/?town=1');
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  if(width<760){
   await catalog(page);
   await page.getByRole('dialog',{name:'办公室目录'}).getByRole('button',{name:'添加任务窗口'}).click();
  }else await page.getByRole('button',{name:'添加办公室会话'}).click();
  const picker=page.getByRole('dialog',{name:'选择任务支线'});
  if(width<760)await picker.getByLabel('搜索任务支线').fill('查无此任务');
  expect(await picker.getByRole('button',{name:'新建会话',exact:true}).count()).toBe(1);
  await picker.getByRole('button',{name:'新建会话',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'新建会话'});
  const project=dialog.getByLabel('所属项目');
  expect(await project.locator('option').allTextContents()).not.toContain('协作房间');
  await project.selectOption(ai4s);
  await dialog.getByLabel('会话名称').fill('新建任务');
  await dialog.getByRole('button',{name:'创建会话',exact:true}).click();
  await page.locator('.town-office:visible .office-inline-session').getByText('原始内容 新建任务',{exact:true}).waitFor();
  const created=sessions.find(session=>session.title==='新建任务')!;
  await expect.poll(()=>host.layout.windows).toEqual([a,created.id]);
  expect(posts.filter(r=>r.path==='/api/workspace/sessions').map(r=>r.body)).toEqual([{projectId:ai4s,title:'新建任务',agent:'codex',requestId:expect.any(String)}]);
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(created.id);
  expect(await page.getByRole('heading',{name:'项目与会话',exact:true}).isVisible()).toBe(false);
  await page.reload();
  await page.locator('.town-office:visible .office-inline-session').getByText('原始内容 新建任务',{exact:true}).waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('creates a room session in place and sends through its original Session API',async()=>{
 const {page,posts,sessions,errors}=await fixture();try{
  const model='room-model';
  await page.route(`**/api/workspace/projects/${p}/session-options`,route=>route.fulfill({json:{
   models:[{id:model,model,displayName:'房间测试模型',description:'',defaultReasoningEffort:'low',supportedReasoningEfforts:['low','high'].map(reasoningEffort=>({reasoningEffort,description:''}))}],
   permissions:[{id:'read-only',label:'只读',description:''}],defaults:{},
  }}));
  await page.goto(origin+'/tests/fixtures/office-sessions.html');await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();
  await page.getByRole('button',{name:'房间会话列表',exact:true}).click();await page.getByRole('button',{name:'新建会话',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建会话',exact:true});
  await dialog.getByLabel('会话名称',{exact:true}).fill('新的房间任务');
  await dialog.getByLabel('模型',{exact:true}).selectOption(model);
  expect(await dialog.getByLabel('思考强度').inputValue()).toBe('low');
  await dialog.getByLabel('思考强度').selectOption('high');await dialog.getByLabel('权限模式').selectOption('read-only');
  await page.evaluate("Promise.all([import('/src/client/theme.css'),import('/src/client/interface-theme.css')]).then(()=>undefined)");
  for(const design of ['guo','classic','navigator']){
   const ratios=await dialog.evaluate((el,theme)=>{
    document.documentElement.dataset.interfaceTheme=theme;
    document.documentElement.dataset.theme='dark';
    function luminance(rgb:string){
     const [r,g,b]=rgb.match(/\d+/g)!.slice(0,3).map(v=>Number(v)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
     return .2126*r+.7152*g+.0722*b;
    }
    const fields=[...el.querySelectorAll('input,select')];
    const text=document.querySelector('.office-inline-session:not([hidden]) .message p')!;
    return [...fields,text].map(node=>{
     let surface=node;
     while(surface.parentElement&&getComputedStyle(surface).backgroundColor==='rgba(0, 0, 0, 0)')surface=surface.parentElement;
     const fg=luminance(getComputedStyle(node).color),bg=luminance(getComputedStyle(surface).backgroundColor);
     return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
    });
   },design);
   expect(ratios.length).toBeGreaterThanOrEqual(5);
   expect(Math.min(...ratios),design).toBeGreaterThanOrEqual(4.5);
  }
  await dialog.getByRole('button',{name:'创建会话',exact:true}).click();
  await expect.poll(()=>posts.find(r=>r.path==='/api/workspace/sessions')?.body.settings).toEqual({model,effort:'high',permissionMode:'read-only'});
  const child=conversation(page,'新的房间任务');await child.locator('.codex-composer textarea').fill('房间中的原会话');await child.getByRole('button',{name:'发送到原会话',exact:true}).click();
  await expect.poll(()=>posts.filter(r=>r.path.endsWith('/messages')).length).toBe(1);expect(posts.find(r=>r.path.endsWith('/messages'))!.path).toContain(sessions.at(-1)!.id);expect(posts.filter(r=>r.path==='/api/workspace/sessions')).toHaveLength(1);
  expect(await page.getByRole('region',{name:'房间会话 办公项目',exact:true}).isVisible()).toBe(true);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('reads only the opened conversation and leaves room geometry to the room map',async()=>{const{page,reads,sessions}=await fixture();try{
 const native='77777777-7777-4777-8777-777777777777';sessions[0].nativeThreadId=native;
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'会话 A');
 await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();
 await expect.poll(()=>reads.some(r=>r.path===`/api/workspace/sessions/${a}/sync`)).toBe(true);
 expect(reads.filter(r=>r.path.endsWith('/sync')&&r.path!==`/api/workspace/sessions/${a}/sync`)).toEqual([]);
 expect(reads.filter(r=>r.path==='/api/workspace/town-room-layout')).toEqual([]);
 await page.getByRole('navigation',{name:'城镇与办公室'}).getByRole('button',{name:'城镇',exact:true}).click();
 await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
 await expect.poll(()=>reads.some(r=>r.path==='/api/workspace/town-room-layout')).toBe(true);
 }finally{await page.close();}},20000);

it('shares the live parent service and history reads between project and Office documents',async()=>{const{page,reads,errors}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1&town=1');
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'会话 A');
 await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();await add(page,'会话 B');
 await conversation(page,'会话 B').getByText('原始内容 会话 B',{exact:true}).waitFor();
 expect(reads.filter(r=>r.path==='/api/bootstrap'&&r.frame.includes('officeSession='))).toEqual([]);
 expect(reads.filter(r=>r.path.endsWith('/sync')&&r.frame.includes('officeSession='))).toEqual([]);
 await conversation(page,'会话 B').locator('.codex-composer textarea').fill('缓存切换后的草稿');
 await selectOffice(page,'会话 A');await selectOffice(page,'会话 B');
 expect(await conversation(page,'会话 B').locator('.codex-composer textarea').inputValue()).toBe('缓存切换后的草稿');
 expect(errors).toEqual([]);
 }finally{await page.close();}},25000);

it('does not let a prepared parent cache bypass an embedded access rejection',async()=>{const{page}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();
 await page.route('**/api/mobile/access',route=>route.fulfill({json:{mode:'public',paired:false,enabled:true}}));
 await overview(page);await add(page,'会话 A');const child=frame(page,'会话 A');
 await child.getByRole('heading',{name:'连接你的云舱',exact:true}).waitFor();
 expect(await child.locator('.codex-composer').count()).toBe(0);expect(await child.getByText('原始内容 会话 A',{exact:true}).count()).toBe(0);
 }finally{await page.close();}},15000);

it('does not share prepared history with another computer scope or after parent authorization is cleared',async()=>{const{page}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');await page.getByRole('button',{name:'我的办公室',exact:true}).click();await overview(page);await add(page,'会话 A');
 const child=frame(page,'会话 A');await child.getByText('原始内容 会话 A',{exact:true}).waitFor();
 const matched=await child.locator('body').evaluate("(async()=>{const {parentWorkspaceValue}=await import('/src/client/workspace-read-runtime.ts');const before=!!parentWorkspaceValue('sessions');history.replaceState(null,'','/computers/99999999-9999-4999-8999-999999999999/?officeSession=11111111-1111-4111-8111-111111111111');return [before,!!parentWorkspaceValue('sessions')];})()");
 expect(matched).toEqual([true,false]);
 await child.locator('body').evaluate(()=>history.replaceState(null,'','/office.html?officeSession=11111111-1111-4111-8111-111111111111'));
 await page.evaluate("(async()=>{const {clearAccess}=await import('/src/client/api.ts');clearAccess();})()");
 expect(await child.locator('body').evaluate("(async()=>{const {parentWorkspaceValue}=await import('/src/client/workspace-read-runtime.ts');return !!parentWorkspaceValue('sessions');})()")).toBe(false);
 }finally{await page.close();}},15000);
it('keeps App/native bindings when optional directory storage is unavailable',async()=>{const{page,sessions,reads}=await fixture();try{
 const native='77777777-7777-4777-8777-777777777777';sessions[0].nativeThreadId=native;
 await page.addInitScript(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.includes('workspace-directory'))throw new DOMException('Full','QuotaExceededError');return set.call(this,key,value);};});
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'会话 A');await conversation(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();
 expect(reads.some(r=>r.path===`/api/workspace/sessions/${a}/sync`)).toBe(true);
 expect(reads.some(r=>r.path===`/api/apps/codex/sessions/${native}/sync`)).toBe(false);
 }finally{await page.close();}},15000);
it('shows a desktop Session list and scrolls the single conversation on hover without a click',async()=>{const{page}=await fixture(1440,true);try{
 await office(page);await add(page,'会话 A');await add(page,'会话 B');
 const sidebar=page.getByRole('complementary',{name:'办公室会话'});await sidebar.waitFor();await sidebar.getByRole('button',{name:'查看 会话 A',exact:true}).click();
 const child=conversation(page,'会话 A'),history=child.locator('.main-body');
 // Both histories contain the same fixture text. Only A should be visible.
 const visible=child.locator('[data-session-history]:visible');
 await visible.getByText('内容段落 89',{exact:false}).waitFor();
 expect(await visible.evaluate(el=>el.getAttribute('data-session-history'))).toBe('codex:'+a);
 await history.evaluate(el=>{el.scrollTop=0;});
 const rect=(await history.boundingBox())!;await page.mouse.move(rect.x+120,rect.y+120);await page.mouse.wheel(0,320);await expect.poll(()=>history.evaluate(el=>el.scrollTop)).toBeGreaterThan(100);
 expect((await conversation(page,'会话 A').boundingBox())!.x).toBeGreaterThanOrEqual((await sidebar.boundingBox())!.width);await page.screenshot({path:'.local/town-session-cache/desktop-sidebar.png'});
 }finally{await page.close();}},20000);
it('changes the retained cache reader when only the embedded view selects direct mode',async()=>{const{page}=await fixture(1440,false,true);try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');await page.getByRole('button',{name:'我的办公室',exact:true}).click();await overview(page);await add(page,'会话 A');
 const child=frame(page,'会话 A');await child.getByText('原始内容 会话 A',{exact:true}).waitFor();
 const result=await child.locator('body').evaluate("(async()=>{const {workspaceSessionCache}=await import('/src/client/workspace-session-cache.ts');const {getDirectController}=await import('/src/client/api.ts');const cache=workspaceSessionCache(),before=!!cache.peek('11111111-1111-4111-8111-111111111111');getDirectController().setPreference('direct');const after=!!cache.peek('11111111-1111-4111-8111-111111111111');getDirectController().setPreference('cloud');return [before,after,!!cache.peek('11111111-1111-4111-8111-111111111111')];})()");
 expect(result).toEqual([true,false,true]);
 }finally{await page.close();}},15000);
it('loads only visible Office bodies, including saved windows when overview opens',async()=>{const host={revision:1,layout:{version:1,columns:2,windows:[a,b],positions:{},assignments:{}}},{page,reads}=await fixture(1440,false,false,host);try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');
 const bodies=()=>new Set(reads.filter(r=>r.path.endsWith('/sync')).map(r=>r.path));
 await page.getByRole('button',{name:'我的办公室',exact:true}).waitFor();expect(bodies().size).toBe(0);
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();await conversation(page,'会话 B').getByText('原始内容 会话 B',{exact:true}).waitFor();
 expect(bodies().size).toBe(1);
 expect(await page.locator('.office-session-window iframe').count()).toBe(0);
 await overview(page);await frame(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();expect(bodies().size).toBe(2);expect(await page.locator('.office-session-window iframe').count()).toBe(2);
 }finally{await page.close();}},20000);
it('releases borrowed host subscriptions when a room document is removed',async()=>{const{page}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1');
 await page.evaluate("(async()=>{const {ownWorkspaceValue}=await import('/src/client/workspace-read-runtime.ts');const owner=ownWorkspaceValue('service',()=>null);window.borrowedCount=0;for(const key of ['subscribe','events']){const original=owner[key];owner[key]=listener=>{window.borrowedCount++;const stop=original(listener);let closed=false;return()=>{if(!closed){closed=true;window.borrowedCount--;stop();}};};}})()");
 await page.getByRole('button',{name:'我的办公室',exact:true}).click();await overview(page);await add(page,'会话 A');await frame(page,'会话 A').getByText('原始内容 会话 A',{exact:true}).waitFor();
 await expect.poll(()=>page.evaluate(()=>(window as any).borrowedCount)).toBe(2);
 await page.evaluate(`(async()=>{const {ownWorkspaceValue}=await import('/src/client/workspace-read-runtime.ts');
 const cache=ownWorkspaceValue('sessions',()=>null).get(false),watch=cache.watch.bind(cache);
 window.uwBodies=0;cache.watch=(...args)=>{window.uwBodies++;const stop=watch(...args);return()=>{window.uwBodies--;stop();};};})()`);
 const child=frame(page,'会话 A');
 await openInteractions(child);
 await expect.poll(()=>page.evaluate(()=>(window as any).uwBodies)).toBeGreaterThan(0);
 await page.locator('iframe[title="完整会话 会话 A"]').evaluate(el=>el.remove());
 await expect.poll(()=>page.evaluate(()=>(window as any).borrowedCount)).toBe(0);
 await expect.poll(()=>page.evaluate(()=>(window as any).uwBodies)).toBe(0);
 }finally{await page.close();}},15000);


it('uses the same unsent draft when moving between project and Office views',async()=>{const{page,posts,errors}=await fixture();try{
 await page.goto(origin+'/tests/fixtures/office-sessions.html?real=1&drafts=1');
 await page.getByRole('button',{name:'测试项目视图',exact:true}).click();
 const project=page.locator('[data-project-draft] .codex-composer textarea');await project.fill('从项目继续编辑的草稿');
 await page.getByRole('button',{name:'测试项目视图',exact:true}).click();await page.getByRole('button',{name:'我的办公室',exact:true}).click();await add(page,'会话 A');
 const input=conversation(page,'会话 A').locator('.codex-composer textarea');await input.waitFor();await expect.poll(()=>input.inputValue()).toBe('从项目继续编辑的草稿');
 await input.fill('办公室修改后回到项目');await page.getByRole('button',{name:'测试项目视图',exact:true}).click();
 await expect.poll(()=>project.inputValue()).toBe('办公室修改后回到项目');expect(posts.filter(p=>p.path.endsWith('/messages'))).toEqual([]);
 let release=()=>{},started=false;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/**/messages',async route=>{started=true;await gate;await route.fallback();});
 try{await page.getByRole('button',{name:'测试项目视图',exact:true}).click();await conversation(page,'会话 A').getByRole('button',{name:'发送到原会话',exact:true}).click();await expect.poll(()=>started).toBe(true);
 await page.getByRole('button',{name:'测试项目视图',exact:true}).click();expect(await page.locator('[data-project-draft] .codex-send-button').isDisabled()).toBe(true);
 await project.fill('提交期间的下一条草稿');release();await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);await expect.poll(()=>page.locator('[data-project-draft] .codex-send-button').isDisabled()).toBe(false);expect(await project.inputValue()).toBe('提交期间的下一条草稿');}finally{release();}
 expect(errors).toEqual([]);
 }finally{await page.close();}},25000);
it('filters session titles immediately and adds matching messages to the same search',async()=>{
 const {page,errors}=await fixture(1440,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{}}});
 const requests:string[]=[];
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route('**/api/workspace/sessions/*/search?*',async route=>{
   const url=new URL(route.request().url()),id=url.pathname.split('/')[4];
   requests.push(url.searchParams.get('query')!);
   await pending;
   await route.fulfill({json:{sessionId:id,nativeThreadId:id,hits:id===b?[{itemId:'mention',role:'user',kind:'userMessage',timestamp:null,snippet:'继续会话 A 的工作',before:null}]:[],nextCursor:null,scanned:1,source:'native',partial:false,note:''}});
  });
  await office(page);
  const side=page.locator('.office-session-sidebar'),input=side.getByRole('searchbox');
  expect(await side.getByRole('group',{name:'搜索类型'}).count()).toBe(0);
  expect(await side.getByRole('combobox').isVisible()).toBe(false);
  await input.fill('  会话 A  ');
  const titles=side.locator('.office-sidebar-session');
  expect(await titles.allTextContents()).toEqual([expect.stringContaining('会话 A')]);
  await expect.poll(()=>requests).toEqual(['会话 A','会话 A']);
  release();
  await side.getByRole('button',{name:'在 会话 B 中定位命中记录'}).waitFor();
  expect(await titles.allTextContents()).toEqual([expect.stringContaining('会话 A')]);
  expect(await side.locator('.office-history-hit mark').innerText()).toBe('会话 A');
  await input.fill('');
  expect(await side.locator('.office-history-hit').count()).toBe(0);
  expect(await titles.count()).toBe(2);
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},20000);
it('automatically finds an older Office message across empty batches and drops stale results',async()=>{
 const {page,errors}=await fixture(1440,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}});
 const cursors:number[]=[];
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route('**/api/workspace/sessions/*/search?*',async route=>{
   const params=new URL(route.request().url()).searchParams;
   const query=params.get('query'),index=Number(params.get('before')??0);
   if(query==='旧关键词')await pending;
   else cursors.push(index);
   const nextCursor=query==='潮汐共振'&&index<41?String(index+1):null;
   const hits=nextCursor?[]:[{itemId:'old-message',turnId:'old-turn',role:'user',kind:'userMessage',timestamp:null,snippet:'正文里的'+query,before:'context'}];
   await route.fulfill({json:{sessionId:a,nativeThreadId:a,hits,nextCursor,scanned:200,source:'native',partial:false,note:''}});
  });
  await office(page);
  const side=page.locator('.office-session-sidebar'),input=side.getByRole('searchbox');
  const started=page.waitForRequest(request=>new URL(request.url()).searchParams.get('query')==='旧关键词');
  await input.fill('旧关键词');
  await started;
  await input.fill('潮汐共振');
  await expect.poll(()=>cursors.length).toBeGreaterThan(0);
  release();
  // The first 41 pages have no hits. No explicit "search earlier" action should be needed.
  await expect.poll(()=>cursors.length,{timeout:8000}).toBe(42);
  expect(cursors).toEqual(Array.from({length:42},(_,i)=>i));
  await side.getByRole('button',{name:'在 会话 A 中定位命中记录',exact:true}).waitFor();
  expect(await side.locator('.office-history-hit mark').allTextContents()).toEqual(['潮汐共振']);
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},25000);
it('stops and resumes a body search without losing the first hit or skipping the pending page',async()=>{
 const {page,errors}=await fixture(1440,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}});
 const cursors:(string|null)[]=[];
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route('**/api/workspace/sessions/*/search?*',async route=>{
   const cursor=new URL(route.request().url()).searchParams.get('before');
   cursors.push(cursor);
   if(cursors.length===2)await pending;
   const hits=[{itemId:cursor??'new',role:'user',kind:'userMessage',timestamp:null,snippet:cursor?'潮汐共振旧记录':'潮汐共振新记录',before:null}];
   await route.fulfill({json:{sessionId:a,nativeThreadId:a,hits,nextCursor:cursor?null:'old',scanned:200,source:'native',partial:false,note:''}});
  });
  await office(page);
  const side=page.locator('.office-session-sidebar');
  await side.getByRole('searchbox').fill('潮汐共振');
  await expect.poll(()=>cursors.length).toBe(2);
  await side.getByRole('button',{name:'停止搜索',exact:true}).click();
  const resume=side.getByRole('button',{name:'继续搜索更早记录',exact:true});
  await resume.waitFor();
  release();
  expect(await side.locator('.office-history-hit span').allTextContents()).toEqual(['潮汐共振新记录']);
  await resume.click();
  await side.getByText('正文匹配 2 条 · 已检查 400 条记录',{exact:true}).waitFor();
  expect(await side.locator('.office-history-hit span').allTextContents()).toEqual(['潮汐共振新记录','潮汐共振旧记录']);
  expect(cursors).toEqual([null,'old','old']);
  expect(errors).toEqual([]);
 }finally{release();await page.close();}
},25000);
it('searches every Office history and jumps to an unloaded original message without replacing drafts',async()=>{const{page,posts,errors,sessions}=await fixture();const searched:string[]=[];let historyReads=0;try{
 await page.route('**/api/workspace/sessions/*/search?*',async route=>{const id=new URL(route.request().url()).pathname.split('/')[4];searched.push(id);await route.fulfill({json:{sessionId:id,nativeThreadId:id,hits:id===b?[{itemId:'old-search-message',turnId:'old-turn',role:'user',kind:'userMessage',timestamp:null,snippet:'历史中寻找潮汐共振',before:'search-context'}]:[],nextCursor:null,scanned:200,source:'native',partial:false,note:''}});});
 await page.route('**/api/workspace/sessions/*/history?*',async route=>{historyReads++;await route.fulfill({json:{threadId:b,items:[{id:'old-search-message',turnId:'old-turn',role:'user',kind:'userMessage',text:'历史中寻找潮汐共振',timestamp:null}],nextCursor:null,hasMore:false,observedAt:new Date().toISOString()}});});
 await page.addInitScript(({a,b})=>{if(window===window.top)localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,windows:[b,a],positions:{}}));},{a,b});
 try{await office(page);}catch(error){throw Error(String(error)+' PAGE ERRORS: '+JSON.stringify(errors));}await conversation(page,'会话 A').locator('.codex-composer textarea').fill('保留未发送草稿');await conversation(page,'会话 A').locator('.application-workspace').evaluate(el=>el.setAttribute('data-retained','yes'));
 const search=page.locator('.office-session-sidebar');await search.getByRole('searchbox',{name:'搜索会话名称和正文'}).fill('潮汐共振');
 await search.getByRole('button',{name:'在 会话 B 中定位命中记录',exact:true}).waitFor();expect(new Set(searched)).toEqual(new Set([a,b]));expect(historyReads).toBe(0);
 sessions[1].summary={...offlineSession({id:b,title:'会话 B'}).session,latestTurn:{id:'new-completion',ordinal:5,status:'completed'}};
 await search.getByRole('button',{name:'在 会话 B 中定位命中记录',exact:true}).click();const child=conversation(page,'会话 B');await child.locator('.session-search-target').waitFor();expect(await child.locator('.session-search-target').innerText()).toContain('历史中寻找潮汐共振');expect(historyReads).toBeGreaterThanOrEqual(1);expect(historyReads).toBeLessThanOrEqual(2);
 expect(await child.locator('.application-workspace').evaluate("(async()=>{const {SessionAttentionStore}=await import('/src/client/session-attention.ts');return new SessionAttentionStore().viewedReceipts();})()")).not.toEqual(expect.arrayContaining([expect.objectContaining({sessionId:'codex:'+b})]));
 await child.getByRole('button',{name:'返回最新消息',exact:true}).click();await child.getByText('原始内容 会话 B',{exact:true}).waitFor();await page.locator('.office-session-sidebar').getByRole('searchbox',{name:'搜索会话名称和正文'}).fill('');await selectOffice(page,'会话 A');expect(await conversation(page,'会话 A').locator('.codex-composer textarea').inputValue()).toBe('保留未发送草稿');expect(await conversation(page,'会话 A').locator('.application-workspace').getAttribute('data-retained')).toBe('yes');expect(posts.filter(p=>p.path.endsWith('/messages'))).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();}},25000);
it('on phones searches only the chosen scope, ignores forged targets and reveals a collapsed original activity',async()=>{const{page,errors}=await fixture(390);const searched:string[]=[];let historyReads=0;try{
 await page.route('**/api/workspace/sessions/*/search?*',async route=>{const id=new URL(route.request().url()).pathname.split('/')[4];searched.push(id);await route.fulfill({json:{sessionId:id,nativeThreadId:id,hits:[{itemId:'old-tool',turnId:'old-turn',role:'tool',kind:'commandExecution',timestamp:null,snippet:'整理潮汐结果'+('很长的上下文'.repeat(60)),before:'activity-context'}],nextCursor:null,scanned:10,source:'native',partial:false,note:''}});});
 await page.route('**/api/workspace/sessions/*/history?*',async route=>{historyReads++;await route.fulfill({json:{threadId:a,items:[{id:'old-tool',turnId:'old-turn',role:'tool',kind:'commandExecution',text:'',activitySteps:[{kind:'command',label:'整理潮汐结果'}],activityStatus:'completed',timestamp:null},...Array.from({length:20},(_,i)=>({id:'after-'+i,role:'assistant',kind:'agentMessage',text:'后面的原始消息 '+i,timestamp:null}))],nextCursor:null,hasMore:false,observedAt:new Date().toISOString()}});});
 await page.addInitScript(({a,b})=>{if(window===window.top)localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,windows:[b,a],positions:{}}));},{a,b});await office(page);await conversation(page,'会话 A').locator('.codex-composer textarea').waitFor();
 await page.evaluate(({a,b})=>window.postMessage({type:'cloustra-office-search-target',sessionId:a,target:{requestId:crypto.randomUUID(),sessionId:a,nativeThreadId:b,query:'潮汐',itemId:'fake',snippet:'fake',before:'forged',role:'user',kind:'userMessage',timestamp:null}},location.origin),{a,b});expect(historyReads).toBe(0);
 await catalog(page);const dialog=page.getByRole('dialog',{name:'办公室目录',exact:true});await dialog.getByRole('searchbox').focus();await dialog.getByRole('combobox',{name:'搜索范围'}).selectOption('current');await dialog.getByRole('searchbox',{name:'搜索会话名称和正文'}).fill('潮汐');await dialog.getByRole('button',{name:'在 会话 A 中定位命中记录',exact:true}).click();expect(new Set(searched)).toEqual(new Set([a]));
 const child=conversation(page,'会话 A'),node=child.locator('.session-search-target');await node.waitFor();await expect.poll(()=>child.locator('details.conversation-activity').getAttribute('open')).not.toBeNull();expect(await node.innerText()).toContain('整理潮汐结果');const box=(await node.boundingBox())!,viewport=(await child.locator('.main-body').boundingBox())!;expect(box.y).toBeGreaterThanOrEqual(viewport.y);expect(box.y).toBeLessThan(viewport.y+viewport.height);const toolbar=(await child.locator('.session-search-toolbar').boundingBox())!;expect(box.y).toBeGreaterThanOrEqual(toolbar.y+toolbar.height);expect(errors).toEqual([]);
 }finally{await page.close();}},25000);

it.each([1440,390])('keeps town/office navigation at the top and preserves the Session when returning at width %s',async width=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{}}},{page,errors}=await fixture(width,false,false,host);try{
  await office(page);const child=conversation(page,'会话 B'),input=child.locator('.codex-composer textarea');await input.fill('导航保留草稿');await child.locator('.application-workspace').evaluate(()=>{(window as any).navigationMarker='retained';});
  if(width>760){const title=(await child.locator('.topbar h1').boundingBox())!,menu=(await page.getByRole('button',{name:'办公室会话列表',exact:true}).boundingBox())!,left=(await page.locator('.office-session-sidebar>header').boundingBox())!;expect(Math.abs(title.y+title.height/2-menu.y-menu.height/2)).toBeLessThanOrEqual(2);expect(Math.abs(title.y+title.height/2-left.y-left.height/2)).toBeLessThanOrEqual(2);}
  else await catalog(page);
  const scope=width>760?page.locator('.office-session-sidebar'):page.getByRole('dialog',{name:'办公室目录',exact:true});const nav=scope.getByRole('navigation',{name:'城镇与办公室',exact:true});await page.screenshot({path:`.local/office-navigation-check/directory-${width}.png`});await nav.getByRole('button',{name:'城镇',exact:true}).click();await page.getByRole('button',{name:'进入 AI中心',exact:true}).waitFor();
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();expect(await input.inputValue()).toBe('导航保留草稿');expect(await child.locator('.application-workspace').evaluate(()=>(window as any).navigationMarker)).toBe('retained');
  if(width<=760)await catalog(page);await scope.getByRole('button',{name:'返回上一级',exact:true}).click();await page.getByRole('button',{name:'进入 AI中心',exact:true}).waitFor();
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();const room=page.locator('.town-room-detail');await room.locator('.codex-composer textarea').waitFor();
  if(width<=760)await page.getByRole('button',{name:'房间会话列表',exact:true}).click();const roomScope=width>760?page.locator('.office-session-sidebar'):page.getByRole('dialog',{name:'房间目录',exact:true});await roomScope.getByRole('button',{name:'返回上一级',exact:true}).click();await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).waitFor();
  await page.getByRole('button',{name:'进入房间 办公项目',exact:true}).click();if(width<=760)await page.getByRole('button',{name:'房间会话列表',exact:true}).click();await roomScope.getByRole('navigation',{name:'城镇与办公室',exact:true}).getByRole('button',{name:'办公室',exact:true}).click();expect(await input.inputValue()).toBe('导航保留草稿');expect(errors).toEqual([]);
  await page.screenshot({path:`.local/office-navigation-check/office-${width}.png`});
 }finally{await page.close();}
},30000);

it('opens the phone Session directory with a horizontal swipe and keeps vertical scrolling, editing and pinch separate',async()=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}},{page}=await fixture(390,true,false,host);try{
  await page.setViewportSize({width:390,height:844});await office(page);const child=conversation(page,'会话 A'),input=child.locator('.codex-composer textarea'),history=child.locator('.main-body');await input.fill('手势保留草稿');await history.evaluate(el=>{el.scrollTop=0;});
  const box=(await history.boundingBox())!,cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const swipe=async(x:number,y:number,dx:number,dy:number)=>{await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});for(let i=1;i<=6;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/6,y:y+dy*i/6,id:1}]});await page.waitForTimeout(20);}await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
  const paragraph=child.getByText('内容段落 12：继续观察任务进展。',{exact:true});await paragraph.scrollIntoViewIfNeeded();const textBox=(await paragraph.boundingBox())!,swipeY=textBox.y+textBox.height/2;
  const drawer=page.getByRole('dialog',{name:'办公室目录',exact:true});await swipe(300,swipeY,-180,0);await drawer.waitFor();await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();expect(await input.inputValue()).toBe('手势保留草稿');
  await child.locator('.office-session-page[data-office-active="true"]').waitFor();await paragraph.scrollIntoViewIfNeeded();const again=(await paragraph.boundingBox())!;await swipe(80,again.y+again.height/2,180,0);await drawer.waitFor();await drawer.getByRole('button',{name:'关闭办公室目录',exact:true}).click();
  await history.evaluate(el=>{el.scrollTop=250;});await swipe(200,box.y+220,0,-130);await expect.poll(()=>history.evaluate(el=>el.scrollTop)).toBeGreaterThan(290);expect(await drawer.isVisible()).toBe(false);
  const composer=(await input.boundingBox())!;await swipe(composer.x+composer.width-20,composer.y+20,-120,0);expect(await drawer.isVisible()).toBe(false);expect(await input.inputValue()).toBe('手势保留草稿');
  // A pinch belongs to the layout zoom controller, including when it starts as one finger.
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:100,y:box.y+100,id:1}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:100,y:box.y+100,id:1},{x:280,y:box.y+100,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:130,y:box.y+100,id:1},{x:250,y:box.y+100,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await expect.poll(()=>scale(page)).not.toBe('100');expect(await drawer.isVisible()).toBe(false);
  // Same-origin does not authorize a top-level/foreign frame to open a retained Session's menu.
  await page.evaluate(async id=>{window.postMessage({type:'cloustra-office-directory',sessionId:id},location.origin);await new Promise(resolve=>setTimeout(resolve,100));},a);expect(await drawer.isVisible()).toBe(false);
 }finally{await page.close();}
},25000);

it.each([390,1440])('hides redundant cloud/direct controls in the town and session at %i pixels',async width=>{
 const {page}=await fixture(width,false,true);
 try{
  await page.goto(origin+'/?town=1');
  await page.locator('.town-workspace').waitFor();
  expect(await page.getByRole('group',{name:'选择连接方式'}).locator('visible=true').count()).toBe(0);
  await page.goto(origin+'/tests/fixtures/office-sessions.html?officeSession='+a+'&workspaceSession='+a+'&app=codex');
  await page.getByText('原始内容 会话 A',{exact:true}).waitFor();
  expect(await page.getByRole('group',{name:'选择连接方式'}).locator('visible=true').count()).toBe(0);
  await page.getByText('连接设置',{exact:true}).click();expect(await page.getByRole('button',{name:'云端',exact:true}).isVisible()).toBe(true);
 }finally{await page.close();}
},20000);

it.each([390,1440])('runs the target collaboration document with original Session, composer and interaction inside a retained host page at %i pixels',async width=>{
 const {page,posts,errors}=await fixture(width);
 try{
  await page.route('**/api/codex-server',r=>r.fulfill({json:{capabilities:{collaboration:1,collaborationFrame:1,history:true},catalog:{connected:false,models:[],account:'unavailable'},projects:[],sessions:[]}}));
  await page.route('**/api/workspace/town-layout*',r=>r.fulfill({json:{revision:0,layout:{version:1,columns:2,windows:[],positions:{},assignments:{[p]:'69f0df80-2cb8-4ff5-96ec-8cc045fe0a81'}}}}));
  const src=`${origin}/office.html?collaborationFrame=1&collaboration=${a}&parentOrigin=${encodeURIComponent(origin)}`;
  await page.route('**/collaboration-test',r=>r.fulfill({contentType:'text/html',body:`<h1>Mini 保留页面</h1><script>addEventListener('message',e=>{if(e.data.type==='cloustra-collaboration-ready')window.readyHost=e.data.hostId})</script><iframe title="Air" style="width:${width}px;height:850px;border:0" src="${src}"></iframe>`}));
  await page.goto(origin+'/collaboration-test');const air=page.frameLocator('iframe[title="Air"]');await air.getByText('办公项目',{exact:true}).click();
  await air.getByText('原始内容 会话 B',{exact:true}).waitFor();expect(page.url()).toBe(origin+'/collaboration-test');expect(await page.evaluate(()=>(window as any).readyHost)).toBe(a);
  await air.locator('.codex-composer textarea').fill('目标原会话验收');await air.getByRole('button',{name:'发送到原会话',exact:true}).click();await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);expect(posts.find(p=>p.path.endsWith('/messages'))?.path).toContain(b);
  await openInteractions(air);await air.getByRole('dialog',{name:'会话交互 · 会话 B',exact:true}).waitFor();expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([{cached:false,failure:'503'},{cached:true,failure:'404'},{cached:true,failure:'invalid'},{cached:false,failure:'aborted'}])('opens the local office and reconciles edits after layout sync recovers (cached=$cached, failure=$failure)',async({cached,failure})=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[a],positions:{}}};
 const {page}=await fixture(1440,false,false,host);
 let unavailable=true,failedReads=0,earlyWrites=0;
 try{
  if(cached)await page.addInitScript(id=>localStorage.setItem('butler:town-layout:v1',JSON.stringify({version:1,columns:2,assignments:{},windows:[id],positions:{}})),a);
  await page.route('**/api/workspace/town-layout*',route=>{
   if(!unavailable)return route.fallback();
   if(route.request().method()==='POST')earlyWrites++;else failedReads++;
   if(failure==='aborted')return route.abort('failed');
   if(failure==='invalid')return route.fulfill({json:{revision:'invalid'}});
   return route.fulfill({status:Number(failure),json:{error:'Unavailable'}});
  });
  await office(page);
  await expect.poll(()=>failedReads).toBeGreaterThan(0);
  if(cached)await conversation(page,'会话 A').waitFor();
  await add(page,'会话 B');
  await conversation(page,'会话 B').waitFor();
  expect(await page.locator('.town-workspace > .town-notice').allTextContents()).toEqual([]);
  expect(earlyWrites).toBe(0);
  unavailable=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>host.layout.windows.slice().sort()).toEqual([a,b]);
  await page.context().setOffline(true);
  await conversation(page,'会话 B').waitFor();
  expect(await page.getByText(/办公室布局|房间位置暂未同步/).count()).toBe(0);
 }finally{await page.close();}
},20000);

it('keeps the local office open when the session directory becomes unavailable', async () => {
 const {page}=await fixture();
 try {
  const failed=new Set<string>();
  await page.route(/\/api\/workspace\/(directory|town-room-layout)(?:\?|$)/,route=>{
   failed.add(new URL(route.request().url()).pathname);
   return route.fulfill({status:503,json:{error:'fixture read unavailable'}});
  });
  await office(page);
  await expect.poll(()=>failed.has('/api/workspace/directory')).toBe(true);
  expect(await page.locator('.town-workspace > .town-notice').count()).toBe(0);
  expect(await page.getByText(/fixture read unavailable|目录同步暂缓|暂时无法读取房间位置/).count()).toBe(0);
 } finally {await page.close();}
});

it.each([1440,390])('shows the live interaction count in the office directory before its catalog catches up at %s px',async width=>{
 const host={revision:1,layout:{version:1,columns:2,assignments:{},windows:[b,a],positions:{}}};
 const engine=width===390?await webkit.launch({headless:true}):browser;
 const {page,sessions}=await fixture(width,false,false,host,engine);
 const thread='44444444-4444-4444-8444-444444444444';
 sessions[0].nativeThreadId=thread;
 sessions[0].pendingInteractionCount=0;
 sessions[1].pendingInteractionCount=3;
 let answered=false;
 await page.route('**/sessions/'+thread+'/interactions*',route=>{
  const source=new URL(route.request().url()).searchParams.get('source');
  const question={id:'async:office',threadId:thread,turnId:'turn',sourceItemId:'office-question',kind:'question',title:'办公室问题',state:answered?'answered':'unanswered',questions:[{id:'q',question:'继续测试？',header:'确认',isOther:false,isSecret:false,options:null}]};
  return route.fulfill({json:{threadId:thread,source,items:[],questionHistory:source==='history'?[question]:[]}});
 });
 try{
  await office(page);
  const uw=page.getByRole('button',{name:/^会话交互/});
  await expect.poll(()=>uw.getAttribute('aria-label')).toContain('1 项待处理');
  if(width===390)await catalog(page);
  const list=width===390?page.getByRole('dialog',{name:'办公室目录',exact:true}):page.locator('.office-session-sidebar');
  const count=(name:string)=>list.getByRole('button',{name:'查看 '+name,exact:true}).locator('.codex-session-pending');
  await expect.poll(()=>count('会话 A').allTextContents(),{timeout:1500}).toEqual(['1']);
  expect(await count('会话 B').allTextContents()).toEqual(['3']);
  sessions[0].pendingInteractionCount=1;
  if(width===390)await list.getByRole('button',{name:'查看 会话 A',exact:true}).click();
  await Promise.all([
   page.waitForResponse(r=>new URL(r.url()).pathname==='/api/workspace/directory'),
   page.evaluate("import('/src/client/sync-events.ts').then(m=>m.dispatchSyncEvent({type:'session.changed',app:'codex'}))"),
  ]);
  answered=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>uw.getAttribute('aria-label')).not.toContain('项待处理');
  if(width===390)await catalog(page);
  await expect.poll(()=>count('会话 A').count(),{timeout:1500}).toBe(0);
  expect(await count('会话 B').allTextContents()).toEqual(['3']);
 }finally{await page.close();if(engine!==browser)await engine.close();}
},30000);

it('retries failed photo and file uploads without reselecting, duplicating or sending a draft',async()=>{
 const {page,posts,errors}=await fixture(1200);
 const png=await sharp({create:{width:2,height:2,channels:3,background:'red'}}).png().toBuffer();
 const received:string[]=[];
 let photos=0;
 try{
  await page.route('**/api/upload-transfers',route=>{
   const {id,name,mime,size}=route.request().postDataJSON();
   if(++photos===1)return route.fulfill({status:422,json:{error:'Photo upload failed'}});
   return route.fulfill({json:{id,status:'complete',nextIndex:1,receivedBytes:size,attachment:{id:b,name,mimeType:mime,size,url:'/api/attachments/'+b}}});
  });
  await page.route('**/api/uw/codex/sessions/*/documents/upload*',route=>{
   const body=route.request().postDataBuffer()!.toString();
   received.push(body);
   if(body==='retry'&&received.filter(s=>s==='retry').length===1)return route.fulfill({status:422,json:{error:'File upload failed'}});
   return route.fulfill({json:{threadId:a,id:body,name:body+'.txt',kind:'file',revision:0,pageCount:0,sourcePath:'/private/uw-documents/'+body+'/original.txt'}});
  });
  await office(page);await add(page,'会话 A');
  const first=conversation(page,'会话 A'),input=first.locator('.codex-composer textarea');
  await input.fill('请一起查看');
  const chooser=page.waitForEvent('filechooser');
  await first.getByRole('button',{name:'添加图片或文件',exact:true}).click();
  await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await chooser).setFiles([
   {name:'photo.png',mimeType:'image/png',buffer:png},
   ...['retry','ready'].map(name=>({name:name+'.txt',mimeType:'text/plain',buffer:Buffer.from(name)}))
  ]);
  const photo=first.getByRole('button',{name:'重试上传 photo.png',exact:true});
  const file=first.getByRole('button',{name:'重试上传 retry.txt',exact:true});
  await photo.waitFor();await file.waitFor();
  expect(await first.getByRole('button',{name:'重试上传 ready.txt'}).count()).toBe(0);
  const send=first.getByRole('button',{name:'发送到原会话',exact:true});
  expect(await send.isDisabled()).toBe(true);
  await photo.click();await first.locator('.codex-draft-image.ready').waitFor();
  expect(await send.isDisabled()).toBe(true);
  await file.click();
  await expect.poll(()=>send.isEnabled()).toBe(true);
  expect(await first.locator('.codex-draft-file-info strong').allTextContents()).toEqual(['retry.txt','ready.txt']);
  expect(await input.inputValue()).toBe('请一起查看');
  expect(await first.locator('.codex-image-upload-error').count()).toBe(0);
  expect(photos).toBe(2);expect(received.sort()).toEqual(['ready','retry','retry']);
  expect(posts.filter(p=>p.path.endsWith('/messages'))).toHaveLength(0);
  await send.click();
  await expect.poll(()=>posts.filter(p=>p.path.endsWith('/messages')).length).toBe(1);
  expect(posts.find(p=>p.path.endsWith('/messages'))?.body).toMatchObject({attachmentIds:[b],text:expect.stringMatching(/请一起查看[\s\S]*retry\.txt[\s\S]*ready\.txt/)});
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('copies selected draft images and all attachments with text between office sessions',async()=>{
 const {page,errors}=await fixture(1200);
 try{
  await page.addInitScript(()=>{
   // Exercise the clipboard formats without touching the computer's clipboard.
   let saved:ClipboardItem[]=[];
   Object.defineProperty(navigator,'clipboard',{value:{read:async()=>saved,async write([item]:ClipboardItem[]){
    saved=[item];
    const html=await (await item.getType('text/html')).text();
    const text=item.types.includes('text/plain')?await (await item.getType('text/plain')).text():'';
    const image=await item.getType('image/png');
    document.documentElement.dataset.copied=JSON.stringify({html,text,size:image.size});
   }}});
  });
  await page.route('**/api/uw/codex/sessions/*/documents/upload*',route=>route.fulfill({status:503,json:{error:'offline'}}));
  await page.route('**/api/codex-images*',route=>route.fulfill({status:503,json:{error:'offline'}}));
  await office(page);await add(page,'会话 A');
  const first=conversation(page,'会话 A'),input=first.locator('.codex-composer textarea');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPmQAAAAASUVORK5CYII=','base64');
  await input.fill('看这两张图');
  const picker=page.waitForEvent('filechooser');
  await first.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await picker).setFiles([
   {name:'甲.png',mimeType:'image/png',buffer:png},{name:'乙.png',mimeType:'image/png',buffer:png},
   {name:'笔记.txt',mimeType:'text/plain',buffer:Buffer.from('draft')}
  ]);
  await input.press('ControlOrMeta+a');
  expect(await first.locator('.codex-composer [aria-pressed=true].draft-pick').count()).toBe(3);
  await input.press('ControlOrMeta+c');
  const copied=async()=>JSON.parse(await page.locator('html').getAttribute('data-copied')||'{}');
  await expect.poll(async()=>(await copied()).text).toBe('看这两张图');
  expect((await copied()).size).toBe(png.length);
  const all=await copied();
  await add(page,'会话 B');
  const second=conversation(page,'会话 B'),target=second.locator('.codex-composer textarea');
  await target.fill('前后');
  const paste=async(clip:{html:string;text:string})=>target.evaluate((el:HTMLTextAreaElement,clip)=>{
   const data=new DataTransfer();data.setData('text/html',clip.html);if(clip.text)data.setData('text/plain',clip.text);
   el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}));
  },clip);
  await target.press('ArrowLeft');
  await paste(all);
  expect(await target.inputValue()).toBe('前看这两张图后');
  expect(await second.locator('.codex-draft-image').count()).toBe(2);
  expect(await second.getByRole('button',{name:'移除文件 笔记.txt'}).count()).toBe(1);
  expect(await second.locator('.draft-pick[aria-pressed=true]').count()).toBe(0);
  await second.getByRole('button',{name:'粘贴图片',exact:true}).click();
  await expect.poll(()=>second.locator('.codex-draft-image').count()).toBe(4);
  expect(await second.locator('.codex-draft-file').count()).toBe(1);
  await selectOffice(page,'会话 A');
  await input.press('Escape');
  await input.press('ArrowRight');
  await first.getByRole('button',{name:'选择图片 乙.png'}).click();
  await first.getByRole('button',{name:'复制所选'}).click();
  await expect.poll(async()=>(await copied()).text).toBe('');
  const single=await copied();
  expect(single.html).not.toEqual(all.html);
  await selectOffice(page,'会话 B');
  await target.focus();
  await paste(single);
  expect(await second.getByRole('button',{name:'移除图片 乙.png'}).count()).toBe(3);
  expect(await second.getByRole('button',{name:'移除图片 甲.png'}).count()).toBe(2);
  expect(await target.inputValue()).toBe('前看这两张图后');
  // A stale clipboard marker must not pick up the latest private files.
  await paste(all);
  expect(await second.locator('.codex-draft-image').count()).toBe(5);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('shows progress and a working retry in an embedded conversation with no cached transcript',async()=>{
 const {page}=await fixture(1440,false,false,{revision:1,layout:{version:1,columns:2,assignments:{},windows:[a,b],positions:{}}});
 let release!:()=>void;
 const waiting=new Promise<void>(r=>release=r);
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html');
  await page.route('**/api/**/sync**',async route=>{
   await waiting;
   await route.fallback().catch(()=>{});
  });
  await page.getByRole('button',{name:'我的办公室',exact:true}).click();
  const panel=page.locator('.office-session-window:visible');
  await panel.getByText(/正在读取.*会话历史/).waitFor({timeout:4000});
  await panel.getByRole('button',{name:'重试读取会话'}).click({timeout:4000});
  release();
  await panel.getByText('原始内容 会话 B',{exact:true}).waitFor({timeout:5000});
  expect(await panel.getByRole('button',{name:'重试读取会话'}).count()).toBe(0);
 }finally{release();await page.close()}
},25000);

it('offers rename from a movable office window header and preserves its open draft on cancel',async()=>{
 const {page,errors}=await fixture();
 try{
  await office(page,true);await add(page,'会话 A');
  const draft=frame(page,'会话 A').locator('.codex-composer textarea');
  await draft.fill('未发送草稿');
  await page.getByRole('button',{name:'移动窗口 会话 A',exact:true}).click({button:'right'});
  await page.getByRole('menuitem',{name:'重命名'}).click();
  await page.getByLabel('会话新名称').fill('取消改名');
  await page.getByRole('dialog',{name:'重命名会话'}).getByText('取消').click();
  expect(await draft.inputValue()).toBe('未发送草稿');
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('offers rename from the open session title in both desktop and phone layouts',async()=>{
 const {page,errors}=await fixture();
 try{
  await page.goto(origin+'/tests/fixtures/office-sessions.html?officeSession='+a+'&workspaceSession='+a+'&app=codex');
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:820});
   await page.getByRole('heading',{name:'会话 A',exact:true}).click({button:'right'});
   await page.getByRole('menuitem',{name:'重命名'}).click();
   expect(await page.getByLabel('会话新名称').inputValue()).toBe('会话 A');
   await page.getByLabel('会话新名称').press('Escape');
  }
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);
