import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {createFormOffer} from '../src/shared/website-fill';
import {openModelCommand} from '../src/shared/model-management';
import {modelSetupBody} from '../src/shared/model-setup';
import {fixtureKeeper,openTestModel} from './model-service-fixture';
import {emptyTownLayout} from '../src/shared/town-layout';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page,type Route} from 'playwright-core';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});await server.listen();
 origin='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
async function open(query=''){
 const page=await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true});
 await page.goto(origin+'/tests/fixtures/android-workspace.html'+query);
 await page.getByRole('navigation',{name:'主导航'}).waitFor();
 return page;
}
const back=(page:Page)=>page.evaluate(()=>!window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));

async function expectProjectOutline(page:Page,count:number){
 const rows=page.locator('.android-directory .android-list-row');
 await rows.first().waitFor();
 const edges=await rows.evaluateAll(nodes=>nodes.map(row=>{
  const style=getComputedStyle(row);
  return {
   top:[style.borderTopWidth,style.borderTopLeftRadius,style.borderTopRightRadius].map(value=>parseFloat(value)>0),
   bottom:[style.borderBottomWidth,style.borderBottomLeftRadius,style.borderBottomRightRadius].map(value=>parseFloat(value)>0),
   divider:parseFloat(getComputedStyle(row.querySelector('.android-row-content')!).borderBottomWidth)>0,
  };
 }));
 expect(edges).toHaveLength(count);
 edges.forEach(({top,bottom,divider},index)=>{
  expect(top).toEqual(Array(3).fill(index===0));
  expect(bottom).toEqual(Array(3).fill(index===count-1));
  expect(divider).toBe(index<count-1);
 });
}

