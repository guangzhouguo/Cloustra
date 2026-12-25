import {afterEach,expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm,symlink,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {DirectTransfers} from '../src/server/direct-transfers.js';
import type {RemoteContext,RemoteFileSource} from '../src/server/remote/types.js';
const digest=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex');
const ctx:RemoteContext={accessMode:'public',principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false},csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
const call={operation:'core.attachment',params:{id:randomUUID()},query:{}};
const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'direct-snapshots-')),original=join(root,'original');let now=1000;const bytes=Buffer.alloc(65536*2+91);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;await writeFile(original,bytes);
 let source:RemoteFileSource={name:'test.bin',mime:'application/octet-stream',size:bytes.length,path:original};
 const options={dataDir:root,now:()=>now,resolveFile:async()=>source,finalize:async()=>({status:201,body:{}}),lookupReceipt:async()=>undefined};let service=new DirectTransfers(options);
 cleanup.push(async()=>{service.close();await rm(root,{recursive:true,force:true});});return {root,bytes,original,get service(){return service;},source(value:RemoteFileSource){source=value;},advance(){now+=3600001;},restart(){service.close();service=new DirectTransfers(options);}};
}
it('freezes an independent disk snapshot across in-place original mutation and restart with disjoint hashes',async()=>{
 const f=await fixture(),manifest=await f.service.openDownload(ctx,call);expect(manifest.sha256).toBe(digest(f.bytes));expect(JSON.stringify(manifest)).not.toContain(f.root);await writeFile(f.original,Buffer.alloc(f.bytes.length,9));f.restart();
 const blocks=await Promise.all([2,0,1].map(index=>f.service.readDownload(ctx,manifest.id,index)));for(const b of blocks)expect(b.sha256).toBe(digest(b.bytes));const result=Buffer.concat(blocks.sort((a,b)=>a.index-b.index).map(b=>Buffer.from(b.bytes)));expect(result).toEqual(f.bytes);expect(digest(result)).toBe(manifest.sha256);
 expect((await stat(join(f.root,'direct-transfers',manifest.id,'data'))).nlink).toBe(1);
 await expect(f.service.readDownload({...ctx,principal:{...ctx.principal!,sessionId:randomUUID()}},manifest.id,0)).rejects.toThrow();await f.service.release(ctx,manifest.id);await expect(f.service.readDownload(ctx,manifest.id,0)).rejects.toThrow();expect(await readFile(f.original)).toEqual(Buffer.alloc(f.bytes.length,9));
});
it('reads bounded contiguous download ranges with the same frozen identity, owner checks and tail bytes',async()=>{
 const f=await fixture(),bytes=Buffer.alloc(1048576+19,53);await writeFile(f.original,bytes);f.source({name:'large.bin',mime:'application/octet-stream',size:bytes.length,path:f.original});
 const manifest=await f.service.openDownload(ctx,call);await writeFile(f.original,Buffer.alloc(bytes.length,9));
 const range=await f.service.readDownloadRange(ctx,manifest.id,0),tail=await f.service.readDownloadRange(ctx,manifest.id,16);
 expect(range.bytes.length).toBe(1048576);expect(range.sha256).toBe(digest(bytes.subarray(0,1048576)));expect(tail.offset).toBe(1048576);expect(tail.bytes.length).toBe(19);expect(Buffer.concat([range.bytes,tail.bytes])).toEqual(bytes);
 await expect(f.service.readDownloadRange({...ctx,principal:{...ctx.principal!,sessionId:randomUUID()}},manifest.id,0)).rejects.toThrow();
 await expect(f.service.readDownloadRange(ctx,manifest.id,17)).rejects.toThrow();await expect(f.service.readDownloadRange(ctx,manifest.id,-1)).rejects.toThrow();
});
it('admits multiple snapshots, checks source sizes and expires idle snapshots after one hour',async()=>{
 const f=await fixture();const opened=await Promise.all(Array.from({length:3},()=>f.service.openDownload(ctx,call)));expect(new Set(opened.map(value=>value.id)).size).toBe(3);for(const file of opened)await f.service.release(ctx,file.id);
 f.source({name:'huge',mime:'application/octet-stream',size:4*1024*1024*1024+1,path:f.original});await expect(f.service.openDownload(ctx,call)).rejects.toThrow();f.source({name:'test',mime:'application/octet-stream',size:f.bytes.length,path:f.original});const c=await f.service.openDownload(ctx,call);f.advance();await expect(f.service.readDownload(ctx,c.id,0)).rejects.toThrow();await f.service.prune();expect((await readdir(join(f.root,'direct-transfers'))).filter(x=>x===c.id)).toEqual([]);
});
it('rejects symlinks, stale size, invalid read purpose and cleans failed copies',async()=>{
 const f=await fixture();await symlink(f.original,join(f.root,'link'));f.source({name:'test',mime:'application/octet-stream',size:f.bytes.length,path:join(f.root,'link')});await expect(f.service.openDownload(ctx,call)).rejects.toThrow();
 f.source({name:'test',mime:'application/octet-stream',size:f.bytes.length+1,path:f.original});await expect(f.service.openDownload(ctx,call)).rejects.toThrow();
 f.source({name:'test',mime:'application/octet-stream',size:f.bytes.length,path:join(f.root,'missing')});await expect(f.service.openDownload(ctx,call)).rejects.toThrow();
 expect((await readdir(join(f.root,'direct-transfers'))).filter(x=>/^[0-9a-f-]{36}$/.test(x))).toEqual([]);
 await expect(f.service.openDownload(ctx,{operation:'core.uploadAttachment',params:{},query:{}})).rejects.toThrow();
});
it('rejects same-size mutation after authorized byte-version resolution and before snapshot open',async()=>{
 const f=await fixture(),expectedSha256=digest(f.bytes);
 f.source({name:'bound.bin',mime:'application/octet-stream',size:f.bytes.length,path:f.original,expectedSha256});
 const unchanged=await f.service.openDownload(ctx,call);expect(unchanged.sha256).toBe(expectedSha256);await f.service.release(ctx,unchanged.id);
 await writeFile(f.original,Buffer.alloc(f.bytes.length,33));await expect(f.service.openDownload(ctx,call)).rejects.toMatchObject({code:'DIRECT_SOURCE_CHANGED'});
 expect((await readdir(join(f.root,'direct-transfers'))).filter(x=>/^[0-9a-f-]{36}$/.test(x))).toEqual([]);
});
it('binds transformed resolver bytes to their own hash and excludes server-only metadata from the manifest',async()=>{
 const {remoteBytes}=await import('../src/server/remote/domain.js');const f=await fixture(),bytes=Buffer.from('transformed image content'),outcome=remoteBytes(bytes,'image/png',{},'output.png');if(outcome.kind!=='file')throw Error('file expected');
 expect(outcome.file.expectedSha256).toBe(digest(bytes));f.source(outcome.file);const manifest=await f.service.openDownload(ctx,call);expect(manifest.sha256).toBe(digest(bytes));expect(manifest).not.toHaveProperty('expectedSha256');expect(Buffer.from((await f.service.readDownload(ctx,manifest.id,0)).bytes)).toEqual(bytes);
});
it('cleans snapshots if original is mutated during streaming copy or authority is revoked',async()=>{
 const {readdirSync,statSync,writeFileSync}=await import('node:fs');const f=await fixture();let changed=false;
 const duringCopy={...ctx,assertAuthorized(){const staging=join(f.root,'direct-transfers');let folders:string[]=[];try{folders=readdirSync(staging);}catch{}for(const folder of folders){if(!/^[0-9a-f-]{36}$/.test(folder))continue;let size=0;try{size=statSync(join(staging,folder,'data')).size;}catch{}if(size>0&&!changed){changed=true;writeFileSync(f.original,Buffer.alloc(f.bytes.length,11));}}}};
 await expect(f.service.openDownload(duringCopy,call)).rejects.toMatchObject({code:'DIRECT_SOURCE_CHANGED'});expect(changed).toBe(true);
 expect((await readdir(join(f.root,'direct-transfers'))).filter(x=>/^[0-9a-f-]{36}$/.test(x))).toEqual([]);
 await expect(f.service.openDownload({...ctx,assertAuthorized(){throw Error('revoked');}},call)).rejects.toThrow('revoked');
});

it('reclaims a snapshot when cancellation arrives during the final file close',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cancel-final-close-')),abort=new AbortController();
 const context={accessMode:'local' as const,csrfToken:'fixture',principal:{computerId:'test',sessionId:'test',origin:'local',preview:false},signal:abort.signal,assertAuthorized(){abort.signal.throwIfAborted();}};
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes:Buffer.alloc(17),size:17,name:'test.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 const store=(service as any).store,realFile=store.file.bind(store);let copied!:()=>void,release!:()=>void;
 const copying=new Promise<void>(r=>copied=r),gate=new Promise<void>(r=>release=r);
 store.file=async(...args:any[])=>{const handle=await realFile(...args);if(args[1]){const close=handle.close.bind(handle);handle.close=async()=>{await close();copied();await gate;};}return handle;};
 try{
  const opening=service.openDownload(context,{operation:'core.attachment',params:{id:randomUUID()},query:{}},randomUUID());void opening.catch(()=>{});
  await copying;abort.abort();release();await expect(opening).rejects.toThrow();expect(store.all()).toEqual([]);
 }finally{release?.();service.close();await rm(root,{recursive:true,force:true});}
});
