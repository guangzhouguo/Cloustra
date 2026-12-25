import {test,expect} from 'vitest';
import type {ChromeTabView} from '../src/shared/chrome-browser';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chromium} from 'playwright-core';
import {realNativeBrowser} from './helpers/real-native-browser';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import {HostInteractionBackend} from '../src/server/browser/host-interaction';
import {LocalBrowserBackend} from '../src/server/browser/local-only';

test('separate host portals keep their requested page when other host tabs already exist',async()=>{
 const native=await realNativeBrowser(),backend=new HostInteractionBackend(new LocalBrowserBackend(native.service),(o,i,g)=>native.service.transferControl(o,i,g)),ui=await dailyChromeUi(backend),browser=await chromium.launch();
 const site=createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{Location:'/linked'});res.end();return;}res.setHeader('Content-Type','text/html');res.end('<title>'+req.url+'</title><h1>'+req.url+'</h1><a href="/redirect" target="_blank">Open result</a>');});site.listen(0,'127.0.0.1');await once(site,'listening');const url='http://127.0.0.1:'+(site.address()as{port:number}).port;
 try{
  const old=await backend.interactionOpen({kind:'local'},{url:url+'/nba',requestId:crypto.randomUUID()});await backend.takeover({kind:'local'},{tabId:old.tabId,requestId:crypto.randomUUID()});
  const page=await browser.newPage();let opening=false;await page.route('**/api/browser/chrome/interactions/open',async route=>{opening=true;await new Promise(resolve=>setTimeout(resolve,1000));await route.continue();});await page.addInitScript(value=>{const w=window as any;w.reports=[];w.cloustraHostBrowser={onCommand:(fn:any)=>{w.command=fn;return()=>{};},ready:async()=>{w.command({kind:'open',...value});return true;},report:async(v:any)=>{w.reports.push(v);return true;},read:async()=>true};},{url:url+'/gpt',requestId:crypto.randomUUID()});
  await page.goto(ui.origin+'/tests/fixtures/host-browser-home.html');await expect.poll(()=>opening).toBe(true);expect(await page.locator('.browser-homepage').count()).toBe(0);const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('/gpt');
  expect(await page.evaluate(()=>(window as any).reports.some((r:any)=>r.url?.endsWith('/nba')))).toBe(false);
  const failed=await browser.newPage();
  await failed.route('**/api/browser/chrome/interactions/open',route=>route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'fixture open failed'})}));
  await failed.addInitScript(value=>{const w=window as any;w.reports=[];w.cloustraHostBrowser={onCommand:(fn:any)=>{w.command=fn;return()=>{};},ready:async()=>{w.command({kind:'open',...value});return true;},report:async(v:any)=>{w.reports.push(v);return true;},read:async()=>true};},{url:url+'/fresh-search',requestId:crypto.randomUUID()});
  await failed.goto(ui.origin+'/tests/fixtures/host-browser-home.html');
  await expect.poll(()=>failed.locator('.chrome-browser').getAttribute('data-status')).toBe('offline');
  await failed.waitForTimeout(5500);
  expect(await failed.evaluate(()=>(window as any).reports.filter((r:any)=>r.selected).map((r:any)=>r.url))).toEqual([]);
  await failed.unroute('**/api/browser/chrome/interactions/open');
  await failed.evaluate(url=>(window as any).command({kind:'navigate',url}),url+'/retry-search');
  await expect.poll(()=>failed.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:5000}).toBe('/retry-search');
  await frame.getByRole('link',{name:'Open result'}).click();await expect.poll(()=>frame.locator('h1').textContent(),{timeout:10000}).toBe('/linked');
  // A failed new open must remain failed; a catalog refresh must never substitute
  // another room's existing page into this desktop tab.
  await page.route('**/api/browser/chrome/interactions/open',route=>route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'fixture open failed'})}));
  await page.evaluate(value=>(window as any).command({kind:'open',...value}),{url:url+'/new-search',requestId:crypto.randomUUID()});
  await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('offline');
  await page.waitForTimeout(5500);
  expect(await page.locator('.chrome-browser').getAttribute('data-status')).toBe('offline');
  expect(await page.evaluate(()=>(window as any).reports.some((r:any)=>r.url?.endsWith('/nba')))).toBe(false);
 }finally{await browser.close();await ui.close();await backend.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},45000);

