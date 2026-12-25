import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync,readFileSync} from 'node:fs';
import {visualizationAssetHeaders} from '../src/server/visualization-assets';

const runnerPath='/tools/visualization/1/index.html';
const runner=readFileSync(new URL('../public'+runnerPath,import.meta.url),'utf8');
const lucide=readFileSync(new URL('../public/tools/visualization/1/lucide.min.js',import.meta.url),'utf8');
const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const fragment='<h2>文件管理草图</h2><i data-lucide="folder"></i><button id="counter">复制 0</button><p id="isolation"></p><script>lucide.createIcons();let count=0;document.querySelector("#counter").onclick=()=>document.querySelector("#counter").textContent="复制 "+(++count);try{parent.document.body.dataset.injected="yes"}catch{document.querySelector("#isolation").textContent="已隔离"}fetch("/api/bootstrap").catch(()=>{});</script>';
it('opens an interactive opaque sandbox by explicit tap and keeps it usable at phone widths',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),computer='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',requests:string[]=[];
  page.setDefaultTimeout(6000);
  await page.route('**/tests/fixtures/message-visualization.html?*',async route=>{const response=await route.fetch();await route.fulfill({response,headers:{...response.headers(),'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});});
  await page.route('**'+runnerPath,route=>route.fulfill({contentType:'text/html',headers:visualizationAssetHeaders(runnerPath)!,body:runner}));
  await page.route('**/tools/visualization/1/lucide.min.js',route=>route.fulfill({contentType:'text/javascript',body:lucide}));
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url()),path=url.pathname.slice(computer.length);requests.push(path);
   if(path.endsWith('/documents/preview'))return route.fulfill({contentType:'application/json',body:JSON.stringify({id,threadId:thread,name:'design.html'})});
   if(path.endsWith('/original/download'))return route.fulfill({contentType:'application/octet-stream',headers:{'Content-Length':String(Buffer.byteLength(fragment))},body:fragment});
   return route.fulfill({status:404,body:'{}'});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/message-visualization.html?computer=${encodeURIComponent(computer)}`);
  await page.getByRole('button',{name:'查看交互草图',exact:true}).waitFor();
  expect(requests).toEqual([]);expect(await page.locator('body').innerText()).not.toContain('/Users/example');
  expect(await page.locator('body').innerText()).not.toContain('\uE200');
  await page.getByRole('button',{name:'查看交互草图',exact:true}).click();
  const frame=page.frameLocator('iframe[title="交互草图内容"]');await frame.getByRole('button',{name:'复制 0',exact:true}).waitFor();
  await expect.poll(()=>page.getByRole('status').count()).toBe(0);
  await expect.poll(()=>frame.locator('svg.lucide-folder').count()).toBe(1);
  await frame.getByRole('button',{name:'复制 0',exact:true}).click();await frame.getByRole('button',{name:'复制 1',exact:true}).waitFor();
  expect(await frame.locator('#isolation').innerText()).toBe('已隔离');expect(await page.locator('body').getAttribute('data-injected')).toBeNull();
  for(const width of [390,320]){
   await page.setViewportSize({width,height:844});await page.getByRole('button',{name:'展开查看',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'交互草图',exact:true});expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(width);
   await frame.getByRole('button',{name:/复制 \d/}).click();await dialog.getByRole('button',{name:'收起',exact:true}).click();
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  expect(requests).toEqual([`/api/uw/codex/sessions/${thread}/documents/preview`,`/api/uw/codex/sessions/${thread}/documents/previews/${id}/original/download`]);
  await page.getByRole('button',{name:'关闭草图',exact:true}).click();expect(await page.locator('iframe').count()).toBe(0);
 }finally{await browser.close();await server.close();}
},30000);
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: expanded preview keeps its exit reachable outside the scrolled conversation and preserves the running sketch`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(5000);
   await page.route('**'+runnerPath,route=>route.fulfill({contentType:'text/html',headers:visualizationAssetHeaders(runnerPath)!,body:runner}));
   await page.route('**/tools/visualization/1/lucide.min.js',route=>route.fulfill({contentType:'text/javascript',body:lucide}));
   await page.route('**/api/**',route=>route.request().url().includes('/original/download')?route.fulfill({contentType:'application/octet-stream',body:fragment}):route.fulfill({contentType:'application/json',body:JSON.stringify({id,threadId:thread,name:'design.html'})}));
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/message-visualization.html?shell`);
   await page.getByRole('button',{name:'查看交互草图',exact:true}).click();
   const frame=page.frameLocator('iframe[title="交互草图内容"]');await frame.getByRole('button',{name:'复制 0',exact:true}).click();
   for(const size of [{width:390,height:844},{width:320,height:568},{width:844,height:390}]){
    await page.setViewportSize(size);await page.getByRole('button',{name:'展开查看',exact:true}).click();
    await page.locator('main').evaluate(element=>{element.scrollTop=0;});
    const exit=page.getByRole('button',{name:'收起',exact:true});
    expect(await exit.evaluate(element=>{const r=element.getBoundingClientRect(),v=visualViewport!;return r.top>=v.offsetTop&&r.bottom<=v.offsetTop+v.height&&r.left>=0&&r.right<=innerWidth&&element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),'exit must stay within the visible area and above conversation chrome').toBe(true);
    await frame.getByRole('button',{name:'复制 1',exact:true}).waitFor();
    await exit.click();await frame.getByRole('button',{name:'复制 1',exact:true}).waitFor();
   }
   await page.getByRole('button',{name:'展开查看',exact:true}).click();await frame.getByRole('button',{name:'复制 1',exact:true}).press('Escape');
   await page.getByRole('button',{name:'展开查看',exact:true}).waitFor();await frame.getByRole('button',{name:'复制 1',exact:true}).waitFor();
   await page.getByRole('button',{name:'展开查看',exact:true}).click();await page.getByRole('button',{name:'关闭草图',exact:true}).click();expect(await page.locator('iframe').count()).toBe(0);
  }finally{await browser.close();await server.close();}
 },30000);
}
it('offers an explicit retry after missing files without leaking paths or retrying by itself',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();let reads=0;
  await page.route('**/api/**',route=>{reads++;return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'/Users/example/design.html missing'})});});
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/message-visualization.html`);
  await page.getByRole('button',{name:'查看交互草图',exact:true}).click();await page.getByRole('alert').waitFor();
  expect(reads).toBe(1);expect(await page.locator('body').innerText()).not.toContain('/Users/example');
  await page.getByRole('button',{name:'重试打开草图',exact:true}).click();await expect.poll(()=>reads).toBe(2);
 }finally{await browser.close();await server.close();}
},30000);
