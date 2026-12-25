import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('keeps the hub catalog off HTTP during direct navigation and resumes after an explicit cloud selection',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);let reads=0;
  const id='11111111-1111-4111-8111-111111111111';
  await page.route('**/api/computers',route=>{
   reads++;return route.fulfill({json:{computers:[{id:'main',name:'Main',platform:'darwin',url:'/',online:true},{id,name:'Other',platform:'darwin',url:`/computers/${id}/`,online:true}]}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-picker.html`,{waitUntil:'networkidle'});
  expect(reads).toBe(0);
  await page.getByRole('button',{name:'Cloud',exact:true}).click();
  const picker=page.getByLabel('切换电脑',{exact:true});await picker.waitFor();
  expect(reads).toBe(1);expect(await picker.locator('option').count()).toBe(2);
  await page.getByRole('button',{name:'Direct',exact:true}).click();
  expect(await picker.isVisible()).toBe(true);
  await page.getByRole('button',{name:'Remount',exact:true}).click();
  await page.waitForLoadState('networkidle');expect(reads).toBe(1);expect(await picker.count()).toBe(0);
  await page.getByRole('button',{name:'Cloud',exact:true}).click();await picker.waitFor();
  expect(reads).toBe(2);expect(await picker.locator('option').count()).toBe(2);
 }finally{await browser.close();await server.close();}
},30000);
