import {it,expect} from 'vitest';
import {createServer as createViteServer} from 'vite';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {createChromeBrowserHandlers} from '../src/server/remote/chrome-browser.js';
import {executableHandlers} from '../src/server/remote/domain.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {DirectManager} from '../src/server/direct-manager.js';
import {paintAssetHeaders} from '../src/server/paint-assets.js';
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
it('uses real native direct transport while local controls remain usable behind a 500ms round trip and held Mac dispatch',async()=>{
 let submissions=0,held=false,waiting=false,release=()=>{};let gate=Promise.resolve();
 const site=createServer((q,r)=>{if(q.url==='/submit'){submissions++;q.resume();r.end('Mac result '+submissions);return;}r.setHeader('Content-Type','text/html; charset=utf-8');r.end('<!doctype html><input id="edit"><button onclick="fetch(\'/submit\',{method:\'POST\'}).then(r=>r.text()).then(t=>document.querySelector(\'output\').textContent=t)">Run</button><output>Before</output>'+Array.from({length:80},(_,i)=>'<p>Loaded '+i+'</p>').join(''));});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const siteOrigin='http://127.0.0.1:'+(site.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-direct-')),host=new HumanChromeHost({dataDir:dir,headless:process.platform!=='darwin',allowTestOrigins:[siteOrigin]}),service=new ChromeBrowserService({host}),execute=createRemoteDispatcher(executableHandlers(createChromeBrowserHandlers(service))),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://synthetic.test',preview:false},calls:string[]=[];
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>({csrfToken:'synthetic'}),execute:async()=>({status:200,body:{}}),business:{execute:async(call,context)=>{calls.push(call.operation);await delay(250);if(held&&call.operation==='chromeBrowser.command'){waiting=true;await gate;}const result=call.operation==='core.bootstrap'?{kind:'json' as const,status:200,body:{}}:await execute(call,context);await delay(250);return result;}}});
 const vite=await createViteServer({plugins:[{name:'chrome-bridge-policy',configureServer(s){s.middlewares.use((req,res,next)=>{const headers=paintAssetHeaders(req.url??'');if(headers)for(const [k,v] of Object.entries(headers))res.setHeader(k,v);next();});}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(12000);const denied:string[]=[];await page.route('**/api/**',route=>{denied.push(new URL(route.request().url()).pathname);return route.abort();});
 await page.exposeFunction('chromeSignal',async(path:string,method:string,body:any)=>{if(path.endsWith('/capabilities'))return manager.capabilities();if(path==='/api/direct/peers')return manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes});const id=path.split('/')[4];if(path.endsWith('/signal'))return manager.signal(principal,id,body);if(method==='DELETE'){manager.remove(principal,id);return;}throw Error('unexpected signal');});
 await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/direct.html');
 await page.evaluate(async()=>{
  const load=(path:string)=>new Function('p','return import(p)')(path),{NativeDirectBusinessPeer}=await load('/src/client/direct-business-peer.ts'),{createChromeSession}=await load('/src/client/chrome-browser/session.ts'),{SurfaceController}=await load('/src/client/chrome-browser/surface-frame.ts'),{matchRemoteCall}=await load('/src/shared/remote/registry.ts');
  const peer=new NativeDirectBusinessPeer({signal:(...args:any[])=>(window as any).chromeSignal(...args),onFailure:(e:Error)=>(window as any).failure=e.message,onEvent:()=>{}});await peer.start();(window as any).peer=peer;let lastClick:any;
  const session=createChromeSession({get:async(path:string,signal:AbortSignal)=>{const r=await peer.requestRemote(matchRemoteCall('GET',path),signal);if(r.status>=400)throw Object.assign(Error('direct read '+r.status),{status:r.status});return r.body;},post:async(path:string,body:any,_timeout:number,signal:AbortSignal)=>{const call=matchRemoteCall('POST',path,body),click=(body.commands??[body]).find((c:any)=>c.action?.kind==='click');if(click)lastClick=matchRemoteCall('POST',path,click);const r=await peer.requestRemote(call,signal);if(r.status>=400)throw Object.assign(Error('direct call '+r.status),{status:r.status});return r.body;}});
  const frame=document.createElement('iframe');frame.title='Replica';frame.style.cssText='width:380px;height:600px';document.body.replaceChildren(frame);const surface=new SurfaceController({onAction:(a:any)=>session.dispatch(a),onResync:()=>session.reconnect()});await surface.mount(frame);surface.onRendered((doc:string,revision:number)=>session.rendered(doc,revision));let snapshot:any,revision=-1;
  session.subscribe(()=>{const s=session.getSnapshot();if(s.snapshot&&snapshot!==s.snapshot){surface.snapshot(s.snapshot);snapshot=s.snapshot;revision=snapshot.revision;}for(const d of s.deltas)if(d.revision>revision){surface.patch(d);revision=d.revision;}});Object.assign(window,{session,replayClick:()=>peer.requestRemote(lastClick)});session.setVisible(true);
 });
 await page.evaluate(url=>(window as any).session.open(url),siteOrigin);const frame=page.frameLocator('iframe'),input=frame.locator('#edit');await input.waitFor();
 const beforeCommands=calls.filter(c=>c==='chromeBrowser.command').length,beforeStatus=calls.filter(c=>c==='chromeBrowser.status').length;
 held=true;gate=new Promise<void>(r=>release=r);await input.fill('异步本地编辑');expect(await input.inputValue()).toBe('异步本地编辑');await expect.poll(()=>waiting,{timeout:4000}).toBe(true);const view=service.list({kind:'paired',computerId:principal.computerId,sessionId:principal.sessionId,origin:principal.origin}).tabs[0];expect(await host.withTab(view.tabId,p=>p.locator('#edit').inputValue())).toBe('');
 for(const value of ['异步本地编辑一','异步本地编辑二','异步本地编辑完成']){await input.fill(value);expect(await input.inputValue()).toBe(value);}
 await frame.locator('body').evaluate(()=>scrollTo(0,400));expect(await frame.locator('body').evaluate(()=>scrollY)).toBe(400);held=false;release();await expect.poll(()=>host.withTab(view.tabId,p=>p.locator('#edit').inputValue()),{timeout:6000}).toBe('异步本地编辑完成');
 await expect.poll(()=>page.evaluate(()=>(window as any).session.getSnapshot().pending)).toBe(0);expect(calls.filter(c=>c==='chromeBrowser.command').length-beforeCommands).toBe(2);expect(calls.filter(c=>c==='chromeBrowser.status').length).toBe(beforeStatus);
 await frame.getByRole('button',{name:'Run',exact:true}).click();await frame.getByText('Mac result 1',{exact:true}).waitFor();expect(submissions).toBe(1);await page.evaluate(()=>(window as any).replayClick());expect(submissions).toBe(1);
 await page.evaluate(()=>(window as any).session.reconnect());await input.waitFor();expect(await input.inputValue()).toBe('异步本地编辑完成');expect(submissions).toBe(1);expect(denied).toEqual([]);expect(calls).toContain('chromeBrowser.snapshot');expect(calls).toContain('chromeBrowser.updates');expect(calls.some(c=>c.includes('frame')||c.startsWith('chatgptBrowser.'))).toBe(false);expect(await page.evaluate(()=>(window as any).failure)).toBeUndefined();
 await page.evaluate(()=>{(window as any).session.dispose();(window as any).peer.close();});
 }finally{held=false;release();await browser.close();await vite.close();await manager.close();await service.close();await host.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
// Both the display browser and owned host can each need the 30-second Chrome close grace period.
},90000);
