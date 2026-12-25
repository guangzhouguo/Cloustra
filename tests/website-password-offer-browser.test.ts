import {expect,it,onTestFinished} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';
import {createFormOffer} from '../src/shared/website-fill';
import {openWebsitePasswords,type PasswordTransport} from '../src/shared/web-password-crypto';
import {webPasswordCall,type WebPasswordStatus} from '../src/shared/web-passwords';

const site='https://login.example.test',second='https://different.example.test',phrase='synthetic unlock phrase';
async function setup(){
 const dir=await mkdtemp(join(tmpdir(),'website-offer-')),binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
 const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const send:PasswordTransport=async op=>db.dispatch(op);
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent',
  optimizeDeps:{entries:['tests/fixtures/website-passwords.html'],include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zod','fflate','@noble/hashes/sha2.js','@noble/hashes/utils.js']}});
 await vite.listen();
 const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 const browser=await chromium.launch({channel:'chrome',headless:true});
 onTestFinished(async()=>{await browser.close();await vite.close();db.close();await rm(dir,{recursive:true,force:true});});
  const ui=await browser.newPage({viewport:{width:360,height:720},isMobile:true,hasTouch:true});ui.setDefaultTimeout(8000);
  const tab=crypto.randomUUID(),lease=crypto.randomUUID(),doc=crypto.randomUUID(),secondDoc=crypto.randomUUID();
  const {offer}=await createFormOffer();
  const owner={...binding,sessionId:crypto.randomUUID()},calls={vault:0,probes:0,puts:0,initialized:0};
  const history:string[]=[];
  await ui.route('**/api/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   history.push(req.postData()??'');
   if(path.endsWith('/api/account/session')){
    const hosts=[...new Set([binding.brainId,owner.brainId])].map(id=>({id,name:'Brain',url:local+'/computers/'+id+'/'}));
    return route.fulfill({json:{account:{id:owner.accountId,brainId:owner.brainId},session:{id:owner.sessionId},hostId:binding.brainId,csrfToken:'fixture-csrf',hosts}});
   }
   if(path==='/api/account/website-passwords'){
    calls.vault++;
    const request=webPasswordCall.parse(req.postDataJSON());expect(request.binding).toEqual(binding);
    if(request.operation.action==='put')calls.puts++;
    if(request.operation.action==='initialize')calls.initialized++;
    return route.fulfill({json:await send(request.operation)});
   }
   if(path.endsWith('/api/browser/chrome/website-fill')){
    calls.probes++;
    const request=req.postDataJSON(),origin=request.documentId===secondDoc?second:site;
    expect(request).toEqual({action:'prepare',tabId:tab,leaseId:lease,documentId:origin===second?secondDoc:doc,origin});
    return route.fulfill({json:offer});
   }
   return route.fulfill({status:404});
  });
  const path='/computers/'+binding.brainId+'/test',html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
  await ui.route(local+path+'?**',r=>r.fulfill({body:html.replace('website-passwords.tsx','website-password-offer.tsx'),contentType:'text/html'}));
  await ui.route('**/tools/chrome-surface/**/bridge.html',r=>r.fulfill({path:resolve('public'+CHROME_SURFACE_PATH),contentType:'text/html'}));
  const url=local+path+'?t='+tab+'&l='+lease+'&d='+doc+'&secondDocument='+secondDoc;
  const replica=ui.frameLocator('iframe[title="Current website"]');
  const change=(result:string)=>ui.evaluate(value=>{window.dispatchEvent(new CustomEvent('fixture-result',{detail:value}));},result);
  const panel=ui.locator('dialog');
  const armed=ui.locator('body[data-armed=ready]');
  const settings=ui.getByRole('button',{name:'网页密码',exact:true});
  const close=ui.getByRole('button',{name:'关闭网页密码'});
  const reopen=ui.getByRole('button',{name:'重新打开保存密码提示'});
  const save=ui.getByRole('button',{name:'保存',exact:true});
  const login=async(password='web-only-secret',watch=true)=>{
   if(watch)await armed.waitFor();
   await replica.locator('input').first().fill('web-field-fixture');
   await replica.locator('input[type=password]').fill(password);
   expect(await panel.count()).toBe(0);
   expect(await ui.locator('body[data-read],body[data-intent],body[data-submitted]').count()).toBe(0);
   await replica.getByRole('button',{name:'Sign in'}).click();
   if(watch)await ui.locator('body[data-result=form][data-submitted]').waitFor();
  };
  const open=(origin:string)=>send({action:'status'}).then(status=>openWebsitePasswords(binding,origin,status as WebPasswordStatus,phrase,send));
  const offerVisible=async()=>{
    await ui.getByRole('heading',{name:'要保存密码吗？'}).waitFor();
    await ui.getByText('web-field-fixture',{exact:true}).waitFor();
    expect(await panel.locator('input').count()).toBe(0);
    expect(await panel.innerText()).not.toContain('web-only-secret');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await save.waitFor();
  };
  const authorize=async()=>{
    await save.click();
    await ui.getByLabel('密码库口令',{exact:true}).fill(phrase);
    await ui.getByRole('button',{name:'解锁并保存'}).click();
    await panel.waitFor({state:'detached'});
  };
  const noPlaintext=async()=>{
   const storage=await ui.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
   for(const secret of ['web-field-fixture','web-only-secret','updated-web-secret',phrase])
    expect(storage+history.join('')).not.toContain(secret);
   expect(storage).not.toMatch(/[A-Za-z0-9+/]{128}/);
  };
  const hidden=()=>ui.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document,'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  return {ui,url,replica,change,login,open,owner,calls,armed,panel,settings,close,reopen,save,offerVisible,authorize,noPlaintext,hidden};
}

