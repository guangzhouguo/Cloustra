import {afterEach,expect,it,vi} from 'vitest';
import {DirectTransferStore} from '../src/server/direct-transfer-store.js';
import {mkdtemp,readFile,rm,writeFile,stat,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {DirectTransfers} from '../src/server/direct-transfers.js';
import {beginSetupRestart,desktopUpgradeBlocked} from '../src/server/desktop-updates.js';
import type {RemoteContext} from '../src/server/remote/types.js';
import type {UploadMetadata} from '../src/shared/remote/transfers.js';
import type {RemoteCall} from '../src/shared/remote/contracts.js';
const digest=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex');
const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false};
const context=(sessionId=principal.sessionId):RemoteContext=>({accessMode:'public',principal:{...principal,sessionId},csrfToken:'synthetic',signal:new AbortController().signal,assertAuthorized(){}});
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();vi.restoreAllMocks();});
function metadata(bytes:Uint8Array):UploadMetadata{return {id:randomUUID(),purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:randomUUID()}},name:'fixture.bin',mime:'application/octet-stream',size:bytes.length,sha256:digest(bytes)};}
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'direct-transfers-'));let now=1000,saves=0,receipt:any,lose=false;
 const options={dataDir:root,now:()=>now,finalize:async(_call:any,source:any)=>{saves++;const bytes=await readFile(source.path);await writeFile(join(root,'saved'),bytes);if(lose)throw Error('lost response');receipt={status:201,body:{id:'saved',privateText:'never persist this response'}};return receipt;},resolveFile:async()=>({name:'download.bin',mime:'application/octet-stream',size:1,bytes:Buffer.from('x')}),lookupReceipt:async()=>receipt};
 let transfers=new DirectTransfers(options);
 cleanup.push(async()=>{transfers.close();await rm(root,{recursive:true,force:true});});
 return {root,get transfers(){return transfers;},get saves(){return saves;},lose(){lose=true;},forget(){receipt=undefined;},advance(ms=3600001){now+=ms;},restart(){transfers.close();transfers=new DirectTransfers(options);}};
}
it('prevents setup restart while a socket upload saves and closes admission on existing transfers',async()=>{
 const root=await mkdtemp(join(tmpdir(),'transfer-restart-'));let saved=false,unblock!:()=>void;
 const transfers=new DirectTransfers({dataDir:root,assertAvailable:()=>{if(desktopUpgradeBlocked(root))throw Error('restart gate');},finalize:async()=>{saved=true;await new Promise<void>(resolve=>unblock=resolve);return {status:201,body:{id:'saved'}};},resolveFile:async()=>{throw Error('unused');},lookupReceipt:async()=>undefined});
 let release:(()=>void)|undefined;
 try{
  const bytes=Buffer.from('file'),meta=metadata(bytes),ctx=context();await transfers.createUpload(ctx,meta);await transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));
  const pending=transfers.completeUpload(ctx,meta.id);await expect.poll(()=>saved).toBe(true);
  expect(()=>beginSetupRestart(root,transfers.activeOperations)).toThrow(/任务/);expect(desktopUpgradeBlocked(root)).toBe(false);
  unblock();await pending;expect(transfers.activeOperations).toBe(0);
  release=beginSetupRestart(root,transfers.activeOperations);
  await expect(transfers.createUpload(ctx,metadata(bytes))).rejects.toThrow('restart gate');await expect(transfers.completeUpload(ctx,meta.id)).rejects.toThrow('restart gate');
 }finally{release?.();unblock?.();transfers.close();await rm(root,{recursive:true,force:true});}
});
it('acknowledges only exact durable blocks and resumes actual bytes after restart',async()=>{
 const f=await fixture(),bytes=Buffer.alloc(65536+77,37),meta=metadata(bytes),ctx=context();
 expect(await f.transfers.createUpload(ctx,meta)).toMatchObject({state:'uploading',confirmedBytes:0});
 await expect(f.transfers.writeChunk(ctx,meta.id,0,bytes.subarray(0,16384),digest(bytes.subarray(0,16384)))).rejects.toThrow();
 expect((await f.transfers.status(ctx,meta.id)).confirmedBytes).toBe(0);
 expect((await f.transfers.writeChunk(ctx,meta.id,0,bytes.subarray(0,65536),digest(bytes.subarray(0,65536)))).confirmedBytes).toBe(65536);
 f.restart();expect(f.transfers.hasUploadClaim(meta.purpose.query.uploadId)).toBe(true);expect((await f.transfers.status(ctx,meta.id)).confirmedBytes).toBe(65536);
 await expect(f.transfers.createUpload(context(randomUUID()),meta)).rejects.toThrow();
 await expect(f.transfers.createUpload(ctx,{...meta,purpose:{...meta.purpose,query:{uploadId:randomUUID()}}})).rejects.toThrow();
 await f.transfers.writeChunk(ctx,meta.id,1,bytes.subarray(65536),digest(bytes.subarray(65536)));
 expect((await f.transfers.completeUpload(ctx,meta.id)).status).toBe(201);
 expect(await readFile(join(f.root,'saved'))).toEqual(bytes);
 f.restart();expect((await f.transfers.completeUpload(ctx,meta.id)).status).toBe(201);expect(f.saves).toBe(1);
 const db=new DatabaseSync(join(f.root,'direct-transfers','transfers.sqlite'));const rows=JSON.stringify(db.prepare('SELECT * FROM transfers').all());db.close();expect(rows).not.toContain('privateText');expect(rows).not.toContain('never persist');
 expect((await stat(join(f.root,'direct-transfers'))).mode&0o077).toBe(0);
});
it('fences lost final results and missing original receipts across restart without another save',async()=>{
 const f=await fixture(),bytes=Buffer.from('exact'),meta=metadata(bytes),ctx=context();await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));f.lose();
 await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toThrow();f.restart();
 expect((await f.transfers.status(ctx,meta.id)).state).toBe('uncertain');await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toThrow();expect(f.saves).toBe(1);
});
it('does not infer replay permission from a lost completed receipt',async()=>{
 const f=await fixture(),bytes=Buffer.from('exact'),meta=metadata(bytes),ctx=context();await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,meta.id);f.forget();f.restart();
 expect((await f.transfers.status(ctx,meta.id)).state).toBe('uncertain');await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toThrow();expect(f.saves).toBe(1);
});
it('rejects another owner, purpose changes, malformed blocks, nonbinary purposes and route limits before acceptance',async()=>{
 const f=await fixture(),bytes=Buffer.from('exact'),meta=metadata(bytes),ctx=context();await f.transfers.createUpload(ctx,meta);
 for(const action of [()=>f.transfers.status(context(randomUUID()),meta.id),()=>f.transfers.writeChunk(context(randomUUID()),meta.id,0,bytes,digest(bytes)),()=>f.transfers.completeUpload(context(randomUUID()),meta.id),()=>f.transfers.release(context(randomUUID()),meta.id),()=>f.transfers.createUpload(ctx,{...meta,name:'changed'}),()=>f.transfers.writeChunk(ctx,meta.id,0,bytes,'0'.repeat(64)),()=>f.transfers.writeChunk(ctx,meta.id,1,bytes,digest(bytes))])await expect(action()).rejects.toThrow();
 for(const operation of ['core.sessions','core.uploadCodexImage','documents.upload','paint.upload'])await expect(f.transfers.createUpload(ctx,{...meta,id:randomUUID(),size:101*1024*1024,purpose:{...meta.purpose,operation}})).rejects.toThrow();
 await expect(f.transfers.createUpload({...ctx,principal:undefined},metadata(bytes))).rejects.toThrow();
});
it('checks final digest, expiry and cancellation and removes only owned files',async()=>{
 const f=await fixture(),bytes=Buffer.from('exact'),ctx=context(),meta={...metadata(bytes),sha256:'0'.repeat(64)};await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toThrow();expect(f.saves).toBe(0);
 const another=metadata(bytes);await f.transfers.createUpload(ctx,another);await writeFile(join(f.root,'keep'),'safe');f.advance();await expect(f.transfers.status(ctx,another.id)).rejects.toThrow();await f.transfers.prune();expect(await readFile(join(f.root,'keep'),'utf8')).toBe('safe');
 await expect(f.transfers.status(ctx,another.id)).rejects.toThrow();
});
it('rejects unsafe private staging directories',async()=>{
 const root=await mkdtemp(join(tmpdir(),'direct-unsafe-'));await symlink(root,join(root,'direct-transfers'));const service=new DirectTransfers({dataDir:root,finalize:async()=>({status:201,body:{}}),resolveFile:async()=>{throw Error();},lookupReceipt:async()=>undefined});
 try{await expect(service.createUpload(context(),metadata(Buffer.from('x')))).rejects.toThrow();}finally{service.close();await rm(root,{recursive:true,force:true});}
});
it('enforces exact nominal and stricter image admission limits before writing staging',async()=>{
 const f=await fixture(),base=metadata(Buffer.from('x')),ctx=context();
 const cases=[
  {purpose:base.purpose,mime:'application/octet-stream',max:100*1024*1024},
  {purpose:base.purpose,mime:'image/png',max:20*1024*1024},
  {purpose:{operation:'core.uploadCodexImage',params:{},query:{uploadId:randomUUID()}},mime:'image/png',max:20*1024*1024},
  {purpose:{operation:'documents.postCodexSessionsByThreadIdDocumentsUpload',params:{threadId:randomUUID()},query:{},requestId:randomUUID()},mime:'application/octet-stream',max:50*1024*1024},
  {purpose:{operation:'paint.postPaintLibraryUpload',params:{},query:{},requestId:randomUUID()},mime:'application/octet-stream',max:50*1024*1024},
 ];
 for(const c of cases){const meta={...base,id:randomUUID(),purpose:c.purpose,mime:c.mime,size:c.max};await expect(f.transfers.createUpload(ctx,{...meta,size:c.max+1})).rejects.toThrow();await f.transfers.createUpload(ctx,meta);await f.transfers.release(ctx,meta.id);}
});
it('reserves 4GiB shared staging quota before any file allocation',async()=>{
 const f=await fixture(),ctx=context();const ids:string[]=[];
 for(let i=0;i<40;i++){const meta={...metadata(Buffer.from('x')),size:100*1024*1024};await f.transfers.createUpload(ctx,meta);ids.push(meta.id);}
 const last={...metadata(Buffer.from('x')),size:96*1024*1024};await f.transfers.createUpload(ctx,last);
 const rejected=metadata(Buffer.from('x'));await expect(f.transfers.createUpload(ctx,rejected)).rejects.toMatchObject({code:'DIRECT_STAGING_CAPACITY'});await expect(stat(join(f.root,'direct-transfers',rejected.id))).rejects.toMatchObject({code:'ENOENT'});
 expect((await stat(join(f.root,'direct-transfers',ids[0],'data'))).size).toBe(0);
 await f.transfers.release(ctx,last.id);expect((await f.transfers.createUpload(ctx,rejected)).confirmedBytes).toBe(0);
});
it('does not advance durable confirmation on disk failure or revoked/cancelled context',async()=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('exact'),meta=metadata(bytes);await f.transfers.createUpload(ctx,meta);
 await rm(join(f.root,'direct-transfers',meta.id,'data'));await expect(f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes))).rejects.toThrow();expect((await f.transfers.status(ctx,meta.id)).confirmedBytes).toBe(0);
 const abort=new AbortController();abort.abort();await expect(f.transfers.status({...ctx,signal:abort.signal},meta.id)).rejects.toThrow();await expect(f.transfers.status({...ctx,assertAuthorized(){throw Error('revoked');}},meta.id)).rejects.toThrow('revoked');
});
it('reconciles a receipt committed before an uncertain finalizer response without pinning the error as the result',async()=>{
 const root=await mkdtemp(join(tmpdir(),'direct-late-receipt-'));let receipt:any,saves=0;
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({name:'download.bin',mime:'application/octet-stream',size:1,bytes:Buffer.from('x')}),lookupReceipt:async()=>receipt,finalize:async()=>{saves++;receipt={status:201,body:{id:'committed'}};return {status:503,body:{error:'response lost'}};}});
 cleanup.push(async()=>{service.close();await rm(root,{recursive:true,force:true});});const bytes=Buffer.from('x'),meta=metadata(bytes);await service.createUpload(context(),meta);await service.writeChunk(context(),meta.id,0,bytes,digest(bytes));await service.completeUpload(context(),meta.id);
 expect((await service.status(context(),meta.id)).result).toEqual(receipt);expect(saves).toBe(1);
});
it('rejects a dangling database symlink without creating anything outside staging',async()=>{
 const root=await mkdtemp(join(tmpdir(),'direct-db-symlink-'));const {mkdir}=await import('node:fs/promises');await mkdir(join(root,'direct-transfers'),{mode:0o700});await symlink(join(root,'outside'),join(root,'direct-transfers','transfers.sqlite'));
 const service=new DirectTransfers({dataDir:root,finalize:async()=>({status:201,body:{}}),resolveFile:async()=>{throw Error();},lookupReceipt:async()=>undefined});cleanup.push(async()=>{service.close();await rm(root,{recursive:true,force:true});});
 await expect(service.createUpload(context(),metadata(Buffer.from('x')))).rejects.toThrow();await expect(stat(join(root,'outside'))).rejects.toMatchObject({code:'ENOENT'});
});
it('uses real M and paint staged finalizers and the shared ledger to recover one saved version',async()=>{
 const [{UwDocuments},{createDocumentHandlers},{createPaintHandlers},{createDomainUploadFinalizer,createStagedUploadFinalizer,executableHandlers},{RemoteReceipts},{createReceiptResultReader},{createRemoteDispatcher},{default:sharp},{resolve}]=await Promise.all([
  import('../src/server/uw/documents.js'),import('../src/server/remote/documents.js'),import('../src/server/remote/paint.js'),import('../src/server/remote/domain.js'),import('../src/server/remote/receipts.js'),import('../src/server/remote/receipt-results.js'),import('../src/server/remote/dispatcher.js'),import('sharp'),import('node:path')]);
 const root=await mkdtemp(join(tmpdir(),'direct-real-domains-')),documents=new UwDocuments({directory:join(root,'documents'),python:resolve('.local/pdf-editor-venv/bin/python')}),threadId=randomUUID();
 const handlers={...createDocumentHandlers({documents}),...createPaintHandlers({dataDir:root,projectRoot:resolve('.'),home:root,documents})};
 const receipts=new RemoteReceipts(join(root,'receipts','state.sqlite'),{resultReader:createReceiptResultReader({dataDir:root,projectRoot:resolve('.'),paintHome:root,uwDocuments:documents})});
 const execute=createRemoteDispatcher(executableHandlers(handlers),receipts),options={dataDir:root,finalize:createStagedUploadFinalizer(createDomainUploadFinalizer(handlers,receipts)),resolveFile:async(call:any,context:RemoteContext)=>{const result=await execute(call,context);if(result.kind!=='file')throw Error('file required');return result.file;},lookupReceipt:async(call:any,context:RemoteContext,content:{size:number;sha256:string})=>{const result=await receipts.lookupUpload(context.principal!,call,content);return result.kind==='json'&&result.status<400?{status:result.status,body:result.body}:undefined;}};
 let service=new DirectTransfers(options);cleanup.push(async()=>{service.close();receipts.close();await rm(root,{recursive:true,force:true});});
 const bytes=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer();
 const documentPurpose:RemoteCall={operation:'documents.postCodexSessionsByThreadIdDocumentsUpload',params:{threadId},query:{},requestId:randomUUID()};
 const cases=[
  {purpose:documentPurpose,name:'version.png',mime:'image/png',bytes},
  ...['empty.txt','empty.md'].map(name=>({purpose:{...documentPurpose,requestId:randomUUID()},name,mime:'application/octet-stream',bytes:Buffer.alloc(0)})),
  {purpose:{operation:'paint.postPaintLibraryUpload',params:{},query:{},requestId:randomUUID()},name:'version.png',mime:'image/png',bytes},
 ];
 for(const {purpose,name,mime,bytes:content} of cases){
  const meta={...metadata(content),purpose,name,mime};await service.createUpload(context(),meta);if(content.length)await service.writeChunk(context(),meta.id,0,content,digest(content));const first=await service.completeUpload(context(),meta.id);expect(first.status).toBeLessThan(400);
  service.close();service=new DirectTransfers(options);expect(await service.completeUpload(context(),meta.id)).toEqual(first);
 }
 expect((await documents.list(threadId)).items).toHaveLength(3);const paint=await execute({operation:'paint.getPaintLibrary',params:{},query:{}},context());expect(paint).toMatchObject({kind:'json',status:200});expect((paint as any).body.items).toHaveLength(1);
});

