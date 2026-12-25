import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ServerSession,ServerCatalog} from '../src/shared/agent-workbench';
let vite:ViteDevServer,browser:Browser,root:string,origin:string;
beforeAll(async()=>{root=await mkdtemp(join(tmpdir(),'codex-server-browser-'));vite=await createServer({cacheDir:join(root,'vite'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{
 await browser?.close();
 const http=vite?.httpServer;
 if(http&&'closeAllConnections' in http)http.closeAllConnections();
 await vite?.close();
 await rm(root,{recursive:true,force:true});
},30000);
const catalog:ServerCatalog={connected:true,account:'chatgpt',error:'',models:[{id:'test',name:'Test Model',defaultEffort:'medium',isDefault:true,efforts:['medium','high']}]};
it('submits a native form, cancels a URL request without prior answers, and removes an expired secret prompt',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:760}});
 try{
  await page.goto(origin+'/tests/fixtures/codex-prompts.html');await page.getByLabel('Amount').fill('2');await page.getByLabel('Enabled').selectOption('false');
  await page.getByRole('button',{name:'提交回答',exact:true}).click();await page.getByText('Native URL',{exact:true}).waitFor();
  expect(JSON.parse(await page.locator('output').innerText())).toEqual([{promptId:'form',answers:{n:'2',enabled:'false'}}]);
  expect(page.context().pages()).toHaveLength(1);expect(await page.getByRole('link',{name:'打开确认网页'}).getAttribute('rel')).toBe('noopener noreferrer');
  await page.getByRole('button',{name:'取消',exact:true}).click();await page.getByLabel('Secret').fill('discarded draft');
  await page.getByRole('button',{name:'Expire request'}).click();expect(await page.getByLabel('Secret').count()).toBe(0);
  expect(JSON.parse(await page.locator('output').innerText())).toEqual([{promptId:'form',answers:{n:'2',enabled:'false'}},{promptId:'url',decision:'cancel'}]);
 }finally{await page.close();}
},20000);
it('creates, streams without reload, keeps drafts per session, and fits a phone keyboard viewport',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:840}}),sessions:ServerSession[]=[],sends:unknown[]=[];let next=0;page.setDefaultTimeout(6000);
 await page.addInitScript(()=>{
  localStorage.setItem('mac-butler.interface-theme','guo');
  (window as any).cloustraPages={show:async()=>true};
 });
 await page.route('**/api/browser/human',route=>route.fulfill({json:{requests:[
  {sessionId:'11111111-1111-4111-8111-111111111110',id:'page-a',label:'测试网页'}
 ]}}));
 await page.route('**/api/codex-server**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,body=req.method()==='POST'?req.postDataJSON():{};
  let value:unknown;
  if(path==='/api/codex-server')value={catalog,projects:[],sessions:sessions.map(({messages,pending,...s})=>s)};
  else if(path.endsWith('/connect'))value=catalog;
  else if(path==='/api/codex-server/sessions'){
   const s:ServerSession={id:`11111111-1111-4111-8111-11111111111${next++}`,title:body.title,projectId:null,cwd:'/fixture',nativeThreadId:null,state:'idle',turnId:null,model:'',effort:'',messages:[],pending:[],error:'',updatedAt:new Date().toISOString()};sessions.push(s);value=s;
  }else{
   const s=sessions.find(s=>path.includes(s.id))!;
   if(path.endsWith('/settings'))Object.assign(s,body);
   if(path.endsWith('/messages')){sends.push(body);s.state='running';s.nativeThreadId='native';s.turnId='t1';s.messages.push({id:body.requestId,role:'user',text:body.text});setTimeout(()=>{s.messages.push({id:'generated',role:'assistant',text:'',images:[{id:'image-1',name:'生成的图片.png',url:'/api/session-images/fixture-image'}]});s.messages.push({id:'a1',role:'assistant',text:'这是实时返回的回答。'});s.state='completed';},200);}
   value=s;
  }
  await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
 });
 await page.route('**/api/session-images/fixture-image',r=>r.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=','base64')}));
 await page.route('**/api/workspace/directory**',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({projects:[],sessions:[],sync:{available:true,note:''}})}));
 await page.route('**/api/uw/codex/sessions/**/documents**',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({items:[],page:{total:0,nextCursor:null}})}));
 try{
  await page.goto(origin+'/tests/fixtures/codex-server.html');
  await page.getByLabel('会话名称',{exact:true}).fill('研究 A');await page.getByRole('button',{name:'创建会话',exact:true}).click();
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('你好');await page.getByRole('combobox',{name:'思考强度',exact:true}).selectOption('high');
  const prompt=page.getByRole('button',{name:'打开网页 · 测试网页'});
  await prompt.waitFor();
  expect(await page.locator('form .session-pages').count()).toBe(0);
  const row=(await prompt.boundingBox())!,serverForm=(await page.locator('.cs-composer form').boundingBox())!;
  expect(row.y+row.height).toBeLessThanOrEqual(serverForm.y);
  await prompt.click();
  await prompt.waitFor({state:'detached'});
  expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('你好');
  await vi.waitFor(()=>expect(sessions[0].effort).toBe('high'));
  expect(await page.getByLabel('发送给 Codex Server',{exact:true}).evaluate((field:HTMLTextAreaElement)=>field.defaultValue)).toBe('');
  await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText('这是实时返回的回答。',{exact:true}).waitFor({timeout:8000});expect(sends).toHaveLength(1);expect(sends[0]).toMatchObject({effort:'high',model:'test'});
  const image=page.getByRole('img',{name:'生成的图片.png',exact:true});await image.waitFor();expect(await image.evaluate((n:HTMLImageElement)=>n.complete&&n.naturalWidth>0)).toBe(true);
  for(const name of ['打开 M 空间','打开 Mspace']){
   await page.getByRole('button',{name,exact:true}).click();
   const magic=page.getByRole('dialog',{name:'Magic Space · 研究 A',exact:true});
   await magic.getByRole('button',{name:'添加文件',exact:true}).waitFor();
   expect(await magic.getByRole('button',{name:'添加文件',exact:true}).isEnabled()).toBe(true);
   expect(await page.getByRole('dialog',{name:/^会话交互/}).count()).toBe(0);
   await magic.getByRole('button',{name:'关闭 Magic Space',exact:true}).click();
  }
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('A 的草稿');await page.getByRole('button',{name:'新建会话',exact:true}).click();
  await page.getByLabel('会话名称',{exact:true}).fill('研究 B');await page.getByRole('button',{name:'创建会话',exact:true}).click();expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('');
  await page.getByRole('button',{name:'研究 A',exact:true}).first().click();expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('A 的草稿');
  const screenshots=join(process.env.BUTLER_TEST_ARTIFACTS??'.local','codex-server-ui');
  await mkdir(screenshots,{recursive:true});await page.screenshot({path:join(screenshots,'desktop.png')});
  await page.setViewportSize({width:390,height:480});await page.getByLabel('发送给 Codex Server',{exact:true}).focus();
  expect(await page.getByRole('button',{name:'打开 M 空间',exact:true}).isVisible()).toBe(true);
  const box=await page.getByLabel('发送给 Codex Server',{exact:true}).boundingBox();expect(box!.y+box!.height).toBeLessThanOrEqual(480);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const sendBox=await page.getByRole('button',{name:'发送',exact:true}).boundingBox();expect(sendBox!.y).toBeGreaterThanOrEqual(box!.y+box!.height);expect(sendBox!.y+sendBox!.height).toBeLessThanOrEqual(480);
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('');expect(await page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('A 的草稿');
  await page.screenshot({path:join(screenshots,'phone-keyboard.png')});
  await page.reload();expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('A 的草稿');expect(sends).toHaveLength(1);
 }finally{await page.close();}
},30000);

