import {expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {createChromeSession} from '../src/client/chrome-browser/session';
import type {ChromeNode} from '../src/shared/chrome-browser';
const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);

it('recovers the real source navigation when native click completion is lost after mouse release',async()=>{
 let sourceVisits=0,commands=0,uncertain=0,releaseUpdates=()=>{};
 const updatesGate=new Promise<void>(resolve=>releaseUpdates=resolve);
 const site=createServer((q,r)=>{r.setHeader('Content-Type','text/html');if(q.url==='/next'){sourceVisits++;r.end('<title>Next</title><h1>Actual next page</h1>');}else r.end('<a id="next" href="/next">Next page</a>');});
 await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+(site.address() as {port:number}).port,dataDir=await mkdtemp(join(tmpdir(),'chrome-outcome-'));
 const host=new HumanChromeHost({dataDir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner={kind:'local' as const};let session:ReturnType<typeof createChromeSession>|undefined;
 try{const source=await service.open(owner,{requestId:randomUUID(),url:origin}),page=await host.withTab(source.tabId,async p=>p),up=page.mouse.up.bind(page.mouse);
  // Fault injection after actual trusted input. The webpage, navigation,
  // document collector, receipt cache and recovery reads remain production code.
  vi.spyOn(page.mouse,'up').mockImplementationOnce(async options=>{await up(options);await page.waitForURL(origin+'/next',{waitUntil:'commit'});throw Error('Native completion lost after release');});
  session=createChromeSession({get:async()=>{if(commands)releaseUpdates();return service.list(owner) as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
   if(path.endsWith('/snapshot'))return service.snapshot(owner,body) as any;
   if(path.endsWith('/updates')){await Promise.race([updatesGate,new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))]);if(signal.aborted)return undefined as any;return service.updates(owner,body,signal) as any;}
   if(path.endsWith('/command')){commands++;const receipt=await service.command(owner,body);if(receipt.phase==='unknown')uncertain++;return receipt as any;}
   throw Error('Unexpected recovery mutation '+path);
  }});
  session.setVisible(true);await expect.poll(()=>session!.getSnapshot().status).toBe('ready');const button=flat(session.getSnapshot().snapshot!.nodes).find(n=>n.attrs?.id==='next')!;session.dispatch({kind:'click',nodeId:button.id});
  await expect.poll(()=>session!.getSnapshot().snapshot?.documentId,{timeout:5000}).not.toBe(source.documentId);
  await expect.poll(()=>JSON.stringify(session!.getSnapshot().snapshot?.nodes)).toContain('Actual next page');expect(session.getSnapshot().status).toBe('ready');expect(session.getSnapshot().error).toBe('');expect(uncertain).toBe(1);expect(commands).toBe(1);expect(sourceVisits).toBe(1);
 }finally{releaseUpdates();session?.dispose();await service.close();await host.close();site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));await rm(dataDir,{recursive:true,force:true});}
},15000);
