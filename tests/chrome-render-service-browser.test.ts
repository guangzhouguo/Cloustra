import {it,expect,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import type {BrowserOwner} from '../src/shared/chrome-browser.js';
async function fixture(){const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<canvas width="300" height="180" onclick="window.calls=(window.calls||0)+1" style="background:#58a"></canvas><input id="edit">');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-full-service-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner:BrowserOwner={kind:'local'},tab=await service.open(owner,{requestId:randomUUID(),url:origin});
 return {host,service,owner,scope:{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!},close:async()=>{vi.useRealTimers();await service.close();await host.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}};}
it('controls the same real tab once, denies stale modes and frames, and shares a monotonic sequence with local mode',async()=>{
 const f=await fixture();try{const mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;
  expect(frame.mime).toBe('image/jpeg');expect(f.service.list(f.owner)).toMatchObject({renderProtocol:1,tabs:[{tabId:f.scope.tabId,view:{mode:'full'}}]});
  expect(Buffer.from((await f.service.renderFrame(f.owner,{...scope,frameId:frame.frameId,offset:0})).data,'base64').length).toBeGreaterThan(0);
  const action={...scope,viewportId:frame.viewportId,frameId:frame.frameId,requestId:randomUUID(),seq:1,action:{kind:'click' as const,x:20,y:20}};
  await expect(f.service.renderInput(f.owner,{...action,requestId:randomUUID()})).rejects.toMatchObject({status:409});await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});
  expect(await f.service.renderInput(f.owner,action)).toMatchObject({phase:'dispatched',seq:1});await f.service.renderInput(f.owner,action);
  expect(await f.host.withTab(f.scope.tabId,p=>p.evaluate(()=>(window as any).calls))).toBe(1);
  await expect(f.service.renderInput(f.owner,{...action,action:{kind:'click',x:30,y:20}})).rejects.toMatchObject({status:409});
  await expect(f.service.command(f.owner,{...f.scope,requestId:randomUUID(),seq:2,action:{kind:'reload'}})).rejects.toMatchObject({status:409});
  const local=await f.service.renderMode(f.owner,{...scope,requestId:randomUUID(),mode:'local',width:320,height:480});expect(local.lastSeq).toBe(1);expect(local.viewId).not.toBe(mode.viewId);
  await expect(f.service.renderInput(f.owner,{...action,requestId:randomUUID(),seq:2})).rejects.toMatchObject({status:409});
  const localScope={tabId:f.scope.tabId,documentId:local.documentId,leaseId:local.leaseId,viewId:local.viewId};await f.service.command(f.owner,{...localScope,requestId:randomUUID(),seq:2,action:{kind:'viewport',width:360,height:480}});
  expect(f.service.list(f.owner).tabs[0].view?.lastSeq).toBe(2);expect(f.service.list(f.owner).tabs).toHaveLength(1);
 }finally{await f.close();}
},20000);
it('cancels a held pointer outside the document without activating its captured button',async()=>{
 const f=await fixture();try{await f.host.withTab(f.scope.tabId,p=>p.evaluate(()=>{const target=document.querySelector('canvas')!,host=document.body.appendChild(document.createElement('div'));host.attachShadow({mode:'closed'}).append(target);target.style.cssText='position:fixed;inset:0;background:#58a';target.addEventListener('pointerdown',e=>target.setPointerCapture(e.pointerId));}));const mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});
 await f.service.renderInput(f.owner,{...scope,frameId:frame.frameId,viewportId:frame.viewportId,requestId:randomUUID(),seq:1,action:{kind:'pointerDown',x:20,y:20}});
 await f.service.renderInput(f.owner,{...scope,requestId:randomUUID(),seq:2,action:{kind:'pointerCancel'}});expect(await f.host.withTab(f.scope.tabId,p=>p.evaluate(()=>(window as any).calls||0))).toBe(0);
 await f.service.renderInput(f.owner,{...scope,frameId:frame.frameId,viewportId:frame.viewportId,requestId:randomUUID(),seq:3,action:{kind:'click',x:20,y:20}});expect(await f.host.withTab(f.scope.tabId,p=>p.evaluate(()=>(window as any).calls))).toBe(1);
 }finally{await f.close();}
},20000);
it('keeps full display available when the document mapper fails and denies a revoked reader before returning pixels',async()=>{
 const f=await fixture();try{await f.host.withTab(f.scope.tabId,p=>p.evaluate(()=>{const root=document.createElement('div');let parent=root;for(let i=0;i<140;i++)parent=parent.appendChild(document.createElement('div'));document.body.append(root);}));
  await expect.poll(async()=>{try{await f.service.snapshot(f.owner,f.scope);return false;}catch{return true;}}).toBe(true);
  const mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId};let authorized=true;const guard=()=>{if(!authorized)throw Object.assign(Error('revoked'),{status:403});};
  const frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal,guard))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId},guard);
  const waiting=f.service.renderNext(f.owner,{...scope,afterFrameId:frame.frameId,waitMs:30},new AbortController().signal,guard);authorized=false;
  await expect(waiting).rejects.toMatchObject({status:403});await expect(f.service.renderFrame(f.owner,{...scope,frameId:frame.frameId,offset:0},guard)).rejects.toMatchObject({status:403});
  const other:BrowserOwner={kind:'paired',computerId:randomUUID(),sessionId:randomUUID(),origin:'https://other.test'};await expect(f.service.renderNext(other,{...scope,waitMs:0},new AbortController().signal)).rejects.toMatchObject({status:403});
 }finally{await f.close();}
},20000);
it('expires an inactive view after 45 seconds without closing its Chrome tab',async()=>{
 const f=await fixture();try{await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480});vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
  // Re-open after installing the clock so only this view owns the fake inactivity timer.
  const tab=f.service.list(f.owner).tabs[0],mode=await f.service.renderMode(f.owner,{...f.scope,viewId:tab.view!.viewId,requestId:randomUUID(),mode:'full',width:320,height:480});
  await vi.advanceTimersByTimeAsync(45001);vi.useRealTimers();await expect(f.service.renderNext(f.owner,{...f.scope,viewId:mode.viewId,waitMs:0},new AbortController().signal)).rejects.toMatchObject({status:409});expect(f.service.list(f.owner).tabs).toHaveLength(1);
 }finally{await f.close();}
},20000);
it('releases a held mouse when a cancelled drag ends against an invalidated viewport',async()=>{
 const f=await fixture();try{const page=await f.host.withTab(f.scope.tabId,async p=>p),up=vi.spyOn(page.mouse,'up');const mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});
 const input={...scope,frameId:frame.frameId,viewportId:frame.viewportId,requestId:randomUUID(),seq:1,action:{kind:'pointerDown' as const,x:20,y:20}};await f.service.renderInput(f.owner,input);await f.service.renderInput(f.owner,{...scope,requestId:randomUUID(),seq:2,action:{kind:'viewport',width:400,height:500}});expect(up).toHaveBeenCalledTimes(1);expect(await page.evaluate(()=>(window as any).calls||0)).toBe(0);
 await expect(f.service.renderInput(f.owner,{...input,requestId:randomUUID(),seq:3,action:{kind:'pointerUp',x:20,y:20}})).rejects.toMatchObject({status:409});expect(up).toHaveBeenCalledTimes(1);expect(await page.evaluate(()=>(window as any).calls||0)).toBe(0);
 }finally{await f.close();}
},20000);
it.each((['takeover','navigation'] as const).flatMap(transition=>(['pointerDown','pointerUp'] as const).map(kind=>({transition,kind}))))('does not dispatch a late $kind after $transition during the preparatory move',async({kind,transition})=>{
 const f=await fixture();let release=()=>{};try{const page=await f.host.withTab(f.scope.tabId,async p=>p),mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});const base={...scope,frameId:frame.frameId,viewportId:frame.viewportId};
 if(kind==='pointerUp')await f.service.renderInput(f.owner,{...base,requestId:randomUUID(),seq:1,action:{kind:'pointerDown',x:20,y:20}});
 const originalMove=page.mouse.move.bind(page.mouse),originalDown=page.mouse.down.bind(page.mouse),originalUp=page.mouse.up.bind(page.mouse);let moving=false,downs=0,ups=0,insideUps=0;let position=[0,0];const gate=new Promise<void>(r=>release=r);
 page.mouse.move=async(...args)=>{await originalMove(...args);position=[args[0],args[1]];if(args[0]>=0){moving=true;await gate;}};page.mouse.down=async(...args)=>{downs++;return originalDown(...args);};page.mouse.up=async(...args)=>{ups++;if(position[0]>=0&&position[1]>=0)insideUps++;return originalUp(...args);};
 const old=f.service.renderInput(f.owner,{...base,requestId:randomUUID(),seq:kind==='pointerUp'?2:1,action:{kind,x:20,y:20}});void old.catch(()=>{});await expect.poll(()=>moving).toBe(true);if(transition==='takeover'){const other:BrowserOwner={kind:'paired',computerId:randomUUID(),sessionId:randomUUID(),origin:'https://other.test'};await f.service.takeover(other,{tabId:f.scope.tabId,requestId:randomUUID()});}else{await page.goto(page.url()+'?new-document');await expect.poll(()=>f.service.list(f.owner).tabs[0].documentId).not.toBe(scope.documentId);}const before={downs,insideUps};release();await expect(old).rejects.toMatchObject({status:transition==='takeover'?403:409});expect({downs,insideUps}).toEqual(before);expect(ups).toBeLessThanOrEqual(1);expect(downs).toBe(0);
 }finally{release();await f.close();}
},20000);

