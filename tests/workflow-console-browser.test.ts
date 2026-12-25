import {emptyTownLayout} from '../src/shared/town-layout';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Locator,type Page} from 'playwright-core';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordOperation,WebPasswordStatus} from '../src/shared/web-passwords';
// @ts-expect-error Native Electron module without TypeScript declarations.
import {workspacePresentation} from '../native/desktop/workspace-presentation.mjs';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
async function open(query:string,remote=false,withThread=false,touch=false,configured=true,viewport?:{width:number;height:number},historyUnavailable=false){
 const context=await browser.newContext({hasTouch:touch,viewport}),page=await context.newPage();page.setDefaultTimeout(15000);const posts:string[]=[],capabilityReads:string[]=[],clipboardReads:unknown[]=[],items:unknown[]=[];
 let menu='available',desktop='unconfirmed';const actions:string[]=[];
 // These direct links exercise the optional desktop workbench and its toolbar.
 if(query.startsWith('/?')&&!query.includes('workspaceTab=')&&(viewport?.width??1280)>=800)
  await page.addInitScript(()=>localStorage.setItem('cloustra:web-layout','desktop'));
 await page.clock.install();
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;if(route.request().method()==='POST')posts.push(path);if(path==='/api/host/capabilities')capabilityReads.push(path);
  if(query.includes('sharing')&&['/api/host/capabilities','/api/host/codex-connection'].includes(path)){
   if(path.endsWith('codex-connection')){
    const {action}=route.request().postDataJSON();actions.push(action);
    if(action==='enable-menu')menu='enabled';if(action==='disable-menu')menu='available';if(action==='open-shared')desktop='shared';
   }
   await route.fulfill({json:{platform:'linux',observedAt:'',checking:false,archivedConnections:0,features:[],
    codexConnection:{canOpen:true,menu,desktop},readiness:{state:'ready',steps:[
     {id:'codex',label:'连接 Codex',state:'done',detail:'已连接本机 Codex 共享服务。'},
     {id:'model',label:'配置模型',state:'done',detail:'模型凭据已配置。'},
     {id:'mobile',label:'手机 / iPad',state:'optional',detail:'可随时在本机配对，不影响本机使用。',action:'pair-mobile'},
     {id:'documents',label:'文档处理',state:'done',detail:'PDF 运行环境已验证。'}]}}});return;
  }
  if(path.startsWith('/api/clipboard/')){
   // Listing the shared board is a POST. Track the body as well as the path so
   // opening a panel cannot silently send a draft or fetch an attachment.
   clipboardReads.push(path==='/api/clipboard/board'?route.request().postDataJSON():path);
   await route.fulfill({json:{revision:'fixture',items:[]}});return;
  }
  if(path.startsWith('/api/agent-tasks')){
   const value=path.endsWith('/capabilities')?{version:1,available:true,local:!remote,leadModes:remote?['auto']:['auto','fast','deep'],codeLead:'codex',text:true,code:true,plan:true,profiles:[],chatgpt:{official:'remote-mcp-oauth',fallback:'manual',localPlugin:'experimental',desktopProbe:'disabled'},limits:{fastDecisions:2,fastExperts:1,learningRouter:false}}:{version:1,tasks:[],warnings:[],observedAt:Date.now()};
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});return;
  }
  if(path==='/api/files'){await route.fulfill({json:{items:[],breadcrumbs:[],total:0,nextOffset:null,counts:{files:0,photos:0,backups:0,trash:0},uploadLimit:1048576}});return;}
  if(path.startsWith('/api/orchestration/')){
   const value=path==='/api/orchestration/overview'?{version:1,tasks:[],observedAt:Date.now(),available:{text:false,code:false,plan:true},warnings:[]}:path==='/api/orchestration/capabilities'?{supported:true,enabled:false,available:false,localOnly:false,pairedRemote:true,limits:{maxParallelWorkers:4}}:path.endsWith('/capabilities')?{available:false,enabled:false,profiles:[]}:path.endsWith('/plans')?{plans:[]}:path.endsWith('/jobs')?{jobs:[]}:{tasks:[]};
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});return;
  }
  const bootstrap={csrfToken:'fixture-csrf',settings:{model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com/anthropic',credentialConfigured:true,runtime:'fixture'},system:{hostname:'Fixture Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:'2026-10-19T00:00:00Z'},adapters:[],messages:[],tasks:[]};
  if(query.includes('model-panel'))Object.assign(bootstrap.settings,{model:'deepseek-flash',modelService:{
   version:1,canConfigure:!remote,connectionManager:true,custody:'brain',
   models:[{id:'deepseek-flash',label:'DeepSeek Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'}],
  }});
  const thread={id:'11111111-1111-4111-8111-111111111111',provider:'codex',title:'工作流会话',cwd:'/fixture',model:null,updatedAt:'2026-10-19T00:00:00Z',archived:false,state:'idle',stateSource:'fixture',capabilities:{read:true,send:true,interrupt:false}};
  const detail={session:thread,items,coverage:'full',coverageNote:'fixture',totalItems:items.length,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''},observedAt:'2026-10-19T00:00:00Z'};
  if(withThread){
   if(historyUnavailable&&(/\/api\/(?:workspace|apps\/codex)\/sessions\/[^/]+(?:\/(?:sync|history))?$/.test(path))){await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'会话历史暂不可用'})});return;}
   let value:unknown;
   if(path==='/api/apps/codex/bridge')value={state:'ready',canSend:true,reason:'verified'};
   else if(path==='/api/workspace/directory')value={projects:[{id:'22222222-2222-4222-8222-222222222222',name:'工作流项目',roots:['/fixture'],nativeProjectId:null}],sessions:[{id:'33333333-3333-4333-8333-333333333333',projectId:'22222222-2222-4222-8222-222222222222',nativeThreadId:thread.id,title:thread.title,cwd:thread.cwd,updatedAt:thread.updatedAt,archived:false,agent:'codex',collaboration:'execute_reply',summary:thread}],sync:{available:true,note:''},observedAt:thread.updatedAt};
   else if(path.endsWith('/sync'))value={type:'snapshot',cursor:'fixture',detail};
   else if(path==='/api/uw/codex/sessions/'+thread.id)value={threadId:thread.id,messages:[],tasks:[],canSend:true,reason:'fixture'};
   else if(path.endsWith('/documents'))value={items:[]};
   else if(path==='/api/apps/codex/sessions/'+thread.id)value=detail;
   if(value){await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});return;}
  }
  if(path==='/api/workspace/directory'){await route.fulfill({json:{projects:[],sessions:[],observedAt:'',sync:{available:true,note:''}}});return;}
  const value=path==='/api/bootstrap'?bootstrap:path==='/api/apps/codex/sidebar'?{sections:withThread?[{id:'recent',name:'会话',kind:'threads',threads:[thread],projects:[]}]:[],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'manual'},total:0,loaded:0,partial:false,source:'codex-local-state',observedAt:'',note:''}:path==='/api/mobile/access'?{mode:remote?'public':'local',paired:true,enabled:true}:path==='/api/host/capabilities'||path==='/api/host/codex-connection'||path==='/api/host/recheck'?{observedAt:'2026-10-19T00:00:00Z',checking:false,archivedConnections:0,features:[{id:'codex-send',name:'Codex',state:'available',detail:'verified'},{id:'butler',name:'model',state:configured?'partial':'needs-action',detail:configured?'configured':'缺少模型配置'},{id:'documents',name:'documents',state:'available',detail:'verified'}]}:{csrfToken:'fixture-csrf',computers:[],devices:[]};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});
 });
 await page.goto(base+(query.startsWith('/?')?'':'/tests/fixtures/workflow-console.html')+query);
 return {page,context,posts,capabilityReads,clipboardReads,items,actions};
}
async function openRailAction(page:Page,name:string){
 const rail=page.locator('.application-rail'),action=rail.getByRole('button',{name,exact:true});
 if(!await action.isVisible())await rail.getByRole('button',{name:'更多应用与工具'}).click();
 await action.click();
}

async function expectCenterHit(button:Locator){
 expect(await button.evaluate(el=>{
  const {x,y,width,height}=el.getBoundingClientRect();
  return width>0&&height>0&&el.contains(document.elementFromPoint(x+width/2,y+height/2));
 })).toBe(true);
}

it('keeps the classic desktop toolbar compact and all workspace actions reachable across themes',async()=>{
 const f=await open('?view=app&town=1'),{page}=f;
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.evaluate(()=>{localStorage.setItem('mac-butler.interface-theme','classic');window.dispatchEvent(new StorageEvent('storage',{key:'mac-butler.interface-theme'}));});
  await page.locator('html[data-interface-theme=classic]').waitFor();
  const rail=page.locator('.application-rail'),more=rail.getByRole('button',{name:'更多应用与工具'}),device=rail.getByRole('button',{name:'本机 · Fixture Mac'});
  expect(await more.isVisible()).toBe(true);
  expect(await rail.getByRole('button').count()).toBe(4);
  await expectCenterHit(rail.getByRole('button',{name:'找功能',exact:true}));
  expect(await rail.getByRole('img',{name:'云舱'}).isVisible()).toBe(true);
  expect((await rail.boundingBox())?.height).toBe(48);
  await device.click();
  expect(await rail.getByRole('button',{name:'手机连接设置'}).isVisible()).toBe(true);
  await expectCenterHit(rail.getByRole('button',{name:'打开主机锁屏'}));
  expect(await rail.getByRole('button',{name:'打开账号与密钥'}).count()).toBe(0);
  await page.keyboard.press('Escape');
  expect(await device.getAttribute('aria-expanded')).toBe('false');
  await more.click();
  for(const name of ['全部项目','任务','文件中心','打开工作流首页','邮箱','应用中心','打开云舱会议','跨设备剪贴板','外观设置']){
   expect(await rail.getByRole('button',{name,exact:true}).isVisible(),name).toBe(true);
  }
  expect(await rail.getByRole('button',{name:'打开主机锁屏',exact:true}).count()).toBe(0);
  await expectCenterHit(rail.getByRole('button',{name:'云舱模型',exact:true}));
  await expectCenterHit(rail.getByRole('button',{name:'打开账号与密钥',exact:true}));
  await rail.getByRole('button',{name:'设置',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'设置',exact:true});
  await expectCenterHit(settings.getByRole('button',{name:'云舱模型',exact:true}));
  await expectCenterHit(settings.getByRole('button',{name:'账号与密钥'}));
  expect(await settings.locator('.design-settings,.interface-themes').count()).toBe(0);
  expect(await settings.getByRole('combobox',{name:/明暗模式|会话工具/}).count()).toBe(0);
  expect(await settings.getByRole('button',{name:'主机锁屏'}).count()).toBe(0);
  await settings.getByRole('button',{name:'关闭设置'}).click();
  await more.click();
  await rail.getByRole('button',{name:'文件中心',exact:true}).click();
  expect(await more.getAttribute('aria-expanded')).toBe('false');
  await page.getByRole('main',{name:'主机文件中心',exact:true}).waitFor();
  await openRailAction(page,'外观设置');
  await page.getByRole('radio',{name:'林间小径',exact:true}).check();
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  expect((await rail.boundingBox())!.height).toBe(48);
  expect(await page.locator('html').getAttribute('data-town-scenery')).toBe('forest');
  if(await more.getAttribute('aria-expanded')!=='true')await more.click();
  expect(await rail.getByRole('button',{name:'文件中心'}).getAttribute('aria-current')).toBe('page');
  await rail.getByRole('button',{name:'应用中心',exact:true}).click();
  await more.click();
  expect(await rail.getByRole('button',{name:'应用中心'}).getAttribute('aria-current')).toBe('page');
  await rail.getByRole('button',{name:'外观设置'}).click();
  await page.getByRole('radio',{name:'杏花广场',exact:true}).check();
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  expect(await page.locator('html').getAttribute('data-town-scenery')).toBe('square');
  if(await more.getAttribute('aria-expanded')!=='true')await more.click();
  expect(await rail.getByRole('button',{name:'打开工作流首页'}).isVisible()).toBe(true);
  expect(await rail.getByRole('button',{name:'跨设备剪贴板'}).isVisible()).toBe(true);
  expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);

it.each(['forest','square'])('keeps the %s web toolbar menu in view and usable while resizing',async design=>{
 const {page,context}=await open('/?town=1',true);
 try{
  await page.locator('[data-navigation="classic"]>.application-rail').waitFor();
  await page.evaluate(theme=>{
   localStorage.setItem('mac-butler.town-scenery',theme);
   window.dispatchEvent(new StorageEvent('storage',{key:'mac-butler.town-scenery'}));
  },design);
  const rail=page.locator('[data-navigation="classic"]>.application-rail');
  await expect.poll(()=>page.locator('html').getAttribute('data-town-scenery')).toBe(design);
  const more=rail.getByRole('button',{name:'更多应用与工具'});
  const menu=rail.locator('.workspace-destinations');
  const bar=rail.getByRole('toolbar'),addTab=bar.getByRole('button',{name:'新建网页标签'});
  await addTab.waitFor();
  const label=more.getByText('工作区',{exact:true});
  expect(await label.isVisible()).toBe(true);
  expect(await more.locator('svg').innerHTML()).not.toBe(await addTab.locator('svg').innerHTML());
  await more.click();
  await menu.waitFor();
  for(const [width,height] of [[1440,900],[1280,720],[1024,768],[820,240]]){
   await page.setViewportSize({width,height});
   expect((await bar.boundingBox())?.height).toBe(48);
   expect(await label.isVisible()).toBe(width>=900);
   await expectCenterHit(more);
   await expectCenterHit(addTab);
   await expectCenterHit(bar.getByRole('button',{name:'找功能',exact:true}));
   const box=(await menu.boundingBox())!;
   expect(box.x).toBeGreaterThanOrEqual(12);
   expect(box.x+box.width).toBeLessThanOrEqual(width-12);
   expect(box.y).toBeGreaterThanOrEqual(48);
   expect(box.y+box.height).toBeLessThanOrEqual(height-12);
   const buttons=menu.getByRole('button');
   for(const button of [buttons.first(),buttons.last()]){
    await button.scrollIntoViewIfNeeded();
    await expectCenterHit(button);
   }
  }
  const settings=menu.getByRole('button',{name:'设置',exact:true});
  await settings.focus();
  await settings.press('Tab');
  expect(await settings.evaluate(el=>el!==document.activeElement)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await settings.evaluate(el=>el===document.activeElement)).toBe(true);
  await page.keyboard.press('Escape');
  expect(await more.evaluate(el=>el===document.activeElement)).toBe(true);
  expect(await menu.isVisible()).toBe(false);
  await addTab.click();
  const back=bar.getByRole('button',{name:/返回/});
  await back.waitFor();
  await expectCenterHit(back);
  await expectCenterHit(bar.getByTitle('设备与连接'));
  await expectCenterHit(more);
  await back.click();
  await more.press('Enter');
  await settings.click();
  await page.getByRole('dialog',{name:'设置',exact:true}).waitFor();
 }finally{await context.close();}
},30000);

it('restores the inline toolbar after reconnect, page restore or window focus without duplicating shell controls',async()=>{
 const {page,context}=await open('?view=app&town=1');
 try{
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>false,onCommand:()=>()=>{}};
   window.cloustraWorkspaceBar={
    setEnabled:async(enabled,inline,messages)=>{
     const state=document.body.dataset;
     state.shellBar=enabled&&inline&&messages?'hidden':'visible';
     state.reports=String(Number(state.reports||0)+1);
     if(state.delayReply)return new Promise<boolean>(resolve=>window.addEventListener('late-reply',()=>resolve(false),{once:true}));
     return true;
    },
    onReconnect:listener=>{
     window.addEventListener('native-reconnect',listener);
     return ()=>window.removeEventListener('native-reconnect',listener);
    },
    openMenu:async()=>true,openMessages:async()=>true,onCommand:()=>()=>{},
    setInline:async()=>true,show:async()=>true
   };
  });
  await page.reload();
  const avatar=page.getByRole('toolbar',{name:'工作区工具栏'}).getByRole('button',{name:'设备空间'});
  await avatar.waitFor();
  const recover=(signal:string)=>page.evaluate(async signal=>{
   const state=document.body.dataset;
   state.shellBar='visible';
   state.reports='0';
   if(signal==='element')document.body.dispatchEvent(new FocusEvent('focus',{bubbles:true}));
   else if(signal==='pageshow')window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
   else if(signal==='burst'){
    window.dispatchEvent(new Event('native-reconnect'));
    window.dispatchEvent(new FocusEvent('focus'));
   }else window.dispatchEvent(new Event(signal));
   await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
   return [state.shellBar,Number(state.reports)];
  },signal);
  expect(await recover('element')).toEqual(['visible',0]);
  expect(await recover('native-reconnect')).toEqual(['hidden',1]);
  expect(await recover('pageshow')).toEqual(['hidden',1]);
  await page.evaluate(()=>{document.body.dataset.delayReply='1';});
  expect(await recover('focus')).toEqual(['hidden',1]);
  await page.evaluate(()=>{delete document.body.dataset.delayReply;});
  expect(await recover('burst')).toEqual(['hidden',1]);
  await page.evaluate(()=>window.dispatchEvent(new Event('late-reply')));
  await page.clock.runFor(100);
  expect(await avatar.isVisible()).toBe(true);
  await page.evaluate(()=>{
   const key='mac-butler.interface-theme';
   localStorage.setItem(key,'guo');
   window.dispatchEvent(new StorageEvent('storage',{key}));
  });
  // A legacy layout preference maps to the same inline toolbar on all themes.
  expect(await recover('burst')).toEqual(['hidden',1]);
  expect(await recover('pageshow')).toEqual(['hidden',1]);
  expect(await avatar.count()).toBe(1);
 }finally{await context.close();}
},30000);

