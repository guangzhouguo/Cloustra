import {openMspaceCollections} from './fixtures/mspace-navigation';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {UW_PENDING_OPEN} from '../src/client/codex-pending';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',p='33333333-3333-4333-8333-333333333333';
let vite:ViteDevServer,chrome:Browser,safari:Browser,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;chrome=await chromium.launch({channel:'chrome',headless:true});safari=await webkit.launch({headless:true});},30000);
afterAll(async()=>{try{await Promise.all([chrome?.close(),safari?.close()]);}finally{await vite?.close();}},30000);
async function fixture(engine:string,queued=false,legacy?:'chat'|'gpt'){const context=await(engine==='webkit'?safari:chrome).newContext({viewport:{width:1440,height:1000},hasTouch:true});context.setDefaultTimeout(5000);const page=await context.newPage();let archived=false,available=true;const posts:Array<{path:string;body:any}>=[],reads:string[]=[];
 await context.route('**/api/**',async route=>{const path=new URL(route.request().url()).pathname;reads.push(path);if(route.request().method()==='POST')posts.push({path,body:route.request().postDataJSON()});if(path==='/api/apps/codex/account')return route.fulfill({status:503,json:{error:'账户服务暂不可用'}});const id=path.includes(b)?b:a;let data:unknown={};
 if(path==='/api/workspace/directory')data={projects:[{id:p,name:'隔离测试',roots:[],nativeProjectId:null}],sessions:[a,b].map(id=>({id,projectId:p,nativeThreadId:id,title:id===a?'会话 A':'会话 B',cwd:'',agent:'codex',collaboration:'no_execute',archived:id===a&&archived,updatedAt:'',summary:null})),sync:{available,note:''},observedAt:''};
 else if(path.endsWith('/interactions'))data={threadId:id,items:[],questionHistory:[{id:'async:q-a',threadId:id,sourceItemId:'call-a',kind:'question',title:'选择目标',blocking:false,state:'unanswered',questions:[{id:'q',header:'目标',question:'保存到哪里？',isOther:true,isSecret:false,options:[{label:'本机',description:''}]}]}]};
 else if(path.endsWith('/interactions/answer'))data={threadId:id,requestId:'q-a',status:'resolved'};
 else if(path.endsWith('/queue'))data={threadId:id,items:[],activeTurnId:null,canSteer:false};
 else if(path.includes('/file-manager/settings'))data={version:1,pins:['codex'],collections:[]};
 else if(path.includes('/file-manager'))data={items:[],nextCursor:null};
 else if(path.endsWith('/settings'))data={sessionId:id};
 else if(path.endsWith('/manager'))data={items:[],apps:[],types:[],collections:[],total:0,nextOffset:null,settings:{revision:0,pins:['safari'],collections:[]},discoveryAvailable:true};
 else if(path.includes('/documents'))data={items:[]};
 else if(path.endsWith('/messages')){const body=route.request().postDataJSON();data={...body,id:'task',threadId:id,status:'queued',createdAt:'',updatedAt:'',error:null};}
 else data={threadId:id,messages:[],tasks:[],canSend:true};
 await route.fulfill({json:data});});if(queued)await context.route(`**/sessions/${a}/queue*`,route=>route.fulfill({json:{threadId:a,activeTurnId:'turn-a',canSteer:true,items:[{id:'queued-a',clientUserMessageId:'message-a',text:'原排队消息',imageCount:0,revision:'v1',owned:true,canSteer:true,canDelete:true,canEdit:true}]}}));await page.goto(origin+'/tests/fixtures/uw-window.html'+(legacy?'?legacy='+legacy:''));return {context,page,posts,reads,change:(v:{archived?:boolean;available?:boolean})=>{archived=v.archived??archived;available=v.available??available;}};}