it('validates synthesized purpose metadata and rejects changed blocks after completion',async()=>{
 const f=await fixture(),bytes=Buffer.from('exact'),meta=metadata(bytes),ctx=context();
 await expect(f.transfers.createUpload(ctx,{...meta,mime:'application/'+ 'x'.repeat(100)})).rejects.toThrow();
 await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,meta.id);
 const wrong=Buffer.from('other');await expect(f.transfers.writeChunk(ctx,meta.id,0,wrong,digest(wrong))).rejects.toThrow();
 await expect(f.transfers.writeChunk(ctx,meta.id,9,bytes,digest(bytes))).rejects.toThrow();
});

it.each(['write','complete'] as const)('reevaluates a later upload after paused cleanup and a fresh %s',async transition=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('new durable bytes'),a=metadata(bytes),b=metadata(bytes);
 await f.transfers.createUpload(ctx,a);f.advance(100);await f.transfers.createUpload(ctx,b);
 if(transition==='complete')await f.transfers.writeChunk(ctx,b.id,0,bytes,digest(bytes));
 f.advance(3599901);let entered!:()=>void,release!:()=>void;const paused=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r),remove=DirectTransferStore.prototype.remove;
 vi.spyOn(DirectTransferStore.prototype,'remove').mockImplementation(async function(this:DirectTransferStore,id){if(id===a.id){entered();await gate;}return remove.call(this,id);});
 const sweep=f.transfers.prune();await paused;
 try{
  if(transition==='write')expect((await f.transfers.writeChunk(ctx,b.id,0,bytes,digest(bytes))).confirmedBytes).toBe(bytes.length);
  else expect((await f.transfers.completeUpload(ctx,b.id)).status).toBe(201);
  f.advance(100);
 }finally{release();await sweep;}
 expect((await f.transfers.status(ctx,b.id)).confirmedBytes).toBe(bytes.length);
 if(transition==='write')expect(await readFile(join(f.root,'direct-transfers',b.id,'data'))).toEqual(bytes);
 else{expect((await f.transfers.completeUpload(ctx,b.id)).status).toBe(201);expect(f.saves).toBe(1);expect(f.transfers.hasUploadClaim(b.purpose.query.uploadId)).toBe(true);}
});
it('retires completed records seven days after first confirmation even when polled and restarted',async()=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('saved'),meta=metadata(bytes);await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,meta.id);
 f.advance(7*86400000-1);expect((await f.transfers.status(ctx,meta.id)).state).toBe('complete');await f.transfers.prune();expect(f.transfers.hasUploadClaim(meta.purpose.query.uploadId)).toBe(true);
 f.restart();f.advance(1);await f.transfers.prune();await expect(f.transfers.status(ctx,meta.id)).rejects.toMatchObject({code:'DIRECT_TRANSFER_NOT_FOUND'});await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toMatchObject({code:'DIRECT_TRANSFER_NOT_FOUND'});expect(f.saves).toBe(1);expect(f.transfers.hasUploadClaim(meta.purpose.query.uploadId)).toBe(false);
});
it('reclaims expired completed capacity while preserving active, finalizing and uncertain fences without replay',async()=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('saved'),done=metadata(bytes),uncertain=metadata(bytes),active=metadata(bytes);
 await f.transfers.createUpload(ctx,done);await f.transfers.writeChunk(ctx,done.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,done.id);
 await f.transfers.createUpload(ctx,uncertain);await f.transfers.writeChunk(ctx,uncertain.id,0,bytes,digest(bytes));f.lose();await expect(f.transfers.completeUpload(ctx,uncertain.id)).rejects.toThrow();f.forget();await f.transfers.createUpload(ctx,active);
 const db=new DatabaseSync(join(f.root,'direct-transfers','transfers.sqlite'));try{
  const original=db.prepare('SELECT * FROM transfers WHERE id=?').get(done.id)!,columns=Object.keys(original),insert=db.prepare(`INSERT INTO transfers(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`),pending=randomUUID();
  db.exec('BEGIN');for(let i=0;i<9997;i++){const row:Record<string,string|number|null>={...original as Record<string,string|number|null>,id:i===0?pending:randomUUID(),businessId:null,state:i===0?'finalizing':'complete'};insert.run(...columns.map(key=>row[key] as string|number|null));}db.exec('COMMIT');
  expect(db.prepare('SELECT count(*) AS count FROM transfers').get()?.count).toBe(10000);
  f.advance(7*86400000-1);db.prepare('UPDATE transfers SET updatedAt=? WHERE id=?').run(1000+7*86400000-1,active.id);await f.transfers.prune();
  await expect(f.transfers.createUpload(ctx,metadata(bytes))).rejects.toMatchObject({code:'DIRECT_STAGING_CAPACITY'});const extraDownload=await f.transfers.openDownload(ctx,{operation:'core.attachment',params:{id:randomUUID()},query:{}});expect(extraDownload.size).toBe(1);await f.transfers.releaseDownload(ctx,extraDownload.id);
  f.advance(1);await f.transfers.prune();
  expect(db.prepare('SELECT count(*) AS count FROM transfers').get()?.count).toBe(3);expect(db.prepare('SELECT state FROM transfers WHERE id=?').get(pending)?.state).toBe('finalizing');expect((await f.transfers.status(ctx,active.id)).state).toBe('uploading');
  expect((await f.transfers.status(ctx,uncertain.id)).state).toBe('uncertain');await expect(f.transfers.completeUpload(ctx,uncertain.id)).rejects.toMatchObject({code:'DIRECT_FINALIZATION_UNCERTAIN'});await expect(f.transfers.completeUpload(ctx,done.id)).rejects.toMatchObject({code:'DIRECT_TRANSFER_NOT_FOUND'});expect(f.saves).toBe(2);
  expect((await f.transfers.createUpload(ctx,metadata(bytes))).state).toBe('uploading');expect((await f.transfers.openDownload(ctx,{operation:'core.attachment',params:{id:randomUUID()},query:{}})).size).toBe(1);
 }finally{db.close();}
},30000);

