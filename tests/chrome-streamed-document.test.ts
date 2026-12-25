import {expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {unpackChromeWire} from '../src/shared/chrome-wire.js';

it('projects successive HTML response chunks before the source document finishes loading',async()=>{
 let sendMiddle=()=>{},finishResponse=()=>{},ended=false;
 const middle=new Promise<void>(r=>sendMiddle=r),end=new Promise<void>(r=>finishResponse=r);
 const site=createServer(async(_q,r)=>{
  r.setHeader('Content-Type','text/html; charset=utf-8');
  r.write('<!doctype html><html><head><title>Streaming</title></head><body><h1 id="first">First response chunk</h1>'+' '.repeat(2048));
  await middle;r.write('<p id="middle">Second response chunk</p>');
  await end;ended=true;r.end('<footer id="last">Final response chunk</footer></body></html>');
 });
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+(site.address() as any).port,dir=await mkdtemp(join(tmpdir(),'chrome-streamed-'));
 const host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner={kind:'local' as const};
 let opened:Awaited<ReturnType<typeof service.open>>|undefined;
 const opening=service.open(owner,{requestId:randomUUID(),url:origin}).then(v=>{opened=v;return v;});
 try{
  await expect.poll(()=>!!opened,{timeout:5000}).toBe(true);
  const scope={tabId:opened!.tabId,documentId:opened!.documentId,leaseId:opened!.leaseId!,format:'compact-v1' as const};
  const snapshot=async()=>{const page=await service.snapshot(owner,scope);expect(page.cursor).toBeUndefined();return unpackChromeWire<any>(JSON.parse(Buffer.from(page.data,'base64').toString()));};
  const first=await snapshot();expect(JSON.stringify(first)).toContain('First response chunk');expect(JSON.stringify(first)).not.toContain('Second response chunk');expect(ended).toBe(false);
  sendMiddle();
  await expect.poll(async()=>JSON.stringify(await snapshot()),{timeout:5000}).toContain('Second response chunk');
  expect(ended).toBe(false);
  const updates=await service.updates(owner,{...scope,afterRevision:first.revision,waitMs:0},new AbortController().signal);
  expect(updates&&!('resync'in updates)&&JSON.stringify(unpackChromeWire(updates.packed!))).toContain('Second response chunk');
  finishResponse();
  await expect.poll(async()=>JSON.stringify(await snapshot()),{timeout:5000}).toContain('Final response chunk');
 }finally{
  sendMiddle();finishResponse();await opening.catch(()=>{});await service.close();await host.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});
 }
},20000);
