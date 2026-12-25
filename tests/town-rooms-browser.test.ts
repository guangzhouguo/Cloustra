import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {UNGROUPED_PROJECT_ID,type AppWorkspaceSession,type StoredWorkspaceProject} from '../src/shared/agent-workspace';
import {ensureRoomPositions,ROOM_STEP,syncRoomAnchors,type RoomAnchors,type RoomLayout} from '../src/shared/town-room-layout';
import {emptyTownLayout,type TownLayout} from '../src/shared/town-layout';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
function host(legacy=true){
 const layout=emptyTownLayout();
 // Saved buildings from earlier towns must keep their rooms and actions.
 if(legacy)layout.buildings=Object.fromEntries((['research','school','library','archive'] as const).map((kind,i)=>[kind,{name:['科研研究所','学校','图书馆','档案馆'][i],kind,x:195+350*(i%3),y:760+240*Math.floor(i/3)}]));
 return {coordinator:false,projects:[] as StoredWorkspaceProject[],directoryProjects:undefined as StoredWorkspaceProject[]|undefined,sessions:[] as AppWorkspaceSession[],layout,revision:0,rooms:{} as RoomLayout,anchors:{} as RoomAnchors,roomRevision:0,requests:[] as Array<{path:string;body:Record<string,unknown>}>,receipts:new Map<string,unknown>(),loseRoom:false,loseSession:false,failSession:false,hold:false,holdLayout:false,releaseLayout:()=>{},holdRooms:false,releaseRooms:()=>{},release:()=>{}};}
