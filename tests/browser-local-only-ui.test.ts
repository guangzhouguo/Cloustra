import {expect,test} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';

test.each(['chromium','webkit'] as const)('exposes only our local browser UI even when an older host advertises full rendering (%s)',async engine=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await({chromium,webkit}[engine]).launch();
 try{const page=await browser.newPage({viewport:{width:390,height:844}}),requests:string[]=[];page.on('request',r=>{if(r.url().includes('/render/'))requests.push(new URL(r.url()).pathname);});
 await page.route('**/api/**',route=>route.fulfill({json:{available:true,tabs:[],source:'standalone-chromium',renderProtocol:1,availableSources:[{source:'standalone',label:'云舱浏览器'},{source:'default',label:'日常 Chrome'}]}}));
 await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as any).port+'/tests/fixtures/chrome-browser-mobile.html');await page.getByRole('region',{name:'云舱浏览器'}).waitFor();await page.getByRole('button',{name:'浏览器菜单',exact:true}).click();
 expect(await page.getByRole('button',{name:'完整显示',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'日常 Chrome',exact:true}).count()).toBe(0);
 await page.getByRole('button',{name:'放大网页'}).click();expect(await page.getByRole('button',{name:'重置网页缩放'}).textContent()).toBe('110%');expect(requests).toEqual([]);
 }finally{await browser.close();await vite.close();}
},30000);
