import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,devices} from 'playwright-core';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import type {ChromeNode} from '../src/shared/chrome-browser.js';
import {SurfaceController} from '../src/client/chrome-browser/surface-frame';
void SurfaceController;
it('applies source body margins once in managed mode',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch();
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'managed-margins',revision:0,nodes:[{id:1,tag:'body',style:{'margin-left':'8px','margin-top':'8px'},children:[{id:2,tag:'p',attrs:{id:'content'},style:{'margin-top':'0px'},children:[{id:3,text:'Source margins'}]}]}]}));const content=page.frameLocator('iframe').locator('#content');await content.waitFor();expect(await content.evaluate(n=>n.getBoundingClientRect().left)).toBe(8);}finally{await browser.close();await vite.close();}
},15000);
it('flushes a pending local scroll before freezing the surface for a mode change',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'freeze-scroll',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'div',style:{height:'3000px'},children:[{id:3,text:'Scroll content'}]}]}]}));const frame=page.frameLocator('iframe');await frame.getByText('Scroll content').waitFor();await frame.locator('body').evaluate(()=>{scrollTo(0,240);document.dispatchEvent(new Event('scroll'));});await page.evaluate(()=>(window as any).surface.prepareModeSwitch());expect(await page.evaluate(()=>(window as any).actions)).toEqual([{kind:'scroll',nodeId:1,top:240,left:0}]);
 }finally{await browser.close();await vite.close();}
},15000);
it('scrolls locally and coalesces positions until idle, flushing the last position before a link click',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'coalesce-scroll',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'a',style:{position:'fixed',top:'0'},children:[{id:3,text:'Link'}]},{id:4,tag:'div',style:{height:'3000px'}}]}]}));const frame=page.frameLocator('iframe');await frame.getByText('Link',{exact:true}).waitFor();
  for(const top of [80,160,240]){await frame.locator('body').evaluate((_n,top)=>scrollTo(0,top),top);await page.waitForTimeout(30);}
  expect(await frame.locator('body').evaluate(()=>scrollY)).toBe(240);expect(await page.evaluate(()=>(window as any).actions)).toEqual([]);await frame.getByText('Link',{exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).actions)).toEqual([{kind:'scroll',nodeId:1,top:240,left:0},{kind:'click',nodeId:2}]);
 }finally{await browser.close();await vite.close();}
},15000);