async function open(state=host(),width=1440,remote=false,projectRemoval=false){
 const page=await browser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(4000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname,body=request.method()==='POST'?request.postDataJSON():null;
  if(body)state.requests.push({path,body});
  if(path.startsWith('/api/mutation-receipts/'))return route.fulfill({json:state.receipts.get(path.split('/').at(-1)!)??{error:'missing'}});
  if(path==='/api/workspace/directory')return route.fulfill({json:{capabilities:{roomCoordinator:state.coordinator,projectRemoval,projectRename:projectRemoval},projects:state.directoryProjects??state.projects,sessions:state.sessions,sync:{available:true,note:''},observedAt:'now'}});
  if(path==='/api/workspace/town-room-layout'){
   if(!body&&state.holdRooms)await new Promise<void>(resolve=>{state.releaseRooms=resolve;});
   const ensured=ensureRoomPositions(state.rooms,state.projects,state.layout.assignments);if(JSON.stringify(ensured)!==JSON.stringify(state.rooms)){state.rooms=ensured;state.roomRevision++;}
   if(body){if(body.revision!==state.roomRevision)return route.fulfill({status:409,json:{error:'conflict'}});state.rooms=body.layout as RoomLayout;state.roomRevision++;}
   state.anchors=syncRoomAnchors(state.anchors,state.rooms,state.projects,state.layout.assignments);
   return route.fulfill({json:{layout:state.rooms,revision:state.roomRevision,anchors:state.anchors}});
  }
  if(path==='/api/workspace/town-layout'){
   if(!body&&state.holdLayout)await new Promise<void>(resolve=>{state.releaseLayout=resolve;});
   if(body){if(body.revision!==state.revision)return route.fulfill({status:409,json:{error:'conflict'}});state.layout=body.layout as TownLayout;state.revision++;const next=ensureRoomPositions(state.rooms,state.projects,state.layout.assignments);if(JSON.stringify(next)!==JSON.stringify(state.rooms)){state.rooms=next;state.roomRevision++;}}
   return route.fulfill({json:{layout:state.layout,revision:state.revision}});
  }
  if(path==='/api/workspace/projects'&&body){
   const project={id:crypto.randomUUID(),name:String(body.name),roots:[String(body.path).replace('~','/fixture')],nativeProjectId:null};state.projects.push(project);
   if(state.loseRoom){state.receipts.set(request.headers()['x-butler-request-id'],project);return route.abort('failed');}return route.fulfill({json:project});
  }
  if(path.match(/^\/api\/workspace\/projects\/[^/]+\/main$/)&&body){
   const project=state.projects.find(p=>p.id===path.split('/')[4])!;let session=state.sessions.find(s=>s.projectId===project.id&&s.agent==='deepseek');
   if(!session){session={id:crypto.randomUUID(),projectId:project.id,title:'房间主会话',cwd:project.roots[0],nativeThreadId:null,agent:'deepseek',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null};state.sessions.push(session);}return route.fulfill({json:session});
  }
  if(path==='/api/workspace/sessions'&&body){
   if(state.hold)await new Promise<void>(resolve=>{state.release=resolve;});
   if(state.failSession)return route.fulfill({status:503,json:{error:'主机暂未就绪'}});
   const project=state.projects.find(p=>p.id===body.projectId)!;
   const session:AppWorkspaceSession={id:crypto.randomUUID(),projectId:project.id,title:String(body.title),cwd:project.roots[0],nativeThreadId:null,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null};state.sessions.push(session);
   const result={session,connected:false,note:'Agent 暂未连接'};if(state.loseSession){state.receipts.set(request.headers()['x-butler-request-id'],result);return route.abort('failed');}return route.fulfill({json:result});
  }
  return route.fulfill({status:404,json:{error:'unhandled'}});
 });
 // The initial Vite compilation can take longer than a normal control interaction.
 await page.goto(origin+'/tests/fixtures/town-workspace.html'+(remote?'?remote=1':''),{waitUntil:'domcontentloaded',timeout:15000});
 await page.getByRole('main',{name:'云舱城镇'}).waitFor();return {page,state,errors};
}
async function roomMenu(page:Page){await page.getByRole('button',{name:'房间会话列表',exact:true}).click();return page.getByRole('dialog',{name:'房间目录',exact:true});}
async function selectedRoomSession(page:Page,id:string){await expect.poll(()=>page.locator('.town-room-detail .office-session-window:not([hidden])').getAttribute('data-session-id')).toBe(id);}
async function room(page:Page,name:string){
 await page.getByRole('button',{name:'新建主题房间',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建主题房间',exact:true});await dialog.getByLabel('房间名称',{exact:true}).fill(name);await dialog.getByRole('button',{name:'创建房间',exact:true}).click();await page.getByRole('region',{name:'房间会话 '+name,exact:true}).waitFor();
}
it('keeps a renamed room across reload and refuses to overwrite it from an older editor',async()=>{
 const state=host(),id=crypto.randomUUID(),room={id,name:'初始主题',roots:['/fixture/original'],nativeProjectId:null};
 state.projects.push(room);
 state.sessions.push({id:crypto.randomUUID(),projectId:id,title:'原讨论',cwd:room.roots[0],nativeThreadId:null,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null});
 const first=await open(state,1440,false,true),second=await open(state,390,true,true);
 const edits:unknown[]=[];
 const edit=async(page:Page)=>{
  await page.route('**/api/workspace/projects/'+id+'/rename',route=>{
   const body=route.request().postDataJSON();
   edits.push(body);
   if(body.expectedName!==room.name)return route.fulfill({status:409,json:{error:'房间名称已变化，请刷新后重试。'}});
   room.name=body.name;
   return route.fulfill({json:{projectId:id,name:room.name}});
  });
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('进入 AI中心').click();
  await button('管理房间 初始主题').click();
  await button('重命名房间 初始主题').click();
  const input=page.getByRole('textbox',{name:'房间名称',exact:true}),save=button('保存名称');
  expect(await input.inputValue()).toBe('初始主题');
  expect(await save.isDisabled()).toBe(true);
  await input.fill('  ');
  expect(await save.isDisabled()).toBe(true);
  return {input,save,button};
 };
 try{
  const desktop=await edit(first.page),mobile=await edit(second.page);
  await desktop.input.fill('  新主题  ');
  await desktop.input.press('Enter');
  await desktop.button('进入房间 新主题').waitFor();
  await mobile.input.fill('另一名称');
  await mobile.save.click();
  await second.page.getByRole('alert').filter({hasText:'房间名称已变化'}).waitFor();
  expect(await mobile.input.inputValue()).toBe('另一名称');
  expect(await mobile.save.isDisabled()).toBe(true);
  await mobile.button('取消').click();
  await mobile.button('进入房间 新主题').waitFor();
  await first.page.reload();
  await desktop.button('进入房间 新主题').waitFor();
  expect(edits).toEqual([{name:'新主题',expectedName:'初始主题'},{name:'另一名称',expectedName:'初始主题'}]);
  expect(state.requests.filter(r=>r.path.endsWith('/projects')||r.path.endsWith('/sessions'))).toEqual([]);
  await desktop.button('进入房间 新主题').click();
  await selectedRoomSession(first.page,state.sessions[0].id);
  expect([...first.errors,...second.errors]).toEqual([]);
 }finally{await first.page.close();await second.page.close();}
},30000);

it('removes the selected room once, checks a lost receipt and undoes the removal in the same building',async()=>{
 const state=host(),id=crypto.randomUUID(),project={id,name:'研究计划',roots:['/fixture'],nativeProjectId:null};
 state.projects.push(project,{id:crypto.randomUUID(),name:'另一个项目',roots:[],nativeProjectId:null});
 state.sessions.push({id:crypto.randomUUID(),projectId:id,title:'保留讨论',cwd:'/fixture',nativeThreadId:null,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null});
 const {page,errors}=await open(state,1440,true,true);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 const writes:string[]=[];
 await page.route('**/api/workspace/projects/*/{remove,restore}',route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  writes.push(path);
  if(path.endsWith('/remove')){
   state.projects[0]={id:UNGROUPED_PROJECT_ID,name:'未分组',systemGroup:'ungrouped',roots:[],nativeProjectId:null};
   state.sessions[0].projectId=UNGROUPED_PROJECT_ID;
   state.receipts.set(request.headers()['x-butler-request-id'],{projectId:id,removed:true,preservedSessions:1});
   return route.abort('failed');
  }
  state.projects[0]=project;
  state.sessions[0].projectId=id;
  return route.fulfill({json:{projectId:id,removed:false,preservedSessions:1}});
 });
 try{
  await button('进入 AI中心').click();
  await button('管理房间 研究计划').click();
  await button('移除房间 研究计划').click();
  const dialog=page.getByRole('dialog',{name:'移除房间「研究计划」？'});
  expect(await dialog.innerText()).toContain('磁盘文件全部保留');
  expect(await dialog.innerText()).toContain('未分组');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  expect(writes).toEqual([]);
  await button('管理房间 研究计划').click();
  await button('移除房间 研究计划').click();
  await dialog.getByRole('button',{name:'移除房间，保留会话'}).click();
  await button('刷新结果').click();
  await button('进入房间 研究计划').waitFor({state:'hidden'});
  await page.getByText('已移除「研究计划」，1 条会话保留在未分组。',{exact:true}).waitFor();
  expect(await button('管理房间 未分组').count()).toBe(0);
  await page.reload();
  await button('进入 AI中心').click();
  await button('撤销移除').click();
  await button('进入房间 研究计划').waitFor();
  await button('撤销移除').waitFor({state:'hidden'});
  expect(writes).toEqual([`/api/workspace/projects/${id}/remove`,`/api/workspace/projects/${id}/restore`]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);
it('keeps offline, unsupported and shared rooms safe and only accepts the selected project receipt',async()=>{
 const state=host(),id=crypto.randomUUID();
 state.projects.push({id,name:'私有项目',roots:[],nativeProjectId:null},{id:crypto.randomUUID(),name:'协作项目',roots:[],nativeProjectId:null,collaboration:true});
 for(const supported of [false,true]){
  const {page}=await open(state,390,false,supported);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  let writes=0;
  await page.route('**/api/workspace/projects/*/remove',route=>++writes===1
   ?route.fulfill({status:403,json:{error:'无权移除'}})
   :route.fulfill({json:{projectId:state.projects[1].id,removed:true,preservedSessions:1}}));
  try{
   await button('进入 AI中心').click();
   await button('管理房间 私有项目').waitFor();
   expect(await button('管理房间 协作项目').count()).toBe(0);
   if(supported)await button('测试连接').click();
   await button('管理房间 私有项目').click();
   await button('重命名房间 私有项目').click();
   expect(await button('保存名称').isDisabled()).toBe(true);
   expect(await page.getByRole('dialog').innerText()).toContain(supported?'连接主机后可操作':'请升级主机上的云舱');
   await button('取消').click();
   await button('管理房间 私有项目').click();
   await button('移除房间 私有项目').click();
   const dialog=page.getByRole('dialog',{name:'移除房间「私有项目」？'});
   expect(await dialog.innerText()).toContain(supported?'连接主机后可操作':'请升级电脑上的云舱');
   const confirm=button('移除房间，保留会话');
   expect(await confirm.isDisabled()).toBe(true);
   await dialog.getByRole('button',{name:'取消'}).click();
   expect(writes).toBe(0);
   if(!supported)continue;
   await button('测试连接').click();
   await button('管理房间 私有项目').click();
   await button('移除房间 私有项目').click();
   await confirm.click();
   await dialog.getByRole('alert').waitFor();
   await confirm.click();
   await dialog.getByText('项目操作回执不完整。').waitFor();
   await dialog.getByRole('button',{name:'取消'}).click();
   expect(await button('进入房间 私有项目').isVisible()).toBe(true);
   expect(await button('撤销移除').count()).toBe(0);
   expect(writes).toBe(2);
  }finally{await page.close();}
 }
},25000);
it('switches projects from the full room heading and keeps building navigation in the dropdown',async()=>{
 const state=host();
 for(const name of ['云舱','文献查阅']){
  const id=crypto.randomUUID();
  state.projects.push({id,name,roots:[],nativeProjectId:null});
  state.sessions.push({id:crypto.randomUUID(),projectId:id,title:name+'主会话',cwd:'/fixture',nativeThreadId:null,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null});
 }
 state.layout.assignments[state.projects[1].id]='research';
 const {page,errors}=await open(state);
 try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  await page.getByRole('button',{name:'进入房间 云舱',exact:true}).click();
  const side=page.getByRole('complementary',{name:'房间会话'}),heading=side.getByRole('heading',{name:'云舱',exact:true});
  const menu=side.getByRole('group',{name:'切换项目'}),trigger=heading.getByRole('button');
  expect(await trigger.count()).toBe(1);
  await heading.click({position:{x:18,y:20}});
  expect(await menu.getByRole('button',{name:'云舱',exact:true}).getAttribute('aria-current')).toBe('true');
  await page.keyboard.press('Escape');
  expect(await menu.isVisible()).toBe(false);
  expect(await trigger.evaluate(node=>node===document.activeElement)).toBe(true);
  await side.getByRole('searchbox').fill('云舱');
  await trigger.locator('svg').click();
  await menu.getByRole('button',{name:'文献查阅',exact:true}).click();
  await selectedRoomSession(page,state.sessions[1].id);
  expect(await side.getByRole('searchbox').inputValue()).toBe('');
  await side.getByRole('button',{name:'切换项目 · 文献查阅'}).click();
  await menu.getByRole('button',{name:'返回科研研究所',exact:true}).click();
  await page.getByRole('button',{name:'进入房间 文献查阅',exact:true}).waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);
it('recovers its own lost room response into the original building, without re-creating it',async()=>{
 const {page,state}=await open(host(),390,true);try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await page.getByRole('button',{name:'新建主题房间',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建主题房间',exact:true});
  await dialog.getByLabel('房间名称',{exact:true}).fill('网络恢复课题');state.loseRoom=true;await dialog.getByRole('button',{name:'创建房间',exact:true}).click();await dialog.getByRole('button',{name:'核对原操作',exact:true}).click();
  await page.getByRole('heading',{name:'网络恢复课题',exact:true}).waitFor();await expect.poll(()=>state.layout.assignments[state.projects[0].id]).toBe('research');expect(state.projects).toHaveLength(1);expect(state.requests.filter(r=>r.path.endsWith('/projects'))).toHaveLength(1);
 }finally{await page.close();}
},20000);
it('does not classify a different pending creation into the current form building',async()=>{
 const {page,state}=await open(host(),390,true);try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await page.getByRole('button',{name:'新建主题房间',exact:true}).click();let dialog=page.getByRole('dialog',{name:'新建主题房间',exact:true});
  await dialog.getByLabel('房间名称',{exact:true}).fill('原创建');state.loseRoom=true;await dialog.getByRole('button',{name:'创建房间',exact:true}).click();await dialog.getByRole('button',{name:'核对原操作',exact:true}).waitFor();await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'城镇总览',exact:true}).click();await page.getByRole('button',{name:'进入 学校',exact:true}).click();await page.getByRole('button',{name:'新建主题房间',exact:true}).click();dialog=page.getByRole('dialog',{name:'新建主题房间',exact:true});
  await dialog.getByLabel('房间名称',{exact:true}).fill('另一个创建');await dialog.getByRole('button',{name:'创建房间',exact:true}).click();await dialog.getByRole('button',{name:'核对原操作',exact:true}).click();await dialog.getByRole('button',{name:'完成',exact:true}).waitFor();
  expect(state.projects).toHaveLength(1);expect(state.layout.assignments[state.projects[0].id]).not.toBe('school');expect(state.requests.filter(r=>r.path.endsWith('/projects'))).toHaveLength(1);
 }finally{await page.close();}
},20000);
it('creates independent rooms in every building and restores their host classification on another device',async()=>{
 const {page,state,errors}=await open();try{
  for(const [building,key] of [['AI中心','office'],['科研研究所','research'],['学校','school'],['图书馆','library'],['档案馆','archive']]){
   await page.getByRole('button',{name:`进入 ${building}`,exact:true}).click();
   if(key==='archive'){
    await page.getByRole('button',{name:'馆内项目',exact:true}).click();
    expect(await page.locator('.archive-directory').count()).toBe(0);
   }
   await page.locator('.office-room-directory').waitFor();
   expect(await page.locator('.town-topbar').count()).toBe(0);
   await room(page,building+'房间');const id=state.projects.at(-1)!.id;
   await expect.poll(()=>state.layout.assignments[id]).toBe(key);await page.getByRole('button',{name:'返回房间目录',exact:true}).click();await page.getByRole('button',{name:`进入房间 ${building}房间`,exact:true}).waitFor();
   if(key==='archive'){
    await page.getByRole('button',{name:'返回档案馆',exact:true}).click();
    await page.getByRole('button',{name:'馆内项目',exact:true}).waitFor();
   }
   await page.getByRole('button',{name:'城镇总览',exact:true}).click();
  }
  expect(state.projects).toHaveLength(5);expect(state.sessions).toHaveLength(0);expect(errors).toEqual([]);
  const other=await open(state,390);try{await other.page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await other.page.getByRole('button',{name:'进入房间 科研研究所房间',exact:true}).click();await other.page.getByRole('heading',{name:'科研研究所房间',exact:true}).waitFor();expect(await other.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}finally{await other.page.close();}
 }finally{await page.close();}
},30000);
it('creates a session inside its room once, preserves failed input and opens the exact pending Agent session',async()=>{
 const {page,state}=await open();try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await room(page,'论文研究');const project=state.projects[0];
  await page.getByRole('button',{name:'新建会话',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建会话',exact:true});await dialog.getByLabel('会话名称',{exact:true}).fill('文献整理');state.failSession=true;
  await dialog.getByRole('button',{name:'创建会话',exact:true}).click();await dialog.getByText('主机暂未就绪',{exact:false}).waitFor();expect(await dialog.getByLabel('会话名称',{exact:true}).inputValue()).toBe('文献整理');
  state.failSession=false;state.hold=true;await dialog.getByRole('button',{name:'创建会话',exact:true}).dblclick();await expect.poll(()=>state.requests.filter(r=>r.path.endsWith('/sessions')).length).toBe(2);state.release();
  await expect.poll(()=>state.sessions.length).toBe(1);await selectedRoomSession(page,state.sessions[0].id);expect(await page.locator('output').textContent()).toBe('');
  expect(state.sessions[0]).toMatchObject({projectId:project.id,title:'文献整理',nativeThreadId:null});
  const creates=state.requests.filter(r=>r.path.endsWith('/sessions'));expect(creates[0].body.requestId).toBe(creates[1].body.requestId);
  await (await roomMenu(page)).getByRole('button',{name:'查看 文献整理',exact:true}).waitFor();await page.screenshot({path:'.local/town-rooms-check/room-desktop.png',fullPage:true});
 }finally{state.release();await page.close();}
},30000);
it('creates multiple named rooms on phones with reachable forms and opens existing room sessions without cloning',async()=>{
 const {page,state,errors}=await open(host(),390);try{
  await page.getByRole('button',{name:'进入 学校',exact:true}).click();await room(page,'课程与资料'.repeat(10));await page.getByRole('button',{name:'返回房间目录',exact:true}).click();await room(page,'英语学习');
  await page.getByRole('button',{name:'新建会话',exact:true}).click();const dialog=page.getByRole('dialog',{name:'新建会话',exact:true});await dialog.getByLabel('会话名称',{exact:true}).fill('练习');await dialog.getByRole('button',{name:'创建会话',exact:true}).click();await selectedRoomSession(page,state.sessions[0].id);
  const creates=state.requests.filter(r=>r.path.endsWith('/sessions')).length;await (await roomMenu(page)).getByRole('button',{name:'查看 练习',exact:true}).click();expect(state.requests.filter(r=>r.path.endsWith('/sessions'))).toHaveLength(creates);expect(state.projects).toHaveLength(2);expect(state.sessions).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);await page.screenshot({path:'.local/town-rooms-check/room-phone.png',fullPage:true});
 }finally{await page.close();}
},30000);

it('opens the exact recovered session and keeps a late hidden creation from stealing navigation',async()=>{
 const {page,state}=await open(host(),390,true);try{
  await page.getByRole('button',{name:'进入 学校',exact:true}).click();await room(page,'持续学习');
  await page.getByRole('button',{name:'新建会话',exact:true}).click();let dialog=page.getByRole('dialog',{name:'新建会话',exact:true});await dialog.getByLabel('会话名称',{exact:true}).fill('恢复会话');state.loseSession=true;
  await dialog.getByRole('button',{name:'创建会话',exact:true}).click();await dialog.getByRole('button',{name:'核对原操作',exact:true}).click();await selectedRoomSession(page,state.sessions[0].id);expect(await page.locator('output').textContent()).toBe('');expect(state.sessions).toHaveLength(1);
  const opened=state.sessions[0].id;state.loseSession=false;state.hold=true;await roomMenu(page);
  await page.getByRole('button',{name:'新建会话',exact:true}).click();dialog=page.getByRole('dialog',{name:'新建会话',exact:true});await dialog.getByLabel('会话名称',{exact:true}).fill('稍后创建');await dialog.getByRole('button',{name:'创建会话',exact:true}).click();
  await expect.poll(()=>state.requests.filter(r=>r.path.endsWith('/sessions')).length).toBe(2);
  // The fixture models the parent application hiding Town while the mutation is in flight.
  await page.getByRole('button',{name:'测试切换',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());state.release();await expect.poll(()=>state.sessions.length).toBe(2);
  await page.getByRole('button',{name:'测试切换',exact:true}).click();await selectedRoomSession(page,opened);await (await roomMenu(page)).getByRole('button',{name:'查看 稍后创建',exact:true}).waitFor();expect(await page.locator('output').textContent()).toBe('');expect(state.requests.filter(r=>r.path.endsWith('/sessions'))).toHaveLength(2);
 }finally{state.release();await page.close();}
},20000);

it('drags rooms once, restores placements on another device and inserts the newest room above them',async()=>{
 const {page,state}=await open();try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await room(page,'量子研究');await page.getByRole('button',{name:'返回房间目录',exact:true}).click();await room(page,'文献阅读');await page.getByRole('button',{name:'返回房间目录',exact:true}).click();
  const id=state.projects[0].id;await expect.poll(()=>state.rooms[id]?.building,{timeout:5000}).toBe('research');const before={...state.rooms[id]};
  const handle=page.getByRole('button',{name:'移动房间 量子研究',exact:true});await expect.poll(()=>handle.isDisabled(),{timeout:5000}).toBe(false);await handle.scrollIntoViewIfNeeded();const box=(await handle.boundingBox())!;
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+80,box.y+box.height/2+90,{steps:8});await page.mouse.up();
  await expect.poll(()=>state.rooms[id].y,{timeout:5000}).toBeGreaterThan(before.y);
  const dropped=(await handle.boundingBox())!;
  expect(dropped.y-box.y).toBe(90);expect(dropped.x-box.x).toBe(80);
  const moved={...state.rooms[id]};
  await room(page,'新课题');await page.getByRole('button',{name:'返回房间目录',exact:true}).click();const newest=state.projects.at(-1)!.id;await expect.poll(()=>state.rooms[newest]?.building,{timeout:5000}).toBe('research');expect(state.rooms[newest].y).toBeLessThan(Math.min(...state.projects.slice(0,-1).map(p=>state.rooms[p.id].y)));expect(state.rooms[id]).toEqual(moved);
  const other=await open(state,390);try{await other.page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await other.page.getByRole('button',{name:'进入房间 量子研究',exact:true}).waitFor();await expect.poll(()=>other.page.locator(`[data-room-id="${id}"]`).getAttribute('data-world-y'),{timeout:5000}).toBe(String(moved.y));await other.page.screenshot({path:'.local/town-rooms-check/helix-phone.png',fullPage:true});}finally{await other.page.close();}
  await page.screenshot({path:'.local/town-rooms-check/helix-desktop.png',fullPage:true});
 }finally{await page.close();}
},30000);
it('keeps an active drag stable across polling, cancels with Escape and supports keyboard movement',async()=>{
 const {page,state}=await open();try{
  await page.getByRole('button',{name:'进入 学校',exact:true}).click();await room(page,'学习计划');await page.getByRole('button',{name:'返回房间目录',exact:true}).click();const id=state.projects[0].id;await expect.poll(()=>state.rooms[id]?.building,{timeout:5000}).toBe('school');const before={...state.rooms[id]};
  const handle=page.getByRole('button',{name:'移动房间 学习计划',exact:true});await expect.poll(()=>handle.isDisabled(),{timeout:5000}).toBe(false);const box=(await handle.boundingBox())!;await page.mouse.move(box.x+10,box.y+10);await page.mouse.down();await page.mouse.move(box.x+90,box.y+110,{steps:4});
  const moving=await page.locator(`[data-room-id="${id}"]`).boundingBox();await page.waitForTimeout(2800);expect((await page.locator(`[data-room-id="${id}"]`).boundingBox())!.y).toBe(moving!.y);
  await page.keyboard.press('Escape');await page.mouse.up();expect(state.rooms[id]).toEqual(before);
  await handle.focus();await page.keyboard.press('ArrowDown');await expect.poll(()=>state.rooms[id].y).toBeGreaterThan(before.y);
  expect((await handle.boundingBox())!.y).toBe(box.y+16);
  await page.getByRole('button',{name:'进入房间 学习计划',exact:true}).click();await page.getByRole('heading',{name:'学习计划',exact:true}).waitFor();
 }finally{await page.close();}
},20000);
it('keeps the room map in the outer scrolling flow and exposes touch handles on a narrow screen',async()=>{
 const state=host();for(let i=0;i<14;i++)state.projects.push({id:crypto.randomUUID(),name:i===0?'很长的房间名称'.repeat(6):`课题 ${i}`,roots:[],nativeProjectId:null});
 const {page,errors}=await open(state,390);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.locator('.town-room-map').waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await page.locator('.town-room-map').evaluate(el=>getComputedStyle(el).overflowY)).toBe('visible');
  expect(await page.locator('.town-room-drag').first().evaluate(el=>getComputedStyle(el).touchAction)).toBe('none');
  expect(await page.locator('.town-room-open').first().evaluate(el=>getComputedStyle(el).touchAction)).not.toBe('none');
  await page.mouse.move(195,650);await page.mouse.wheel(0,500);await expect.poll(()=>page.evaluate(()=>(document.querySelector('.town-workspace')?.scrollTop??0)+(document.scrollingElement?.scrollTop??0))).toBeGreaterThan(0);expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('waits for building assignments before initializing geometry on a fresh device',async()=>{
 const state=host(),id=crypto.randomUUID();state.projects.push({id,name:'已有课题',roots:[],nativeProjectId:null});state.layout.assignments[id]='research';state.rooms[id]={building:'research',x:.42,y:-900};state.holdLayout=true;
 const {page}=await open(state);try{await page.waitForTimeout(700);expect(state.rooms[id]).toEqual({building:'research',x:.42,y:-900});state.holdLayout=false;state.releaseLayout();await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await page.getByRole('button',{name:'进入房间 已有课题',exact:true}).waitFor();await page.waitForTimeout(300);expect(state.rooms[id]).toEqual({building:'research',x:.42,y:-900});}finally{state.holdLayout=false;state.releaseLayout();await page.close();}
},15000);

it('does not edit provisional geometry before the initial response or rewrite geometry from stale assignment polls',async()=>{
 const state=host(),a=crypto.randomUUID(),b=crypto.randomUUID();state.projects.push({id:a,name:'A',roots:[],nativeProjectId:null},{id:b,name:'B',roots:[],nativeProjectId:null});state.rooms={[a]:{building:'office',x:.4,y:0},[b]:{building:'office',x:.8,y:-700}};state.holdRooms=true;
 const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();const handle=page.getByRole('button',{name:'移动房间 A',exact:true});await handle.waitFor();expect(await handle.isDisabled()).toBe(true);
  state.holdRooms=false;state.releaseRooms();await expect.poll(()=>handle.isDisabled()).toBe(false);expect(state.rooms[b].y).toBe(-700);
  state.holdLayout=true;state.layout.assignments[a]='research';state.rooms[a]={building:'research',x:.37,y:-920};state.roomRevision++;
  await page.waitForTimeout(3100);expect(state.rooms[a]).toEqual({building:'research',x:.37,y:-920});state.holdLayout=false;state.releaseLayout();
 }finally{state.holdLayout=false;state.holdRooms=false;state.releaseLayout();state.releaseRooms();await page.close();}
},15000);
it.each([-9000,9000])('ignores removed rooms and the obsolete origin when the surviving room is at %s',async(y)=>{
 const state=host(),id=crypto.randomUUID(),removed=crypto.randomUUID();state.projects.push({id,name:'仍然存在',roots:[],nativeProjectId:null});state.rooms={[id]:{building:'office',x:.5,y},[removed]:{building:'office',x:.5,y:-9000}};
 const {page}=await open(state,390);try{await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 仍然存在',exact:true}).waitFor();expect((await page.locator('.town-room-map').boundingBox())!.height).toBeLessThan(500);await page.getByRole('searchbox',{name:'搜索主题房间',exact:true}).fill('没有这个');await page.getByText('没有匹配的主题房间。',{exact:true}).waitFor();expect(await page.locator('.town-room-map').count()).toBe(0);}finally{await page.close();}
},15000);
it('moves a room with touch while swipes outside the handle scroll the page',async()=>{
 const state=host();for(let i=0;i<14;i++)state.projects.push({id:crypto.randomUUID(),name:`触摸房间 ${i}`,roots:[],nativeProjectId:null});
 const {page}=await open(state,390);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();const id=state.projects.at(-1)!.id,handle=page.getByRole('button',{name:'移动房间 触摸房间 13',exact:true});await expect.poll(()=>handle.isDisabled(),{timeout:5000}).toBe(false);await handle.scrollIntoViewIfNeeded();
  const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  const swipe=async(x:number,y:number,dx:number,dy:number)=>{await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});for(let i=1;i<=6;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/6,y:y+dy*i/6,id:1}]});await page.waitForTimeout(20);}await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
  const box=(await handle.boundingBox())!,before=state.rooms[id].y;await swipe(box.x+box.width/2,box.y+box.height/2,25,70);await expect.poll(()=>state.rooms[id].y,{timeout:5000}).toBe(before+ROOM_STEP);expect(state.rooms[state.projects.at(-2)!.id].y).toBe(before);
  const scroll=()=>page.evaluate(()=>(document.querySelector('.town-workspace')?.scrollTop??0)+(document.scrollingElement?.scrollTop??0)),start=await scroll();await swipe(195,750,0,-180);await expect.poll(scroll).toBeGreaterThan(start);
 }finally{await page.close();}
},15000);

