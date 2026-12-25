import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type WebSocketRoute} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Bootstrap} from '../src/shared/types';

const bootstrap:Bootstrap={csrfToken:'synthetic',settings:{model:'synthetic',baseUrl:'https://synthetic.invalid',credentialConfigured:true,runtime:'synthetic'},system:{hostname:'Synthetic Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:60,cpuCount:8,loadAverage:[0,0,0],totalMemory:1024,freeMemory:512,appRoot:'/synthetic',observedAt:'2026-10-26'},adapters:[],messages:[],tasks:[]};

for(const engine of [chromium,webkit])it(`${engine.name()}: restores an interrupted Mac connection automatically without losing the draft or resending messages`,async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-fast-recovery-'));
 const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  let holdProof=false;const proofIds:string[]=[];
  let available=true,denied=false,deniedReads=0,failedReads=0,successfulReads=0,navigations=0;const sockets:WebSocketRoute[]=[],mutations:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
  await page.routeWebSocket('**/events',socket=>{
   sockets.push(socket);
   socket.onMessage(value=>{const frame=JSON.parse(String(value));if(available&&frame.type==='health.ping'){proofIds.push(frame.id);if(!holdProof)socket.send(JSON.stringify({type:'health.pong',id:frame.id}));}});
   if(available)socket.send(JSON.stringify({type:'health.ready',version:1}));else void socket.close({code:1013,reason:'Synthetic outage'});
  });
  await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;if(request.method()!=='GET')mutations.push(`${request.method()} ${path}`);
   if(path==='/api/mobile/access')return route.fulfill({json:{mode:'public',paired:true,enabled:true}});
   if(path==='/api/bootstrap'){if(denied){deniedReads++;return route.fulfill({status:403,json:{error:'Synthetic authorization rejected'}});}if(available){successfulReads++;return route.fulfill({json:bootstrap});}failedReads++;return route.fulfill({status:503,json:{error:'Synthetic Mac unavailable'}});}
   if(path==='/api/computers')return route.fulfill({json:{computers:[]}});
   return route.fulfill({status:404,json:{error:'Synthetic route unavailable'}});
  });
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/?app=butler`);
  await expect.poll(()=>successfulReads,{timeout:10000}).toBeGreaterThan(0);
  await expect.poll(()=>page.locator('.remote-connection-banner').count()).toBe(0);
  const composer=page.getByLabel('发送给 云舱的消息',{exact:true});await composer.fill('断线后仍保留的草稿');
  await page.evaluate(()=>{(window as Window&{recoveryMarker?:string}).recoveryMarker='same-page';});
  // Exercise the actual useService wiring, including the capability callback
  // and bootstrap recovery path, rather than only the connection supervisor.
  await page.evaluate("(async()=>{const events=await import('/src/client/sync-events.ts');window.catchUpCount=0;events.subscribeSyncEvents('session','*',()=>{window.catchUpCount++;});})()");
  holdProof=true;const oldConnections=sockets.length,oldReads=successfulReads;await sockets.at(-1)!.close({code:1013,reason:'Delayed proof'});
  await page.clock.fastForward(300);
  await expect.poll(()=>sockets.length).toBeGreaterThan(oldConnections);
  await expect.poll(()=>successfulReads).toBeGreaterThan(oldReads);
  const unconfirmed=sockets.at(-1)!;
  unconfirmed.send(JSON.stringify({type:'sync.transport',version:1,operations:['core.health'],files:true}));
  unconfirmed.send(JSON.stringify({type:'session.changed',app:'codex'}));
  await page.waitForTimeout(100);
  expect(await page.evaluate(()=>(window as any).catchUpCount)).toBe(0);
  holdProof=false;unconfirmed.send(JSON.stringify({type:'health.pong',id:proofIds.at(-1)}));
  await expect.poll(()=>page.evaluate(()=>(window as any).catchUpCount)).toBeGreaterThan(0);
  available=false;await sockets.at(-1)!.close({code:1013,reason:'Synthetic outage'});
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  await expect.poll(()=>failedReads).toBeGreaterThan(0);
  await page.clock.fastForward(8500);
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  // Three quiet heartbeat periods, followed by the active probe deadline.
  await page.clock.fastForward(52000);
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  await page.clock.fastForward(10000);
  await expect.poll(()=>page.locator('.remote-connection-banner').innerText()).toContain('正在自动重连');
  expect(failedReads).toBeGreaterThan(0);const reads=successfulReads;available=true;const restoredAt=Date.now();
  await expect.poll(()=>page.locator('.remote-connection-banner').count(),{timeout:6500,interval:100}).toBe(0);
  expect(successfulReads).toBeGreaterThan(reads);expect(Date.now()-restoredAt).toBeLessThan(6500);
  expect(await composer.inputValue()).toBe('断线后仍保留的草稿');
  expect(await page.evaluate(()=>(window as Window&{recoveryMarker?:string}).recoveryMarker)).toBe('same-page');
  expect(navigations).toBe(1);
  denied=true;sockets.at(-1)!.send(JSON.stringify({type:'state.changed'}));
  await expect.poll(()=>deniedReads).toBeGreaterThan(0);const rejectedReads=deniedReads,socketCount=sockets.length;
  await page.clock.fastForward(31000);await page.waitForTimeout(100);
  expect(deniedReads).toBe(rejectedReads);expect(sockets).toHaveLength(socketCount);
  denied=false;await page.locator('.remote-connection-banner').getByRole('button',{name:'重连',exact:true}).click();
  await expect.poll(()=>page.locator('.remote-connection-banner').count()).toBe(0);
  expect(await composer.inputValue()).toBe('断线后仍保留的草稿');
  expect(mutations).toEqual([]);expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();await rm(cacheDir,{recursive:true,force:true});}
},45000);
