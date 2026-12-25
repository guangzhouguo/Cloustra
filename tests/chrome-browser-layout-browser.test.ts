import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
// The local homepage and navigation must remain reachable on phone, tablet and desktop.
it.each([390,820,1180,1280,1800])('fits the local homepage and research controls at %dpx',async(width)=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage({viewport:{width,height:844},isMobile:width<1200,hasTouch:width<1200});await page.route('**/api/**',route=>route.fulfill({json:route.request().url().includes('/browser-plugin/status')?{available:true,state:'ready',origin:'https://browser.test:8449',certificateSha256:'ab:'.repeat(31)+'cd'}:{available:true,tabs:[],renderProtocol:1,requests:[],connection:{configured:false}}}));await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/uw-chatgpt.html?browserlayout');
 const panel=page.getByRole('region',{name:'新版云舱浏览器',exact:true});await panel.waitFor();await panel.getByRole('textbox',{name:'在 Google 中搜索或输入网址',exact:true}).waitFor();expect(await panel.getByAltText('Google').isVisible()).toBe(true);expect(await panel.getByRole('button',{name:'添加快捷方式',exact:true}).isVisible()).toBe(true);
 expect(await page.getByRole('region',{name:'Chrome 云插件',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'DOM 浏览器（试验）',exact:true}).count()).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.getByRole('button',{name:'网页研究',exact:true}).click();await page.getByRole('region',{name:'网页助手',exact:true}).waitFor();await page.getByRole('button',{name:'云舱浏览器',exact:true}).click();await panel.waitFor();
 }finally{await browser.close();await vite.close();}
},20000);