it('keeps only back and Mspace beside the project session heading at every width',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const project='11111111-1111-4111-8111-111111111111',updatedAt='2026-11-05T00:00:00Z';
 const sessions=['实验记录与说明','文献整理'].map((title,i)=>{
  const id=i?'22222222-2222-4222-8222-222222222222':'33333333-3333-4333-8333-333333333333';
  const nativeThreadId=i?'44444444-4444-4444-8444-444444444444':'55555555-5555-4555-8555-555555555555';
  return {id,projectId:project,title,nativeThreadId,cwd:'/fixture',agent:'codex',collaboration:'execute_reply',archived:false,updatedAt,
   summary:{id:nativeThreadId,title,cwd:'/fixture',provider:'codex',model:'gpt',updatedAt,archived:false,state:'running',stateSource:'native',latestTurn:{id:'turn',status:'inProgress'},capabilities:{read:true,send:true,interrupt:true}}};
 });
 const sent:string[]=[];
 try{
  page.setDefaultTimeout(8000);
  await page.route('**/api/**',(route:Route)=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/messages')&&route.request().method()==='POST')sent.push(path);
   if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:'设计部',roots:['/fixture'],nativeProjectId:null}],sessions,observedAt:updatedAt,sync:{available:true,note:''}}});
   const session=sessions.find(s=>path.includes(s.id)||path.includes(s.nativeThreadId));
   if(session&&path.endsWith('/settings'))return route.fulfill({json:{threadId:session.nativeThreadId,model:'gpt',reasoningEffort:'low',canEdit:false,revision:'a'.repeat(64),models:[]}});
   if(session&&path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'one',detail:{
    workspace:{sessionId:session.id,projectId:project,source:'live'},session:session.summary,items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'已读取'+session.title,timestamp:null}],
    latestTurn:session.summary.latestTurn,coverage:'complete',coverageNote:'',totalItems:1,usage:{source:'fixture',note:''},observedAt:updatedAt}}});
   const bootstrap={csrfToken:'fixture-csrf',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'工作电脑',platform:'linux',architecture:'x64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:updatedAt},adapters:[],messages:[],tasks:[]};
   return route.fulfill({json:path==='/api/bootstrap'?bootstrap:path==='/api/mobile/access'?{mode:'local',paired:true,enabled:true}:path==='/api/apps/codex/bridge'?{state:'ready',canSend:true,reason:'',interruptCurrentTurn:true}:path.endsWith('/deliveries')?[]:{csrfToken:'fixture-csrf',computers:[],devices:[]}});
  });
  await page.goto(origin+'/?workspaceTab=projects');
  await expectProjectOutline(page,1);
  await page.getByRole('button',{name:/设计部.*2 个会话/}).tap();
  await page.locator('.android-list-row').filter({hasText:'实验记录与说明'}).tap();
  await page.getByText('已读取实验记录与说明',{exact:true}).waitFor();
  const header=page.locator('.android-detail-mast');
  const backToProject=header.getByRole('button',{name:'返回项目',exact:true});
  expect(await page.getByRole('heading',{name:'实验记录与说明',exact:true}).count()).toBe(1);
  expect(await header.innerText()).toContain('设计部');
  expect(await header.innerText()).toContain('运行中');
  const form=page.locator('.codex-composer'),input=form.locator('textarea');
  const stop=form.getByRole('button',{name:'停止当前回合'}),send=form.getByRole('button',{name:'发送到原会话'});
  await stop.waitFor();
  const status=page.locator('.main-body [data-session-history]:visible > .native-activity-status');
  await status.waitFor();
  expect(await page.locator('.codex-composer-wrap .native-activity-status').count()).toBe(0);
  expect(await status.locator('.native-turn-stop').count()).toBe(0);
  expect(await send.count()).toBe(0);
  await stop.tap({trial:true});
  await input.fill('留在当前会话的草稿');
  const launcher=header.getByRole('button',{name:'打开 Mspace',exact:true});
  expect(await launcher.count()).toBe(1);
  expect(await launcher.innerText()).toBe('Mspace');
  expect(await page.getByRole('button',{name:/UW 助手/}).count()).toBe(0);
  for(const [width,height] of [[390,844],[320,600],[320,380],[440,780],[480,780],[844,390],[1280,800]]){
   await page.setViewportSize({width,height});
   await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height'))).toBe(`${height}px`);
   await expect.poll(()=>launcher.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return box.right>=innerWidth-22&&box.right<=innerWidth&&box.top>=0&&box.bottom<=56&&el.scrollWidth<=el.clientWidth;
   })).toBe(true);
   const title=header.getByRole('heading',{name:'实验记录与说明',exact:true});
   expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(60);
   expect((await header.boundingBox())!.height).toBeLessThanOrEqual(56);
   expect(await page.locator('.application-workspace .topbar:visible').count()).toBe(0);
   expect(await header.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   expect(await input.inputValue()).toBe('留在当前会话的草稿');
   expect(await input.evaluate(el=>el===document.activeElement)).toBe(true);
   for(const control of [stop,send,launcher]){
    expect(await control.isEnabled()).toBe(true);
    expect(await control.evaluate(el=>{
     const {x,y,width,height}=el.getBoundingClientRect();
     return width>0&&height>0&&el.contains(document.elementFromPoint(x+width/2,y+height/2));
    })).toBe(true);
   }
   expect(await header.getByRole('button').count()).toBe(2);
   for(const control of [stop,backToProject,launcher]){
    const box=(await control.boundingBox())!;
    expect(Math.min(box.width,box.height)).toBeGreaterThanOrEqual(44);
   }
  }
  await page.setViewportSize({width:320,height:720});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height'))).toBe('720px');
  await launcher.tap();
  await page.getByRole('dialog',{name:/^Magic Space · /}).waitFor();
  expect(await page.locator('.companion-actions').count()).toBe(0);
  await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();
  expect(await input.inputValue()).toBe('留在当前会话的草稿');
  await backToProject.tap();
  await page.locator('.android-list-row').filter({hasText:'文献整理'}).tap();
  await page.getByText('已读取文献整理',{exact:true}).waitFor();
  expect(await page.getByRole('heading',{name:'文献整理',exact:true}).count()).toBe(1);
  expect(await input.inputValue()).toBe('');
  await backToProject.tap();
  await page.locator('.android-list-row').filter({hasText:'实验记录与说明'}).waitFor();
  expect(sent).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([
 {android:true,development:false},
 {android:false,development:false},
 {android:false,development:true},
])('opens the signed-in model editor from Hub on the selected device (Android $android, separate development port $development)',async({android,development})=>{
 const accountOrigin='https://hub.example',hostId=crypto.randomUUID(),sessionId=crypto.randomUUID();
 const [accountId,brainId]=JSON.parse(fixtureKeeper),binding={accountId,brainId};
 const hosts=[hostId,brainId].map(id=>({id,name:id===brainId?'Mini':'Linux',online:true,
  url:accountOrigin+'/computers/'+id+'/',platform:id===brainId?'darwin':'linux',
  developmentUrl:accountOrigin+(id===brainId?':8445/':':8446/')}));
 const entry=new URL(development?hosts[0].developmentUrl:hosts[0].url);
 const setupPath=development?'/api/account/model-setup':'/computers/'+brainId+'/api/credentials/model-setup';
 const dataDir=await mkdtemp(join(tmpdir(),'mobile-model-'));
 const db=new BrainWebPasswords(dataDir,accountId,brainId),models=await openTestModel({dataDir,legacyModel:'deepseek-flash',readLegacyKey:async()=>'fixture-key'});
 const page=await browser.newPage({viewport:{width:360,height:780},isMobile:true,hasTouch:true,...android&&{userAgent:'CloustraWorkspaceAndroid/1'}});
 try{
  page.setDefaultTimeout(8500);
  const csrfToken='c'.repeat(64),catalog=models.catalog(),{offer,privateKey}=await createFormOffer();
  const management={offer,generation:catalog.generation},calls:string[]=[],unexpected:string[]=[];
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==entry.origin||path.endsWith('/model-setup')&&path!==setupPath){
    unexpected.push(url.origin+path);return route.abort();
   }
   const api=path.replace('/computers/'+hostId,'');
   if(api==='/api/account/session')return route.fulfill({json:{account:{id:accountId,brainId,username:'fixture'},
    session:{id:sessionId,expiresAt:Date.now()+60000},csrfToken,hostId,hosts,development,accountOrigin}});
   if(path==='/api/account/website-passwords')return route.fulfill({json:db.dispatch(req.postDataJSON().operation)});
   if(path===setupPath){
    calls.push(req.method());
    expect(url.search).toBe('');
    const setup={configured:true,management};
    if(development){
     expect(req.method()).toBe('POST');
     expect(req.headers()['x-cloustra-account-csrf']).toBe(csrfToken);
     if(req.postDataJSON().input===null){
      expect(req.postDataJSON()).toEqual({binding,sessionId,input:null});
      return route.fulfill({json:setup});
     }
    }else if(req.method()==='GET')return route.fulfill({json:{...binding,sessionId,csrfToken,setup}});
    const {input}=modelSetupBody.parse(req.postDataJSON());
    expect(req.postDataJSON()).toEqual({binding,sessionId,input});
    if(!('intent' in input)||input.intent!=='manage')throw Error('Expected a signed command');
    expect(await openModelCommand(privateKey,binding,management,input)).toEqual({kind:'catalog'});
    return route.fulfill({json:{configured:true,managed:{kind:'catalog',catalog}}});
   }
   if(api==='/api/mobile/access')return route.fulfill({json:{mode:'public',paired:true,enabled:true}});
   if(api==='/api/bootstrap')return route.fulfill({json:{csrfToken,settings:{credentialConfigured:true},system:{hostname:'Linux',platform:'linux'},adapters:[],messages:[],tasks:[]}});
   if(api.startsWith('/api/')||api==='/events')return route.fulfill({json:{csrfToken,projects:[],sessions:[],computers:[],devices:[]}});
   return route.fulfill({response:await route.fetch({url:origin+api+url.search})});
  });
  const english=!android;
  if(english)await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  await page.goto(entry.href);
  const nav=page.getByRole('navigation',{name:english?'Main navigation':'主导航'});
  await nav.getByRole('button',{name:english?'Hub':'枢纽',exact:true}).tap();
  const preferences=page.getByRole('group',{name:english?'Preferences and security':'偏好与安全'});
  const model={name:english?'Cloustra model':'云舱模型',exact:true};
  await preferences.getByRole('button',model).tap();
  const dialog=page.getByRole('dialog',model),phrase=dialog.locator('input[name=phrase]');
  await phrase.waitFor();
  expect(calls).toEqual([]);
  const password='fixture mobile model password';
  await phrase.fill(password);
  await dialog.locator('input[name=again]').fill(password);
  await phrase.press('Enter');
  await dialog.getByRole('button',{name:english?'Connection settings':'连接设置'}).tap();
  await dialog.getByRole('button',{name:english?'Replace the key':'更换密钥'}).tap();
  expect(await dialog.getByLabel('API key',{exact:true}).inputValue()).toBe('');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(calls).toEqual(development?['POST','POST']:['GET','POST']);
  expect(unexpected).toEqual([]);
  expect(new URL(page.url()).origin).toBe(entry.origin);
  expect(new URL(page.url()).pathname).toBe(entry.pathname);
 }finally{await page.close();db.close();models.close();await rm(dataDir,{recursive:true,force:true});}
},30000);

