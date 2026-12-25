import {it,expect} from 'vitest';import express from 'express';import {createServer as httpServer} from 'node:http';import {createServer} from 'vite';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {existsSync} from 'node:fs';import {execFileSync} from 'node:child_process';import sharp from 'sharp';import {chromium,webkit} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111';
for(const [name,engine]of [['Chrome',chromium],['WebKit',webkit]]as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: automatically loads the visible original while preserving ink, zoom and scroll, and honors manual preview`,async()=>{
 const home=await mkdtemp(join(tmpdir(),'auto-quality-')),source=join(home,'photo.png');await writeFile(source,await sharp({create:{width:3200,height:2400,channels:3,background:'white'}}).png().toBuffer());const documents=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')}),doc=await documents.open(thread,source);await documents.history(thread,doc.id);
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address()as {port:number}).port}`}},logLevel:'silent'});await vite.listen();const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
 try{const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(7000);let count=0,release!:()=>void;const gate=new Promise<void>(r=>release=r);await page.route('**/*quality=original',async route=>{count++;await gate;await route.continue();});
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`);await page.getByRole('button',{name:'打开文档',exact:true}).click();await expect.poll(()=>page.locator('.uw-document-preview-image').evaluateAll(items=>items.some(img=>(img as HTMLImageElement).naturalWidth>0)),{timeout:7000}).toBe(true);expect(count).toBe(0);await page.getByLabel('缩放',{exact:true}).selectOption('150');await expect.poll(()=>count,{timeout:4000}).toBe(1);
  const scroll=page.locator('.uw-document-canvas-scroll');await page.getByRole('button',{name:'自由画笔',exact:true}).click();const box=(await page.locator('.uw-document-page').boundingBox())!;await page.mouse.move(box.x+40,box.y+40);await page.mouse.down();await page.mouse.move(box.x+110,box.y+70,{steps:5});await page.mouse.up();await expect.poll(()=>page.locator('.uw-document-ink').count()).toBe(1);const top=await scroll.evaluate(el=>el.scrollTop);release();await expect.poll(()=>page.locator('.uw-document-original-image.is-ready').count()).toBe(1);expect(await page.getByLabel('缩放',{exact:true}).inputValue()).toBe('150');expect(await scroll.evaluate(el=>el.scrollTop)).toBe(top);expect(await page.locator('.uw-document-ink').count()).toBe(1);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));});await expect.poll(()=>page.locator('.uw-document-original-image').count()).toBe(0);expect(await page.locator('.uw-document-ink').count()).toBe(1);await page.evaluate(()=>{delete(document as unknown as {hidden?:boolean}).hidden;document.dispatchEvent(new Event('visibilitychange'));});await expect.poll(()=>page.locator('.uw-document-original-image.is-ready').count(),{timeout:800}).toBe(1);expect(count).toBe(1);
  const switchSurface=(active:boolean)=>page.evaluate(async value=>{
   const visibility=await(new Function('return import("/src/client/app-surface-visibility.ts")'))();
   visibility.setAppSurfaceActive(value);
  },active);
  await switchSurface(false);await expect.poll(()=>page.locator('.uw-document-original-image').count()).toBe(0);
  await switchSurface(true);await expect.poll(()=>page.locator('.uw-document-original-image.is-ready').count()).toBe(1);
  expect(count).toBe(1);
  await page.getByRole('button',{name:'切回预览',exact:true}).click();await page.waitForTimeout(1300);expect(count).toBe(1);expect(await page.locator('.uw-document-original-image').count()).toBe(0);expect(await page.locator('.uw-document-ink').count()).toBe(1);await page.getByRole('button',{name:'加载原图',exact:true}).click();await expect.poll(()=>page.locator('.uw-document-original-image.is-ready').count()).toBe(1);await page.evaluate(()=>window.dispatchEvent(new Event('fixture-revoke-access')));await expect.poll(()=>page.locator('.uw-document-original-image').count()).toBe(0);
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});}
// Playwright can spend 30 seconds shutting down Chrome after the assertions finish.
},60000);
for(const legacy of [false,true])it(`does not download HD for merely preloaded PDF pages and keeps a preview after failure (legacy=${legacy})`,async()=>{
 const home=await mkdtemp(join(tmpdir(),'auto-quality-pdf-')),source=join(home,'paper.pdf'),python=resolve('.local/pdf-editor-venv/bin/python');execFileSync(python,['-c','import pymupdf,sys\nd=pymupdf.open()\nfor i in range(6):\n p=d.new_page(width=600,height=800);p.insert_text((40,60),"Page "+str(i+1))\nd.save(sys.argv[1])',source]);const documents=new UwDocuments({directory:join(home,'docs'),python}),doc=await documents.open(thread,source);await documents.history(thread,doc.id);const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address()as {port:number}).port}`}},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const requests:number[]=[];
  await page.route('**/*quality=original',async route=>{
   const number=Number(/pages\/(\d+)\/image/.exec(route.request().url())![1]);
   requests.push(number);
   if(requests.length===1){
    // A complete HTTP response may still contain an unreadable document.
    await route.fulfill(legacy?{status:503,json:{error:'temporary'}}:{contentType:'application/pdf',body:'%PDF-1.3\ntruncated'});
   }else if(legacy){
    const image=await documents.png(thread,doc.id,number,0,true);
    await route.fulfill({contentType:'image/png',body:image.bytes});
   }else await route.continue();
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`);
  const open=page.getByRole('button',{name:'打开文档',exact:true});
  const close=page.getByRole('button',{name:'关闭文件编辑器',exact:true});
  const retry=page.getByRole('button',{name:'重试高清页',exact:true});
  const painted=page.locator(legacy?'img.uw-document-original-image.is-ready':'.uw-document-original-image.is-ready canvas');
  await open.click();
  await retry.waitFor({timeout:6000});
  expect(requests).toEqual([1]);
  expect(await page.locator('.uw-document-preview-image').first().evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await retry.click();
  await expect.poll(()=>painted.count(),{timeout:10000}).toBe(1);
  expect(requests).toEqual([1,1]);
  if(legacy){
   const second=page.locator('.uw-document-sheet[data-document-page="2"]');
   await second.scrollIntoViewIfNeeded();
   await second.getByRole('button',{name:'加载高清页',exact:true}).click();
   await expect.poll(()=>requests.at(-1)).toBe(2);
   await expect.poll(()=>second.locator('img.uw-document-original-image.is-ready').count()).toBe(1);
  }else{
   await close.click();
   const previewPath=(await documents.page(thread,doc.id,1,0,true)).imageUrl;
   await page.evaluate(async path=>{
    const {documentReadCache}=await new Function('return import("/src/client/document-read-cache.ts")')();
    await documentReadCache.invalidate([path]);
   },previewPath);
   await page.route(url=>url.pathname.endsWith('/pages/1/image')&&!url.searchParams.has('quality'),route=>route.fulfill({status:503,body:'preview unavailable'}));
   const start=Date.now();
   await open.click();
   await expect.poll(()=>painted.count(),{timeout:8000,interval:30}).toBe(1);
   expect(Date.now()-start).toBeLessThan(900);
   expect(requests).toEqual([1,1]);
   expect(await page.locator('.uw-document-page-status[role=alert]').count()).toBe(0);
   await page.getByRole('button',{name:'切回预览',exact:true}).click();
   const first=page.locator('.uw-document-sheet[data-document-page="1"]');
   await first.getByRole('button',{name:'加载高清页',exact:true}).click();
   await expect.poll(()=>painted.count()).toBe(1);
   expect(requests).toEqual([1,1]);

   // Old clients persisted the PDF before decoding it. Recover even when
   // that legacy entry and the low-resolution preview both fail.
   await close.click();
   await page.evaluate(async path=>{
    const {documentReadCache}=await new Function('return import("/src/client/document-read-cache.ts")')();
    await documentReadCache.remember(path+'&quality=original',new Blob(['broken'],{type:'application/pdf'}));
   },previewPath);
   await open.click();
   await retry.waitFor();
   expect(requests).toEqual([1,1]);
   await retry.click();
   await expect.poll(()=>painted.count()).toBe(1);
   expect(requests).toEqual([1,1,1]);
   await close.click();
   await open.click();
   await expect.poll(()=>painted.count()).toBe(1);
   expect(requests).toEqual([1,1,1]);
  }
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await documents.close();await rm(home,{recursive:true,force:true});}
// Keep the original request/response deadlines; reserve time for Chrome process cleanup.
},60000);

it('reads a small image once and lets the user request a large original before its preview arrives',async()=>{
 const home=await mkdtemp(join(tmpdir(),'image-variants-'));
 const documents=new UwDocuments({directory:join(home,'docs'),python:resolve('.local/pdf-editor-venv/bin/python')});
 const large=await documents.openBytes(thread,await sharp({create:{width:3200,height:2400,channels:3,background:'seagreen'}}).jpeg().toBuffer(),'large.jpg');
 const small=await documents.openBytes(thread,await sharp({create:{width:500,height:320,channels:3,background:'seagreen'}}).jpeg().toBuffer(),'small.jpg');
 const app=express();app.use(express.json());app.use('/api/uw',uwDocumentRoutes({documents}));
 const api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));
 const vite=await createServer({cacheDir:join(home,'vite'),server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':`http://127.0.0.1:${(api.address()as {port:number}).port}`}},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  for(const doc of [large,small]){
   const page=await browser.newPage(),reads:string[]=[];
   page.on('request',req=>{const url=new URL(req.url());if(url.pathname.endsWith('/pages/1/image'))reads.push(url.searchParams.get('quality')??'preview');});
   let resume!:()=>void;
   const gate=new Promise<void>(resolve=>{resume=resolve;});
   await page.route('**/*quality=compact',async route=>{await gate;await route.continue().catch(()=>{});});
   const sizeFailure=doc===small?page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/page-sizes')&&response.status()===503):undefined;
   if(doc===small)await page.route('**/page-sizes*',route=>route.fulfill({status:503,json:{error:'测试尺寸读取中断'}}),{times:1});
   try{
    await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/document-history.html?document=${doc.id}`);
    await page.getByRole('button',{name:'打开文档',exact:true}).click();
    if(doc===small){
     // Local transient reads are quiet. Wait for the failed response before
     // exercising the existing foreground-recovery path.
     await sizeFailure;
     await page.evaluate(async()=>{
      const visibility=await(new Function('return import("/src/client/app-surface-visibility.ts")'))();
      visibility.setAppSurfaceActive(false);
     });
     await page.evaluate(async()=>{
      const visibility=await(new Function('return import("/src/client/app-surface-visibility.ts")'))();
      visibility.setAppSurfaceActive(true);
     });
    }
    if(doc===large){
     await expect.poll(()=>reads).toEqual(['compact']);
     await page.getByRole('button',{name:'加载原图',exact:true}).click();
    }
    const img=page.locator('img.uw-document-original-image.is-ready');
    await img.waitFor({timeout:7000});
    expect(await img.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(doc===large?3200:500);
    expect(reads).toEqual(doc===large?['compact','original']:['original']);
   }finally{resume();await page.close();}
  }
 }finally{await browser.close();await vite.close();api.closeAllConnections();await new Promise<void>(done=>api.close(()=>done()));await rm(home,{recursive:true,force:true});}
},30000);
