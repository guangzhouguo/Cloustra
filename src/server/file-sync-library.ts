import {secureDirectory,privatePath} from '../shared/private-files.mjs';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,lstat,rm} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {HostLibrary} from './host-library.js';
import {describeSourceFile,openSourceFile} from './remote/source-file.js';
import {createSyncBinding,changeSyncBinding,syncFileManifest,syncDelete,syncDeviceRebind,SYNC_BLOCK_BYTES,SYNC_FILE_LIMIT,SYNC_PROTOCOL,type SyncBinding,type SyncManifest,type SyncFile,type SyncSnapshot,type SyncPrepared,type SyncCommit,type SyncHistory,type SyncConflict} from '../shared/file-sync.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
type Check=()=>void;
type Upload={id:string;owner:string;binding_id:string;intent:string;generation:number;received:string;updated_at:number;result:string|null};
type BindingRow={id:string;owner:string;data:string};

/** One authoritative library, shared by all platform adapters. File operations
 * and the journal live in the same SQLite transaction, including old APIs. */
export class SyncHostLibrary extends HostLibrary {
 private migrated=false;
 private syncLocks=new Map<string,Promise<unknown>>();
 protected override async ready(){
  await super.ready();
  if(this.migrated)return;
  const staging=join(this.directory,'sync-staging');secureDirectory(staging);
  const info=await lstat(staging);if(!info.isDirectory()||!privatePath(staging,info))throw fail(503,'同步暂存目录权限无效。');
  this.db.exec(`
   CREATE TABLE IF NOT EXISTS sync_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,file_id TEXT NOT NULL);
   CREATE TRIGGER IF NOT EXISTS library_sync_insert AFTER INSERT ON entries BEGIN INSERT INTO sync_changes(file_id) VALUES(new.id); END;
   CREATE TRIGGER IF NOT EXISTS library_sync_update AFTER UPDATE ON entries BEGIN INSERT INTO sync_changes(file_id) VALUES(new.id); END;
   CREATE TABLE IF NOT EXISTS sync_bindings(id TEXT PRIMARY KEY,owner TEXT NOT NULL,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sync_device_keys(binding_id TEXT PRIMARY KEY,hash TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sync_seen(binding_id TEXT NOT NULL,file_id TEXT NOT NULL,PRIMARY KEY(binding_id,file_id));
   CREATE TABLE IF NOT EXISTS sync_policies(root_id TEXT PRIMARY KEY,data TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS sync_uploads(id TEXT PRIMARY KEY,owner TEXT NOT NULL,binding_id TEXT NOT NULL,intent TEXT NOT NULL,generation INTEGER NOT NULL,received TEXT NOT NULL,updated_at INTEGER NOT NULL,result TEXT);
   CREATE TABLE IF NOT EXISTS sync_conflicts(id TEXT PRIMARY KEY,binding_id TEXT NOT NULL,file_id TEXT NOT NULL,copy_id TEXT,kind TEXT NOT NULL,created_at TEXT NOT NULL,resolved_at TEXT);
  `);this.migrated=true;
 }
 private async serial<T>(key:string,work:()=>Promise<T>){
  const prior=this.syncLocks.get(key)??Promise.resolve(),task=prior.catch(()=>{}).then(work);this.syncLocks.set(key,task);
  try{return await task;}finally{if(this.syncLocks.get(key)===task)this.syncLocks.delete(key);}
 }
 override async close(){await Promise.allSettled([...this.syncLocks.values()]);await super.close();}
 private binding(owner:string,id:string,active=false,admin=false):SyncBinding{
  const row=this.db.prepare('SELECT * FROM sync_bindings WHERE id=?').get(id) as BindingRow|undefined;
  if(!row||(!admin&&row.owner!==owner))throw fail(404,'同步来源不存在或不属于当前设备。');
  const binding=JSON.parse(row.data) as SyncBinding;
  if(active&&binding.paused)throw fail(409,'此同步来源已暂停。');
  const root=this.row(binding.rootId);if(root.kind!=='folder')throw fail(409,'同步目标文件夹已不可用。');
  const policy=this.db.prepare('SELECT data FROM sync_policies WHERE root_id=?').get(root.id);
  if(policy)binding.history=JSON.parse(String(policy.data));
  return binding;
 }
 private saveBinding(binding:SyncBinding){this.db.prepare('UPDATE sync_bindings SET data=? WHERE id=?').run(JSON.stringify(binding),binding.id);}
 private cursor(){return Number(this.db.prepare('SELECT COALESCE(max(seq),0) AS n FROM sync_changes').get()!.n);}
 private pathOf(root:string,id:string){
  const parts:string[]=[];let row=this.row(id,true);
  for(let n=0;n<33;n++){
   if(row.id===root)return parts.reverse().join('/');parts.push(row.name);
   if(!row.parent_id)break;row=this.row(row.parent_id,true);
  }
  throw fail(403,'文件不属于此同步目标。');
 }
 private file(root:string,id:string):SyncFile{
  const row=this.row(id);return {id:row.id,path:this.pathOf(root,id),revision:row.revision,sha256:row.digest??'',size:row.size,kind:row.kind};
 }
 async syncStatus(owner:string,admin=false){
  await this.ready();
  const bindings=(this.db.prepare(admin?'SELECT * FROM sync_bindings':'SELECT * FROM sync_bindings WHERE owner=?').all(...(admin?[]:[owner])) as BindingRow[]).map(row=>{
   const value=JSON.parse(row.data) as SyncBinding;const policy=this.db.prepare('SELECT data FROM sync_policies WHERE root_id=?').get(value.rootId);return {...value,...(policy?{history:JSON.parse(String(policy.data))}:{})};
  });
  const allowed=new Set(bindings.map(b=>b.id));
  const conflicts=(this.db.prepare('SELECT id,binding_id AS bindingId,file_id AS fileId,copy_id AS copyId,kind,created_at AS createdAt,resolved_at AS resolvedAt FROM sync_conflicts WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 1000').all() as unknown as SyncConflict[]).filter(c=>allowed.has(c.bindingId));
  return {protocol:SYNC_PROTOCOL,blockBytes:SYNC_BLOCK_BYTES,fileLimit:SYNC_FILE_LIMIT,bindings,conflicts};
 }
 async syncCreate(owner:string,input:unknown,check:Check=()=>{}){
  const value=createSyncBinding.parse(input);
  return this.mutation(owner,value.requestId,{sync:'create',...value},async()=>()=>{
   const root=value.rootId?this.parent(value.rootId)!:this.create(null,this.unique(null,value.name),'folder').id;
   const existing=this.db.prepare('SELECT data FROM sync_bindings').all().map(r=>JSON.parse(String(r.data)) as SyncBinding);
   if(existing.some(b=>b.rootId===root&&(b.mode==='backup'||value.mode==='backup')))throw fail(409,'单向备份需要独立目标文件夹，避免不同来源覆盖。');
   const binding:SyncBinding={id:randomUUID(),deviceId:value.deviceId,name:value.name,platform:value.platform,source:value.source,mode:value.mode,rootId:root,paused:false,generation:1,cursor:0,lastSyncAt:null,history:value.history};
   this.db.prepare('INSERT INTO sync_bindings VALUES(?,?,?)').run(binding.id,owner,JSON.stringify(binding));
   if(value.deviceSecret)this.db.prepare('INSERT INTO sync_device_keys VALUES(?,?)').run(binding.id,hash(value.deviceSecret));
   this.db.prepare('INSERT OR IGNORE INTO sync_policies VALUES(?,?)').run(root,JSON.stringify(value.history));return this.binding(owner,binding.id);
  },check);
 }
 async syncRecover(owner:string,input:unknown,check:Check=()=>{}){
  const value=syncDeviceRebind.parse(input);await this.ready();check();const candidates=this.db.prepare('SELECT b.id,b.data FROM sync_bindings b JOIN sync_device_keys k ON k.binding_id=b.id WHERE k.hash=?').all(hash(value.deviceSecret)).filter(row=>(JSON.parse(String(row.data)) as SyncBinding).deviceId===value.deviceId);
  if(candidates.length!==1)throw fail(candidates.length?409:404,'未能唯一找到此设备的原同步来源。');return this.syncRebind(owner,String(candidates[0].id),value,check);
 }
 async syncRebind(owner:string,id:string,input:unknown,check:Check=()=>{}){
  const value=syncDeviceRebind.parse(input);
  return this.mutation(owner,value.requestId,{sync:'rebind',id,deviceId:value.deviceId,proof:hash(value.deviceSecret)},async()=>()=>{
   const row=this.db.prepare('SELECT * FROM sync_bindings WHERE id=?').get(id) as BindingRow|undefined;if(!row)throw fail(404,'原同步来源不存在。');
   const binding=JSON.parse(row.data) as SyncBinding,key=this.db.prepare('SELECT hash FROM sync_device_keys WHERE binding_id=?').get(id);
   if(binding.deviceId!==value.deviceId||(!key&&row.owner!==owner)||key&&!timingSafeEqual(Buffer.from(String(key.hash),'hex'),Buffer.from(hash(value.deviceSecret),'hex')))throw fail(403,'设备证明不符，未接管原同步来源。');
   if(!key)this.db.prepare('INSERT INTO sync_device_keys VALUES(?,?)').run(id,hash(value.deviceSecret));
   binding.generation++;binding.cursor=0;binding.lastSyncAt=null;binding.paused=false;
   this.db.prepare('UPDATE sync_bindings SET owner=?,data=? WHERE id=?').run(owner,JSON.stringify(binding),id);this.db.prepare('UPDATE sync_uploads SET updated_at=0 WHERE binding_id=? AND result IS NULL').run(id);return binding;
  },check);
 }
 async syncUpdate(owner:string,id:string,input:unknown,check:Check=()=>{},admin=false){
  const value=changeSyncBinding.parse(input);
  return this.mutation(owner,value.requestId,{sync:'update',id,...value},async()=>()=>{
   const binding=this.binding(owner,id,false,admin);
   if(value.mode&&value.mode!==binding.mode){
    if(binding.source!=='folder')throw fail(400,'相册和应用备份不能切换为双向同步。');
    const peers=this.db.prepare('SELECT data FROM sync_bindings WHERE id<>?').all(id).map(r=>JSON.parse(String(r.data)) as SyncBinding);
    if(peers.some(b=>b.rootId===binding.rootId&&(b.mode==='backup'||value.mode==='backup')))throw fail(409,'此目标存在其他同步来源，不能改为备份区。');
    binding.mode=value.mode;binding.generation++;binding.cursor=0;
   }
   if(value.paused!==undefined)binding.paused=value.paused;
   if(value.history){binding.history=value.history;this.db.prepare('INSERT OR REPLACE INTO sync_policies VALUES(?,?)').run(binding.rootId,JSON.stringify(value.history));}
   this.saveBinding(binding);return binding;
  },check);
 }
 async syncBindingState(owner:string,id:string){await this.ready();const binding=this.binding(owner,id,true);return {protocol:SYNC_PROTOCOL,generation:binding.generation,mode:binding.mode,cursor:this.cursor(),rootId:binding.rootId};}
 async syncSnapshot(owner:string,id:string):Promise<SyncSnapshot>{
  await this.ready();const binding=this.binding(owner,id,true);this.db.exec('BEGIN');
  try{
   const rows=this.db.prepare(`WITH RECURSIVE tree(id) AS (SELECT id FROM entries WHERE parent_id=? AND trashed_at IS NULL UNION ALL SELECT e.id FROM entries e JOIN tree t ON e.parent_id=t.id WHERE e.trashed_at IS NULL) SELECT id FROM tree LIMIT 10001`).all(binding.rootId);
   if(rows.length>10000)throw fail(413,'此来源超过首版 10000 项核对上限，请拆分同步来源。');
   const files=rows.map(r=>this.file(binding.rootId,String(r.id))),present=new Set(files.map(f=>f.id));
   for(const file of files)this.db.prepare('INSERT OR IGNORE INTO sync_seen VALUES(?,?)').run(id,file.id);
   const removedIds=this.db.prepare('SELECT s.file_id FROM sync_seen s JOIN entries e ON e.id=s.file_id WHERE s.binding_id=?').all(id).map(r=>String(r.file_id)).filter(fileId=>!present.has(fileId));
   const result:SyncSnapshot={protocol:1,cursor:this.cursor(),generation:binding.generation,mode:binding.mode,files,removedIds,complete:true};this.db.exec('COMMIT');return result;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 async syncChanges(owner:string,id:string,after:number){
  await this.ready();const binding=this.binding(owner,id,true),cursor=this.cursor();
  // A bounded complete snapshot accompanies a changed cursor. Clients never
  // infer a deletion from a partial page or an unavailable source.
  return after===cursor?{cursor,changed:false,generation:binding.generation,mode:binding.mode}:{cursor,changed:true,generation:binding.generation,mode:binding.mode,snapshot:await this.syncSnapshot(owner,id)};
 }
 async syncAck(owner:string,id:string,cursor:number,generation:number){
  await this.ready();const binding=this.binding(owner,id,true);
  if(generation!==binding.generation||cursor>this.cursor()||cursor<binding.cursor)throw fail(409,'同步基线已改变，请重新核对。');
  binding.cursor=cursor;binding.lastSyncAt=new Date().toISOString();this.saveBinding(binding);return {accepted:true};
 }
 protected override pruneVersions(id:string){
  if(!this.migrated)return super.pruneVersions(id);
  let row=this.row(id),policy:SyncHistory|undefined;
  for(let n=0;n<33;n++){
   const value=this.db.prepare('SELECT data FROM sync_policies WHERE root_id=?').get(row.id);if(value){policy=JSON.parse(String(value.data));break;}
   if(!row.parent_id)break;row=this.row(row.parent_id);
  }
  if(!policy)return super.pruneVersions(id);
  const versions=this.db.prepare('SELECT id,digest,created_at FROM versions WHERE file_id=? ORDER BY revision DESC').all(id),buckets=new Set<string>();let kept=0;
  for(let i=0;i<versions.length;i++){
   const version=versions[i],age=(Date.now()-Date.parse(String(version.created_at)))/86400000;
   const bucket=age<1?'minute:'+Math.floor(Date.parse(String(version.created_at))/60000):age<30?'day:'+String(version.created_at).slice(0,10):'week:'+Math.floor(Date.parse(String(version.created_at))/(7*86400000));
   const keep=i===0||kept<policy.keepVersions&&(!policy.maxAgeDays||age<=policy.maxAgeDays)&&(!policy.staggered||!buckets.has(bucket));
   if(keep){kept++;buckets.add(bucket);}else{this.garbage.add(String(version.digest));this.db.prepare('DELETE FROM versions WHERE id=?').run(version.id);}
  }
 }
 private upload(owner:string,bindingId:string,id:string){
  const binding=this.binding(owner,bindingId,true),row=this.db.prepare('SELECT * FROM sync_uploads WHERE id=?').get(id) as Upload|undefined;
  if(!row||row.owner!==owner||row.binding_id!==bindingId)throw fail(404,'同步传输不存在。');
  if(row.generation!==binding.generation)throw fail(409,'同步模式已改变，请重新核对来源。');
  if(!row.result&&Date.now()-row.updated_at>86400000)throw fail(410,'同步传输已过期，请重新准备。');return {binding,row,intent:JSON.parse(row.intent) as SyncManifest};
 }
 private stage(id:string){return join(this.directory,'sync-staging',id);}
 private progress(row:Upload,intent:SyncManifest):SyncPrepared&{result?:SyncCommit}{
  const received=JSON.parse(row.received) as boolean[];return {uploadId:row.id,missing:intent.blocks.map((_,i)=>i).filter(i=>!received[i]),reusedBytes:received.reduce((sum,yes,i)=>sum+(yes?Math.min(SYNC_BLOCK_BYTES,intent.size-i*SYNC_BLOCK_BYTES):0),0),blockBytes:SYNC_BLOCK_BYTES,...(row.result?{result:JSON.parse(row.result)}:{})};
 }
 async syncUploadStatus(owner:string,bindingId:string,id:string){await this.ready();const {row,intent}=this.upload(owner,bindingId,id);return this.progress(row,intent);}
 async syncPrepare(owner:string,bindingId:string,input:unknown,check:Check=()=>{}){
  const intent=syncFileManifest.parse(input);
  return this.serial(intent.requestId,async()=>{
   await this.ready();await this.syncPrune();check();const binding=this.binding(owner,bindingId,true),old=this.db.prepare('SELECT * FROM sync_uploads WHERE id=?').get(intent.requestId) as Upload|undefined;
   if(old){const existing=this.upload(owner,bindingId,old.id);if(old.intent!==JSON.stringify(intent))throw fail(409,'传输编号已用于其他内容。');if(!old.result){const file=await open(this.stage(old.id),constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);try{const info=await file.stat();if(info.size!==intent.size){await file.truncate(intent.size);old.received=JSON.stringify(intent.blocks.map(()=>false));this.db.prepare('UPDATE sync_uploads SET received=? WHERE id=?').run(old.received,old.id);}}finally{await file.close();}}return this.progress(old,intent);}
   const reserved=this.db.prepare('SELECT intent FROM sync_uploads WHERE result IS NULL').all().reduce((n,r)=>n+(JSON.parse(String(r.intent)) as SyncManifest).size,0);
   if(reserved+intent.size>SYNC_FILE_LIMIT)throw fail(507,'同步暂存空间已满，请完成或取消现有传输。');
   if(intent.fileId)this.pathOf(binding.rootId,intent.fileId);
   const received=intent.blocks.map(()=>false),row:Upload={id:intent.requestId,owner,binding_id:bindingId,intent:JSON.stringify(intent),generation:binding.generation,received:JSON.stringify(received),updated_at:Date.now(),result:null};
   this.db.prepare('INSERT INTO sync_uploads VALUES(?,?,?,?,?,?,?,?)').run(row.id,row.owner,row.binding_id,row.intent,row.generation,row.received,row.updated_at,row.result);
   let target;try{target=await open(this.stage(row.id),'wx',0o600);}catch(error){this.db.prepare('DELETE FROM sync_uploads WHERE id=?').run(row.id);throw error;}
   try{
    await target.truncate(intent.size);
    // Reuse matching blocks from the current authorized file. Copy them now,
    // so later version retention cannot invalidate an in-flight upload.
    if(intent.fileId){const current=this.row(intent.fileId,true);if(!current.trashed_at&&current.kind==='file'){
     const source=await this.source(current.id,current.revision),handle=await openSourceFile(source),needed=new Map<string,number[]>();intent.blocks.forEach((h,i)=>needed.set(h,[...(needed.get(h)??[]),i]));
     try{const buffer=Buffer.alloc(SYNC_BLOCK_BYTES);for(let offset=0;offset<source.size;offset+=SYNC_BLOCK_BYTES){check();const size=Math.min(SYNC_BLOCK_BYTES,source.size-offset);let read=0;while(read<size){const part=await handle.read(buffer,read,size-read,offset+read);if(!part.bytesRead)throw fail(409,'同步来源在读取时变化。');read+=part.bytesRead;}
      for(const index of needed.get(hash(buffer.subarray(0,size)))??[]){if(Math.min(SYNC_BLOCK_BYTES,intent.size-index*SYNC_BLOCK_BYTES)!==size)continue;await this.writeAll(target,buffer.subarray(0,size),index*SYNC_BLOCK_BYTES);received[index]=true;}
     }}finally{await handle.close();}
    }}
    check();await target.sync();row.received=JSON.stringify(received);this.db.prepare('UPDATE sync_uploads SET received=? WHERE id=?').run(row.received,row.id);return this.progress(row,intent);
   }catch(error){this.db.prepare('DELETE FROM sync_uploads WHERE id=?').run(row.id);await rm(this.stage(row.id),{force:true}).catch(()=>{});throw error;}finally{await target.close();}
  });
 }
 private async writeAll(file:Awaited<ReturnType<typeof open>>,bytes:Uint8Array,offset:number){let done=0;while(done<bytes.length){const part=await file.write(bytes,done,bytes.length-done,offset+done);if(!part.bytesWritten)throw fail(507,'磁盘写入未完成。');done+=part.bytesWritten;}}
 async syncWriteBlock(owner:string,bindingId:string,id:string,index:number,bytes:Uint8Array,check:Check=()=>{}){
  return this.serial(id,async()=>{
   await this.ready();check();const {row,intent}=this.upload(owner,bindingId,id);
   if(!Number.isInteger(index)||index<0||index>=intent.blocks.length||bytes.length!==Math.min(SYNC_BLOCK_BYTES,intent.size-index*SYNC_BLOCK_BYTES)||hash(bytes)!==intent.blocks[index])throw fail(422,'同步内容块校验失败。');
   if(row.result)return this.progress(row,intent);
   const received=JSON.parse(row.received) as boolean[];
   if(!received[index]){const file=await open(this.stage(id),constants.O_RDWR|constants.O_NOFOLLOW);try{await this.writeAll(file,bytes,index*SYNC_BLOCK_BYTES);await file.sync();check();received[index]=true;this.db.prepare('UPDATE sync_uploads SET received=?,updated_at=? WHERE id=?').run(JSON.stringify(received),Date.now(),id);}finally{await file.close();}}
   return this.syncUploadStatus(owner,bindingId,id);
  });
 }
 async syncBlockReceipt(owner:string,bindingId:string,id:string,index:number,content?:{size:number;sha256:string}){
  await this.ready();const {row,intent}=this.upload(owner,bindingId,id);
  if(!Number.isInteger(index)||index<0||index>=intent.blocks.length)throw fail(400,'同步块编号无效。');
  const size=Math.min(SYNC_BLOCK_BYTES,intent.size-index*SYNC_BLOCK_BYTES),sha256=intent.blocks[index];
  if(content&&(content.size!==size||content.sha256!==sha256))throw fail(409,'同步块回执与内容不符。');
  if(!(JSON.parse(row.received) as boolean[])[index])return;
  return {bindingId,uploadId:id,index,sha256,accepted:true};
 }
 private destination(root:string,path:string){
  const parts=path.split('/'),name=parts.pop()!;let parent=root;
  for(const part of parts){const existing=this.db.prepare('SELECT id,kind FROM entries WHERE parent_id=? AND name_key=? AND trashed_at IS NULL').get(parent,part.normalize('NFC').toLocaleLowerCase('en-US'));
   if(existing){if(existing.kind!=='folder')throw fail(409,'同步目标路径存在同名文件。');parent=String(existing.id);}else parent=this.create(parent,this.normalized(part),'folder').id;
  }return {parent,name:this.normalized(name)};
 }
 private conflict(binding:SyncBinding,fileId:string,copyId:string|null,kind:'content'|'delete'){
  const id=randomUUID();this.db.prepare('INSERT INTO sync_conflicts VALUES(?,?,?,?,?,?,NULL)').run(id,binding.id,fileId,copyId,kind,new Date().toISOString());return id;
 }
 async syncCommit(owner:string,bindingId:string,id:string,requestId:string,check:Check=()=>{}):Promise<SyncCommit>{
  return this.serial(id,()=>this.mutation(owner,requestId,{sync:'commit',bindingId,uploadId:id},async()=>{
   const {binding,row,intent}=this.upload(owner,bindingId,id);if(row.result)return()=>JSON.parse(row.result!) as SyncCommit;
   if((JSON.parse(row.received) as boolean[]).some(value=>!value))throw fail(409,'同步内容块尚未收齐。');
   const source=await describeSourceFile(this.stage(id)),blob=await this.saveBlob({...source,expectedSha256:intent.sha256},check);
   return()=>{
    const currentBinding=this.binding(owner,bindingId,true);if(currentBinding.generation!==row.generation)throw fail(409,'同步基线已改变。');
    const destination=this.destination(binding.rootId,intent.path),current=intent.fileId?this.row(intent.fileId,true):undefined;
    if(current)this.pathOf(binding.rootId,current.id);
    const samePath=this.db.prepare('SELECT id FROM entries WHERE parent_id=? AND name_key=? AND trashed_at IS NULL').get(destination.parent,destination.name.normalize('NFC').toLocaleLowerCase('en-US'));
    const collision=samePath?this.row(String(samePath.id)):undefined;
    let fileId:string,conflict=false,conflictId:string|undefined;
    if(current&&!current.trashed_at&&current.digest===blob.digest&&current.parent_id===destination.parent&&current.name===destination.name)fileId=current.id;
    else if(!current&&collision?.kind==='file'&&collision.digest===blob.digest)fileId=collision.id;
    else if(current&&!current.trashed_at&&current.revision===intent.baseRevision&&(!collision||collision.id===current.id)){
     const revision=current.revision+1;this.db.prepare('UPDATE entries SET parent_id=?,name=?,name_key=?,digest=?,size=?,revision=?,updated_at=? WHERE id=?').run(destination.parent,destination.name,destination.name.toLocaleLowerCase('en-US'),blob.digest,blob.size,revision,new Date().toISOString(),current.id);this.version(current.id,revision,blob);fileId=current.id;
    }else{
     conflict=!!current||!!collision;let name=destination.name;
     if(conflict){const extension=extname(name),ext=extension.slice(0,24),suffix=`（${binding.name.slice(0,25)}冲突副本）`;name=name.slice(0,name.length-extension.length).slice(0,180-suffix.length-ext.length)+suffix+ext;}
     const created=this.create(destination.parent,this.unique(destination.parent,name),'file',blob,binding.source==='app-backup'?'backup':'file');fileId=created.id;
     if(conflict)conflictId=this.conflict(binding,current?.id??collision!.id,fileId,'content');
    }
    this.db.prepare('INSERT OR IGNORE INTO sync_seen VALUES(?,?)').run(binding.id,fileId);
    const result:SyncCommit={file:this.file(binding.rootId,fileId),conflict,...(conflictId?{conflictId}:{})};this.db.prepare('UPDATE sync_uploads SET result=?,updated_at=? WHERE id=?').run(JSON.stringify(result),Date.now(),id);return result;
   };
  },check)).finally(async()=>{await this.ready();const row=this.db.prepare('SELECT result FROM sync_uploads WHERE id=?').get(id);if(row?.result)await rm(this.stage(id),{force:true}).catch(()=>{});});
 }
 async syncRemove(owner:string,bindingId:string,input:unknown,check:Check=()=>{}){
  const value=syncDelete.parse(input);
  return this.mutation(owner,value.requestId,{sync:'delete',bindingId,...value},async()=>()=>{
   const binding=this.binding(owner,bindingId,true),row=this.row(value.fileId,true);this.pathOf(binding.rootId,row.id);
   if(row.kind!=='file')throw fail(400,'请逐项核对文件删除。');
   if(binding.mode==='backup')return {preserved:true,conflict:false};
   if(row.trashed_at)return {preserved:false,conflict:false};
   if(row.revision!==value.baseRevision)return {preserved:true,conflict:true,conflictId:this.conflict(binding,row.id,null,'delete')};
   const now=new Date().toISOString();this.db.prepare('UPDATE entries SET trashed_at=?,trash_root=id,revision=revision+1,updated_at=? WHERE id=?').run(now,now,row.id);return {preserved:false,conflict:false};
  },check);
 }
 async syncManifest(owner:string,bindingId:string,fileId:string,revision:number,check:Check=()=>{}){
  await this.ready();const binding=this.binding(owner,bindingId,true);this.pathOf(binding.rootId,fileId);const source=await this.source(fileId,revision),handle=await openSourceFile(source),blocks:string[]=[];
  try{const buffer=Buffer.alloc(SYNC_BLOCK_BYTES);for(let offset=0;offset<source.size;offset+=SYNC_BLOCK_BYTES){check();const size=Math.min(SYNC_BLOCK_BYTES,source.size-offset);let read=0;while(read<size){const part=await handle.read(buffer,read,size-read,offset+read);if(!part.bytesRead)throw fail(409,'文件版本已变化。');read+=part.bytesRead;}blocks.push(hash(buffer.subarray(0,size)));}check();return {size:source.size,sha256:source.expectedSha256!,blockBytes:SYNC_BLOCK_BYTES,blocks};}finally{await handle.close();}
 }
 async syncReadBlock(owner:string,bindingId:string,fileId:string,revision:number,index:number,check:Check=()=>{}){
  await this.ready();const binding=this.binding(owner,bindingId,true);this.pathOf(binding.rootId,fileId);const source=await this.source(fileId,revision),offset=index*SYNC_BLOCK_BYTES;
  if(!Number.isInteger(index)||index<0||offset>=source.size)throw fail(416,'同步块位置无效。');const handle=await openSourceFile(source);
  try{check();const bytes=Buffer.alloc(Math.min(SYNC_BLOCK_BYTES,source.size-offset));let read=0;while(read<bytes.length){const part=await handle.read(bytes,read,bytes.length-read,offset+read);if(!part.bytesRead)throw fail(409,'文件内容已变化。');read+=part.bytesRead;}check();return {name:'block',mime:'application/octet-stream',size:bytes.length,bytes};}finally{await handle.close();}
 }
 async syncResolve(owner:string,id:string,requestId:string,check:Check=()=>{},admin=false){
  return this.mutation(owner,requestId,{sync:'resolve',id},async()=>()=>{const row=this.db.prepare('SELECT binding_id FROM sync_conflicts WHERE id=?').get(id);if(!row)throw fail(404,'冲突记录不存在。');this.binding(owner,String(row.binding_id),false,admin);this.db.prepare('UPDATE sync_conflicts SET resolved_at=? WHERE id=?').run(new Date().toISOString(),id);return {resolved:true};},check);
 }
 async syncPrune(){await this.ready();this.db.prepare('DELETE FROM sync_changes WHERE seq < ?').run(Math.max(0,this.cursor()-100000));for(const row of this.db.prepare('SELECT id FROM sync_uploads WHERE updated_at<?').all(Date.now()-86400000)){const id=String(row.id);if(this.syncLocks.has(id))continue;await rm(this.stage(id),{force:true}).catch(()=>{});this.db.prepare('DELETE FROM sync_uploads WHERE id=?').run(id);}}
}
