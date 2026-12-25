import {nativeSwipe} from './helpers/native-touch';
import {beforeAll,afterAll,it,expect} from 'vitest';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

let real:Awaited<ReturnType<typeof realDailyChrome>>,ui:Awaited<ReturnType<typeof dailyChromeUi>>,site:ReturnType<typeof createServer>,origin:string;
beforeAll(async()=>{
 site=createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/slider'?'<title>拖动控件</title><div id="drag" style="position:fixed;inset:0;background:#edf5ff">拖动控件</div><script>window.downs=0;window.endX=0;const node=document.querySelector("#drag");node.addEventListener("pointerdown",e=>{window.downs++;node.setPointerCapture(e.pointerId)});node.addEventListener("pointerup",e=>{window.endX=e.clientX})</script>':'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>触屏回归</title><style>html,body{margin:0}body{min-height:6000px;font:16px sans-serif}h1{margin:16px}#horizontal{margin:16px;width:calc(100vw - 32px);height:140px;overflow:auto;background:#edf5ff}#wide{width:2200px;height:110px;background:linear-gradient(90deg,#cdf,#fdb)}#reading{height:5000px;background:repeating-linear-gradient(white 0 80px,#edf5ff 80px 160px)}</style><h1>触屏回归</h1><div id="horizontal"><div id="wide">左右拖动的宽内容</div></div><div id="reading">上下拖动的长正文</div>');});
 await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+(site.address() as {port:number}).port;
},20000);
afterAll(async()=>{await ui?.close();await real?.close();site?.closeAllConnections();if(site)await new Promise<void>(resolve=>site.close(()=>resolve()));},60000);
async function prepare(){if(!real){real=await realDailyChrome();ui=await dailyChromeUi(real.service);}}

// Native browser startup, trace shutdown and native tab disposal are included
// in each test. Keep the per-assertion polling limits; allow their teardown too.
// Use Chromium's native input pipeline for scrolling and two touch contacts for pinch.
it.each([[390,844],[820,1180]])('natively scrolls and pinches the daily projection locally at %s × %s',async(width,height)=>{
 await prepare();
 // Linux Chrome's out-of-process frames use the browser scale for hit testing.
 // Match it to the emulated page so both layers share the same CSS coordinates.
 const deviceScaleFactor=2;
 const client=await chromium.launch({channel:'chrome',args:process.platform==='linux'?['--force-device-scale-factor='+deviceScaleFactor]:[]});
 const page=await client.newPage({viewport:{width,height},hasTouch:true,isMobile:true,deviceScaleFactor});page.setDefaultTimeout(10000);
 const owner={kind:'local'} as const;
 try{
  await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html',{timeout:15000});
  await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill(origin);
  await page.getByRole('button',{name:'搜索或打开',exact:true}).tap();
  const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');await frame.getByRole('heading',{name:'触屏回归',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');
  const tab=real.service.list(owner).tabs.at(-1)!,source=real.service.host.get('local',tab.tabId);
  const before=await source.evaluate('({x:scrollX,y:scrollY,width:innerWidth,height:innerHeight,horizontal:document.querySelector("#horizontal").scrollLeft})');
  const commands:any[]=[];page.on('request',request=>{if(request.url().endsWith('/chrome/command')){const body=request.postDataJSON();commands.push(...(body.commands??[body]));}});
  const cdp=await page.context().newCDPSession(page),horizontal=frame.locator('#horizontal'),wide=(await horizontal.boundingBox())!;
  // Locator geometry forces layout but does not wait for the OOPIF's
  // compositor scroll hit-test data to be painted.
  await horizontal.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await nativeSwipe(cdp,{x:wide.x+wide.width-40,y:wide.y+70},{x:wide.x+40,y:wide.y+70});
  await expect.poll(()=>horizontal.evaluate(n=>n.scrollLeft)).toBeGreaterThan(80);
  const horizontalOffset=await horizontal.evaluate(n=>n.scrollLeft),box=(await page.locator('.chrome-viewport').boundingBox())!;
  await nativeSwipe(cdp,{x:box.x+width/2,y:box.y+box.height-80},{x:box.x+width/2,y:box.y+box.height/2});
  await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBeGreaterThan(100);
  const y=box.y+box.height/2,x=box.x+box.width/2;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:x-50,y},{id:2,x:x+50,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:x-80,y},{id:2,x:x+80,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect.poll(()=>page.locator('iframe[title="主机 Chrome 网页"]').evaluate(n=>n.getAttribute('style'))).toContain('scale(1.6)');
  // Wait for the OOPIF compositor to paint its new scale before native hit testing.
  await frame.locator('body').evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  // Pinch can re-anchor local coordinates; compare the next drag to the zoomed position.
  const scrollBeforeZoom=await frame.locator('body').evaluate(()=>scrollY);
  // Enlarged content must still accept a native single-finger drag.
  // The pinch can move the frame relative to its clipping viewport. Swipe inside their intersection.
  const scaled=(await page.locator('iframe[title="主机 Chrome 网页"]').boundingBox())!;
  const top=Math.max(scaled.y,box.y),bottom=Math.min(scaled.y+scaled.height,box.y+box.height);
  const center=(Math.max(scaled.x,box.x)+Math.min(scaled.x+scaled.width,box.x+box.width))/2;
  await nativeSwipe(cdp,{x:center,y:top+(bottom-top)*0.8},{x:center,y:top+(bottom-top)*0.3});
  await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBeGreaterThan(scrollBeforeZoom+60);
  const after=await source.evaluate('({x:scrollX,y:scrollY,width:innerWidth,height:innerHeight,horizontal:document.querySelector("#horizontal").scrollLeft})');
  expect(after).toEqual(before);expect(commands.map(c=>c.action?.kind)).toEqual([]);
  expect(await page.getByRole('alert').count()).toBe(0);
  const evidence={viewport:{width,height},input:'Chromium native CDP touch on production UI; no physical phone/iPad',horizontalOffset,verticalOffset:await frame.locator('body').evaluate(()=>scrollY),zoom:1.6,sourceBefore:before,sourceAfter:after,commands:commands.length};
  await mkdir('.local/chrome-browser/daily-chrome',{recursive:true});await writeFile('.local/chrome-browser/daily-chrome/touch-'+width+'.json',JSON.stringify(evidence,null,2));
  await cdp.detach();
 }finally{await client.close();for(const tab of real.service.list(owner).tabs)await real.service.closeTab(owner,{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},60000);