it('migrates old completed rows once and protects a lost receipt even after its original completion expiry',async()=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('saved'),meta=metadata(bytes);await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,meta.id);
 const path=join(f.root,'direct-transfers','transfers.sqlite'),old=new DatabaseSync(path);old.exec('ALTER TABLE transfers DROP COLUMN completedAt');old.close();f.restart();
 const db=new DatabaseSync(path);try{expect((await f.transfers.status(ctx,meta.id)).state).toBe('complete');expect(db.prepare('SELECT completedAt FROM transfers WHERE id=?').get(meta.id)?.completedAt).toBe(1000);
  f.advance(100);expect((await f.transfers.status(ctx,meta.id)).state).toBe('complete');expect(db.prepare('SELECT completedAt FROM transfers WHERE id=?').get(meta.id)?.completedAt).toBe(1000);
  f.forget();expect((await f.transfers.status(ctx,meta.id)).state).toBe('uncertain');f.advance(7*86400000);await f.transfers.prune();
  expect((await f.transfers.status(ctx,meta.id)).state).toBe('uncertain');await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toMatchObject({code:'DIRECT_FINALIZATION_UNCERTAIN'});expect(f.saves).toBe(1);
 }finally{db.close();}
});
it('does not let post-retention polling turn an expired completed receipt into an immortal uncertain fence',async()=>{
 const f=await fixture(),ctx=context(),bytes=Buffer.from('saved'),meta=metadata(bytes);await f.transfers.createUpload(ctx,meta);await f.transfers.writeChunk(ctx,meta.id,0,bytes,digest(bytes));await f.transfers.completeUpload(ctx,meta.id);
 f.advance(7*86400000);f.forget();await expect(f.transfers.status(ctx,meta.id)).rejects.toMatchObject({code:'DIRECT_TRANSFER_EXPIRED'});await expect(f.transfers.completeUpload(ctx,meta.id)).rejects.toMatchObject({code:'DIRECT_TRANSFER_EXPIRED'});
 await f.transfers.prune();expect(f.transfers.hasUploadClaim(meta.purpose.query.uploadId)).toBe(false);expect(f.saves).toBe(1);
});
it('persists MiB upload ranges atomically with legacy block hashes and resumes after restart',async()=>{
 const f=await fixture(),bytes=Buffer.alloc(2*1048576+79,37),meta=metadata(bytes),ctx=context();await f.transfers.createUpload(ctx,meta);
 const first=bytes.subarray(0,1048576);await expect(f.transfers.writeRange(ctx,meta.id,0,first,digest(first))).resolves.toMatchObject({confirmedBytes:1048576});
 f.restart();expect(await f.transfers.status(ctx,meta.id)).toMatchObject({confirmedBytes:1048576});
 await expect(f.transfers.writeChunk(ctx,meta.id,3,bytes.subarray(3*65536,4*65536),digest(bytes.subarray(3*65536,4*65536)))).resolves.toMatchObject({confirmedBytes:1048576});
 await expect(f.transfers.writeRange(context(randomUUID()),meta.id,16,first,digest(first))).rejects.toMatchObject({status:403});
 await expect(f.transfers.writeRange(ctx,meta.id,16,first,'0'.repeat(64))).rejects.toThrow();
 await expect(f.transfers.writeRange(ctx,meta.id,17,first,digest(first))).rejects.toThrow();
 await expect(f.transfers.writeRange(ctx,meta.id,0,first,digest(first))).resolves.toMatchObject({confirmedBytes:1048576});
 await f.transfers.writeRange(ctx,meta.id,16,bytes.subarray(1048576,2097152),digest(bytes.subarray(1048576,2097152)));
 await f.transfers.writeRange(ctx,meta.id,32,bytes.subarray(2097152),digest(bytes.subarray(2097152)));
 await f.transfers.completeUpload(ctx,meta.id);expect((await readFile(join(f.root,'saved'))).equals(bytes)).toBe(true);expect(f.saves).toBe(1);
});
