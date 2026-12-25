import {beforeAll,afterAll,it,expect} from 'vitest';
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
 site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html; charset=utf-8');r.end('<!doctype html><title>移动网页</title><h1>手机与 iPad</h1><label>输入内容<input id="small" style="font-size:12px"></label><label>大字输入<input id="large" style="font-size:24px"></label><button onclick="document.querySelector(\'output\').textContent=document.querySelector(\'input\').value">确认</button><output>等待输入</output><div id="generic" role="button" style="cursor:pointer" onclick="document.querySelector(\'output\').textContent=\'已点击网页按钮\'">网页搜索按钮</div><div id="reverse" style="display:flex;flex-direction:column-reverse;overflow:auto;height:80px"><div style="height:600px;flex-shrink:0">反向滚动内容</div></div><canvas id="visual" width="80" height="50"></canvas><div style="height:1800px">可本地滚动的正文</div>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+(site.address() as {port:number}).port;
 dir=await mkdtemp(join(tmpdir(),'chrome-mobile-'));host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});service=new ChromeBrowserService({host});store=new Store(join(dir,'state.sqlite'));
 app=createApp({store,chromeBrowser:service,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 vite=await createViteServer({plugins:[{name:'mobile-chrome-api',configureServer(s){s.middlewares.use((req,res,next)=>{const headers=paintAssetHeaders(req.url??'');if(headers)for(const [k,v] of Object.entries(headers))res.setHeader(k,v);if(req.url?.startsWith('/api/'))app(req as any,res as any,next);else next();});}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();viewerOrigin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
},15000);
afterAll(async()=>{await vite?.close();await service?.close();await host?.close();app?.locals.closeUploadTransfers();store?.close();site?.closeAllConnections();if(site)await new Promise<void>(r=>site.close(()=>r()));if(dir)await rm(dir,{recursive:true,force:true});});
async function chromeTool(page:Page,name:string){
 const button=page.getByRole('button',{name,exact:true});
 if(!await button.isVisible())await page.getByRole('button',{name:'浏览器菜单',exact:true}).click();
 // Let the menu paint above the out-of-process iframe before synthetic input.
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await button.click();
}
async function open(browser:Browser,width:number,height:number){
 const page=await browser.newPage({...devices[browser.browserType().name()==='chromium'?'Pixel 7':width>=500?'iPad Pro 11':'iPhone 13'],viewport:{width,height}});page.setDefaultTimeout(7000);await page.goto(viewerOrigin+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill(origin);await page.getByRole('button',{name:'搜索或打开',exact:true}).tap();await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('heading',{name:'手机与 iPad'}).waitFor();await expect.poll(async()=>{const box=await page.locator('.chrome-viewport').boundingBox(),tab=service.list({kind:'local'}).tabs.at(-1)!;const size=await host.withTab(tab.tabId,p=>Promise.resolve(p.viewportSize()));return !!box&&size?.width===Math.round(box.width)&&size.height===Math.round(box.height);}).toBe(true);await expect.poll(()=>page.locator('.chrome-browser').getAttribute('data-status')).toBe('ready');return page;
}
it('zooms only the webpage, reflows the Mac viewport and keeps local controls usable',async()=>{
 const browser=await chromium.launch({channel:'chrome'});try{const page=await open(browser,820,900),frame=page.frameLocator('iframe[title="主机 Chrome 网页"]'),tab=service.list({kind:'local'}).tabs.at(-1)!,address=await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).boundingBox();
 await chromeTool(page,'缩小网页');await expect.poll(()=>host.withTab(tab.tabId,p=>Promise.resolve(p.viewportSize()?.width))).toBe(911).catch(async e=>{console.info('zoom failure UI',await page.locator('.chrome-browser').innerText());console.info('zoom geometry',await page.locator('.chrome-page-surface').evaluate(n=>({style:n.getAttribute('style'),viewport:n.parentElement?.getBoundingClientRect().toJSON()})));throw e;});expect(await page.getByRole('button',{name:'重置网页缩放',exact:true}).innerText()).toBe('90%');expect(await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).boundingBox()).toEqual(address);
 await frame.locator('#generic').click();await expect.poll(()=>frame.locator('output').innerText()).toBe('已点击网页按钮');await page.getByRole('button',{name:'重置网页缩放',exact:true}).click();await expect.poll(()=>host.withTab(tab.tabId,p=>Promise.resolve(p.viewportSize()?.width))).toBe(820);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it('keeps local input usable while a generic click acknowledgement is delayed',async()=>{
 const browser=await chromium.launch({channel:'chrome'});let release=()=>{};try{const page=await open(browser,390,844);let waiting=false;const gate=new Promise<void>(r=>release=r);await page.route('**/api/browser/chrome/command',async route=>{const body=route.request().postDataJSON();if((body.commands??[body]).some((c:any)=>c.action.kind==='click')){waiting=true;await gate;}await route.continue();});const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');await frame.locator('#generic').tap();await expect.poll(()=>waiting).toBe(true);expect(await frame.locator('body').evaluate(n=>n.closest('[inert]'))).toBeNull();expect(await page.locator('.chrome-local-view[inert]').count()).toBe(0);await frame.locator('#small').tap({timeout:1000});await frame.locator('#small').pressSequentially('即时');expect(await frame.locator('#small').inputValue()).toBe('即时');release();await expect.poll(()=>service.list({kind:'local'}).tabs.at(-1)!.view!.lastSeq).toBeGreaterThan(1);
 }finally{release();await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it('reserves at least 85 percent of the desktop browser for the webpage and keeps tools in its menu',async()=>{
 const browser=await chromium.launch({channel:'chrome'});try{const page=await browser.newPage({viewport:{width:1440,height:900}});await page.goto(viewerOrigin+'/tests/fixtures/chrome-browser-mobile.html');const shell=(await page.locator('.chrome-browser').boundingBox())!,viewport=(await page.locator('.chrome-viewport').boundingBox())!;expect(viewport.height/shell.height).toBeGreaterThanOrEqual(.85);expect(await page.locator('.chrome-desktop-tools').isVisible()).toBe(false);await page.getByRole('button',{name:'浏览器菜单',exact:true}).click();await page.getByRole('button',{name:'放大网页',exact:true}).click();expect(await page.getByRole('button',{name:'重置网页缩放',exact:true}).innerText()).toBe('110%');
 }finally{await browser.close();}
},15000);

it('follows a delayed website popup locally and returns to its source tab',async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{const page=await open(browser,390,844),source=service.list({kind:'local'}).tabs.at(-1)!
  await host.withTab(source.tabId,p=>p.evaluate(url=>{document.title='来源标签';document.body.innerHTML='<h1>来源页面</h1><button id="popup" style="position:fixed;top:8px;left:8px;width:180px;height:64px">打开新页面</button>';document.querySelector('#popup')!.addEventListener('click',()=>setTimeout(()=>window.open(url,'_blank'),250));},origin+'/?popup=1'));
  await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('button',{name:'打开新页面',exact:true}).waitFor();
  await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('button',{name:'打开新页面',exact:true}).tap();
  await expect.poll(()=>page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).inputValue(),{timeout:4000}).toBe(origin+'/?popup=1');
  expect(service.list({kind:'local'}).tabs).toHaveLength(2);
  await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('heading',{name:'手机与 iPad'}).waitFor();
  await page.getByRole('button',{name:'显示或隐藏标签页',exact:true}).click();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await page.getByRole('tab',{name:'来源标签',exact:true}).click();await expect.poll(()=>page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).inputValue()).toBe(origin+'/');
  await page.waitForTimeout(250);expect(await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).inputValue()).toBe(origin+'/');
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it('keeps a generic mapping failure distinct from the page size limit',async()=>{
 const browser=await chromium.launch({channel:'chrome'});try{const page=await open(browser,390,844);await page.route('**/api/browser/chrome/snapshot',route=>route.fulfill({status:422,json:{error:'网页暂时无法映射，请刷新或打开其他网址。'}}));await chromeTool(page,'重新读取页面');await page.getByRole('alert').getByText('网页暂时无法映射，请刷新或打开其他网址。',{exact:true}).waitFor({timeout:2000});expect(await page.getByText('该网页超出本地映射范围，可使用完整显示；这不代表本地缓存已满。',{exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'用完整显示打开',exact:true}).count()).toBe(0);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},15000);

for(const engine of [chromium,webkit])it.skipIf(engine===webkit&&!existsSync(webkit.executablePath()))(`runs source-owned single-line search Enter on the real Mac tab (${engine.name()})`,async()=>{
 const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});try{const page=await open(browser,390,844),tab=service.list({kind:'local'}).tabs.at(-1)!,source=await host.withTab(tab.tabId,async p=>p);await source.evaluate(()=>{const field=document.createElement('textarea');field.id='script-search';field.rows=1;field.setAttribute('aria-label','站内搜索');field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();document.querySelector('output')!.textContent='已搜索：'+field.value;}};document.body.prepend(field);});const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]'),search=frame.getByRole('textbox',{name:'站内搜索',exact:true});await search.waitFor();await search.fill('星际研究');await search.press('Enter');await expect.poll(()=>frame.locator('output').innerText()).toBe('已搜索：星际研究');expect(await search.inputValue()).toBe('星际研究');expect(await source.locator('#script-search').inputValue()).toBe('星际研究');
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);