it('keeps account credentials in Hub and the native profile free of duplicate tools',async()=>{
 const page=await open();
 try{
  const nav=page.getByRole('navigation',{name:'主导航'});
  await nav.getByRole('button',{name:'我',exact:true}).tap();
  const me=page.getByRole('main',{name:'我',exact:true});
  await me.getByRole('button',{name:/账号与设备/}).waitFor();
  expect(await me.getByRole('button',{name:/账号与密钥|外观|设置/}).count()).toBe(0);
  expect(await me.getByRole('link',{name:/备份/}).count()).toBe(1);
  await nav.getByRole('button',{name:'枢纽',exact:true}).tap();
  const credentials=page.getByRole('button',{name:'账号与密钥'});
  await credentials.tap();
  expect(await page.getByRole('main',{name:'已打开的工作区'}).innerText()).toBe('credentials');
  expect(await back(page)).toBe(true);
  await credentials.waitFor();
  await page.getByRole('heading',{name:'枢纽',exact:true}).waitFor();
 }finally{await page.close();}
});

it('opens recent conversations in order and returns through the project directory',async()=>{
 const page=await open();
 try{
  const nav=page.getByRole('navigation',{name:'主导航'});
  expect(await nav.getByRole('button').allTextContents()).toEqual(['会话','项目','枢纽','我']);
  expect(await page.locator('.android-list-row strong').allTextContents()).toEqual(['周报草稿','封面排版']);
  expect(await page.locator('.android-list-row').first().innerText()).toContain('未读');
  await nav.getByRole('button',{name:'项目'}).click();
  await expectProjectOutline(page,2);
  await page.getByRole('button',{name:/设计部.*1 个会话/}).click();
  expect(await page.locator('.android-list-row strong').allTextContents()).toEqual(['封面排版']);
  await page.getByRole('button',{name:/封面排版/}).click();
  expect(await page.getByRole('heading',{name:'封面排版'}).isVisible()).toBe(true);
  expect(await nav.isVisible()).toBe(false);
  expect(await back(page)).toBe(true);await page.getByRole('heading',{name:'设计部'}).waitFor();
  expect(await back(page)).toBe(true);await page.getByRole('heading',{name:'项目'}).waitFor();
  expect(await back(page)).toBe(true);await page.getByRole('button',{name:'会话来源，当前经典'}).waitFor();expect(await back(page)).toBe(false);
 }finally{await page.close();}
});

