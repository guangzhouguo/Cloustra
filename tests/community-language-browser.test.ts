import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {AddressInfo} from 'node:net';

it('opens Community Hall and Meetings in the shell language and updates the same view without writing to web storage',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+(vite.httpServer!.address() as AddressInfo).port;
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  await page.route('**/api/account/**',route=>route.fulfill({json:{account:null}}));
  await page.addInitScript(()=>{
   localStorage.setItem('cloustra:language','zh-CN');
   Object.assign(window,{cloustraCommunity:{language:'en',onLanguage(fn:unknown){Object.assign(window,{notifyLanguage:fn});return ()=>{};}}});
  });
  for(const [path,selector,en,zh] of [['/social/','.social-brand h1','Cloustra Messages','云舱消息'],['/social/conferences/','.conference-brand','Cloustra Meetings','云舱会议']]){
   await page.goto(base+path);
   const label=page.locator(selector);
   await label.waitFor({timeout:9000});
   await expect.poll(()=>label.textContent()).toBe(en);
   if(path==='/social/')await expect.poll(()=>page.title()).toBe('Community Hall · Cloustra');
   if(path==='/social/')await page.getByRole('button',{name:'Contacts'}).waitFor({timeout:3000});
   await page.setViewportSize({width:390,height:844});
   await page.evaluate(()=>(window as any).notifyLanguage('zh-CN'));
   await expect.poll(()=>label.textContent()).toBe(zh);
   if(path==='/social/')await expect.poll(()=>page.title()).toBe('邻里会馆 · Cloustra');
   await page.evaluate(()=>(window as any).notifyLanguage('en'));
   await expect.poll(()=>label.textContent()).toBe(en);
   expect(await page.evaluate(()=>localStorage.getItem('cloustra:language'))).toBe('zh-CN');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
 }finally{await browser.close();await vite.close();}
},45000);

it('allows web visitors to choose English in the hall and retain it when joining meetings',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  await vite.listen();
  const base='http://127.0.0.1:'+(vite.httpServer!.address() as AddressInfo).port;
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(6500);
  await page.route('**/api/account/**',route=>route.fulfill({json:{account:null}}));
  await page.goto(base+'/social/');
  await page.getByRole('combobox',{name:'界面语言'}).selectOption('en');
  await page.getByRole('heading',{name:'Cloustra Messages'}).waitFor();
  await expect.poll(()=>page.locator('.social-app').innerText()).not.toMatch(/[\u4e00-\u9fff]/);
  await page.getByRole('link',{name:'Cloustra Meetings'}).click();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('link',{name:'Cloustra Meetings'}).waitFor();
  await expect.poll(()=>page.locator('.conference-app').innerText()).not.toMatch(/[\u4e00-\u9fff]/);
  await page.getByRole('combobox',{name:'Language'}).selectOption('zh-CN');
  await page.getByRole('link',{name:'云舱会议'}).waitFor();
 }finally{await browser.close();await vite.close();}
},45000);