it('shares Server prompts, drafts, and a single submission between the inline panel and session interactions without reconnecting',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:760}});
 const id='11111111-1111-4111-8111-111111111111',promptId='22222222-2222-4222-8222-222222222222',permission='33333333-3333-4333-8333-333333333333';
 const session:ServerSession={id,title:'群额度会话',inferenceSource:'group-pool',projectId:null,cwd:'/fixture',nativeThreadId:'native',state:'running',turnId:'t',model:'test',effort:'high',messages:[{id:'a',role:'assistant',text:'需要你选择目标。',turnId:'t'}],pending:[
  {id:promptId,kind:'question',title:'Codex 的问题',detail:'',questions:[{id:'target',question:'选择研究方向',options:['A','B']}]},
  {id:permission,kind:'approval',title:'本次访问',detail:'',decisions:['decline','accept']}
 ],error:'',updatedAt:'2026-12-06T01:00:00Z'};
 const answers:unknown[]=[],connections:unknown[]=[],wrong:string[]=[];
 let release!:()=>void;
 const submitting=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(path==='/api/codex-server')return route.fulfill({json:{catalog,projects:[],sessions:[{...session,pendingCount:session.pending.length}]}});
  if(path==='/api/codex-server/connect'){connections.push(req.postDataJSON());return route.fulfill({json:{...catalog,source:'group-pool'}});}
  if(path===`/api/codex-server/sessions/${id}/answer`){
   const body=req.postDataJSON();answers.push(body);
   if(body.promptId===promptId)await submitting;
   session.pending=session.pending.filter(p=>p.id!==body.promptId);
   return route.fulfill({json:session});
  }
  if(path===`/api/codex-server/sessions/${id}`)return route.fulfill({json:session});
  if(path.includes('/interactions')||path.includes('/queue')||path.includes('/messages')||path.includes('/api/apps/codex/'))wrong.push(path);
  return route.fulfill({json:{threadId:id,messages:[],tasks:[],canSend:true}});
 });
 try{
  await page.goto(origin+'/tests/fixtures/codex-server.html');page.setDefaultTimeout(4000);await page.getByText('需要你选择目标。',{exact:true}).waitFor();
  const main=page.locator('.cs-transcript'),inbox=page.getByRole('dialog',{name:'会话交互 · 群额度会话',exact:true}),input='选择研究方向',submit=page.getByRole('button',{name:'提交回答',exact:true});
  expect(await main.getByLabel(input,{exact:true}).count()).toBe(1);
  await page.getByLabel('发送给 Codex Server',{exact:true}).fill('保留主会话草稿');
  await main.getByLabel(input,{exact:true}).fill('研究方向一');
  await main.getByRole('button',{name:'允许本次',exact:true}).click();
  await page.locator('.cs-header').getByRole('button',{name:'会话交互 · 1 项待处理',exact:true}).click();
  expect(await inbox.getByLabel(input,{exact:true}).inputValue()).toBe('研究方向一');
  expect(await inbox.getByRole('button',{name:'ChatGPT',exact:true}).count()).toBe(0);
  expect(await main.getByLabel(input,{exact:true}).count()).toBe(0);
  await inbox.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  await page.getByRole('dialog',{name:'关闭会话交互前确认'}).getByRole('button',{name:'继续编辑'}).click();
  expect(await inbox.getByLabel(input,{exact:true}).inputValue()).toBe('研究方向一');
  expect(await page.getByLabel(input,{exact:true}).count()).toBe(1);
  await inbox.getByLabel(input,{exact:true}).fill('研究方向二');
  await submit.click();
  await expect.poll(()=>answers.length).toBe(2);
  expect(await inbox.getByLabel(input,{exact:true}).inputValue()).toBe('研究方向二');
  expect(await submit.isDisabled()).toBe(true);
  release();
  await page.getByText('当前没有待处理的问题或审批。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  expect(await page.getByLabel(input,{exact:true}).count()).toBe(0);
  expect(await page.getByLabel('发送给 Codex Server',{exact:true}).inputValue()).toBe('保留主会话草稿');
  expect(answers).toEqual([{promptId:permission,decision:'accept'},{promptId,answers:{target:'研究方向二'}}]);
  expect(connections).toEqual([{sessionId:id}]);
  expect(wrong).toEqual([]);
 }finally{release();await page.close();}
},20000);