it('keeps the phone source across reopening and reconnecting without changing another phone',async()=>{
 const context=await browser.newContext({viewport:{width:360,height:780},isMobile:true,hasTouch:true});
 const url=origin+'/tests/fixtures/android-workspace.html';
 let offline=false;
 await context.route('**/town-layout?*',route=>offline
  ?route.fulfill({status:503,json:{error:'offline'}})
  :route.fulfill({json:{revision:1,layout:emptyTownLayout()}}));
 try{
  const page=await context.newPage();
  await page.goto(url);
  await page.getByRole('button',{name:'会话来源，当前经典'}).click();
  await page.getByRole('dialog').getByRole('button',{name:/^办公室/}).click();
  await page.close();
  offline=true;
  const reopened=await context.newPage();
  await reopened.goto(url);
  const source=reopened.locator('.phone-source');
  expect(await source.innerText()).toBe('办公室');
  await reopened.getByRole('main').getByText('暂时无法读取城镇布局').waitFor({timeout:3000});
  expect(await reopened.locator('.android-list-row').count()).toBe(0);
  offline=false;
  await reopened.evaluate(()=>window.dispatchEvent(new Event('online')));
  await reopened.getByText('办公室还没有可显示的任务窗口').waitFor({timeout:3000});
  const other=await open();
  try{expect(await other.locator('.phone-source').innerText()).toBe('经典');}
  finally{await other.context().close();}
  await source.click();
  await reopened.getByRole('dialog').getByRole('button',{name:/^经典/}).click();
  await reopened.reload();
  expect(await source.innerText()).toBe('经典');
  expect(await reopened.locator('.android-list-row').count()).toBe(2);
 }finally{await context.close();}
},20000);