it('keeps editing an already loaded room while disconnected and uploads its move after reconnect',async()=>{
 const state=host(),id=crypto.randomUUID();state.projects.push({id,name:'离线房间',roots:[],nativeProjectId:null});const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();const handle=page.getByRole('button',{name:'移动房间 离线房间',exact:true});await expect.poll(()=>handle.isDisabled(),{timeout:5000}).toBe(false);const before=state.rooms[id].y;
  await page.getByRole('button',{name:'测试连接',exact:true}).click();expect(await handle.isDisabled()).toBe(false);await handle.focus();await page.keyboard.press('ArrowDown');const moved=Number(await page.locator(`[data-room-id="${id}"]`).getAttribute('data-world-y'));
  expect(moved).toBeGreaterThan(before);expect(state.rooms[id].y).toBe(before);
  await page.getByRole('button',{name:'测试连接',exact:true}).click();await expect.poll(()=>state.rooms[id].y,{timeout:5000}).toBe(moved);
 }finally{await page.close();}
},15000);
it('keeps the top room visually where it was dropped after release and on a second device',async()=>{
 const state=host(),id=crypto.randomUUID();state.projects.push({id,name:'顶部房间',roots:[],nativeProjectId:null});const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();const handle=page.getByRole('button',{name:'移动房间 顶部房间',exact:true});await expect.poll(()=>handle.isDisabled(),{timeout:5000}).toBe(false);const node=page.locator(`[data-room-id="${id}"]`),start=(await node.boundingBox())!;const h=(await handle.boundingBox())!;
  const x=h.x+h.width/2,y=h.y+h.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y+80,{steps:8});await page.mouse.up();await expect.poll(async()=>(await node.boundingBox())!.y).toBe(start.y+80);await expect.poll(()=>state.rooms[id].y,{timeout:5000}).toBeGreaterThan(0);
  const expected=Math.round(start.y+80-(await page.locator('.town-room-map').boundingBox())!.y);
  const other=await open(state);try{await other.page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await expect.poll(async()=>{const n=await other.page.locator(`[data-room-id="${id}"]`).boundingBox(),map=await other.page.locator('.town-room-map').boundingBox();return n&&map?Math.round(n.y-map.y):0;},{timeout:5000}).toBe(expected);}finally{await other.page.close();}
  await page.getByRole('button',{name:'恢复双螺旋排列',exact:true}).click();await expect.poll(()=>state.rooms[id].y,{timeout:5000}).toBe(0);
 }finally{await page.close();}
},15000);

