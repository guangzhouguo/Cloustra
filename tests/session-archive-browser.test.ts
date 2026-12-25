import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../src/shared/agent-workspace';

const project='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333';
const title='Retained notes',updatedAt='2026-11-05T00:00:00Z';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});await server.listen();
 origin='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

async function fixture(page:Page){
 const session:AppWorkspaceSession={id,projectId:project,title,cwd:'/fixture',nativeThreadId:native,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt,summary:null};
 const directory:AppWorkspaceDirectory={capabilities:{projectRemoval:true,sessionArchive:true},projects:[{id:project,name:'Notes',roots:['/fixture'],nativeProjectId:null}],sessions:[session],observedAt:updatedAt,sync:{available:true,note:''}};
 const bootstrap={csrfToken:'fixture-token',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'fixture',platform:'linux',architecture:'x64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:updatedAt},adapters:[],messages:[],tasks:[]};
 const actions:unknown[]=[];
 const state={directory,session,actions,busy:false};
 await page.route('**/api/**',route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(path==='/api/workspace/directory')return route.fulfill({json:directory});
  if(request.method()==='POST'&&/\/(archive|messages|delete|rename)$/.test(path)){
   actions.push([path,request.postDataJSON()]);
   if(path===`/api/workspace/sessions/${id}/archive`){
    if(state.busy)return route.fulfill({status:409,json:{error:'会话仍在运行或有待处理的消息，请稍后再归档。'}});
    session.archived=request.postDataJSON().archived;
    return route.fulfill({json:session});
   }
  }
  // Return stale archive metadata to exercise the directory's read-only guard.
  if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'fixture',detail:{
   workspace:{sessionId:id,projectId:project,source:'live'},session:{id:native,title,cwd:'/fixture',provider:'codex',model:'gpt',updatedAt,archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},
   items:[{id:'retained',role:'assistant',kind:'agentMessage',text:'Recorded reply',timestamp:null}],
   coverage:'complete',coverageNote:'',totalItems:1,observedAt:updatedAt,usage:{source:'fixture',note:''}}}});
  return route.fulfill({json:path==='/api/bootstrap'?bootstrap:path==='/api/mobile/access'?{mode:'local',paired:true,enabled:true}:path==='/api/apps/codex/bridge'?{state:'ready',canSend:true,reason:''}:path.endsWith('/deliveries')?[]:{csrfToken:'fixture-token',computers:[],devices:[]}});
 });
 page.setDefaultTimeout(10000);
 return state;
}
const archive=(archived:boolean)=>[`/api/workspace/sessions/${id}/archive`,{archived}];

it('archives by workspace ID, preserves the open draft and restores from read-only history',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 try{
  const state=await fixture(page);
  await page.goto(origin+'/tests/fixtures/app-workspace.html');
  const row=page.locator('.codex-thread-row').filter({hasText:title}).first();
  await row.click();
  await page.getByText('Recorded reply',{exact:true}).waitFor();
  const draft=page.locator('.codex-composer textarea');
  await draft.fill('Never send this draft');
  state.busy=true;
  await row.click({button:'right'});
  const action=page.getByRole('menuitem',{name:'归档会话',exact:true});
  await action.click();
  await page.getByText('会话仍在运行或有待处理的消息，请稍后再归档。').waitFor();
  expect(await row.isVisible()).toBe(true);
  state.busy=false;await action.click();
  const notice=page.locator('.session-archive-notice');
  await notice.waitFor();
  expect(await row.count()).toBe(0);
  expect(await page.getByText('Recorded reply',{exact:true}).isVisible()).toBe(true);
  expect(await page.locator('.codex-send-button:enabled').count()).toBe(0);
  await notice.getByRole('button',{name:'恢复会话'}).click();
  await row.waitFor();await notice.waitFor({state:'hidden'});
  expect(await draft.inputValue()).toBe('Never send this draft');
  expect(state.actions).toEqual([archive(true),archive(true),archive(false)]);
  state.directory.capabilities=undefined;
  await page.reload();await row.press('Shift+F10');
  expect(await action.isDisabled()).toBe(true);
  await page.getByText('请更新主机上的云舱以使用会话归档。').waitFor();
 }finally{await page.close();}
},35000);