it('keeps a single prompt in the active Server view despite a legacy preference, including a short phone viewport',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:760}});page.setDefaultTimeout(6000);
 await page.addInitScript(()=>localStorage.setItem('mac-butler.session-tools','guo'));
 const id='11111111-1111-4111-8111-111111111111',project='22222222-2222-4222-8222-222222222222';
 const session:ServerSession={id,title:'研究计划',projectId:project,cwd:'/fixture/project',nativeThreadId:'native',state:'running',turnId:'t',model:'test',effort:'high',messages:[{id:'u',role:'user',text:'研究项目文件',turnId:'t'},{id:'tool1',role:'tool',text:'读取项目文件',kind:'commandExecution',activityStatus:'completed',turnId:'t'},{id:'a',role:'assistant',text:'需要你选择目标。',turnId:'t'}],pending:[{id:'33333333-3333-4333-8333-333333333333',kind:'question',title:'Codex 的问题',detail:'',questions:[{id:'target',question:'选择研究方向',options:['A','B']}]}],error:'',updatedAt:'2026-10-29T01:00:00Z'};
 const answers:unknown[]=[],wrong:string[]=[];let delayDirectory=false;const heldDirectory:Array<()=>void>=[];
 await page.route('**/api/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;let value:unknown={};
  if(path==='/api/codex-server')value={catalog,projects:[{id:project,name:'实验课题'}],sessions:[{...session,pendingCount:session.pending.length}]};
  else if(path==='/api/codex-server/account')value={account:{type:'chatgpt',email:'server@example.test',planType:'pro'},limits:[],accountKey:null,resetCredits:null,canUseResetCredits:false,ordinaryUsageAllowed:true,usageError:null,observedAt:''};
  else if(path==='/api/codex-server/connect')value=catalog;
  else if(path===`/api/codex-server/sessions/${id}/answer`){answers.push(req.postDataJSON());session.pending=[];value=session;}
  else if(path===`/api/codex-server/sessions/${id}/settings`){Object.assign(session,req.postDataJSON());value=session;}
  else if(path===`/api/codex-server/sessions/${id}`)value=session;
  else if(path.startsWith(`/api/uw/codex/sessions/${id}`))value={threadId:id,messages:[],tasks:[],session:{id,title:session.title},canSend:true};
  else if(path.includes('/interactions')||path.includes('/queue')||path.includes(`/api/apps/codex/sessions/${id}`)||path.includes('/api/apps/codex/account'))wrong.push(path);
  if(path==='/api/codex-server'&&delayDirectory)await new Promise<void>(resolve=>heldDirectory.push(resolve));
  await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
 });
 try{
  await page.goto(origin+'/tests/fixtures/codex-server.html');await page.getByText('需要你选择目标。',{exact:true}).waitFor();
  expect(await page.locator('.synced-conversation').count()).toBe(1);expect(await page.locator('.conversation-activity').count()).toBe(1);expect(await page.getByLabel('选择研究方向',{exact:true}).count()).toBe(1);
  await page.locator('.cs-header').getByRole('button',{name:'会话交互 · 1 项待处理',exact:true}).click();await page.getByLabel('选择研究方向',{exact:true}).fill('研究 A 的最新数据');
  await page.setViewportSize({width:390,height:440});await page.getByLabel('选择研究方向',{exact:true}).focus();await page.getByLabel('选择研究方向',{exact:true}).scrollIntoViewIfNeeded();
  const box=await page.getByLabel('选择研究方向',{exact:true}).boundingBox();expect(box!.y).toBeGreaterThanOrEqual(0);expect(box!.y+box!.height).toBeLessThanOrEqual(440);
  delayDirectory=true;await vi.waitFor(()=>expect(heldDirectory.length).toBeGreaterThan(0),{timeout:5000});
  expect(await page.locator('.cs-session-row .codex-session-pending').count()).toBeGreaterThan(0);
  await page.getByRole('button',{name:'提交回答',exact:true}).click();await page.getByText('当前没有待处理的问题或审批。',{exact:true}).waitFor();expect(answers).toEqual([{promptId:'33333333-3333-4333-8333-333333333333',answers:{target:'研究 A 的最新数据'}}]);
  delayDirectory=false;for(const release of heldDirectory.splice(0))release();await page.waitForTimeout(250);expect(await page.getByLabel('选择研究方向',{exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  await page.getByRole('button',{name:'会话设置',exact:true}).last().click();await page.getByLabel('Server 会话思考强度').selectOption('medium');await page.getByLabel('Server 会话权限模式').selectOption('full-access');await page.getByRole('button',{name:'保存设置',exact:true}).click();
  await vi.waitFor(()=>expect(session).toMatchObject({permissionMode:'full-access',state:'running',effort:'medium'}));
  await page.getByRole('button',{name:'关闭会话设置',exact:true}).click();await page.getByRole('button',{name:'会话设置',exact:true}).click();expect(await page.getByLabel('Server 会话权限模式').inputValue()).toBe('full-access');
  const account=page.getByRole('button',{name:'Codex 账户与额度设置',exact:true});await account.last().click();await page.getByText('server@example.test',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭账户设置',exact:true}).click();
  await page.getByRole('button',{name:'关闭会话设置',exact:true}).click();expect(wrong).toEqual([]);
  await page.setViewportSize({width:390,height:760});await page.getByRole('button',{name:'打开会话列表',exact:true}).click();await page.getByLabel('搜索项目与会话').fill('实验课题');expect(await page.getByText('实验课题',{exact:true}).isVisible()).toBe(true);
  const sidebar=page.getByRole('complementary',{name:'Codex Server 会话列表'});
  expect(await sidebar.getByRole('button',{name:'研究计划',exact:true}).count()).toBe(1);
  expect(await sidebar.getByText('最近使用',{exact:true}).count()).toBe(0);
  await sidebar.getByLabel('搜索项目与会话').fill(' 研究计划 ');
  expect(await sidebar.getByRole('button',{name:'研究计划',exact:true}).getAttribute('aria-current')).toBe('page');
  await sidebar.getByRole('button',{name:'清空搜索'}).click();
  expect(await sidebar.getByText('最近使用',{exact:true}).isVisible()).toBe(true);
  expect(await sidebar.locator('[aria-current=page]').count()).toBe(1);
  await page.getByLabel('搜索项目与会话').fill('不匹配');expect(await page.getByText('没有匹配的会话',{exact:true}).isVisible()).toBe(true);
 }finally{await page.close();}
},30000);

async function optionalCatalogPage(state:'loading'|'unavailable'|'ready'='loading',chen=false){
 const page=await browser.newPage({viewport:{width:1280,height:840}});page.setDefaultTimeout(3000);
 if(chen)await page.addInitScript(()=>localStorage.setItem('mac-butler.session-tools','chen'));
 const sessions:ServerSession[]=['a','b'].map((key,i)=>({id:`11111111-1111-4111-8111-11111111111${i}`,title:'Saved '+key,projectId:null,cwd:'/fixture',nativeThreadId:'native-'+key,state:'idle',turnId:null,model:'selected-'+key,effort:i?'xhigh':'high',permissionMode:'workspace',messages:[],pending:[],error:'',updatedAt:'2026-12-05T00:00:00Z'}));
 const sends:any[]=[],saves:any[]=[],host:ServerCatalog={...catalog,source:'owner-brain',catalogState:state,models:state==='ready'?catalog.models:[]};
 await page.route('**/api/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;let value:any={};
  if(path==='/api/codex-server')value={catalog:host,projects:[],sessions};
  else if(path.endsWith('/connect'))value=host;
  else if(path.startsWith('/api/codex-server/sessions/')){const s=sessions.find(s=>path.includes(s.id))!;if(path.endsWith('/messages')){sends.push({id:s.id,...req.postDataJSON()});s.messages.push({id:req.postDataJSON().requestId,role:'user',text:req.postDataJSON().text,delivery:{status:'accepted',createdAt:s.updatedAt,updatedAt:s.updatedAt,error:null}});}if(path.endsWith('/settings')){saves.push(req.postDataJSON());Object.assign(s,req.postDataJSON());}value=s;}
  else if(path.includes('/documents'))value={items:[],page:{total:0,nextCursor:null}};
  await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
 });
 // A cold Vite fixture can take longer than a UI interaction on a busy test host.
 await page.goto(origin+'/tests/fixtures/codex-server.html',{timeout:12000});await page.getByLabel('发送给 Codex Server',{exact:true}).waitFor();return {page,sessions,sends,saves};
}
it('keeps pending answer drafts with their pinned Server when the main workspace switches sessions',async()=>{
 const {page,sessions}=await optionalCatalogPage('ready',true);
 try{
  sessions[0].pending=[{id:'44444444-4444-4444-8444-444444444444',title:'会话 A 的问题',kind:'question',detail:'',questions:[{id:'field',question:'要保存在哪里？',options:[]}]}];
  const field=page.getByLabel('要保存在哪里？',{exact:true});
  await field.fill('会话 A 的目录');
  await page.locator('.cs-header').getByRole('button',{name:'会话交互 · 1 项待处理',exact:true}).click();
  const pinned=page.getByRole('dialog',{name:'会话交互 · Saved a',exact:true});
  await pinned.getByLabel('要保存在哪里？',{exact:true}).waitFor();
  await page.getByRole('button',{name:sessions[1].title,exact:true}).first().evaluate(button=>(button as HTMLButtonElement).click());
  await page.locator('.cs-heading h1').getByText(sessions[1].title,{exact:true}).waitFor();
  expect(await pinned.getByLabel('要保存在哪里？',{exact:true}).inputValue()).toBe('会话 A 的目录');
  expect(await page.locator('.cs-transcript .cs-question').count()).toBe(0);
 }finally{await page.close();}
},15000);
it('restores saved settings with an optional empty catalog on cold open and after switching sessions',async()=>{
 const {page,sends,sessions}=await optionalCatalogPage();
 try{for(const s of sessions){await page.getByRole('button',{name:s.title,exact:true}).first().click();await page.getByLabel('发送给 Codex Server',{exact:true}).fill('hello '+s.title);await page.getByRole('button',{name:'发送',exact:true}).click();await vi.waitFor(()=>expect(sends.find(v=>v.id===s.id)).toMatchObject({model:s.model,effort:s.effort}));}}
 finally{await page.close();}
},15000);
it.each(['loading','unavailable','ready'] as const)('saves permissions without replacing saved model and effort when optional catalog is %s',async state=>{
 const {page,saves}=await optionalCatalogPage(state);
 try{await page.getByRole('button',{name:'会话设置',exact:true}).click();await page.getByLabel('Server 会话权限模式').selectOption('read-only');await page.getByRole('button',{name:'保存设置',exact:true}).click();await vi.waitFor(()=>expect(saves).toEqual([{model:'selected-a',effort:'high',permissionMode:'read-only'}]));}
 finally{await page.close();}
},15000);

it('keeps Server settings and sends on the selected Server session in the Chen composer',async()=>{
 const {page,sessions,saves,sends}=await optionalCatalogPage('loading',true);
 try{
  const form=page.locator('form.codex-composer');
  expect(await form.getByRole('combobox').count()).toBe(3);
  const permissions=form.getByLabel('权限模式',{exact:true});
  await permissions.selectOption('read-only');
  await vi.waitFor(()=>expect(saves).toEqual([{model:'selected-a',effort:'high',permissionMode:'read-only'}]));
  await expect.poll(()=>permissions.inputValue()).toBe('read-only');
  expect(sends).toHaveLength(0);
  await page.getByRole('button',{name:sessions[1].title,exact:true}).first().click();
  await expect.poll(()=>form.getByLabel('模型',{exact:true}).inputValue()).toBe('selected-b');
  expect(await permissions.inputValue()).toBe('workspace');
  await form.locator('textarea').fill('test');
  await form.getByRole('button',{name:'发送',exact:true}).click();
  await vi.waitFor(()=>expect(sends).toMatchObject([{model:'selected-b',effort:'xhigh',id:sessions[1].id,text:'test'}]));
 }finally{await page.close();}
},15000);
it('puts Server stop in the send slot and recovers an uncertain receipt without sending another interrupt',async()=>{
 const id='11111111-1111-4111-8111-111111111111';
 const session:ServerSession={id,title:'请求核对',projectId:null,cwd:'/fixture',nativeThreadId:'native',state:'running',turnId:'turn-a',canSteer:true,
  model:'test',effort:'medium',messages:[{id:'a',role:'assistant',text:'正在处理数据。',turnId:'turn-a'}],pending:[],error:'',updatedAt:'2026-12-06T01:00:00Z'};
 const page=await browser.newPage({viewport:{width:390,height:720},hasTouch:true});page.setDefaultTimeout(7000);
 const posts:{requestId:string;expectedTurnId:string}[]=[],checks:string[]=[];
 const stopPath='/api/apps/codex/sessions/'+id+'/stop';
 await page.route('**/api/**',route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(path==='/api/codex-server')return route.fulfill({json:{catalog,projects:[],capabilities:{steer:1,stopTurn:1,history:true,collaboration:1},sessions:[session]}});
  if(path==='/api/codex-server/connect')return route.fulfill({json:catalog});
  if(path==='/api/codex-server/sessions/'+id)return route.fulfill({json:session});
  if(path===stopPath&&request.method()==='POST'){
   const input=request.postDataJSON();posts.push(input);
   return route.fulfill({json:{threadId:id,turnId:'wrong-turn',requestId:input.requestId,status:'accepted'}});
  }
  if(path.startsWith(stopPath+'/')&&request.method()==='GET'){
   checks.push(path);
   return route.fulfill({json:{threadId:id,turnId:session.turnId,requestId:posts[0].requestId,status:'accepted'}});
  }
  return route.fulfill({json:{threadId:id,messages:[],tasks:[],canSend:true}});
 });
 try{
  await page.goto(origin+'/tests/fixtures/codex-server.html');
  const status=page.locator('.cs-activity-state'),input=page.getByLabel('发送给 Codex Server',{exact:true});
  const form=page.locator('.cs-composer form'),stop=form.getByRole('button',{name:'停止当前回合'});
  await stop.waitFor();
  expect(await status.locator('.native-turn-stop').count()).toBe(0);
  expect(await form.locator('button[type=submit]').count()).toBe(0);
  await input.fill('先保留这条补充');
  expect(await page.getByRole('button',{name:'追问当前任务'}).isEnabled()).toBe(true);
  await stop.tap();
  await form.getByText('停止回执与当前回合不符。').waitFor();
  await form.getByRole('button',{name:'查看停止结果'}).tap();
  await form.getByRole('button',{name:'已提交停止请求'}).waitFor();
  expect(await status.innerText()).toContain('正在处理');
  expect(await form.getByRole('button',{name:'已提交停止请求'}).isDisabled()).toBe(true);
  expect(posts).toHaveLength(1);expect(posts[0].expectedTurnId).toBe('turn-a');
  expect(checks).toEqual([stopPath+'/'+posts[0].requestId]);
  expect(await input.inputValue()).toBe('先保留这条补充');
 }finally{await page.close();}
},20000);

