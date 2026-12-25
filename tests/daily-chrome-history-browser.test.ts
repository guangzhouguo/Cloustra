import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test.each([false,true])('history restores rendered content and live updates (BFCache %s)',async backForwardCache=>{
 const site=createServer((q,r)=>{if(q.url?.endsWith('.svg')){r.setHeader('Content-Type','image/svg+xml');r.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>');return;}r.setHeader('Content-Type','text/html;charset=utf-8');r.end('<!doctype html><title>'+q.url+'</title><style>h1{color:rgb(12,34,56)}</style><h1 id=title>'+q.url+'</h1><img id=picture src="'+q.url+'.svg"><input id=query><p id=answer>before</p><script>window.restored=false;addEventListener("pageshow",e=>{window.restored=e.persisted});document.querySelector("input").oninput=e=>document.querySelector("p").textContent=e.target.value;</script>');});
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as any).port;
 const real=await realDailyChrome({backForwardCache}),ui=await dailyChromeUi(real.service),browser=await chromium.launch();
 try{
  const receiver=await browser.newPage({viewport:{width:390,height:844}});await receiver.goto(ui.origin+'/tests/fixtures/daily-chrome-integrated.html');await receiver.waitForFunction(()=>!!(window as any).fixtureReady);
  await receiver.evaluate(url=>(window as any).openDaily(url),origin+'/a');const frame=receiver.frameLocator('iframe');
  await expect.poll(()=>frame.locator('#title').textContent()).toBe('/a');await expect.poll(()=>frame.locator('#picture').evaluate((n:HTMLImageElement)=>n.naturalWidth)).toBe(10);
  const tab=real.service.list({kind:'local'}).tabs[0],source=real.service.host.get('local',tab.tabId);
  await source.command({kind:'navigate',url:origin+'/b'});await expect.poll(()=>frame.locator('#title').textContent()).toBe('/b');
  await receiver.evaluate(()=>(window as any).session.back());
  await expect.poll(()=>source.evaluate('location.pathname')).toBe('/a');
  if(backForwardCache)expect(await source.evaluate('window.restored')).toBe(true);
  await expect.poll(()=>receiver.evaluate(()=>(window as any).session.getSnapshot().tabs[0].url)).toBe(origin+'/a');
  await expect.poll(()=>frame.locator('#title').textContent(),{timeout:3000}).toBe('/a');
  await expect.poll(()=>source.resources.byUrl(origin+'/a.svg')?.complete,{timeout:2000}).toBe(true);
  await expect.poll(()=>frame.locator('#picture').evaluate((n:HTMLImageElement)=>n.naturalWidth),{timeout:2000}).toBe(10);
  expect(await frame.locator('#title').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(12, 34, 56)');
  await frame.locator('#query').fill('after restore');await expect.poll(()=>frame.locator('#answer').textContent()).toBe('after restore');
  await receiver.evaluate(()=>(window as any).session.forward());await expect.poll(()=>source.evaluate('location.pathname')).toBe('/b');await expect.poll(()=>frame.locator('#title').textContent()).toBe('/b');
  await receiver.evaluate(()=>(window as any).session.back());await expect.poll(()=>frame.locator('#title').textContent()).toBe('/a');
  const current=real.service.list({kind:'local'}).tabs[0];await real.service.closeTab({kind:'local'},{tabId:current.tabId,requestId:randomUUID()});
 }finally{await browser.close();await ui.close();await real.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},45000);