it.each([320,1180])('archives from the chat feed and restores from the archive in English at %i px',async width=>{
 const phone=width<600;
 const page=await browser.newPage({viewport:{width,height:780},isMobile:phone,hasTouch:phone});
 try{
  const state=await fixture(page);
  await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  await page.goto(origin+'/?workspaceTab=chats');
  const row=page.locator('.android-list-row').filter({hasText:title});
  await row.waitFor();
  if(phone){
   const point=await row.boundingBox();if(!point)throw Error('Missing synthetic listing');
   const touch=await page.context().newCDPSession(page);
   await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x+60,y:point.y+20,id:1}]});
   await page.getByRole('menuitem',{name:'Archive session',exact:true}).waitFor();
   await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }else await row.click({button:'right'});
  await page.getByRole('menuitem',{name:'Archive session',exact:true}).click();
  await row.waitFor({state:'detached'});
  await page.reload();
  if(phone)await page.locator('.phone-source').tap();
  await page.getByRole('button',{name:/Archived Sessions/}).click();
  const dialog=page.getByRole('dialog',{name:'Archived Sessions',exact:true});
  await dialog.getByText(title,{exact:true}).waitFor();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await dialog.getByRole('button',{name:'Unarchive session'}).click();
  await dialog.getByText('No archived sessions yet').waitFor();
  await page.keyboard.press('Escape');
  await row.waitFor();
  expect(state.actions).toEqual([archive(true),archive(false)]);
 }finally{await page.close();}
},35000);

it('keeps room history open while filing it and exposes the same session in the town archive',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
 try{
  const state=await fixture(page);
  await page.addInitScript(({id,project})=>{
   const filing=location.hash==='#archive';
   sessionStorage.setItem('butler:town-position',JSON.stringify({place:filing?'archive':'office',desk:false,overview:false,projectId:filing?'':project,filesSession:'',sessionId:filing?null:id}));
  },{id,project});
  const url=origin+'/tests/fixtures/town-workspace.html';
  await page.goto(url);
  const row=page.locator('.office-sidebar-session').filter({hasText:title});
  await row.press('Shift+F10');
  await page.getByRole('menuitem',{name:'归档会话',exact:true}).click();
  await row.waitFor({state:'detached'});
  await page.locator('.session-archive-notice').waitFor();
  await page.getByText('Recorded reply',{exact:true}).waitFor();
  await page.goto('about:blank');
  await page.goto(url+'#archive');
  const archived=page.getByRole('region',{name:'已归档会话',exact:true});
  await archived.getByText(title,{exact:true}).click();
  const preview=page.getByRole('region',{name:'会话只读预览'});
  await preview.getByText('Recorded reply',{exact:true}).waitFor();
  expect(await page.locator('output').textContent()).toBe('');
  await preview.getByRole('button',{name:'查看完整会话'}).click();
  expect(await page.locator('output').textContent()).toBe(id);
  await preview.getByRole('button',{name:'恢复会话'}).click();
  await archived.getByText('暂无已归档会话').waitFor();
  expect(state.actions).toEqual([archive(true),archive(false)]);
 }finally{await page.close();}
},30000);