it('reports a two-finger webpage zoom without turning a single touch into a remote action',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage({hasTouch:true});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'pinch',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:'Zoom content'}]}]}));await page.frameLocator('iframe').getByText('Zoom content').waitFor();await page.frameLocator('iframe').locator('body').evaluate(n=>{const touches=(x:number)=>[new Touch({identifier:1,target:n,clientX:20,clientY:20}),new Touch({identifier:2,target:n,clientX:x,clientY:20})];n.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:touches(120)}));n.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,cancelable:true,touches:touches(170)}));n.dispatchEvent(new TouchEvent('touchend',{bubbles:true,touches:[]}));});await expect.poll(()=>page.evaluate(()=>(window as any).zooms)).toEqual([1.5]);expect(await page.evaluate(()=>(window as any).actions)).toEqual([]);
 }finally{await browser.close();await vite.close();}
},15000);
// FontFace.family is a serialized CSS family name; optional quotes do not change its identity.
it('installs font aliases from shared bytes and removes them with the old document',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);const bytes=[...await readFile('tests/fixtures/fonts/IBMPlexSans-Regular.woff2')];await page.evaluate(bytes=>{const fonts=['Alias A','Alias B'].map(family=>({family,style:'normal',weight:'400',stretch:'normal',unicodeRange:'U+0-10FFFF',resourceId:'font'}));(window as any).surface.snapshot({documentId:'fonts',revision:0,nodes:[{id:1,tag:'body',fonts,children:[{id:2,text:'Shared font test'}]}]});(window as any).surface.resource('font','font/woff2',new Uint8Array(bytes));},bytes);const frame=page.frameLocator('iframe');await expect.poll(()=>frame.locator('body').evaluate(()=>[...document.fonts].map(f=>f.family.replace(/^(["'])(.*)\1$/,'$2')).sort())).toEqual(['Alias A','Alias B']);await page.evaluate(()=>(window as any).surface.patch({documentId:'fonts',revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'state',id:1,node:{id:1,tag:'body',fonts:[{family:'Alias C',style:'normal',weight:'400',stretch:'normal',unicodeRange:'U+0-10FFFF',resourceId:'font'}]}}]}));await expect.poll(()=>frame.locator('body').evaluate(()=>[...document.fonts].map(f=>f.family.replace(/^(["'])(.*)\1$/,'$2')).sort())).toEqual(['Alias C']);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'next',revision:0,nodes:[{id:1,tag:'body'}]}));await expect.poll(()=>frame.locator('body').evaluate(()=>document.fonts.size)).toBe(0);
 }finally{await browser.close();await vite.close();}
},15000);
it('starts inside the real application script policy without relaxing the parent policy',async()=>{
 const vite=await createServer({plugins:[{name:'fixture-app-policy',configureServer(server){server.middlewares.use((req,res,next)=>{if(req.url?.includes('chrome-browser-surface.html'))res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'");next();});}}],server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready||(window as any).surfaceError);expect(await page.evaluate(()=>(window as any).surfaceError)).toBeUndefined();}finally{await browser.close();await vite.close();}
},15000);
it('edits locally without remote responses and applies patches without replacing the editor',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);
 const nodes:ChromeNode[]=[{id:1,tag:'body',children:[{id:2,tag:'input',attrs:{id:'edit',type:'text'},value:''},{id:3,tag:'p',children:[{id:4,text:'before'}]},{id:5,tag:'div',style:{height:'1800px'},children:[{id:6,text:'long content'}]}]}];
 await page.evaluate(nodes=>(window as any).surface.snapshot({documentId:'doc',revision:0,nodes}),nodes);const frame=page.frameLocator('iframe'),input=frame.locator('#edit');await input.fill('本地文字');expect(await input.inputValue()).toBe('本地文字');await input.evaluate(n=>{(window as any).original=n;(n as HTMLInputElement).setSelectionRange(1,3);});
 await page.evaluate(()=>(window as any).surface.patch({documentId:'doc',revision:1,appliedLeaseId:'old',appliedSeq:999,ops:[{kind:'state',id:2,node:{id:2,tag:'input',attrs:{id:'edit',type:'text'},value:'stale'}},{kind:'text',id:4,text:'after'}]}));
 await frame.getByText('after',{exact:true}).waitFor();expect(await input.inputValue()).toBe('本地文字');expect(await input.evaluate(n=>n===(window as any).original)).toBe(true);expect(await input.evaluate(n=>(n as HTMLInputElement).selectionStart)).toBe(1);
 await input.evaluate(n=>{n.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));(n as HTMLInputElement).value='中文组合';n.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});const count=await page.evaluate(()=>(window as any).actions.length);await input.evaluate(n=>n.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));await expect.poll(()=>page.evaluate(()=>(window as any).actions.length)).toBe(count+1);
 await frame.locator('body').evaluate(()=>scrollTo(0,200));await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBe(200);
 await page.evaluate(()=>(window as any).surface.patch({documentId:'doc',revision:3,appliedLeaseId:null,appliedSeq:0,ops:[]}));await expect.poll(()=>page.evaluate(()=>(window as any).resync.length)).toBe(1);
 }finally{await browser.close();await vite.close();}
},20000);
it('preserves the selected option when rebuilding a form snapshot',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'form',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'select',value:'second',children:[{id:3,tag:'option',attrs:{value:'first'},children:[{id:4,text:'First'}]},{id:5,tag:'option',attrs:{value:'second'},children:[{id:6,text:'Second'}]}]}]}]}));expect(await page.frameLocator('iframe').locator('select').inputValue()).toBe('second');}finally{await browser.close();await vite.close();}
},20000);
it('keeps hostile website markup and CSS from executing or requesting anything in the viewer',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();let remoteRequests=0;page.on('request',r=>{if(r.url().includes('evil.invalid'))remoteRequests++;});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);
 await page.evaluate(()=>(window as any).surface.snapshot({documentId:'hostile',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'script',children:[{id:3,text:'parent.pwned=true'}]},{id:4,tag:'img',attrs:{src:'https://evil.invalid/image',onerror:'parent.pwned=true'}},{id:5,tag:'iframe',attrs:{srcdoc:'<script>parent.pwned=true</script>'}},{id:6,tag:'a',attrs:{href:'javascript:parent.pwned=true'},children:[{id:7,text:'link'}]},{id:8,tag:'div',style:{'background-image':'url(https://evil.invalid/css)'},children:[{id:9,text:'visible'}]}]}]}));
 const frame=page.frameLocator('iframe');await frame.getByText('visible',{exact:true}).waitFor();await frame.getByText('link',{exact:true}).click();await page.waitForTimeout(100);expect(remoteRequests).toBe(0);expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();expect(await frame.locator('body').evaluate(()=>{try{return !!parent.document;}catch{return false;}})).toBe(false);expect(await frame.locator('iframe').count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},20000);

