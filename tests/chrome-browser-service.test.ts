import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import type {ChromeNode,ChromeSnapshot,BrowserOwner} from '../src/shared/chrome-browser.js';
import {createChromeBrowserHandlers} from '../src/server/remote/chrome-browser.js';
import {validateRemoteCall} from '../src/shared/remote/registry.js';
const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
it('loads the website at the requested initial viewport and advertises an immutable snapshot page count',async()=>{
 const server=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<script>window.initialWidth=innerWidth</script><p>'+ 'x'.repeat(300000)+'</p>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-initial-size-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner:BrowserOwner={kind:'local'};
 try{const opened=await service.open(owner,{requestId:randomUUID(),url:origin,viewport:{width:390,height:700}} as any);expect(await host.withTab(opened.tabId,p=>p.evaluate(()=>(window as any).initialWidth))).toBe(390);expect(opened).toMatchObject({viewport:{width:390,height:700}});expect(service.list(owner)).toMatchObject({openViewport:true});
  const scope={tabId:opened.tabId,documentId:opened.documentId,leaseId:opened.leaseId!},first=await service.snapshot(owner,scope);expect(first).toMatchObject({pageCount:3,cursor:1});const parts=await Promise.all([1,2].map(cursor=>service.snapshot(owner,{...scope,snapshotId:first.snapshotId,cursor})));expect(parts.map(p=>(p as any).pageCount)).toEqual([3,3]);expect(parts[1].cursor).toBeUndefined();
 }finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
it('executes a bounded command batch through the shared handler in order and only once',async()=>{
 const server=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<input id="edit"><button id="run" onclick="window.values=(window.values||[]).concat(document.querySelector(\'input\').value)">Run</button>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-batch-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner:BrowserOwner={kind:'local'};
 try{const tab=await service.open(owner,{requestId:randomUUID(),url:origin}),scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!},page=await service.snapshot(owner,scope),snapshot=JSON.parse(Buffer.from(page.data,'base64').toString()) as ChromeSnapshot,nodes=flat(snapshot.nodes),edit=nodes.find(n=>n.attrs?.id==='edit')!,run=nodes.find(n=>n.attrs?.id==='run')!;
 const commands=[{kind:'edit',nodeId:edit.id,value:'first'},{kind:'click',nodeId:run.id},{kind:'edit',nodeId:edit.id,value:'second'},{kind:'click',nodeId:run.id}].map((action,seq)=>({...scope,requestId:randomUUID(),seq:seq+1,action}));
 const call=validateRemoteCall({operation:'chromeBrowser.command',params:{},query:{},body:{requestId:commands[0].requestId,commands}}),handler=createChromeBrowserHandlers(service)['chromeBrowser.command'],context={accessMode:'local' as const,csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
 const result=await handler(call,context);expect(result).toMatchObject({status:200,body:{receipts:commands.map(c=>({requestId:c.requestId,leaseId:c.leaseId,seq:c.seq,phase:'dispatched'}))}});
 await handler(call,context);expect(await host.withTab(tab.tabId,p=>p.evaluate(()=>(window as any).values))).toEqual(['first','second']);expect(service.list(owner)).toMatchObject({commandBatchSize:16});
 const invalid={...call,body:{requestId:commands[0].requestId,commands:[commands[0],{...commands[1],documentId:randomUUID()}]}};expect(()=>validateRemoteCall(invalid)).toThrow();
 const failed=[{kind:'edit',nodeId:edit.id,value:'before failure'},{kind:'click',nodeId:999999},{kind:'click',nodeId:run.id}].map((action,index)=>({...scope,requestId:randomUUID(),seq:index+5,action})),failedCall=validateRemoteCall({...call,body:{requestId:failed[0].requestId,commands:failed}});
 await expect(handler(failedCall,context)).rejects.toBeDefined();await expect(handler(failedCall,context)).rejects.toBeDefined();
 expect(await host.withTab(tab.tabId,p=>p.locator('#edit').inputValue())).toBe('before failure');expect(await host.withTab(tab.tabId,p=>p.evaluate(()=>(window as any).values))).toEqual(['first','second']);
 }finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
it('owns real tabs, applies actions once, denies stale targets and asynchronously returns only changes',async()=>{
 const server=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<h1>Source</h1><input id="edit"><button id="submit" onclick="window.calls=(window.calls||0)+1;document.querySelector(\'h1\').textContent=window.calls">Run</button>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-service-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner:BrowserOwner={kind:'local'},other:BrowserOwner={kind:'paired',computerId:randomUUID(),sessionId:randomUUID(),origin:'https://phone.test'};
 try{const tab=await service.open(owner,{requestId:randomUUID(),url:origin}),access={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!};
 const read=async()=>{let input:any={...access},bytes='';for(;;){const p=await service.snapshot(owner,input);bytes+=p.data;if(p.cursor===undefined)break;input={...access,snapshotId:p.snapshotId,cursor:p.cursor};}return JSON.parse(Buffer.from(bytes,'base64').toString()) as ChromeSnapshot;};
 const snapshot=await read(),button=flat(snapshot.nodes).find(n=>n.attrs?.id==='submit')!;const command={...access,requestId:randomUUID(),seq:1,action:{kind:'click' as const,nodeId:button.id}};
 expect(await service.command(owner,command)).toMatchObject({phase:'dispatched'});await service.command(owner,command);expect(await host.withTab(tab.tabId,p=>p.evaluate(()=>(window as any).calls))).toBe(1);
 await expect(service.command(owner,{...command,action:{kind:'click',nodeId:99999}})).rejects.toMatchObject({status:409});
 await expect(service.snapshot(other,access)).rejects.toMatchObject({status:403});
 const update=await service.updates(owner,{...access,afterRevision:snapshot.revision,waitMs:1000},new AbortController().signal);expect(JSON.stringify(update)).toContain('1');expect(JSON.stringify(update)).not.toContain('image/jpeg');
 const current=await read();expect(await service.updates(owner,{...access,afterRevision:current.revision,waitMs:30},new AbortController().signal)).toBeUndefined();
 const controller=new AbortController(),waiting=service.updates(owner,{...access,afterRevision:current.revision,waitMs:20000},controller.signal);controller.abort();await expect(waiting).rejects.toBeDefined();
 await host.withTab(tab.tabId,p=>p.locator('#submit').evaluate(n=>(n as HTMLButtonElement).disabled=true));
 const pending=service.command(owner,{...command,requestId:randomUUID(),seq:2}).then(value=>value,e=>({error:e.status}));await new Promise(r=>setTimeout(r,150));
 await service.takeover(other,{tabId:tab.tabId,requestId:randomUUID()});
 // Do not use withTab: the command deliberately holds that action queue.
 const source=(service as any).tabs.get(tab.tabId).page;await source.locator('#submit').evaluate((n:HTMLButtonElement)=>n.disabled=false);
 expect(await pending).toMatchObject({error:403});expect(await source.evaluate(()=>(window as any).calls)).toBe(1);await expect(service.command(owner,{...command,requestId:randomUUID(),seq:2})).rejects.toMatchObject({status:403});
 const taken=service.list(other).tabs[0];await service.command(other,{tabId:taken.tabId,documentId:taken.documentId,leaseId:taken.leaseId!,seq:1,requestId:randomUUID(),action:{kind:'navigate',url:origin+'/second'}});
 await expect(service.snapshot(other,{tabId:taken.tabId,documentId:taken.documentId,leaseId:taken.leaseId!})).rejects.toMatchObject({status:409});
 }finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
it('restores allowed tab URLs after restart without replaying edits or submissions',async()=>{
 let hits=0;const server=createServer((_q,r)=>{hits++;r.setHeader('Content-Type','text/html');r.end('<input value="initial"><button onclick="window.calls=(window.calls||0)+1">Run</button>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-restore-')),owner:BrowserOwner={kind:'local'};
 let host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host});
 try{const tab=await service.open(owner,{requestId:randomUUID(),url:origin});await host.withTab(tab.tabId,p=>p.locator('input').fill('do not restore'));await service.close();await host.close();host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});service=new ChromeBrowserService({host});await service.restore();const restored=service.list(owner).tabs[0];expect(restored.url).toBe(origin+'/');expect(restored.restored).toBe(true);expect(restored.documentId).not.toBe(tab.documentId);expect(restored.leaseId).not.toBe(tab.leaseId);expect(await host.withTab(restored.tabId,p=>p.locator('input').inputValue())).toBe('initial');expect(await host.withTab(restored.tabId,p=>p.evaluate(()=>(window as any).calls??0))).toBe(0);expect(hits).toBe(2);}
 finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
it('maps committed body content while a deferred website script is still loading',async()=>{
 let release=()=>{},waiting=false;const gate=new Promise<void>(r=>release=r);const server=createServer(async(q,r)=>{if(q.url==='/slow.js'){waiting=true;await gate;r.setHeader('Content-Type','text/javascript');r.end('window.finished=true');return;}r.setHeader('Content-Type','text/html');r.end('<!doctype html><script defer src="/slow.js"></script><h1>Visible before scripts finish</h1>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,dir=await mkdtemp(join(tmpdir(),'chrome-progressive-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner:BrowserOwner={kind:'local'};let opened:Awaited<ReturnType<typeof service.open>>|undefined;
 const opening=service.open(owner,{requestId:randomUUID(),url:origin}).then(value=>{opened=value;return value;});try{await expect.poll(()=>waiting,{timeout:5000}).toBe(true);await expect.poll(()=>!!opened,{timeout:1000}).toBe(true);const view=opened!;const first=await service.snapshot(owner,{tabId:view.tabId,documentId:view.documentId,leaseId:view.leaseId!});expect(Buffer.from(first.data,'base64').toString()).toContain('Visible before scripts finish');expect(view.loading).toBe(true);release();await expect.poll(()=>service.list(owner).tabs[0].loading).toBe(false);}
 finally{release();await opening.catch(()=>{});await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},15000);
