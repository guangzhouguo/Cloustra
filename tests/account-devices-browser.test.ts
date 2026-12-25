import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright-core';
const engines=[{name:process.platform==='win32'?'Edge':'Chrome',launch:()=>chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true})},{name:'WebKit',launch:()=>webkit.launch({headless:true})}];
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',owner='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444',session='55555555-5555-4555-8555-555555555555';
it.each(engines)('keeps targets independent and isolates cached views across accounts [$name]',async({launch})=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await launch();
 try{
  const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port,html=await readFile(new URL('./fixtures/account-devices.html',import.meta.url),'utf8');let user=owner,expired=false;
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await context.route('**/computers/**',route=>{const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/api/account/session'))return route.fulfill({status:expired?401:200,contentType:'application/json',body:JSON.stringify(expired?{code:'ACCOUNT_REQUIRED'}:{account:{id:user,username:user===owner?'owner':'other',brainId:a},session:{id:session,deviceName:'phone',expiresAt:Date.now()+60000},csrfToken:'c'.repeat(64),hostId:path.split('/')[2],hosts:[{id:a,name:'Mac mini',url:origin+'/computers/'+a+'/',platform:'darwin',online:true},{id:b,name:'B',url:origin+'/computers/'+b+'/',platform:'darwin',online:true}]})});
   return route.fulfill({contentType:'text/html',body:html});
  });
  const phone=await context.newPage(),ipad=await context.newPage(),computer=await context.newPage();for(const page of [phone,ipad,computer])page.setDefaultTimeout(5000);
  await phone.goto(origin+'/computers/'+a+'/');await ipad.goto(origin+'/computers/'+a+'/');await computer.goto(origin+'/computers/'+b+'/');await phone.getByText('授权后的工作台',{exact:true}).waitFor();
  await phone.getByRole('button',{name:/切换设备/}).click();expect(await phone.getByRole('button',{name:'一键开发'}).count()).toBe(0);await phone.getByRole('link',{name:/B/}).click();await phone.getByText('授权后的工作台',{exact:true}).waitFor();expect(new URL(phone.url()).pathname).toBe('/computers/'+b+'/');expect(new URL(ipad.url()).pathname).toBe('/computers/'+a+'/');expect(new URL(computer.url()).pathname).toBe('/computers/'+b+'/');
  await Promise.all([phone.waitForResponse(response=>response.url().endsWith('/api/account/session')),phone.evaluate(()=>{(window as any).accountFixture.route('direct');window.dispatchEvent(new Event('focus'));})]);
  await phone.waitForTimeout(50);
  expect(await phone.evaluate(()=>(window as any).accountFixture.route())).toBe('direct');
  expect(await phone.evaluate(()=>(window as any).accountFixture.cache())).toEqual({text:'private A'});const originalScope=await phone.evaluate(()=>(window as any).accountFixture.scope());
  user=other;await phone.reload();await phone.getByText('授权后的工作台',{exact:true}).waitFor();await phone.evaluate(()=>(window as any).fixtureText='private B');expect(await phone.evaluate(()=>(window as any).accountFixture.cache())).toEqual({text:'private B'});expect(await phone.evaluate(()=>(window as any).accountFixture.scope())).not.toBe(originalScope);
  expired=true;await phone.evaluate(()=>window.dispatchEvent(new Event('focus')));await phone.getByRole('link',{name:'登录云舱帐号',exact:true}).waitFor();expect(await phone.getByText('授权后的工作台',{exact:true}).count()).toBe(0);
  for(const width of [320,390,768]){await ipad.setViewportSize({width,height:844});expect(await ipad.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 }finally{await browser.close();await vite.close();}
},35000);
it.each(engines)('removes only a confirmed, still offline registration with a fresh account session [$name]',async({launch})=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await launch();
 try{
  const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port,html=await readFile(new URL('./fixtures/account-devices.html',import.meta.url),'utf8');
  const old='66666666-6666-4666-8666-666666666666',unknown='77777777-7777-4777-8777-777777777777';
  const host=(id:string,name:string,online?:boolean)=>({id,name,url:origin+'/computers/'+id+'/',platform:'darwin',online});
  let csrf='a'.repeat(64),accountId=owner,online=false,removed=false,loseReply=true,reads=0;
  const posts:unknown[]=[];
  const context=await browser.newContext({viewport:{width:320,height:800},isMobile:true,hasTouch:true});
  await context.route('**/computers/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/api/account/session')){
    reads++;
    return route.fulfill({json:{account:{id:accountId,username:'owner',activation:'active',brainId:b},session:{id:session,expiresAt:Date.now()+60000},
     csrfToken:csrf,hostId:a,hosts:[host(a,'Current',false),host(b,'Host',false),host(unknown,'Unknown'),host(other,'Office Mac',true),...removed?[]:[host(old,'Office Mac',online)]]}});
   }
   if(path.endsWith('/api/phone-devices'))return route.fulfill({json:{phones:[{id:b,name:'Phone',online:false}]}});
   return route.fulfill({contentType:'text/html',body:html});
  });
  await context.route('**/api/account/hosts/remove',route=>{
   const request=route.request(),headers=request.headers();
   posts.push([request.method(),headers['x-cloustra-account'],headers['x-cloustra-account-csrf'],request.postDataJSON()]);
   if(loseReply)return route.abort();
   removed=true;return route.fulfill({json:{removed:true}});
  });
  const page=await context.newPage();page.setDefaultTimeout(5000);
  const url=origin+'/computers/'+a+'/';await page.goto(url);
  await page.locator('.account-avatar').click();
  const remove=page.locator('.account-device-remove'),link=page.locator('a.account-device[href*="'+old+'"]'),dialog=page.locator('.account-remove-dialog');
  await page.getByText('Phone',{exact:true}).waitFor();
  expect(await remove.count()).toBe(1);
  expect(await remove.getAttribute('aria-label')).toMatch(/Office Mac.*666666/);
  expect(await page.locator('.account-device-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await link.click({button:'right'});
  expect(await dialog.innerText()).toMatch(/Office Mac.*666666.*项目.*会话.*文件/s);
  await dialog.getByRole('button',{name:'取消'}).click();
  await link.dispatchEvent('pointerdown',{button:0,pointerId:1,pointerType:'touch',clientX:12,clientY:40});
  await link.dispatchEvent('pointermove',{pointerId:1,pointerType:'touch',clientX:12,clientY:82});
  await page.waitForTimeout(560);
  expect(await dialog.isVisible()).toBe(false);
  await link.dispatchEvent('pointerdown',{button:0,pointerId:2,pointerType:'touch',clientX:12,clientY:40});
  await dialog.waitFor();
  await link.dispatchEvent('pointerup',{pointerId:2,pointerType:'touch'});
  await link.dispatchEvent('click',{detail:1});
  await page.keyboard.press('Escape');
  expect(page.url()).toBe(url);expect(posts).toEqual([]);
  expect(await page.evaluate(key=>localStorage.getItem(key),'cloustra:selected-host:'+owner)).toBeNull();
  await remove.click();online=true;
  await dialog.getByRole('button',{name:'移除',exact:true}).click();
  await dialog.getByText(/设备状态已变化/).waitFor();
  expect(posts).toEqual([]);expect(await remove.count()).toBe(0);
  online=false;await page.reload();await page.locator('.account-avatar').click();await remove.click();
  accountId=other;await dialog.getByRole('button',{name:'移除',exact:true}).click();
  await dialog.waitFor({state:'hidden'});expect(posts).toEqual([]);
  accountId=owner;await page.reload();await page.locator('.account-avatar').click();await remove.click();
  csrf='';await dialog.getByRole('button',{name:'移除',exact:true}).click();
  await dialog.getByText(/未能核实设备状态/).waitFor();expect(posts).toEqual([]);
  await dialog.getByRole('button',{name:'关闭'}).click();await remove.click();
  csrf='b'.repeat(64);const before=reads;
  await dialog.getByRole('button',{name:'移除',exact:true}).evaluate(el=>{(el as HTMLElement).click();(el as HTMLElement).click();});
  await dialog.getByText(/无法确认移除结果/).waitFor();
  expect(posts).toEqual([['POST','1',csrf,{hostId:old}]]);expect(reads).toBeGreaterThanOrEqual(before+2);
  await dialog.getByRole('button',{name:'关闭'}).click();
  await page.evaluate("import('/src/client/language.ts').then(module=>module.applyViewLanguage('en'))");
  loseReply=false;await remove.click();
  expect(await dialog.innerText()).toMatch(/Projects, chats and files/);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await dialog.getByRole('button',{name:'Remove',exact:true}).click();
  await dialog.waitFor({state:'hidden'});await link.waitFor({state:'detached'});
  expect(await page.getByRole('link',{name:/Office Mac/}).count()).toBe(1);
  expect(posts).toHaveLength(2);expect(page.url()).toBe(url);
 }finally{await browser.close();await vite.close();}
},35000);

