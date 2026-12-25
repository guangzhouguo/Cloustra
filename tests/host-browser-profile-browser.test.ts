import {test,expect} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {HostInteractionBackend} from '../src/server/browser/host-interaction';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test('local and remote clients share only their host login; homepage does not visit Google',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'host-profile-')),engines=[0,1].map(i=>new StandaloneBrowserService({profileDir:join(dir,'host-'+i)})),backends=engines.map(engine=>new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g))),uis:Awaited<ReturnType<typeof dailyChromeUi>>[]=[];
 const site=createServer(async(req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');if(req.url==='/login'&&req.method==='POST'){for await(const _ of req){}res.setHeader('Set-Cookie','fixture-login=host-only; HttpOnly; SameSite=Lax; Max-Age=3600');res.writeHead(303,{Location:'/account'});res.end();return;}res.end(req.headers.cookie?.includes('fixture-login=host-only')?'<title>Signed in</title><h1>Synthetic account signed in</h1>':'<title>Sign in</title><h1>Synthetic sign in</h1><form action="/login" method="post"><button>Sign in fixture</button></form>');});
 await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+(site.address() as {port:number}).port,browser=await chromium.launch();
 try{
  for(const [i,backend]of [backends[0],backends[0],backends[1]].entries())uis.push(await dailyChromeUi(backend,{owner:i===0?{kind:'local'}:{kind:'paired',computerId:'host',sessionId:'phone-'+i,origin:'https://test.example'}}));
  const pages=await Promise.all(uis.map(async ui=>{const context=await browser.newContext();return context.newPage();}));let external=0;for(const page of pages)page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:')&&!req.url().startsWith('ws://127.0.0.1:')&&!req.url().startsWith('blob:')&&!req.url().startsWith('data:'))external++;});
  for(let i=0;i<pages.length;i++)await pages[i].goto(uis[i].origin+'/tests/fixtures/host-browser-home.html');
  await expect.poll(()=>pages[0].getByAltText('Google').isVisible()).toBe(true);expect(external).toBe(0);
  for(const [i,page]of pages.entries()){
   const input=page.getByRole('textbox',{name:'在 Google 中搜索或输入网址',exact:true});await input.fill(url+'/account');await input.press('Enter');const frame=page.frameLocator('iframe:visible');
   await expect.poll(()=>frame.locator('h1').textContent(),{timeout:20000}).toBe(i===1?'Synthetic account signed in':'Synthetic sign in');
   if(i===0){await frame.getByRole('button',{name:'Sign in fixture'}).click();await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('Synthetic account signed in');}
   expect(await page.evaluate(()=>document.cookie)).not.toContain('fixture-login');
  }
  expect(external).toBe(0);
 }finally{await browser.close();for(const ui of uis)await ui.close();for(const backend of backends)await backend.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
},90000);

test('native bridge resumes the same source after portal reload and reads current website text',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'host-bridge-')),engine=new StandaloneBrowserService({profileDir:join(dir,'profile')}),backend=new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g));
 const site=createServer((_req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<title>Host bridge fixture</title><h1>Initial host text</h1><button onclick="document.querySelector(\'h1\').textContent=\'Updated host text\'">Update text</button>');});await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));const url='http://127.0.0.1:'+(site.address() as {port:number}).port,ui=await dailyChromeUi(backend),browser=await chromium.launch();
 try{
  const page=await browser.newPage();await page.addInitScript(()=>{const test=window as any;test.reports=[];test.cloustraHostBrowser={onCommand:(callback:any)=>{test.hostCommand=callback;return()=>{};},ready:async()=>{test.hostReady=true;return true;},report:async(value:any)=>{test.reports.push(value);return true;},read:async(value:any)=>{test.hostRead=value;return true;}};});
  await page.goto(ui.origin+'/tests/fixtures/host-browser-home.html');await expect.poll(()=>page.evaluate(()=>(window as any).hostReady)).toBe(true);
  const requestId=crypto.randomUUID();await page.evaluate(value=>(window as any).hostCommand({kind:'open',...value}),{url,requestId});const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('Initial host text');
  const tabId=await page.evaluate(()=>(window as any).reports.findLast((value:any)=>value.tabId)?.tabId);expect(tabId).toBeTruthy();expect(backend.list({kind:'local'}).tabs).toHaveLength(1);
  await frame.getByRole('button',{name:'Update text'}).click();await expect.poll(()=>frame.locator('h1').textContent(),{timeout:10000}).toBe('Updated host text');
  await page.evaluate(()=>(window as any).hostCommand({kind:'read',requestId:'fixture-read'}));await expect.poll(()=>page.evaluate(()=>(window as any).hostRead?.text),{timeout:10000}).toContain('Updated host text');
  await page.reload();await expect.poll(()=>page.evaluate(()=>(window as any).hostReady)).toBe(true);await page.evaluate(value=>(window as any).hostCommand({kind:'open',...value}),{url,requestId,tabId});await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('Updated host text');expect(backend.list({kind:'local'}).tabs).toHaveLength(1);
 }finally{await browser.close();await ui.close();await backend.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));await rm(dir,{recursive:true,force:true});}
},45000);