it('keeps the device avatar inside the inline desktop toolbar',async()=>{
 const {page,context}=await open('?view=app&town=1');
 try{
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>false,onCommand:()=>()=>{}};
   window.cloustraWorkspaceBar={
    setEnabled:async()=>true,openMenu:async()=>true,onCommand:()=>()=>{},
    setInline:async()=>true,show:async()=>true
   };
  });
  await page.reload();
  const toolbar=page.getByRole('toolbar',{name:'工作区工具栏'});
  const avatar=toolbar.getByRole('button',{name:'设备空间'});
  await avatar.waitFor();
  await avatar.locator('img').evaluate((img:HTMLImageElement)=>img.decode());
  expect((await toolbar.boundingBox())?.height).toBe(48);
  expect((await avatar.boundingBox())?.width).toBe(34);
  expect((await avatar.locator('img').boundingBox())?.height).toBe(30);
 }finally{await context.close();}
});

it('keeps desktop shell navigation reachable without duplicating the native device bar',async()=>{
 const f=await open('?view=app&town=1'),{page}=f;
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>false,onCommand:()=>()=>{}};
  });
  await page.reload();
  const rail=page.locator('.application-rail'),town=rail.getByRole('button',{name:'打开云舱城镇'}),more=rail.getByRole('button',{name:'更多应用与工具'});
  await town.waitFor();
  expect(await rail.getByRole('img',{name:'云舱'}).count()).toBe(0);
  expect(await rail.getByRole('button',{name:/本机/}).count()).toBe(0);
  await rail.getByRole('button',{name:'打开工作流首页'}).click();
  await page.locator('.workflow-controls').first().waitFor();
  await town.click();
  await more.click();
  expect(await rail.getByRole('button',{name:/本机/}).isVisible()).toBe(true);
  await rail.getByRole('button',{name:'外观设置'}).click();
  await page.getByRole('radio',{name:'林间小径',exact:true}).check();
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  expect(await rail.getByRole('toolbar').count()).toBe(1);
  expect((await page.locator('.workspace-body').boundingBox())?.y).toBe(48);
  expect(await town.isVisible()).toBe(true);
  await more.click();
  await rail.getByRole('button',{name:'跨设备剪贴板'}).click();
  await page.getByRole('dialog',{name:'跨设备剪贴板'}).waitFor();
  await page.getByRole('button',{name:'关闭剪贴板'}).click();
  expect(await more.getAttribute('aria-expanded')).toBe('false');
  await expect.poll(()=>f.clipboardReads).toEqual([{}]);
  expect(f.posts).toEqual(['/api/clipboard/board']);
 }finally{await f.context.close();}
},30000);