it('keeps the host origin when the room layout arrives before the room directory',async()=>{
 const state=host(),a=crypto.randomUUID(),b=crypto.randomUUID();state.projects.push({id:a,name:'已移动房间',roots:[],nativeProjectId:null});state.rooms[a]={building:'office',x:.5,y:80};state.anchors.office={y:0,members:[a]};const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();const node=page.locator(`[data-room-id="${a}"]`),relative=async()=>{const n=await node.boundingBox(),map=await page.locator('.town-room-map').boundingBox();return n&&map?Math.round(n.y-map.y):0;};await expect.poll(relative).toBeGreaterThan(18);const original=await relative();
  state.directoryProjects=[...state.projects];state.projects.push({id:b,name:'新房间',roots:[],nativeProjectId:null});state.rooms[b]={building:'office',x:.3,y:-104};state.roomRevision++;
  await expect.poll(relative,{timeout:6000}).toBeGreaterThan(original);expect(await page.getByRole('button',{name:'进入房间 新房间',exact:true}).count()).toBe(0);
 }finally{await page.close();}
},15000);

it('keeps the decorative trail bounded when rooms are placed far apart',async()=>{
 const state=host(),a=crypto.randomUUID(),b=crypto.randomUUID();state.projects.push({id:a,name:'上方',roots:[],nativeProjectId:null},{id:b,name:'远处',roots:[],nativeProjectId:null});state.rooms={[a]:{building:'office',x:.2,y:0},[b]:{building:'office',x:.8,y:1000000}};const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByRole('button',{name:'进入房间 上方',exact:true}).waitFor();const bytes=await page.locator('.town-room-trails').evaluate(el=>el.innerHTML.length);expect(bytes).toBeLessThan(10000);await page.getByRole('button',{name:'进入房间 上方',exact:true}).click();await page.getByRole('heading',{name:'上方',exact:true}).waitFor();
 }finally{await page.close();}
},15000);

