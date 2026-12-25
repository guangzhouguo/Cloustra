import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Page,type Locator} from 'playwright-core';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {RemoteReceipts} from '../src/server/remote/receipts';
import {createReceiptResultReader} from '../src/server/remote/receipt-results';
async function fixture(engine:'chrome'|'webkit',mode='local',extra=0){
 const root=mkdtempSync(join(tmpdir(),'order-browser-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));
 const projects=['甲','乙','丙',...Array.from({length:extra},(_,i)=>`附加${i}`)].map((name,i)=>store.importProject(`test:${i}`,`项目${name}`,[`/synthetic/${i}`]));
 const session=store.createSessionDraft('kept',projects[0].id,'保留会话','/synthetic/0');store.publishSession(session.id);
 const service=new AppWorkspaceService({store,read:async()=>{throw Error('offline');}}),receipts=new RemoteReceipts(join(root,'receipts.sqlite'),{resultReader:createReceiptResultReader({workspace:store,dataDir:root,projectRoot:root})});
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:store,service,read:async()=>{throw Error('offline');}}),receipts);
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.test',preview:false};
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
 let lost=false,conflict=false,old=false,writes=0,uncertainStatus:number|undefined,hold=false,held=false,releaseHold:(()=>void)|undefined;
 const ctx={accessMode:mode==='local'?'local' as const:'public' as const,csrfToken:'fixture',...(mode==='local'?{}:{principal}),signal:new AbortController().signal,assertAuthorized(){}};
 const open=async()=>{
  const page=await context.newPage();page.setDefaultTimeout(4000);
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.pathname.startsWith('/api/mutation-receipts/')){const result=await receipts.lookup(principal,url.pathname.split('/').at(-1)!);return route.fulfill({status:result.status,json:result.kind==='json'?result.body:{}});}
   const call=matchRemoteCall(request.method(),url.pathname+url.search,request.method()==='POST'?request.postDataJSON():undefined);
   if(!call)return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
   if(request.headers()['x-butler-request-id'])call.requestId=request.headers()['x-butler-request-id'];
   if(call.operation==='workspace.reorderProjects'){
    writes++;if(conflict){conflict=false;const ids=store.projectOrder().projectIds;store.reorderProjects({projectIds:[ids[1],ids[0],...ids.slice(2)],revision:store.projectOrder().revision});}
   }
   const result=await execute(call,ctx);
   if(lost&&call.operation==='workspace.reorderProjects'){lost=false;return route.abort('failed');}
   if(hold&&call.operation==='workspace.reorderProjects'){hold=false;held=true;await new Promise<void>(resolve=>releaseHold=resolve);return route.fulfill({status:result.status,json:result.kind==='json'?result.body:{}}).catch(()=>{});}
   if(uncertainStatus&&call.operation==='workspace.reorderProjects'){const status=uncertainStatus;uncertainStatus=undefined;return route.fulfill({status,json:{state:'uncertain',reconcileRequired:true,error:'结果尚未确认'}});}
   if(old&&call.operation==='workspace.directory'&&result.kind==='json'){delete (result.body as any).capabilities;delete (result.body as any).projectOrderRevision;}
   return route.fulfill({status:result.status,json:result.kind==='json'?result.body:{}});
  });
  await page.route('**/fixture-direct',async route=>{const result=await execute(route.request().postDataJSON(),ctx);return route.fulfill({json:{status:result.status,body:result.kind==='json'?result.body:{}}});});
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/project-order.html?mode=${mode}`);
  await page.getByRole('button',{name:'管理项目 项目甲',exact:true}).waitFor();return page;
 };
 return {store,projects,open,writes:()=>writes,lose:()=>lost=true,hold:()=>hold=true,held:()=>held,release:()=>releaseHold?.(),uncertain:(status:number)=>uncertainStatus=status,conflict:()=>conflict=true,old:()=>old=true,close:async()=>{releaseHold?.();await browser.close();await server.close();receipts.close();store.close();rmSync(root,{recursive:true,force:true});}};
}
const names=(page:Page)=>page.locator('[data-project-order-id] .codex-project-heading>span').allTextContents();
async function move(page:Page,name:string,action:string){await page.getByRole('button',{name:`管理项目 ${name}`,exact:true}).click();await page.getByRole('button',{name:action,exact:true}).click();}
async function touch(handle:Locator,type:string,id:number,x:number,y:number){await handle.dispatchEvent(type,{pointerId:id,pointerType:'touch',isPrimary:true,button:0,buttons:type==='pointerup'?0:1,clientX:x,clientY:y,bubbles:true});}
for(const engine of ['chrome','webkit'] as const){
 it(`${engine}: opening a bottom project brings management and confirmation into the sidebar viewport`,async()=>{
  const f=await fixture(engine,'local',18);try{const page=await f.open(),tree=page.getByLabel('App 项目与会话',{exact:true});
   const selected=await page.getByLabel('当前会话').innerText();
   await tree.evaluate(el=>el.scrollTop=el.scrollHeight);
   await page.getByRole('button',{name:'管理项目 项目附加17',exact:true}).click();
   const inside=async(name:string)=>page.getByRole('dialog',{name,exact:true}).evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest('.codex-sidebar-tree')!.getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom;});
   await expect.poll(()=>inside('管理项目 项目附加17')).toBe(true);
   await page.getByRole('button',{name:'移除项目…',exact:true}).click();
   await expect.poll(()=>inside('移除项目 项目附加17')).toBe(true);
   expect(f.writes()).toBe(0);expect(await page.getByLabel('当前会话').innerText()).toBe(selected);
   expect(await page.evaluate(()=>document.scrollingElement?.scrollTop??0)).toBe(0);
   await page.getByRole('button',{name:'取消',exact:true}).click();
  }finally{await f.close();}
 },30000);
 it(`${engine}: an expired observation deadline immediately exposes the original receipt without retry`,async()=>{
  const f=await fixture(engine,'cloud');try{const page=await f.open();await page.clock.install();f.hold();await move(page,'项目丙','置顶');await expect.poll(()=>f.held()).toBe(true);
   await page.clock.fastForward(30001);await page.getByRole('button',{name:'核对原排序',exact:true}).waitFor();expect(f.writes()).toBe(1);expect(f.store.directory().projects[0].id).toBe(f.projects[2].id);
   f.release();await page.getByRole('button',{name:'核对原排序',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'核对原排序',exact:true}).count()).toBe(0);expect(f.writes()).toBe(1);
  }finally{await f.close();}
 },25000);
 for(const status of [409,504])it(`${engine}: response ${status} with an unresolved receipt immediately fences sorting without reload`,async()=>{
  const f=await fixture(engine,'cloud');try{const page=await f.open();f.uncertain(status);await move(page,'项目丙','置顶');
   await page.getByRole('button',{name:'核对原排序',exact:true}).waitFor();expect(f.writes()).toBe(1);expect(await page.getByRole('button',{name:'拖动项目 项目甲 排序',exact:true}).isDisabled()).toBe(true);
   await page.getByRole('button',{name:'核对原排序',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'核对原排序',exact:true}).count()).toBe(0);expect(f.writes()).toBe(1);
  }finally{await f.close();}
 },25000);
 it(`${engine}: menu sorting persists across reload and another connected page`,async()=>{
  const f=await fixture(engine);
  try{const page=await f.open();await page.getByRole('button',{name:/^保留会话/}).first().click();
   await move(page,'项目丙','置顶');await expect.poll(()=>names(page)).toEqual(['项目丙','项目甲','项目乙']);
   await move(page,'项目丙','下移');await expect.poll(()=>names(page)).toEqual(['项目甲','项目丙','项目乙']);
   await move(page,'项目乙','上移');await expect.poll(()=>names(page)).toEqual(['项目甲','项目乙','项目丙']);
   await page.reload();await expect.poll(()=>names(page)).toEqual(['项目甲','项目乙','项目丙']);
   const other=await f.open();await move(page,'项目丙','置顶');await other.reload();await expect.poll(()=>names(other)).toEqual(['项目丙','项目甲','项目乙']);
   expect(f.store.getSession(f.store.directory().sessions[0].id)?.projectId).toBe(f.projects[0].id);
   expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
  }finally{await f.close();}
 },30000);
 it(`${engine}: mouse drag changes only order; cancel and filters never save`,async()=>{
  const f=await fixture(engine);try{const page=await f.open();await page.setViewportSize({width:1280,height:844});const selectedBefore=await page.getByLabel('当前会话').innerText(),handle=page.getByRole('button',{name:'拖动项目 项目丙 排序',exact:true}),from=(await handle.boundingBox())!,target=(await page.locator('[data-project-order-id]').first().boundingBox())!;
   await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();await page.mouse.move(target.x+60,target.y+3,{steps:8});await page.mouse.up();
   await expect.poll(()=>names(page)).toEqual(['项目丙','项目甲','项目乙']);expect(await page.getByLabel('当前会话').innerText()).toBe(selectedBefore);
   const h=(await handle.boundingBox())!;await page.mouse.move(h.x+4,h.y+4);await page.mouse.down();await page.mouse.move(385,800);await page.mouse.up();expect(f.writes()).toBe(1);
   await page.getByLabel('筛选项目').fill('项目');expect(await handle.isDisabled()).toBe(true);await page.getByRole('button',{name:'管理项目 项目丙',exact:true}).click();expect(await page.getByRole('button',{name:'下移',exact:true}).isDisabled()).toBe(true);
  }finally{await f.close();}
 },30000);
 it(`${engine}: touch requires a long press and supports pointer cancellation`,async()=>{
  const f=await fixture(engine);try{const page=await f.open();await page.setViewportSize({width:820,height:844});const handle=page.getByRole('button',{name:'拖动项目 项目丙 排序',exact:true}),from=(await handle.boundingBox())!,to=(await page.locator('[data-project-order-id]').first().boundingBox())!;
   await touch(handle,'pointerdown',51,from.x+10,from.y+10);await touch(handle,'pointermove',51,to.x+60,to.y+3);await touch(handle,'pointerup',51,to.x+60,to.y+3);expect(f.writes()).toBe(0);
   await touch(handle,'pointerdown',52,from.x+10,from.y+10);await page.waitForTimeout(400);await touch(handle,'pointermove',52,to.x+60,to.y+3);await touch(handle,'pointercancel',52,to.x+60,to.y+3);expect(f.writes()).toBe(0);
   await touch(handle,'pointerdown',53,from.x+10,from.y+10);await page.waitForTimeout(400);await touch(handle,'pointermove',53,to.x+60,to.y+3);await touch(handle,'pointerup',53,to.x+60,to.y+3);
   await expect.poll(()=>names(page)).toEqual(['项目丙','项目甲','项目乙']);expect(f.writes()).toBe(1);
  }finally{await f.close();}
 },30000);
 it(`${engine}: cloud lost receipts are checked once and conflicts refresh confirmed order`,async()=>{
  const f=await fixture(engine,'cloud');try{const page=await f.open();f.lose();await move(page,'项目丙','置顶');await page.getByRole('button',{name:'核对原排序',exact:true}).waitFor();expect(f.writes()).toBe(1);
   await page.reload();await page.getByRole('button',{name:'核对原排序',exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'核对原排序',exact:true}).count()).toBe(0);expect(f.writes()).toBe(1);
   f.conflict();await move(page,'项目乙','置顶');await expect.poll(()=>names(page)).toEqual(['项目甲','项目丙','项目乙']);expect(f.writes()).toBe(2);
   await page.getByRole('button',{name:'断开连接',exact:true}).click();expect(await page.getByRole('button',{name:'拖动项目 项目甲 排序',exact:true}).isDisabled()).toBe(true);
   await page.getByRole('button',{name:'重新连接',exact:true}).click();f.old();await page.reload();await expect.poll(()=>page.getByRole('button',{name:/拖动项目/}).count()).toBe(0);
  }finally{await f.close();}
 },35000);
 it(`${engine}: direct transport saves project order`,async()=>{
  const f=await fixture(engine,'direct');try{const page=await f.open();await move(page,'项目丙','置顶');await expect.poll(()=>names(page)).toEqual(['项目丙','项目甲','项目乙']);expect(f.store.directory().projects[0].id).toBe(f.projects[2].id);}finally{await f.close();}
 },30000);
 it(`${engine}: ordinary list scrolling and edge dragging stay inside the sidebar`,async()=>{
  const f=await fixture(engine,'local',18);try{const page=await f.open(),tree=page.getByLabel('App 项目与会话',{exact:true}),bounds=(await tree.boundingBox())!;
   await page.mouse.move(bounds.x+100,bounds.y+100);await page.mouse.wheel(0,320);await expect.poll(()=>tree.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
   await tree.evaluate(el=>el.scrollTop=0);const handle=page.getByRole('button',{name:'拖动项目 项目甲 排序',exact:true}),from=(await handle.boundingBox())!;
   await page.mouse.move(from.x+10,from.y+10);await page.mouse.down();await page.mouse.move(bounds.x+100,bounds.y+bounds.height-5,{steps:5});
   await expect.poll(()=>tree.evaluate(el=>el.scrollTop)).toBeGreaterThan(30);await page.mouse.move(385,835);await page.mouse.up();
   expect(f.writes()).toBe(0);expect(await page.evaluate(()=>document.scrollingElement?.scrollTop??0)).toBe(0);
  }finally{await f.close();}
 },30000);
 it(`${engine}: the new ordering menu still removes an empty group and restores it`,async()=>{
  const f=await fixture(engine);try{const page=await f.open();await page.getByRole('button',{name:'管理项目 项目乙',exact:true}).click();await page.getByRole('button',{name:'移除项目…',exact:true}).click();await page.getByRole('button',{name:'移除项目，保留会话',exact:true}).click();
   await expect.poll(()=>names(page)).toEqual(['项目甲','项目丙']);await page.getByRole('button',{name:'撤销移除',exact:true}).click();await expect.poll(()=>names(page)).toEqual(['项目甲','项目乙','项目丙']);
   expect(f.store.directory().sessions).toHaveLength(1);
  }finally{await f.close();}
 },30000);
}