it('opens the task center, retains the creation flow across navigation and returns to the list on reload',async()=>{
 const f=await open('?view=app&home=1');try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await openRailAction(f.page,'任务');
  const workbench=f.page.getByRole('main',{name:'Multi Agent 工作台',exact:true});
  await workbench.getByRole('heading',{name:'任务工作台',exact:true}).waitFor();
  expect(new URL(f.page.url()).searchParams.get('multiAgent')).toBe('1');
  expect(new URL(f.page.url()).searchParams.has('app')).toBe(false);
  expect(await workbench.locator('.sidebar,.inspector').count()).toBe(0);
  await workbench.getByRole('button',{name:'新任务',exact:true}).click();await workbench.getByRole('button',{name:'代码任务',exact:true}).click();
  await openRailAction(f.page,'找功能');
  const finder=f.page.getByRole('dialog',{name:'找功能'});
  await finder.getByRole('searchbox').fill('云舱助手');
  await finder.getByRole('button',{name:'云舱助手',exact:true}).click();
  expect(new URL(f.page.url()).searchParams.has('multiAgent')).toBe(false);
  expect(await f.page.getByRole('button',{name:'多 Agent 协作',exact:true}).count()).toBe(0);
  await openRailAction(f.page,'任务');
  expect(await workbench.getByRole('button',{name:'代码任务',exact:true}).getAttribute('aria-pressed')).toBe('true');
  await f.page.reload();await workbench.getByRole('heading',{name:'任务工作台',exact:true}).waitFor();
  expect(await workbench.getByRole('button',{name:'新任务',exact:true}).isVisible()).toBe(true);
  await openRailAction(f.page,'打开工作流首页');
  await f.page.getByRole('button',{name:'打开多 Agent 协作',exact:true}).click();
  await workbench.waitFor();expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);
it('keeps the standalone workbench reachable on phones and opens legacy GPT plan links without submitting',async()=>{
 const f=await open('?view=app&app=butler&planConnect=existing-connection',false,false,true,true,{width:390,height:844});try{
  const workbench=f.page.getByRole('main',{name:'Multi Agent 工作台',exact:true});
  await workbench.getByRole('heading',{name:'新建任务',exact:true}).waitFor();
  expect(await workbench.getByRole('button',{name:'GPT 计划',exact:true}).getAttribute('aria-pressed')).toBe('true');
  expect(await workbench.getByRole('navigation',{name:'切换应用',exact:true}).getByRole('button',{name:'切换到项目',exact:true}).count()).toBe(1);expect(await workbench.getByRole('navigation',{name:'切换应用',exact:true}).getByRole('button',{name:/^切换到ZCode/}).count()).toBe(1);
  const switcher=workbench.getByRole('navigation',{name:'切换应用',exact:true});
  expect(await switcher.getByRole('button',{name:'切换到 Multi Agent',exact:true}).getAttribute('aria-current')).toBe('page');
  expect(await switcher.getByRole('button',{name:'切换到工作流',exact:true}).getAttribute('aria-current')).toBeNull();
  await switcher.getByRole('button',{name:'切换到云舱',exact:true}).click();
  const host=f.page.locator('.workspace-host:not([hidden])');
  await host.getByRole('button',{name:'打开导航和会话列表',exact:true}).click();
  await host.locator('.sidebar.open').getByRole('button',{name:'切换到 Multi Agent',exact:true}).click();
  await workbench.waitFor();
  expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);
it('uses specific repair/open actions, shares capability reads and persists an explicit skip',async()=>{
 for(const repair of [false,true]){
  const f=await open('?view=setup'+(repair?'&repair=1':''));
  try{
   await f.page.getByRole('button',{name:repair?'安装/修复 Codex 连接':'打开 Codex',exact:true}).click();
   await expect.poll(()=>f.posts).toContain(repair?'/api/host/codex-connection':'/api/apps/codex/open');
   await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();await expect.poll(()=>f.page.getByText('设置已跳过').count()).toBe(1);
   expect(await f.page.evaluate(()=>Object.keys(localStorage).some(key=>key.endsWith('butler:setup-complete')&&localStorage.getItem(key)==='1'))).toBe(true);
   expect(f.posts.filter(path=>path===(repair?'/api/host/codex-connection':'/api/apps/codex/open'))).toHaveLength(1);
  }finally{await f.context.close();}
 }
},30000);
it('controls Codex on a ready card without changing the launcher until the local user opts in',async()=>{
 const f=await open('?view=setup&sharing=1',false,false,false,true,{width:740,height:850});
 try{
  const card=f.page.locator('[data-setup-step=codex]'),toggle=card.getByRole('switch',{name:'ChatGPT 自动共享'});
  await toggle.waitFor();expect(f.posts).toEqual([]);
  await card.getByText('ChatGPT 未确认共享').waitFor();
  await card.getByRole('button',{name:'重新连接'}).click();
  await card.getByText('已确认连接可用。').waitFor();
  await toggle.click();await expect.poll(()=>toggle.getAttribute('aria-checked')).toBe('true');
  await card.getByRole('button',{name:'打开 ChatGPT'}).click();
  await card.getByText('已与 ChatGPT 共享').waitFor();
  await f.page.clock.fastForward(1500);
  await toggle.click();await expect.poll(()=>toggle.getAttribute('aria-checked')).toBe('false');
  expect(f.actions).toEqual(['reconnect','enable-menu','open-shared','disable-menu']);
  await f.page.setViewportSize({width:340,height:740});
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 }finally{await f.context.close();}
 const remote=await open('?view=setup&sharing=1',true);
 try{
  await remote.page.getByText('请在本机管理连接').waitFor();
  expect(await remote.page.getByRole('switch').count()).toBe(0);
  expect(await remote.page.getByRole('button',{name:'重新连接'}).count()).toBe(0);
  expect(remote.posts).toEqual([]);
 }finally{await remote.context.close();}
},45000);
it('keeps remote setup read-only',async()=>{
 const f=await open('?view=setup&repair=1',true);try{
  await expect.poll(()=>f.page.getByText('请在主机上完成',{exact:true}).count()).toBeGreaterThan(0);
  expect(await f.page.getByRole('button',{name:'安装/修复 Codex 连接',exact:true}).count()).toBe(0);expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);
it('opens only the shared board list from desktop, mobile home, and the app drawer',async()=>{
 const f=await open('?view=app&home=1');try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  expect(f.clipboardReads).toEqual([]);expect(f.posts).toEqual([]);
  await openRailAction(f.page,'跨设备剪贴板');
  await f.page.getByRole('dialog',{name:'跨设备剪贴板',exact:true}).waitFor();
  await f.page.getByRole('button',{name:'关闭剪贴板',exact:true}).click();
  await f.page.setViewportSize({width:390,height:844});
  await f.page.locator('.workflow-controls').getByRole('button',{name:'跨设备剪贴板',exact:true}).click();
  await f.page.getByRole('dialog',{name:'跨设备剪贴板',exact:true}).waitFor();
  await f.page.getByRole('button',{name:'关闭剪贴板',exact:true}).click();
  await f.page.getByRole('button',{name:'打开网页助手',exact:true}).click();
  const host=f.page.locator('.workspace-host:not([hidden])');
  const browserView=host.getByRole('region',{name:'新版云舱浏览器'});
  await browserView.getByRole('button',{name:'打开导航和会话列表',exact:true}).click();
  await host.locator('.sidebar.open').getByRole('button',{name:'跨设备剪贴板',exact:true}).click();
  await f.page.getByRole('dialog',{name:'跨设备剪贴板',exact:true}).waitFor();
  expect(await host.locator('.sidebar.open').count()).toBe(0);
  await expect.poll(()=>f.clipboardReads).toEqual([{}, {}, {}]);
  expect(f.posts).toEqual(Array(3).fill('/api/clipboard/board'));
 }finally{await f.context.close();}
},30000);
it('keeps application navigation and clipboard reachable from the new browser entry on touch devices',async()=>{
 const f=await open('?view=app&home=1',false,false,true,true,{width:820,height:1180});try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await f.page.getByRole('button',{name:'打开网页助手',exact:true}).click();
  const host=f.page.locator('.workspace-host:not([hidden])');
  await host.getByRole('region',{name:'新版云舱浏览器'}).waitFor();
  expect(await host.getByRole('button',{name:'浏览器菜单',exact:true}).count()).toBeGreaterThan(0);
  expect(await host.getByRole('button',{name:'DOM 浏览器（试验）',exact:true}).count()).toBe(0);
  await host.getByRole('button',{name:'网页研究',exact:true}).click();
  await host.getByRole('button',{name:'云舱浏览器',exact:true}).click();
  for(const width of [1023,1024,1180,820,390]){
   await f.page.setViewportSize({width,height:844});
   if(width>=600)await openRailAction(f.page,'跨设备剪贴板');
   else{
    await host.getByRole('button',{name:'打开导航和会话列表',exact:true}).click();
    await host.locator('.sidebar.open').getByRole('button',{name:'跨设备剪贴板',exact:true}).click();
   }
   await f.page.getByRole('dialog',{name:'跨设备剪贴板',exact:true}).waitFor();
   await f.page.getByRole('button',{name:'关闭剪贴板',exact:true}).click();
   expect(await host.getByRole('region',{name:'新版云舱浏览器'}).isVisible()).toBe(true);
   expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await expect.poll(()=>f.clipboardReads).toEqual([{}, {}, {}, {}, {}]);
  expect(f.posts).toEqual(Array(5).fill('/api/clipboard/board'));
 }finally{await f.context.close();}
},30000);
it('routes each card and keeps all five paths accessible at phone and iPad sizes',async()=>{
 const f=await open('');try{
  for(const [width,height] of [[390,844],[768,1024],[1024,768]]){
   await f.page.setViewportSize({width,height});await f.page.getByRole('heading',{name:'今天，从哪一步开始？'}).waitFor();
   expect(await f.page.locator('.workflow-card').count()).toBe(5);
   expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await f.page.getByRole('button',{name:'整理项目资料',exact:true}).click();await expect.poll(()=>f.page.getByLabel('执行的工作流').textContent()).toContain('codex:');
  await f.page.getByRole('button',{name:'打开网页助手',exact:true}).click();await expect.poll(()=>f.page.getByLabel('执行的工作流').textContent()).toBe('browser');
  await f.page.getByRole('button',{name:'打开会话文件',exact:true}).click();await expect.poll(()=>f.page.getByLabel('执行的工作流').textContent()).toContain('files:');
  await f.page.getByRole('button',{name:'打开多 Agent 协作',exact:true}).click();await expect.poll(()=>f.page.getByLabel('执行的工作流').textContent()).toBe('orchestration');
  await f.page.getByRole('button',{name:'手机连接设置',exact:true}).click();await expect.poll(()=>f.page.getByLabel('执行的工作流').textContent()).toBe('mobile');
 }finally{await f.context.close();}
},30000);

it('opens feature status once per desktop launch over the chosen workspace and respects direct links',async()=>{
 const {page,context}=await open('/?app=butler&sharing=1');
 const profile=await mkdtemp(join(tmpdir(),'desktop-feature-status-'));
 const home={home:true,workspace:true};
 let desktop=await workspacePresentation(profile);
 try{
  await page.exposeFunction('readDesktopView',()=>desktop.read(home));
  await page.addInitScript(()=>{
   window.cloustraWorkspaceView={
    read:(window as unknown as {readDesktopView:NonNullable<Window['cloustraWorkspaceView']>['read']}).readDesktopView,
    update:async()=>{},surface:async()=>{},onApply:()=>()=>{},
   };
  });
  await page.evaluate(()=>localStorage.setItem('cloustra:start-page','workflow'));
  // Hold the initial host bootstrap so the close button is the only enabled action.
  let finishCheck!:()=>void;
  const checking=new Promise<void>(resolve=>{finishCheck=resolve;});
  await page.route('**/api/bootstrap*',async route=>{await checking;await route.fallback();});
  await page.goto(base+'/');
  const dialogs=page.locator('dialog[open]');
  await dialogs.first().waitFor();
  expect(await dialogs.locator('h2').allTextContents()).toEqual(['功能状态']);
  const close=dialogs.getByRole('button',{name:'关闭功能状态'});
  await dialogs.locator('.feature-refresh:disabled').waitFor();
  const focused=()=>dialogs.evaluate(el=>{
   const target=el.querySelector(':focus');
   return target&&[target.tagName,getComputedStyle(target).outlineStyle];
  });
  try{
   expect(await focused()).toEqual(['H2','none']);
   await page.keyboard.press('Tab');
   expect(await close.evaluate(el=>el.matches(':focus-visible')&&getComputedStyle(el).outlineStyle!=='none')).toBe(true);
  }finally{finishCheck();}
  await dialogs.locator('[data-setup-step="codex"]').waitFor();
  expect(await close.evaluate(el=>el===document.activeElement)).toBe(true);
  await close.click();
  const overview=page.getByRole('heading',{name:'今天，从哪一步开始？',exact:true});
  await overview.waitFor();
  await page.reload();
  await overview.waitFor();
  expect(await dialogs.count()).toBe(0);
  await page.evaluate(()=>localStorage.setItem('butler:setup-complete','1'));
  await desktop.update({language:'en'});
  await desktop.close();
  desktop=await workspacePresentation(profile);
  await page.goto(base+'/');
  await page.getByRole('dialog',{name:'Feature status',exact:true}).waitFor();
  await dialogs.locator('.feature-refresh:enabled').waitFor();
  expect(await focused()).toEqual(['H2','none']);
  await page.keyboard.press('Tab');
  expect(await dialogs.locator('.feature-refresh:focus-visible').count()).toBe(1);
  await page.keyboard.press('Escape');
  await dialogs.waitFor({state:'hidden'});
  await desktop.update({language:'zh-CN'});
  await desktop.close();
  desktop=await workspacePresentation(profile);
  await page.goto(base+'/?town=1');
  await page.getByRole('main',{name:'云舱城镇',exact:true}).waitFor();
  expect(await dialogs.count()).toBe(0);
 }finally{await context.close();await desktop.close();await rm(profile,{recursive:true,force:true});}
},60000);

it('gives first local visits a skippable setup and keeps explicit application links ahead of home',async()=>{
 const first=await open('?view=app');try{
  await first.page.getByRole('dialog',{name:'就绪中心',exact:true}).waitFor();
  await first.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await first.page.getByRole('main',{name:'云舱城镇',exact:true}).waitFor();
  await first.page.reload();await first.page.getByRole('main',{name:'云舱城镇',exact:true}).waitFor();expect(await first.page.locator('dialog[open]').count()).toBe(0);
  await openRailAction(first.page,'打开工作流首页');
  await first.page.getByRole('button',{name:'打开网页助手',exact:true}).click();
  await expect.poll(()=>first.page.locator('.workspace-host:not([hidden]) .topbar h1').textContent()).toBe('网页助手');
  expect(new URL(first.page.url()).searchParams.get('app')).toBe('butler');
  await openRailAction(first.page,'打开工作流首页');
  await first.page.getByRole('button',{name:'打开多 Agent 协作',exact:true}).click();
  await first.page.getByRole('main',{name:'Multi Agent 工作台',exact:true}).getByRole('heading',{name:'任务工作台',exact:true}).waitFor();
  await first.page.reload();
  await first.page.getByRole('main',{name:'Multi Agent 工作台',exact:true}).getByRole('heading',{name:'任务工作台',exact:true}).waitFor();
  await openRailAction(first.page,'打开工作流首页');
  await first.page.getByRole('heading',{name:'今天，从哪一步开始？',exact:true}).waitFor();
  await first.page.getByRole('button',{name:'打开网页助手',exact:true}).click();
  await expect.poll(()=>first.page.locator('.workspace-host:not([hidden]) .topbar h1').textContent()).toBe('网页助手');
 }finally{await first.context.close();}
 const deep=await open('?view=app&home=1&app=codex');try{
  await deep.page.locator('.application-rail').waitFor();
  expect(await deep.page.locator('dialog[open]').count()).toBe(0);
  // Legacy project links enter the shared office, even before a session exists.
  const office=deep.page.getByRole('region',{name:'多任务办公室',exact:true});
  await office.waitFor();
  expect(await deep.page.getByRole('heading',{name:'今天，从哪一步开始？',exact:true}).count()).toBe(0);
  await deep.page.locator('.application-rail').getByRole('button',{name:'打开云舱城镇'}).click();
  expect(await office.isVisible()).toBe(false);
  await deep.page.getByRole('region',{name:'城镇快捷入口'}).getByRole('button',{name:'我的办公室',exact:true}).waitFor();
 }finally{await deep.context.close();}
},30000);

it('opens the exact recent session’s Magic Space without sending or editing content',async()=>{
 const f=await open('?view=app&home=1',false,true);try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await f.page.getByRole('button',{name:'工作流会话',exact:true}).click();
  await f.page.locator('[data-session-history="codex:11111111-1111-4111-8111-111111111111"]').waitFor();
  await expect.poll(()=>new URL(f.page.url()).searchParams.get('workspaceSession')).toBe('33333333-3333-4333-8333-333333333333');
  await openRailAction(f.page,'打开工作流首页');
  await f.page.getByRole('button',{name:'打开会话文件',exact:true}).click();
  await f.page.getByRole('region',{name:'Magic Space 文件空间',exact:true}).waitFor();
  await f.page.getByRole('dialog',{name:'Magic Space · 工作流会话',exact:true}).waitFor();
  // Existing Magic Space source refreshes remain allowed; message/content writes are never started.
  expect(f.posts.every(path=>path==='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/refresh')).toBe(true);
 }finally{await f.context.close();}
},30000);

for(const remote of [false,true])it('keeps IME edits out of formula history and the textarea DOM on '+(remote?'web':'local'),async()=>{
 const {page,context,items,posts}=await open('?view=app&home=1',remote,true,false,true,{width:1320,height:740});
 try{
  for(let i=0;i<40;i++)items.push({id:'row'+i,role:'assistant',kind:'agentMessage',text:'公式 $x_'+i+'$\n\n|a|b|\n|---|---|\n|1|2|',timestamp:null});
  if(!remote)await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.getByRole('button',{name:'工作流会话',exact:true}).click();
  const field=page.locator('.codex-composer-wrap textarea:visible');
  await page.locator('.synced-conversation .katex').nth(39).waitFor({state:'attached'});
  await field.fill('前后');
  await field.evaluate((node:HTMLTextAreaElement)=>{
   node.setSelectionRange(1,1);
   const changes={defaults:0,history:0};
   Object.assign(window,{changes});
   const observer=new MutationObserver(ms=>{for(const m of ms)node.contains(m.target)?changes.defaults++:changes.history++;});
   observer.observe(node,{childList:true,subtree:true,characterData:true});
   observer.observe(document.querySelector('.synced-conversation')!,{childList:true,subtree:true,characterData:true});
  });
  const cdp=await context.newCDPSession(page);
  for(const text of ['z','zh','zhong'])await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
  await cdp.send('Input.insertText',{text:'中'});
  await page.keyboard.insertText('文');
  expect(await field.inputValue()).toBe('前中文后');
  expect(await field.evaluate((node:HTMLTextAreaElement)=>node.selectionStart)).toBe(3);
  expect(posts.some(path=>path.endsWith('/messages'))).toBe(false);
  expect(await page.evaluate(()=>(window as any).changes)).toEqual({defaults:0,history:0});
  const first=page.locator('.synced-conversation .message.assistant').first();
  expect(await page.locator('.workspace-body').evaluate(el=>getComputedStyle(el).display)).toBe('flex');
  await expect.poll(()=>first.evaluate(el=>getComputedStyle(el).contentVisibility)).toBe('auto');
  await first.scrollIntoViewIfNeeded();
  await first.locator('.katex').waitFor({state:'visible'});
  expect(await field.inputValue()).toBe('前中文后');
  await field.fill('');
  expect(await page.locator('.codex-send-button:visible').isDisabled()).toBe(true);
 }finally{await context.close();}
},30000);

it('keeps the session composer visible across desktop resizing and mobile layouts, including connection controls',async()=>{
 for(const remote of [false,true]){
  const f=await open('?view=app&home=1',remote,true,false,true,{width:1320,height:740});try{
   if(!remote)await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
   await f.page.getByRole('button',{name:'工作流会话',exact:true}).click();
   const host=f.page.locator('.workspace-host:not([hidden])');
   const input=host.locator('.codex-composer-wrap textarea');
   await input.fill('窗口缩小时保留这条草稿\n第二行');
   if(remote)await f.page.locator('.workspace-body > .direct-connection').waitFor();
   for(const [width,height] of [[1320,440],[1320,740],[390,844],[1320,440]]){
    await f.page.setViewportSize({width,height});
    // Let the media query listener switch layouts and paint before hit-testing the send button.
    await f.page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const bounds=await host.evaluate(node=>{
     const composer=node.querySelector('.codex-composer-wrap')!;
     const send=node.querySelector('.codex-send-button')!;
     const box=composer.getBoundingClientRect(),button=send.getBoundingClientRect();
     const hit=document.elementFromPoint(button.x+button.width/2,button.y+button.height/2);
     return {bottom:box.bottom,buttonBottom:button.bottom,top:box.top,visibleHeight:innerHeight,sendVisible:send.contains(hit)};
    });
    expect(bounds.bottom).toBeLessThanOrEqual(bounds.visibleHeight);
    expect(bounds.buttonBottom).toBeLessThanOrEqual(bounds.visibleHeight);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.sendVisible).toBe(true);
    expect(await input.inputValue()).toBe('窗口缩小时保留这条草稿\n第二行');
   }
   expect(f.posts.every(path=>path==='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/refresh')).toBe(true);
  }finally{await f.context.close();}
 }
},30000);

it('opens workflow files for the selected native session when conversation history is unavailable',async()=>{
 const f=await open('?view=app&home=1',false,true,false,true,undefined,true);try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await f.page.getByRole('button',{name:'打开会话文件',exact:true}).click();
  await f.page.getByRole('region',{name:'Magic Space 文件空间',exact:true}).waitFor();
  await expect.poll(()=>new URL(f.page.url()).searchParams.get('workspaceSession')).toBe('33333333-3333-4333-8333-333333333333');
  expect(f.posts.every(path=>path==='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/refresh')).toBe(true);
 }finally{await f.context.close();}
},30000);

it('fits the actual App shell at phone and iPad sizes',async()=>{
 const evidence=[];await mkdir('.local/workflow-screenshots',{recursive:true});
 for(const size of ['390x844','768x1024','1024x768'])await rm('.local/workflow-screenshots/'+size+'.png',{force:true});
 for(const [width,height] of [[390,844],[768,1024],[1024,768]]){
  // Start at the target size to avoid stale compositor tiles after viewport resizing.
  const f=await open('?view=app&home=1',false,false,true,true,{width,height});try{
   await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();await f.page.locator('.workflow-home').waitFor();
   expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   expect(await f.page.locator('.workflow-card').count()).toBe(5);
   expect(await f.page.locator('.workflow-card .button').evaluateAll(nodes=>nodes.every(node=>node.getBoundingClientRect().height>=44))).toBe(true);
   expect(await f.page.locator('.workflow-home').count()).toBe(1);
   const metrics=await f.page.locator('.workflow-home').evaluate(node=>{node.scrollTop=0;return {homeCount:document.querySelectorAll('.workflow-home').length,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight};});
   const file='app-'+width+'x'+height+'.png';await f.page.screenshot({path:'.local/workflow-screenshots/'+file,fullPage:false,animations:'disabled'});
   evidence.push({file,width,height,...metrics});
  }finally{await f.context.close();}
 }
 await writeFile('.local/workflow-screenshots/manifest.json',JSON.stringify({capturedAt:new Date().toISOString(),source:'actual App shell with synthetic API fixtures',browser:'headless Chrome, touch enabled, fresh fixed-size contexts',physicalIPadVerified:false,fullPage:false,evidence},null,2));
},30000);

it.each([[1230,1031],[1230,800]])('keeps desktop home wheel, PageDown and Tab scrolling inside the viewport at %ix%i',async(width,height)=>{
 const f=await open('?view=app&home=1',false,false,false,false,{width,height});
 try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  const home=f.page.locator('.workflow-home'),lastButton=f.page.getByRole('button',{name:'打开多 Agent 协作',exact:true});
  await home.waitFor();await f.page.evaluate(()=>document.fonts.ready);
  await f.page.emulateMedia({reducedMotion:'reduce'});
  expect(await f.page.evaluate(()=>matchMedia('(any-pointer:coarse)').matches)).toBe(false);
  const geometry=()=>f.page.evaluate(()=>{
   const home=document.querySelector<HTMLElement>('.workflow-home')!,shell=document.querySelector<HTMLElement>('.workspace-shell')!;
   const button=document.querySelector<HTMLElement>('.workflow-card:last-child .button')!,note=document.querySelector<HTMLElement>('.workflow-footnote')!;
   const homeRect=home.getBoundingClientRect(),buttonRect=button.getBoundingClientRect(),noteRect=note.getBoundingClientRect();
   return {homeHeight:homeRect.height,clientHeight:home.clientHeight,scrollHeight:home.scrollHeight,scrollTop:home.scrollTop,
    shellTop:shell.scrollTop,documentTop:document.scrollingElement!.scrollTop,railTop:document.querySelector('.application-rail')!.getBoundingClientRect().top,
    // Native focus scrolling rounds to CSS pixels while element bounds are fractional.
    buttonFocused:document.activeElement===button,buttonVisible:buttonRect.top>=homeRect.top-1&&buttonRect.bottom<=Math.min(innerHeight,homeRect.bottom)+1
      &&document.elementFromPoint(buttonRect.x+buttonRect.width/2,buttonRect.y+buttonRect.height/2)===button,
    noteVisible:noteRect.top>=homeRect.top&&noteRect.bottom<=Math.min(innerHeight,homeRect.bottom),horizontalOverflow:document.documentElement.scrollWidth>innerWidth};
  });
  const initial=await geometry();expect(initial.homeHeight).toBeLessThanOrEqual(height);expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight);
  const frameStayedPut=async()=>{
   const state=await geometry();expect(state.shellTop).toBe(0);expect(state.documentTop).toBe(0);expect(state.railTop).toBe(0);expect(state.horizontalOverflow).toBe(false);
  };

  // Native wheel scrolling must reach both the fifth action and the footnote.
  await f.page.mouse.move(width-100,Math.min(500,height-80));await f.page.mouse.wheel(0,6000);
  await expect.poll(async()=>{const state=await geometry();return state.scrollTop>0&&state.buttonVisible&&state.noteVisible;}).toBe(true);
  await frameStayedPut();

  // A focused control inside the home must retain normal PageDown behavior.
  await home.evaluate(node=>node.scrollTop=0);await home.locator('button').first().focus();
  await f.page.keyboard.press('PageDown');await expect.poll(async()=>(await geometry()).scrollTop).toBeGreaterThan(0);
  for(let page=0;page<4&&!(await geometry()).noteVisible;page++)await f.page.keyboard.press('PageDown');
  await expect.poll(async()=>{const state=await geometry();return state.buttonVisible&&state.noteVisible;}).toBe(true);
  await frameStayedPut();

  // Tab must expose the last button by scrolling home, never the hidden shell.
  await home.evaluate(node=>node.scrollTop=0);await home.locator('button').first().focus();
  for(let tab=0;tab<30&&!(await geometry()).buttonFocused;tab++)await f.page.keyboard.press('Tab');
  expect(await lastButton.evaluate(node=>document.activeElement===node)).toBe(true);
  await expect.poll(async()=>{const state=await geometry();return state.scrollTop>0&&state.buttonVisible;}).toBe(true);
  await frameStayedPut();expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);

it('keeps unconfigured research unavailable and does not promise a missing recent session',async()=>{
 const f=await open('?view=app&home=1',false,false,false,false);try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await expect.poll(()=>f.page.getByRole('button',{name:'配置模型',exact:true}).count()).toBe(1);
  expect(await f.page.getByRole('button',{name:'打开网页助手',exact:true}).isDisabled()).toBe(true);
  expect(await f.page.getByRole('button',{name:'继续原会话',exact:true}).count()).toBe(0);
  await f.page.getByRole('button',{name:'查看会话历史',exact:true}).click();
  await f.page.locator('.workspace-host:not([hidden]) .application-workspace').waitFor();
  expect(new URL(f.page.url()).searchParams.get('app')).toBe('codex');expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);

it('polls only visible readiness views and pauses when the page is hidden or offline',async()=>{
 const f=await open('?view=app&home=1');try{
  await f.page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await expect.poll(()=>f.capabilityReads.length).toBe(1);
  await f.page.clock.fastForward(60000);await expect.poll(()=>f.capabilityReads.length).toBe(2);
  await f.page.getByRole('button',{name:'打开网页助手',exact:true}).click();
  await f.page.clock.fastForward(120000);expect(f.capabilityReads).toHaveLength(2);
  // Browsing deliberately hides the inspector; open capabilities from the Mac view.
  await f.page.locator('.workspace-host:not([hidden])').getByRole('button',{name:'我的电脑',exact:true}).click();
  await f.page.locator('.workspace-host:not([hidden])').getByRole('button',{name:'查看本机可用功能',exact:true}).first().click();
  await expect.poll(()=>f.capabilityReads.length).toBe(3);
  await f.page.clock.fastForward(60000);await expect.poll(()=>f.capabilityReads.length).toBe(4);
  await f.page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  await f.page.clock.fastForward(120000);expect(f.capabilityReads).toHaveLength(4);
  await f.page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await expect.poll(()=>f.capabilityReads.length).toBe(5);
  await f.page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.dispatchEvent(new Event('offline'));});
  await f.page.clock.fastForward(120000);expect(f.capabilityReads).toHaveLength(5);
  await f.page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,value:true});window.dispatchEvent(new Event('online'));});
  await expect.poll(()=>f.capabilityReads.length).toBe(6);
  await f.page.getByRole('button',{name:'关闭功能状态',exact:true}).click();
  await f.page.clock.fastForward(120000);expect(f.capabilityReads).toHaveLength(6);expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);