it('keeps a newly created room below the toolbar while its geometry response is delayed',async()=>{
 const state=host(),id=crypto.randomUUID();state.projects.push({id,name:'原房间',roots:[],nativeProjectId:null});const {page}=await open(state);try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'移动房间 原房间',exact:true}).isDisabled()).toBe(false);state.holdRooms=true;
  await room(page,'顶部新房间');await page.getByRole('button',{name:'返回房间目录',exact:true}).click();const newId=state.projects.at(-1)!.id;await page.getByRole('button',{name:'进入房间 顶部新房间',exact:true}).waitFor();const node=(await page.locator(`[data-room-id="${newId}"]`).boundingBox())!,map=(await page.locator('.town-room-map').boundingBox())!;expect(Math.round(node.y-map.y)).toBeGreaterThanOrEqual(18);
 }finally{state.holdRooms=false;state.releaseRooms();await page.close();}
},15000);

it('creates and renames buildings, moves them once and restores their independent rooms on another device',async()=>{
 const {page,state}=await open();try{
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await page.getByRole('button',{name:'新建建筑'}).click();
  const dialog=page.getByRole('dialog',{name:'新建建筑',exact:true});
  await dialog.getByLabel('建筑名称',{exact:true}).fill('设计工坊');
  await dialog.getByLabel('建筑样式',{exact:true}).selectOption('research');
  await button('创建建筑').click();
  await button('进入 设计工坊').waitFor();
  await expect.poll(()=>Object.values(state.layout.buildings??{}).some(b=>b.name==='设计工坊')).toBe(true);
  const id=Object.keys(state.layout.buildings!).find(id=>state.layout.buildings![id].name==='设计工坊')!,original=state.layout.buildings![id];
  expect(await button('修改建筑名称 设计工坊').count()).toBe(0);
  await button('编辑建筑').click();
  const label=button('修改建筑名称 设计工坊'),name=page.getByRole('textbox',{name:'建筑名称',exact:true});
  await label.click();
  expect(await name.inputValue()).toBe('设计工坊');
  expect(await page.getByRole('dialog').count()).toBe(0);
  await name.fill('放弃改名');await name.press('Escape');
  await name.waitFor({state:'hidden'});
  await label.click();
  expect(await name.inputValue()).toBe('设计工坊');
  await name.fill('灵感研究室');await name.press('Enter');
  await expect.poll(()=>state.layout.buildings![id]).toEqual({...original,name:'灵感研究室'});
  const handle=button('移动建筑 灵感研究室');
  await handle.scrollIntoViewIfNeeded();
  const box=(await handle.boundingBox())!,cx=box.x+box.width/2,cy=box.y+box.height/2,revision=state.revision;
  await page.mouse.move(cx,cy);await page.mouse.down();
  await page.mouse.move(cx+55,cy+40,{steps:6});await page.mouse.up();
  await expect.poll(()=>state.layout.buildings![id].x).toBeGreaterThan(original.x);
  const moved=state.layout.buildings![id];
  expect(moved.y).toBeGreaterThan(original.y);
  expect(state.revision).toBe(revision+1);
  await button('完成编辑').click();await button('进入 灵感研究室').click();
  await room(page,'产品探索');
  await expect.poll(()=>state.layout.assignments[state.projects[0].id]).toBe(id);
  const other=await open(state,390);try{
   const action=(name:string)=>other.page.getByRole('button',{name,exact:true});
   await action('编辑建筑').click();
   const sign=action('修改建筑名称 灵感研究室'),input=other.page.getByRole('textbox',{name:'建筑名称',exact:true});
   await sign.click();await input.fill('   ');await input.blur();
   await input.waitFor({state:'hidden'});await sign.click();
   expect(await input.inputValue()).toBe('灵感研究室');
   await input.fill('设计研究室');await action('完成编辑').click();
   await expect.poll(()=>state.layout.buildings![id]).toEqual({...moved,name:'设计研究室'});
   expect(state.layout.assignments[state.projects[0].id]).toBe(id);
   await action('进入 设计研究室').click();
   await action('进入房间 产品探索').click();
   await other.page.getByRole('heading',{name:'产品探索',exact:true}).waitFor();
  }finally{await other.page.close();}
 }finally{await page.close();}
},25000);