it('keeps native archives read-only and never reports another session’s receipt as success',async()=>{
 const page=await browser.newPage({viewport:{width:1200,height:800}});
 try{
  const state=await fixture(page);
  state.session.archived=true;
  state.session.sourceArchived=true;
  await page.goto(origin+'/tests/fixtures/app-workspace.html?workspaceSession='+id);
  const bar=page.locator('.session-archive-notice');
  await bar.getByText('请先在 Codex 中恢复原会话。').waitFor();
  expect(await bar.getByRole('button',{name:'恢复会话'}).isDisabled()).toBe(true);
  expect(state.actions).toEqual([]);
  delete state.session.sourceArchived;
  await page.route('**/api/workspace/sessions/*/archive',route=>route.fulfill({json:{...state.session,id:native,archived:false}}));
  await page.reload();
  await bar.getByRole('button',{name:'恢复会话'}).click();
  await bar.getByText('会话操作结果未确认，请刷新列表核对。').waitFor();
  expect(await page.locator('.codex-send-button:enabled').count()).toBe(0);
 }finally{await page.close();}
},25000);

async function archiveFixture(page:Page){
 const state=await fixture(page);
 state.session.archived=true;
 const extraProject='44444444-4444-4444-8444-444444444444';
 state.directory.projects.push({...state.directory.projects[0],id:extraProject,name:'Other project'});
 for(let i=1;i<=7;i++){
  state.directory.sessions.push({...state.session,title:'Archive '+i,id:'55555555-5555-4555-8555-55555555555'+i,
   nativeThreadId:'66666666-6666-4666-8666-66666666666'+i,projectId:i>1?extraProject:project,
   sourceArchived:i===2?true:undefined,updatedAt:'2026-10-0'+(8-i)+'T00:00:00Z'});
 }
 await page.addInitScript(()=>sessionStorage.setItem('butler:town-position',JSON.stringify({
  place:'archive',desk:false,overview:false,projectId:'',filesSession:'',sessionId:null})));
 await page.goto(origin+'/tests/fixtures/town-workspace.html');
 await page.locator('.archive-directory').waitFor();
 return state;
}

it('filters and restores selected archived chats, undoing only confirmed changes and never restoring a native archive',async()=>{
 const page=await browser.newPage({viewport:{width:1024,height:800}});
 try{
  const {actions,directory}=await archiveFixture(page);
  const list=page.getByRole('region',{name:'已归档会话'});
  await list.getByRole('searchbox').fill('Other project');
  expect(await list.getByText(title).count()).toBe(0);
  await list.getByRole('searchbox').fill('');
  await list.getByRole('combobox').selectOption(project);
  expect(await list.locator('.ax-open').count()).toBe(2);
  await list.getByRole('combobox').selectOption('');
  await list.getByRole('button',{name:'最近更新'}).click();
  expect(await list.locator('.ax-name').first().textContent()).toBe('Archive 7');
  await list.getByRole('button',{name:'最早更新'}).click();
  await list.getByRole('button',{name:'多选'}).click();
  await list.getByLabel('全选本页').check();
  expect(await list.getByLabel('选择「Archive 2」').isDisabled()).toBe(true);
  expect(await list.locator('.ax-pick input:checked').count()).toBe(5);
  await list.getByLabel('全选本页').uncheck();
  await list.getByLabel('选择「'+title+'」').check();
  await list.getByLabel('选择「Archive 1」').check();
  await list.getByRole('button',{name:'下一页'}).click();
  await list.getByLabel('选择「Archive 7」').check();
  const action=list.getByRole('button',{name:'恢复所选（3）'});
  await action.click();
  const dialog=page.getByRole('dialog',{name:'恢复 3 条会话？'});
  await dialog.getByText('会话将恢复到「Notes」、「Other project」。').waitFor();
  await dialog.getByRole('button',{name:'取消'}).click();
  expect(actions).toEqual([]);
  const calls:string[]=[];
  await page.route('**/api/workspace/sessions/*/archive',route=>{
   const request=route.request(),session=directory.sessions.find(s=>request.url().includes(s.id))!;
   const {archived}=request.postDataJSON();
   calls.push(session.title+':'+archived);
   if(session.title==='Archive 1')return route.fulfill({status:409,json:{error:'会话绑定已改变，请刷新列表后重试。'}});
   session.archived=archived;
   return route.fulfill({json:session});
  });
  await action.click();
  await dialog.getByRole('button',{name:'确认恢复'}).click();
  await page.getByText('已恢复 2 条会话').waitFor();
  await page.getByText('会话绑定已改变，请刷新列表后重试。').waitFor();
  await page.getByRole('button',{name:'撤销'}).click();
  await page.getByText('已撤销恢复').waitFor();
  expect(calls).toEqual([title+':false','Archive 1:false','Archive 7:false',title+':true','Archive 7:true']);
  expect(directory.sessions.every(s=>s.archived)).toBe(true);
 }finally{await page.close();}
},30000);