it('keeps one classic bar in an inline-capable desktop workspace through theme changes',async()=>{
 const f=await open('?view=app&town=1'),{page}=f;
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>true,onCommand:()=>()=>{}};
   Object.assign(window,{cloustraWorkspaceBar:{
    setInline:async(value:boolean)=>{document.body.dataset.inlineBar=String(value);return value;},
    show:async(name:string)=>{document.body.dataset.shellPanel=name;return true;}
   }});
  });
  await page.reload();
  const rail=page.locator('.application-rail'),bar=rail.getByRole('toolbar');
  await bar.getByRole('button',{name:'打开云舱城镇'}).waitFor();
  await page.locator('body[data-inline-bar=true]').waitFor({timeout:4000});
  expect(await bar.getByRole('button').allTextContents()).toEqual(['',expect.stringContaining('本机'),'我的城镇','找功能','工作区']);
  expect((await page.locator('.workspace-body').boundingBox())?.y).toBe(48);
  await bar.getByRole('button',{name:'设备空间'}).click();
  expect(await page.locator('body').getAttribute('data-shell-panel')).toBe('devices');
  const more=bar.getByRole('button',{name:'更多应用与工具'});
  await more.click();
  expect(await rail.getByRole('button',{name:'打开工作流首页'}).isVisible()).toBe(true);
  expect(await rail.getByRole('button',{name:'应用中心'}).isVisible()).toBe(true);
  await rail.getByRole('button',{name:'浏览器与标签页'}).click();
  expect(await page.locator('body').getAttribute('data-shell-panel')).toBe('tools');
  await more.click();
  await rail.getByRole('button',{name:'外观设置'}).click();
  await page.getByRole('radio',{name:'林间小径',exact:true}).check();
  await page.locator('html[data-town-scenery=forest]').waitFor();
  expect(await page.locator('body').getAttribute('data-inline-bar')).toBe('true');
  expect(await bar.count()).toBe(1);
  expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},30000);

it('restores the same phone project after opening a conversation in the web workspace',async()=>{
 const f=await open('/?workspaceTab=projects',true,true,true,true,{width:390,height:844}),{page}=f;
 try {
  const nav=page.getByRole('navigation',{name:'主导航'});
  await nav.waitFor();
  await page.getByRole('button',{name:/工作流项目.*1 个会话/}).click();
  const session=page.locator('.android-list-row').filter({hasText:'工作流会话'});
  await session.click();
  const history=page.locator('[data-session-history="codex:11111111-1111-4111-8111-111111111111"]');
  await history.waitFor();
  expect(await nav.isVisible()).toBe(false);
  await page.goBack();
  await session.waitFor();
  expect(new URL(page.url()).searchParams.get('workspaceProject')).toBe('22222222-2222-4222-8222-222222222222');
  await page.goForward();
  await history.waitFor();
  expect(await nav.isVisible()).toBe(false);
  await page.getByRole('button',{name:'返回项目',exact:true}).click();
  await session.waitFor();
  await page.getByRole('button',{name:'搜索云舱'}).click();
  const dialog=page.getByRole('dialog',{name:'找功能'});
  await dialog.getByRole('searchbox').fill('工作流会话');
  await dialog.getByRole('button',{name:'工作流会话'}).click();
  await history.waitFor();
  expect(f.posts.every(path=>path.endsWith('/documents/refresh'))).toBe(true);
 }finally{await f.context.close();}
},40000);

it('keeps the chosen web layout and launch page while allowing explicit links to win',async()=>{
 const f=await open('/?workspaceTab=discover',true,true),{page}=f;
 try{
  await page.getByRole('button',{name:'搜索云舱',exact:true}).click();
  const finder=page.getByRole('dialog',{name:'找功能'});
  await finder.getByRole('searchbox').fill('设置');
  await finder.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByLabel('启动时打开').selectOption('workflow');
  await page.getByLabel('网页导航').selectOption('desktop');
  await page.locator('.application-rail').waitFor();
  await page.reload();
  await page.getByRole('heading',{name:'今天，从哪一步开始？',exact:true}).waitFor();
  await page.goto(base+'/?town=1');
  await page.getByRole('main',{name:'云舱城镇'}).waitFor();
  expect(await page.getByRole('heading',{name:'今天，从哪一步开始？',exact:true}).count()).toBe(0);
 }finally{await f.context.close();}
},30000);

