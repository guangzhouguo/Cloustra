import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,type Locator} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Bootstrap} from '../src/shared/types';

const bootstrap:Bootstrap={csrfToken:'synthetic',settings:{model:'deepseek-v4-flash',baseUrl:'https://synthetic.invalid',credentialConfigured:true,runtime:'synthetic'},system:{hostname:'Synthetic Mac',platform:'darwin',architecture:'arm64',uptimeSeconds:60,cpuCount:8,loadAverage:[0,0,0],totalMemory:1024,freeMemory:512,appRoot:'/synthetic',observedAt:'2026-10-18'},adapters:[],messages:[],tasks:[]};
async function hittable(locator:Locator){
 return locator.evaluate(element=>{const r=element.getBoundingClientRect();return element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});
}

// Reintroducing an overlay notice must fail before the user can lose access to
// the only manual recovery path. Run the real App and its normal CSS through Vite.
it.each([{width:390,preview:false},{width:320,preview:true}])('keeps manual cloud recovery operable after direct failure on a $width px phone (preview=$preview)',async({width,preview})=>{
 // Other browser fixtures optimize a different dependency graph concurrently.
 // Sharing their cache can invalidate this App's React modules with HTTP 504.
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-recovery-vite-'));
 const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width,height:844},isMobile:true,hasTouch:true});let bootstrapReads=0,attempts=0;
  const errors:string[]=[],startup:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  page.on('requestfailed',request=>startup.push(`${new URL(request.url()).pathname}: ${request.failure()?.errorText}`));
  page.on('response',response=>{if(response.status()>=400)startup.push(`${new URL(response.url()).pathname}: ${response.status()}`);});
  await page.routeWebSocket('**/events',socket=>socket.send(JSON.stringify({type:'heartbeat'})));
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/mobile/access')return route.fulfill({json:{mode:'public',paired:true,enabled:true}});
   if(path==='/api/bootstrap'){bootstrapReads++;return route.fulfill({json:bootstrap});}
   if(path==='/api/direct/capabilities'){attempts++;return route.fulfill({status:503,json:{error:'暂时无法连接这台 Mac，请检查电脑网络后重试。'.repeat(3)}});}
   if(path==='/api/computers')return route.fulfill({json:{computers:[]}});
   return route.fulfill({status:404,json:{error:'Synthetic route unavailable'}});
  });
  // This regression exercises the workbench toolbar, not the separate tab shell.
  await page.addInitScript(()=>localStorage.setItem('cloustra:web-layout','desktop'));
  page.setDefaultTimeout(9000);
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/${preview?'_developer-preview/':''}?app=butler`);
  const toolbar=page.getByRole('toolbar',{name:'工作区工具栏',exact:true});
  await toolbar.getByRole('button',{name:/设备与连接/}).click();
  const selector=page.getByRole('region',{name:'全局连接方式'}),cloud=selector.getByRole('button',{name:'云端',exact:true}),direct=selector.getByRole('button',{name:'直连（实验）',exact:true});
  await expect.poll(()=>direct.isEnabled(),{timeout:10000}).toBe(true).catch(error=>{throw Error(`${error.message}\nStartup: ${JSON.stringify({errors,startup,bootstrapReads})}`);});
  await expect.poll(()=>page.locator('.remote-connection-banner').count()).toBe(0);
  const input=page.getByLabel('发送给 云舱的消息',{exact:true});await input.fill('保留这条草稿');
  await direct.click();await expect.poll(()=>selector.innerText()).toContain('直连已断开');
  const notice=page.locator('.remote-connection-banner'),retry=selector.getByRole('button',{name:'重试直连',exact:true}),reconnect=notice.getByRole('button',{name:'重连',exact:true});
  await notice.waitFor();
  expect(await hittable(cloud),'cloud recovery must receive a real tap').toBe(true);
  expect(await hittable(direct)).toBe(true);expect(await hittable(retry)).toBe(true);expect(await hittable(reconnect)).toBe(true);
  const connectionBox=(await selector.boundingBox())!,noticeBox=(await notice.boundingBox())!;
  expect(noticeBox.y).toBeGreaterThanOrEqual(connectionBox.y+connectionBox.height);
  expect(connectionBox.x).toBeGreaterThanOrEqual(0);expect(connectionBox.x+connectionBox.width).toBeLessThanOrEqual(width);
  expect(await page.getByText('最新预览 · 使用此电脑的数据',{exact:true}).count()).toBe(0);
  const header=(await toolbar.boundingBox())!;expect(header.y).toBeCloseTo(0,0);expect(connectionBox.y).toBeGreaterThanOrEqual(header.y+header.height);
  await retry.click();await expect.poll(()=>attempts).toBe(2);await expect.poll(()=>selector.innerText()).toContain('直连已断开');
  const reads=bootstrapReads;await reconnect.click();await expect.poll(()=>notice.innerText()).toContain('暂时连不上主机');
  expect(bootstrapReads).toBe(reads); // Direct failure must not silently fall back.
  await cloud.click();await expect.poll(()=>cloud.getAttribute('aria-pressed')).toBe('true');
  await expect.poll(()=>bootstrapReads).toBeGreaterThan(reads);await expect.poll(()=>notice.count()).toBe(0);
  expect(await input.inputValue()).toBe('保留这条草稿');
  await input.focus();await page.setViewportSize({width,height:500});expect(await input.evaluate(element=>document.activeElement===element)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