it('moves buildings by touch without opening them and cancels a drag without saving',async()=>{
 const {page,state}=await open(host(),390);try{
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  await page.getByRole('button',{name:'编辑建筑',exact:true}).click();
  const handle=page.getByRole('button',{name:'移动建筑 AI中心',exact:true});
  await expect.poll(()=>handle.isEnabled()).toBe(true);
  await handle.scrollIntoViewIfNeeded();
  const h=(await handle.boundingBox())!,x=h.x+h.width/2,y=h.y+h.height/2;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
  for(let i=1;i<=6;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+10*i,y:y+8*i,id:1}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect.poll(()=>state.layout.buildings?.office?.x??195).toBeGreaterThan(195);
  expect(await page.getByRole('region',{name:'城镇地图',exact:true}).isVisible()).toBe(true);
  const before=JSON.stringify(state.layout.buildings);
  await handle.scrollIntoViewIfNeeded();
  const start=(await handle.boundingBox())!,cx=start.x+start.width/2,cy=start.y+start.height/2;
  await page.mouse.move(cx,cy);await page.mouse.down();await page.mouse.move(cx+32,cy+42);
  await page.keyboard.press('Escape');await page.mouse.up();
  await page.waitForTimeout(450);expect(JSON.stringify(state.layout.buildings)).toBe(before);
  await page.screenshot({path:'.local/town-buildings-check/town-phone.png',fullPage:true});
 }finally{await page.close();}
},18000);