it('uses the native workspace menu and mirrored web tabs in a single desktop row',async()=>{
 const f=await open('?view=app&town=1'),{page}=f;
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>true,onCommand:()=>()=>{}};
   Object.assign(window,{cloustraWorkspaceBar:{
    setEnabled:async(value:boolean,inline:boolean)=>value&&inline,
    openMenu:async(panel:string)=>{document.body.dataset.shellPanel=panel;return true;},
    openWebTab:async()=>{document.body.dataset.webAction='new-tab';return true;},
    onDeviceName:(update:(name:string|null)=>void)=>{
     const change=(event:Event)=>update((event as CustomEvent).detail);
     window.addEventListener('fixture-device-name',change);
     return()=>window.removeEventListener('fixture-device-name',change);
    },
    onWebTabs:(update:(tabs:{id:string;title:string;conference?:boolean}[])=>void)=>{
     update([{id:'active-conference',title:'返回会议',conference:true},{id:'task',title:'account.example.org'},{id:'one',title:'已打开网页'},...Array.from({length:8},(_,i)=>({id:String(i),title:'很长的网页标题'.repeat(6)+i}))]);
     return()=>{};
    },
    webTabAction:async(type:string,id:string)=>{document.body.dataset.webAction=type+'-'+id;return !document.body.dataset.staleTab;},
    onCommand:(command:(name:string)=>void)=>{
     const show=()=>command('device');
     window.addEventListener('test-connection-settings',show);
     const navigate=(event:Event)=>command((event as CustomEvent).detail);
     window.addEventListener('test-devices-nav',navigate);
     return ()=>{
      window.removeEventListener('test-connection-settings',show);
      window.removeEventListener('test-devices-nav',navigate);
     };
    }
   }});
  });
  let probes=0,finishCheck!:()=>void,connections=0;
  const checking=new Promise<void>(resolve=>{finishCheck=resolve;});
  await page.route('**/api/workspace/zcode/native/status',async route=>{
   if(++probes>1)await checking;
   return route.fulfill({json:{state:'unavailable',desktop:'setup',installation:'installed',models:[],hint:'请先在主机的 ZCode 中安装并启用云舱扩展。'}});
  });
  let registrations=0,authorized=false;
  await page.route('**/api/host/antigravity-sidecar',route=>{
   registrations++;
   expect(route.request().method()).toBe('POST');
   expect(route.request().postDataJSON()).toEqual({});
   return route.fulfill({json:{registered:true,created:true,opened:true}});
  });
  await page.route('**/api/workspace/antigravity/native/status',route=>route.fulfill({json:authorized
   ?{state:'ready',desktop:'shared',models:[]}
   :{state:'unavailable',desktop:'history',hasHistory:false,models:[]}}));
  await page.route('**/api/workspace/zcode/native/connect',route=>route.fulfill({json:++connections===1
   ?{state:'ready',desktop:'authorization',models:[]}
   :{state:'ready',desktop:'resume',models:[]}}));
  await page.reload();
  const bar=page.getByRole('toolbar',{name:'工作区工具栏'});
  await bar.getByRole('button',{name:'设备空间'}).click();
  expect(await page.locator('body').getAttribute('data-shell-panel')).toBe('account');
  const device=bar.getByRole('button',{name:/本机 · Fixture Mac/});
  const changeName=(name:string|null)=>page.evaluate(value=>window.dispatchEvent(new CustomEvent('fixture-device-name',{detail:value})),name);
  await changeName('Lab_Linux');
  await bar.getByRole('button',{name:/本机 · Lab_Linux/}).waitFor({timeout:2500});
  await changeName(null);
  await device.click();
  expect(await page.locator('body').getAttribute('data-shell-panel')).toBe('device');
  expect(await page.locator('.workspace-devices').isVisible()).toBe(false);
  await page.evaluate(()=>window.dispatchEvent(new Event('test-connection-settings')));
  await page.getByRole('dialog',{name:'设备与连接'}).waitFor({timeout:3000});
  await page.keyboard.press('Escape');
  await bar.getByRole('button',{name:'打开云舱城镇'}).click();
  await page.getByRole('heading',{name:'我的城镇',exact:true}).waitFor();
  for(const name of ['刷新城镇目录','打开城镇应用','找功能'])
   expect(await bar.getByRole('button',{name,exact:true}).count()).toBe(0);
  const hubMenu=bar.getByRole('button',{name:'枢纽',exact:true});
  expect(await hubMenu.count()).toBe(1);
  expect(await hubMenu.textContent()).toBe('枢纽');
  expect(await hubMenu.getAttribute('title')).toBe('枢纽');
  await hubMenu.click();
  const apps=page.locator('.workspace-destinations');
  expect(await apps.getByRole('link',{name:'开发规则',exact:true,includeHidden:true}).count()).toBe(0);
  for(const name of ['全部项目','打开工作流首页','邮箱','Codex Server','云舱助手','ZCode','图片编辑','设置','打开主机锁屏','任务','浏览器与标签页','夜晚主题']){
   expect(await apps.getByRole('button',{name,exact:true,includeHidden:true}).count(),name).toBe(0);
  }
  for(const name of ['应用中心','打开云舱会议','文件中心','未来方向','云舱模型','打开账号与密钥','查看本机可用功能']){
   const entry=apps.getByRole('button',{name,exact:true});
   expect(await entry.count(),name).toBe(1);
   await entry.click({trial:true,timeout:2000});
  }
  const version=JSON.parse(await readFile('package.json','utf8')).version;
  const rows=await apps.locator('button,.language-picker>span').evaluateAll(items=>
   items.map(item=>{
    const {left:x,top:y,right}=item.getBoundingClientRect();
    return {text:item.textContent,x,y,right};
   }));
  expect(rows.map(item=>item.text)).toEqual([
   '文件中心','应用中心','云舱会议','小舱','剪贴板','功能状态',
   '云舱模型','账号与密钥','外观','界面语言','关于云舱Cloustra','未来方向',
  ]);
  for(let i=0;i<rows.length;i++){
   expect(rows[i].x).toBe(rows[0].x);
   if(i)expect(rows[i].y).toBeGreaterThan(rows[i-1].y);
   expect(rows[i+1].x).toBe(rows[1].x);
   expect(rows[i+1].x).toBeGreaterThan(rows[i].x);
   expect(rows[i+1].y).toBeCloseTo(rows[i].y,0);
   i++;
  }
  await apps.getByRole('button',{name:'关于云舱Cloustra',exact:true}).click();
  const about=page.getByRole('dialog',{name:'关于云舱Cloustra',exact:true});
  await about.getByText(version,{exact:true}).waitFor({timeout:2500});
  expect(await about.innerText()).toContain('开发版');
  expect(await about.getByRole('button').count()).toBe(1); // Web only has Close.
  await page.keyboard.press('Escape');
  await about.waitFor({state:'hidden'});
  await hubMenu.and(page.locator(':focus')).waitFor({timeout:2000});
  await hubMenu.click();
  const future=apps.getByRole('button',{name:'未来方向',exact:true});
  await future.click();
  const group=apps.getByRole('group',{name:'未来方向'});
  const back=group.getByRole('button',{name:'返回枢纽'});
  await back.waitFor();
  expect(await group.getByRole('button').allTextContents()).toEqual(['枢纽','邮箱','云舱助手','图片编辑']);
  expect(await apps.getByRole('button',{name:'查看本机可用功能'}).count()).toBe(0);
  await back.click();
  expect(await future.evaluate(el=>el===document.activeElement)).toBe(true);
  await future.press('Enter');
  await back.waitFor();
  await page.keyboard.press('Escape');
  expect(await future.evaluate(el=>el===document.activeElement)).toBe(true);
  const compactLanguage=async(name:string)=>{
   const picker=apps.getByRole('combobox',{name,exact:true});
   const column=await apps.locator('.host-capabilities-entry').boundingBox();
   const box=await picker.boundingBox();
   expect(box!.x).toBeCloseTo(column!.x,0);
   expect(box!.width).toBeLessThanOrEqual(column!.width);
   // Only the normal padding should follow the label, with no dropdown arrow.
   const trailingSpace=await picker.evaluate(select=>{
    const label=select.closest('label')!.querySelector('span')!;
    const text=document.createRange();
    text.selectNodeContents(label.lastChild!);
    return label.getBoundingClientRect().right-text.getBoundingClientRect().right-parseFloat(getComputedStyle(label).paddingRight);
   });
   expect(trailingSpace).toBeCloseTo(0,0);
   // The globe, text and trailing padding should all open the picker.
   expect(await picker.evaluate(select=>{
    const icon=select.closest('label')!.querySelector('svg')!.getBoundingClientRect();
    return [icon.left+icon.width/2,icon.right+20,select.getBoundingClientRect().right-5].every(x=>
     document.elementFromPoint(x,icon.top+icon.height/2)===select);
   })).toBe(true);
   return picker;
  };
  const language=await compactLanguage('界面语言');
  if(await language.evaluate(()=>CSS.supports('appearance','base-select'))){
   await language.click();
   const option=language.locator('option:checked');
   await option.waitFor({state:'visible'});
   expect((await option.boundingBox())!.width).toBeLessThanOrEqual((await language.boundingBox())!.width);
   await page.keyboard.press('Escape');
   await option.waitFor({state:'hidden'});
   expect(await apps.isVisible()).toBe(true);
  }
  await language.press('e');
  await apps.getByRole('button',{name:'File Center',exact:true}).waitFor();
  expect(await apps.getByText(/^(All projects|Overview|Codex Server|ZCode)$/).count()).toBe(0);
  await expectCenterHit(apps.getByRole('button',{name:'Cloustra model',exact:true}));
  await page.evaluate(()=>{window.cloustraAbout={
   info:async()=>({version:'1.2.17',channel:'development',canCheck:true}),
   check:async()=>{
    document.body.dataset.updateCheck=navigator.userActivation.isActive?'clicked':'automatic';
    return new Promise<boolean>(resolve=>window.addEventListener('finish-update-check',()=>resolve(false),{once:true}));
   },
  };});
  const aboutEntry=apps.getByRole('button',{name:'About Cloustra',exact:true});
  await expectCenterHit(aboutEntry);
  await aboutEntry.click();
  const info=page.getByRole('dialog',{name:'About Cloustra',exact:true});
  await info.getByText('1.2.17',{exact:true}).waitFor({timeout:2500});
  expect(await info.innerText()).toContain('Development');
  expect(await info.getByRole('button').count()).toBe(2); // Older desktop only supports checks.
  expect(await page.locator('body').getAttribute('data-update-check')).toBeNull();
  await info.getByRole('button',{name:'Check for updates'}).click();
  expect(await page.locator('body').getAttribute('data-update-check')).toBe('clicked');
  expect(await info.getByRole('button',{name:'Checking for updates…'}).isDisabled()).toBe(true);
  await page.evaluate(()=>window.dispatchEvent(new Event('finish-update-check')));
  await info.getByRole('alert').waitFor();
  expect(await info.innerText()).not.toMatch(/\p{Script=Han}/u);
  await info.getByRole('button',{name:'Close About Cloustra'}).click();
  await page.getByRole('button',{name:'Hub',exact:true}).click();
  await apps.getByRole('button',{name:'Future directions'}).click();
  expect(await page.getByRole('button',{name:'Hub',exact:true}).getAttribute('title')).toBe('Hub');
  await apps.getByRole('button',{name:'Back to Hub'}).click();
  const english=await compactLanguage('Language');
  await english.selectOption('zh-CN');
  await page.evaluate(()=>{window.cloustraAbout={
   info:async()=>({version:'1.2.17',channel:'development',canCheck:true,canOpenFullDiskAccess:false,canQuitAndStop:true}),
   check:async()=>{document.body.dataset.updateCheck='success';return true;},
   openFullDiskAccess:async()=>false,
   quitAndStop:async()=>true,
  };});
  await apps.getByRole('button',{name:'关于云舱Cloustra',exact:true}).click();
  await about.getByRole('button',{name:'检查更新',exact:true}).click();
  expect(await about.getByRole('button',{name:'完全磁盘访问权限',exact:true}).count()).toBe(0);
  await expectCenterHit(about.getByRole('button',{name:'退出并停止后台',exact:true}));
  expect(await page.locator('body').getAttribute('data-update-check')).toBe('success');
  expect(await about.getByRole('alert').count()).toBe(0);
  await about.getByRole('button',{name:'关闭关于云舱Cloustra'}).click();
  await hubMenu.click();
  expect(probes).toBe(1);
  await apps.getByRole('button',{name:'查看本机可用功能'}).click();
  await apps.waitFor({state:'hidden'});
  const status=page.getByRole('dialog',{name:'功能状态',exact:true});
  await status.locator('[data-setup-step="codex"]').waitFor();
  expect(await status.locator('[data-setup-step]').evaluateAll(items=>items.map(item=>item.getAttribute('data-setup-step')))).toEqual(['codex','zcode','antigravity']);
  const antigravity=status.locator('[data-setup-step=antigravity]');
  await antigravity.getByText('仅查看',{exact:true}).waitFor();
  expect(await antigravity.textContent()).not.toMatch(/安装|扩展|插件|Sidecar|sidecar.json/);
  await antigravity.getByText('没有可关联的 Antigravity 会话。').waitFor();
  await antigravity.locator(':scope > summary').click();
  const configureSidecar=antigravity.getByRole('button',{name:'仅连接会话',exact:true});
  await configureSidecar.waitFor();
  expect(await antigravity.getByRole('button').allTextContents()).toEqual(['仅连接会话','添加只读词表']);
  expect(await antigravity.innerText()).toContain('自动配置并打开 Antigravity');
  expect(registrations).toBe(0);
  await configureSidecar.click();
  await antigravity.getByRole('status').filter({hasText:/Automations/}).waitFor();
  expect(registrations).toBe(1);
  expect(await antigravity.locator('.feature-state').innerText()).toBe('仅查看');
  authorized=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await antigravity.getByText('已连接',{exact:true}).waitFor();
  expect(await antigravity.textContent()).not.toContain('没有可关联的 Antigravity 会话。');
  expect(await configureSidecar.count()).toBe(0);
  expect(registrations).toBe(1);
  await antigravity.locator(':scope > summary').click();
  const zcode=status.locator('[data-setup-step=zcode]');
  await zcode.getByText('未连接',{exact:true}).waitFor();
  await zcode.locator(':scope > summary').click();
  const connect=zcode.getByRole('button',{name:'连接',exact:true});
  for(const attempt of [0,1]){
   await expect.poll(()=>connect.isEnabled()).toBe(true);
   expect(await zcode.locator('.feature-state').innerText()).toBe('未连接');
   expect(await zcode.getByRole('button').allTextContents()).toEqual(['连接']);
   expect(await zcode.textContent()).not.toMatch(/安装|扩展|插件|授权|允许|权限|打开|登录|配置/);
   await connect.click();
   await expect.poll(()=>connections).toBe(attempt+1);
  }
  await zcode.getByText('已连接',{exact:true}).waitFor();
  expect(await zcode.getByRole('button').allTextContents()).toEqual(['重新检测']);
  expect(await zcode.innerText()).toContain('继续原会话。请勿同时在 ZCode 中发送消息。');
  expect(await zcode.innerText()).not.toMatch(/共享|共用|实时|打开/);
  expect(f.posts.filter(path=>path.startsWith('/api/apps/zcode/'))).toEqual([]);
  await page.keyboard.press('Escape');
  await status.waitFor({state:'hidden'});
  await hubMenu.click();
  await apps.getByRole('button',{name:'查看本机可用功能'}).click();
  await zcode.locator(':scope > summary').waitFor();
  expect(await zcode.locator('.feature-state').innerText()).toBe('已连接');
  expect(probes).toBe(1);
  expect(await status.getByText(/文档处理|LibreOffice|PDF 可用|手机|iPad|打开就绪中心|全部功能检测/).count()).toBe(0);
  await status.getByRole('button',{name:'重新检测'}).click();
  await expect.poll(()=>f.posts.filter(path=>path==='/api/host/recheck')).toHaveLength(1);
  await expect.poll(()=>probes).toBe(2);
  expect(await zcode.locator('.feature-state').innerText()).toBe('已连接');
  expect(await zcode.locator(':scope > summary').innerText()).not.toContain('正在检测');
  finishCheck();
  await zcode.getByText('未连接',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await status.waitFor({state:'hidden'});
  await hubMenu.click();
  await apps.getByRole('button',{name:'外观设置'}).click();
  await page.getByRole('combobox',{name:'明暗模式'}).selectOption('dark');
  await page.getByRole('button',{name:'关闭外观设置'}).click();
  await page.locator('html[data-theme=dark]').waitFor();
  await hubMenu.click();
  await apps.waitFor({state:'visible'});
  expect(await apps.getByText(/^(白天|夜晚)$/).count()).toBe(0);
  await page.keyboard.press('Escape');
  await apps.waitFor({state:'hidden'});
  const fromDevices=(command:string)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('test-devices-nav',{detail})),command);
  await fromDevices('workspace');
  await apps.getByRole('button',{name:'应用中心',exact:true}).click();
  await apps.waitFor({state:'hidden'});
  await fromDevices('town');
  await page.getByRole('heading',{name:'我的城镇',exact:true}).waitFor();
  await fromDevices('workspace');
  await apps.waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  await apps.waitFor({state:'hidden'});
  expect(await hubMenu.evaluate(el=>el===document.activeElement)).toBe(true);
  await bar.getByRole('button',{name:'新建网页标签'}).click();
  expect(await page.locator('body').getAttribute('data-web-action')).toBe('new-tab');
  await bar.getByRole('button',{name:'返回会议',exact:true}).click();
  expect(await page.locator('body').getAttribute('data-web-action')).toBe('select-active-conference');
  expect(await bar.getByRole('button',{name:'关闭网页标签 返回会议'}).count()).toBe(0);
  await page.evaluate(()=>{document.body.dataset.staleTab='true';});
  await bar.locator('.work-web-tab').filter({hasText:'account.example.org'}).getByRole('button').first().click();
  await page.getByText('网页状态已变化，请在工作区的后台网页查看。',{exact:true}).waitFor({timeout:2000});
  await page.evaluate(()=>{delete document.body.dataset.staleTab;});
  const task=bar.locator('.work-web-tab').filter({hasText:'account.example.org'});
  expect(await task.getByRole('button').count()).toBe(2);
  expect(await task.innerText()).not.toContain('Agent');
  await task.getByRole('button').first().click();
  expect(await page.locator('body').getAttribute('data-web-action')).toBe('select-task');
  await bar.getByRole('button',{name:'已打开网页',exact:true}).click();
  expect(await page.locator('body').getAttribute('data-web-action')).toBe('select-one');
  await bar.getByRole('button',{name:'关闭网页标签 已打开网页'}).click();
  expect(await page.locator('body').getAttribute('data-web-action')).toBe('close-one');
  await page.setViewportSize({width:800,height:480});
  expect(await bar.evaluate(el=>el.getBoundingClientRect().right<=innerWidth&&el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(await bar.locator('.work-web-list').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
  await expectCenterHit(bar.getByTitle('设备与连接'));
  await expectCenterHit(bar.getByRole('button',{name:'新建网页标签'}));
  await expectCenterHit(hubMenu);
  expect((await page.locator('.workspace-body').boundingBox())?.y).toBe(48);
 }finally{await f.context.close();}
},30000);

async function fixtureKeychain(){
 const dir=await mkdtemp(join(tmpdir(),'workflow-keychain-'));
 const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
 const keeperDigest=createHash('sha256').update(JSON.stringify([binding.accountId,binding.brainId])).digest('hex');
 const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const phrase='fixture keychain password';
 await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>db.dispatch(op));
 const attach=async(page:Page,remote=false)=>{
  await page.exposeFunction('fixtureKeychainOperation',(op:WebPasswordOperation|{action:'agent-access';input:{action:string}})=>{
   if(op.action!=='agent-access')return db.dispatch(op);
   if(remote&&op.input.action==='status')return {paused:false,continuous:true,hostSupported:true,hostEnabled:false,grants:[]};
   if(remote&&op.input.action==='host-details')return {configured:true,user:'fixture-user'};
   if(remote&&op.input.action==='usage')return {usage:[]};
   throw Error('Unexpected keychain operation');
  });
  await page.addInitScript(({binding,remote})=>{
   const w=window as any;
   w.cloustraPersonalKeyring={
    connect:async()=>({owner:'fixture-owner',handle:'fixture',binding,
     devices:remote?{remote:true,selected:'Fixture Mac',selectedBrain:true,brain:'Fixture Mac'}:undefined}),
    send:async(handle:string,op:unknown)=>{
     if(handle!=='fixture')throw Error('Unknown fixture');
     return op===null?true:w.fixtureKeychainOperation(op);
    },
   };
  },{binding,remote});
 };
 return {phrase,keeperDigest,attach,close:async()=>{db.close();await rm(dir,{recursive:true,force:true});}};
}

