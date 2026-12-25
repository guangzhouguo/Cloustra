import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser} from 'playwright-core';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
let vite:ViteDevServer,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as any).port}`;},30000);
afterAll(async()=>{await vite?.close();});
for(const agent of ['codex','zcode','antigravity'])for(const engine of ['chromium','webkit'] as const)it(`${engine} ${agent}: independent phone/project and desktop/office caches share reads while preserving the next completion`,async()=>{
 const browser:Browser=await (engine==='chromium'?chromium.launch({channel:'chrome',headless:true}):webkit.launch({headless:true}));
 const dir=mkdtempSync(join(tmpdir(),'read-sync-browser-')),store=new WorkspaceStore(join(dir,'workspace.db'));
 try{
  const phone=await browser.newPage({viewport:{width:390,height:844}}),desktop=await browser.newPage({viewport:{width:1440,height:1000}});
  for(const page of [phone,desktop])await page.route('**/api/workspace/session-reads',async route=>{await route.fulfill({json:route.request().method()==='POST'?store.mergeSessionReads(route.request().postDataJSON()):store.sessionReads()});});
  const view=origin+'/tests/fixtures/session-attention.html?agent='+agent;
  await phone.goto(view+(agent==='codex'?'':'&workspace'));await desktop.goto(view+'&workspace');
  for(const page of [phone,desktop]){
   await expect.poll(()=>page.getByRole('status').textContent()).toBe('running');
   expect(await page.getByRole('img',{name:'运行中',exact:true}).count()).toBe(1);
   await page.getByText('完成',{exact:true}).click();
   await expect.poll(()=>page.getByRole('status').textContent()).toBe('unread');
   expect(await page.getByRole('img',{name:'任务已完成，未查看',exact:true}).count()).toBe(1);
   expect(await page.locator('.session-running-badge').count()).toBe(0);
  }
  await phone.getByText('阅读',{exact:true}).click();await expect.poll(()=>desktop.getByRole('status').textContent(),{timeout:12000}).toBe('read');
  await desktop.reload();await desktop.getByText('完成',{exact:true}).click();await expect.poll(()=>desktop.getByRole('status').textContent()).toBe('read');
  for(const page of [phone,desktop]){await page.getByText('下一轮',{exact:true}).click();await expect.poll(()=>page.getByRole('status').textContent()).toBe('running');await page.getByText('完成',{exact:true}).click();await expect.poll(()=>page.getByRole('status').textContent()).toBe('unread');}
  await desktop.getByText('阅读',{exact:true}).click();await expect.poll(()=>phone.getByRole('status').textContent(),{timeout:12000}).toBe('read');
 }finally{await browser.close();store.close();rmSync(dir,{recursive:true,force:true});}
},40000);
for(const engine of ['chromium','webkit'] as const)it(`${engine}: publishes a read even when the phone immediately leaves, then refreshes a returning office`,async()=>{
 const browser=await (engine==='chromium'?chromium.launch({channel:'chrome',headless:true}):webkit.launch({headless:true}));
 const dir=mkdtempSync(join(tmpdir(),'read-sync-leave-')),store=new WorkspaceStore(join(dir,'workspace.db'));
 try{
  const phone=await browser.newPage(),desktop=await browser.newPage();
  for(const page of [phone,desktop])await page.route('**/api/workspace/session-reads',async route=>route.fulfill({json:route.request().method()==='POST'?store.mergeSessionReads(route.request().postDataJSON()):store.sessionReads()}));
  for(const [page,suffix] of [[phone,''],[desktop,'?workspace']] as const){await page.goto(origin+'/tests/fixtures/session-attention.html'+suffix);await page.getByText('完成',{exact:true}).click();await expect.poll(()=>page.getByRole('status').textContent()).toBe('unread');}
  await desktop.getByText('后台',{exact:true}).click();
  await phone.getByText('阅读后离开',{exact:true}).click();
  await expect.poll(()=>store.sessionReads().receipts,{timeout:2500}).toEqual([{sessionId:'codex:native-thread',turnId:'turn-1',ordinal:1}]);
  await desktop.getByText('返回',{exact:true}).click();
  await expect.poll(()=>desktop.getByRole('status').textContent(),{timeout:2000}).toBe('read');
 }finally{await browser.close();store.close();rmSync(dir,{recursive:true,force:true});}
},30000);

it('uploads a newly viewed completion while the initial shared-state read is still pending',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const dir=mkdtempSync(join(tmpdir(),'read-sync-slow-')),store=new WorkspaceStore(join(dir,'workspace.db'));
 let release!:()=>void;const stalled=new Promise<void>(resolve=>{release=resolve;});let reading=false;
 try{
  const page=await browser.newPage();
  await page.route('**/api/workspace/session-reads',async route=>{
   if(route.request().method()==='GET'){reading=true;await stalled;}
   await route.fulfill({json:route.request().method()==='POST'?store.mergeSessionReads(route.request().postDataJSON()):store.sessionReads()});
  });
  await page.goto(origin+'/tests/fixtures/session-attention.html');await expect.poll(()=>reading).toBe(true);
  await page.getByText('完成',{exact:true}).click();await page.getByText('阅读',{exact:true}).click();
  await expect.poll(()=>store.sessionReads().receipts,{timeout:2000}).toHaveLength(1);
 }finally{release();await browser.close();store.close();rmSync(dir,{recursive:true,force:true});}
},30000);

it('finishes the already-issued read acknowledgement when the session view unmounts',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 let release!:()=>void;const stalled=new Promise<void>(resolve=>{release=resolve;});let writing=false,finished=false;
 try{
  const page=await browser.newPage();
  await page.route('**/api/workspace/session-reads',async route=>{
   const post=route.request().method()==='POST';if(post){writing=true;await stalled;}
   await route.fulfill({json:post?route.request().postDataJSON():{receipts:[]}});
  });
  page.on('requestfinished',request=>{if(request.method()==='POST'&&request.url().endsWith('/session-reads'))finished=true;});
  await page.goto(origin+'/tests/fixtures/session-attention.html');
  await page.getByText('完成',{exact:true}).click();await page.getByText('阅读',{exact:true}).click();await expect.poll(()=>writing).toBe(true);
  await page.getByText('切换到其他视图',{exact:true}).click();release();
  await expect.poll(()=>finished,{timeout:2000}).toBe(true);
 }finally{release();await browser.close();}
},30000);

for(const engine of ['chromium','webkit'] as const)it(`${engine}: only a focused conversation can acknowledge the visible final reply`,async()=>{
 const browser=await (engine==='chromium'?chromium.launch({channel:'chrome',headless:true}):webkit.launch());
 try{
  for(const agent of ['codex','antigravity','zcode']){
   const page=await browser.newPage();
   const reads:unknown[]=[];
   await page.route('**/api/workspace/session-reads',route=>{
    if(route.request().method()==='POST')reads.push(...route.request().postDataJSON().receipts);
    return route.fulfill({json:{receipts:reads}});
   });
   await page.goto(origin+'/tests/fixtures/session-attention.html?workspace&liveReply&agent='+agent);
   await page.getByText('最终回复',{exact:true}).waitFor();
   await page.evaluate(()=>Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false}));
   await page.getByText('完成',{exact:true}).click();
   await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   expect(await page.locator('.session-unread-dot').count(),agent).toBe(1);
   expect(reads).toHaveLength(0);
   await page.evaluate(()=>{
    Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});
    window.dispatchEvent(new Event('focus'));
   });
   await expect.poll(()=>reads.length).toBe(1);
   expect(await page.locator('.session-unread-dot').count()).toBe(0);
   await page.close();
  }
 }finally{await browser.close();}
},30000);
