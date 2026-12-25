import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

it('opens real-page login without a research model and never replays uncertain input',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-chat-login-ui-')),vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  const jpeg=(await page.screenshot({type:'jpeg'})).toString('base64'),windowId=randomUUID(),generation=randomUUID();let frames=0,inputs=0,closed=0;
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/browser/chatgpt')return route.fulfill({json:{generation,stage:'signed-out',canCreateChat:false,reason:'请登录'}});
   if(path.endsWith('/window/open'))return route.fulfill({json:{windowId,generation}});
   if(path.endsWith('/window/frame')){frames++;return route.fulfill({json:{id:randomUUID(),windowId,generation,origin:'https://chatgpt.com',width:480,height:800,image:'data:image/jpeg;base64,'+jpeg}});}
   if(path.endsWith('/window/input')){inputs++;return route.fulfill({status:502,json:{error:'操作结果待核对'}});}
   if(path.endsWith('/window/close')){closed++;return route.fulfill({status:204});}
   return route.fulfill({json:{jobs:[],configured:false,total:0}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/chatgpt-browser-login.html`);
  await page.getByRole('button',{name:'打开 ChatGPT 登录窗口'}).click();const dialog=page.getByRole('dialog',{name:'ChatGPT 登录'});await dialog.waitFor();
  await dialog.getByRole('img',{name:'ChatGPT 实时网页'}).waitFor();expect(await dialog.innerText()).toContain('https://chatgpt.com');
  await dialog.getByLabel('网页输入内容').fill('typed-secret');await dialog.getByRole('button',{name:'输入到网页'}).click();
  await expect.poll(()=>inputs).toBe(1);await page.waitForTimeout(1100);expect(inputs).toBe(1);
  expect(await dialog.getByRole('img').count()).toBe(1);expect(await dialog.getByLabel('网页输入内容').inputValue()).toBe('');
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
  await dialog.getByRole('button',{name:'关闭登录窗口'}).click();await expect.poll(()=>closed).toBe(1);const last=frames;await page.waitForTimeout(1100);expect(frames).toBe(last);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
it('shows exact probe text and requires a separate explicit native continuation',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-chat-probe-ui-')),vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);let start=0,continued=0,probe:any;
  const view=()=>({generation:randomUUID(),stage:continued?'verified':'web-ready',canCreateChat:!!continued,reason:'',...(probe?{probe}:{} )});
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/browser/chatgpt')return route.fulfill({json:view()});
   if(path.endsWith('/verify/start')){start++;const input=route.request().postDataJSON();expect(Object.keys(input).sort()).toEqual(['appSessionId','requestId']);probe={id:input.requestId,appSessionId:input.appSessionId,phase:'awaiting-continue'};return route.fulfill({json:view()});}
   if(path.endsWith('/verify/continue')){continued++;probe.phase='verified';return route.fulfill({json:view()});}
   return route.fulfill({json:{jobs:[],configured:false,total:0}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/chatgpt-browser-login.html`);
  await page.getByText('验证普通 Chat 与原生续聊',{exact:true}).click();const preview=await page.getByLabel('普通 Chat 验证消息').innerText();expect(preview).toContain('不含主会话资料');expect(start).toBe(0);expect(continued).toBe(0);
  await page.getByRole('button',{name:'验证普通聊天连接',exact:true}).click();await page.getByRole('button',{name:'执行原生续聊验证',exact:true}).waitFor();expect(start).toBe(1);expect(continued).toBe(0);
  expect(preview).toContain(probe.id);await page.getByRole('button',{name:'执行原生续聊验证',exact:true}).click();await page.getByText('原生连接已验证',{exact:true}).waitFor();expect(continued).toBe(1);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
