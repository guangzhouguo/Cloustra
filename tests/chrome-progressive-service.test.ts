import {expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {unpackChromeWire} from '../src/shared/chrome-wire.js';
import {chromeSnapshotSchema,chromeUpdatesSchema} from '../src/shared/remote/chrome-browser.js';
it('serves compact first content during held collection, retains complete legacy reads and scopes frozen formats',async()=>{
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<h1 id="head">First content</h1>'+Array.from({length:1300},(_,i)=>'<p id="p'+i+'">Paragraph '+i+'</p>').join('')+'<footer id="tail">Last content</footer>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as any).port,dir=await mkdtemp(join(tmpdir(),'chrome-compact-service-')),host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]}),service=new ChromeBrowserService({host}),owner={kind:'local' as const};let release=()=>{},blocked=false,legacyDone=false;const gate=new Promise<void>(r=>release=r),create=host.createTab.bind(host);
 vi.spyOn(host,'createTab').mockImplementation(async purpose=>{const opened=await create(purpose),p=opened.page,expose=p.exposeBinding.bind(p);vi.spyOn(p,'exposeBinding').mockImplementation(async(name,callback)=>expose(name,async(source,raw)=>{const value=typeof raw==='string'?unpackChromeWire<any>(JSON.parse(raw)):raw;if(!blocked&&p.url()!=='about:blank'&&value?.ops?.some((op:any)=>op.kind==='insert')){blocked=true;await gate;}return callback(source,raw);}));return opened;});
 // Measure first content from the fixture request, after Chrome has started.
 const requested = new Promise<void>(resolve => site.once('request', () => resolve()));
 let opened:Awaited<ReturnType<typeof service.open>>|undefined;const opening=service.open(owner,{requestId:randomUUID(),url:origin}).then(v=>{opened=v;return v;});
 try{await Promise.race([requested, opening]);
  await expect.poll(()=>!!opened,{timeout:2000}).toBe(true);const tab=opened!;await expect.poll(()=>blocked,{timeout:1000}).toBe(true);expect(service.list(owner)).toMatchObject({compactProtocol:1});const scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!};expect(chromeSnapshotSchema.parse({...scope,format:'compact-v1'})).toMatchObject({format:'compact-v1'});expect(chromeUpdatesSchema.parse({...scope,format:'compact-v1',afterRevision:0})).toMatchObject({format:'compact-v1'});
  const first=await service.snapshot(owner,{...scope,format:'compact-v1'} as any),prefix=unpackChromeWire<any>(JSON.parse(Buffer.from(first.data,'base64').toString()));expect(first).toMatchObject({format:'compact-v1'});expect(JSON.stringify(prefix)).toContain('First content');expect(JSON.stringify(prefix)).not.toContain('Last content');
  const legacy=service.snapshot(owner,scope).then(v=>{legacyDone=true;return v;});await new Promise(r=>setTimeout(r,50));expect(legacyDone).toBe(false);release();const complete=await legacy;expect(complete).not.toHaveProperty('format');
  const packed=await service.snapshot(owner,{...scope,format:'compact-v1'} as any);expect(packed.cursor).toBeDefined();await expect(service.snapshot(owner,{...scope,snapshotId:packed.snapshotId,cursor:packed.cursor})).rejects.toMatchObject({status:409});
  const updates=await service.updates(owner,{...scope,format:'compact-v1',afterRevision:prefix.revision,waitMs:0} as any,new AbortController().signal);expect(updates).toHaveProperty('packed');if(updates&&!('resync'in updates)){expect(updates.changes).toHaveLength(0);expect(updates.packed!.styles.length).toBeLessThan(5);expect(unpackChromeWire<any[]>(updates.packed).length).toBeGreaterThan(0);}
 }finally{release();await opening.catch(()=>{});await service.close();await host.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));await rm(dir,{recursive:true,force:true});}
},20000);
