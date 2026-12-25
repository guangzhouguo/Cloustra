import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {AppWorkspaceDirectory,WorkspaceImportCandidate} from '../src/shared/agent-workspace.js';
const p='11111111-1111-4111-8111-111111111111',s='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333',sibling='44444444-4444-4444-8444-444444444444';
it.each([{width:390,cloud:true},{width:1280,cloud:false}])('lets a fresh user skip, then import one unchecked Agent conversation ($width px, cloud=$cloud)',async({width,cloud})=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width,height:844}}),posted:unknown[]=[];page.setDefaultTimeout(12000);
  await page.addInitScript(id=>localStorage.setItem('butler:last-session:codex',id),sibling);
  let catalogReads=0,lose=cloud;let receipt:unknown;const unselectedReads:string[]=[];
  const data:AppWorkspaceDirectory={capabilities:{projectRemoval:true,selectiveImport:true},importState:{completed:false},projects:[],sessions:[],sync:{available:true,note:'App 目录'},observedAt:'2026-10-26'};
  const items:WorkspaceImportCandidate[]=[{kind:'project',id:'codex:paper',name:'论文',roots:['/papers'],imported:false},{kind:'session',id:native,projectKey:'codex:paper',title:'讨论一',cwd:'/papers',archived:false,imported:false},{kind:'session',id:sibling,projectKey:'codex:paper',title:'讨论二',cwd:'/papers',archived:true,imported:false}];
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.includes(sibling))unselectedReads.push(path);
   if(path==='/api/workspace/directory')return route.fulfill({json:data});
   if(path==='/api/workspace/imports'&&route.request().method()==='GET'){catalogReads++;return route.fulfill({json:{items,total:3,nextCursor:null,partial:false,note:'可选择导入'}});}
   if(path==='/api/workspace/imports'){
    const body=route.request().postDataJSON();posted.push(body);data.importState={completed:true};
    if(body.sessionIds.length){data.projects=[{id:p,name:'论文',roots:['/papers'],nativeProjectId:'paper'}];data.sessions=[{id:s,projectId:p,title:'讨论一',cwd:'/papers',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-26',summary:null}];items[0].imported=true;items[1].imported=true;}
    receipt={completed:true,importedProjects:body.sessionIds.length?1:0,importedSessions:body.sessionIds.length};
    if(lose&&body.sessionIds.length){lose=false;return route.abort('failed');}
    return route.fulfill({json:receipt});
   }
   if(path.startsWith('/api/mutation-receipts/'))return route.fulfill({json:receipt});
   if(path.endsWith('/bridge'))return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
   return route.fulfill({status:404,json:{error:'fixture unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html${cloud?'?syntheticCloud=1':''}`);
  const open=async()=>{if(width===390)await page.getByRole('button',{name:'打开 项目 会话目录'}).click();else await page.getByLabel('App 项目与会话',{exact:true}).waitFor();};
  await open();const sidebar=page.getByLabel('App 项目与会话',{exact:true});
  await sidebar.getByRole('button',{name:'暂不导入',exact:true}).click();
  expect(unselectedReads).toEqual([]);
  expect(await page.locator('h1').innerText()).toBe('项目 会话');
  await expect.poll(()=>posted.length).toBe(1);expect(posted[0]).toEqual({projectKeys:[],sessionIds:[]});expect(catalogReads).toBe(0);
  await page.reload();await open();await sidebar.getByRole('button',{name:'导入 Agent 项目／会话',exact:true}).click();
  const dialog=sidebar.getByRole('dialog',{name:'选择导入 Agent 项目与会话'});
  await dialog.getByRole('checkbox',{name:'会话 讨论一',exact:true}).waitFor();
  expect(await dialog.locator('input:checked').count()).toBe(0);expect(await dialog.getByRole('button',{name:'导入所选',exact:true}).isDisabled()).toBe(true);
  await page.screenshot({path:`.local/selective-import-${width}.png`});
  await dialog.getByRole('searchbox',{name:'搜索 Agent 项目或会话'}).fill('讨论一');
  await dialog.getByRole('checkbox',{name:'会话 讨论一',exact:true}).check();
  await dialog.getByRole('button',{name:'导入所选',exact:true}).click();
  await expect.poll(()=>posted.length).toBe(2);expect(posted[1]).toEqual({projectKeys:[],sessionIds:[native]});
  if(cloud){await sidebar.getByRole('button',{name:'核对导入结果',exact:true}).waitFor();await page.reload();await open();await sidebar.getByRole('button',{name:'核对导入结果',exact:true}).click();await expect.poll(()=>sidebar.innerText()).toContain('已导入 1 个项目');expect(posted).toHaveLength(2);}
  await expect.poll(()=>sidebar.getByRole('button',{name:'讨论一',exact:true}).count()).toBe(1);
  expect(await sidebar.getByRole('button',{name:'讨论二',exact:true}).count()).toBe(0);
  await sidebar.getByRole('button',{name:'导入 Agent 项目／会话',exact:true}).click();
  await dialog.getByRole('checkbox',{name:'会话 讨论二',exact:true}).waitFor();
  expect(await dialog.getByRole('checkbox',{name:'会话 讨论一',exact:true}).isDisabled()).toBe(true);
  expect(await dialog.getByRole('checkbox',{name:'会话 讨论二',exact:true}).isChecked()).toBe(false);
  const group=dialog.getByRole('checkbox',{name:'项目 论文',exact:true});await group.check();
  expect(await dialog.getByRole('checkbox',{name:'会话 讨论二',exact:true}).isChecked()).toBe(true);
  await dialog.getByRole('checkbox',{name:'会话 讨论二',exact:true}).uncheck();
  expect(await group.evaluate(node=>(node as HTMLInputElement).indeterminate)).toBe(true);
  await dialog.getByRole('button',{name:'关闭导入选择',exact:true}).click();expect(await dialog.count()).toBe(0);
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
 }finally{await browser.close();await vite.close();}
},60000);
