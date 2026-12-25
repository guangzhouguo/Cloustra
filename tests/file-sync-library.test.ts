import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {SyncHostLibrary} from '../src/server/file-sync-library';
import {SYNC_BLOCK_BYTES,type SyncManifest,type SyncBinding} from '../src/shared/file-sync';
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const clean:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const close of clean.splice(0).reverse())await close();});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'cloustra-sync-'));let library=new SyncHostLibrary(root);clean.push(async()=>{await library.close();await rm(root,{recursive:true,force:true});});return {get library(){return library;},restart:async()=>{await library.close();library=new SyncHostLibrary(root);}};}
const binding=(library:SyncHostLibrary,owner='device-a',mode:'backup'|'two-way'='two-way',rootId?:string)=>library.syncCreate(owner,{requestId:randomUUID(),deviceId:randomUUID(),name:owner,platform:'linux',source:'folder',mode,rootId});
function manifest(bytes:Buffer,previous?:{id:string;revision:number},path='报告.txt'):SyncManifest{return {requestId:randomUUID(),path,size:bytes.length,sha256:hash(bytes),blocks:Array.from({length:Math.ceil(bytes.length/SYNC_BLOCK_BYTES)},(_,i)=>hash(bytes.subarray(i*SYNC_BLOCK_BYTES,(i+1)*SYNC_BLOCK_BYTES))),...(previous?{fileId:previous.id,baseRevision:previous.revision}:{})};}
async function push(library:SyncHostLibrary,b:SyncBinding,bytes:Buffer,previous?:{id:string;revision:number},owner='device-a',path='报告.txt'){
 const intent=manifest(bytes,previous,path),prepared=await library.syncPrepare(owner,b.id,intent);for(const i of prepared.missing)await library.syncWriteBlock(owner,b.id,prepared.uploadId,i,bytes.subarray(i*SYNC_BLOCK_BYTES,(i+1)*SYNC_BLOCK_BYTES));const requestId=randomUUID();return {result:await library.syncCommit(owner,b.id,prepared.uploadId,requestId),intent,requestId,prepared};
}
it('reuses only unchanged blocks, resumes after restart and journals ordinary file operations',async()=>{
 const f=await fixture(),b=await binding(f.library),bytes=Buffer.concat([Buffer.alloc(SYNC_BLOCK_BYTES,1),Buffer.alloc(SYNC_BLOCK_BYTES,2)]),first=await push(f.library,b,bytes),changed=Buffer.concat([bytes.subarray(0,SYNC_BLOCK_BYTES),Buffer.alloc(SYNC_BLOCK_BYTES,3)]),intent=manifest(changed,first.result.file);
 const prepared=await f.library.syncPrepare('device-a',b.id,intent);expect(prepared.missing).toEqual([1]);expect(prepared.reusedBytes).toBe(SYNC_BLOCK_BYTES);
 await f.restart();expect((await f.library.syncPrepare('device-a',b.id,intent)).missing).toEqual([1]);await expect(f.library.syncWriteBlock('device-a',b.id,prepared.uploadId,1,Buffer.alloc(SYNC_BLOCK_BYTES,9))).rejects.toMatchObject({status:422});
 await f.library.syncWriteBlock('device-a',b.id,prepared.uploadId,1,changed.subarray(SYNC_BLOCK_BYTES));const request=randomUUID(),result=await f.library.syncCommit('device-a',b.id,prepared.uploadId,request);expect(result.file.id).toBe(first.result.file.id);
 const source=await f.library.source(result.file.id,result.file.revision);expect((await readFile(source.path!)).equals(changed)).toBe(true);await f.restart();expect(await f.library.syncCommit('device-a',b.id,prepared.uploadId,request)).toEqual(result);
 const before=await f.library.syncSnapshot('device-a',b.id);await f.library.action('device-a',{requestId:randomUUID(),action:'rename',id:result.file.id,revision:result.file.revision,name:'改名.txt'});const changes=await f.library.syncChanges('device-a',b.id,before.cursor);expect(changes.changed).toBe(true);expect(changes.snapshot?.files[0].path).toBe('改名.txt');
});
it('keeps backup deletions, enforces device ownership and invalidates uploads when modes change',async()=>{
 const f=await fixture(),b=await binding(f.library,'device-a','backup'),saved=await push(f.library,b,Buffer.from('备份正文'));
 expect(await f.library.syncRemove('device-a',b.id,{requestId:randomUUID(),fileId:saved.result.file.id,baseRevision:1})).toMatchObject({preserved:true});expect((await f.library.syncSnapshot('device-a',b.id)).files).toHaveLength(1);
 await expect(f.library.syncSnapshot('device-b',b.id)).rejects.toMatchObject({status:404});expect((await f.library.syncStatus('device-b')).bindings).toHaveLength(0);
 const pending=await f.library.syncPrepare('device-a',b.id,manifest(Buffer.from('later'),saved.result.file));await expect(f.library.syncUpdate('device-a',b.id,{requestId:randomUUID(),mode:'two-way'})).rejects.toBeTruthy();
 const updated=await f.library.syncUpdate('device-a',b.id,{requestId:randomUUID(),mode:'two-way',resetBaseline:true});expect(updated.generation).toBe(2);await expect(f.library.syncUploadStatus('device-a',b.id,pending.uploadId)).rejects.toMatchObject({status:409});
});
it('preserves concurrent edits as a conflict copy and keeps changed content on a stale delete',async()=>{
 const f=await fixture(),a=await binding(f.library),b=await binding(f.library,'device-b','two-way',a.rootId),first=await push(f.library,a,Buffer.from('初稿'));
 const editA=await push(f.library,a,Buffer.from('电脑 A 修改'),first.result.file),editB=await push(f.library,b,Buffer.from('电脑 B 修改'),first.result.file,'device-b');
 expect(editB.result.conflict).toBe(true);expect(editB.result.file.id).not.toBe(editA.result.file.id);expect((await f.library.syncSnapshot('device-a',a.id)).files.filter(x=>x.kind==='file')).toHaveLength(2);
 expect(await f.library.syncRemove('device-a',a.id,{requestId:randomUUID(),fileId:first.result.file.id,baseRevision:1})).toMatchObject({preserved:true,conflict:true});expect((await f.library.entry(first.result.file.id)).revision).toBe(2);
 await f.library.syncRemove('device-a',a.id,{requestId:randomUUID(),fileId:editA.result.file.id,baseRevision:editA.result.file.revision});expect((await f.library.list({view:'trash'})).items).toHaveLength(1);
});
it('applies configurable history and blocks traversal and writes while paused',async()=>{
 const f=await fixture(),b=await binding(f.library);await f.library.syncUpdate('device-a',b.id,{requestId:randomUUID(),history:{keepVersions:2,maxAgeDays:0,staggered:false}});
 let file=(await push(f.library,b,Buffer.from('one'))).result.file;file=(await push(f.library,b,Buffer.from('two'),file)).result.file;file=(await push(f.library,b,Buffer.from('three'),file)).result.file;expect((await f.library.history(file.id)).items).toHaveLength(2);
 await expect(f.library.syncPrepare('device-a',b.id,{...manifest(Buffer.from('bad')),path:'../secret.txt'})).rejects.toBeTruthy();
 await f.library.syncUpdate('device-a',b.id,{requestId:randomUUID(),paused:true});await expect(f.library.syncPrepare('device-a',b.id,manifest(Buffer.from('paused')))).rejects.toMatchObject({status:409});
});
it('requires both new authorization and the original device proof to recover a binding',async()=>{
 const f=await fixture(),deviceId=randomUUID(),deviceSecret=randomBytes(32).toString('base64url');
 const b=await f.library.syncCreate('old-session',{requestId:randomUUID(),deviceId,deviceSecret,name:'持久设备',platform:'linux',mode:'two-way'});await push(f.library,b,Buffer.from('仍然保留'),undefined,'old-session');
 await expect(f.library.syncRebind('new-session',b.id,{requestId:randomUUID(),deviceId,deviceSecret:randomBytes(32).toString('base64url')})).rejects.toMatchObject({status:403});
 const request={requestId:randomUUID(),deviceId,deviceSecret},recovered=await f.library.syncRecover('new-session',request);expect(recovered.id).toBe(b.id);expect(recovered.generation).toBe(2);expect(await f.library.syncRecover('new-session',request)).toEqual(recovered);
 await expect(f.library.syncSnapshot('old-session',b.id)).rejects.toMatchObject({status:404});expect((await f.library.syncSnapshot('new-session',b.id)).files.filter(f=>f.kind==='file')).toHaveLength(1);expect(JSON.stringify(await f.library.syncStatus('new-session'))).not.toContain(deviceSecret);
});

