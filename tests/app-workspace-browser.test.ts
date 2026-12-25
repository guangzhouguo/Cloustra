import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {AppWorkspaceDirectory} from '../src/shared/agent-workspace';
const p='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222',b='33333333-3333-4333-8333-333333333333',native='44444444-4444-4444-8444-444444444444';
it.each([{width:390,mode:'cloud',lost:true},{width:390,mode:'direct',lost:true},{width:1280,mode:'local',lost:false}])('removes a synthetic project with retained selected sessions and undo ($mode, $width)',async({width,mode,lost})=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width,height:844}}),group='00000000-0000-4000-8000-000000000001';let removals=0,restores=0,lose=lost,receipt:any;
  const project={id:p,name:'合成项目',roots:['/synthetic'],nativeProjectId:'np'};
  const data:AppWorkspaceDirectory={capabilities:{projectRemoval:true},projects:[project],sessions:[{id:a,projectId:p,title:'保留讨论',cwd:'/synthetic',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-18',summary:null}],observedAt:'2026-10-18',sync:{available:true,note:'合成目录'}};
  const sync={type:'snapshot',cursor:'cursor',detail:{workspace:{sessionId:a,projectId:p,source:'live'},session:{id:native,provider:'codex',title:'保留讨论',cwd:'/synthetic',model:'gpt',updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'保留的会话正文',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-10-18',usage:{source:'test',note:''}}};
  const handle=async(route:any,direct=false)=>{
   const path=new URL(route.request().url()).pathname,op=direct?path.split('fixture-direct-')[1]:'';let body:any,status=200;
   if(op==='workspace.directory'||path==='/api/workspace/directory')body=data;
   else if(op==='workspace.removeProject'||path===`/api/workspace/projects/${p}/remove`){
    removals++;if(!direct){expect(route.request().headers()['x-butler-token']).toBe('synthetic-workspace-token');if(mode==='cloud')expect(route.request().headers()['x-butler-request-id']).toMatch(/^[a-f0-9-]{36}$/);}
    data.projects=[{id:group,name:'未分组',roots:[],nativeProjectId:null,systemGroup:'ungrouped'}];data.sessions=data.sessions.map(s=>({...s,projectId:group}));
    body={projectId:p,removed:true,preservedSessions:1};receipt={status:200,body};if(lose){lose=false;return route.abort('failed');}
   }else if(op==='workspace.restoreProject'||path===`/api/workspace/projects/${p}/restore`){restores++;data.projects=[project];data.sessions=data.sessions.map(s=>({...s,projectId:p}));body={projectId:p,removed:false,preservedSessions:1};}
   else if(op==='core.mutationReceipt'||path.startsWith('/api/mutation-receipts/'))body=receipt.body;
   else if(op==='workspace.sync'||op==='codex.sync'||path.endsWith('/sync'))body=sync;
   else if(op==='codex.bridge'||path==='/api/apps/codex/bridge')body={state:'ready',canSend:true,reason:''};
   else if(op.includes('deliveries')||path.endsWith('/deliveries'))body=[];
   else {status=404;body={error:'fixture route unavailable'};}
   return route.fulfill({status:direct?200:status,json:direct?{status,body}:body});
  };
  await page.route('**/api/**',route=>handle(route));await page.route('**/fixture-direct-*',route=>handle(route,true));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html${mode==='cloud'?'?syntheticCloud=1':mode==='direct'?'?syntheticDirect=1':''}`);
  const open=async()=>{const button=page.getByRole('button',{name:'打开 项目 会话目录'});if(await button.isVisible())await button.click();};
  await open();const sidebar=page.getByLabel('App 项目与会话',{exact:true});await sidebar.getByRole('button',{name:'保留讨论',exact:true}).first().click();
  await expect.poll(()=>page.locator('h1').innerText()).toBe('保留讨论');await expect.poll(()=>page.locator('body').innerText()).toContain('保留的会话正文');
  await open();await sidebar.getByRole('button',{name:'管理项目 合成项目'}).click();
  const dialog=sidebar.getByRole('dialog',{name:'移除项目 合成项目'});await expect.poll(()=>dialog.innerText()).toContain('磁盘文件全部保留');
  await dialog.getByRole('button',{name:'移除项目，保留会话'}).click();
  if(lost){await expect.poll(()=>sidebar.innerText()).toContain('刷新结果');expect(removals).toBe(1);await page.reload();await open();await sidebar.getByRole('button',{name:'刷新结果',exact:true}).click();}
  await expect.poll(()=>sidebar.getByRole('button',{name:'项目 未分组',exact:true}).count()).toBe(1);
  expect(await sidebar.getByRole('button',{name:'管理项目 未分组'}).count()).toBe(0);expect(await sidebar.getByRole('button',{name:'在 未分组 中新建会话'}).count()).toBe(0);
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);expect(await page.locator('h1').innerText()).toBe('保留讨论');
  // The directory already changed before the lost response. Wait for receipt
  // reconciliation to save the undo action before testing its reload recovery.
  await sidebar.getByRole('button',{name:'撤销移除',exact:true}).waitFor();
  await page.reload();await open();
  await sidebar.getByRole('button',{name:'撤销移除',exact:true}).click();await expect.poll(()=>sidebar.getByRole('button',{name:'项目 合成项目',exact:true}).count()).toBe(1);expect(removals).toBe(1);expect(restores).toBe(1);
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
  data.capabilities=undefined;await page.reload();await open();await sidebar.getByRole('button',{name:'管理项目 合成项目'}).click();await expect.poll(()=>sidebar.innerText()).toContain('升级电脑上的云舱');expect(await sidebar.getByRole('button',{name:'移除项目，保留会话'}).isDisabled()).toBe(true);expect(removals).toBe(1);
 }finally{await browser.close();await server.close();}
},45000);
it('uses App projects on a phone, reads by App identity and retains a disconnected newly created session on reload',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const reads:string[]=[];let legacy=false,delayCreate=false,releaseCreate:(()=>void)|undefined;
  const data:AppWorkspaceDirectory={projects:[{id:p,name:'论文',roots:['/papers'],nativeProjectId:'np'}],sessions:[{id:a,projectId:p,title:'讨论一',cwd:'/papers',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-18',summary:null,pendingInteractionCount:1}],observedAt:'2026-10-18',sync:{available:true,note:'已同步'}};
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;reads.push(path);
   if(legacy&&path.startsWith('/api/workspace/'))return route.fulfill({status:404,json:{error:'old host'}});
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[{id:'threads',name:'会话',kind:'threads',projects:[],threads:[{id:'66666666-6666-4666-8666-666666666666',provider:'codex',title:'另一个旧会话',cwd:'/papers',updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'test',capabilities:{read:true,send:true,interrupt:true}}]}],total:1,loaded:1,partial:false,observedAt:'2026-10-18',source:'workspace-fallback',note:''}});
   if(path==='/api/workspace/directory')return route.fulfill({json:data});
   if(path==='/api/workspace/sessions'&&route.request().method()==='POST'){
    const body=route.request().postDataJSON();expect(body.projectId).toBe(p);
    const session={...data.sessions[0],id:delayCreate?'55555555-5555-4555-8555-555555555555':b,title:body.title,nativeThreadId:null};data.sessions.push(session);
    if(delayCreate)await new Promise<void>(resolve=>{releaseCreate=resolve;});
    return route.fulfill({json:{session,connected:false,note:'会话已保存，Codex 暂未连接。'}});
   }
   if(path==='/api/apps/codex/sessions/66666666-6666-4666-8666-666666666666/sync')return route.fulfill({json:{type:'snapshot',cursor:'old-cursor',detail:{session:{id:'66666666-6666-4666-8666-666666666666',provider:'codex',title:'另一个旧会话',cwd:'/papers',model:'gpt',updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'test',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'旧会话 B 内容',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-10-18',usage:{source:'test',note:''}}}});
   if(path===`/api/workspace/sessions/${a}/sync`||path===`/api/apps/codex/sessions/${native}/sync`)return route.fulfill({json:{type:'snapshot',cursor:'cursor-1',detail:{workspace:{sessionId:a,projectId:p,source:'live'},session:{id:native,provider:'codex',title:'讨论一',cwd:'/papers',model:'gpt',updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'已有会话内容',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-10-18',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'test',note:''}}}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html`);
  // Vite may still be compiling the fixture after document navigation resolves.
  await page.getByRole('button',{name:'打开 项目 会话目录'}).waitFor();
  await expect.poll(()=>reads.includes('/api/workspace/directory')).toBe(true);
  await page.getByRole('button',{name:'打开 项目 会话目录'}).click();
  const sidebar=page.getByLabel('App 项目与会话',{exact:true});await expect.poll(()=>sidebar.isVisible()).toBe(true);
  await sidebar.getByRole('button',{name:/^讨论一/}).first().click();
  await expect.poll(()=>page.locator('h1').innerText()).toBe('讨论一');
  await expect.poll(()=>reads.includes(`/api/workspace/sessions/${a}/sync`)).toBe(true);
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  await page.getByRole('button',{name:'打开 项目 会话目录'}).click();
  // Phone rows retain the count for continuity, but intentionally hide its badge.
  await expect.poll(()=>sidebar.locator('.codex-session-pending').count()).toBe(2);
  expect(await sidebar.locator('.codex-session-pending').allTextContents()).toEqual(['1','1']);
  expect(await sidebar.getByRole('status',{name:'1 项待你处理',exact:true}).count()).toBe(0);
  await sidebar.getByRole('button',{name:'在 论文 中新建会话'}).click();
  expect(await sidebar.getByRole('combobox',{name:'新会话 Agent'}).locator('option:checked').innerText()).toBe('GPT');
  expect(await sidebar.locator('[aria-label="新会话 GPT 模式"]').innerText()).toContain('本地 GPT 任务');
  await sidebar.getByLabel('会话名称').fill('新讨论');await sidebar.getByRole('button',{name:'创建',exact:true}).click();
  await expect.poll(()=>page.locator('h1').innerText()).toBe('新讨论');
  await expect.poll(()=>page.getByRole('button',{name:'连接 Codex'}).isVisible()).toBe(true);
  await page.reload();await expect.poll(()=>page.locator('h1').innerText()).toBe('新讨论');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(b);
  expect(reads.includes('/api/apps/codex/sidebar')).toBe(false);
  await page.getByRole('button',{name:'打开 项目 会话目录'}).click();
  await page.screenshot({path:'.local/app-workspace-phone.png',fullPage:true});
  delayCreate=true;await sidebar.getByRole('button',{name:'在 论文 中新建会话'}).click();
  await sidebar.getByLabel('会话名称').fill('后台创建的会话');await sidebar.getByRole('button',{name:'创建',exact:true}).click();
  await expect.poll(()=>!!releaseCreate).toBe(true);
  await sidebar.getByRole('button',{name:/^讨论一/}).first().click();releaseCreate!();
  await expect.poll(()=>page.locator('h1').innerText()).toBe('讨论一');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBe(a);
  legacy=true;await page.reload();
  await expect.poll(()=>page.locator('body').innerText()).toContain('暂时显示原会话目录');
  await expect.poll(()=>reads.includes('/api/apps/codex/sidebar')).toBe(true);
  await page.getByRole('button',{name:'打开 项目 会话目录'}).click();
  await page.getByRole('button',{name:'另一个旧会话',exact:true}).first().click();
  await expect.poll(()=>page.locator('h1').innerText()).toBe('另一个旧会话');
  expect(new URL(page.url()).searchParams.get('workspaceSession')).toBeNull();
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await browser.close();await server.close();}
},30000);

it.each([[true,false],[false,false],[true,true]])('keeps a ready v2 native directory accessible when the host lacks App capability and HTTP is blocked (ready=%s, cached=%s)',async(serviceReady,cached)=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  if(cached)await page.addInitScript(({p,a,native})=>{
    const data={projects:[{id:p,name:'缓存项目',roots:['/papers'],nativeProjectId:'np'}],sessions:[{id:a,projectId:p,title:'缓存讨论',cwd:'/papers',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-18',summary:null}],observedAt:'2026-10-18',sync:{available:true,note:''}};
    localStorage.setItem('butler:workspace-directory',JSON.stringify(data));localStorage.setItem('butler:workspace-session',JSON.stringify({id:a,nativeThreadId:native}));
  },{p,a,native});
  await page.route('**/api/**',route=>route.abort('failed'));
  await page.route('**/fixture-direct-*',route=>{
    const op=route.request().url().split('fixture-direct-')[1];
    if(op==='workspace.directory')return route.fulfill({json:{status:503,body:{error:'当前后台尚未提供 App 项目入口，暂时显示原会话目录。'}}});
    const body=op==='codex.sidebar'?{sections:[{id:'threads',name:'会话',kind:'threads',projects:[],threads:[{id:native,provider:'codex',title:'直连讨论',cwd:'/papers',updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}}]}],total:1,loaded:1,partial:false,observedAt:'2026-10-18',source:'workspace-fallback',note:''}:op==='codex.bridge'?{state:'ready',canSend:true,reason:''}:[];
    return route.fulfill({json:{status:200,body}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html?syntheticDirect=1${serviceReady?'':'&noService=1'}`);
  await page.getByRole('button',{name:'打开 项目 会话目录'}).click();
  await expect.poll(()=>page.getByRole('button',{name:'直连讨论',exact:true}).first().isVisible()).toBe(true);
  expect(await page.getByLabel('App 项目与会话',{exact:true}).count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);
