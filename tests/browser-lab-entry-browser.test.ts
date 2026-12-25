import {existsSync} from 'node:fs';
import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type BrowserType} from 'playwright-core';
let vite:Awaited<ReturnType<typeof createServer>>,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;});afterAll(async()=>{await vite?.close();});
for(const [name,engine,width,height]of [['Chrome',chromium,430,900],['iPhone WebKit',webkit,390,844],['iPad WebKit',webkit,820,1180]]as const){
 it.skipIf(engine===webkit&&!existsSync(webkit.executablePath())&&process.env.BUTLER_BROWSER_LAB_INTEGRATION!=='1')(name+': local homepage sends explicit browsing to the host without a plugin popup',async()=>{
  const browser=await(engine as BrowserType).launch(engine===chromium?{channel:'chrome'}:{});try{
   const page=await browser.newPage({viewport:{width,height}}),writes:Array<{path:string;url?:string}>=[];let pluginCalls=0,external=0;
   await page.route('**/api/**',route=>{const req=route.request(),path=new URL(req.url()).pathname;if(path.startsWith('/api/browser-plugin/'))pluginCalls++;if(req.method()==='POST')writes.push({path,url:req.postDataJSON()?.url});return path==='/api/browser/chrome/status'?route.fulfill({json:{available:true,tabs:[]}}):route.fulfill({status:503,json:{error:'Synthetic host unavailable'}});});
   page.on('request',req=>{if(!req.url().startsWith(origin)&&!req.url().startsWith('blob:')&&!req.url().startsWith('data:'))external++;});
   await page.goto(origin+'/tests/fixtures/browser-lab-entry.html');const panel=page.getByRole('region',{name:'新版云舱浏览器',exact:true});await panel.getByAltText('Google').waitFor();expect(writes).toEqual([]);expect(pluginCalls).toBe(0);expect(external).toBe(0);
   await panel.getByRole('textbox',{name:'在 Google 中搜索或输入网址',exact:true}).fill('nba');await panel.getByRole('textbox',{name:'在 Google 中搜索或输入网址',exact:true}).press('Enter');await expect.poll(()=>writes.length).toBe(1);expect(writes[0]).toEqual({path:'/api/browser/chrome/interactions/open',url:'https://www.google.com/search?q=nba'});expect(external).toBe(0);expect(pluginCalls).toBe(0);expect(await page.getByRole('button',{name:'DOM 浏览器（试验）',exact:true}).count()).toBe(0);
  }finally{await browser.close();}
 },20000);
}
it('an unavailable host keeps its local homepage usable without dispatching a website write',async()=>{const browser=await chromium.launch({channel:'chrome'});try{const page=await browser.newPage();let writes=0;await page.route('**/api/**',route=>{if(route.request().method()==='POST')writes++;return route.fulfill({json:{available:false,tabs:[]}});});await page.goto(origin+'/tests/fixtures/browser-lab-entry.html');const input=page.getByRole('textbox',{name:'在 Google 中搜索或输入网址',exact:true});await input.waitFor();await input.fill('nba');await input.press('Enter');await page.getByRole('alert').filter({hasText:'当前主机未提供 Chrome 浏览器'}).waitFor();expect(writes).toBe(0);expect(await input.isVisible()).toBe(true);}finally{await browser.close();}},15000);