async function openInteractions(page:Page){
 await page.getByRole('button',{name:/^会话交互/}).click();
 await page.getByRole('region',{name:'当前会话待处理事项',exact:true}).last().waitFor();
}
for(const engine of ['chrome','webkit'])it(`keeps interactions and Magic Space on their original session while navigating (${engine})`,async()=>{
 const {context,page,posts}=await fixture(engine);
 try{
  await openInteractions(page);
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});
  await panel.getByRole('button',{name:'其他',exact:true}).click();
  const answer=panel.getByLabel('回答：保存到哪里？');
  await answer.fill('A 的草稿');
  await page.getByRole('button',{name:'打开文件空间',exact:true}).click();
  const magic=page.getByRole('dialog',{name:'Magic Space · 会话 A',exact:true});await magic.waitFor();
  await page.getByRole('button',{name:'切换会话',exact:true}).click();
  await page.getByRole('textbox',{name:'背景搜索'}).fill('窗口后方可操作');
  expect(await answer.inputValue()).toBe('A 的草稿');
  await openInteractions(page);
  const next=page.getByRole('dialog',{name:'会话交互 · 会话 B',exact:true});
  await next.getByRole('button',{name:'其他',exact:true}).click();
  expect(await next.getByLabel('回答：保存到哪里？').inputValue()).toBe('');
  await page.getByRole('button',{name:'切换应用',exact:true}).click();
  expect(await panel.isVisible()).toBe(true);
  expect(await magic.isVisible()).toBe(true);
  const move=panel.getByRole('button',{name:'移动窗口',exact:true});
  await move.dispatchEvent('pointerdown',{pointerId:71,pointerType:'mouse',button:0,clientX:30,clientY:50});
  await move.dispatchEvent('pointercancel',{pointerId:71,pointerType:'mouse'});
  expect(await answer.inputValue()).toBe('A 的草稿');
  // Magic Space refreshes the file list when opened. Drafts must not be posted.
  expect(posts.filter(post=>post.path!=='/api/uw/codex/sessions/'+a+'/documents/refresh')).toEqual([]);
 }finally{await context.close();}
},30000);

it.each(['chat','gpt'] as const)('opens only session interactions for a legacy %s window request',async tab=>{
 const {context,page,posts,reads}=await fixture('chrome',false,tab);
 try{
  await page.getByRole('button',{name:'旧版请求'}).click();
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});
  await panel.getByRole('button',{name:'本机',exact:true}).waitFor();
  expect(await panel.getByRole('navigation').count()).toBe(0);
  expect(await panel.locator('.uw-chat-pane,.uw-gpt-composer').count()).toBe(0);
  expect(await page.locator('body').textContent()).not.toMatch(/UW 助手|ChatGPT/);
  expect(reads.filter(path=>path.startsWith('/api/uw/chatgpt/'))).toEqual([]);
  expect(posts).toHaveLength(0);
 }finally{await context.close();}
},15000);

it('keeps category settings local to Magic Space',async()=>{
 const {context,page}=await fixture('chrome');
 try{
  await page.getByRole('button',{name:'打开文件空间',exact:true}).click();
  const magic=page.getByRole('dialog',{name:'Magic Space · 会话 A'});
  await openMspaceCollections(magic);
  await magic.getByRole('button',{name:'管理常用',exact:true}).click();
  await magic.getByRole('dialog',{name:'管理常用分类',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'背景搜索'}).fill('设置不锁主界面');
  await magic.getByRole('button',{name:'关闭分类设置'}).click();
  await magic.getByRole('button',{name:'管理常用',exact:true}).waitFor();
 }finally{await context.close();}
},15000);
it('keeps a queued message draft while the source session is archived or offline',async()=>{
 const {context,page,change,posts}=await fixture('chrome',true);
 try{
  await openInteractions(page);
  const uw=page.getByRole('dialog',{name:'会话交互 · 会话 A'});
  await uw.getByRole('button',{name:'修改',exact:true}).click();
  const input=uw.getByLabel('消息内容',{exact:true});
  await input.fill('保存原草稿');
  for(const status of [{archived:true},{archived:false,available:false},{available:true}]){
   change(status);
   await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await expect.poll(()=>uw.locator('.tool-window-notice').count()).toBe(status.available?0:1);
   expect(await input.inputValue()).toBe('保存原草稿');
  }
  expect(posts.filter(post=>post.path.includes('/queue/')||post.path.endsWith('/messages'))).toEqual([]);
 }finally{await context.close();}
},25000);