it('waits until login to offer a filled-in account and lets a mobile user reopen the card for at most a minute',async()=>{
 const {ui,url,change,login,calls,panel,settings,close,reopen,offerVisible,noPlaintext}=await setup();
 await ui.clock.install();
 await ui.goto(url);
 await settings.waitFor();
 expect(await ui.getByText('开启一键保存',{exact:true}).count()).toBe(0);
 await login();
 expect(await panel.count()).toBe(0);
 expect(calls.vault).toBe(0);
 await change('navigate');await offerVisible();
 expect(calls.initialized+calls.puts).toBe(0);
 await ui.getByRole('button',{name:'查看本次提交的密码'}).click();
 await ui.getByRole('button',{name:'隐藏密码'}).waitFor();
 await ui.evaluate(()=>window.dispatchEvent(new Event('blur')));
 await ui.getByRole('button',{name:'查看本次提交的密码'}).waitFor();
 expect(await panel.innerText()).not.toContain('web-only-secret');
 await close.click();await reopen.waitFor();
 expect(await panel.count()).toBe(0);
 await ui.clock.fastForward(30000);
 await reopen.click();await offerVisible();
 await close.click();await reopen.waitFor();
 await ui.clock.fastForward(31000);
 await reopen.waitFor({state:'detached'});
 expect(await panel.count()).toBe(0);
 expect(calls.initialized+calls.puts).toBe(0);
 await noPlaintext();
},30000);