it.each(engines)('switches development only for the current computer [$name]',async({launch})=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await launch();
 try{
  const upstream='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port,html=await readFile(new URL('./fixtures/account-devices.html',import.meta.url),'utf8');
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await context.route('https://hub.example*/**',async route=>{
   const url=new URL(route.request().url()),development=!!url.port,hostId=url.port==='8446'?b:development?a:url.pathname.split('/')[2];
   if(url.pathname.endsWith('/api/account/session'))return route.fulfill({contentType:'application/json',body:JSON.stringify({account:{id:owner,username:'owner',brainId:a},session:{id:session,deviceName:'phone',expiresAt:Date.now()+60000},csrfToken:'c'.repeat(64),hostId,accountOrigin:'https://hub.example',development,hosts:[{id:a,name:'Mac mini',url:'https://hub.example/computers/'+a+'/',developmentUrl:'https://hub.example:8445/',platform:'darwin',online:true},{id:b,name:'Laptop',url:'https://hub.example/computers/'+b+'/',developmentUrl:'https://hub.example:8446/',platform:'darwin',online:true}]})});
   if(url.pathname==='/'||url.pathname==='/computers/'+a+'/'||url.pathname==='/computers/'+b+'/')return route.fulfill({contentType:'text/html',body:html});
   const response=await route.fetch({url:upstream+url.pathname+url.search});return route.fulfill({response});
  });
  const page=await context.newPage();page.setDefaultTimeout(6000);
  await page.goto('https://hub.example/computers/'+a+'/');await page.getByText('授权后的工作台',{exact:true}).waitFor();
  await page.getByRole('button',{name:/切换设备/}).click();await page.getByRole('button',{name:'一键开发',exact:true}).click();
  await page.waitForURL(url=>url.origin==='https://hub.example:8445');await page.getByText('授权后的工作台',{exact:true}).waitFor();
  await page.getByRole('button',{name:/切换设备/}).click();await page.getByRole('link',{name:/Laptop/}).click();
  await page.waitForURL(url=>url.pathname==='/computers/'+b+'/');await page.getByText('授权后的工作台',{exact:true}).waitFor();
  await page.getByRole('button',{name:/切换设备/}).click();await page.getByRole('button',{name:'一键开发',exact:true}).click();
  await page.waitForURL(url=>url.origin==='https://hub.example:8446');await page.getByText('授权后的工作台',{exact:true}).waitFor();
  await page.getByRole('button',{name:/切换设备/}).click();await page.getByRole('button',{name:'开发模式 · 返回普通入口'}).click();
  await page.waitForURL(url=>url.pathname==='/computers/'+b+'/');await page.getByText('授权后的工作台',{exact:true}).waitFor();
  await page.goto('https://hub.example:8445/#web');
  await page.getByRole('button',{name:/切换设备/}).click();
  await page.getByText('网址访问',{exact:true}).click();
  const addresses=()=>page.locator('.account-addresses a').allTextContents();
  expect(await addresses()).toEqual(['https://hub.example:8445/','https://hub.example/computers/'+a+'/']);
  await page.getByRole('link',{name:/Laptop/}).click();
  await page.waitForURL(url=>url.origin==='https://hub.example:8446');
  await page.getByRole('button',{name:/切换设备/}).click();
  await page.getByText('网址访问',{exact:true}).click();
  expect(await addresses()).toEqual(['https://hub.example:8446/','https://hub.example/computers/'+b+'/']);
 }finally{await browser.close();await vite.close();}
},35000);
