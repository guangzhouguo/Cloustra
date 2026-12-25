import {expect,test} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';

test('a late frame navigation notification does not close an already bound document',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-frame-life-')),service=new StandaloneBrowserService({profileDir:join(dir,'profile')}),site=createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end(q.url==='/child'?'<button>ordinary child</button>':'<iframe src=/child></iframe>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 try{
  const tab=await service.open({kind:'local'},{requestId:crypto.randomUUID(),url:'http://127.0.0.1:'+(site.address() as any).port});
  const native=[...(service.source as any).sources.values()][0] as any,events:any[]=[];
  await expect.poll(()=>native.page.frames().some((f:any)=>f.url().endsWith('/child'))).toBe(true);const child=native.page.frames().find((f:any)=>f.url().endsWith('/child'));
  await expect.poll(()=>child.evaluate(()=>!!(window as any).__butlerChromeCollector?.active)).toBe(true);
  await service.host.get('local',tab.tabId).command({kind:'resync'});await new Promise(r=>setTimeout(r,100));
  const off=service.source.onEvent((_id,e)=>{if(e.kind==='source.frame')events.push(e);});native.page.emit('framenavigated',child);
  await expect.poll(()=>events.some(e=>e.event==='initial')).toBe(true);expect(events.filter(e=>e.event==='closed')).toEqual([]);off();
 }finally{await service.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},15000);

test('child content arriving before the parent navigation event is retained until the parent is ready',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'butler-frame-order-')),service=new StandaloneBrowserService({profileDir:join(dir,'profile')}),site=createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end(q.url==='/child'?'<button>early child</button>':'<iframe src=/child></iframe>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 try{
  const tab=await service.open({kind:'local'},{requestId:crypto.randomUUID()}),native=[...(service.source as any).sources.values()][0] as any,events:any[]=[];
  const current=native.frames.topDocument;let parentReady=false;native.frames.topDocument=()=>parentReady?current():undefined;
  const off=service.source.onEvent((_id,e)=>{if(e.kind==='source.frame')events.push(e);});
  await native.page.goto('http://127.0.0.1:'+(site.address() as any).port);
  await expect.poll(()=>native.page.frames().some((f:any)=>f.url().endsWith('/child'))).toBe(true);
  // The child has emitted its initial document while the top-level event is delayed.
  await new Promise(r=>setTimeout(r,150));expect(events).toEqual([]);parentReady=true;
  await expect.poll(()=>events.some(e=>e.event==='initial'),{timeout:4000}).toBe(true);
  const child=native.page.frames().find((f:any)=>f.url().endsWith('/child')),id=await child.evaluate(()=>(window as any).__butlerChromeCollector.documentId);
  expect(events.find(e=>e.event==='initial').frameDocumentId).toBe(id);expect(events.every(e=>e.documentId===native.documentId)).toBe(true);off();
 }finally{await service.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},15000);