it('unlocks the standalone model settings without auto-testing or sending a saved key to another address',async()=>{
 const f=await open('?view=app&town=1&sharing=1&model-panel=1'),{page}=f;
 const active={id:'work',name:'日常',model:'deepseek-flash',baseUrl:'https://api.deepseek.com/anthropic',turns:1,configured:true};
 let revision=1,blocked=true,fail=true;
 const keychain=await fixtureKeychain();
 const catalog=()=>({custody:'brain',keeperDigest:keychain.keeperDigest,generation:String(revision),activeId:active.id,storage:'secret-service',
  assignments:[],connections:[active,{...active,id:'other',name:'工作'}]});
 const calls:string[]=[];
 try{
  await page.getByRole('button',{name:'稍后设置'}).click();
  await page.addInitScript(()=>Object.assign(window,{cloustraWorkspaceBar:{
   setEnabled:async(value:boolean,inline:boolean)=>value&&inline,openMenu:async()=>true,onCommand:()=>()=>{},
  }}));
  await keychain.attach(page);
  let modelReads=0;
  await page.route('**/api/model-service/**',async r=>{
   const req=r.request(),op=new URL(req.url()).pathname.split('/').at(-1);
   if(req.method()==='GET'&&op==='connections'){modelReads++;return r.fulfill({json:catalog()});}
   const body=req.postDataJSON();
   calls.push(op+' '+body.generation);
   if(op==='keeper')return r.fulfill({json:{verified:true}});
   if(op==='test')return r.fulfill({json:{ok:!fail,message:fail?'测试拒绝':'模型已响应'}});
   if(blocked)return r.fulfill({status:409,json:{error:'有任务正在运行'}});
   if(body.apiKey||body.connectionId!==active.id||body.action!=='save'||body.baseUrl!==active.baseUrl||body.name!==active.name)
    return r.fulfill({status:400,json:{error:'不应修改连接信息'}});
   active.model=body.model;revision++;
   return r.fulfill({json:catalog()});
  });
  await page.reload();
  const menu=page.getByRole('toolbar',{name:'工作区工具栏'}).getByRole('button',{name:'枢纽',exact:true});
  await menu.click();
  await page.locator('.workspace-destinations[data-combined]').getByRole('button',{name:'查看本机可用功能'}).click();
  const status=page.locator('.host-capabilities-dialog');
  await status.locator('[data-setup-step="codex"]').waitFor();
  expect(await status.innerText()).not.toMatch(/云舱模型|配置模型/);
  expect(await status.locator('input,select').count()).toBe(0);
  await status.getByRole('button',{name:'关闭功能状态'}).click();
  const entry=page.locator('.workspace-destinations[data-combined]').getByRole('button',{name:'云舱模型',exact:true});
  if(!await entry.isVisible())await menu.click();
  await entry.click();
  const dialog=page.getByRole('dialog',{name:'云舱模型',exact:true}),button=(name:string)=>dialog.getByRole('button',{name,exact:true});
  const password=dialog.getByLabel('密码库口令',{exact:true});
  await password.waitFor();
  expect(await password.evaluate(el=>el===document.activeElement)).toBe(true);
  expect(await page.locator('.credential-vault,.model-connections').count()).toBe(0);
  expect(modelReads).toBe(0);
  await password.fill(keychain.phrase);
  await button('解锁').click();
  const model=dialog.getByRole('combobox',{name:'默认模型',exact:true});
  await button('连接设置').waitFor({timeout:4000});
  expect(await model.inputValue()).toBe(active.model);
  expect(await dialog.innerText()).toContain('已配置 · 未测试');
  await model.selectOption('deepseek-v4-pro');
  await button('测试连接').click();
  expect(calls).toEqual([]);
  await button('确认测试').click();
  await dialog.getByText('测试拒绝').waitFor();
  expect(active.model).toBe('deepseek-flash');
  fail=false;await button('测试连接').click();await button('确认测试').click();
  await dialog.getByText('测试通过',{exact:true}).waitFor();
  expect(calls).toEqual(['keeper 1','test 1','keeper 1','test 1']);
  await button('保存更改').click();
  await dialog.getByText('有任务正在运行').waitFor();
  expect(await model.inputValue()).toBe('deepseek-v4-pro');
  blocked=false;await button('保存更改').click();
  await expect.poll(()=>active.model).toBe('deepseek-v4-pro');
  await button('连接设置').click();
  await dialog.getByRole('heading',{name:'云舱模型',exact:true}).waitFor();
  expect(await dialog.getByRole('combobox',{name:'模型名称',exact:true}).inputValue()).toBe(active.model);
  expect(await dialog.getByLabel('API 格式').inputValue()).toBe('Anthropic Messages');
  await button('更换密钥').click();
  const key=dialog.getByLabel('API key',{exact:true});
  await key.fill('fixture-only');
  await dialog.getByLabel('Base URL',{exact:true}).fill('https://example.org/anthropic');
  expect(await key.inputValue()).toBe('');
  expect(await button('测试连接').isDisabled()).toBe(true);
  expect(await button('保存更改').isDisabled()).toBe(true);
  await page.keyboard.press('Escape');
  await button('继续编辑').click();
  expect(await dialog.getByLabel('Base URL',{exact:true}).inputValue()).toContain('example.org');
  await button('取消').click();await button('放弃更改').click();
  await button('连接设置').click();
  await button('新增连接').click();
  expect(await dialog.getByLabel('连接名称',{exact:true}).inputValue()).toBe('');
  await page.setViewportSize({width:360,height:650});
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(calls.filter(c=>c.startsWith('connections'))).toHaveLength(2);
 }finally{await f.context.close();await keychain.close();}
},30000);

it('keeps old pins out of Hub and opens each app from Future directions',async()=>{
 const f=await open('?view=app&town=1&sharing=1'),{page}=f;
 try{
  await page.getByRole('button',{name:'稍后设置'}).click();
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   localStorage.setItem('cloustra:sidebar-pins',JSON.stringify(['codex-server','butler','zcode','paint']));
   Object.assign(window,{cloustraWorkspaceBar:{
    setEnabled:async(value:boolean,inline:boolean)=>value&&inline,openMenu:async()=>true,onCommand:()=>()=>{},
   }});
  });
  await page.reload();
  const trigger=page.getByRole('toolbar',{name:'工作区工具栏'}).getByRole('button',{name:'枢纽',exact:true});
  const menu=page.locator('.workspace-destinations[data-combined]');
  await trigger.click();
  await menu.getByRole('button',{name:'查看本机可用功能'}).click();
  const center=page.getByRole('region',{name:'就绪中心'});
  await center.locator('[data-setup-step=codex] summary').click();
  await center.getByRole('button',{name:'重新连接'}).waitFor();
  expect(await center.getByRole('switch',{name:'ChatGPT 自动共享'}).isVisible()).toBe(true);
  expect(await center.locator('[data-setup-step=mobile]').count()).toBe(0);
  await page.getByRole('button',{name:'关闭功能状态'}).click();
  for(const [app,param,value] of [['云舱助手','app','butler'],['图片编辑','app','paint'],['邮箱','mail','1']]){
   await trigger.click();
   await menu.waitFor();
   expect(await menu.getByText(/^(Codex Server|ZCode|云舱助手|图片编辑|邮箱)$/).count()).toBe(0);
   await menu.getByRole('button',{name:'未来方向'}).click();
   await menu.getByRole('button',{name:app,exact:true}).click();
   await menu.waitFor({state:'hidden'});
   await expect.poll(()=>new URL(page.url()).searchParams.get(param)).toBe(value);
  }
 }finally{await f.context.close();}
},30000);

it('reads no Server histories from the phone directory and opens only the selected legacy conversation',async()=>{
 const f=await open('/?workspaceTab=chats',true,false,true,true,{width:390,height:844}),{page}=f;
 try{
  const projectId='22222222-2222-4222-8222-222222222222',updatedAt='2026-12-12T01:00:00Z';
  const ids=['33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444'];
  const sessions=ids.map((id,i)=>({id,projectId,title:i?'新版 Server':'旧版 Server',cwd:'/fixture',nativeThreadId:null,
   agent:'codex',executionDriver:'codex-server',collaboration:'execute_reply',updatedAt,archived:false,
   summary:{id,provider:'codex',title:'会话',cwd:'/fixture',model:null,updatedAt,archived:false,state:'running',stateSource:'codex-server',latestTurn:{id:'next',status:'inProgress'},
    ...(i?{lastCompletedTurn:{id:'previous',ordinal:1,status:'completed',completedAt:updatedAt}}:{}),capabilities:{read:true,send:true,interrupt:true}}}));
  await page.route('**/api/workspace/directory*',r=>r.fulfill({json:{projects:[{id:projectId,name:'Fixture',roots:['/fixture'],nativeProjectId:null}],sessions,observedAt:updatedAt,sync:{available:true,note:''}}}));
  const reads:string[]=[];
  await page.route('**/api/codex-server**',async route=>{
   const path=new URL(route.request().url()).pathname,id=path.split('/').at(-1)!;
   if(ids.includes(id)){reads.push(id);return route.fulfill({json:{...sessions[ids.indexOf(id)],state:'completed',turnId:'turn',model:'test',effort:'medium',messages:[{id:'final',turnId:'turn',ordinal:1,role:'assistant',text:'这条会话的回复',completedItem:true,timestamp:updatedAt}],pending:[],error:''}});}
   return route.fulfill({json:{catalog:{connected:true,models:[],error:''},projects:[],sessions:[]}});
  });
  await page.reload();
  const entry=page.locator('.android-list-row').filter({hasText:'旧版 Server'});
  await entry.waitFor();
  await page.clock.fastForward(5000);
  expect(reads).toEqual([]);
  await entry.click();
  await page.getByText('这条会话的回复',{exact:true}).waitFor();
  expect([...new Set(reads)]).toEqual([ids[0]]);
 }finally{await f.context.close();}
},30000);

it('uses the actual source for phone catalog and building back actions, including browser history',async()=>{
 const f=await open('/?workspaceTab=discover',true,true,true,true,{width:390,height:844});
 const {page}=f;
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const header=page.locator('.android-detail-mast');
  const catalog=page.getByRole('main',{name:'应用中心',exact:true});
  const enterTown=button('我的城镇');
  await button('应用中心').click();
  await catalog.waitFor();
  expect(await catalog.getByRole('button',{name:/返回/}).count()).toBe(0);
  await button('返回枢纽').click();
  await enterTown.click();
  const direct=button('进入 小镇集市');
  await direct.click();
  await catalog.waitFor();
  expect(await header.getByRole('heading',{name:'应用中心'}).isVisible()).toBe(true);
  await button('管理应用').click();
  await button('返回应用中心').waitFor();
  await page.goBack();
  await catalog.waitFor();
  await page.goForward();
  await button('返回应用中心').click();
  await catalog.waitFor();
  await button('返回我的城镇').click();
  await direct.waitFor();
  await page.goForward();
  await catalog.waitFor();
  await page.goBack();
  await direct.waitFor();
  await button('进入 AI中心').click();
  await header.getByRole('heading',{name:'AI中心'}).waitFor();
  const first=button('进入房间 工作流项目');
  await first.waitFor();
  expect((await first.boundingBox())!.y).toBeLessThanOrEqual(260);
  expect(await page.locator('.town-mobile-nav:visible').count()).toBe(0);
  await page.goBack();
  await direct.waitFor();
  await page.goForward();
  await first.waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-android-back',{cancelable:true})));
  await direct.waitFor();
  await page.goBack();
  await button('应用中心').waitFor();
  await enterTown.waitFor();
  expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
},35000);

it('opens search in one step, keeps local results when files fail and distinguishes the project directory',async()=>{
 const f=await open('/?town=1',true,true);
 const {page}=f;
 try{
  const rail=page.locator('.application-rail');
  await page.route(/\/api\/files\?/,route=>route.fulfill({status:503,json:{error:'文件服务不可用'}}));
  await rail.getByRole('button',{name:'找功能',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'找功能'});
  const input=dialog.getByRole('searchbox');
  expect(await input.getAttribute('placeholder')).toContain('Fixture Mac');
  await input.fill('工作流项目');
  await dialog.getByText('主机文件搜索暂时不可用。').waitFor();
  const project=dialog.getByRole('button',{name:'打开项目 工作流项目',exact:true});
  await expectCenterHit(project);
  await dialog.getByRole('button',{name:'工作流会话',exact:true}).click();
  await page.locator('form.codex-composer:visible').first().waitFor();
  const launcher=page.locator('.uw-bubble:visible').first();
  await launcher.click();
  await page.getByRole('dialog',{name:/^Magic Space · /}).waitFor();
  expect(await page.getByRole('button',{name:'找功能',exact:true}).count()).toBe(1);
  expect(await page.locator('.companion-actions').count()).toBe(0);
  await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();
  await openRailAction(page,'全部项目');
  const directory=page.getByRole('dialog',{name:'全部项目'});
  const entry=directory.getByRole('button',{name:'工作流项目',exact:true});
  await entry.waitFor();
  expect(await entry.innerText()).toContain('1 个会话 · 最近');
  await page.keyboard.press('Escape');
  await rail.getByRole('button',{name:'找功能',exact:true}).click();
  await input.fill('全部项目');
  await dialog.getByRole('button',{name:'全部项目',exact:true}).click();
  await directory.waitFor();
  expect(f.posts.every(path=>path.endsWith('/documents/refresh'))).toBe(true);
 }finally{await f.context.close();}
},35000);

it('keeps bottom navigation destinations searchable without recommending them twice',async()=>{
 const f=await open('/?town=1',true,true,false,true,{width:390,height:844});
 const {page}=f;
 try{
  await page.addInitScript(()=>localStorage.setItem('cloustra:web-layout','desktop'));
  await page.reload();
  await page.getByRole('navigation',{name:'主导航',exact:true}).getByRole('button',{name:'找功能'}).click();
  const finder=page.getByRole('dialog',{name:'找功能'});
  const recommendations=finder.locator('.function-matches');
  await recommendations.getByRole('button',{name:'应用中心',exact:true}).waitFor();
  for(const name of ['最近会话','全部项目','文件中心']){
   expect(await recommendations.getByRole('button',{name,exact:true}).count()).toBe(0);
   await finder.getByRole('searchbox').fill(name);
   expect(await recommendations.getByRole('button',{name,exact:true}).count()).toBe(1);
   await finder.getByRole('searchbox').clear();
  }
  expect(await finder.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'最近会话',exact:true}).isVisible()).toBe(true);
 }finally{await f.context.close();}
},30000);
it('keeps the session image return and drag targets in the desktop toolbar above the office',async()=>{
 const session='33333333-3333-4333-8333-333333333333',threadId='11111111-1111-4111-8111-111111111111';
 const id='44444444-4444-4444-8444-444444444444',name='同步协议对照-实现讲解.png';
 const {context,page,items}=await open('/?app=codex&workspaceSession='+session,false,true,false,true,{width:1120,height:820});
 try{
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.cloustraDocumentTabs={version:1,report:async()=>true,onCommand:()=>()=>{}};
   Object.assign(window,{cloustraWorkspaceBar:{
    setEnabled:async(enabled:boolean,inline:boolean)=>enabled&&inline,openMenu:async()=>true,onCommand:()=>()=>{},
    onWebTabs:(update:(tabs:{id:string;title:string}[])=>void)=>{update([{id:'one',title:'新标签'}]);return()=>{};}
   }});
  });
  const documents='/api/uw/codex/sessions/'+threadId+'/documents',path=documents+'/'+id;
  const doc={id,threadId,name,kind:'image',pageCount:1,revision:0,marks:[],comments:[],downloadUrl:path+'/download?revision=0'};
  const url='/api/session-images/native-image',png={contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRqwAAAAASUVORK5CYII=','base64')};
  items.push({id:'native-user',turnId:'turn',kind:'userMessage',role:'user',text:'会话里的图片',timestamp:'2026-10-19T00:00:00Z',images:[{id:'native-image',name,url}]});
  await page.route('**'+url,route=>route.fulfill(png));
  await page.route('**'+documents+'/resolve',route=>route.fulfill({json:{document:doc}}));
  await page.route('**'+path+'**',route=>{
   const url=new URL(route.request().url()).pathname;
   if(url.endsWith('/page-sizes'))return route.fulfill({json:{pages:[{page:1,width:600,height:400}]}});
   if(url.endsWith('/pages/1'))return route.fulfill({json:{page:1,width:600,height:400,blocks:[],imageUrl:path+'/pages/1/image?revision=0'}});
   if(url.endsWith('/image')||url.endsWith('/download'))return route.fulfill(png);
   return route.fulfill({json:doc});
  });
  await page.reload();
  const bar=page.getByRole('toolbar',{name:'工作区工具栏'});
  await bar.getByRole('button',{name:'新标签',exact:true}).waitFor();
  const thumbnail=page.getByRole('button',{name:'放大查看 '+name});
  await thumbnail.click();
  const tools=page.getByRole('navigation',{name:'文档工具'});
  await tools.waitFor();
  const back=bar.getByRole('tab',{name:'‹ 返回会话'}),file=bar.getByRole('tab',{name,exact:true});
  await back.waitFor();
  expect((await bar.boundingBox())?.height).toBe(48);
  expect((await tools.boundingBox())?.y).toBe(48);
  expect(await tools.evaluate(nav=>{
   const toggle=document.querySelector('.office-sidebar-toggle')!.getBoundingClientRect();
   return nav.contains(document.elementFromPoint(toggle.x+toggle.width/2,toggle.y+toggle.height/2));
  })).toBe(true);
  await back.click();
  expect(await tools.isVisible()).toBe(false);
  await thumbnail.waitFor();
  await file.click();
  await tools.waitFor();
  const box=(await file.boundingBox())!;
  await page.mouse.move(box.x+16,box.y+14);
  await page.mouse.down();
  await page.mouse.move(box.x+55,box.y+100,{steps:4});
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.mouse.up()]);
  await popup.getByRole('navigation',{name:'文档工具'}).waitFor();
  await thumbnail.click({trial:true});
  await popup.getByRole('button',{name:'返回网页'}).click();
  await tools.waitFor();
 }finally{await context.close();}
},35000);

