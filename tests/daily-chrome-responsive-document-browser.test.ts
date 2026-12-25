import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {chromium,webkit} from 'playwright-core';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQbkAAAAASUVORK5CYII=','base64');
let real:Awaited<ReturnType<typeof realDailyChrome>>,ui:Awaited<ReturnType<typeof dailyChromeUi>>,site:ReturnType<typeof createServer>,origin:string;
beforeAll(async()=>{
 site=createServer((req,res)=>{if(req.url==='/image.png'){res.setHeader('Content-Type','image/png');res.end(png);return;}res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{font-size:12px}body{margin:0;min-height:3000px;font:16px sans-serif}.headline{font-size:.34rem}.night .headline{color:var(--ink)}figure{margin:0;width:2rem;height:1.34rem}figure img{width:100%;height:100%}cite{font-size:.2rem}figcaption{font-size:.25rem}</style><script>document.documentElement.style.cssText="font-size:62px !important;--ink:rgb(12,34,56)";document.documentElement.className="night"</script><h2 class="headline">可读的新闻标题</h2><figure id="photo"><picture><source media="(min-width:10000px)" srcset="/image.png"><img src="/image.png" alt="文章配图"></picture><figcaption>图片说明</figcaption></figure><cite id="credit">新闻来源</cite>');});
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+(site.address() as {port:number}).port;
},20000);
afterAll(async()=>{await real?.close();await ui?.close();site?.closeAllConnections();if(site)await new Promise<void>(r=>site.close(()=>r()));});
async function project(engine:'chrome'|'webkit'){
 if(!real){real=await realDailyChrome();ui=await dailyChromeUi(real.service);}
 const browser=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch()),page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 await page.goto(ui.origin+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('textbox',{name:'网址或搜索关键词',exact:true}).fill(origin);await page.getByRole('button',{name:'搜索或打开',exact:true}).tap();const frame=page.frameLocator('iframe[title="主机 Chrome 网页"]');await frame.locator('.headline').waitFor();await page.waitForFunction(()=>document.querySelector('.chrome-browser')?.getAttribute('data-status')==='ready');const tab=real.service.list({kind:'local'}).tabs.at(-1)!,source=real.service.host.get('local',tab.tabId);
 return {browser,page,frame,source,close:async()=>{await browser.close();await real.service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:crypto.randomUUID()});}};
}
it.each(['chrome','webkit'] as const)('preserves script-set html rem sizing, root selectors and later removals in %s',async engine=>{
 const f=await project(engine);
 try{await expect.poll(()=>f.frame.locator('.headline').evaluate(n=>getComputedStyle(n).fontSize)).toBe('21.08px');expect(await f.frame.locator('.headline').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(12, 34, 56)');
  await f.source.evaluate('document.documentElement.style.setProperty("--large-icon","url(data:image/svg+xml;base64,"+"A".repeat(4100)+")");document.documentElement.style.fontSize="50px"');await expect.poll(()=>f.frame.locator('.headline').evaluate(n=>getComputedStyle(n).fontSize)).toBe('17px');
  await f.source.evaluate('document.documentElement.removeAttribute("style");document.documentElement.removeAttribute("class")');await expect.poll(()=>f.frame.locator('.headline').evaluate(n=>getComputedStyle(n).fontSize)).toBe('4.08px');expect(await f.frame.locator('.headline').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(0, 0, 0)');
 }finally{await f.close();}
},20000);
it.each(['chrome','webkit'] as const)('keeps semantic image containers and attribution as real locally rendered content in %s',async engine=>{
 const f=await project(engine);
 try{await expect.poll(()=>f.frame.locator('figure img').count()).toBe(1);await expect.poll(()=>f.frame.locator('figure img').evaluate(n=>(n as HTMLImageElement).naturalWidth)).toBe(1);expect(await f.frame.locator('#photo').evaluate(n=>n.getBoundingClientRect().width)).toBe(124);expect(await f.frame.locator('figcaption').innerText()).toBe('图片说明');expect(await f.frame.locator('cite').innerText()).toBe('新闻来源');expect(await f.frame.locator('[data-chrome-full]').count()).toBe(0);
 }finally{await f.close();}
},20000);
it.each(['chrome','webkit'] as const)('displays and refreshes inline images labelled image/jpg in %s',async engine=>{
 const f=await project(engine);
 try{
  const image=f.frame.locator('#inline-picture');
  // Some sites use the JPG label for both PNG and JPEG bytes.
  await f.source.evaluate(`(()=>{const picture=document.createElement('img'), canvas=document.createElement('canvas');
    picture.id='inline-picture';canvas.width=16;canvas.height=16;
    picture.src=canvas.toDataURL('image/png').replace('image/png','image/jpg');document.body.append(picture);})()`);
  await expect.poll(()=>image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(16);
  await f.source.evaluate(`(()=>{const canvas=document.createElement('canvas');canvas.width=24;canvas.height=24;
    document.getElementById('inline-picture').src=canvas.toDataURL('image/jpeg').replace('image/jpeg','image/jpg');})()`);
  await expect.poll(()=>image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBe(24);
 }finally{await f.close();}
},20000);
it.each(['chrome','webkit'] as const)('preserves translated text wrappers instead of replacing each word with a component fallback in %s',async engine=>{
 const f=await project(engine);
 try{await f.source.evaluate('document.querySelector("h2").innerHTML=\'<font style="vertical-align:inherit"><font style="vertical-align:inherit">NBA 今日比赛</font></font>\'');
  await expect.poll(()=>f.frame.locator('.headline').innerText()).toBe('NBA 今日比赛');
  expect(await f.frame.locator('.headline [data-chrome-full]').count()).toBe(0);
  expect(await f.frame.locator('.headline').evaluate(n=>n.getBoundingClientRect().height)).toBeLessThan(80);
 }finally{await f.close();}
},20000);