it('keeps mobile data exports as the same file with history and refuses two-way deletion',async()=>{
 const f=await fixture(),owner='device-a';
 const b=await f.library.syncCreate(owner,{requestId:randomUUID(),deviceId:randomUUID(),name:'手机通讯录',platform:'android',source:'app-backup',mode:'backup'});
 const first=(await push(f.library,b,Buffer.from('BEGIN:VCARD\r\nFN:张三\r\nEND:VCARD\r\n'),undefined,owner,'通讯录/contacts.vcf')).result.file;
 const changed=Buffer.from('BEGIN:VCARD\r\nFN:张三\r\nTEL:12345\r\nEND:VCARD\r\n');
 const next=(await push(f.library,b,changed,first,owner,'通讯录/contacts.vcf')).result.file;
 expect(next.id).toBe(first.id);expect(next.revision).toBeGreaterThan(first.revision);
 expect((await f.library.history(first.id)).items).toHaveLength(2);
 expect(await f.library.syncRemove(owner,b.id,{requestId:randomUUID(),fileId:next.id,baseRevision:next.revision})).toMatchObject({preserved:true});
 await expect(f.library.syncUpdate(owner,b.id,{requestId:randomUUID(),mode:'two-way',resetBaseline:true})).rejects.toBeTruthy();
 await f.restart();
 expect(await readFile((await f.library.source(next.id,next.revision)).path!)).toEqual(changed);
});