it('remembers a separate source per connected computer, and still works if storage is blocked',async()=>{
 const page=await open();
 try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{revision:1,layout:emptyTownLayout()}}));
  const source=page.locator('.phone-source');
  const pick=async(name:RegExp)=>{
   await source.click();
   await page.getByRole('dialog').getByRole('button',{name}).click();
  };
  const switchTo=async(path:string)=>{
   const nav=page.getByRole('navigation',{name:'主导航'});
   await nav.getByRole('button',{name:'项目'}).click();
   await page.evaluate(url=>history.replaceState(null,'',url),path);
   await nav.getByRole('button',{name:'会话'}).click();
  };
  const original=page.url();
  await pick(/^办公室/);
  await switchTo('/computers/12345678-1234-4234-8234-123456789abc/');
  expect(await source.innerText()).toBe('经典');
  await pick(/^城镇/);
  await switchTo(original);
  expect(await source.innerText()).toBe('办公室');
  await switchTo('/computers/12345678-1234-4234-8234-123456789abc/');
  expect(await source.innerText()).toBe('城镇');
  await page.evaluate(()=>Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError');}}));
  await switchTo(original);
  expect(await source.innerText()).toBe('经典');
  await pick(/^办公室/);
  expect(await source.innerText()).toBe('办公室');
 }finally{await page.close();}
},20000);

