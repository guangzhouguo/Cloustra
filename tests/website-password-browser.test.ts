import {expect,it} from 'vitest';
import {chromium,type Page} from 'playwright-core';
import {OwnedBrowserSource} from '../src/server/browser/standalone/source-core';
import {WEBSITE_LOGIN_FUNCTION} from '../src/shared/browser-source/website-login-script';
import {fillOffer,sealWebsiteFill} from '../src/shared/website-fill';
const origin='https://login.example.test';
const form='<!doctype html><meta charset=utf-8><form method="post" action="/session"><input autocomplete="username" aria-label="账号"><input type="password" autocomplete="current-password" aria-label="密码"><button>登录</button></form>';
it('fills only the current owned HTTPS document, one time, and rejects wrong owners and offsite destinations',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true}),context=await browser.newContext();
 context.setDefaultTimeout(5000);await context.route(origin+'/**',r=>r.fulfill({contentType:'text/html',body:form}));
 let page:Page|undefined,nativeDocumentId='';
 const source=new OwnedBrowserSource({openContext:async()=>context,onPage:(_,p)=>{page=p;}});
 source.onEvent((_id,e)=>{if(e.kind==='source.initial')nativeDocumentId=e.documentId;});
 try{
  await source.start();const {sourceId:tabId}=await source.create('owner');
  await source.call('owner',tabId,{kind:'navigate',url:origin+'/login'});
  await expect.poll(()=>!!nativeDocumentId&&page?.url()===origin+'/login').toBe(true);
  const scope={origin,tabId,leaseId:crypto.randomUUID(),documentId:crypto.randomUUID()};
  const prepare={kind:'websiteFill' as const,nativeDocumentId,input:{...scope,action:'prepare' as const}};
  await expect(source.call('other',tabId,prepare)).rejects.toMatchObject({status:403});
  const offer=fillOffer.parse(await source.call('owner',tabId,prepare));
  const login={username:'demo user',password:'synthetic form password'},sealed=await sealWebsiteFill(scope,offer,login),fill={kind:'websiteFill' as const,nativeDocumentId,input:sealed};
  await expect(source.call('owner',tabId,fill)).resolves.toEqual({filled:true});
  expect(await page!.getByLabel('账号').inputValue()).toBe(login.username);expect(await page!.getByLabel('密码').inputValue()).toBe(login.password);
  await expect(source.call('owner',tabId,fill)).rejects.toMatchObject({status:409});
  await page!.evaluate(()=>document.querySelector('form')!.setAttribute('action','https://different.example.test/'));
  await expect(source.call('owner',tabId,prepare)).rejects.toMatchObject({status:409});
 }finally{await source.close();await browser.close();}
},30000);
it('remembers one explicitly chosen form on a user submit gesture and ignores synthetic clicks, sign-up and embedded forms',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route(origin+'/**',r=>r.fulfill({contentType:'text/html',body:form+'<iframe srcdoc="<form><input><input type=password></form>"></iframe>'}));
  await page.goto(origin+'/login');await page.evaluate("window.runForm=("+WEBSITE_LOGIN_FUNCTION+");document.addEventListener('submit',e=>e.preventDefault())");
  const read=(expression:string)=>page.evaluate(expression);
  await read("window.captured=[];runForm('arm',location.origin,undefined,false,l=>captured.push(l));true");
  await page.getByLabel('账号').fill('example');await page.getByLabel('密码').fill('synthetic');
  await read("document.querySelector('button').dispatchEvent(new MouseEvent('click',{bubbles:true}));true");
  expect(await read('captured.length')).toBe(0);
  await page.getByRole('button',{name:'登录'}).click();await page.getByRole('button',{name:'登录'}).click();expect(await read('captured')).toEqual([{username:'example',password:'synthetic'}]);
  await read("document.querySelector('form').id='a';document.body.insertAdjacentHTML('beforeend','<button form=a formaction=https://offsite.example.test>other</button>');");
  expect(await read("runForm('probe',location.origin)")).toBeNull();
  await read("document.querySelector('[formaction]').remove();document.querySelector('[type=password]').autocomplete='new-password'");
  expect(await read("runForm('probe',location.origin)")).toBeNull();
  expect(await page.frames()[1].evaluate("("+WEBSITE_LOGIN_FUNCTION+")('probe',"+JSON.stringify(origin)+")")).toBeNull();
 }finally{await browser.close();}
},20000);