it('returns from a conference to the current conversation or the last one from town without replacing its draft',async()=>{
 const session='33333333-3333-4333-8333-333333333333';
 const {page,context}=await open('/?app=codex&workspaceSession='+session,false,true,false,true,{width:1120,height:820});
 try{
  await page.addInitScript(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   Object.assign(window,{cloustraWorkspaceBar:{
    setEnabled:async()=>true,openMenu:async()=>true,
    onCommand:(command:(name:string)=>void)=>{
     const back=()=>command('conference-return');
     window.addEventListener('fixture-conference-return',back);
     return ()=>window.removeEventListener('fixture-conference-return',back);
    },
   }});
  });
  await page.reload();
  const input=page.locator('.codex-composer-wrap textarea:visible').first();
  const back=()=>page.evaluate(()=>window.dispatchEvent(new Event('fixture-conference-return')));
  await input.fill('保留这段未发出的消息');
  await back();
  expect(await input.inputValue()).toBe('保留这段未发出的消息');
  await page.getByRole('button',{name:'打开云舱城镇'}).click();
  await page.getByRole('heading',{name:'我的城镇',exact:true}).waitFor();
  await back();
  await input.waitFor({timeout:4000});
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(session);
 }finally{await context.close();}
},30000);

// Only inspect app-owned surfaces. Projects, room names, messages and drafts can be in any language.
async function expectEnglishControls(container:Locator) {
 const copy=await container.evaluate(root=>[root,...root.querySelectorAll('*')].flatMap(element=>{
  if(!(element instanceof HTMLElement)||(!element.getClientRects().length&&element.tagName!=='OPTION'))return [];
  return [...Array.from(element.childNodes,node=>node.nodeType===Node.TEXT_NODE?node.textContent:''),
   ...['aria-label','aria-description','title','placeholder','alt','aria-valuetext'].map(key=>element.getAttribute(key))]
   .filter(value=>value&&/\p{Script=Han}/u.test(value));
 }));
 expect(copy).toEqual([]);
}

it('switches interface language in Settings, keeps the open workspace and remembers the selection',async()=>{
 const {page,context}=await open('/?town=1',true,true);
 try{
  const settings=page.locator('.setup-dialog[open]');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await openRailAction(page,'设置');
  const picker=settings.getByRole('combobox',{name:'界面语言'});
  expect(await picker.inputValue()).toBe('zh-CN');
  await picker.selectOption('en');
  await page.getByRole('dialog',{name:'Settings',exact:true}).waitFor();
  expect(await page.locator('html').getAttribute('lang')).toBe('en');
  expect(await settings.getByRole('combobox',{name:'Language'}).inputValue()).toBe('en');
  await expectEnglishControls(settings);
  expect(await settings.getByRole('combobox',{name:'On startup'}).isVisible()).toBe(true);
  await button('Close Settings').click();
  await page.getByRole('heading',{name:'My Town',exact:true}).waitFor();
  await page.getByText('工作流会话',{exact:true}).first().waitFor();
  await button('Find tools').click();
  await page.getByRole('searchbox').fill('Language');
  await page.getByRole('dialog').getByRole('button',{name:'Settings',exact:true}).click();
  await button('Close Settings').click();
  await page.reload();
  await button('More apps and tools').click();
  await button('Settings').click();
  await settings.getByRole('combobox',{name:'Language'}).selectOption('zh-CN');
  await page.getByRole('dialog',{name:'设置',exact:true}).waitFor();
  expect(await page.locator('html').getAttribute('lang')).toBe('zh-CN');
  expect(await picker.inputValue()).toBe('zh-CN');
 }finally{await context.close();}
},45000);