it('releases owned polling after all tool windows close',async()=>{const {context,page,reads}=await fixture('chrome');try{await openInteractions(page);await page.getByRole('button',{name:'打开文件空间',exact:true}).click();await page.getByRole('button',{name:'切换应用',exact:true}).click();await page.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();await page.waitForTimeout(200);const before=reads.length;await page.waitForTimeout(2500);expect(reads.length).toBe(before);}finally{await context.close();}},15000);
it('keeps account confirmation in a separate session settings window',async()=>{const {context,page}=await fixture('chrome');try{await page.getByRole('button',{name:'会话设置',exact:true}).click();const uw=page.getByRole('dialog',{name:'会话设置 · 会话 A',exact:true});await uw.waitFor();expect(await page.locator('[data-tool-kind=uw]').count()).toBe(0);expect(await uw.getByLabel('思考强度',{exact:true}).count()).toBe(1);expect(await uw.getByLabel('Agent',{exact:true}).count()).toBe(1);await uw.getByRole('button',{name:'Codex 账户与额度设置',exact:true}).click();await page.getByRole('dialog',{name:'Codex 账户与额度',exact:true}).waitFor();await page.getByRole('textbox',{name:'背景搜索'}).fill('账户设置不锁主页面');await uw.getByRole('button',{name:'关闭账户设置',exact:true}).click();}finally{await context.close();}},15000);
for(const engine of ['chrome','webkit'])for(const [width,height]of [[1440,900],[820,1180],[1180,820],[1366,1024],[390,844]])it(`keeps reachable tool controls at ${width}x${height} (${engine})`,async()=>{const {context,page}=await fixture(engine);try{await page.setViewportSize({width,height});await openInteractions(page);await page.getByRole('button',{name:'打开文件空间',exact:true}).evaluate(b=>(b as HTMLButtonElement).click());await page.getByRole('dialog',{name:'Magic Space · 会话 A'}).waitFor();for(const frame of await page.locator('[data-tool-window-frame]').all()){const r=(await frame.boundingBox())!;expect(r.x).toBeGreaterThanOrEqual(0);expect(r.y).toBeGreaterThanOrEqual(0);expect(r.x+r.width).toBeLessThanOrEqual(width);expect(r.y+r.height).toBeLessThanOrEqual(height);const close=(await frame.getByRole('button',{name:/^关闭(会话交互| Magic Space)/}).boundingBox())!;expect(close.width).toBeGreaterThanOrEqual(await page.evaluate(()=>matchMedia('(pointer:fine)').matches?32:44));expect(close.x+close.width).toBeLessThanOrEqual(width);}expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);await page.screenshot({path:`.local/floating-window-qa/tools-${engine}-${width}x${height}.png`});}finally{await context.close();}},20000);
it('keeps the main page usable and asks before discarding queued-message edits',async()=>{
 const {context,page,posts}=await fixture('chrome',true);
 try{
  await openInteractions(page);
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});
  await panel.getByRole('button',{name:'修改',exact:true}).click();
  const draft=panel.getByLabel('消息内容',{exact:true});
  await draft.fill('修改中的排队消息');
  const close=panel.getByRole('button',{name:'关闭会话交互',exact:true});
  await close.click();
  await panel.getByRole('dialog',{name:'关闭会话交互前确认',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'背景搜索'}).fill('主界面仍能操作');
  await panel.getByRole('button',{name:'继续编辑',exact:true}).click();
  expect(await draft.inputValue()).toBe('修改中的排队消息');
  await close.click();
  await panel.getByRole('button',{name:'放弃草稿并关闭',exact:true}).click();
  expect(await panel.count()).toBe(0);
  await openInteractions(page);
  await panel.getByRole('button',{name:'修改',exact:true}).click();
  expect(await draft.inputValue()).toBe('原排队消息');
  expect(posts.filter(post=>!post.path.endsWith('/auto-approval'))).toEqual([]);
 }finally{await context.close();}
},20000);

