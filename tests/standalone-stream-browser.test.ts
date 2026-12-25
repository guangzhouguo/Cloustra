import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import {randomUUID,createHash} from 'node:crypto';
import {DirectManager} from '../src/server/direct-manager';
import {bindBrowserStream} from '../src/server/browser/stream/session';
import type {BrowserOwner} from '../src/shared/chrome-browser';

test.each(['cloud','direct'] as const)('real Chromium source streams an unfinished styled document locally via %s',async transport=>{
 const directory=await mkdtemp(join(tmpdir(),'butler-stream-browser-')),service=new StandaloneBrowserService({profileDir:join(directory,'profile')});
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false},owner:BrowserOwner=transport==='direct'?{kind:'paired',...principal}:{kind:'local'};
 const manager=transport==='direct'?new DirectManager({config:{enabled:true,stunServers:[]},authorize:p=>JSON.stringify(p)===JSON.stringify(principal)?{csrfToken:'fixture'}:null,execute:async()=>({status:200,body:{}}),business:{execute:async()=>({kind:'json',status:200,body:{ok:true}}),browser:(wire,context)=>bindBrowserStream(wire,{open:(scope,guard)=>service.stream(owner,scope,guard)},()=>{try{context.assertAuthorized();return true;}catch{return false;}})}}):undefined;
 const stylesheet='h1{color:rgb(17, 34, 51);font-size:28px}'+'.unused{display:block}'.repeat(80000),stylesheetBytes=Buffer.byteLength(stylesheet);
 let finish=()=>{};const source=createServer((req,res)=>{if(req.url==='/style.css'){res.writeHead(200,{'Content-Type':'text/css','Cache-Control':'max-age=3600'});res.end(stylesheet);return;}res.setHeader('Content-Type','text/html');res.write('<!doctype html><link rel="stylesheet" href="/style.css"><title>early page</title><body><h1>early styled content</h1><p style="height:2200px">local scroll</p>');finish=()=>res.end('<p>finished response</p>');});
 await new Promise<void>(r=>source.listen(0,'127.0.0.1',r));let ui:Awaited<ReturnType<typeof dailyChromeUi>>|undefined,browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 try{
  const url=`http://127.0.0.1:${(source.address() as {port:number}).port}`;
  const opened=await service.open(owner,{requestId:randomUUID(),url});
  ui=await dailyChromeUi(service,{stream:transport==='cloud',optimizeDeps:['react','zod','fflate','@noble/hashes/sha2.js']});browser=await chromium.launch();const page=await browser.newPage({viewport:{width:390,height:844}});let topNavigations=0;page.on('framenavigated',frame=>{if(frame===page.mainFrame())topNavigations++;});
  await page.addInitScript(({scope,direct})=>{(window as any).__standaloneScope=JSON.parse(sessionStorage.getItem('standalone-scope')??JSON.stringify(scope));(window as any).__standaloneDirect=direct;},{scope:{tabId:opened.tabId,documentId:opened.documentId,leaseId:opened.leaseId!},direct:transport==='direct'});
  if(manager)await page.route('**/api/direct/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname,body=req.postData()?req.postDataJSON():undefined,json=(value:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
   if(path==='/api/direct/capabilities')return json(manager.capabilities());
   if(path==='/api/direct/peers')return json(await manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes}),201);
   const id=path.split('/')[4];if(path.endsWith('/signal'))return json(await manager.signal(principal,id,body));if(req.method()==='DELETE'){manager.remove(principal,id);return route.fulfill({status:204});}return route.abort();
  });
  const rpcs:string[]=[];page.on('request',r=>{if(r.url().includes('/api/browser/chrome/'))rpcs.push(r.url());});
  await page.goto(ui.origin+'/tests/fixtures/standalone-stream.html');const frame=page.frameLocator('iframe');
  await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toContain('early styled content');
  await expect.poll(()=>frame.locator('h1').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  expect(service.list(owner).tabs[0].loading).toBe(true);expect(rpcs).toEqual([]);
  const ownPage=await page.locator('iframe').elementHandle(),receiver=await ownPage!.contentFrame();const before=await receiver!.evaluate(()=>scrollY);await receiver!.evaluate(()=>scrollTo(0,600));await expect.poll(()=>receiver!.evaluate(()=>scrollY)).toBeGreaterThan(before);
  const sourceOwner=owner.kind==='local'?'local':JSON.stringify(['paired',owner.computerId,owner.sessionId,owner.origin]);
  const remotePosition=await service.source.call(sourceOwner,opened.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'scrollY',returnByValue:true}}) as any;expect(remotePosition.result.value).toBe(0);
  finish();await expect.poll(()=>frame.locator('body').textContent()).toContain('finished response');
  expect(await page.evaluate(()=>(window as any).__streamError)).toBeUndefined();const metrics=await page.evaluate(()=>(window as any).__streamMetrics);expect(metrics.bytes).toBeGreaterThan(0);expect(metrics.transport).toBe(transport);
  expect(topNavigations,'Vite must not reload a live stream fixture and reset its transfer metrics').toBe(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).__streamMetrics?.resourceBytes)).toBeGreaterThan(1000000);
  await expect.poll(()=>page.evaluate(async()=>{const {documentReadCache}=await(new Function('return import("/src/client/document-read-cache.ts")'))();return (await documentReadCache.read('/api/browser/cache/resources/index'))?.length??0;})).toBeGreaterThan(0);
  const reference={id:randomUUID(),url:url+'/style.css',mime:'text/css',size:stylesheetBytes,sha256:createHash('sha256').update(stylesheet).digest('hex')};
  // Verify actual persisted bytes independently of the optional 100 ms streaming lookup.
  const verifiedBytes=await page.evaluate(async ref=>{const {BrowserAssetCache}=await(new Function('return import("/src/client/chrome-browser/asset-cache.ts")'))();const cache=new BrowserAssetCache(()=>{});try{return (await cache.readVerified(ref))?.bytes.length??0;}finally{cache.dispose();}},reference);
  expect(verifiedBytes).toBe(stylesheetBytes);
  expect(topNavigations,'The first transfer must finish without an optimizer reload').toBe(1);
  const next=await service.open(owner,{requestId:randomUUID(),url});
  await page.evaluate(scope=>sessionStorage.setItem('standalone-scope',JSON.stringify(scope)),{tabId:next.tabId,documentId:next.documentId,leaseId:next.leaseId});
  await page.reload();await expect.poll(async()=>await page.evaluate(()=>(window as any).__streamError)||await page.frameLocator('iframe').locator('h1').evaluate(n=>getComputedStyle(n).color),{timeout:15000}).toBe('rgb(17, 34, 51)');
  // Slow disk/hash verification may legitimately fall back to the same owned resource.
  await expect.poll(()=>page.evaluate(()=>{const m=(window as any).__streamMetrics;return m?m.cachedBytes+m.resourceBytes:0;})).toBe(stylesheetBytes);
  expect(await page.evaluate(()=>(window as any).__streamError)).toBeUndefined();expect(rpcs).toEqual([]);
 }finally{finish();await browser?.close();await manager?.close();await ui?.close();await service.close();source.closeAllConnections();await new Promise<void>(r=>source.close(()=>r()));await rm(directory,{recursive:true,force:true});}
},40000);