it('limits the chats dot to unread sessions in the selected office, building, room or project',async()=>{
 const page=await open();
 try{
  await page.route('**/town-layout?*',route=>route.fulfill({json:{revision:1,layout:emptyTownLayout()}}));
  const dot=page.getByLabel('有未读会话');
  const source=page.getByRole('button',{name:/^会话来源/});
  const picker=page.getByRole('dialog',{name:'会话来源'});
  const pick=(name:RegExp)=>picker.getByRole('button',{name}).click();
  expect(await dot.isVisible()).toBe(true);
  await source.click();
  await pick(/^办公室/);
  expect(await dot.isVisible()).toBe(false);
  await source.click();
  await pick(/^AI中心/);
  await pick(/^整栋大楼/);
  await page.reload();
  await page.getByRole('button',{name:'会话来源，当前AI中心',exact:true}).waitFor({timeout:3000});
  expect(await dot.isVisible()).toBe(true);
  await source.click();
  await pick(/^AI中心/);
  await pick(/^设计部/);
  await page.reload();
  await page.getByRole('button',{name:'会话来源，当前AI中心，设计部'}).waitFor({timeout:3000});
  expect(await page.locator('.android-list-row strong').allTextContents()).toEqual(['封面排版']);
  expect(await dot.isVisible()).toBe(false);
  await source.click();
  await pick(/^AI中心/);
  await pick(/^资料室/);
  expect(await dot.isVisible()).toBe(true);
  expect(await page.getByRole('button',{name:/周报草稿/}).innerText()).toContain('未读');
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'项目'}).click();
  await page.getByRole('button',{name:/设计部.*1 个会话/}).click();
  expect(await dot.isVisible()).toBe(false);
 }finally{await page.close();}
},20000);

it('keeps Classic beside search and add without a duplicate device switch under Me',async()=>{
 const page=await open();
 try{
  await page.addInitScript(()=>{
   const meta=document.createElement('meta');
   meta.name='cloustra-android-device';
   meta.content='laptop & <办公电脑>'.repeat(8);
   document.addEventListener('readystatechange',()=>document.head.append(meta),{once:true});
  });
  await page.reload();
  const picker=page.getByRole('button',{name:'会话来源，当前经典'});
  await picker.waitFor({timeout:4500});
  expect(await page.locator('.chat-device,.android-mast img').count()).toBe(0);
  for(const width of [320,390,820]){
   await page.setViewportSize({width,height:750});
   const controls=await page.locator('.android-mast .phone-source,.android-actions button').evaluateAll(nodes=>nodes.map(el=>{
    const {left,right,y,width,height}=el.getBoundingClientRect();
    return {left,right,center:y+height/2,width};
   }));
   expect(controls).toHaveLength(3);
   const [left,search,add]=controls;
   expect(left.right).toBeLessThan(search.left);
   expect(add.right).toBeLessThanOrEqual(width);
   expect(controls.every(c=>Math.abs(c.center-add.center)<1&&c.width>=44)).toBe(true);
  }
  await picker.tap();
  const menu=page.getByRole('dialog',{name:'会话来源'});
  await menu.getByRole('button',{name:/经典 · 全部会话/,pressed:true}).waitFor();
  expect(await back(page)).toBe(true);
  await menu.waitFor({state:'hidden'});
  const nav=page.getByRole('navigation');
  for(const name of ['项目','枢纽','我']){
   await nav.getByRole('button',{name,exact:true}).tap();
   expect(await page.locator('.android-mast .chat-device,.phone-source,.android-mast img').count()).toBe(0);
  }
  const me=page.getByRole('main',{name:'我',exact:true});
  await me.getByRole('button',{name:/账号与设备/}).waitFor();
  expect(await me.getByRole('link',{name:'切换设备'}).count()).toBe(0);
  expect(await me.getByRole('link',{name:/备份/}).count()).toBe(1);
 }finally{await page.close();}
});

