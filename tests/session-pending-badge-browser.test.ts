import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {offlineSession} from '../src/client/cloud-session';
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: project rows show pending interaction counts on desktop and keep only the running indicator on mobile`,async()=>{
  const project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='44444444-4444-4444-8444-444444444444';
  const now=new Date().toISOString(),base=offlineSession({id:native,title:'等待交互'});
  const summary={...base.session,latestTurn:{id:'turn',status:'inProgress' as const,ordinal:1},state:'active',stateSource:'native'};
  const detail={...base,session:summary,latestTurn:summary.latestTurn,coverage:'partial',observedAt:now};let count=3;
  const cacheDir=await mkdtemp(join(tmpdir(),'session-badge-vite-')),vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
  let release=()=>{};
  const submitted:string[]=[];
  const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:name==='Chrome'?{width:1200,height:800}:{width:390,height:844},isMobile:name==='WebKit',hasTouch:name==='WebKit'});
   page.setDefaultTimeout(8000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:'测试项目',roots:['/synthetic'],nativeProjectId:'np'}],sessions:[{id:session,projectId:project,title:'等待交互',cwd:'/synthetic',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:now,summary,pendingInteractionCount:count}],observedAt:now,sync:{available:true,note:''}}});
    if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
    if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'one',detail}});
    if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
    if(path.endsWith('/queue'))return route.fulfill({json:{threadId:native,activeTurnId:'turn',canSteer:true,items:[]}});
    if(path.endsWith('/interactions/answer')){const body=route.request().postDataJSON();submitted.push(body.requestId);await new Promise<void>(resolve=>{release=resolve;});return route.fulfill({json:{threadId:native,requestId:body.requestId,status:'resolved'}});}
    if(path.endsWith('/interactions'))return route.fulfill({json:{threadId:native,items:Array.from({length:count},(_,index)=>({id:'approval-'+index,threadId:native,turnId:'turn',kind:'approval',title:'等待明确授权',blocking:true,decisions:[{id:'once',label:'仅此一次'}]}))}});
    return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
   });
   await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html?syntheticCloud=1&roomUw=1&workspaceSession=${session}`,{timeout:30000});
   await expect.poll(()=>page.locator('h1').innerText()).toBe('等待交互');
   const entry=page.locator('.topbar').getByRole('button',{name:'会话交互 · 3 项待处理',exact:true});
   await entry.waitFor();
   const entryBox=(await entry.boundingBox())!,headerBox=(await page.locator('.topbar').boundingBox())!;
   expect(entryBox.x).toBeGreaterThan(headerBox.x+headerBox.width/2);
   expect(entryBox.x+entryBox.width).toBeLessThanOrEqual(headerBox.x+headerBox.width);
   expect(entryBox.y).toBeGreaterThanOrEqual(headerBox.y);
   expect(entryBox.y+entryBox.height).toBeLessThanOrEqual(headerBox.y+headerBox.height);
   if(name==='WebKit')await page.getByRole('button',{name:'打开 项目 会话目录',exact:true}).click();
   const projectRow=page.locator('.codex-project-threads .codex-thread-row').filter({hasText:'等待交互'});
   const running=projectRow.getByText('运行中',{exact:true});
   await running.waitFor();
   expect(await running.locator('svg').count()).toBe(1);
   expect(await running.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(9, 101, 69)');
   const badge=projectRow.getByRole('status',{name:'3 项待你处理',exact:true});
   const recent=page.getByRole('region',{name:'最近使用的会话'});
   if(name==='WebKit'){
    expect(await projectRow.locator('.codex-session-pending').textContent()).toBe('3');
    expect(await badge.count()).toBe(0);
    expect(await recent.getByRole('status',{name:'3 项待你处理'}).count()).toBe(0);
    await page.getByRole('button',{name:'关闭会话目录',exact:true}).click({position:{x:360,y:400}});
    await entry.click();
    await page.getByRole('dialog',{name:'会话交互 · 等待交互',exact:true}).getByRole('region',{name:'当前会话待处理事项'}).waitFor();
    expect(submitted).toEqual([]);
    await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
   }else{
    await badge.waitFor();
    const box=await badge.boundingBox(),status=await running.boundingBox();
    expect(box!.x+box!.width).toBeLessThanOrEqual(status!.x);
    await recent.getByRole('status',{name:'3 项待你处理'}).waitFor();
    const changed=()=>page.evaluate(async id=>{const load=new Function('return import("/src/client/sync-events.ts")');(await load()).dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});},native);
    count=0;await changed();await expect.poll(()=>page.locator('.codex-session-pending').count(),{timeout:12000}).toBe(0);
    count=2;await changed();await expect.poll(()=>projectRow.getByRole('status',{name:'2 项待你处理'}).count(),{timeout:12000}).toBe(1);
    await page.locator('.topbar').getByRole('button',{name:'会话交互 · 2 项待处理',exact:true}).click();
    await page.getByRole('region',{name:'当前会话待处理事项'}).getByRole('button',{name:'仅此一次',exact:true}).first().click();
    await projectRow.getByRole('status',{name:'1 项待你处理',exact:true}).waitFor({timeout:1200});
    // The optimistic badge can paint before Playwright sees the outgoing request.
    await expect.poll(()=>submitted).toEqual(['approval-0']);release();
   }
   await page.screenshot({path:join(process.env.BUTLER_TEST_ARTIFACTS??'.local',`pending-${name.toLowerCase()}.png`),animations:'disabled'});
   expect(errors).toEqual([]);
  }finally{release();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
 },60000);
}