it('creates a vault only after Save, then confirms a new site in one click without any pre-login setup',async()=>{
 const {ui,url,replica,change,login,open,calls,panel,offerVisible,save,noPlaintext}=await setup();
 await ui.goto(url+'&dynamic=1');
 await replica.locator('input[type=password]').click();
 await login();
 await change('dashboard');await offerVisible();
 await save.click();
 await ui.getByLabel('设置密码库口令（至少 12 个字符）').fill(phrase);
 await ui.getByLabel('确认密码库口令').fill(phrase);
 expect(await panel.locator('input').count()).toBe(2);
 expect(calls.initialized+calls.puts).toBe(0);
 await panel.getByRole('button',{name:'创建并保存'}).click();
 await panel.waitFor({state:'detached'});
 expect(calls.initialized).toBe(1);
 const vault=await open(site),rows=await vault.list();
 expect(rows).toHaveLength(1);
 expect(await vault.read(rows[0])).toEqual({username:'web-field-fixture',password:'web-only-secret'});
 const next=await open(second);
 await change('second');await replica.locator('input[type=password]').focus();
 await login();await change('second-dashboard');await offerVisible();
 expect(await next.list()).toHaveLength(0);
 await save.click();await panel.waitFor({state:'detached'});
 const records=await next.list();expect(records).toHaveLength(1);
 expect(await next.read(records[0])).toEqual({username:'web-field-fixture',password:'web-only-secret'});
 await noPlaintext();
},45000);

it('rejects challenges, failures, cross-origin navigation, transferred tabs and changed accounts, brains or sessions',async()=>{
 const {ui,url,change,login,open,owner,calls,panel,offerVisible,authorize,noPlaintext}=await setup();
 const vault=await open(site);
 for(const result of ['otp','failure','cross','lease','accountId','brainId','sessionId','dashboard'] as const){
  await ui.goto(url);await login();
  expect(await panel.count()).toBe(0);
  if(result==='accountId'||result==='brainId'||result==='sessionId'){
   const original=owner[result];owner[result]=crypto.randomUUID();
   await change('dashboard');
   await ui.locator('body[data-result=clear]').waitFor();
   await ui.waitForTimeout(1100);
   owner[result]=original;
  }else{
   await change(result);
   if(result==='failure'||result==='otp'){
    await ui.locator('body[data-result=blocked]').waitFor();
    await change('dashboard');
   }
   if(result!=='dashboard')await ui.waitForTimeout(1100);
  }
  if(result!=='dashboard')expect(await panel.count()).toBe(0);
 }
 await offerVisible();
 expect(calls.puts).toBe(0);
 await authorize();
 const saved=await vault.list();
 expect(saved).toHaveLength(1);
 expect(await vault.read(saved[0])).toEqual({username:'web-field-fixture',password:'web-only-secret'});
 await noPlaintext();
},45000);

it('persists site and account preferences independently, with no listener or password traffic for opted-out forms',async()=>{
 const {ui,url,change,login,calls,settings,close,reopen,armed,panel,offerVisible,noPlaintext}=await setup();
 await ui.goto(url);await login();await change('dashboard');await offerVisible();
 await ui.getByRole('button',{name:'本站不再提示'}).click();
 await panel.waitFor({state:'detached'});expect(await reopen.count()).toBe(0);
 const muted={...calls};
 await ui.goto(url);await settings.waitFor();
 await login(undefined,false);await change('dashboard');await ui.waitForTimeout(1100);
 expect(calls).toEqual(muted);
 expect(await ui.locator('dialog,body[data-submitted],body[data-read],body[data-armed]').count()).toBe(0);
 await change('second');await armed.waitFor();
 await change('login');await settings.click();
 await ui.getByRole('button',{name:'恢复本站保存提示'}).click();
 await ui.getByRole('button',{name:'本站不再提示'}).waitFor();
 await close.click();await armed.waitFor();
 const enabled=ui.getByLabel('询问是否保存密码');
 await settings.click();await enabled.waitFor();
 expect(await enabled.isChecked()).toBe(true);
 await enabled.click();
 await expect.poll(()=>enabled.isChecked()).toBe(false);
 await close.click();
 const blocked={...calls};
 await change('second');await login(undefined,false);await change('second-dashboard');await ui.waitForTimeout(1100);
 expect(calls).toEqual(blocked);
 expect(await ui.locator('dialog,body[data-submitted],body[data-read],body[data-armed]').count()).toBe(0);
 await ui.goto(url);await settings.click();await enabled.waitFor();
 expect(await enabled.isChecked()).toBe(false);
 await enabled.click();
 await expect.poll(()=>enabled.isChecked()).toBe(true);
 await close.click();await armed.waitFor();
 expect(calls.initialized+calls.puts).toBe(0);
 await noPlaintext();
},45000);

