import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('shows and copies the actual phone URL directly in settings for development and stable computers',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  const computerUrl='https://example.com/computers/11111111-1111-4111-8111-111111111111/';
  let channel='development',mobileUrl='https://example.com:8445/';
  await page.route('**/api/computers/setup',route=>route.fulfill({json:{configured:true,channel,canManage:false,owner:false,name:'Fixture',platform:'darwin',url:computerUrl,mobileUrl,restartRequired:false}}));
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-settings.html`;
  for(const current of [{channel:'development',mobileUrl:'https://example.com:8445/'},{channel:'stable',mobileUrl:computerUrl}]){
   channel=current.channel;mobileUrl=current.mobileUrl;await page.goto(url);
   const entry=page.getByRole('region',{name:'手机访问网址',exact:true});await entry.waitFor();
   expect(await entry.getByRole('link',{name:mobileUrl,exact:true}).getAttribute('href')).toBe(mobileUrl);
   await entry.getByRole('button',{name:'复制网址',exact:true}).click();
   expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(mobileUrl);
  }
 }finally{await browser.close();await server.close();}
},30000);

it('accepts only one connection password on stable and keeps cloud management absent even for a legacy owner',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);const requests:{path:string;body?:unknown}[]=[];let configured=false,restartRequired=true;
  const setup=()=>({configured,channel:'stable',canManage:false,owner:true,name:'Fixture',platform:'darwin',...(configured?{url:'https://example.com/computers/11111111-1111-4111-8111-111111111111/',restartRequired}:{})});
  await page.route('**/api/computers/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;requests.push({path,...(request.method()==='POST'?{body:request.postDataJSON()}:{})});
   if(path.endsWith('/setup'))return route.fulfill({json:setup()});
   if(path.endsWith('/enroll')){configured=true;return route.fulfill({json:{url:setup().url,restartRequired:true}});}
   if(path.endsWith('/restart')){restartRequired=false;return route.fulfill({json:{restarting:true}});}
   return route.fulfill({status:403,json:{error:'管理接口禁止访问'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-settings.html`);
  const password=page.getByLabel('连接密码',{exact:true});await password.waitFor();
  expect(await page.getByLabel('公网网址',{exact:true}).count()).toBe(0);
  expect(await page.getByRole('heading',{name:'电脑管理',exact:true}).count()).toBe(0);
  expect(await page.getByLabel('电脑名称',{exact:true}).count()).toBe(0);
  await password.fill('MB1.fixture-connection-password');await page.getByRole('button',{name:'连接云端',exact:true}).click();
  await page.getByText('本机已启用云端连接。',{exact:true}).waitFor();
  expect(requests.filter(value=>value.path.endsWith('/enroll'))).toEqual([{path:'/api/computers/enroll',body:{connectionCode:'MB1.fixture-connection-password'}}]);
  expect(requests.some(value=>value.path.includes('/admin'))).toBe(false);
  expect(requests.filter(value=>value.path.endsWith('/restart'))).toHaveLength(1);
 }finally{await browser.close();await server.close();}
},30000);