it('keeps a phone archive independently readable after ordinary backups change, history rotates and the archive is renamed',async()=>{
 const f=await fixture(),owner='device-a';
 const b=await f.library.syncCreate(owner,{requestId:randomUUID(),deviceId:randomUUID(),name:'相册',platform:'android',source:'photos',mode:'backup'});
 const original=randomBytes(SYNC_BLOCK_BYTES+17),digest=hash(original),path='云舱原图归档/'+digest;
 const regular=(await push(f.library,b,original,undefined,owner,'照片/42.jpg')).result.file;
 const archive=(await push(f.library,b,original,undefined,owner,path)).result.file;
 expect(archive.id).not.toBe(regular.id);
 expect((await push(f.library,b,original,undefined,owner,path)).result.file.id).toBe(archive.id);
 await f.library.syncUpdate(owner,b.id,{requestId:randomUUID(),history:{keepVersions:1,maxAgeDays:0,staggered:false}});
 await push(f.library,b,Buffer.from('edited'),regular,owner,regular.path);
 await f.library.action(owner,{requestId:randomUUID(),action:'rename',id:archive.id,revision:archive.revision,name:'原名变更.jpg'});
 await f.restart();
 const current=await f.library.entry(archive.id);
 expect(current.revision).toBeGreaterThan(archive.revision);
 const manifest=await f.library.syncManifest(owner,b.id,archive.id,current.revision);
 expect(manifest.sha256).toBe(digest);
 const bytes=await Promise.all(manifest.blocks.map(async(_,i)=>(await f.library.syncReadBlock(owner,b.id,archive.id,current.revision,i)).bytes));
 expect(hash(Buffer.concat(bytes))).toBe(digest);
 await f.library.action(owner,{requestId:randomUUID(),action:'trash',items:[{id:archive.id,revision:current.revision}]});
 await expect(f.library.entry(archive.id)).rejects.toMatchObject({status:404});
 await expect(f.library.syncManifest(owner,b.id,archive.id,current.revision)).rejects.toMatchObject({status:404});
});

it('restores an Android migration folder from the host library after the old phone is paused', async () => {
 const {library} = await fixture();
 const owner = 'old-android-session';
 const mkdir = async (name: string, parentId?: string) =>
  (await library.action(owner, {action:'mkdir', name, parentId, requestId:randomUUID()})).items[0];
 const root = await mkdir('手机换机备份');
 const group = await mkdir('账号 测试', root.id);
 const wechat = await mkdir('微信', group.id);
 const qq = await mkdir('QQ', group.id);
 const source = await mkdir('旧手机 · 下载', wechat.id);
 const old = await library.syncCreate(owner, {requestId:randomUUID(), deviceId:randomUUID(),
  name:source.name, rootId:source.id, platform:'android', mode:'backup', source:'app-backup'});
 const bytes = Buffer.concat([Buffer.alloc(SYNC_BLOCK_BYTES, 13), Buffer.from('换机校验')]);
 await push(library, old, bytes, undefined, owner, '附件/原名.bin');
 await library.syncUpdate(owner, old.id, {paused:true, requestId:randomUUID()});

 expect((await library.syncStatus('fresh-android-session')).bindings).toHaveLength(0);
 expect((await library.list({parentId:qq.id})).items).toHaveLength(0);
 const [folder] = (await library.list({parentId:source.id})).items;
 const [file] = (await library.list({parentId:folder.id})).items;
 expect([folder.name, file.name]).toEqual(['附件', '原名.bin']);
 const copy = await library.source(file.id, file.revision);
 expect(copy.expectedSha256).toBe(hash(bytes));
 expect(await readFile(copy.path!)).toEqual(bytes);
});