test('native host embedded panels keep their original border presentation',async()=>{
 const native=await realNativeBrowser(),ui=await dailyChromeUi(native.service,{stream:true}),browser=await chromium.launch();
 const site=createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(req.url==='/panel'?'<p>Embedded panel</p>':'<!doctype html><iframe id="panel" frameborder="0" width="300" height="200" src="/panel"></iframe><iframe id="bordered" frameborder="1" width="300" height="200" src="/panel"></iframe>');});site.listen(0,'127.0.0.1');await once(site,'listening');
 try{
  const page=await browser.newPage();await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');const address=page.getByRole('textbox',{name:'网址或搜索关键词'});await address.fill('http://127.0.0.1:'+(site.address()as{port:number}).port+'/');await address.press('Enter');
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.frameLocator('#panel').locator('p').textContent(),{timeout:15000}).toBe('Embedded panel');
  expect(await frame.locator('#panel').evaluate(n=>getComputedStyle(n).borderTopWidth)).toBe('0px');
  expect(await frame.locator('#bordered').evaluate(n=>getComputedStyle(n).borderTopWidth)).toBe('2px');
 }finally{await browser.close();await ui.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},30000);

test('host page manager lists more than eight retained pages and retries failed closes without touching another controller',async()=>{
 const native=await realNativeBrowser(),backend=new HostInteractionBackend(new LocalBrowserBackend(native.service),(o,i,g)=>native.service.transferControl(o,i,g)),ui=await dailyChromeUi(backend),browser=await chromium.launch();
 const site=createServer((request,response)=>{response.setHeader('Content-Type','text/html; charset=utf-8');response.end(request.url?.startsWith('/signed')?'<h1>测试已登录</h1>':'<title>登录测试</title><h1>登录测试</h1><form action="/signed"><input name="email" aria-label="邮箱"><button>继续</button></form>');});site.listen(0,'127.0.0.1');await once(site,'listening');const siteURL='http://127.0.0.1:'+(site.address()as{port:number}).port+'/';
 try{
  const owner={kind:'local' as const},other={kind:'paired' as const,computerId:'other',sessionId:crypto.randomUUID(),origin:'https://other.invalid'};
  const pages:ChromeTabView[]=[];for(let index=0;index<9;index++)pages.push(await backend.interactionOpen(owner,{requestId:crypto.randomUUID(),windowId:crypto.randomUUID(),...(index===7?{url:siteURL}:{})}));
  await backend.takeover(other,{tabId:pages[8].tabId,requestId:crypto.randomUUID()});
  const page=await browser.newPage();await page.addInitScript(()=>{const w=window as any;w.cloustraHostBrowser={homepage:true,windowId:crypto.randomUUID(),onCommand:(fn:any)=>{w.command=fn;return()=>{};},ready:async()=>true,report:async()=>true,read:async()=>true};});
  await page.goto(ui.origin+'/tests/fixtures/host-browser-home.html');await expect.poll(()=>page.locator('.browser-homepage').count()).toBe(1);
  await page.evaluate(()=>(window as any).command({kind:'manage'}));const manager=page.getByRole('dialog',{name:'管理主机网页'});
  await expect.poll(()=>manager.locator('li').count()).toBe(9);
  expect(await manager.locator('li').last().getByRole('button',{name:'关闭',exact:true}).isDisabled()).toBe(true);
  let attempts=0;await page.route('**/api/browser/chrome/tabs/close',async route=>{attempts++;if(attempts===1){await new Promise(resolve=>setTimeout(resolve,500));await route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'fixture close unavailable'})});}else await route.continue();});
  const close=manager.locator('li').first().getByRole('button',{name:'关闭',exact:true});await close.click();
  expect(await manager.locator('li').first().getByRole('button',{name:'正在关闭…'}).isDisabled()).toBe(true);
  await expect.poll(()=>manager.getByRole('alert').textContent()).toContain('fixture close unavailable');
  expect(backend.list(owner).tabs).toHaveLength(9);
  await manager.locator('li').first().getByRole('button',{name:'关闭',exact:true}).click();
  await expect.poll(()=>manager.locator('li').count()).toBe(8);expect(attempts).toBe(2);
  expect(backend.list(other).tabs.find(tab=>tab.tabId===pages[8].tabId)?.interaction?.isController).toBe(true);
  expect(await manager.locator('li').last().getByRole('button',{name:'接管',exact:true}).isDisabled()).toBe(true);
  await manager.locator('li').nth(6).getByRole('button',{name:'接管',exact:true}).click();await expect.poll(()=>manager.count()).toBe(0);
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('h1').textContent()).toBe('登录测试');await frame.getByRole('textbox',{name:'邮箱'}).fill('fixture@example.test');await frame.getByRole('button',{name:'继续'}).click();await expect.poll(()=>frame.locator('h1').textContent()).toBe('测试已登录');expect(backend.list(owner).tabs).toHaveLength(8);
 }finally{await browser.close();await ui.close();await backend.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},40000);