it.each(['new','existing','complete','older-host','legacy','conflict'])('configures Antigravity from the collapsed feature row in one click (%s)',async mode=>{
 const ready=mode==='existing'||mode==='complete';
 const {page,context}=await open('/?workspaceTab=discover',false,false,true,true,ready?{width:1280,height:800}:{width:375,height:812});
 const requests:unknown[]=[];
 let active=ready,configured=mode==='complete';
 try{
  await page.route('**/api/workspace/antigravity/native/status',route=>route.fulfill({json:active?
   {state:'ready',desktop:'shared',models:[]}:{state:'unavailable',models:[]}}));
  await page.route('**/api/host/antigravity-setup',route=>route.fulfill({json:mode==='older-host'?{}:{configured}}));
  await page.route('**/api/host/antigravity-guide',route=>{
   requests.push('unexpected separate setup');
   return route.fulfill({status:409,json:{}});
  });
  await page.route('**/api/host/antigravity-sidecar',route=>{
   requests.push(route.request().postDataJSON());
   if(mode==='conflict')return route.fulfill({status:409,json:{error:'fixture'}});
   configured=mode!=='legacy';
   return route.fulfill({json:{registered:true,opened:!active,browserReview:mode==='legacy'?undefined:'requested'}});
  });
  await page.reload();
  await page.getByRole('button',{name:'查看本机可用功能'}).click();
  const panel=page.getByRole('dialog',{name:'功能状态'});
  const row=page.locator('[data-setup-step=antigravity]');
  const setup=page.locator('.feature-agent-setup');
  await setup.waitFor();
  expect(await row.getAttribute('open')).toBeNull();
  expect(await panel.getByRole('checkbox').count()).toBe(0);
  expect(requests).toEqual([]);
  if(mode==='complete'||mode==='older-host'){
   expect(await setup.innerText()).toContain(mode==='complete'?'已配置':'请检查主机版本');
   expect(await setup.getByRole('button').count()).toBe(0);
   return;
  }
  await panel.getByRole('button',{name:ready?'接入浏览器和词表':'一键连接'}).waitFor();
  expect(await setup.innerText()).toContain('本机当前用户的所有 Antigravity 会话');
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await page.locator('html[lang="en"]').waitFor();
  expect(await setup.innerText()).toContain('all Antigravity chats for the current user');
  await expectEnglishControls(setup);
  expect(await setup.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(requests).toEqual([]);
  await setup.getByRole('button',{name:ready?'Connect browser and glossary':'Connect in one click'}).click();
  if(mode==='legacy'||mode==='conflict'){
   await setup.getByRole('alert').waitFor();
   expect(await row.innerText()).not.toContain('Connected');
  }else{
   await expect.poll(()=>setup.innerText()).toContain(ready?'are configured':'Automations');
   active=true;
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await row.getByText('Connected',{exact:true}).waitFor();
   await expect.poll(()=>setup.innerText()).toContain('project permissions still apply');
  }
  await expectEnglishControls(setup);
  expect(await row.getAttribute('open')).toBeNull();
  expect(requests).toEqual([{request:ready?'configure-connected':'connect-all'}]);
 }finally{await context.close();}
},30000);

it('shows configured Antigravity tools while the session is starting and rechecks them on connection',async()=>{
 const {page,context}=await open('/?workspaceTab=discover',false,false,true,true,{width:375,height:812});
 let ready=false,reads=0,statusReads=0;
 const writes:string[]=[];
 try{
  await page.route('**/api/workspace/antigravity/native/status',route=>{
   statusReads++;
   return route.fulfill({json:ready?{state:'ready',desktop:'shared',models:[]}:{state:'unavailable',models:[]}});
  });
  await page.route('**/api/host/antigravity-*',route=>{
   if(route.request().method()!=='GET')writes.push(route.request().url());
   else reads++;
   return route.fulfill({json:{configured:true}});
  });
  await page.reload();
  await page.getByRole('button',{name:'查看本机可用功能'}).click();
  const row=page.locator('[data-setup-step=antigravity]'),setup=page.locator('.feature-agent-setup');
  await setup.waitFor();
  expect(await setup.innerText()).toBe('云舱浏览器和词表已配置，正在等待 Antigravity 会话连接。');
  expect(await setup.getByRole('button').count()).toBe(0);
  await row.locator('summary').click();
  expect(await row.getByRole('button').allTextContents()).toEqual(['重新检测']);
  expect(await row.innerText()).toContain('Automations');
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await page.locator('html[lang="en"]').waitFor();
  await expectEnglishControls(setup);
  expect(await setup.innerText()).toBe('Cloustra Browser and the glossary are configured. Waiting for the Antigravity chat connection.');
  await expectEnglishControls(row);
  expect(await setup.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  const before=reads,checks=statusReads;
  await page.clock.fastForward(76000);
  await expect.poll(()=>statusReads).toBeGreaterThan(checks);
  expect(reads).toBe(before);
  ready=true;
  await page.clock.fastForward(60000);
  await row.getByText('Connected',{exact:true}).waitFor();
  await expect.poll(()=>reads).toBeGreaterThan(before);
  await expect.poll(()=>setup.innerText()).toContain('project permissions still apply');
  expect(await row.getByRole('button').allTextContents()).toEqual(['Check again']);
  expect(writes).toEqual([]);
 }finally{await context.close();}
},30000);

it.each(['row','panel','recovered'])('rechecks Antigravity tools without repeating a failed setup (%s)',async mode=>{
 const {page,context}=await open('/?workspaceTab=discover',false,false,true,true,{width:1280,height:800});
 const requests:unknown[]=[];
 let configured=false,reads=0;
 try{
  for(const method of ['status','connect'])await page.route('**/api/workspace/antigravity/native/'+method,route=>
   route.fulfill({json:{state:'ready',desktop:'shared',models:[]}}));
  await page.route('**/api/host/antigravity-setup',route=>{
   reads++;
   return route.fulfill({json:{configured}});
  });
  await page.route('**/api/host/antigravity-sidecar',route=>{
   requests.push(route.request().postDataJSON());
   configured=mode==='recovered';
   return route.fulfill({status:409,json:{error:'fixture'}});
  });
  await page.reload();
  await page.getByRole('button',{name:'查看本机可用功能'}).click();
  const row=page.locator('[data-setup-step=antigravity]'),setup=page.locator('.feature-agent-setup');
  await row.getByText('已连接',{exact:true}).waitFor();
  await setup.waitFor();
  const before=reads;
  await setup.getByRole('button').click();
  await expect.poll(()=>reads).toBeGreaterThan(before);
  if(!configured){
   await setup.getByRole('alert').waitFor();
   expect(await setup.innerText()).toContain('不影响当前会话');
   await page.evaluate(()=>{
    localStorage.setItem('cloustra:language','en');
    window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
   });
   await page.locator('html[lang="en"]').waitFor();
   await expectEnglishControls(setup);
   expect(await setup.innerText()).toContain('Your current chat is unaffected');
   configured=true;
   if(mode==='panel')await page.locator('.feature-refresh').click();
   else{
    await row.locator('summary').click();
    await row.getByRole('button',{name:'Check again',exact:true}).click();
   }
  }
  await expect.poll(()=>setup.innerText()).toContain(mode==='recovered'?'云舱浏览器和词表已配置':'project permissions still apply');
  expect(await setup.getByRole('alert').count()).toBe(0);
  expect(await setup.getByRole('button').count()).toBe(0);
  expect(requests).toEqual([{request:'configure-connected'}]);
 }finally{await context.close();}
},30000);

it.each([false,true])('limits Antigravity setup to this host and rechecks without overwriting settings (remote=%s)',async remote=>{
 const {page,context}=await open('/?workspaceTab=discover',remote,false,true,true,{width:375,height:812});
 let registrations=0,authorized=false,guides=0;
 try{
  await page.route('**/api/host/antigravity-setup',route=>route.fulfill({json:{configured:false}}));
  await page.route('**/api/host/antigravity-guide',route=>{
   expect(route.request().method()).toBe('POST');
   expect(route.request().postDataJSON()).toEqual({request:'add-global-read-only-guide'});
   if(++guides===1)return route.fulfill({status:409,json:{error:'fixture'}});
   return route.fulfill({json:{configured:true,changed:true}});
  });
  await page.route('**/api/workspace/antigravity/native/status',route=>route.fulfill({json:authorized
   ?{state:'ready',desktop:'shared',models:[]}:{state:'unavailable',models:[]}}));
  await page.route('**/api/host/antigravity-sidecar',route=>{
   registrations++;
   if(registrations===1)return route.fulfill({status:409,json:{error:'fixture'}});
   return route.fulfill({json:{registered:true,created:false,existingFolder:true,opened:registrations>2}});
  });
  await page.reload();
  await page.getByRole('button',{name:'查看本机可用功能'}).click();
  const row=page.locator('[data-setup-step=antigravity]');
  await row.getByText('未连接',{exact:true}).waitFor();
  await row.locator('summary').click();
  expect(registrations).toBe(0);
  expect(guides).toBe(0);
  if(!remote){
   expect(await row.innerText()).toContain('本机当前用户的所有 Antigravity 会话');
   expect(await row.getByRole('button',{name:'添加只读词表'}).count()).toBe(1);
  }
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await page.locator('html[lang="en"]').waitFor();
  await expectEnglishControls(row);
  const button=(name:string)=>row.getByRole('button',{name,exact:true});
  if(remote){
   expect(await row.innerText()).toContain('Connect Antigravity on the host.');
   expect(await page.locator('.feature-agent-setup').count()).toBe(0);
   expect(await button('Connect chats only').count()).toBe(0);
   expect(await button('Add read-only glossary').count()).toBe(0);
   expect(await row.getByRole('checkbox',{name:'Include Cloustra Browser'}).count()).toBe(0);
   expect(await row.innerText()).not.toContain('cloustra_help');
   expect(registrations).toBe(0);
   return;
  }
  await button('Connect chats only').click();
  await row.getByRole('alert').waitFor();
  expect(registrations).toBe(1);
  await expectEnglishControls(row);
  await button('Connect chats only').click();
  await row.getByRole('status').filter({hasText:'Open Antigravity manually.'}).waitFor();
  expect(registrations).toBe(2);
  await expectEnglishControls(row);
  expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await button('Open Antigravity').click();
  await row.getByRole('status').filter({hasText:'Automations'}).waitFor();
  await expect.poll(()=>row.innerText()).not.toContain('Open Antigravity manually.');
  expect(registrations).toBe(3);
  authorized=true;
  await button('Check again').click();
  await row.getByText('Connected',{exact:true}).waitFor();
  expect(registrations).toBe(3);
  expect(guides).toBe(0);
  expect(await row.getByRole('button').allTextContents()).toEqual(['Check again','Add read-only glossary']);
  expect(await row.innerText()).toContain('all Antigravity chats for the current user');
  await button('Add read-only glossary').click();
  await row.getByRole('alert').filter({hasText:'MCP settings'}).waitFor();
  expect(guides).toBe(1);
  await button('Add read-only glossary').click();
  await row.getByRole('status').filter({hasText:'Reload MCP in Antigravity'}).waitFor();
  await expectEnglishControls(row);
  expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(guides).toBe(2);
  expect(registrations).toBe(3);
 }finally{await context.close();}
},40000);

it('shares one connection check across mobile dialog mounts, language changes and background refreshes',async()=>{
 const {page,context}=await open('/?workspaceTab=me',true,true,true,true,{width:375,height:812});
 let finish!:()=>void,probes=0;
 const first=new Promise<void>(resolve=>{finish=resolve;});
 try{
  await page.route('**/api/workspace/zcode/native/status',async route=>{
   probes++;
   await first;
   return route.fulfill({json:{state:'ready',desktop:'shared',model:'z/a',models:[{id:'z/a',name:'A'}]}});
  });
  let attempts=0;
  const responses=[{state:'ready'},{state:'unavailable',desktop:'setup'},{state:'unavailable',desktop:'authorization'},{state:'unavailable',desktop:'history'}];
  await page.route('**/api/workspace/zcode/native/connect',route=>{
   return route.fulfill({json:{...responses[attempts++],models:[]}});
  });
  await page.getByRole('button',{name:'枢纽',exact:true}).click();
  await page.getByRole('button',{name:'查看本机可用功能'}).click();
  const row=page.locator('[data-setup-step="zcode"] > summary');
  await row.waitFor();
  expect((await row.innerText()).match(/正在检测/g)).toHaveLength(1);
  await page.getByRole('button',{name:'关闭功能状态'}).click();
  await page.getByRole('combobox',{name:'界面语言'}).selectOption('en');
  await page.getByRole('button',{name:'View available features'}).click();
  await row.waitFor();
  expect((await row.innerText()).match(/Checking/g)).toHaveLength(1);
  finish();
  await row.getByText('Connected',{exact:true}).waitFor();
  expect(probes).toBe(1);
  expect(await row.innerText()).not.toMatch(/[\u3400-\u9fff]/);
  const dialog=page.getByRole('dialog',{name:'Feature status'});
  expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
  await page.clock.fastForward(61000);
  await expect.poll(()=>probes).toBe(2);
  expect(await row.locator('.feature-state').innerText()).toBe('Connected');
  await row.click();
  const section=page.locator('[data-setup-step="zcode"]');
  for(const [attempt,response] of responses.entries()){
   await section.getByRole('button',{name:attempt?'Connect':'Check again',exact:true}).click();
   await expect.poll(()=>attempts).toBe(attempt+1);
   const historyOnly=response.desktop==='history';
   await section.getByRole('button',{name:historyOnly?'Check again':'Connect',exact:true}).waitFor();
   expect(await row.locator('.feature-state').innerText()).toBe(historyOnly?'View only':'Not connected');
   expect(await section.getByRole('button').count()).toBe(1);
   expect(await section.textContent()).not.toMatch(/[一-鿿]|install|extension|allow|permission|open|update/i);
  }
  await row.getByText('You can view existing chats.').waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await row.getByText('Connected',{exact:true}).waitFor();
  await context.setOffline(true);
  await row.getByText('Not connected',{exact:true}).waitFor();
  expect(await section.getByRole('button',{name:'Connect',exact:true}).isDisabled()).toBe(true);
  await context.setOffline(false);
  await row.getByText('Connected',{exact:true}).waitFor();
  expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 }finally{finish();await context.close();}
},45000);

it('keeps language and settings reachable on a narrow mobile screen',async()=>{
 const {page,context}=await open('/?workspaceTab=me',true,true,true,true,{width:375,height:812});
 try{
  await page.getByRole('main',{name:'我',exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'设置',exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'枢纽',exact:true}).click();
  await page.getByRole('combobox',{name:'界面语言'}).selectOption('en');
  const hub=page.getByRole('main',{name:'Hub',exact:true});
  await hub.getByRole('combobox',{name:'Language'}).waitFor();
  await expectEnglishControls(hub);
  expect(await hub.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(await hub.getByRole('button',{name:'More options',exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'Search Cloustra',exact:true}).click();
  const finder=page.getByRole('dialog',{name:'Find tools'});
  await finder.getByRole('searchbox').fill('Settings');
  await finder.getByRole('button',{name:'Settings',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'More options'});
  expect(await dialog.getByRole('combobox',{name:'Language'}).count()).toBe(0);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await dialog.getByRole('button',{name:'Close More options'}).click();
  const nav=page.getByRole('navigation',{name:'Main navigation'});
  await expectEnglishControls(nav);
  await nav.getByRole('button',{name:'Chats',exact:true}).click();
  await page.route('**/town-layout?*',route=>route.fulfill({json:{revision:1,layout:emptyTownLayout()}}));
  const source=page.locator('button.phone-source');
  await source.click();
  const menu=page.locator('dialog.phone-source-menu[open]');
  await menu.getByRole('button',{name:/^AI Center/}).waitFor({timeout:5000});
  await expectEnglishControls(menu);
  expect(await source.innerText()).toBe('Classic');
  await menu.getByRole('button',{name:/^AI Center/}).click();
  await menu.getByRole('button',{name:/^Entire building/}).click();
  expect(await source.innerText()).toBe('AI Center');
  await nav.getByRole('button',{name:'Projects',exact:true}).click();
  await page.getByText('工作流项目',{exact:true}).first().waitFor();
  await nav.getByRole('button',{name:'Hub',exact:true}).click();
  await hub.getByRole('combobox',{name:'Language'}).selectOption('zh-CN');
  await page.getByRole('main',{name:'枢纽',exact:true}).getByRole('combobox',{name:'界面语言'}).waitFor();
 }finally{await context.close();}
},45000);

it('keeps App Center help, confirmation and document tab labels in English',async()=>{
 const {page,context}=await open('/?workspaceTab=discover',true,false,true,true,{width:375,height:812});
 try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.getByRole('combobox',{name:'界面语言'}).selectOption('en');
  await button('App Center').click();
  await button('Manage apps').click();
  await page.locator('details.market-support > summary').click();
  await page.locator('.application-help').waitFor({state:'attached'});
  await expectEnglishControls(page.locator('.manager-support-body'));
  await button('Disable Word documents').click();
  await expectEnglishControls(page.locator('.manager-confirm'));
  await button('Cancel').click();
  await button('Back to App Center').click();
  await button('Open Word documents').click();
  await page.getByRole('main',{name:'Word documents home'}).waitFor();
  await expectEnglishControls(page.locator('.office-launcher'));
  await expectEnglishControls(page.locator('[role=tablist]').filter({hasText:'Word documents'}).first());
 }finally{await context.close();}
},35000);

it('fits every English file location on a 320 px phone and translates the file type options',async()=>{
 const {page,context}=await open('/?workspaceTab=discover',true,false,true,true,{width:320,height:812});
 try{
  await page.getByRole('combobox',{name:'界面语言'}).selectOption('en');
  await page.getByRole('button',{name:'File Center',exact:true}).click();
  const center=page.getByRole('main',{name:'Host File Center'});
  const location=center.getByRole('combobox',{name:'File location'});
  await location.waitFor();
  await expectEnglishControls(center);
  // Native selects can clip the selected text even when scrollWidth looks fine.
  const clipped=await location.evaluate((select:HTMLSelectElement)=>{
   const original=select.value,ctx=document.createElement('canvas').getContext('2d')!;
   const labels=Array.from(select.options,option=>{
    select.value=option.value;
    const style=getComputedStyle(select);
    ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
    return ctx.measureText(option.text).width+12>select.clientWidth?option.text:'';
   });
   select.value=original;
   return labels.filter(Boolean);
  });
  expect(clipped).toEqual([]);
  expect(await center.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 }finally{await context.close();}
},30000);

it('preserves an unsent draft and the open session when another tab changes language',async()=>{
 const session='33333333-3333-4333-8333-333333333333';
 const {page,context,posts}=await open('/?app=codex&workspaceSession='+session,false,true,false,true,{width:1120,height:820});
 try{
  const composer=page.locator('.codex-composer-wrap textarea:visible').first();
  await composer.fill('设置 {0} · 文件中心');
  const before=posts.length;
  await page.evaluate(()=>{
   localStorage.setItem('cloustra:language','en');
   window.dispatchEvent(new StorageEvent('storage',{key:'cloustra:language',newValue:'en'}));
  });
  await page.locator('html[lang="en"]').waitFor();
  await page.getByRole('button',{name:'More apps and tools'}).waitFor();
  expect(await composer.inputValue()).toBe('设置 {0} · 文件中心');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(session);
  expect(posts.slice(before).filter(path=>path.includes('/messages'))).toEqual([]);
 }finally{await context.close();}
},30000);

it('opens only the trusted keyring overlay without navigating the current workspace',async()=>{
 const {page,context}=await open('?view=app&town=1');
 const keychain=await fixtureKeychain();
 try{
  await page.getByRole('button',{name:'稍后设置',exact:true}).click();
  await page.evaluate(()=>{
   localStorage.setItem('mac-butler.interface-theme','classic');
   window.dispatchEvent(new StorageEvent('storage',{key:'mac-butler.interface-theme'}));
   Object.assign(window,{cloustraWorkspaceBar:{openKeyring:async(mode?:'model')=>{
    document.body.dataset.mode=mode??'credentials';
    document.body.dataset.opens=String(Number(document.body.dataset.opens??0)+1);return true;
   }}});
  });
  await page.locator('html[data-interface-theme=classic]').waitFor();
  const original=page.url(),navigations:string[]=[];
  // replaceState refreshes the same route during an idle workspace sync.
  // An actual reload loses this document marker, even at the same URL.
  await page.evaluate(()=>{document.body.dataset.workspaceVisit='original';});
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&frame.url()!==original)navigations.push(frame.url());});
  await openRailAction(page,'打开账号与密钥');
  await page.locator('body[data-opens="1"][data-mode="credentials"]').waitFor();
  expect(await page.locator('.credential-vault').count()).toBe(0);
  expect(page.url()).toBe(original);

  // Emulate the separate desktop view with only its close and keyring bridges.
  const overlay=await context.newPage(),requests:string[]=[];
  await overlay.route('**/api/**',route=>{
   requests.push(new URL(route.request().url()).pathname);return route.abort();
  });
  await keychain.attach(overlay,true);
  await overlay.addInitScript(()=>{
   localStorage.setItem('cloustra:language','zh-CN');
   Object.assign(window,{cloustraKeyringOverlay:{
    mode:'credentials',language:'en',close:async()=>{document.body.dataset.closed='yes';return true;},
    onLanguage:(listener:(lang:string)=>void)=>{
     const update=(event:Event)=>listener((event as CustomEvent).detail);
     window.addEventListener('fixture-language',update);
     return ()=>window.removeEventListener('fixture-language',update);
    },
   }});
  });
  // Even a workspace URL cannot open other local tools in this view.
  await overlay.goto(base+'/?app=codex');
  await overlay.locator('#butler-startup').waitFor({state:'detached'});
  expect(await overlay.locator('#root>*,dialog').count()).toBe(0);
  await overlay.goto(base+'/?keyringOverlay=1');
  const dialog=overlay.getByRole('dialog',{name:'Accounts and keys',exact:true});
  const password=dialog.getByLabel('Keychain password',{exact:true});
  await password.waitFor();
  expect(await dialog.innerText()).not.toMatch(/[一-鿿]/);
  expect(await dialog.getByRole('button',{name:'Close Accounts and keys'}).evaluate(el=>el===document.activeElement)).toBe(false);
  await password.fill(keychain.phrase);
  await dialog.getByRole('button',{name:'Unlock',exact:true}).click();
  await dialog.getByText('Unlock password saved').waitFor();
  await dialog.getByRole('switch',{name:'Allow agents to unlock the host Fixture Mac'}).waitFor();
  await dialog.getByRole('button',{name:'Host unlock details'}).click();
  expect(await dialog.innerText()).not.toMatch(/[一-鿿]/);
  await dialog.getByRole('button',{name:'Usage history'}).click();
  await dialog.getByText('Host usage records · Fixture Mac').waitFor();
  await overlay.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-language',{detail:'zh-CN'})));
  const chinese=overlay.getByRole('dialog',{name:'账号与密钥',exact:true});
  await chinese.getByText('主机使用记录 · Fixture Mac').waitFor();
  await chinese.getByRole('button',{name:'返回目录'}).click();
  await chinese.getByText('解锁密码已保存').waitFor();
  expect(await overlay.locator('dialog').count()).toBe(1);
  expect(await overlay.locator('#root>*,.application-rail,main').count()).toBe(0);
  expect(await overlay.locator('html,body,#root').evaluateAll(nodes=>nodes.every(node=>{
   const style=getComputedStyle(node);
   return style.backgroundColor==='rgba(0, 0, 0, 0)'&&style.backgroundImage==='none';
  }))).toBe(true);
  await chinese.getByRole('button',{name:'关闭账号与密钥'}).click();
  await overlay.locator('body[data-closed=yes]').waitFor({state:'attached'});
  await overlay.close();
  expect(requests).toEqual([]);
  expect(navigations).toEqual([]);
  expect(await page.locator('body').getAttribute('data-workspace-visit')).toBe('original');
  expect(page.url()).toBe(original);
  expect(await page.locator('.application-rail').isVisible()).toBe(true);
  expect(await page.locator('body').getAttribute('data-opens')).toBe('1');
  await openRailAction(page,'云舱模型');
  await page.locator('body[data-opens="2"][data-mode="model"]').waitFor();
  expect(await page.getByRole('dialog',{name:/账号与密钥|云舱模型/}).count()).toBe(0);
  expect(navigations).toEqual([]);
 }finally{await context.close();await keychain.close();}
},50000);