it('prepares one managed main session and selects the same identity when another device enters the room',async()=>{
 const state=host();state.coordinator=true;const {page,errors}=await open(state,390);try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await room(page,'主会话课题');
  await expect.poll(()=>state.sessions.length).toBe(1);const main=state.sessions[0];expect(main.agent).toBe('deepseek');expect(main.nativeThreadId).toBeNull();await selectedRoomSession(page,main.id);
  await (await roomMenu(page)).getByRole('button',{name:'查看 房间主会话',exact:true}).waitFor();
  const other=await open(state);try{await other.page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await other.page.getByRole('button',{name:'进入房间 主会话课题',exact:true}).click();await selectedRoomSession(other.page,main.id);expect(state.sessions).toHaveLength(1);}finally{await other.page.close();}
  expect(state.requests.filter(r=>r.path.endsWith('/sessions'))).toHaveLength(0);expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('renames the same main session from the phone room catalog by long press and on desktop by right click',async()=>{
 const state=host();state.coordinator=true;const {page,errors}=await open(state,390);
 try{
  await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await room(page,'会话改名');
  await expect.poll(()=>state.sessions.length).toBe(1);const main=state.sessions[0];
  await selectedRoomSession(page,main.id);
  let failed=false;
  await page.route('**/api/workspace/sessions/*/rename',route=>{
   expect(new URL(route.request().url()).pathname).toBe('/api/workspace/sessions/'+main.id+'/rename');
   const {title,expectedTitle}=route.request().postDataJSON();expect(expectedTitle).toBe(main.title);
   if(!failed){failed=true;return route.fulfill({status:409,json:{error:'稍后重试'}});}
   main.title=title;return route.fulfill({json:{threadId:main.id,title,status:'renamed'}});
  });
  const catalog=await roomMenu(page),target=catalog.getByRole('button',{name:'查看 房间主会话',exact:true});
  const box=await target.boundingBox();if(!box)throw Error('未显示会话行');
  const touch=await page.context().newCDPSession(page);
  await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+40,y:box.y+15,id:1}]});
  const menu=catalog.getByRole('menu');await menu.waitFor();
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect(await menu.getByText('移出办公室').count()).toBe(0);
  await menu.getByRole('menuitem',{name:'重命名'}).click();
  const dialog=page.getByRole('dialog',{name:'重命名会话'}),input=dialog.getByRole('textbox');
  await input.fill('新房间总控');await dialog.getByText('保存名称').click();
  await dialog.getByRole('alert').waitFor();await target.waitFor();expect(await input.inputValue()).toBe('新房间总控');
  await dialog.getByText('保存名称').click();await dialog.waitFor({state:'hidden'});
  await catalog.getByRole('button',{name:'查看 新房间总控'}).waitFor();
  const other=await open(state);try{
   await other.page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();
   await other.page.getByRole('button',{name:'进入房间 会话改名',exact:true}).click();
   await selectedRoomSession(other.page,main.id);
   await other.page.getByRole('complementary',{name:'房间会话'}).getByText('新房间总控').click({button:'right'});
   await other.page.getByRole('menuitem',{name:'重命名'}).click();
   await other.page.getByLabel('会话新名称').press('Escape');
   expect(await other.page.getByLabel('会话新名称').count()).toBe(0);
  }finally{await other.page.close();}
  expect(errors).toEqual([]);expect(state.sessions).toHaveLength(1);
 }finally{await page.close();}
},30000);

