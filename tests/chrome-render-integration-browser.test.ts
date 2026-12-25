import express from 'express';
import {it,expect} from 'vitest';
import {createServer as createViteServer} from 'vite';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {createChromeBrowserHandlers} from '../src/server/remote/chrome-browser.js';
import {domainRouter,executableHandlers} from '../src/server/remote/domain.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {CHROME_BROWSER_CONTRACTS} from '../src/shared/remote/chrome-browser.js';
import {CHROME_RENDER_CONTRACTS} from '../src/shared/remote/chrome-render.js';
import {DirectManager} from '../src/server/direct-manager.js';
it('shares real HTTP and native WebRTC views, draws complex pixels and confirms input while the next frame is held',async()=>{
 const child=createServer((_q,r)=>r.end('<body style="margin:0;background:blue">'));await new Promise<void>(r=>child.listen(0,'127.0.0.1',r));const childOrigin='http://127.0.0.1:'+(child.address() as any).port;
 const html=(await readFile('tests/fixtures/chrome-render-source.html','utf8')).replace('FRAME_ORIGIN',childOrigin).replace('</body>','<input id="entry" style="position:absolute;top:140px;left:0;width:280px"></body>');
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.setHeader('Set-Cookie','fixture=preserved; SameSite=Lax');r.end(html);});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const siteOrigin='http://127.0.0.1:'+(site.address() as any).port,dir=await mkdtemp(join(tmpdir(),'chrome-render-direct-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[siteOrigin,childOrigin]}),service=new ChromeBrowserService({host}),handlers=createChromeBrowserHandlers(service),execute=createRemoteDispatcher(executableHandlers(handlers)),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://paired.fixture.test',preview:false};
 let authorized=true,hold=false,waiting=false,release=()=>{};const gate=new Promise<void>(r=>release=r),operations:string[]=[];
 const guard=()=>{if(!authorized)throw Object.assign(Error('revoked fixture'),{status:403});};
 const router=domainRouter(handlers,[...CHROME_BROWSER_CONTRACTS,...CHROME_RENDER_CONTRACTS],'',req=>({accessMode:'public',principal,csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){guard();if(req.header('X-Butler-Token')!=='fixture-token')throw Object.assign(Error('fixture auth'),{status:403});}}));
 const api=express();api.use(router);
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>authorized?{csrfToken:'fixture-token'}:null,execute:async()=>({status:200,body:{}}),business:{execute:async(call,context)=>{operations.push(call.operation);if(hold&&call.operation==='chromeBrowser.render.frame'){waiting=true;await gate;}return call.operation==='core.bootstrap'?{kind:'json',status:200,body:{}}:execute(call,context);}}});
 const vite=await createViteServer({plugins:[{name:'render-contract-api',configureServer(s){s.middlewares.use((req,res,next)=>req.url?.startsWith('/api/')?api(req as any,res as any,next):next());}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const viewer='http://127.0.0.1:'+(vite.httpServer!.address() as any).port,browser=await chromium.launch({channel:'chrome'});
 const http=async(name:string,body:unknown)=>{const response=await fetch(viewer+'/api/browser/chrome/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify(body)});if(!response.headers.get('content-type')?.includes('application/json')&&response.status!==204)throw Error('Unexpected HTTP '+name+' '+response.status+' '+(await response.text()).slice(0,300));return {status:response.status,cache:response.headers.get('cache-control'),body:response.status===204?undefined:await response.json()};};
 try{const opened=await http('tabs/open',{requestId:randomUUID(),url:siteOrigin});expect(opened.status).toBe(200);const tab=opened.body,mode=await http('render/mode',{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId,requestId:randomUUID(),mode:'full',width:320,height:480});expect(mode.status).toBe(200);expect(mode.cache).toBe('private, no-store');
 const page=await browser.newPage();page.setDefaultTimeout(12000);await page.exposeFunction('chromeSignal',async(path:string,method:string,body:any)=>{if(path.endsWith('/capabilities'))return manager.capabilities();if(path==='/api/direct/peers')return manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes});const id=path.split('/')[4];if(path.endsWith('/signal'))return manager.signal(principal,id,body);if(method==='DELETE'){manager.remove(principal,id);return;}throw Error('unexpected signal');});await page.goto(viewer+'/tests/fixtures/direct.html');
 await page.evaluate(async(scope)=>{const load=(p:string)=>new Function('p','return import(p)')(p),{NativeDirectBusinessPeer}=await load('/src/client/direct-business-peer.ts'),{createChromeRenderSession}=await load('/src/client/chrome-browser/render-session.ts'),{matchRemoteCall}=await load('/src/shared/remote/registry.ts');const peer=new NativeDirectBusinessPeer({signal:(...a:any[])=>(window as any).chromeSignal(...a),onFailure:(e:Error)=>(window as any).failure=e.message,onEvent:()=>{}});await peer.start();
 const session=createChromeRenderSession({scope,post:async(path:string,body:any,_timeout:number,signal:AbortSignal)=>{const r=await peer.requestRemote(matchRemoteCall('POST',path,body),signal);if(r.status>=400)throw Object.assign(Error('render direct '+r.status),{status:r.status});return r.body;}});let seen:any,url='';const image=new Image();image.alt='native render';document.body.replaceChildren(image);
 session.subscribe(()=>{const f=session.getSnapshot().frame;if(!f||f===seen)return;seen=f;const next=URL.createObjectURL(new Blob([f.bytes],{type:'image/jpeg'}));image.onload=async()=>{if(session.getSnapshot().frame!==f)return;const canvas=document.createElement('canvas');canvas.width=f.meta.width;canvas.height=f.meta.height;const c=canvas.getContext('2d')!;c.drawImage(image,0,0);(window as any).pixels=[20,90,160,230].map(x=>Array.from(c.getImageData(x,20,1,1).data).slice(0,3));await session.presented(f.meta.frameId);URL.revokeObjectURL(url);url=next;};image.src=next;});Object.assign(window,{peer,session});session.activate(scope);
 },{tabId:tab.tabId,documentId:mode.body.documentId,leaseId:mode.body.leaseId,viewId:mode.body.viewId});
 const expectedColors=[[255,0,0],[0,255,0],[0,0,255]];
 // The first frame may precede the child iframe's first paint.
 await expect.poll(async()=>{
  const pixels=await page.evaluate(()=>(window as any).pixels as number[][]|undefined);
  return expectedColors.flatMap((rgb,index)=>pixels?.[index]?.every((channel,i)=>Math.abs(channel-rgb[i])<25)?[]:[{index,rgb,rendered:pixels?.[index]}]);
 }).toEqual([]);
 await page.waitForFunction(()=>(window as any).session.getSnapshot().ready);
 hold=true;await page.evaluate(()=>(window as any).session.input({kind:'click',x:20,y:100}));await expect.poll(()=>waiting,{timeout:6000}).toBe(true);
 await page.evaluate(async()=>{await (window as any).session.input({kind:'click',x:20,y:150});await (window as any).session.input({kind:'text',value:'直连中文'});await (window as any).session.input({kind:'key',key:'ArrowLeft'});});expect(await host.withTab(tab.tabId,p=>p.locator('#entry').inputValue())).toBe('直连中文');expect(waiting).toBe(true);hold=false;release();
 await expect.poll(()=>page.evaluate(()=>(window as any).pixels?.[3]?.every((n:number,i:number)=>Math.abs(n-[255,128,0][i])<25))).toBe(true);
 const scope=await page.evaluate(()=>(window as any).session.getSnapshot().scope),local=await http('render/mode',{...scope,requestId:randomUUID(),mode:'local',width:320,height:480});expect(local.status).toBe(200);expect(local.body.lastSeq).toBe(4);expect((await http('render/input',{...scope,requestId:randomUUID(),seq:5,action:{kind:'reload'}})).status).toBe(409);expect(await host.withTab(tab.tabId,p=>p.evaluate(()=>document.cookie))).toContain('fixture=preserved');
 expect(operations).toContain('chromeBrowser.render.frame');expect(operations).toContain('chromeBrowser.render.input');expect(operations.some(x=>x.includes('verification'))).toBe(false);
 authorized=false;expect((await http('render/next',{...scope,waitMs:0})).status).toBe(403);manager.closeInvalid();await page.waitForFunction(()=>(window as any).failure);await page.evaluate(()=>{(window as any).session.dispose();(window as any).peer.close();});
 }finally{hold=false;release();await browser.close();await vite.close();await manager.close();await service.close();await host.close();site.closeAllConnections();child.closeAllConnections();await Promise.all([new Promise<void>(r=>site.close(()=>r())),new Promise<void>(r=>child.close(()=>r()))]);await rm(dir,{recursive:true,force:true});}
},45000);
