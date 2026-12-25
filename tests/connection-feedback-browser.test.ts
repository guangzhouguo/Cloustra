import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type WebSocketRoute} from 'playwright-core';

it.each([chromium,webkit])('%s keeps startup and brief recovery quiet, and distinguishes a failed read from a lost connection',async engine=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'connection-feedback-'));
 const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage();let release!:()=>void;const bootstrapReady=new Promise<void>(r=>release=r);
  let failed=false,available=true,reads=0;const sockets:WebSocketRoute[]=[];
  const bootstrap={csrfToken:'test',settings:{model:'synthetic',baseUrl:'https://synthetic.invalid',credentialConfigured:true,runtime:'synthetic'},system:{hostname:'Synthetic Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:60,cpuCount:8,loadAverage:[0,0,0],totalMemory:1024,freeMemory:512,appRoot:'/synthetic',observedAt:'2026-10-26'},adapters:[],applications:[],messages:[],tasks:[]};
  await page.routeWebSocket('**/events',socket=>{sockets.push(socket);if(available)socket.send(JSON.stringify({type:'heartbeat'}));else void socket.close({code:1013});});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/mobile/access')return route.fulfill({json:{mode:'public',paired:true,enabled:true}});
   if(path==='/api/computers')return route.fulfill({json:{computers:[]}});
   if(path==='/api/bootstrap'){reads++;await bootstrapReady;return route.fulfill({status:failed?503:200,json:failed?{error:'Synthetic read failure'}:bootstrap});}
   return route.fulfill({status:404,json:{error:'Synthetic route'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/?app=butler`);
  await expect.poll(()=>reads,{timeout:10000}).toBeGreaterThan(0);
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  release();await expect.poll(()=>sockets.length,{timeout:10000}).toBeGreaterThan(0);
  failed=true;sockets.at(-1)!.send(JSON.stringify({type:'state.changed'}));
  const initial=reads;await expect.poll(()=>reads).toBeGreaterThan(initial);
  await page.waitForTimeout(9000);
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await expect.poll(()=>page.locator('.remote-connection-banner').count()).toBe(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  failed=false;sockets.at(-1)!.send(JSON.stringify({type:'state.changed'}));
  await expect.poll(()=>page.locator('.remote-connection-banner').count()).toBe(0);
  available=false;await sockets.at(-1)!.close({code:1013});
  await page.waitForTimeout(1000);expect(await page.locator('.remote-connection-banner').count()).toBe(0);
  available=true;await expect.poll(()=>sockets.at(-1)?.url(),{timeout:6000}).toBeTruthy();
  await page.waitForTimeout(3000);expect(await page.locator('.remote-connection-banner').count()).toBe(0);
 }finally{await browser.close();await server.close();await rm(cacheDir,{recursive:true,force:true});}
},40000);
