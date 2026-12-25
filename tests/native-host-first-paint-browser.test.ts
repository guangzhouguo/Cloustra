import {test,expect} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chromium,webkit} from 'playwright-core';
import {realNativeBrowser} from './helpers/real-native-browser';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test.each([{engine:'chromium',navigate:false},{engine:'webkit',navigate:false},{engine:'chromium',navigate:true}] as const)('$engine native cloud page paints its layout with styles (navigate: $navigate)',async({engine,navigate})=>{
 const native=await realNativeBrowser(),ui=await dailyChromeUi(native.service,{stream:true}),browser=await({chromium,webkit}[engine]).launch();
 let imageRequested=false,finishImage=()=>{};
 const site=createServer((req,res)=>{if(req.url==='/slow.png'){imageRequested=true;finishImage=()=>res.end();return;}res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Styled first paint</title><style>body{margin:0}h1{color:rgb(17,34,51);position:absolute;left:320px;top:100px;margin:0}</style><h1 data-first-paint>Styled content</h1><img src="/slow.png">');});site.listen(0,'127.0.0.1');await once(site,'listening');
 try{
  const url='http://127.0.0.1:'+(site.address()as{port:number}).port+'/';const tab=await native.service.open({kind:'local'},{requestId:crypto.randomUUID(),...(!navigate?{url}:{})});
  const source=native.service.host.get('local',tab.tabId);if(!navigate)await expect.poll(()=>JSON.stringify(source.snapshot().nodes)).toContain('Styled content');
  const page=await browser.newPage();
  await page.addInitScript(()=>{const w=window as any;w.paintSamples=[];const sample=()=>{const node=document.querySelector<HTMLElement>('[data-first-paint]');if(node){const style=getComputedStyle(node);let visible=style.visibility!=='hidden';for(let parent:HTMLElement|null=node;parent;parent=parent.parentElement)if(getComputedStyle(parent).opacity==='0'||getComputedStyle(parent).display==='none')visible=false;if(visible)w.paintSamples.push({color:style.color,x:node.getBoundingClientRect().x});}requestAnimationFrame(sample);};requestAnimationFrame(sample);});
  await page.routeWebSocket('**/events',ws=>{const server=ws.connectToServer();let tail=Promise.resolve();server.onMessage(message=>{tail=tail.then(()=>new Promise<void>(resolve=>setTimeout(resolve,120))).then(()=>{try{ws.send(message);}catch{}});});});
  await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');if(navigate){await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');const address=page.getByRole('textbox',{name:'网址或搜索关键词'});await address.fill(url);await address.press('Enter');}
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('h1').evaluate(n=>getComputedStyle(n).color),{timeout:15000}).toBe('rgb(17, 34, 51)');
  // A delayed stream can have computed styles before the first-paint barrier
  // opens. Use the same delivery deadline for an actual visible frame; retain
  // every sample so an earlier unstyled frame cannot be hidden by this wait.
  await expect.poll(()=>frame.locator('h1').evaluate(()=>(window as any).paintSamples.length),{timeout:15000}).toBeGreaterThan(0);
  const samples=await frame.locator('h1').evaluate(()=>(window as any).paintSamples as Array<{color:string;x:number}>);
  expect(samples.length).toBeGreaterThan(0);expect(samples.filter(s=>s.color!=='rgb(17, 34, 51)'||s.x!==320)).toEqual([]);expect(imageRequested).toBe(true);
 }finally{finishImage();await browser.close();await ui.close();await native.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));}
},30000);
