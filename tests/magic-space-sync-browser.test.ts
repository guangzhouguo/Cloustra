import{it,expect}from'vitest';import{createServer}from'vite';import{chromium}from'playwright-core';
it('shows registered images before a slow source reconciliation completes',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 let release:()=>void=()=>{};
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const blocked=new Promise<void>(resolve=>{release=resolve;});let checks=0;
  const doc={id:'22222222-2222-4222-8222-222222222222',threadId:'11111111-1111-4111-8111-111111111111',name:'作品.png',kind:'image',pageCount:1,revision:0,sourcePath:'/session/files/作品.png',downloadUrl:'/api/source'};
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/refresh')){checks++;await blocked;}
   if(path.endsWith('/image'))return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')});
   return route.fulfill({contentType:'application/json',body:JSON.stringify({items:[doc]})});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/magic-space-sync.html`,{waitUntil:'domcontentloaded'});
  await expect.poll(()=>page.getByRole('button',{name:'在 Magic Space 阅读并标注 作品.png',exact:true}).isVisible(),{timeout:5000}).toBe(true);
  await expect.poll(()=>checks).toBe(1);
  await expect.poll(()=>page.getByRole('img',{name:'作品.png 第一页'}).evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBeGreaterThan(0);
 }finally{release();await browser.close();await server.close();}
},45000);

it.each([false,true])('does not refresh an idle or closed M space, and resumes its pending first check (offline=%s)',async offline=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);let checks=0;await page.clock.install();if(offline)await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false,configurable:true}));await page.route('**/api/**',route=>{if(new URL(route.request().url()).pathname.endsWith('/refresh'))checks++;return route.fulfill({contentType:'application/json',body:JSON.stringify({items:[]})});});await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/magic-space-sync.html`);if(offline){expect(checks).toBe(0);await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{value:true,configurable:true});window.dispatchEvent(new Event('online'));});}await expect.poll(()=>checks).toBe(1);await page.getByRole('button',{name:'同步 Magic Space 源文件',exact:true}).waitFor();await page.clock.fastForward(120000);expect(checks).toBe(1);
 await page.evaluate(()=>{(window as any).syncFixture.dispatchSyncReconnect();(window as any).syncFixture.dispatchSyncEvent({type:'documents.changed'});window.dispatchEvent(new Event('pageshow'));window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'));});await page.clock.fastForward(60000);expect(checks).toBe(1);
 await page.evaluate(()=>(window as any).syncFixture.dispatchSyncEvent({type:'documents.changed',threadId:'11111111-1111-4111-8111-111111111111'}));await page.clock.fastForward(250);await expect.poll(()=>checks).toBe(2);await page.getByRole('button',{name:'收起测试空间',exact:true}).click();await page.evaluate(()=>(window as any).syncFixture.dispatchSyncEvent({type:'documents.changed',threadId:'11111111-1111-4111-8111-111111111111'}));await page.clock.fastForward(120000);expect(checks).toBe(2);await page.getByRole('button',{name:'打开测试空间',exact:true}).click();await expect.poll(()=>checks).toBe(3);
 }finally{await browser.close();await server.close();}
},30000);

it('retains a real document notification that arrives during manual synchronization',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 let release:()=>void=()=>{};
 try{const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);page.setDefaultNavigationTimeout(30000);let checks=0;const blocked=new Promise<void>(resolve=>{release=resolve;});await page.route('**/api/**',async route=>{if(new URL(route.request().url()).pathname.endsWith('/refresh')){checks++;if(checks===2)await blocked;}return route.fulfill({contentType:'application/json',body:JSON.stringify({items:[]})});});await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/magic-space-sync.html`);await expect.poll(()=>checks).toBe(1);const sync=page.getByRole('button',{name:'同步 Magic Space 源文件',exact:true});await expect.poll(()=>sync.isEnabled()).toBe(true);await sync.click();await expect.poll(()=>checks).toBe(2);await page.evaluate(()=>(window as any).syncFixture.dispatchSyncEvent({type:'documents.changed',threadId:'11111111-1111-4111-8111-111111111111'}));await page.waitForTimeout(350);expect(checks).toBe(2);release();await expect.poll(()=>checks).toBe(3);
 }finally{release();await browser.close();await server.close();}
},20000);
