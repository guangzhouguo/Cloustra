import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {generateKeyPairSync,privateDecrypt,constants} from 'node:crypto';
it.each([390,1280])('encrypts one unlock, clears password after errors, refreshes state and fits %i px',async width=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width,height:844}}),pair=generateKeyPairSync('rsa',{modulusLength:2048});page.setDefaultTimeout(8000);
  let state='locked',lost=true;const posted:{path:string;body:any}[]=[];
  const report=()=>({state,user:'test',accessibility:true,canUnlock:state==='locked',canLock:state==='unlocked',detail:state==='locked'?'主机已锁屏':'主机已解锁'});
  await page.route('**/api/**',route=>{
   const req=route.request(),path=new URL(req.url()).pathname;if(req.method()==='POST')posted.push({path,body:req.postDataJSON()});
   if(path==='/api/host-screen/status')return route.fulfill({json:report()});
   if(path==='/api/host-screen/challenge')return route.fulfill({json:{id:'11111111-1111-4111-8111-111111111111',publicKey:pair.publicKey.export({type:'spki',format:'pem'}),expiresAt:Date.now()+60000}});
   if(path==='/api/host-screen/unlock'){if(lost){lost=false;return route.abort('failed');}state='unlocked';return route.fulfill({json:report()});}
   if(path==='/api/host-screen/lock'){state='locked';return route.fulfill({json:report()});}
   return route.fulfill({status:404,json:{error:'unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html`);
  const password=page.getByLabel('Mac 登录密码',{exact:true});await password.fill('fixture secret');await page.getByRole('button',{name:'解锁主机',exact:true}).click();
  await page.getByRole('alert').waitFor();expect(await password.inputValue()).toBe('');
  const attempts=posted.filter(p=>p.path.endsWith('/unlock'));expect(attempts).toHaveLength(1);expect(attempts[0].body).not.toHaveProperty('password');
  expect(privateDecrypt({key:pair.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(attempts[0].body.ciphertext,'base64')).toString()).toBe('fixture secret');
  await page.getByRole('button',{name:'刷新状态',exact:true}).click();expect(posted.filter(p=>p.path.endsWith('/unlock'))).toHaveLength(1);
  const storage=await page.evaluate(()=>({local:JSON.stringify(localStorage),session:JSON.stringify(sessionStorage)}));expect(JSON.stringify(storage)).not.toContain('fixture secret');
  await password.fill('fixture secret');await page.getByRole('button',{name:'解锁主机',exact:true}).click();await page.getByRole('button',{name:'锁定主机',exact:true}).waitFor();
  expect(await page.getByLabel('Mac 登录密码',{exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'锁定主机',exact:true}).click();await password.waitFor();
  expect(posted.filter(p=>p.path.endsWith('/unlock'))).toHaveLength(2);
  expect(await page.locator('body').evaluate(e=>e.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`.local/host-screen-${width}.png`});
 }finally{await browser.close();await vite.close();}
},40000);
it('opens host control from the phone drawer and keeps its close button visible',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:680}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',route=>route.fulfill({json:{state:'unlocked',user:'fixture',accessibility:false,canLock:true,canUnlock:false,detail:'远程解锁需要系统授权'}}));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html?navigation=1`);
  await page.getByLabel('更多工具',{exact:true}).click();await page.getByRole('button',{name:'主机锁屏',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'主机锁屏',exact:true});await dialog.waitFor();await dialog.getByRole('button',{name:'锁定主机',exact:true}).waitFor();
  const close=dialog.getByRole('button',{name:'关闭主机锁屏',exact:true}),box=await close.boundingBox();expect(box&&box.y>=0&&box.y+box.height<=680).toBe(true);
  await page.screenshot({path:'.local/host-screen-mobile-dialog.png'});await close.click();expect(await dialog.count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);
it('offers password-free one-click unlock on phones and never repeats it after a lost reply',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);let attempts=0;
  await page.route('**/api/**',route=>{
   const request=route.request();
   if(request.url().endsWith('/quick-unlock')){expect(request.postDataJSON()).toEqual({});attempts++;return route.abort('failed');}
   return route.fulfill({json:{state:'locked',user:'fixture',accessibility:true,canLock:false,canUnlock:false,quickUnlockConfigured:true,detail:'已锁屏'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html`);
  await page.getByRole('button',{name:'一键唤醒并解锁',exact:true}).click();await page.getByRole('alert').waitFor();
  await page.getByRole('button',{name:'刷新状态',exact:true}).click();expect(attempts).toBe(1);
  expect(await page.getByRole('button',{name:'忘记保存的密码',exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'设置一键解锁',exact:true}).count()).toBe(0);
 }finally{await browser.close();await vite.close();}
},30000);
it('encrypts local setup with its own challenge purpose and clears the setup field',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),pair=generateKeyPairSync('rsa',{modulusLength:2048});page.setDefaultTimeout(5000);let configured=false;const bodies:unknown[]=[];
  const report=()=>({state:'unlocked',user:'fixture',accessibility:false,canLock:true,canUnlock:false,quickUnlockConfigured:configured,detail:'等待系统授权'});
  await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(path.endsWith('/challenge')){expect(request.postDataJSON()).toEqual({purpose:'remember'});return route.fulfill({json:{id:'11111111-1111-4111-8111-111111111111',publicKey:pair.publicKey.export({type:'spki',format:'pem'}),expiresAt:Date.now()+60000}});}
   if(path.endsWith('/remember')){bodies.push(request.postDataJSON());configured=true;}
   if(path.endsWith('/forget'))configured=false;
   return route.fulfill({json:report()});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html?local=1`);
  await page.getByRole('button',{name:'设置一键解锁',exact:true}).click();await page.getByLabel('保存的 Mac 登录密码',{exact:true}).fill('setup-only-synthetic');await page.getByRole('button',{name:'保存到主机钥匙串',exact:true}).click();
  await page.getByRole('button',{name:'忘记保存的密码',exact:true}).waitFor();expect(await page.getByLabel('保存的 Mac 登录密码',{exact:true}).count()).toBe(0);
  expect(bodies).toHaveLength(1);expect(JSON.stringify(bodies)).not.toContain('setup-only-synthetic');
  expect(privateDecrypt({key:pair.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from((bodies[0] as {ciphertext:string}).ciphertext,'base64')).toString()).toBe('setup-only-synthetic');
  await page.getByRole('button',{name:'忘记保存的密码',exact:true}).click();await page.getByRole('button',{name:'设置一键解锁',exact:true}).waitFor();
 }finally{await browser.close();await vite.close();}
},30000);
it('keeps login controls readable with the dark application palette',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{const page=await browser.newPage();await page.route('**/api/**',route=>route.fulfill({json:{state:'locked',user:'fixture',accessibility:true,canLock:false,canUnlock:true,detail:'已锁屏'}}));await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html`);await page.getByLabel('Mac 登录密码',{exact:true}).waitFor();await page.evaluate(()=>{document.documentElement.dataset.theme='dark';document.documentElement.style.setProperty('--ink','#e6eee8');document.documentElement.style.setProperty('--white','#202923');document.documentElement.style.setProperty('--surface','#202923');});const color=await page.getByLabel('Mac 登录密码',{exact:true}).evaluate(e=>getComputedStyle(e).color);expect(color).toBe('rgb(230, 238, 232)');}finally{await browser.close();await vite.close();}
},30000);
it.each([false,true])('shows preparation permission honestly and never claims an absent password field is ready (local=%s)',async local=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:local?1280:390,height:844}});page.setDefaultTimeout(5000);
  const state={state:local?'unlocked':'locked',user:'fixture',accessibility:true,canLock:local,canUnlock:false,quickUnlockConfigured:true,loginPreparation:'permission-required',detail:'当前状态'};let permissionCalls=0;
  await page.route('**/api/**',route=>{
   if(route.request().url().endsWith('/permissions')){permissionCalls++;expect(route.request().postDataJSON()).toEqual({});state.loginPreparation='ready';}
   return route.fulfill({json:state});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/host-screen.html${local?'?local=1':''}`);
  await page.getByText('登录界面准备组件尚未授权。',{exact:false}).waitFor();
  const permissions=page.getByRole('button',{name:'授权登录界面准备组件',exact:true});
  if(local){await permissions.click();await page.getByText('已在 Mac 打开辅助功能设置',{exact:false}).waitFor();expect(permissionCalls).toBe(1);expect(await permissions.count()).toBe(0);}
  else{expect(await permissions.count()).toBe(0);await page.getByRole('button',{name:'唤醒登录界面',exact:true}).click();await page.getByText('已尝试唤醒，系统密码框仍未就绪。',{exact:true}).waitFor();expect(await page.getByText('已唤醒登录界面。',{exact:true}).count()).toBe(0);expect(permissionCalls).toBe(0);}
 }finally{await browser.close();await vite.close();}
},30000);

it.each(['linux','win32'])('shows only lock on %s and keeps OS login and passwords local',async platform=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),posts:string[]=[];
  page.setDefaultTimeout(6500);
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname,locked=path.endsWith('/lock');
   if(route.request().method()==='POST')posts.push(path);
   return route.fulfill({json:{platform,user:'fixture',state:locked?'locked':'unlocked',detail:'fixture',accessibility:false,canLock:!locked,canUnlock:false}});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/host-screen.html?local=1');
  await page.getByText('当前主机用户：fixture').waitFor();
  expect(await page.locator('body').innerText()).not.toMatch(/Mac|钥匙串|辅助功能/);
  await page.getByRole('button',{name:'锁定主机',exact:true}).click();
  await page.getByText('主机已锁屏',{exact:true}).first().waitFor();
  expect(await page.locator('input[type=password]').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toMatch(/Mac|唤醒登录|一键解锁|辅助功能/);
  expect(posts).toEqual(['/api/host-screen/lock']);
 }finally{await browser.close();await vite.close();}
},25000);