it('prevalidates a whole gesture and applies its original points once with a single receipt',async()=>{
 const f=await fixture();try{const page=await f.host.withTab(f.scope.tabId,async p=>p);await page.evaluate(()=>{document.body.innerHTML='<div id="drag" style="position:fixed;inset:0">drag</div>';const target=document.querySelector('#drag')!;(window as any).events=[];for(const kind of ['mousedown','mousemove','mouseup'])target.addEventListener(kind,e=>(window as any).events.push([kind,(e as MouseEvent).clientX]));});const mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});const base={...scope,frameId:frame.frameId,viewportId:frame.viewportId,requestId:randomUUID(),seq:1};
 await expect(f.service.renderInput(f.owner,{...base,action:{kind:'gesture',points:[{x:10,y:20},{x:321,y:20}]}} as any)).rejects.toMatchObject({status:400});expect(await page.evaluate(()=>(window as any).events)).toEqual([]);
 const command={...base,requestId:randomUUID(),action:{kind:'gesture',points:[{x:10,y:20},{x:40,y:20},{x:90,y:20}]}};expect(await f.service.renderInput(f.owner,command as any)).toMatchObject({phase:'dispatched'});await f.service.renderInput(f.owner,command as any);expect(await page.evaluate(()=>(window as any).events)).toEqual([['mousemove',10],['mousedown',10],['mousemove',40],['mousemove',90],['mouseup',90]]);expect(f.service.list(f.owner)).toMatchObject({renderGesture:true});
 }finally{await f.close();}
},20000);
it.each(['takeover','navigation'] as const)('stops the remainder of a gesture after %s during a held movement and releases outside the page',async transition=>{
 const f=await fixture();let release=()=>{};try{const page=await f.host.withTab(f.scope.tabId,async p=>p),mode=await f.service.renderMode(f.owner,{...f.scope,requestId:randomUUID(),mode:'full',width:320,height:480}),scope={...f.scope,documentId:mode.documentId,viewId:mode.viewId},frame=(await f.service.renderNext(f.owner,{...scope,waitMs:5000},new AbortController().signal))!;await f.service.renderPresented(f.owner,{...scope,frameId:frame.frameId});let moving=false;const gate=new Promise<void>(r=>release=r),original=page.mouse.move.bind(page.mouse),positions:number[]=[];page.mouse.move=async(x,y,options)=>{positions.push(x);await original(x,y,options);if(x===40){moving=true;await gate;}};const action={...scope,requestId:randomUUID(),seq:1,frameId:frame.frameId,viewportId:frame.viewportId,action:{kind:'gesture',points:[{x:10,y:20},{x:40,y:20},{x:90,y:20}]}};const work=f.service.renderInput(f.owner,action as any);void work.catch(()=>{});await expect.poll(()=>moving).toBe(true);if(transition==='takeover')await f.service.takeover({kind:'paired',computerId:randomUUID(),sessionId:randomUUID(),origin:'https://other.test'},{tabId:f.scope.tabId,requestId:randomUUID()});else{await page.goto(page.url()+'?new');await expect.poll(()=>f.service.list(f.owner).tabs[0].documentId).not.toBe(scope.documentId);}release();await expect(work).rejects.toMatchObject({status:transition==='takeover'?403:409});expect(positions).not.toContain(90);expect(positions).toContain(-1);
 }finally{release();await f.close();}
},20000);