it('restores the expanded phone list and scroll position separately for chats and each project',async()=>{
 const page=await open('?longLists');
 try{
  const feed=page.locator('.android-feed'),rows=feed.locator('.android-list-row');
  const tab=(name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click();
  const more=()=>feed.getByRole('button',{name:'显示更多会话'}).click();
  const position=()=>feed.evaluate(el=>el.scrollTop);
  const scrollToRow=async(index:number)=>{
   await rows.nth(index).evaluate(el=>el.scrollIntoView({block:'center'}));
   await expect.poll(position).toBeGreaterThan(0);
   return position();
  };
  await more();const chatsTop=await scrollToRow(51);
  await tab('枢纽');await tab('会话');
  expect(await rows.count()).toBe(80);expect(await position()).toBe(chatsTop);
  await tab('项目');await rows.first().click();
  expect(await rows.count()).toBe(40);expect(await position()).toBe(0);
  await more();const designTop=await scrollToRow(40);
  await rows.nth(40).click();await page.getByRole('heading',{name:'设计部会话41'}).waitFor();
  await back(page);await feed.waitFor();
  expect(await rows.count()).toBe(43);expect(await position()).toBe(designTop);
  await page.getByRole('button',{name:'返回项目列表'}).click();await rows.last().click();
  expect(await rows.count()).toBe(40);expect(await position()).toBe(0);
  await page.getByRole('button',{name:'返回项目列表'}).click();await rows.first().click();
  expect(await rows.count()).toBe(43);expect(await position()).toBe(designTop);
  await tab('会话');expect(await rows.count()).toBe(80);expect(await position()).toBe(chatsTop);
  await page.reload();await feed.waitFor();
  expect(await rows.count()).toBe(40);expect(await position()).toBe(0);
 }finally{await page.close();}
});

it('keeps the same visible rows if an older session moves to the front while reading a conversation',async()=>{
 const page=await open('?longLists&reorder');
 try{
  const feed=page.locator('.android-feed'),target=feed.getByRole('button',{name:/设计部会话25/});
  await target.evaluate(el=>el.scrollIntoView({block:'center'}));
  const top=()=>target.evaluate(el=>el.getBoundingClientRect().top);
  const before=await top();
  await target.click();await page.getByRole('heading',{name:'设计部会话25'}).waitFor();
  await back(page);await feed.waitFor();
  expect(await feed.locator('.android-list-row strong').first().innerText()).toBe('资料室会话43');
  expect(Math.abs(await top()-before)).toBeLessThan(1);
 }finally{await page.close();}
});

it('keeps only the session title across phone project changes and uses host defaults on older hosts',async()=>{
 const page=await open(),requests:Record<string,unknown>[]=[];
 try{
  await page.evaluate("import('/src/client/api.ts').then(api=>api.setToken('synthetic-creation-token'))");
  const model=(id:string,efforts:string[])=>({id,model:id,displayName:id.toUpperCase(),description:'',defaultReasoningEffort:efforts[0],supportedReasoningEfforts:efforts.map(reasoningEffort=>({reasoningEffort,description:''}))});
  await page.route('**/api/workspace/projects/*/session-options',route=>route.request().url().includes('/p1/')
   ?route.fulfill({status:404,json:{error:'旧版主机'}})
   :route.fulfill({json:{models:[model('alpha',['low','max']),model('beta',['medium','high']),model('gamma',['medium','max','ultra'])],defaults:{model:'alpha',effort:'max',permissionMode:'workspace'},permissions:[{id:'workspace',label:'工作区访问',description:''},{id:'read-only',label:'只读',description:''}]}}));
  await page.route('**/api/workspace/sessions',route=>{
   const input=route.request().postDataJSON();requests.push(input);
   return route.fulfill({json:{connected:true,note:'',session:{id:'new',title:input.title,projectId:input.projectId}}});
  });
  const openCreate=async()=>{await page.getByRole('button',{name:'添加',exact:true}).click();await page.getByRole('menuitem',{name:'新建会话'}).click();};
  const dialog=page.getByRole('dialog',{name:'新建会话'}),name=dialog.getByLabel('会话名称'),modelField=dialog.getByLabel('模型',{exact:true}),effort=dialog.getByLabel('思考强度'),permission=dialog.getByLabel('权限模式');
  await openCreate();await modelField.selectOption('gamma');
  expect(await effort.inputValue()).toBe('max');
  await effort.selectOption('ultra');await modelField.selectOption('alpha');
  expect(await effort.inputValue()).toBe('low');
  await effort.selectOption('max');await modelField.selectOption('gamma');
  expect(await effort.inputValue()).toBe('max');
  await modelField.selectOption('beta');
  expect(await effort.inputValue()).toBe('medium');expect(await effort.locator('option').allTextContents()).toEqual(['中','高']);
  await effort.selectOption('high');await permission.selectOption('read-only');await name.fill('手机新会话');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await dialog.getByRole('button',{name:'创建',exact:true}).click();
  await expect.poll(()=>requests.length).toBe(1);
  expect(requests[0]).toMatchObject({title:'手机新会话',projectId:'p0',settings:{model:'beta',effort:'high',permissionMode:'read-only'}});
  await page.getByRole('button',{name:'返回会话'}).click();await openCreate();
  expect(await name.inputValue()).toBe('');
  await name.fill('按默认创建');await modelField.selectOption('beta');
  await effort.selectOption('high');await permission.selectOption('read-only');
  const project=dialog.getByLabel('所属项目');
  await project.selectOption('p1');await dialog.getByText(/此主机暂不支持/).waitFor();
  expect(await name.inputValue()).toBe('按默认创建');
  expect(await modelField.isDisabled()).toBe(true);expect(await permission.inputValue()).toBe('');
  await project.selectOption('p0');await expect.poll(()=>modelField.isEnabled()).toBe(true);
  expect(await name.inputValue()).toBe('按默认创建');
  for(const field of [modelField,effort,permission])expect(await field.inputValue()).toBe('');
  await project.selectOption('p1');await dialog.getByText(/此主机暂不支持/).waitFor();
  await dialog.getByRole('button',{name:'创建',exact:true}).click();
  await expect.poll(()=>requests.length).toBe(2);
  expect(requests[1]).toMatchObject({title:'按默认创建',projectId:'p1'});
  expect(requests[1]).not.toHaveProperty('settings');
  expect(requests[1]?.requestId).not.toBe(requests[0]?.requestId);
 }finally{await page.close();}
});

it('confirms a Codex limit reset on a narrow phone and refreshes without persisting the card',async()=>{
 const page=await open();
 try{
  await page.setViewportSize({width:320,height:720});
  await page.evaluate("import('/src/client/api.ts').then(api=>api.setToken('fixture-token'))");
  const accountKey='1'.repeat(64),creditId='phone-fixture-card';
  const posts:unknown[]=[];
  await page.route('**/api/apps/codex/account**',route=>{
   const req=route.request();
   if(req.method()==='POST'){
    expect(new URL(req.url()).pathname).toBe('/api/apps/codex/account/reset-credits/consume');
    posts.push(req.postDataJSON());
    return route.fulfill({json:{status:'completed',outcome:'reset',message:'额度已重置。'}});
   }
   const credits=posts.length?[]:[{id:creditId,title:'手机测试额度卡',resetType:'codexRateLimits',status:'available',expiresAt:null}];
   return route.fulfill({json:{account:{type:'chatgpt'},accountKey,observedAt:new Date().toISOString(),usageError:null,
    resetCredits:{availableCount:credits.length,credits},canUseResetCredits:true,
    limits:[{id:'codex',windows:[{durationMins:300,usedPercent:posts.length?0:100,resetsAt:null}]}]}});
  });
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'我',exact:true}).tap();
  const card=page.getByRole('region',{name:'Codex 剩余额度'});
  await card.getByRole('button',{name:/使用充值卡/}).tap();
  const confirm=card.getByRole('button',{name:'确认使用并重置'});
  await confirm.waitFor();
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain(creditId);
  expect(posts).toEqual([]);
  await confirm.tap();
  await card.getByText('100%',{exact:true}).waitFor();
  await card.getByText('充值卡 · 0 张可用',{exact:true}).waitFor();
  expect(posts).toEqual([{accountKey,creditId,confirmed:true,requestId:expect.any(String)}]);
 }finally{await page.close();}
},30000);