it('shows the archive list first on narrow screens and rejects a mismatched conversation preview',async()=>{
 const page=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true});
 try{
  await archiveFixture(page);
  const preview=page.locator('.ax-right'),list=page.locator('.ax-left');
  expect(await preview.isVisible()).toBe(false);
  await page.evaluate("import('/src/client/language.ts').then(module=>module.applyViewLanguage('en'))");
  await list.getByRole('searchbox',{name:'Search chats or projects'}).waitFor();
  expect(await list.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await list.getByText('Archive 2',{exact:true}).click();
  await preview.getByText('Preview unavailable. Open the full chat to view it.').waitFor();
  expect(await preview.getByRole('button',{name:'Unarchive session'}).isDisabled()).toBe(true);
  expect(await preview.getByText('Recorded reply').count()).toBe(0);
  expect(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await preview.getByRole('button',{name:'Back to list'}).click();
  await list.getByText(title).click();
  await preview.getByText('Recorded reply').waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('cloustra-town-back',{cancelable:true})));
  expect(await list.isVisible()).toBe(true);
 }finally{await page.close();}
},30000);

it('shows only approved thumbnails and inert reply formatting in the read-only archive preview',async()=>{
 const page=await browser.newPage({viewport:{width:1024,height:800}});
 try{
  const {session,actions}=await fixture(page);
  session.archived=true;
  const calls:string[]=[];
  await page.route('https://external.invalid/**',route=>{calls.push('external');return route.abort();});
  await page.route('**/api/session-images/**',route=>{
   const url=new URL(route.request().url());
   calls.push(url.pathname+url.search);
   return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
  });
  await page.route('**/api/workspace/sessions/*/sync?*',route=>route.fulfill({json:{type:'snapshot',cursor:'preview',detail:{
   workspace:{sessionId:id,projectId:project,source:'live'},session:{id:native,provider:'codex',title,updatedAt,archived:true},
   items:[
    {id:'ask',role:'user',text:'Show the route',timestamp:updatedAt},
    {id:'reply',role:'assistant',text:'**Day one** [Map](https://external.invalid/map) ![External](https://external.invalid/image)',timestamp:updatedAt,
     images:[{id:'unsafe',thumbnail:true,url:'https://external.invalid/cover'},{id:'cover',name:'Route',thumbnail:true,url:'/api/session-images/cover'}]},
    {id:'tool',role:'tool',text:'Tool output',timestamp:updatedAt},
   ],
  }}}));
  await page.addInitScript(()=>sessionStorage.setItem('butler:town-position',JSON.stringify({place:'archive',desk:false,overview:false,projectId:'',filesSession:'',sessionId:null})));
  await page.goto(origin+'/tests/fixtures/town-workspace.html');
  const preview=page.locator('.ax-chatbody');
  await preview.locator('strong').filter({hasText:'Day one'}).waitFor();
  await expect.poll(()=>preview.locator('img').evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(1);
  expect(await preview.locator('a,button,iframe').count()).toBe(0);
  expect(await preview.getByText('Tool output').count()).toBe(0);
  expect(calls).toEqual(['/api/session-images/cover?quality=thumbnail']);
  expect(actions).toEqual([]);
 }finally{await page.close();}
},20000);