it('switches draft previews without blocking the Server composer or leaking into the next session',async()=>{
 const {page,sessions,sends}=await optionalCatalogPage('ready');
 try{
  await page.route('**/api/upload-transfers',()=>new Promise<void>(resolve=>page.once('close',()=>resolve())));
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jI1sAAAAASUVORK5CYII=','base64');
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await chooser).setFiles(['A.png','B.png'].map(name=>({name,mimeType:'image/png',buffer:png})));
  const thumb=(name:string)=>page.getByRole('button',{name:'放大查看 '+name,exact:true});
  await thumb('A.png').click();
  const preview=page.locator('.cs-main > .codex-draft-preview');
  await preview.getByRole('img',{name:'A.png'}).waitFor();
  await thumb('B.png').click();
  await preview.getByRole('img',{name:'B.png'}).waitFor();
  expect(await thumb('A.png').getAttribute('aria-expanded')).toBe('false');
  expect(await thumb('B.png').getAttribute('aria-expanded')).toBe('true');
  const input=page.getByLabel('发送给 Codex Server',{exact:true});
  await input.click();
  await page.keyboard.insertText('对比两张图片');
  await thumb('B.png').click();
  await preview.waitFor({state:'detached'});
  expect(await input.inputValue()).toBe('对比两张图片');
  await thumb('A.png').click();
  await preview.waitFor();
  await page.getByRole('button',{name:sessions[1].title,exact:true}).first().click();
  await page.locator('.cs-heading h1').getByText(sessions[1].title,{exact:true}).waitFor();
  expect(await page.locator('.codex-draft-preview').count()).toBe(0);
  expect(sends).toHaveLength(0);
 }finally{await page.close();}
},20000);
it('retries failed Server attachments on a narrow screen and lets the user cancel a retry',async()=>{
 const {page,sends}=await optionalCatalogPage('ready');
 let attempts=0,release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.setViewportSize({width:390,height:800});
  await page.route('**/api/upload-transfers',async route=>{
   ++attempts;
   if(attempts===1)return route.fulfill({status:422,json:{error:'Please try again'}});
   await held;
   return route.abort();
  });
  const input=page.getByLabel('发送给 Codex Server',{exact:true});
  await input.fill('保留文字');
  const more=page.getByRole('button',{name:'更多输入功能',exact:true});
  if(await more.isVisible())await more.click();
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加图片或文件',exact:true}).click();
  await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await chooser).setFiles({name:'photo.png',mimeType:'image/png',buffer:Buffer.alloc(64)});
  const retry=page.getByRole('button',{name:'重试上传 photo.png',exact:true});
  await retry.click();
  await expect.poll(()=>attempts).toBe(2);
  expect(await retry.count()).toBe(0);
  expect(await page.locator('.codex-draft-image.uploading').count()).toBe(1);
  await page.getByRole('button',{name:'移除图片 photo.png',exact:true}).click();
  release();
  await expect.poll(()=>page.locator('.codex-draft-image').count()).toBe(0);
  expect(await input.inputValue()).toBe('保留文字');
  expect(sends).toHaveLength(0);
 }finally{release();await page.close();}
},25000);

it('shows the owning Server image progress before the host confirms the last block',async()=>{
 const {page}=await optionalCatalogPage('ready');
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 try{
  await page.route(/\/api\/upload-transfers(\/|$)/,async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/upload-transfers')){
    const {id}=route.request().postDataJSON();
    return route.fulfill({json:{id,status:'uploading',nextIndex:0,receivedBytes:0}});
   }
   const id=path.split('/')[3];
   if(path.endsWith('/chunks/1')){await held;return route.abort();}
   if(path.endsWith('/chunks/0')){
    return route.fulfill({json:{id,status:'uploading',nextIndex:1,receivedBytes:65536}});
   }
   await route.abort();
  });
  const chooser=page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();
  await (await chooser).setFiles({name:'image.png',mimeType:'image/png',buffer:Buffer.alloc(131072)});
  const meter=page.getByRole('progressbar',{name:'image.png 上传进度'});
  await expect.poll(()=>meter.getAttribute('aria-valuenow'),{timeout:2500}).toBe('50');
  expect(await page.locator('.codex-draft-image').textContent()).not.toMatch(/读取中|等待上传|100%/);
 }finally{release();await page.close();}
},20000);