it('uses accounts for development access without fetching or exposing legacy computer invitations',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);const requests:string[]=[];let canManage=false,configured=false;
  await page.route('**/api/computers/**',route=>{
   const path=new URL(route.request().url()).pathname;requests.push(path);
   if(path.endsWith('/setup'))return route.fulfill({json:{configured,channel:'development',canManage,owner:false,name:'Fixture',platform:'darwin'}});
   if(path.endsWith('/admin'))return route.fulfill({json:{computers:[{id:'old',name:'Legacy host',enrolled:true,revoked:false,online:true}]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  for(const owner of [false,true]){
   canManage=owner;configured=owner;
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-settings.html`);
   await page.getByText(/邮箱.*激活.*自动/).waitFor();
   expect(await page.getByLabel('连接密码',{exact:true}).count()).toBe(0);
   expect(await page.getByRole('button',{name:'生成连接密码',exact:true}).count()).toBe(0);
   expect(await page.getByRole('button',{name:/移除.*接入/}).count()).toBe(0);
   expect(await page.getByRole('button',{name:'帐号与邀请码',exact:true}).count()).toBe(owner?1:0);
  }
  expect(requests.some(path=>path.endsWith('/admin')||path.endsWith('/invite')||path.endsWith('/revoke'))).toBe(false);
 }finally{await browser.close();await server.close();}
},30000);

it('keeps a saved enrollment when activation loses its reply without redeeming or restarting again',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);let enrolled=0,restarts=0;
  await page.route('**/api/computers/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/setup'))return route.fulfill({json:{configured:enrolled>0,channel:'stable',canManage:false,name:'Fixture',platform:'darwin',...(enrolled?{url:'https://example.com/computers/11111111-1111-4111-8111-111111111111/',restartRequired:true}:{})}});
   if(path.endsWith('/enroll')){enrolled++;return route.fulfill({json:{url:'https://example.com/computers/11111111-1111-4111-8111-111111111111/',restartRequired:true}});}
   if(path.endsWith('/restart')){restarts++;return route.abort('connectionreset');}
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-settings.html`);
  await page.getByLabel('连接密码',{exact:true}).fill('MB1.fixture-connection-password');
  await page.getByRole('button',{name:'连接云端',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'接入已保存，连接启用状态尚未确认'}).waitFor();
  expect({enrolled,restarts}).toEqual({enrolled:1,restarts:1});
  expect(await page.getByLabel('连接密码',{exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'启用连接',exact:true}).isEnabled()).toBe(true);
  await page.reload();await page.getByRole('button',{name:'启用连接',exact:true}).waitFor();
  expect({enrolled,restarts}).toEqual({enrolled:1,restarts:1});
 }finally{await browser.close();await server.close();}
},30000);

it('opens the owner account page and reveals only the requested account invitation',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']}),page=await context.newPage();page.setDefaultTimeout(5000);const revealed:string[]=[];
  const code='ABCD-1234-ABCD-1234-ABCD-1234',accountId='8a0a0000-0000-4000-8000-000000000001';
  await page.route('**/api/computers/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/setup'))return route.fulfill({json:{configured:true,channel:'development',canManage:true,name:'Owner',platform:'darwin'}});
   if(path.endsWith('/admin'))return route.fulfill({json:{computers:[]}});
   if(path.endsWith('/admin/accounts'))return route.fulfill({json:{accounts:[{id:accountId,username:'person@example.com',email:'person@example.com',activation:'pending',createdAt:Date.now(),activatedAt:null,computerCount:0,onlineComputerCount:0,activeSessions:2,computers:[]}]}});
   if(path.endsWith('/admin/accounts/invitation')){revealed.push(route.request().postDataJSON().accountId);return route.fulfill({json:{accountId,code,activation:'pending'}});}
   return route.fulfill({status:404});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/computer-settings.html`);
  await page.getByRole('button',{name:'帐号与邀请码',exact:true}).click();const panel=page.getByRole('dialog',{name:'帐号与邀请码',exact:true});await panel.waitFor();
  await panel.getByText('person@example.com',{exact:true}).waitFor();expect(revealed).toEqual([]);expect(await panel.getByText(code,{exact:true}).count()).toBe(0);
  await panel.getByRole('button',{name:'查看邀请码',exact:true}).click();await panel.getByText(code,{exact:true}).waitFor();expect(revealed).toEqual([accountId]);
  await panel.getByRole('button',{name:'复制邀请码',exact:true}).click();expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(code);
  expect(await panel.innerText()).toContain('有效登录 2');expect(await panel.innerText()).toContain('已接入电脑 0');
  page.once('dialog',dialog=>dialog.dismiss());await panel.getByRole('button',{name:'移除未激活登记',exact:true}).click();
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await panel.getByRole('button',{name:'关闭',exact:true}).click();expect(await panel.count()).toBe(0);
 }finally{await browser.close();await server.close();}
},30000);
