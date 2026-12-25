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
 site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html; charset=utf-8');r.end('<!doctype html><title>移动网页</title><h1>手机与 iPad</h1><label>输入内容<input id="small" style="font-size:12px"></label><label>大字输入<input id="large" style="font-size:24px"></label><button onclick="document.querySelector(\'output\').textContent=document.querySelector(\'input\').value">确认</button><output>等待输入</output><div id="generic" role="button" style="cursor:pointer" onclick="document.querySelector(\'output\').textContent=\'已点击网页按钮\'">网页搜索按钮</div><div id="reverse" style="display:flex;flex-direction:column-reverse;overflow:auto;height:80px"><div style="height:600px;flex-shrink:0">反向滚动内容</div></div><div style="height:1800px">可本地滚动的正文</div>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+(site.address() as {port:number}).port;
 dir=await mkdtemp(join(tmpdir(),'chrome-mobile-'));host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});service=new ChromeBrowserService({host});store=new Store(join(dir,'state.sqlite'));
 app=createApp({store,chromeBrowser:service,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 vite=await createViteServer({plugins:[{name:'mobile-chrome-api',configureServer(s){s.middlewares.use((req,res,next)=>{const headers=paintAssetHeaders(req.url??'');if(headers)for(const [k,v] of Object.entries(headers))res.setHeader(k,v);if(req.url?.startsWith('/api/'))app(req as any,res as any,next);else next();});}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();viewerOrigin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
},15000);
// Persistent Chrome shutdown can wait for its own 30-second process timeout.
// Give cleanup time to finish without changing any UI or synchronization deadline.
afterAll(async()=>{try{await vite?.close();await service?.close();}finally{try{await host?.close();}finally{app?.locals.closeUploadTransfers();store?.close();site?.closeAllConnections();if(site)await new Promise<void>(r=>site.close(()=>r()));if(dir)await rm(dir,{recursive:true,force:true});}}},60000);
async function chromeTool(page:Page,name:string){
 const button=page.getByRole('button',{name,exact:true});
 if(!await button.isVisible())await page.getByRole('button',{name:'浏览器菜单',exact:true}).click();
 // Let the menu paint above the out-of-process iframe before synthetic input.
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await button.click();
}
async function open(browser:Browser,width:number,height:number,legacy=false){
 const page=await browser.newPage({...devices[browser.browserType().name()==='chromium'?'Pixel 7':width>=500?'iPad Pro 11':'iPhone 13'],viewport:{width,height}});page.setDefaultTimeout(7000);if(legacy)await page.route('**/api/browser/chrome/status',async route=>{const response=await route.fetch(),body=await response.json();delete body.renderProtocol;await route.fulfill({response,json:body});});await page.goto(viewerOrigin+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill(origin);await page.getByRole('button',{name:'搜索或打开',exact:true}).tap();await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByRole('heading',{name:'手机与 iPad'}).waitFor();await expect.poll(async()=>{const box=await page.locator('.chrome-viewport').boundingBox(),tab=service.list({kind:'local'}).tabs.at(-1)!;const size=await host.withTab(tab.tabId,p=>Promise.resolve(p.viewportSize()));return !!box&&size?.width===Math.round(box.width)&&size.height===Math.round(box.height);}).toBe(true);await page.getByText('已同步到主机',{exact:true}).waitFor();return page;
}
it.each([['Chrome',chromium],['WebKit',webkit]] as const)('switches back to the retained local DOM before a delayed Mac status reply (%s)',async(_label,engine)=>{
 const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});let release=()=>{};
 try{const page=await open(browser,390,844);const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]'),source=service.list({kind:'local'}).tabs.at(-1)!;await host.withTab(source.tabId,p=>p.evaluate(()=>{document.title='保留页面 A';}));await frame.locator('#small').fill('保留本地现场');await expect.poll(()=>host.withTab(source.tabId,p=>p.locator('#small').inputValue())).toBe('保留本地现场');await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');const original=await frame.locator('#small').elementHandle();await frame.locator('body').evaluate(()=>scrollTo(0,250));await expect.poll(()=>frame.locator('body').evaluate(()=>scrollY)).toBe(250);
  await page.locator('.chrome-mobile-toolbar').getByRole('button',{name:'新建标签',exact:true}).click();await expect.poll(()=>service.list({kind:'local'}).tabs.length).toBe(2);await expect.poll(()=>page.locator('.chrome-tab.selected [role=tab]').innerText()).toBe('新标签');await expect.poll(()=>page.getByRole('button',{name:'刷新网页',exact:true}).isEnabled()).toBe(true);const address=page.getByRole('textbox',{name:'网址或搜索关键词',exact:true});await address.fill(origin+'/?page=b');await page.getByRole('button',{name:'搜索或打开',exact:true}).click();await frame.getByRole('heading',{name:'手机与 iPad'}).waitFor();await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');
  let snapshots=0;page.on('request',r=>{if(r.url().endsWith('/chrome/snapshot'))snapshots++;});let waiting=false;const gate=new Promise<void>(r=>release=r);await page.route('**/api/browser/chrome/status',async route=>{waiting=true;await gate;await route.continue();});await page.getByRole('button',{name:'显示或隐藏标签页',exact:true}).click();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await page.getByRole('tab',{name:'保留页面 A',exact:true}).click();await expect.poll(()=>waiting).toBe(true).catch(async error=>{console.info('tab-switch UI',await page.locator('.chrome-browser').innerText());throw error;});
  await expect.poll(()=>page.frameLocator('iframe[title="主机 Chrome 网页"]').locator('#small').inputValue(),{timeout:1000}).toBe('保留本地现场').catch(async error=>{console.info('frame bodies',await Promise.all(page.frames().filter(f=>f.url().includes('/bridge.html')).map(async f=>({count:await f.locator('#small').count(),body:(await f.locator('body').innerText()).slice(0,80),value:await f.locator('#small').inputValue({timeout:200}).catch(()=>'<absent>')}))));console.info('resident diagnostics',await page.locator('.chrome-browser').innerText(),await page.locator('iframe').evaluateAll(nodes=>nodes.map(n=>({title:(n as HTMLIFrameElement).title,visibility:getComputedStyle(n.parentElement!).visibility,inert:n.parentElement!.inert}))));throw error;});expect(await original!.evaluate(n=>n.isConnected)).toBe(true);expect(await frame.locator('body').evaluate(()=>scrollY)).toBe(250);expect(snapshots).toBe(0);release();await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');expect(await original!.evaluate(n=>n.isConnected)).toBe(true);expect(snapshots).toBe(0);await expect.poll(()=>frame.locator('#small').isEditable()).toBe(true);await frame.locator('#small').fill('切回后继续编辑');await expect.poll(()=>host.withTab(source.tabId,p=>p.locator('#small').inputValue())).toBe('切回后继续编辑');
 }finally{release();await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);
it.each([false,true])('replaces the retained edit state after the same document gets a new lease (legacy=%s)',async legacy=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{const page=await open(browser,390,844,legacy),frame=page.frameLocator('iframe[title="主机 Chrome 网页"]'),source=service.list({kind:'local'}).tabs.at(-1)!;await host.withTab(source.tabId,p=>p.evaluate(()=>{document.title='租约页面 A';}));await frame.locator('#small').fill('旧租约已确认输入');await expect.poll(()=>host.withTab(source.tabId,p=>p.locator('#small').inputValue())).toBe('旧租约已确认输入');await page.getByText('已同步到主机',{exact:true}).waitFor();const original=await frame.locator('#small').elementHandle();
  await page.locator('.chrome-mobile-toolbar').getByRole('button',{name:'新建标签',exact:true}).click();await expect.poll(()=>page.locator('.chrome-tab.selected [role=tab]').innerText()).toBe('新标签');await expect.poll(()=>page.getByRole('button',{name:'刷新网页',exact:true}).isEnabled()).toBe(true);
  await service.takeover({kind:'local'},{tabId:source.tabId,requestId:crypto.randomUUID()});await host.withTab(source.tabId,p=>p.locator('#small').fill('Mac 新租约内容'));
  await page.getByRole('button',{name:'显示或隐藏标签页',exact:true}).click();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await page.getByRole('tab',{name:'租约页面 A',exact:true}).click();await expect.poll(()=>frame.locator('#small').inputValue()).toBe('Mac 新租约内容');expect(await original!.evaluate(n=>n.isConnected).catch(()=>false)).toBe(false);await page.getByText('已同步到主机',{exact:true}).waitFor();await frame.locator('#small').fill('新租约继续输入');await expect.poll(()=>host.withTab(source.tabId,p=>p.locator('#small').inputValue())).toBe('新租约继续输入');
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);
it('retries an interrupted image after reactivation without retrying a persistent failure forever',async()=>{
 const browser=await chromium.launch({channel:'chrome'});try{const page=await browser.newPage();await page.goto(viewerOrigin+'/tests/fixtures/chrome-resident-resources.html');const calls=()=>page.locator('output').innerText();await expect.poll(calls).toBe('["a-image"]');await page.getByRole('button',{name:'B',exact:true}).click();await expect.poll(calls).toBe('["a-image","b-image"]');await page.getByRole('button',{name:'A',exact:true}).click();await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByAltText('a').waitFor({state:'attached'});await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await page.getByRole('button',{name:'取消旧请求',exact:true}).click();await expect.poll(calls).toBe('["a-image","b-image","a-image"]');await page.evaluate(()=>new Promise(r=>setTimeout(r,200)));expect(await calls()).toBe('["a-image","b-image","a-image"]');}finally{await browser.close();}
},15000);
async function geometry(page:Page,height:number,top=0){await page.evaluate(({height,top})=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:height},offsetTop:{configurable:true,value:top}});visualViewport!.dispatchEvent(new Event('resize'));},{height,top});await page.waitForFunction(height=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')===height+'px',height);}

for(const [name,engine,width,height] of [['iPhone Safari',webkit,390,844],['iPad Safari',webkit,820,1180],['iPad 分屏 Safari',webkit,507,768],['Android Chrome',chromium,360,800]] as const){
 it.skipIf(engine===webkit&&!existsSync(webkit.executablePath()))(`${name}: keeps the local editor usable above the keyboard and preserves focus`,async()=>{
  const browser=await engine.launch({...engine===chromium?{channel:'chrome'}:{}});try{const page=await open(browser,width,height),frame=page.frameLocator('iframe[title="主机 Chrome 网页"]'),input=frame.locator('#small');await input.tap();await input.fill('手机本地中文');await input.evaluate(n=>(n as HTMLInputElement).setSelectionRange(2,4));await geometry(page,320,24);
   await page.waitForFunction(()=>document.documentElement.dataset.mobileKeyboard==='true');
   expect(await page.locator('.chrome-browser').evaluate(n=>{const r=n.getBoundingClientRect();return r.bottom<=visualViewport!.offsetTop+visualViewport!.height+1;})).toBe(true);
   expect(await page.locator('.chrome-page-surface').evaluate(n=>{const r=n.getBoundingClientRect();return r.height>80&&r.bottom<=visualViewport!.offsetTop+visualViewport!.height+1;})).toBe(true);
   expect(await input.evaluate(n=>({value:(n as HTMLInputElement).value,start:(n as HTMLInputElement).selectionStart,end:(n as HTMLInputElement).selectionEnd,focused:document.activeElement===n}))).toEqual({value:'手机本地中文',start:2,end:4,focused:true});
   await expect.poll(()=>host.withTab(service.list({kind:'local'}).tabs.at(-1)!.tabId,p=>p.locator('#small').inputValue())).toBe('手机本地中文');
   await geometry(page,height);await page.waitForFunction(()=>document.documentElement.dataset.mobileKeyboard==='false');expect(await input.inputValue()).toBe('手机本地中文');expect(await page.locator('body').evaluate(n=>n.scrollWidth<=innerWidth)).toBe(true);
  }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
 },20000);
}
it.skipIf(!existsSync(webkit.executablePath()))('preserves local input through phone rotation and iPad window resizing',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844),input=page.frameLocator('iframe[title="主机 Chrome 网页"]').locator('#small');await input.tap();await input.fill('横竖屏保留草稿');await input.evaluate(n=>(n as HTMLInputElement).setSelectionRange(1,3));
  for(const [width,height] of [[844,390],[820,1180],[1180,820],[507,768],[600,400]]){await page.setViewportSize({width,height});await page.waitForFunction(height=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')===height+'px',height);
   expect(await page.locator('.chrome-browser').evaluate(n=>{const r=n.getBoundingClientRect();return r.width<=innerWidth&&r.bottom<=innerHeight+1;})).toBe(true);
   expect(await page.locator('.chrome-page-surface').evaluate(n=>n.getBoundingClientRect().height)).toBeGreaterThan(40);expect(await input.evaluate(n=>({value:(n as HTMLInputElement).value,start:(n as HTMLInputElement).selectionStart,end:(n as HTMLInputElement).selectionEnd,focused:document.activeElement===n}))).toEqual({value:'横竖屏保留草稿',start:1,end:3,focused:true});
  }
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);
it.skipIf(!existsSync(webkit.executablePath()))('keeps Chinese composition local until completion in mobile WebKit',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844),input=page.frameLocator('iframe[title="主机 Chrome 网页"]').locator('#small'),tab=service.list({kind:'local'}).tabs.at(-1)!;await input.tap();
  await input.evaluate(n=>{n.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));(n as HTMLInputElement).value='拼';n.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});await geometry(page,320,24);expect(await input.inputValue()).toBe('拼');expect(await host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('');
  await input.evaluate(n=>{(n as HTMLInputElement).value='拼音输入';n.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));});expect(await input.inputValue()).toBe('拼音输入');await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#small').inputValue())).toBe('拼音输入');
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);
it.skipIf(!existsSync(webkit.executablePath()))('provides touch-sized browser controls and readable form inputs without shrinking larger text',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,320,568),frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');
  await page.getByRole('button',{name:'显示或隐藏标签页',exact:true}).tap();for(const name of ['后退','前进','刷新网页','搜索或打开','新建标签','关闭标签'])expect(await page.getByRole('button',{name,exact:true}).last().evaluate(n=>{const r=n.getBoundingClientRect();return r.width>=44&&r.height>=44;}),name).toBe(true);
  expect(await frame.locator('#small').evaluate(n=>parseFloat(getComputedStyle(n).fontSize))).toBeGreaterThanOrEqual(16);expect(await frame.locator('#large').evaluate(n=>parseFloat(getComputedStyle(n).fontSize))).toBe(24);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it.skipIf(!existsSync(webkit.executablePath()))('provides a touch-sized reconnect control after a real API failure',async()=>{
 const browser=await webkit.launch();try{const page=await browser.newPage({...devices['iPhone 13']});await page.route('**/api/browser/chrome/status',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'测试连接中断'})}));await page.goto(viewerOrigin+'/tests/fixtures/chrome-browser-mobile.html');const reconnect=page.getByRole('button',{name:'重新连接',exact:true});await reconnect.waitFor();expect(await reconnect.evaluate(n=>{const r=n.getBoundingClientRect();return r.width>=44&&r.height>=44;})).toBe(true);
 }finally{await browser.close();}
},15000);