it('removes, cancels and restores entrances and returns a deleted building’s rooms to AI中心',async()=>{
 const {page,state,errors}=await open(host(false),390);
 const button=(name:string)=>page.getByRole('button',{name,exact:true});
 try{
  await button('编辑建筑').click();
  expect(await button('删除建筑').isDisabled()).toBe(true);
  await button('移动建筑 邮局').click();
  expect(await button('删除建筑').count()).toBe(0);
  expect(await button('修改建筑名称 邮局').count()).toBe(0);
  await button('移动建筑 AI中心').click();
  await button('删除建筑').click();
  await button('取消').click();
  expect(await button('移动建筑 AI中心').isVisible()).toBe(true);
  await button('删除建筑').click();await button('确认删除').click();
  await expect.poll(()=>state.layout.hiddenBuildings).toEqual(['office']);
  await page.reload();await button('编辑建筑').click();
  expect(await button('移动建筑 AI中心').count()).toBe(0);
  await page.getByLabel('恢复建筑').selectOption('office');
  await button('移动建筑 AI中心').waitFor();
  await button('完成编辑').click();
  await button('新建建筑').click();await page.getByLabel('建筑名称',{exact:true}).fill('绘图室');
  await button('创建建筑').click();
  await button('进入 绘图室').click();await room(page,'海报工程');
  await button('返回房间目录').click();await button('城镇总览').click();
  await button('编辑建筑').click();await button('移动建筑 绘图室').click();
  await button('删除建筑').click();await button('确认删除').click();
  await expect.poll(()=>Object.keys(state.layout.buildings??{})).toEqual([]);
  await page.reload();await button('进入 AI中心').click();
  await button('进入房间 海报工程').waitFor();
  expect(state.projects).toHaveLength(1);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);

it.each([390,1160])('keeps the same free layout below a newly created room at %ipx',async width=>{
 const state=host();
 for(let i=0;i<32;i++)state.projects.push({id:crypto.randomUUID(),name:'空间 '+i,roots:[],nativeProjectId:null});
 const {page,errors}=await open(state,width);
 try{
  await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();
  const main=page.locator('main.town-workspace'),map=main.locator('.office-room-map');
  const cards=map.locator('[data-room-id]');
  const coords=()=>cards.evaluateAll(nodes=>nodes.map(el=>({id:el.getAttribute('data-room-id'),x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y,art:el.querySelector('.office-room-art')?.getAttribute('data-scene')})));
  await expect.poll(()=>cards.count()).toBe(32);
  expect(await main.locator('.town-topbar,.phone-room-list').count()).toBe(0);
  const grip=cards.first().locator('.town-room-drag');
  await expect.poll(()=>grip.isEnabled()).toBe(true);
  await grip.press('ArrowRight');
  await expect.poll(()=>state.requests.filter(r=>r.path==='/api/workspace/town-room-layout').length).toBe(1);
  const before=await coords(),saved=structuredClone(state.rooms);
  await main.evaluate(node=>node.scrollTop=node.scrollHeight);
  const bottom=await main.evaluate(node=>node.scrollTop);
  const field=main.getByRole('searchbox',{name:'搜索主题房间'});
  expect((await field.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await field.fill('空间 0');
  await expect.poll(()=>cards.count()).toBe(1);
  expect((await cards.first().boundingBox())!.y).toBeLessThan(410);
  await field.fill('');
  await expect.poll(()=>main.evaluate(node=>node.scrollTop)).toBe(bottom);
  await room(page,'新主题');
  await page.getByRole('button',{name:'返回房间目录',exact:true}).click();
  await expect.poll(()=>cards.count()).toBe(33);
  await expect.poll(()=>cards.first().locator('.town-room-drag').isEnabled()).toBe(true);
  const after=await coords();
  expect(after[0].id).toBe(state.projects.at(-1)!.id);
  expect(after[0].y).toBeLessThan(after[1].y);
  expect(await main.evaluate(node=>node.scrollTop)).toBe(0);
  const dy=after[1].y-before[0].y;
  expect(dy).toBeGreaterThan(0);
  expect(after.slice(1)).toEqual(before.map(p=>({...p,y:p.y+dy})));
  for(const [id,pos] of Object.entries(saved))expect(state.rooms[id]).toEqual(pos);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('renders two independent staggered pairs for a custom building with archive artwork, keeping the same saved layout on resize',async()=>{
 const state=host(),custom=crypto.randomUUID();
 state.layout.buildings![custom]={kind:'archive',name:'Design Lab',x:510,y:1290};
 for(let i=0;i<12;i++){
  const id=crypto.randomUUID();
  state.projects.push({id,name:i===0?'ProjectForTeach':'Project '+i,roots:[],nativeProjectId:null});
  state.layout.assignments[id]=custom;
 }
 const {page,errors}=await open(state,1024);
 try{
  await page.getByRole('button',{name:'进入 Design Lab',exact:true}).click();
  const map=page.locator('.office-room-map'),cards=map.locator('.town-room-node');
  const coords=()=>cards.evaluateAll(nodes=>nodes.map(el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};}));
  await expect.poll(()=>map.getAttribute('data-columns')).toBe('4');
  await expect.poll(()=>cards.count()).toBe(12);
  const before=await coords();
  expect(await page.locator('.archive-directory,.town-topbar,.phone-room-list').count()).toBe(0);
  expect(await page.getByRole('button',{name:'本机文件'}).count()).toBe(0);
  expect(await map.locator('.town-room-trails pattern>g').count()).toBe(2);
  for(const [i,r] of before.entries()){
   expect(r.width).toBeLessThanOrEqual(228);
   expect(r.height).toBeLessThan(90);
   for(const p of before.slice(0,i))expect(Math.abs(r.y-p.y)>=r.height||Math.abs(r.x-p.x)>=r.width).toBe(true);
  }
  const first=before.slice(0,4).sort((a,b)=>a.x-b.x);
  expect(first[0].y).toBeLessThan(first[1].y);
  expect(first[2].y).toBeLessThan(first[3].y);
  expect(Math.abs(first[0].y-first[2].y)).toBeLessThan(8);
  await page.getByRole('searchbox',{name:'搜索主题房间'}).fill('ProjectForTeach');
  expect(await cards.count()).toBe(1);
  expect(await map.getByRole('button',{name:'进入房间 ProjectForTeach'}).count()).toBe(1);
  await page.getByRole('searchbox').fill('');
  for(const [width,columns] of [[736,4],[550,2],[390,1],[1024,4]]){
   await page.setViewportSize({width,height:880});
   await expect.poll(()=>map.getAttribute('data-columns')).toBe(String(columns));
   expect(await page.locator('main.town-workspace').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  }
  expect(await coords()).toEqual(before);
  expect(state.requests.filter(r=>r.path.endsWith('town-room-layout'))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);

it('opens local files only on request and supports returning to the library rooms',async()=>{
 const state=host(),id=crypto.randomUUID();
 state.projects.push({id,name:'Books',roots:[],nativeProjectId:null});
 state.layout.assignments[id]='library';
 const {page,errors}=await open(state,390);
 try{
  await page.getByRole('button',{name:'进入 图书馆',exact:true}).click();
  const book=page.getByRole('button',{name:'进入房间 Books',exact:true});
  await book.waitFor();
  expect(await page.locator('.town-library').count()).toBe(0);
  await page.getByRole('button',{name:'本机文件',exact:true}).click();
  await page.locator('.town-library').waitFor();
  await page.reload();await page.locator('.town-library').waitFor();
  await page.locator('.town-library').getByRole('button',{name:/图书馆/}).click();
  await book.waitFor();
  expect(errors).toEqual([]);
 }finally{await page.close();}
},20000);
