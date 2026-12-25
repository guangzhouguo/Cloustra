import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

async function projection(html:string){
 const directory=await mkdtemp(join(tmpdir(),'butler-document-')),service=new StandaloneBrowserService({profileDir:join(directory,'profile')}),server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));let ui:Awaited<ReturnType<typeof dailyChromeUi>>|undefined,browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 const close=async()=>{await browser?.close();await ui?.close();await service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(directory,{recursive:true,force:true});};
 try{const opened=await service.open({kind:'local'},{requestId:randomUUID(),url:`http://127.0.0.1:${(server.address() as {port:number}).port}`});
  ui=await dailyChromeUi(service,{stream:true});browser=await chromium.launch();const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.addInitScript(scope=>{(window as any).__standaloneScope=scope;},{tabId:opened.tabId,documentId:opened.documentId,leaseId:opened.leaseId!});await page.goto(ui.origin+'/tests/fixtures/standalone-stream.html');
  return {page,frame:page.frameLocator('iframe'),service,opened,close};
 }catch(error){await close();throw error;}
}
test('preserves custom passive wrappers and real SVG namespace, gradients and live attributes',async()=>{
 const f=await projection('<!doctype html><style>x-card{display:block;padding:12px}svg{width:100px;height:100px}</style><x-card><font color="blue"><strong>完整的网页文字</strong></font><svg viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><clipPath id="clip"><circle cx="50" cy="50" r="40"/></clipPath></defs><path id="shape" d="M0 0h100v100H0z" fill="url(#g)" clip-path="url(#clip)"/></svg></x-card>');
 try{await expect.poll(()=>f.frame.locator('x-card strong').textContent(),{timeout:10000}).toBe('完整的网页文字');
  expect(await f.frame.locator('svg').evaluate(n=>n.namespaceURI)).toBe('http://www.w3.org/2000/svg');expect(await f.frame.locator('svg').getAttribute('viewBox')).toBe('0 0 100 100');
  expect(await f.frame.locator('linearGradient').count()).toBe(1);expect(await f.frame.locator('clipPath').count()).toBe(1);expect(await f.frame.locator('#shape').getAttribute('fill')).toBe('url(#g)');
  await f.service.source.call('local',f.opened.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'document.querySelector("#shape").setAttribute("fill","green")'}});
  await expect.poll(()=>f.frame.locator('#shape').getAttribute('fill')).toBe('green');expect(await f.frame.locator('[data-chrome-full]').count()).toBe(0);
 }finally{await f.close();}
},30000);
test('mobile-only layout retains children hidden by the source viewport without executing site scripts locally',async()=>{
 const f=await projection('<!doctype html><style>@media(max-width:600px){#drawer{display:block!important}}</style><div id="drawer" style="display:none"><p id="mobile-text">手机完整菜单</p></div><script>window.siteScriptRan=true</script><img id="unsafe" onerror="window.inlineSiteScriptRan=true" src="/broken"><p>safe page</p>');
 try{await expect.poll(()=>f.frame.locator('#mobile-text').textContent(),{timeout:10000}).toBe('手机完整菜单');expect(await f.frame.locator('#drawer').evaluate(n=>getComputedStyle(n).display)).toBe('block');
  const content=await(await f.page.locator('iframe').elementHandle())!.contentFrame();expect(await content!.evaluate(()=>(window as any).siteScriptRan)).toBeUndefined();expect(await content!.evaluate(()=>(window as any).inlineSiteScriptRan)).toBeUndefined();expect(await f.frame.locator('script:not([data-butler-trusted])').count()).toBeLessThanOrEqual(1);
 }finally{await f.close();}
},30000);
test('renders inert inline images and CSS resources without accepting website control markers',async()=>{
 const image='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="9"><rect width="7" height="9" fill="red"/></svg>');
 const f=await projection(`<img id="inline-image" src="${image}"><div id="inline-background" style='width:20px;height:20px;background-image:url("${image}")'></div><button id="ordinary" data-chrome-full="true">普通按钮</button><svg><defs><linearGradient id="local-paint"><stop stop-color="blue"/></linearGradient></defs><rect id="local-fill" width="10" height="10" style="fill:url(#local-paint)"/></svg>`);
 try{await expect.poll(()=>f.frame.locator('#inline-image').evaluate((image:HTMLImageElement)=>image.naturalWidth),{timeout:10000}).toBe(7);expect(await f.frame.locator('#inline-background').evaluate(n=>getComputedStyle(n).backgroundImage)).toContain('blob:');expect(await f.frame.locator('#local-fill').evaluate(n=>getComputedStyle(n).fill)).toContain('#local-paint');expect(await f.frame.locator('#ordinary').getAttribute('data-chrome-full')).toBeNull();}finally{await f.close();}
},30000);