it.each(['chrome','webkit'])('moves compact interactions and Magic Space inside the page (%s)',async engine=>{
 const {context,page}=await fixture(engine);
 try{
  await openInteractions(page);
  await page.evaluate(()=>{window.open=()=>{throw new Error('unexpected popup');};});
  for(const name of ['会话交互 · 会话 A','Magic Space · 会话 A']){
   if(name.startsWith('Magic'))await page.getByRole('button',{name:'打开文件空间',exact:true}).click();
   const panel=page.getByRole('dialog',{name,exact:true});
   await panel.evaluate(node=>Promise.all(node.getAnimations().map(a=>a.finished)));
   const handle=panel.getByRole('button',{name:'移动窗口',exact:true});
   const before=(await panel.boundingBox())!;
   const title=(await handle.boundingBox())!;
   expect(await panel.getByRole('button',{name:/^(最大化窗口|还原窗口|独立打开)$/}).count()).toBe(0);
   expect(await handle.getAttribute('aria-keyshortcuts')).toBeNull();
   await handle.press('Enter');
   await page.mouse.move(title.x+40,title.y+title.height/2);
   await page.mouse.down();
   await page.mouse.move(title.x-60,title.y+title.height/2,{steps:4});
   await page.mouse.up();
   await expect.poll(async()=>(await panel.boundingBox())!.x).toBeCloseTo(before.x-100,0);
   await panel.getByRole('button',{name:'恢复默认布局',exact:true}).click();
   await expect.poll(()=>panel.boundingBox()).toEqual(before);
   expect(await panel.getByRole('status').filter({hasText:'独立打开'}).count()).toBe(0);
   expect(context.pages()).toHaveLength(1);
   const height=(await panel.locator('.tool-window-header').boundingBox())!.height;
   if(name.startsWith('Magic')){
    const heading=(await handle.locator('strong').boundingBox())!;
    expect(await handle.innerText()).toBe('Magic Space');
    expect(await handle.locator('small').count()).toBe(0);
    expect(heading.y+heading.height/2).toBeCloseTo(title.y+title.height/2,0);
    expect(height).toBeLessThanOrEqual(50);
    expect(before.width).toBeLessThanOrEqual(520);
    expect(before.height).toBeLessThanOrEqual(410);
   }else{
    expect(await handle.locator('small').innerText()).toBe('会话 A');
    expect(height).toBeLessThanOrEqual(45);
   }
  }
 }finally{await context.close();}
},20000);

it.each(['chrome','webkit'])('shows pending questions without mounting or polling assistant tabs (%s)',async engine=>{
 const {context,page,reads,posts}=await fixture(engine);
 try{
  await page.setViewportSize({width:engine==='webkit'?390:1280,height:850});
  await openInteractions(page);
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});
  await panel.getByRole('button',{name:'本机',exact:true}).waitFor();
  expect(await panel.getByRole('navigation').count()).toBe(0);
  expect(await panel.locator('.uw-settings-pane,.uw-panel-messages,.uw-composer,.session-magic-entry,.uw-chat-pane').count()).toBe(0);
  expect(await panel.getByRole('button',{name:'会话设置',exact:true}).count()).toBe(0);
  expect(reads.some(path=>path.endsWith('/interactions'))).toBe(true);
  await page.waitForTimeout(5350);
  expect(reads.filter(path=>path.startsWith('/api/uw/chatgpt/')||path==='/api/uw/codex/sessions/'+a||path==='/api/apps/codex/account'||/\/(agent-settings|settings|desktop-mode)$/.test(path))).toEqual([]);
  expect(posts).toHaveLength(0);
 }finally{await context.close();}
},20000);

it('keeps answer controls reachable on a narrow touch screen in all themes',async()=>{
 const {context,page,posts}=await fixture('chrome');
 try{
  await page.setViewportSize({width:320,height:720});
  await openInteractions(page);
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A'});
  await panel.getByRole('button',{name:'其他',exact:true}).click();
  const answer=panel.getByRole('textbox',{name:'回答：保存到哪里？'});
  await answer.fill('本地草稿');
  for(const theme of ['classic','navigator','guo']){
   await page.evaluate(theme=>{document.documentElement.dataset.interfaceTheme=theme;document.documentElement.dataset.theme='dark';},theme);
   const send=panel.getByRole('button',{name:'发送回答',exact:true});
   await send.scrollIntoViewIfNeeded();
   expect(await send.isEnabled()).toBe(true);
   expect(await send.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
   expect(await answer.inputValue()).toBe('本地草稿');
  }
  expect(posts).toHaveLength(0);
 }finally{await context.close();}
},20000);

it('reuses the same session panel and keeps the pending answer draft on repeated shortcuts',async()=>{
 const {context,page}=await fixture('chrome');
 try{
  await openInteractions(page);
  const panel=page.getByRole('dialog',{name:'会话交互 · 会话 A',exact:true});
  await panel.getByRole('button',{name:'其他',exact:true}).click();
  const answer=panel.getByLabel('回答：保存到哪里？');
  await answer.fill('保留这个草稿');
  await page.evaluate(({event,threadId})=>{
   window.dispatchEvent(new CustomEvent(event,{detail:{computer:'',threadId}}));
  },{event:UW_PENDING_OPEN,threadId:a});
  expect(await panel.count()).toBe(1);
  expect(await answer.inputValue()).toBe('保留这个草稿');
 }finally{await context.close();}
},20000);