it.skipIf(!existsSync(webkit.executablePath()))('clears mobile editing focus when a WebKit patch removes the focused field',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await webkit.launch();
 try{const page=await browser.newPage({...devices['iPad Pro 11']});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);
  await page.evaluate(()=>(window as any).surface.snapshot({documentId:'mobile-focus',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'input',attrs:{id:'edit',type:'text'}}]}]}));
  await page.frameLocator('iframe').locator('#edit').tap();await expect.poll(()=>page.locator('iframe').getAttribute('data-butler-editing')).toBe('true');
  await page.evaluate(()=>(window as any).surface.patch({documentId:'mobile-focus',revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'remove',id:2}]}));
  await expect.poll(()=>page.locator('iframe').getAttribute('data-butler-editing')).toBe(null);
 }finally{await browser.close();await vite.close();}
},15000);
it('does not send projected scroll restoration back as a new local action',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'scroll-restore',revision:0,nodes:[{id:1,tag:'body',scrollTop:120,scrollLeft:0,children:[{id:2,tag:'div',style:{height:'1800px'}}]}]}));
  const frame=page.frameLocator('iframe');await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBe(120);await page.waitForTimeout(80);expect(await page.evaluate(()=>(window as any).actions.filter((a:any)=>a.kind==='scroll'))).toEqual([]);
  await frame.locator('body').evaluate(()=>scrollTo(0,240));await expect.poll(()=>page.evaluate(()=>(window as any).actions.filter((a:any)=>a.kind==='scroll').at(-1)?.top)).toBe(240);
 }finally{await browser.close();await vite.close();}
},15000);

for(const engine of [chromium,webkit])it.skipIf(engine===webkit&&!existsSync(webkit.executablePath()))(`keeps pointer-styled checkboxes local without preventing native change (${engine.name()})`,async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
 try{const page=await browser.newPage({...devices['iPhone 13']});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>{(window as any).acceptActions=false;(window as any).surface.snapshot({documentId:'pointer-checkbox',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'input',attrs:{id:'check',type:'checkbox'},style:{cursor:'pointer'},checked:false}]}]});});
  const check=page.frameLocator('iframe').locator('#check');await check.tap();expect(await check.isChecked()).toBe(true);await expect.poll(()=>page.evaluate(()=>(window as any).actions.at(-1))).toEqual({kind:'toggle',nodeId:2,checked:true});
 }finally{await browser.close();await vite.close();}
},15000);

it('sends one action for a control tap while leaving dragged and pinched controls untouched',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage({...devices['Pixel 7'],viewport:{width:390,height:844}});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'control-tap',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'button',children:[{id:3,text:'Control'}]}]}]}));const control=page.frameLocator('iframe').getByRole('button',{name:'Control',exact:true});await control.waitFor();
  await control.evaluate(n=>{const point=(x:number,id=1)=>new Touch({identifier:id,target:n,clientX:x,clientY:20});n.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[point(20)]}));n.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,cancelable:true,touches:[point(60)]}));n.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[],changedTouches:[point(60)]}));n.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[point(20)]}));n.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[point(20),point(120,2)]}));n.dispatchEvent(new TouchEvent('touchend',{bubbles:true,cancelable:true,touches:[],changedTouches:[point(20),point(120,2)]}));});
  await control.tap();await expect.poll(()=>page.evaluate(()=>(window as any).actions)).toEqual([{kind:'click',nodeId:2}]);await page.waitForTimeout(350);expect(await page.evaluate(()=>(window as any).actions)).toEqual([{kind:'click',nodeId:2}]);
 }finally{await browser.close();await vite.close();}
},15000);

it('commits native Chinese composition before a touch on a website submit button',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage({...devices['Pixel 7'],viewport:{width:390,height:844}});await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/chrome-browser-surface.html');await page.waitForFunction(()=>(window as any).ready);await page.evaluate(()=>(window as any).surface.snapshot({documentId:'native-composition',revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'input',attrs:{'aria-label':'Writing'}},{id:3,tag:'button',children:[{id:4,text:'Submit'}]}]}]}));const frame=page.frameLocator('iframe'),input=frame.getByRole('textbox',{name:'Writing',exact:true});await input.tap();const cdp=await page.context().newCDPSession(page);await cdp.send('Input.imeSetComposition',{text:'拼',selectionStart:1,selectionEnd:1});await frame.getByRole('button',{name:'Submit',exact:true}).tap();await expect.poll(()=>page.evaluate(()=>(window as any).actions)).toEqual([{kind:'edit',nodeId:2,value:'拼'},{kind:'click',nodeId:3}]);await cdp.detach();
 }finally{await browser.close();await vite.close();}
},15000);
