import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import {createServer as createViteServer} from 'vite';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,webkit,devices,type Browser,type Page} from 'playwright-core';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {paintAssetHeaders} from '../src/server/paint-assets.js';

let dir:string,origin:string,viewerOrigin:string,site:ReturnType<typeof createServer>,vite:Awaited<ReturnType<typeof createViteServer>>,host:HumanChromeHost,service:ChromeBrowserService,store:Store,app:ReturnType<typeof createApp>;
beforeAll(async()=>{
 site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html; charset=utf-8');r.end('<!doctype html><style>body{margin:0}input{width:280px;height:38px;font-size:18px}canvas{display:block}</style><input id="small"><canvas width="320" height="120" style="background:red"></canvas><div style="height:1800px">scroll</div><script>window.events=[];for(const name of ["mousedown","mouseup"])document.addEventListener(name,e=>window.events.push(name));</script>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+(site.address() as {port:number}).port;
 dir=await mkdtemp(join(tmpdir(),'chrome-mobile-'));host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});service=new ChromeBrowserService({host});store=new Store(join(dir,'state.sqlite'));
 app=createApp({store,chromeBrowser:service,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 vite=await createViteServer({plugins:[{name:'mobile-chrome-api',configureServer(s){s.middlewares.use((req,res,next)=>{const headers=paintAssetHeaders(req.url??'');if(headers)for(const [k,v] of Object.entries(headers))res.setHeader(k,v);if(req.url?.startsWith('/api/'))app(req as any,res as any,next);else next();});}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();viewerOrigin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
},15000);
afterAll(async()=>{await vite?.close();await service?.close();await host?.close();app?.locals.closeUploadTransfers();store?.close();site?.closeAllConnections();if(site)await new Promise<void>(r=>site.close(()=>r()));if(dir)await rm(dir,{recursive:true,force:true});});
for(const [name,engine,width,height] of [['iPhone',webkit,390,844],['iPad',webkit,820,1180],['Chrome',chromium,390,844]] as const){
 it.skipIf(engine===webkit&&!existsSync(webkit.executablePath()))(`${name}: renders actual pixels, commits Chinese once, corrects text and releases cancelled dragging`,async()=>{
 const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});try{const page=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true});page.setDefaultTimeout(7000);await page.goto(viewerOrigin+'/tests/fixtures/chrome-render.html?site='+encodeURIComponent(origin));const image=page.getByAltText('主机 Chrome 实际网页画面');await image.waitFor();await page.locator('.chrome-full-image-area[aria-disabled=false]').waitFor();
 const tab=service.list({kind:'local'}).tabs.at(-1)!;await image.tap({position:{x:35,y:18}});await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#small').evaluate(n=>document.activeElement===n))).toBe(true);
 await page.getByRole('button',{name:'键盘',exact:true}).tap();const input=page.getByRole('textbox',{name:'网页输入',exact:true});await input.tap();
 await input.evaluate(n=>{n.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));(n as HTMLTextAreaElement).value='中文';n.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});expect(await host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('');
 await input.evaluate(n=>{n.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));n.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText'}));});await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('中文');
 await input.fill('中文 teh');await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('中文 teh');await input.fill('中文 the');await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('中文 the');expect(await input.evaluate(n=>document.activeElement===n)).toBe(true);
 await page.getByRole('button',{name:'键盘',exact:true}).tap();await page.getByRole('button',{name:'拖动',exact:true}).tap();await page.locator('.chrome-full-image-area[aria-disabled=false]').waitFor();
 const source=await host.withTab(tab.tabId,async p=>p),down=vi.spyOn(source.mouse,'down'),up=vi.spyOn(source.mouse,'up');
 await image.evaluate(n=>{const r=n.getBoundingClientRect(),point={bubbles:true,pointerId:42,pointerType:'touch',clientY:r.top+65};n.dispatchEvent(new PointerEvent('pointerdown',{...point,clientX:r.left+15}));n.dispatchEvent(new PointerEvent('pointermove',{...point,clientX:r.left+25}));n.dispatchEvent(new PointerEvent('pointercancel',{...point,clientX:r.left+25}));});await page.waitForTimeout(100);expect(up).not.toHaveBeenCalled();expect(down).not.toHaveBeenCalled();
 const before=service.list({kind:'local'}).tabs.at(-1)!.view!.viewId;await page.setViewportSize({width:height,height:width});await expect.poll(()=>host.withTab(tab.tabId,async p=>p.viewportSize()?.width)).toBe(height);expect(service.list({kind:'local'}).tabs.at(-1)!.view!.viewId).toBe(before);
 await page.getByRole('button',{name:'切换网络',exact:true}).tap();expect(await page.locator('.chrome-full-image-area').getAttribute('aria-disabled')).toBe('true');expect(await image.isVisible()).toBe(true);expect(await page.evaluate(()=>(window as any).cacheWrites)).toEqual([]);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
 },25000);
}