it('clears pending offers and the active device grant when the workbench is backgrounded or refreshed',async()=>{
 const {ui,url,change,login,open,calls,close,reopen,panel,offerVisible,save,authorize,noPlaintext,hidden}=await setup();
 await open(site);
 await ui.goto(url);await login();await change('dashboard');await offerVisible();await authorize();
 const after=calls.puts;
 await change('second');await login();await change('second-dashboard');await offerVisible();
 await close.click();await reopen.waitFor();
 await hidden();
 await reopen.waitFor({state:'detached'});
 expect(await panel.count()).toBe(0);
 for(const reset of [false,true]){
  if(reset)await ui.reload();
  await ui.getByRole('button',{name:'网页密码',exact:true}).waitFor();
  await change('second');await login();await change('second-dashboard');await offerVisible();
  await save.click();await ui.getByLabel('密码库口令',{exact:true}).waitFor();
  await hidden();await panel.waitFor({state:'detached'});
 }
 expect(calls.puts).toBe(after);await noPlaintext();
},45000);

it('skips identical credentials and updates a changed password only after confirmation',async()=>{
 const {ui,url,change,login,open,calls,panel,offerVisible,authorize,noPlaintext,settings,close}=await setup();
 const vault=await open(site);
 await ui.goto(url);await login();await change('dashboard');await offerVisible();await authorize();
 const prior=calls.puts;
 await settings.click();
 await ui.getByRole('group',{name:'web-field-fixture'}).waitFor();
 expect(await panel.getByLabel('密码库口令',{exact:true}).count()).toBe(0);
 await close.click();
 await change('login');await login();await change('dashboard');
 await ui.locator('body[data-result=clear]').waitFor();
 await ui.waitForTimeout(1300);
 expect(await panel.count()).toBe(0);expect(calls.puts).toBe(prior);
 await change('login');await login('updated-web-secret');await change('dashboard');
 await ui.getByRole('heading',{name:'要更新密码吗？'}).waitFor();
 expect(await panel.locator('input').count()).toBe(0);
 expect(await panel.innerText()).not.toContain('updated-web-secret');
 const current=async()=>vault.read((await vault.list())[0]);
 expect((await current()).password).toBe('web-only-secret');
 await ui.getByRole('button',{name:'更新',exact:true}).click();
 await panel.waitFor({state:'detached'});
 expect((await current()).password).toBe('updated-web-secret');
 expect(await vault.list()).toHaveLength(1);
 await noPlaintext();
},45000);

it('rechecks the session when reopening and discards a collapsed offer when a new login form appears',async()=>{
 const {ui,url,owner,change,login,open,calls,panel,offerVisible,authorize,save,close,reopen,noPlaintext}=await setup();
 await ui.clock.install();await open(site);
 await ui.goto(url);await login();await change('dashboard');await offerVisible();await authorize();
 const prior=calls.puts;
 await change('second');await login();await change('second-dashboard');await offerVisible();
 await close.click();await reopen.waitFor();
 const original=owner.sessionId;
 owner.sessionId=crypto.randomUUID();await reopen.click();
 await reopen.waitFor({state:'detached'});expect(await panel.count()).toBe(0);
 owner.sessionId=original;
 await change('second');await login();await change('second-dashboard');await offerVisible();
 await save.click();await ui.getByLabel('密码库口令',{exact:true}).waitFor();
 await close.click();await reopen.waitFor();
 await ui.clock.fastForward(20000);
 await change('second');await reopen.waitFor({state:'detached'});
 expect(await panel.count()).toBe(0);
 expect(calls.puts).toBe(prior);await noPlaintext();
},45000);
