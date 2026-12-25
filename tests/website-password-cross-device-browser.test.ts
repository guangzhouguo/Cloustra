import {beforeAll,it,expect} from 'vitest';
import {chromium,_electron,type ElectronApplication,type Page} from 'playwright-core';
import {createRequire} from 'node:module';
import {randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';
import {createServer} from 'vite';
import {createServer as http} from 'node:http';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {webPasswordCall,type PasswordBinding,type WebPasswordStatus} from '../src/shared/web-passwords';
import {openWebsitePasswords} from '../src/shared/web-password-crypto';
import {createFormOffer,openWebsiteFill} from '../src/shared/website-fill';
import {WEBSITE_LOGIN_FUNCTION} from '../src/shared/browser-source/website-login-script';

const require=createRequire(import.meta.url);
const site='https://login.example.test',other='https://second.example.test';
const phrase='synthetic cross-device phrase',wrongPhrase='synthetic wrong phrase';
const login={username:'fixture-account',password:'synthetic login value'};
const changed={...login,password:'synthetic changed value'};
const second={username:'second@example.test',password:'synthetic second value'};
const button=(p:Page,name:string)=>p.getByRole('button',{name,exact:true});
const poll=<T,>(read:()=>Promise<T>)=>expect.poll(read,{timeout:6000});
function assertSealed(text:string){
 for(const field of [login.username,login.password,changed.password,second.username,second.password,phrase,wrongPhrase])expect(text).not.toContain(field);
}
beforeAll(()=>{execFileSync(process.execPath,['scripts/prepare-desktop-browser.mjs']);});

// An independently signed-in mobile workbench never receives the desktop grant.
async function fillOnPhone(binding:PasswordBinding,serve:(raw:unknown)=>unknown,expected:typeof login){
 const vite=await createServer({server:{host:'127.0.0.1',port:0,watch:null,hmr:false},logLevel:'silent',
  optimizeDeps:{entries:['tests/fixtures/website-passwords.html'],include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zod','fflate','@noble/hashes/sha2.js','@noble/hashes/utils.js']}});
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  await vite.listen();
  const local='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
  const phone=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const ui=await phone.newPage(),destination=await browser.newPage(),leaseId=crypto.randomUUID(),doc=crypto.randomUUID(),tab=crypto.randomUUID(),phoneSession=crypto.randomUUID();
  ui.setDefaultTimeout(7000);
  await destination.route(site+'/**',r=>r.fulfill({contentType:'text/html',body:'<form method=post><input><input type=password></form>'}));
  await destination.goto(site+'/login');
  const {offer,privateKey}=await createFormOffer();
  await ui.route('**/api/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   assertSealed(req.postData()??'');
   if(path.endsWith('/api/account/session'))return route.fulfill({json:{account:{id:binding.accountId,brainId:binding.brainId},session:{id:phoneSession},hostId:binding.brainId,csrfToken:'fixture-csrf',hosts:[{id:binding.brainId,name:'Brain',url:local+'/computers/'+binding.brainId+'/'}]}});
   if(path==='/api/account/website-passwords')return route.fulfill({json:serve(req.postDataJSON())});
   if(path.endsWith('/api/browser/chrome/website-fill')){
    const input=req.postDataJSON();expect(input).toMatchObject({tabId:tab,leaseId,documentId:doc,origin:site});
    if(input.action==='prepare')return route.fulfill({json:offer});
    const credential=await openWebsiteFill(privateKey,input);
    const filled=await destination.evaluate('('+WEBSITE_LOGIN_FUNCTION+')("fill",'+JSON.stringify(site)+','+JSON.stringify(credential)+')');
    return route.fulfill({json:{filled}});
   }
   return route.fulfill({status:404,body:''});
  });
  const path='/computers/'+binding.brainId+'/test';
  const html=await (await fetch(local+'/tests/fixtures/website-passwords.html')).text();
  await ui.route(local+path+'?**',r=>r.fulfill({body:html,contentType:'text/html'}));
  await ui.route('**/tools/chrome-surface/**/bridge.html',r=>r.fulfill({path:resolve('public'+CHROME_SURFACE_PATH),contentType:'text/html'}));
  await ui.goto(local+path+'?t='+tab+'&l='+leaseId+'&d='+doc+'&replica=1');
  await button(ui,'网页密码').click();
  await ui.getByLabel('密码库口令',{exact:true}).fill(phrase);
  await button(ui,'解锁此网站的账号').click();
  await ui.getByText(expected.username,{exact:true}).waitFor();
  await button(ui,'填入账号和密码').click();
  await ui.getByText('账号和密码已填入主机上的网页，请点登录继续。').waitFor();
  expect(await destination.locator('input').first().inputValue()).toBe(expected.username);
  expect(await destination.locator('[type=password]').inputValue()).toBe(expected.password);
  expect(destination.url()).toBe(site+'/login');
 }finally{await browser.close();await vite.close();}
}

it.each([
 'new vault and independent phone','existing vault and wrong phrase','one click on another site',
 'trusted restart, autofill and unchanged login','changed login and phone','declined device trust',
 'account suggestions on an untagged fieldset','dismiss and cancel stale account suggestions',
 'academic login follows scrolling and zoom, then recognizes a deferred form',
 'academic login retries a failed brain read and shows progress',
 'shares one online lookup between fields and refreshes on selection',
 'warms only the verifier before the first site and times the visible menu',
 'recovers from a stalled first request and cancels the losing read',
 'collapse, reopen and switch account','mute and restore site','global preference survives restart',
 'failed login, repeated form, verification and account change',
])('desktop password manager / %s',async mode=>{
 const dir=await mkdtemp(join(tmpdir(),'website-password-ui-')),profile=join(dir,'profile');
 await mkdir(profile);
 const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
 const vault=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const initialized=mode==='existing vault and wrong phrase';
 if(initialized)await openWebsitePasswords(binding,site,vault.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>vault.dispatch(op));
 const writes:string[]=[],reads:string[]=[];
 const serve=(raw:unknown)=>{
  const call=webPasswordCall.parse(raw);
  expect(call.binding).toEqual(binding);
  const result=vault.dispatch(call.operation);
  if(!['status','list'].includes(call.operation.action))writes.push(call.operation.action);
  return result;
 };
 let transportError:unknown;
 let nextRead:'offline'|'slow'|'stalled'|undefined;
 let cancelledReads=0;
 let slowReply:Promise<void>|undefined;
 let resumeRead:(()=>void)|undefined;
 const httpd=http(async(req,res)=>{
  try{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const text=Buffer.concat(chunks).toString();
   assertSealed(text);
   const raw=JSON.parse(text);
   if(['status','list'].includes(raw.operation.action))reads.push(raw.operation.action);
   if(nextRead){
    const call=webPasswordCall.parse(raw);
    expect(call.binding).toEqual(binding);
    expect(['status','list']).toContain(call.operation.action);
    const fault=nextRead;nextRead=undefined;
    if(fault==='offline'){res.writeHead(503);res.end();return;}
    if(fault==='stalled'){
     const timer=setTimeout(()=>res.end(JSON.stringify(serve(raw))),11000);
     res.once('close',()=>{clearTimeout(timer);if(!res.writableEnded)cancelledReads++;});
     return;
    }
    // A slow server delays both connections. A stalled connection (above)
    // affects only the first request and lets the other reply immediately.
    slowReply=new Promise<void>(resolve=>{
     const limit=setTimeout(resolve,9000);
     resumeRead=()=>{clearTimeout(limit);resolve();};
    });
   }
   if(slowReply)await slowReply;
   const reply=JSON.stringify(serve(raw));
   assertSealed(reply);res.end(reply);
  }catch(error){transportError=error;res.writeHead(400);res.end();}
 });
 httpd.listen(0,'127.0.0.1');await once(httpd,'listening');
 const env:Record<string,string>=Object.fromEntries(Object.entries(process.env).filter((e):e is [string,string]=>typeof e[1]==='string'));
 for(const k of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[k];
 env.CLOUSTRA_FIXTURE_SEED=randomBytes(32).toString('hex');
 const launch=()=>_electron.launch({executablePath:require('../native/desktop/node_modules/electron'),
  args:[resolve('native/desktop/test/website-password-driver.mjs'),'--user-data-dir='+profile],
  env:{...env,CLOUSTRA_PASSWORD_TEST_FIXTURE:JSON.stringify({dir:profile,api:'http://127.0.0.1:'+(httpd.address() as {port:number}).port,...binding,sessionId:crypto.randomUUID()})},
  timeout:30000});
 const opened:{desktop?:ElectronApplication}={};
 try{
  let desktop=opened.desktop=await launch();
  const ready=()=>expect.poll(()=>desktop.evaluate(()=>!!(globalThis as any).passwordFixture),{timeout:10000}).toBe(true);
  const restart=async()=>{await desktop.close();desktop=opened.desktop=await launch();await ready();};
  await ready();
  const foreground=async()=>{
   await desktop.evaluate(()=>{const {window}=(globalThis as any).passwordFixture;window.show();window.focus();});
   await poll(()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.window.isFocused())).toBe(true);
   await desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.focus());
   await poll(()=>desktop.evaluate(async()=>{
    const {wc}=(globalThis as any).passwordFixture;
    return wc.isFocused()&&await wc.executeJavaScript('document.visibilityState==="visible" && document.hasFocus()');
   })).toBe(true);
   // Wait for Chromium's compositor to publish hit-testing data for the view.
   await desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.executeJavaScript(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))'
   ));
  };
  const navigate=async(origin=site,path='/done',page='/login')=>{
   await desktop.evaluate(async(_app,{origin,path,page})=>{
    const {wc}=(globalThis as any).passwordFixture;
    await wc.loadURL(origin+page);
    await wc.executeJavaScript('document.querySelector("form").action='+JSON.stringify(path));
   },{origin,path,page});
   await foreground();
  };
  const click=(selector:string)=>desktop.evaluate((_app,selector)=>(globalThis as any).passwordFixture.click(selector),selector);
  const url=()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.getURL());
  const count=()=>desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length);
  const shown=()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.shown());
  const open=()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.open());
  const changeAccount=()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.changeAccount());
  const fields=()=>desktop.evaluate(async()=>{
   const {wc}=(globalThis as any).passwordFixture;
   return wc.executeJavaScript('({username:document.querySelector("[autocomplete=username],#username").value,password:document.querySelector("[type=password]").value})');
  });
  const start=async(method:'username'|'password'|'keyboard'='password')=>{
   await foreground();
   if(method==='keyboard'){
    await desktop.evaluate(async()=>{
     const {wc}=(globalThis as any).passwordFixture;
     await wc.executeJavaScript('document.querySelector("[type=password]").focus()');
     for(const type of ['keyDown','char','keyUp'])wc.sendInputEvent({type,keyCode:'a'});
    });
   }else await click(method==='username'?'[autocomplete=username]':'[type=password]');
   await poll(()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.armed())).toBe(true);
   expect(await count()).toBe(1);
   expect(await desktop.evaluate(async()=>{
    const {wc}=(globalThis as any).passwordFixture;
    return wc.isFocused()&&await wc.executeJavaScript('document.activeElement.autocomplete');
   })).toBe(method==='username'?'username':'current-password');
  };
  const submit=async(value:typeof login|null=login,expected=site+'/done')=>{
   if(value)await desktop.evaluate(async(_app,value)=>{
    const {wc}=(globalThis as any).passwordFixture;
    await wc.executeJavaScript('document.querySelector("input").value='+JSON.stringify(value.username)+';document.querySelector("[type=password]").value='+JSON.stringify(value.password));
   },value);
   await click('button');
   await poll(url).toBe(expected);
  };
  const panel=async(action:()=>Promise<unknown>)=>{
   const [p]=await Promise.all([desktop.waitForEvent('window',{timeout:9000}),action()]);
   p.setDefaultTimeout(7000);
   return p;
  };
  const fit=async(p:Page)=>{
   await poll(()=>p.locator('dialog').evaluate(d=>d.clientHeight>0&&d.clientHeight>=d.scrollHeight-1&&d.clientWidth>=d.scrollWidth-1)).toBe(true);
  };
  const card=async(p:Page,origin=site,value=login)=>{
   const update=value===changed;
   await p.getByRole('heading',{name:update?'要更新密码吗？':'要保存密码吗？',exact:true}).waitFor();
   await p.getByText(value.username,{exact:true}).waitFor();
   await p.getByText(origin,{exact:true}).waitFor();
   await button(p,update?'更新':'保存').waitFor();
   expect(await p.locator('input').count()).toBe(0);
   expect(await p.locator('body').innerText()).not.toContain(value.password);
   await fit(p);
  };
  const quiet=async(before:number)=>{
   // Result verification intentionally waits for a stable post-login document.
   await new Promise(resolve=>setTimeout(resolve,1200));
   expect(await shown()).toBe(before);expect(await count()).toBe(1);
   expect(await desktop.evaluate(()=>(globalThis as any).passwordFixture.state().pending)).toBe(false);
  };
  const close=async(p:Page)=>{await button(p,'关闭网页密码').click();await poll(async()=>p.isClosed()).toBe(true);};
  const done=async(p:Page)=>{await poll(async()=>p.isClosed()).toBe(true);expect(await count()).toBe(1);};
  const press=(keyCode:string)=>desktop.evaluate((_app,keyCode)=>{
   const {wc}=(globalThis as any).passwordFixture;
   for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode});
  },keyCode);
  const anchored=async(selector:string,trigger:'page'|'click')=>{
   await poll(()=>desktop.evaluate(async({BrowserWindow},{selector,trigger})=>{
    const {window,wc,view}=(globalThis as any).passwordFixture;
    const popup=BrowserWindow.getAllWindows().find((w:unknown)=>w!==window);
    if(!popup?.isVisible()||popup.isFocused()||!wc.isFocused())return false;
    const {x,y}=window.getContentBounds(),bounds=view.getBounds(),box=popup.getBounds();
    const field=await wc.executeJavaScript('document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect().toJSON()');
    if(trigger==='click'&&!await wc.executeJavaScript('document.activeElement.matches('+JSON.stringify(selector)+')'))return false;
    if(!field)return false;
    const zoom=wc.getZoomFactor(),left=field.left*zoom+x+bounds.x,top=field.top*zoom+y+bounds.y;
    return Math.abs(left-box.x)<30&&Math.min(Math.abs(top+field.height*zoom-box.y),Math.abs(top-box.y-box.height))<30;
   },{selector,trigger})).toBe(true);
  };
  const chooser=async(selector:string,trigger:'page'|'click',options=[login])=>{
   if(trigger==='click')await click(selector);
   const current=()=>desktop.windows().find(p=>p.url().endsWith('/web-passwords.html'));
   await poll(async()=>!!current()).toBe(true);
   const p=current()!;
   p.setDefaultTimeout(7000);
   const dialog=p.getByRole('dialog',{name:'已保存的账号',exact:true});
   await dialog.waitFor();
   for(const account of options){
    await button(p,'填入 '+account.username).waitFor();
    expect(await dialog.innerText()).not.toContain(account.password);
   }
   expect(await dialog.getByRole('button',{name:/^填入 /}).count()).toBe(options.length);
   expect(await dialog.locator('input').count()).toBe(0);
   // This fixture leaves room for both rows without an unnecessary scrollbar.
   await poll(()=>dialog.locator('.suggestion-list').evaluate(el=>el.scrollHeight<=el.clientHeight+1)).toBe(true);
   await anchored(selector,trigger);
   // A suggestion belongs to trusted browser UI. The site learns nothing until a choice.
   expect(await fields()).toEqual({username:'',password:''});
   expect(await desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.executeJavaScript('document.body.innerText'))).not.toContain(login.username);
   return p;
  };
  const deviceFiles=async()=>(await readdir(profile)).filter(f=>/^website-device-.*\.bin$/.test(f));
  const preference=(p:Page)=>p.getByRole('checkbox',{name:/询问是否保存密码/});

  if(mode==='failed login, repeated form, verification and account change'){
   for(const path of ['/denied','/again','/verify','/changed']){
    await navigate(site,path);await start();await submit(login,site+path);
    if(path==='/changed')await changeAccount();
    await quiet(0);
   }
   expect(writes).toEqual([]);return;
  }
  if(mode==='global preference survives restart'){
   await foreground();
   const first=await panel(open);
   expect(await preference(first).isChecked()).toBe(true);
   await preference(first).click();await poll(()=>preference(first).isChecked()).toBe(false);await close(first);
   await restart();await foreground();await click('[type=password]');await submit();
   await quiet(0);
   const second=await panel(open);
   expect(await preference(second).isChecked()).toBe(false);
   await preference(second).click();await poll(()=>preference(second).isChecked()).toBe(true);await close(second);
   await navigate(other);await start();
   const p=await panel(()=>submit(login,other+'/done'));
   await card(p,other);
   expect(writes).toEqual([]);return;
  }

  await start(initialized?'keyboard':'password');
  const first=await panel(submit);
  await card(first);
  expect(writes).toEqual([]);expect(await deviceFiles()).toEqual([]);
  if(mode==='collapse, reopen and switch account'){
   for(const hide of [()=>button(first,'关闭网页密码').click(),()=>first.keyboard.press('Escape')]){
    await hide();
    await first.locator('dialog').waitFor({state:'detached'});
    expect(first.isClosed()).toBe(false);
    expect(await desktop.evaluate(()=>(globalThis as any).passwordFixture.state().pending)).toBe(true);
    await foreground();await open();await card(first);
    expect(await count()).toBe(2);
   }
   await changeAccount();await done(first);expect(writes).toEqual([]);return;
  }
  if(mode==='mute and restore site'){
   await button(first,'本站不再提示').click();await done(first);
   await restart();await foreground();await click('[type=password]');await submit();await quiet(0);
   const settings=await panel(open);
   await button(settings,'恢复本站保存提示').click();
   await button(settings,'本站不再提示').waitFor();
   await close(settings);await navigate();await start();
   await card(await panel(submit));
   expect(writes).toEqual([]);return;
  }
  if(mode==='new vault and independent phone'){
   const position=()=>desktop.evaluate(({BrowserWindow})=>{
    const {window}=(globalThis as any).passwordFixture;
    const frame=window.getContentBounds(),popup=BrowserWindow.getAllWindows().find((w:unknown)=>w!==window)!.getBounds();
    return [frame.x+frame.width-popup.x-popup.width,popup.y-frame.y];
   });
   await poll(position).toEqual([12,100]);
   await desktop.evaluate(()=>{(globalThis as any).passwordFixture.window.setBounds({x:32,y:25,width:930,height:680});});
   await poll(position).toEqual([12,100]);
  }

  await button(first,'保存').click();
  const trust=first.getByRole('checkbox',{name:/信任这台电脑/});
  expect(await trust.isChecked()).toBe(true);
  expect(await first.getByLabel(/^网站(账号|密码)$/).count()).toBe(0);
  const trusting=mode!=='declined device trust';
  if(!trusting)await trust.uncheck();
  if(initialized){
   const key=first.getByLabel('密码库口令',{exact:true});
   await key.fill(wrongPhrase);await button(first,'解锁并保存').click();
   await first.getByRole('alert').waitFor();
   expect(writes).toEqual([]);expect(await deviceFiles()).toEqual([]);
   await key.fill(phrase);
  }else{
   await first.getByLabel('设置密码库口令（至少 12 个字符）').fill(phrase);
   await first.getByLabel('确认密码库口令').fill(phrase);
  }
  expect(writes).toEqual([]);
  await button(first,initialized?'解锁并保存':'创建并保存').click();await done(first);
  // The first login contributes an encrypted origin bookmark and an encrypted account.
  expect(writes).toEqual(initialized?['put','put']:['initialize','put','put']);
  expect(await deviceFiles()).toHaveLength(trusting?1:0);
  if(mode==='new vault and independent phone'||initialized){
   const before=writes.length;
   await fillOnPhone(binding,serve,login);
   expect(writes).toHaveLength(before);return;
  }
  const cold=mode==='warms only the verifier before the first site and times the visible menu';
  const stalled=mode==='recovers from a stalled first request and cancels the losing read';
  if(cold){
   // Saving just established device trust. Another status request here would
   // block the first lookup on a verifier we have already checked.
   reads.length=0;
   await navigate();
   const afterSave=await chooser('[autocomplete=username]','page');
   expect(reads).toEqual(['list']);
   await press('Escape');await done(afterSave);
   env.CLOUSTRA_FIXTURE_BLANK='1';
  }
  if(stalled)nextRead='stalled';
  reads.length=0;
  await restart();
  if(cold||stalled){
   const timing=()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.timing());
   if(cold){
    await poll(async()=>Number.isFinite((await timing()).warmMs)).toBe(true);
    expect(reads).toEqual(['status']);
    expect(await count()).toBe(1);
    expect((await timing()).first).toBeUndefined();
    await navigate();
   }
   const initial=await chooser('[autocomplete=username]','page');
   expect(reads.splice(0)).toEqual(stalled?['status','status','list']:['status','list']);
   if(stalled)await poll(async()=>cancelledReads).toBe(1);
   await poll(async()=>!!(await timing()).first).toBe(true);
   const firstTime=(await timing()).first;
   expect(Object.keys(firstTime).sort()).toEqual(['lookupMs','renderMs','setupMs','totalMs']);
   expect(Object.values(firstTime).every(v=>typeof v==='number'&&v>=0)).toBe(true);
   await press('Escape');await done(initial);
   if(stalled)nextRead='stalled';
   const again=await chooser('[autocomplete=username]','click');
   expect(reads.splice(0)).toEqual(stalled?['list','list']:['list']);
   if(stalled)await poll(async()=>cancelledReads).toBe(2);
   expect((await timing()).first).toEqual(firstTime);
   assertSealed(JSON.stringify(await timing()));
   await button(again,'填入 '+login.username).click();await done(again);
   await poll(fields).toEqual(login);
   expect(reads).toEqual(['list']);
   expect(writes).toEqual(['initialize','put','put']);return;
  }
  if(mode==='shares one online lookup between fields and refreshes on selection'){
   const initial=await chooser('[autocomplete=username]','page');
   expect(reads.splice(0)).toEqual(['status','list']);
   await press('Escape');await done(initial);
   nextRead='slow';
   const waiting=await panel(()=>navigate(site,'/done','/fieldset'));
   await waiting.getByText('正在查找已保存的账号…',{exact:true}).waitFor();
   expect(await waiting.locator('body').innerText()).not.toContain(login.username);
   await poll(async()=>reads.length).toBe(2);
   expect(reads.splice(0)).toEqual(['list','list']);
   await click('#username');
   await anchored('#username','click');
   expect(waiting.isClosed()).toBe(false);
   await click('#password');
   await poll(async()=>waiting.isClosed()).toBe(true);
   expect(resumeRead).toBeDefined();
   resumeRead!();
   const menu=await chooser('#password','page');
   // Neither focus change starts another lookup while the two reads wait.
   expect(reads.splice(0)).toEqual([]);
   await press('Escape');await done(menu);
   const again=await chooser('#username','click');
   expect(reads.splice(0)).toEqual(['list']);
   await button(again,'填入 '+login.username).click();await done(again);
   await poll(fields).toEqual(login);
   expect(reads).toEqual(['list']);
   expect(writes).toHaveLength(3);return;
  }
  if(mode==='one click on another site'||!trusting){
   await navigate(other);await start();
   expect(await fields()).toEqual({username:'',password:''});
   const next=await panel(()=>submit(login,other+'/done'));
   await card(next,other);
   expect(writes).toHaveLength(3);
   await button(next,'保存').click();
   if(!trusting){
    await button(next,'解锁并保存').waitFor();
    expect(writes).toHaveLength(3);expect(await deviceFiles()).toEqual([]);return;
   }
   await done(next);
   expect(writes.slice(3)).toEqual(['put','put']);return;
  }

  if(mode.startsWith('academic login ')){
   // Let the original page finish its own lookup. Keep its menu open during
   // the same-origin navigation. Do not call foreground(), focus() or click a
   // field on either destination, and leave the POST action absent.
   const original=await chooser('[autocomplete=username]','page');
   const visit=(path:string)=>desktop.evaluate((_app,url)=>(globalThis as any).passwordFixture.wc.loadURL(url),site+path);
   const inspect=(code:string)=>desktop.evaluate((_app,code)=>(globalThis as any).passwordFixture.wc.executeJavaScript(code),code);
   const retry=mode==='academic login retries a failed brain read and shows progress';
   nextRead=retry?'offline':'slow';
   const menu=await panel(()=>visit('/academic'));
   await poll(async()=>original.isClosed()).toBe(true);
   if(retry){
    await button(menu,'重试').waitFor();
    expect(await menu.locator('body').innerText()).not.toContain(login.username);
    await anchored('#username','page');
    nextRead='slow';
    await button(menu,'重试').click();
   }
   await menu.getByText('正在查找已保存的账号…',{exact:true}).waitFor();
   expect(await fields()).toEqual({username:'',password:''});
   expect(resumeRead).toBeDefined();
   resumeRead!();
   let choices=await chooser('#username','page');
   expect(await inspect('document.activeElement.id')).toBe('username');
   if(!retry){
    await inspect('window.scrollTo(0,90)');
    await poll(()=>inspect('window.scrollY')).toBe(90);
    await anchored('#username','page');
    await desktop.evaluate(()=>{(globalThis as any).passwordFixture.wc.setZoomFactor(1.25);});
    await poll(()=>desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.getZoomFactor())).toBeCloseTo(1.25);
    await anchored('#username','page');
    // A silent field change after lookup must still veto the fill.
    await inspect('document.querySelector("#username").value="manual input"');
    await button(choices,'填入 '+login.username).click();await done(choices);
    expect(await fields()).toEqual({username:'manual input',password:''});
    await visit('/deferred');
    choices=await chooser('#username','page');
    expect(await inspect('document.activeElement===document.body')).toBe(true);
    // A framework can replace the form without navigating. A new button
    // then makes the hidden replacement visible, without focusing an input.
    await inspect(`{
     const old=document.getElementById('username').form;
     const next=old.cloneNode(true),button=document.createElement('button');
     next.style.display='none';button.id='show-login';button.textContent='Log in';
     button.onclick=()=>{next.style.display='block';};
     old.replaceWith(button,next);
    }`);
    await done(choices);
    await click('#show-login');
    await poll(()=>inspect('document.getElementById("username").form.style.display')).toBe('block');
    choices=await chooser('#username','page');
    const previous=choices;
    await inspect('document.getElementById("username").form.outerHTML=document.getElementById("username").form.outerHTML');
    await poll(async()=>previous.isClosed()).toBe(true);
    choices=await chooser('#username','page');
   }
   await button(choices,'填入 '+login.username).click();await done(choices);
   await poll(fields).toEqual(login);
   expect(await inspect('document.querySelector("[type=search]").value')).toBe('papers');
   expect(await url()).toBe(site+(retry?'/academic':'/deferred'));
   if(retry){
    // The address bar briefly owns focus. The outgoing page may regain it
    // while the same webContents is already navigating to a new document.
    await desktop.evaluate(async(_app,url)=>{
     const {window,wc}=(globalThis as any).passwordFixture;
     window.webContents.focus();
     await window.webContents.executeJavaScript('document.querySelector("#address").focus()');
     await wc.loadURL(url);
    },site+'/academic?again=1');
    const fresh=await chooser('#username','page');
    await button(fresh,'填入 '+login.username).click();await done(fresh);
    await poll(fields).toEqual(login);
   }
   expect(await desktop.evaluate(()=>(globalThis as any).passwordFixture.submissions())).toBe(0);
   expect(writes).toEqual(['initialize','put','put']);return;
  }

  if(mode==='account suggestions on an untagged fieldset'){
   const writer=await openWebsitePasswords(binding,site,vault.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>vault.dispatch(op));
   await writer.save(second,[]);
   await navigate(site,'/done','/fieldset');
   const outdated=await chooser('#username','page',[login,second]);
   // A second client removes the account while the suggestion is on screen.
   await writer.remove((await writer.match(second.username))!);
   await button(outdated,'填入 '+second.username).click();await done(outdated);
   expect(await fields()).toEqual({username:'',password:''});
   await writer.save(second,[]);
   const choices=await chooser('#username','click',[login,second]);
   await button(choices,'填入 '+second.username).click();await done(choices);
   await poll(fields).toEqual(second);
   expect(await url()).toBe(site+'/fieldset');
   expect(writes).toHaveLength(3);return;
  }
  if(mode==='dismiss and cancel stale account suggestions'){
   await navigate(site,'/done','/fieldset');
   const passive=await chooser('#username','page');
   await click('#search');await done(passive);
   const firstChoice=await chooser('#username','click');
   await press('Escape');
   await done(firstChoice);
   const next=await chooser('#username','click');
   await button(next,'关闭账号建议').click();await done(next);
   const edited=await chooser('#password','click');
   await desktop.evaluate(()=>(globalThis as any).passwordFixture.wc.insertText('manual input'));
   await done(edited);
   expect(await fields()).toEqual({username:'',password:'manual input'});
   await navigate(site,'/done','/fieldset');
   const stale=await chooser('#username','page');
   await changeAccount();await done(stale);
   expect(await fields()).toEqual({username:'',password:''});
   expect(writes).toHaveLength(3);return;
  }

  // A trusted restart offers a single account without filling or submitting it.
  expect(await fields()).toEqual({username:'',password:''});
  const updating=mode==='changed login and phone';
  const choice=await chooser('[autocomplete=username]','page');
  if(updating){
   await button(choice,'关闭账号建议').click();await done(choice);
   const fromPassword=await chooser('[type=password]','click');
   await press('Down');await press('Enter');await done(fromPassword);
  }else{
   await button(choice,'填入 '+login.username).click();await done(choice);
  }
  await poll(fields).toEqual(login);
  expect(await url()).toBe(site+'/login');
  expect(writes).toHaveLength(3);
  if(!updating){
   const before=await shown();
   await submit(null);await quiet(before);
   expect(writes).toHaveLength(3);return;
  }
  const update=await panel(()=>submit(changed));
  await card(update,site,changed);
  expect(writes).toHaveLength(3);
  await button(update,'更新').click();await done(update);
  expect(writes.slice(3)).toEqual(['put']);
  await fillOnPhone(binding,serve,changed);
  expect(writes).toHaveLength(4);
 }finally{
  resumeRead?.();
  await opened.desktop?.close();httpd.closeAllConnections();
  await new Promise<void>(resolve=>httpd.close(()=>resolve()));
  vault.close();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  if(transportError)throw transportError;
 }
},45000);