it.skipIf(!existsSync(webkit.executablePath()))('keeps the mobile session connected when real WebKit scroll offsets are negative',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844),reverse=page.frameLocator('iframe[title="主机 Chrome 网页"]').locator('#reverse'),errors:number[]=[];
  page.on('response',r=>{if(r.url().includes('/api/browser/chrome/command')&&r.status()>=400)errors.push(r.status());});
  await expect.poll(()=>reverse.evaluate(n=>n.scrollHeight-n.clientHeight)).toBeGreaterThan(35.5);
  expect(await reverse.evaluate(n=>{n.scrollTop=-35.5;return n.scrollTop;})).toBeLessThan(0);
  const tab=service.list({kind:'local'}).tabs.at(-1)!;await expect.poll(()=>host.withTab(tab.tabId,p=>p.locator('#reverse').evaluate(n=>n.scrollTop))).toBeLessThan(0);
  await page.getByText('已同步到主机',{exact:true}).waitFor();expect(errors).toEqual([]);expect(await page.getByRole('alert').count()).toBe(0);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it.skipIf(!existsSync(webkit.executablePath()))('uses the address bar to search Chinese keywords on Enter without treating them as a hostname',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844);await page.route('**/api/browser/chrome/command',async route=>{const body=route.request().postDataJSON();if(body.action?.kind==='navigate')await route.fulfill({status:200,json:{requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'}});else await route.continue();});
  await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill('广州 天气 & 空气');const requested=page.waitForRequest(r=>r.url().endsWith('/api/browser/chrome/command')&&r.postDataJSON().action?.kind==='navigate');await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).press('Enter');expect((await requested).postDataJSON().action.url).toBe('https://www.baidu.com/s?wd='+encodeURIComponent('广州 天气 & 空气'));
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},20000);

it.skipIf(!existsSync(webkit.executablePath()))('operates a website button implemented as a clickable div',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844),frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');await frame.getByRole('button',{name:'网页搜索按钮',exact:true}).tap();await frame.getByText('已点击网页按钮',{exact:true}).waitFor();
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},15000);
it.skipIf(!existsSync(webkit.executablePath()))('uses the phone tab control to collapse and reopen the tab strip',async()=>{
 const browser=await webkit.launch();try{const page=await open(browser,390,844),tabs=page.getByRole('button',{name:'显示或隐藏标签页',exact:true}),height=await page.locator('.chrome-viewport').evaluate(n=>n.getBoundingClientRect().height);expect(await page.getByRole('tablist',{name:'Chrome 标签'}).isVisible()).toBe(false);await tabs.tap();expect(await page.getByRole('tablist',{name:'Chrome 标签'}).isVisible()).toBe(true);expect(await page.locator('.chrome-viewport').evaluate(n=>n.getBoundingClientRect().height)).toBe(height);await tabs.tap();expect(await page.getByRole('tablist',{name:'Chrome 标签'}).isVisible()).toBe(false);expect(await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).evaluate(n=>n.getBoundingClientRect().width)).toBeGreaterThan(180);const back=page.getByRole('button',{name:'后退',exact:true}),backBox=await back.boundingBox(),navigation=await page.locator('.chrome-navigation').boundingBox();expect(await back.count()).toBe(1);expect(backBox!.x-navigation!.x).toBeLessThan(12);expect(backBox!.y-navigation!.y).toBeLessThan(12);
 }finally{await browser.close();for(const tab of service.list({kind:'local'}).tabs)await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}
},15000);
