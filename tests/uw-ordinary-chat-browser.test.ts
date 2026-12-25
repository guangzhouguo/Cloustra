import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const id='11111111-1111-4111-8111-111111111111';
let vite:ViteDevServer,browser:Browser,cacheDir:string,base:string;
beforeAll(async()=>{cacheDir=await mkdtemp(join(tmpdir(),'uw-ordinary-ui-'));vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();base=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});});
afterAll(async()=>{await browser?.close();await vite?.close();await rm(cacheDir,{recursive:true,force:true});});
it('selects ordinary Chat without sending and preserves pending text across a phone reload',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);let verified=false,selected=false,posts=0,receipt:any;
 const view=()=>({sessionId:id,requests:receipt?[receipt]:[],context:null,connection:{configured:selected&&!receipt,source:'native-desktop',reason:''},native:{available:true,canCreateChat:verified,canCreateWork:true,choices:[],threadId:null,title:'',mode:selected?'chat':null,history:[],hasMore:false,busy:false}});
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/native')){expect(route.request().postDataJSON()).toEqual({kind:'new-chat'});selected=true;return route.fulfill({json:{selected:true}});}
  if(path.endsWith('/messages')){posts++;const body=route.request().postDataJSON();receipt={id:'receipt',...body,sessionId:id,source:'native-desktop',nativeDelivery:'unknown',status:'running',reply:'',error:'普通 Chat 创建结果待核对',createdAt:'2026-10-22T00:00:00Z'};return route.fulfill({status:202,json:receipt});}
  return route.fulfill({json:view()});
 });
 try{
  await page.goto(base+'/tests/fixtures/uw-chatgpt.html');await page.getByLabel('原生会话').waitFor();expect(await page.locator('option[value="new-chat"]').evaluate(node=>(node as HTMLOptionElement).disabled)).toBe(true);
  verified=true;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await expect.poll(()=>page.locator('option[value="new-chat"]').evaluate(node=>(node as HTMLOptionElement).disabled)).toBe(false);
  await page.getByLabel('原生会话').selectOption('new-chat');await expect.poll(()=>selected).toBe(true);expect(posts).toBe(0);
  await page.getByLabel('向 ChatGPT 提问').fill('首条消息，等待核对');await expect.poll(()=>page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(false);await page.getByRole('button',{name:'发送',exact:true}).click();await expect.poll(()=>posts).toBe(1);
  expect(await page.getByLabel('向 ChatGPT 提问').inputValue()).toBe('首条消息，等待核对');await page.reload();await page.getByLabel('向 ChatGPT 提问').waitFor();expect(await page.getByLabel('向 ChatGPT 提问').inputValue()).toBe('首条消息，等待核对');expect(posts).toBe(1);expect(await page.locator('body').innerText()).toContain('普通 Chat');
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
});
it('opens the one Butler login entry for this UW session, ignoring other computers',async()=>{
 const page=await browser.newPage({viewport:{width:820,height:1180}});page.setDefaultTimeout(5000);let appSession='';
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;
  if(path.startsWith('/api/uw/chatgpt/'))return route.fulfill({json:{sessionId:id,requests:[],context:null,connection:{configured:false,source:'native-desktop'},native:{available:true,choices:[],threadId:null,title:'',mode:null,history:[],hasMore:false,busy:false,canCreateWork:false}}});
  if(path==='/api/browser/chatgpt')return route.fulfill({json:{generation:crypto.randomUUID(),stage:'verified',canCreateChat:true,reason:'已有其他会话的验证记录',probe:{id:crypto.randomUUID(),appSessionId:'22222222-2222-4222-8222-222222222222',phase:'verified'}}});
  if(path.endsWith('/verify/start')){appSession=route.request().postDataJSON().appSessionId;return route.fulfill({status:409,json:{error:'请先登录'}});}
  return route.fulfill({json:{jobs:[],configured:false,total:0,features:[]}});
 });
 try{
  await page.goto(base+'/tests/fixtures/uw-chatgpt.html?navigation');await page.getByRole('button',{name:'在云舱浏览器连接 ChatGPT'}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('butler:open-chatgpt-browser',{detail:{computer:'/computers/99999999-9999-4999-8999-999999999999',sessionId:'11111111-1111-4111-8111-111111111111'}})));expect(await page.getByLabel('当前应用').innerText()).toBe('codex');
  await page.getByRole('button',{name:'在云舱浏览器连接 ChatGPT'}).click();await page.getByRole('button',{name:'打开 ChatGPT 登录窗口'}).waitFor();expect(await page.getByLabel('当前应用').innerText()).toBe('butler');
  await page.getByText('已有其他会话的验证记录',{exact:true}).waitFor();expect(await page.getByText('原生连接已验证',{exact:true}).count()).toBe(0);
  await page.getByText('验证普通 Chat 与原生续聊',{exact:true}).click();await page.getByRole('button',{name:'验证普通聊天连接',exact:true}).click();await expect.poll(()=>appSession).toBe(id);expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
});