it('fails closed on ambiguous usernames, missing POST, changed form purpose and hidden controls',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  await page.route(origin+'/**',r=>r.fulfill({contentType:'text/html',body:form}));
  await page.goto(origin+'/login');
  await page.evaluate("window.runForm=("+WEBSITE_LOGIN_FUNCTION+");document.addEventListener('submit',e=>e.preventDefault());");
  const probe=()=>page.evaluate("runForm('probe',location.origin)");
  await page.evaluate(()=>{document.forms[0].removeAttribute('method');document.forms[0].removeAttribute('action');});
  expect(await probe()).toBeNull();
  await page.evaluate(()=>{document.forms[0].method='post';document.forms[0].action='https://login.example.test:8443/';});
  expect(await probe()).toBeNull();
  await page.evaluate(()=>{document.forms[0].action='/';document.forms[0].style.opacity='0';});
  expect(await probe()).toBeNull();
  await page.evaluate(()=>{
    const f=document.forms[0];f.style.opacity='1';f.querySelector('input')!.removeAttribute('autocomplete');
    f.insertAdjacentHTML('afterbegin','<input aria-label="other">');
  });
  expect(await probe()).toBeNull();
  await page.getByLabel('账号').evaluate(el=>el.setAttribute('autocomplete','username'));
  expect(await probe()).toBe(true);
  await page.evaluate(()=>{
    document.forms[0].id='login';
    document.body.insertAdjacentHTML('beforeend','<input type="image" form="login" formaction="https://other.example.test/login">');
  });
  expect(await probe()).toBeNull();
  await page.evaluate(()=>{document.querySelector('input[type=image]')!.remove();document.querySelector('input[type=password]')!.setAttribute('name','otp');});
  expect(await probe()).toBeNull();
  await page.evaluate(()=>document.querySelector('input[type=password]')!.removeAttribute('name'));
  await page.getByLabel('账号').fill('fixture-account');await page.getByLabel('密码').fill('fixture-value');
  await page.evaluate("window.captureCount=0;runForm('arm',location.origin,undefined,false,()=>captureCount++);true");
  await page.getByLabel('密码').evaluate(el=>el.setAttribute('autocomplete','one-time-code'));
  await page.getByRole('button',{name:'登录'}).click();
  expect(await page.evaluate('captureCount')).toBe(0);
 }finally{await browser.close();}
},20000);

it('keeps native task pages private during login and only resumes with a redacted page',async()=>{
 // @ts-ignore The native adapter is a plain Electron ES module.
 const {createTaskTabAdapter}=await import('../native/desktop/task-tab-adapter.mjs');
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.route(origin+'/**',r=>r.fulfill({contentType:'text/html',body:form}));
  const {EventEmitter}=await import('node:events');
  const wc=Object.assign(new EventEmitter(),{
   isDestroyed:()=>false,getURL:()=>page.url(),
   executeJavaScriptInIsolatedWorld:async(_world:number,[{code}]:{code:string}[])=>page.evaluate(code),
  });
  const tab={id:'one',view:{webContents:wc}};
  const tabs={items:[tab],add(url:string){void page.goto(url).then(()=>wc.emit('dom-ready'));return tab;}};
  const adapter=createTaskTabAdapter({tabs});
  await adapter.open('fixture',origin+'/login');
  const read=()=>adapter.execute('fixture',{kind:'read'});
  await expect(read()).rejects.toThrow('登录或验证表单');
  await page.setContent('<input autocomplete=one-time-code>');
  await expect(read()).rejects.toThrow('登录或验证表单');
  await page.setContent('<h1>Ready</h1><a href="/invoices?code=fixture#secret">Download <span contenteditable>private input</span></a><div hidden>hidden value</div>');
  const result=await read();
  expect(result.text).toContain('Ready');
  expect(result.links).toEqual([{text:'Download ',url:origin+'/invoices'}]);
  expect(JSON.stringify(result)).not.toMatch(/private input|hidden value|code=fixture|#secret/);
 }finally{await browser.close();}
},20000);

