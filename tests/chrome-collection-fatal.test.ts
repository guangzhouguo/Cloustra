import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {packChromeWire} from '../src/shared/chrome-wire.js';
it('wakes waiting readers immediately on fatal collection and rejects later source edits',async()=>{
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<h1>Content</h1><input id="edit" value="before">');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as any).port,dir=await mkdtemp(join(tmpdir(),'chrome-fatal-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner={kind:'local' as const},abort=new AbortController();let read:Promise<unknown>|undefined;
 try{const tab=await service.open(owner,{requestId:randomUUID(),url:origin}),scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!},source=(service as any).tabs.get(tab.tabId),capture=source.capture,snapshot=await capture.snapshotState(),input=snapshot.nodes[0].children.find((n:any)=>n.attrs?.id==='edit');let outcome:any;
  read=service.updates(owner,{...scope,afterRevision:snapshot.revision,waitMs:20000},abort.signal).then(v=>{outcome={value:v};},e=>{outcome={status:e.status};});await expect.poll(()=>source.waiters.size).toBe(1);
  await host.withTab(tab.tabId,p=>p.evaluate(raw=>(window as any).__butlerChromeEmit(raw),JSON.stringify(packChromeWire({documentId:tab.documentId,error:'limit'}))));
  await expect.poll(()=>outcome,{timeout:1000}).toEqual({status:422});expect(await capture.current()).toBe(false);
  await expect(capture.apply({kind:'edit',nodeId:input.id,value:'written after fatal'})).rejects.toBeDefined();expect(await host.withTab(tab.tabId,p=>p.locator('#edit').inputValue())).toBe('before');
 }finally{abort.abort();await read?.catch(()=>{});await service.close();await host.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},12000);
