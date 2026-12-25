import {expect,test,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {HostInteractionBackend} from '../src/server/browser/host-interaction';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test('Air edits real local inputs and logs into the same host page through document deltas without raster transport',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'host-interaction-ui-')),engine=new StandaloneBrowserService({profileDir:join(directory,'profile')}),backend=new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g));
 const air={kind:'paired',computerId:'host',sessionId:'air',origin:'https://host.test'} as const;
 let submissions=0;const source=createServer(async(req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');if(req.url==='/result'){submissions++;for await(const _chunk of req){}res.setHeader('Set-Cookie','fixture-auth=logged-in; HttpOnly; SameSite=Lax');res.end('<title>Signed in</title><h1>Host login completed</h1><p>One original page</p><a href="/child" target="_blank">Open child</a>');return;}res.end('<!doctype html><title>Host login</title><style>body{font:18px sans-serif}input{display:block;margin:12px}p{height:1800px}</style><h1>Host login form</h1><form action="/result" method="post"><input aria-label="Username" name="username"><input aria-label="Password" name="password" type="password"><input aria-label="Code" name="code" autocomplete="one-time-code"><button type="button" onclick="this.form.elements.password.type=String.fromCharCode(116,101,120,116)">Show password</button><button>Sign in</button></form><p>Local scrolling</p>');});
 await new Promise<void>(resolve=>source.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(source.address() as any).port}`;
 const published=await backend.interactionOpen({kind:'local'},{requestId:randomUUID(),url}),ui=await dailyChromeUi(backend,{stream:true,owner:air}),browser=await chromium.launch();
 const protocol:string[]=[];const call=engine.source.call.bind(engine.source);vi.spyOn(engine.source,'call').mockImplementation((o,id,command,options)=>{if(command.kind==='protocol')protocol.push(command.method);return call(o,id,command,options);});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:850}}),paths:string[]=[];page.on('request',request=>{if(request.url().includes('/api/'))paths.push(new URL(request.url()).pathname);});
  await page.goto(ui.origin+'/tests/fixtures/host-interaction.html');await page.getByRole('button',{name:'主机网页交互',exact:true}).click();await page.getByRole('button',{name:'接管标签',exact:true}).click();
  const frame=page.frameLocator('iframe:visible');await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('Host login form');
  let delay=true;await page.route('**/api/browser/chrome/command',async route=>{if(delay)await new Promise(resolve=>setTimeout(resolve,600));await route.continue();});
  await frame.getByRole('textbox',{name:'Username',exact:true}).fill('本地输入');expect(await frame.getByRole('textbox',{name:'Username',exact:true}).inputValue()).toBe('本地输入');
  const sourceOwner=engine.host.list('local');expect(sourceOwner).toHaveLength(0);
  const tab=backend.list(air).tabs.find(t=>t.tabId===published.tabId)!;
  await frame.getByRole('button',{name:'Show password',exact:true}).click();
  await expect.poll(async()=>{const value=await backend.snapshot(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!});return value.revision;},{timeout:10000}).toBeGreaterThan(0);
  delay=false;await frame.locator('input[type=password]').fill('synthetic-password');await frame.getByRole('textbox',{name:'Code',exact:true}).fill('synthetic-otp');
  await expect.poll(()=>page.getByRole('status').textContent(),{timeout:10000}).not.toMatch(/同步中/);
  await frame.getByRole('button',{name:'Show password',exact:true}).click();
  await expect.poll(async()=>{const value=await backend.snapshot(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!});return JSON.parse(Buffer.from(value.data,'base64').toString()).appliedSeq??0;},{timeout:10000}).toBeGreaterThanOrEqual(4);
  const snapshot=await backend.snapshot(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!});expect(Buffer.from(snapshot.data,'base64').toString()).not.toContain('synthetic-password');expect(Buffer.from(snapshot.data,'base64').toString()).not.toContain('synthetic-otp');
  await frame.getByRole('button',{name:'Sign in',exact:true}).click();await expect.poll(()=>frame.locator('h1').textContent(),{timeout:15000}).toBe('Host login completed');
  expect(submissions).toBe(1);expect(await page.evaluate(()=>document.cookie)).not.toContain('fixture-auth');
  expect(paths.some(path=>path.includes('/render/'))).toBe(false);expect(protocol.some(method=>/captureScreenshot|startScreencast/.test(method))).toBe(false);
  await frame.getByRole('link',{name:'Open child',exact:true}).click();await expect.poll(()=>backend.list(air).tabs.length,{timeout:10000}).toBe(2);
  const child=backend.list(air).tabs.find(value=>value.openerTabId===published.tabId);expect(child?.interaction?.isController).toBe(true);expect(backend.list({...air,sessionId:'phone'}).tabs.every(value=>!value.leaseId)).toBe(true);
  await page.getByRole('button',{name:'交还网页控制',exact:true}).click();await expect.poll(()=>backend.list(air).tabs[0].leaseId).toBeUndefined();
  const host=await backend.takeover({kind:'local'},{tabId:published.tabId,requestId:randomUUID()});expect(host.url).toBe(url+'/result');
 }finally{await browser.close();await ui.close();await backend.close();source.closeAllConnections();await new Promise<void>(resolve=>source.close(()=>resolve()));await rm(directory,{recursive:true,force:true});}
},45000);


test('quick-open is clickable and browser mode choices stay available after opening a host page on a small screen',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'host-interaction-open-')),engine=new StandaloneBrowserService({profileDir:join(directory,'profile')}),backend=new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g));
 const source=createServer((_req,res)=>{res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<title>Login fixture</title><h1>Login fixture ready</h1>');});
 await new Promise<void>(resolve=>source.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(source.address() as any).port}`;
 const open=backend.interactionOpen.bind(backend),published=vi.spyOn(backend,'interactionOpen').mockImplementation((owner,input,guard)=>open(owner,{...input,url},guard));
 const ui=await dailyChromeUi(backend),browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});await page.goto(ui.origin+'/tests/fixtures/host-interaction.html');await page.getByRole('button',{name:'主机网页交互',exact:true}).click();
  const quickOpen=page.getByRole('button',{name:'打开 GitHub 登录页',exact:true});
  expect(await quickOpen.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('auto');
  await quickOpen.click();await expect.poll(()=>page.frameLocator('iframe:visible').locator('h1').textContent(),{timeout:15000}).toBe('Login fixture ready');
  expect(published).toHaveBeenCalledTimes(1);expect(published.mock.calls[0][1].url).toBe('https://github.com/login');
  expect(await page.getByRole('button',{name:'主机网页交互',exact:true}).isVisible()).toBe(true);
  expect(await page.getByRole('button',{name:'网页研究',exact:true}).isVisible()).toBe(true);
 }finally{await browser.close();await ui.close();await backend.close();source.closeAllConnections();await new Promise<void>(resolve=>source.close(()=>resolve()));await rm(directory,{recursive:true,force:true});}
},30000);