it('suppresses both save paths on a verification challenge, including one added after arming',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  await page.route(origin+'/**',r=>r.fulfill({contentType:'text/html',body:form}));
  for(const replica of [false,true]){
   await page.goto(origin+'/login');
   await page.evaluate("window.runForm=("+WEBSITE_LOGIN_FUNCTION+");document.addEventListener('submit',e=>e.preventDefault());");
   await page.getByLabel('账号').fill('fixture user');await page.getByLabel('密码').fill('fixture password');
   const watch=()=>page.evaluate(`[
     runForm('probe',location.origin,undefined,${replica}),
     typeof runForm('arm',location.origin,undefined,${replica},()=>captures++)==='function',
     typeof runForm('intent',location.origin,undefined,${replica},undefined,()=>intents++)==='function'
   ]`);
   await page.evaluate('window.captures=0;window.intents=0');
   expect(await watch()).toEqual([true,true,true]);
   await page.evaluate(()=>{
    document.forms[0].id='login';
    document.body.insertAdjacentHTML('beforeend','<input form="login" autocomplete="one-time-code" value="123456">');
   });
   expect(await watch()).toEqual([null,false,false]);
   await page.getByRole('button',{name:'登录'}).click();
   await page.getByLabel('密码').press('Enter');
   expect(await page.evaluate('[captures,intents]')).toEqual([0,0]);
   const code=page.locator('input[form=login]');
   await code.evaluate(el=>{el.removeAttribute('autocomplete');el.setAttribute('name','sms_code');});
   expect(await watch()).toEqual([null,false,false]);
   await code.evaluate(el=>{el.removeAttribute('name');el.setAttribute('placeholder','短信验证码');});
   expect(await watch()).toEqual([null,false,false]);
   const login={username:'synthetic account',password:'synthetic login'};
   expect(await page.evaluate(`runForm('fill',location.origin,${JSON.stringify(login)},${replica})`)).toBe(true);
   expect(await page.evaluate(`runForm('read',location.origin,undefined,${replica})`)).toEqual(login);
   expect(await code.inputValue()).toBe('123456');
   await code.evaluate(el=>el.setAttribute('hidden',''));
   expect(await page.evaluate(`runForm('probe',location.origin,undefined,${replica})`)).toBe(true);
  }
 }finally{await browser.close();}
},20000);

it('never replaces user input during an automatic fill and rechecks the focused form',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(4000);
  await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:form}));
  await page.goto(origin+'/login');
  const user=page.getByLabel('账号'),password=page.getByLabel('密码');
  const login={username:'synthetic user',password:'synthetic password'};
  const attempt=()=>page.evaluate('('+WEBSITE_LOGIN_FUNCTION+')("autofill",location.origin,'+JSON.stringify(login)+')');
  expect(await attempt()).toBeNull();
  await user.fill('different');expect(await attempt()).toBeNull();
  expect(await user.inputValue()).toBe('different');
  await user.fill('');await password.fill('partially typed');
  expect(await attempt()).toBeNull();expect(await password.inputValue()).toBe('partially typed');
  await password.fill('');await page.evaluate(()=>{document.forms[0].action='https://other.example.test';});
  expect(await attempt()).toBeNull();
  await page.evaluate(()=>{document.forms[0].action='/session';});
  expect(await attempt()).toBe(true);
  expect(await user.inputValue()).toBe(login.username);expect(await password.inputValue()).toBe(login.password);
  expect(page.url()).toBe(origin+'/login');
 }finally{await browser.close();}
},20000);
