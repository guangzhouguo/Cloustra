import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,webkit} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import {minimalPdf} from './helpers/minimal-pdf';
import {nativeSwipe} from './helpers/native-touch';
test.each(['chromium','webkit'] as const)('production mobile browser: local forms, navigation, retained tabs, PDF via %s',async engine=>{
 const directory=await mkdtemp(join(tmpdir(),'butler-production-mobile-')),service=new StandaloneBrowserService({profileDir:join(directory,'profile')});
 const source=createServer((req,res)=>{if(req.url==='/file.pdf'){res.writeHead(200,{'Content-Type':'application/pdf'});res.end(minimalPdf());return;}res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});if(req.url?.startsWith('/result')){res.end('<title>result</title><body><h1>Search result</h1><p>'+new URL(req.url,'http://fixture').searchParams.get('q')+'</p><a href="/file.pdf">Open PDF</a>');return;}res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>local form</title><style>body{margin:12px;font:18px sans-serif;color:rgb(17,34,51)}input{width:220px}p{height:2200px}</style><body><h1>Mobile first page</h1><form action="/result"><input name="q" aria-label="网页搜索"><button>搜索</button></form><a href="/result?q=linked">Next page</a><p>Scroll locally</p>');});
 await new Promise<void>(r=>source.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(source.address() as any).port}`,ui=await dailyChromeUi(service,{stream:true}),browser=await({chromium,webkit}[engine]).launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true}),errors:string[]=[],requests:string[]=[],navigations:string[]=[];page.on('pageerror',e=>errors.push(e.stack??e.message));page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations.push(frame.url());});page.on('request',r=>{if(r.url().includes('/api/browser/chrome/'))requests.push(new URL(r.url()).pathname);});
  await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');const address=page.getByRole('textbox',{name:'网址或搜索关键词'});await address.fill(url);await address.press('Enter');const frame=page.frameLocator('iframe:visible');
  await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('Mobile first page');await expect.poll(()=>frame.locator('h1').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  expect(await page.locator('.chrome-viewport').evaluate(n=>n.getBoundingClientRect().height)).toBeGreaterThan(500);expect(service.list({kind:'local'}).tabs[0].viewport?.width).toBe(390);
  const receiver=await(await page.locator('iframe:visible').elementHandle())!.contentFrame();await receiver!.evaluate(()=>scrollTo(0,500));await expect.poll(()=>receiver!.evaluate(()=>scrollY)).toBeGreaterThan(400);
  const sourceTab=service.list({kind:'local'}).tabs[0],position=await service.source.call('local',sourceTab.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'scrollY',returnByValue:true}}) as any;expect(position.result.value).toBe(0);await receiver!.evaluate(()=>scrollTo(0,0));
  await frame.getByRole('textbox',{name:'网页搜索'}).fill('本地中文输入');await frame.getByRole('textbox',{name:'网页搜索'}).press('Enter');await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('Search result');await expect.poll(()=>page.frameLocator('iframe:visible').locator('body').textContent()).toContain('本地中文输入');
  await page.getByRole('button',{name:'新建标签',exact:true}).last().click();await expect.poll(()=>service.list({kind:'local'}).tabs.length).toBe(2);await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');await address.fill(url);await address.press('Enter');await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent()).toBe('Mobile first page');
  await page.getByRole('button',{name:'显示或隐藏标签页'}).click();await page.getByRole('tab',{name:'result',exact:true}).click();await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent()).toBe('Search result');
  await page.frameLocator('iframe:visible').getByText('Open PDF',{exact:true}).click();await expect.poll(()=>page.locator('.browser-pdf').getAttribute('data-pdf-ready'),{timeout:15000}).toBe('true');expect(await page.locator('.browser-pdf canvas').count()).toBeGreaterThan(0);
  expect(requests.filter(p=>/\/(snapshot|updates|network|resource)$/.test(p))).toEqual([]);expect(errors).toEqual([]);
  // A dev-server reload can otherwise hide lost in-page state and race PDF reads.
  expect(navigations).toEqual([ui.origin+'/tests/fixtures/chrome-browser-mobile.html']);
 }finally{await browser.close();await ui.close();await service.close();source.closeAllConnections();await new Promise<void>(r=>source.close(()=>r()));await rm(directory,{recursive:true,force:true});}
},60000);

test.each([[390,844],[820,1180],[1440,900]])('native touch scroll and pinch remain local at %sx%s',async(width,height)=>{
 const directory=await mkdtemp(join(tmpdir(),'butler-native-touch-')),service=new StandaloneBrowserService({profileDir:join(directory,'profile')}),server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<!doctype html><style>body{margin:0;font:18px sans-serif}#horizontal{margin:20px;width:calc(100vw - 40px);height:120px;overflow:auto}#wide{width:3000px;height:100px;background:linear-gradient(90deg,#cdf,#fdb)}#reading{height:5000px}</style><body><h1>Native touch</h1><div id="horizontal"><div id="wide">Wide content</div></div><div id="reading">Long content</div>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${(server.address() as any).port}`,ui=await dailyChromeUi(service,{stream:true}),browser=await chromium.launch();
 try{const page=await browser.newPage({viewport:{width,height},hasTouch:true,isMobile:width<1000}),commands:any[]=[];await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('textbox',{name:'网址或搜索关键词'}).fill(url);await page.getByRole('button',{name:'搜索或打开'}).click();const frame=page.frameLocator('iframe:visible');await frame.locator('#wide').waitFor();await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');
  page.on('request',r=>{if(r.url().endsWith('/chrome/command'))commands.push(...(r.postDataJSON().commands??[r.postDataJSON()]));});const cdp=await page.context().newCDPSession(page),wide=(await frame.locator('#horizontal').boundingBox())!;await frame.locator('#horizontal').evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  await nativeSwipe(cdp,{x:wide.x+wide.width-30,y:wide.y+60},{x:wide.x+50,y:wide.y+60});
  await expect.poll(()=>frame.locator('#horizontal').evaluate(n=>n.scrollLeft)).toBeGreaterThan(80);
  const area=(await page.locator('.chrome-viewport').boundingBox())!,x=area.x+area.width/2,y=area.y+area.height/2;
  const startY=area.y+area.height-60;
  await nativeSwipe(cdp,{x,y:startY},{x,y:startY-area.height/3});
  await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBeGreaterThan(80);
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,x:x-50,y},{id:2,x:x+50,y}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:x-75,y},{id:2,x:x+75,y}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await expect.poll(()=>page.locator('iframe:visible').getAttribute('style')).toContain('scale(1.5)');
  const tab=service.list({kind:'local'}).tabs[0],position=await service.host.get('local',tab.tabId).evaluate('({x:scrollX,y:scrollY,h:document.querySelector("#horizontal").scrollLeft})');expect(position).toEqual({x:0,y:0,h:0});expect(commands).toEqual([]);await cdp.detach();
 }finally{await browser.close();await ui.close();await service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(directory,{recursive:true,force:true});}
},45000);
