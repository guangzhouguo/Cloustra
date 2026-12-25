import {beforeAll,afterAll,it,expect} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {mkdirSync} from 'node:fs';
import type {AppWorkspaceDirectory,WorkspaceImportCandidate} from '../src/shared/agent-workspace';
import {emptyTownLayout} from '../src/shared/town-layout';
import {ensureRoomPositions,syncRoomAnchors} from '../src/shared/town-room-layout';
let vite:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();base=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});mkdirSync('.local/town-import-check',{recursive:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
const projectId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333';
it.each([1440,390])('imports selected old GPT history into the building at %s px without duplicating sessions',async width=>{
 const page=await browser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(6000);
 const data:AppWorkspaceDirectory={projects:[],sessions:[],capabilities:{projectRemoval:true,selectiveImport:true,townImport:true,importAgents:['codex','zcode','antigravity']},sync:{available:true,note:''},observedAt:'now'},layout=emptyTownLayout();
 let revision=0,lose=width===390,receipt:unknown;const posts:unknown[]=[],errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const items:WorkspaceImportCandidate[]=[{kind:'project',id:'codex:paper',name:'旧论文',roots:['/papers'],imported:false},{kind:'session',id:native,projectKey:'codex:paper',title:'论文讨论',cwd:'/papers',archived:false,imported:false},{kind:'session',id:'44444444-4444-4444-8444-444444444444',projectKey:'codex:paper',title:'不选的会话',cwd:'/papers',archived:true,imported:false}];
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(path==='/api/workspace/directory')return route.fulfill({json:data});
  if(path==='/api/workspace/town-layout')return route.fulfill({json:{revision,layout}});
  if(path==='/api/workspace/town-room-layout'){const rooms=ensureRoomPositions({},data.projects,layout.assignments);return route.fulfill({json:{revision,layout:rooms,anchors:syncRoomAnchors({},rooms,data.projects,layout.assignments)}});}
  if(path==='/api/workspace/imports'&&req.method()==='GET'&&url.searchParams.get('agent')==='antigravity'){
   return route.fulfill({json:{items:[{kind:'session',id:sessionId,projectKey:null,title:'Antigravity 笔记',cwd:'/fixture',archived:false,imported:false}],total:1,nextCursor:null,partial:false,note:''}});
  }
  if(path==='/api/workspace/imports'&&req.method()==='GET'&&url.searchParams.get('agent')==='zcode'){
   return route.fulfill({json:{items:[{kind:'session',id:'sess_test',projectKey:null,title:'ZCode 笔记',cwd:'/fixture',archived:false,imported:false}],total:1,nextCursor:null,partial:false,note:''}});
  }
  if(path==='/api/workspace/imports'&&req.method()==='GET')return route.fulfill({json:{items,total:items.length,nextCursor:null,partial:false,note:''}});
  if(path==='/api/workspace/imports'){
   const body=req.postDataJSON();posts.push(body);const existing=data.sessions.length>0;
   if(!existing){data.projects.push({id:projectId,name:'旧论文',roots:['/papers'],nativeProjectId:'paper'});data.sessions.push({id:sessionId,projectId,title:'论文讨论',cwd:'/papers',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now',summary:null});}
   layout.assignments[projectId]=body.buildingId;revision++;items[0].imported=true;items[1].imported=true;
   receipt={completed:true,importedProjects:existing?0:1,importedSessions:existing?0:1};
   if(lose){lose=false;return route.abort('failed');}return route.fulfill({json:receipt});
  }
  if(path.startsWith('/api/mutation-receipts/'))return route.fulfill({json:receipt});
  return route.fulfill({status:404,json:{error:'fixture unavailable'}});
 });
 try{
  await page.goto(base+'/tests/fixtures/town-workspace.html'+(width===390?'?remote=1':''));
  const enter=()=>page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await enter();
  await page.getByRole('button',{name:'导入已有会话',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'选择导入 Agent 项目与会话'});
  await dialog.getByRole('checkbox',{name:'会话 论文讨论',exact:true}).waitFor();
  expect(await dialog.locator('input:checked').count()).toBe(0);
  expect(await dialog.innerText()).toContain('AI中心');
  await dialog.getByRole('checkbox',{name:'会话 论文讨论',exact:true}).check();
  await dialog.getByRole('button',{name:'ZCode',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'会话 ZCode 笔记'}).waitFor();
  expect(await dialog.locator('input:checked').count()).toBe(0);
  expect(await dialog.getByText('论文讨论',{exact:true}).count()).toBe(0);
  await dialog.getByRole('button',{name:'GPT',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'会话 论文讨论',exact:true}).check();
  await page.screenshot({path:`.local/town-import-check/selection-${width}.png`,fullPage:true});
  await dialog.getByRole('button',{name:'导入所选',exact:true}).click();
  if(width===390){await page.getByRole('button',{name:'核对导入结果',exact:true}).waitFor();await page.reload();await enter();await page.getByRole('button',{name:'核对导入结果',exact:true}).click();}
  await page.getByRole('button',{name:'进入房间 旧论文',exact:true}).waitFor();
  expect(posts).toEqual([{projectKeys:[],sessionIds:[native],buildingId:'office'}]);
  expect(data.sessions).toHaveLength(1);
  await page.getByRole('button',{name:'导入已有会话',exact:true}).click();dialog=page.getByRole('dialog',{name:'选择导入 Agent 项目与会话'});
  const row=dialog.getByRole('checkbox',{name:'会话 论文讨论',exact:true});await row.waitFor();expect(await row.isDisabled()).toBe(false);expect(await row.isChecked()).toBe(false);
  await row.check();await dialog.getByRole('button',{name:'导入所选',exact:true}).click();await expect.poll(()=>posts.length).toBe(2);
  expect(data.sessions[0].id).toBe(sessionId);expect(data.sessions).toHaveLength(1);
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'导入已有会话',exact:true}).click();
  await dialog.getByRole('button',{name:'ZCode',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'会话 ZCode 笔记'}).check();
  await dialog.getByRole('button',{name:'导入所选',exact:true}).click();
  await expect.poll(()=>posts.at(-1)).toEqual({agent:'zcode',projectKeys:[],sessionIds:['sess_test'],buildingId:'office'});
  await dialog.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'导入已有会话',exact:true}).click();
  await dialog.getByRole('button',{name:'Antigravity',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'会话 Antigravity 笔记'}).check();
  await dialog.getByRole('button',{name:'导入所选',exact:true}).click();
  await expect.poll(()=>posts.at(-1)).toEqual({agent:'antigravity',projectKeys:[],sessionIds:[sessionId],buildingId:'office'});
  await page.getByRole('button',{name:'进入房间 旧论文',exact:true}).waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('does not send a town import to a host without the capability',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(5000);let posts=0;
 await page.route('**/api/**',route=>{const req=route.request(),path=new URL(req.url()).pathname;if(req.method()==='POST')posts++;
  return route.fulfill({json:path.endsWith('/directory')?{projects:[],sessions:[],capabilities:{selectiveImport:true},sync:{available:true,note:''},observedAt:'now'}:path.endsWith('/town-layout')?{revision:0,layout:emptyTownLayout()}:{revision:0,layout:{},anchors:{}}});});
 try{await page.goto(base+'/tests/fixtures/town-workspace.html');await page.getByRole('button',{name:'进入 AI中心',exact:true}).click();await page.getByText('更新主机后，可在这里导入已有会话。',{exact:true}).waitFor();expect(await page.getByRole('button',{name:'导入已有会话',exact:true}).count()).toBe(0);expect(posts).toBe(0);}finally{await page.close();}
});