test('returning to a retained native page never replays its obsolete layout',async()=>{
 const native=await realNativeBrowser(),ui=await dailyChromeUi(native.service,{stream:true}),browser=await chromium.launch();
 const site=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Retained layout</title><style id="theme">p{color:rgb(255,0,0)}</style><p>Current layout</p>');});site.listen(0,'127.0.0.1');await once(site,'listening');
 try{
  const page=await browser.newPage();await page.routeWebSocket('**/events',ws=>{const server=ws.connectToServer();let tail=Promise.resolve();server.onMessage(message=>{tail=tail.then(()=>new Promise<void>(resolve=>setTimeout(resolve,30))).then(()=>{try{ws.send(message);}catch{}});});});
  await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');const address=page.getByRole('textbox',{name:'网址或搜索关键词'});await address.fill('http://127.0.0.1:'+(site.address()as{port:number}).port+'/');await address.press('Enter');
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('p').textContent(),{timeout:15000}).toBe('Current layout');
  const source=native.service.host.get('local',native.service.list({kind:'local'}).tabs[0].tabId);await source.evaluate('document.querySelector("#theme").textContent="p{color:rgb(0,0,255)}"');
  await expect.poll(()=>frame.locator('p').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(0, 0, 255)');
  await frame.locator('p').evaluate(n=>{(window as any).colors=[];const sample=()=>{(window as any).colors.push(getComputedStyle(n).color);requestAnimationFrame(sample);};requestAnimationFrame(sample);});
  await page.getByRole('button',{name:'新建标签',exact:true}).first().click();await expect.poll(()=>page.getByRole('tab').count()).toBe(2);
  await page.getByRole('tab',{name:'Retained layout',exact:true}).click();await page.waitForTimeout(1500);
  expect(await frame.locator('p').evaluate(()=>(window as any).colors.filter((c:string)=>c!=='rgb(0, 0, 255)'))).toEqual([]);
 }finally{await browser.close();await ui.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},30000);

test('a desktop cloud new tab searches inside the same portal and does not reappear after navigation',async()=>{
 const native=await realNativeBrowser(),backend=new HostInteractionBackend(new LocalBrowserBackend(native.service),(o,i,g)=>native.service.transferControl(o,i,g)),ui=await dailyChromeUi(backend),browser=await chromium.launch();
 const site=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>New destination</title><h1>Arrived in same portal</h1>');});site.listen(0,'127.0.0.1');await once(site,'listening');const url='http://127.0.0.1:'+(site.address()as{port:number}).port+'/';
 try{const page=await browser.newPage();await page.addInitScript(()=>{const w=window as any;w.cloustraHostBrowser={homepage:true,onCommand:(fn:any)=>{w.command=fn;return()=>{};},ready:async()=>true,report:async()=>true,read:async()=>true};});await page.goto(ui.origin+'/tests/fixtures/host-browser-home.html');
  await expect.poll(()=>page.locator('.browser-homepage').count()).toBe(1);const origin=await page.evaluate(()=>performance.timeOrigin);
  const search=page.getByRole('textbox',{name:'在 Google 中搜索或输入网址'});await search.focus();
  expect(await search.evaluate(n=>getComputedStyle(n).outlineWidth)).toBe('0px');
  const focusColors=await page.locator('.homepage-search').evaluate(n=>{
    const probe=document.createElement('span');n.appendChild(probe);
    try{
      probe.style.color='var(--accent)';const accent=getComputedStyle(probe).color;
      probe.style.color='var(--line)';return {accent,line:getComputedStyle(probe).color,border:getComputedStyle(n).borderColor};
    }finally{probe.remove();}
  });
  expect(focusColors.border).toBe(focusColors.accent);
  expect(focusColors.border).not.toBe(focusColors.line);
  await search.fill(url);await search.press('Enter');
  await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('Arrived in same portal');
  expect(await page.locator('.browser-homepage').count()).toBe(0);expect(await page.evaluate(()=>performance.timeOrigin)).toBe(origin);
  await page.evaluate(url=>(window as any).command({kind:'navigate',url}),url+'second');await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');expect(await page.locator('.browser-homepage').count()).toBe(0);
 }finally{await browser.close();await ui.close();await backend.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},30000);

test('a new-tab portal has one homepage and never reveals it after a destination appears',async()=>{
 const native=await realNativeBrowser(),backend=new HostInteractionBackend(new LocalBrowserBackend(native.service),(o,i,g)=>native.service.transferControl(o,i,g)),ui=await dailyChromeUi(backend),browser=await chromium.launch();
 const site=createServer((req,res)=>{res.setHeader('Content-Type','text/html');setTimeout(()=>res.end('<title>Destination</title><h1>'+req.url+'</h1>'),400);});site.listen(0,'127.0.0.1');await once(site,'listening');const url='http://127.0.0.1:'+(site.address()as{port:number}).port;
 try{
  const page=await browser.newPage();await page.addInitScript(()=>{const w=window as any;w.reports=[];w.cloustraHostBrowser={homepage:true,windowId:crypto.randomUUID(),onCommand:(fn:any)=>{w.command=fn;return()=>{};},ready:async()=>true,report:async(v:any)=>{w.reports.push(v);return true;},read:async()=>true};});await page.goto(ui.origin+'/tests/fixtures/host-browser-home.html');
  await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');
  let opening=false;await page.route('**/api/browser/chrome/interactions/open',async route=>{opening=true;await new Promise(resolve=>setTimeout(resolve,500));await route.continue();});
  await page.getByRole('textbox',{name:'在 Google 中搜索或输入网址'}).fill(url+'/first');await page.getByRole('textbox',{name:'在 Google 中搜索或输入网址'}).press('Enter');
  await expect.poll(()=>opening).toBe(true);
  expect(await page.locator('.browser-homepage').count()).toBe(0);
  await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('/first');
  await page.evaluate(url=>(window as any).command({kind:'navigate',url}),url+'/second');
  await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('/second');
  expect(await page.locator('.browser-homepage').count()).toBe(0);
  const selected=backend.list({kind:'local'}).tabs.find(t=>t.interaction?.isController)!;
  await backend.closeTab({kind:'local'},{tabId:selected.tabId,requestId:crypto.randomUUID()});
  await expect.poll(()=>page.evaluate(()=>(window as any).reports.at(-1)?.selected),{timeout:10000}).toBe(false);
  expect(await page.locator('.browser-homepage').count()).toBe(0);
 }finally{await browser.close();await ui.close();await backend.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},35000);
