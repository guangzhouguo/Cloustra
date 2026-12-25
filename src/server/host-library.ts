import {secureDirectory,privatePath} from '../shared/private-files.mjs';
import {constants} from 'node:fs';
import {mkdir,lstat,open,link,rm} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {LIBRARY_HISTORY_LIMIT,LIBRARY_UPLOAD_LIMIT,fileFormat,type LibraryDraft,libraryAction,libraryName,libraryQuery,type LibraryAction,type LibraryActionResult,type LibraryEntry,type LibraryPage,type LibraryPreview,type LibraryQuery,type LibraryVersion} from '../shared/host-library.js';
import {managedFileType,type FileCollection} from '../shared/file-manager.js';
import {withHistoryLock} from './uw/document-history.js';
import {describeSourceFile,openSourceFile,fileSourceVersion} from './remote/source-file.js';
import type {RemoteFileSource} from './remote/types.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const collectionKey=(id:string)=>sha(JSON.stringify(['library',id]));
const uuid=z.string().uuid();
const libraryType=(name:string)=>/\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(name)?'video':managedFileType(name);
type Row={lastUsed?:string;parentName?:string;id:string;parent_id:string|null;name:string;kind:'file'|'folder';category:'file'|'backup';file_type:string;size:number;mime:string;digest:string|null;revision:number;favorite:number;created_at:string;updated_at:string;trashed_at:string|null;trash_root:string|null};
type BlobRecord={digest:string;size:number};
type AdmissionMetadata={parentId?:string;name:string;replaceId?:string;revision?:number;category?:'file'|'backup'};
const dto=(row:Row):LibraryEntry=>({id:row.id,parentId:row.parent_id,...(row.lastUsed?{lastUsed:row.lastUsed}:{}),...(row.parentName?{parentName:row.parentName}:{}),name:row.name,kind:row.kind,category:row.category,type:row.file_type,size:row.size,mime:row.mime,revision:row.revision,favorite:!!row.favorite,createdAt:row.created_at,updatedAt:row.updated_at,trashedAt:row.trashed_at});

/** Host-owned library. Names and folders are metadata; immutable content stays
 * under server-generated hashes. No operation accepts a writable host path. */
export class HostLibrary {
 private database?:DatabaseSync;
 private initialized?:Promise<void>;
 private pending:Promise<unknown>=Promise.resolve();
 private closed=false;
 protected garbage=new Set<string>();
 readonly directory:string;
 constructor(dataDir:string){this.directory=join(dataDir,'file-center');}
 protected get db(){if(!this.database)throw fail(503,'文件库尚未就绪。');return this.database;}
 protected async ready(){
  if(this.closed)throw fail(503,'文件库已关闭。');
  if(!this.initialized)this.initialized=(async()=>{
   await mkdir(this.directory,{recursive:true,mode:0o700});
   for(const directory of [this.directory,join(this.directory,'objects')]){
    secureDirectory(directory);const info=await lstat(directory);
    if(!info.isDirectory()||!privatePath(directory,info))throw fail(503,'文件库目录权限无效。');
   }
   const path=join(this.directory,'catalog.sqlite'),existing=await lstat(path).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;return null;});
   if(existing&&(!existing.isFile()||existing.isSymbolicLink()||existing.nlink!==1||!privatePath(path,existing)))throw fail(503,'文件库登记不可用。');
   if(!existing){const handle=await open(path,'ax',0o600);await handle.close();}
   const db=this.database=new DatabaseSync(path);
   db.function('center_format',{deterministic:true},name=>fileFormat(String(name)));
   db.function('center_key',{deterministic:true},id=>collectionKey(String(id)));
   db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,parent_id TEXT,name TEXT NOT NULL,name_key TEXT NOT NULL,kind TEXT NOT NULL,category TEXT NOT NULL,file_type TEXT NOT NULL,size INTEGER NOT NULL,mime TEXT NOT NULL,digest TEXT,revision INTEGER NOT NULL,favorite INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,trashed_at TEXT,trash_root TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS live_names ON entries(COALESCE(parent_id,''),name_key) WHERE trashed_at IS NULL;
    CREATE INDEX IF NOT EXISTS library_parent ON entries(parent_id,trashed_at);
    CREATE INDEX IF NOT EXISTS library_updated ON entries(updated_at DESC,id);
    CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY,file_id TEXT NOT NULL,revision INTEGER NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS file_versions ON versions(file_id,revision DESC);
    CREATE TABLE IF NOT EXISTS center_activity(id TEXT PRIMARY KEY,favorite INTEGER NOT NULL DEFAULT 0,last_used TEXT,bookmark_order INTEGER);
    CREATE TABLE IF NOT EXISTS receipts(request_id TEXT PRIMARY KEY,owner TEXT NOT NULL,fingerprint TEXT NOT NULL,result TEXT NOT NULL);
   `);
   // Older activity rows do not distinguish an ordinary visit from an
   // explicit unbookmark. Keep visits independent from all future choices.
   if(!db.prepare('PRAGMA table_info(center_activity)').all().some(column=>column.name==='bookmark_order'))db.exec('ALTER TABLE center_activity ADD COLUMN bookmark_order INTEGER');
   db.exec('CREATE INDEX IF NOT EXISTS center_bookmark_order ON center_activity(bookmark_order)');
  })().catch(error=>{this.database?.close();this.database=undefined;this.initialized=undefined;throw error&&typeof error==='object'&&'status'in error?error:fail(503,'文件库暂不可用，请检查私有目录权限。');});
  await this.initialized;
 }
 async close(){await this.pending.catch(()=>{});await this.initialized?.catch(()=>{});this.closed=true;this.database?.close();this.database=undefined;}
 protected row(id:string,trash=false){const row=this.db.prepare('SELECT * FROM entries WHERE id=?').get(uuid.parse(id)) as Row|undefined;if(!row||(!trash&&row.trashed_at))throw fail(404,'文件或文件夹已不存在，请刷新。');return row;}
 protected checked(target:{id:string;revision:number},trash=false){const row=this.row(target.id,trash);if(row.revision!==target.revision)throw fail(409,'文件已在其他窗口更新，请刷新后再操作。');return row;}
 protected parent(id?:string|null){if(!id)return null;const row=this.row(id);if(row.kind!=='folder')throw fail(400,'目标位置必须是文件夹。');return row.id;}
 protected normalized(name:string){return libraryName.parse(name).normalize('NFC');}
 private nameKey(name:string){return name.normalize('NFC').toLocaleLowerCase('en-US');}
 private vacant(parent:string|null,name:string,except?:string){const row=this.db.prepare('SELECT id FROM entries WHERE parent_id IS ? AND name_key=? AND trashed_at IS NULL').get(parent,this.nameKey(name));if(row&&row.id!==except)throw fail(409,'目标文件夹中已有同名文件，请选择其他名称。');}
 protected unique(parent:string|null,name:string){let candidate=name;const ext=extname(name),stem=name.slice(0,name.length-ext.length);for(let n=2;;n++){try{this.vacant(parent,candidate);return candidate;}catch(error){if((error as {status?:number}).status!==409)throw error;candidate=stem.slice(0,145)+` (${n})`+ext;}}}
 protected descendants(id:string){const rows=this.db.prepare('WITH RECURSIVE children(id) AS (SELECT id FROM entries WHERE id=? UNION ALL SELECT e.id FROM entries e JOIN children c ON e.parent_id=c.id) SELECT entries.* FROM entries JOIN children USING(id) LIMIT 5002').all(id) as Row[];if(rows.length>5000)throw fail(413,'单次目录操作最多包含 5000 项，请分批整理。');return rows;}
 private objectPath(digest:string){if(!/^[a-f0-9]{64}$/.test(digest))throw fail(503,'文件内容登记无效。');return join(this.directory,'objects',digest);}
 protected async saveBlob(source:RemoteFileSource,authorize:()=>void):Promise<BlobRecord>{
  authorize();if(source.size>4*1024**3)throw fail(413,'文件库目前支持不超过 4 GiB 的主机文件。');
  const temporary=join(this.directory,'objects','.upload-'+randomUUID()),target=await open(temporary,'wx',0o600),hash=createHash('sha256');let size=0;
  try{
   if(source.bytes){hash.update(source.bytes);await target.writeFile(source.bytes);size=source.bytes.length;}
   else{
    const input=await openSourceFile(source);
    try{const buffer=Buffer.alloc(1024*1024);for(;;){authorize();const part=await input.read(buffer,0,buffer.length,null);if(!part.bytesRead)break;size+=part.bytesRead;if(size>4*1024**3)throw fail(413,'文件过大。');const bytes=buffer.subarray(0,part.bytesRead);hash.update(bytes);await target.writeFile(bytes);}if(source.expectedFileVersion&&fileSourceVersion(await input.stat())!==source.expectedFileVersion)throw fail(409,'源文件正在变化，未保存混合内容。');}finally{await input.close();}
   }
   if(size!==source.size)throw fail(409,'源文件大小已改变，请重新选择。');
   const digest=hash.digest('hex');if(source.expectedSha256&&digest!==source.expectedSha256)throw fail(409,'文件完整性校验失败。');
   authorize();await target.sync();await target.close();
   const path=this.objectPath(digest);try{await link(temporary,path);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size!==size)throw fail(503,'已有文件内容不可用。');}
   return {digest,size};
  }finally{await target.close().catch(()=>{});await rm(temporary,{force:true});}
 }
 protected async mutation<T>(owner:string,id:string,input:unknown,prepare:()=>Promise<()=>T>,authorize:()=>void):Promise<T>{
  uuid.parse(id);if(!owner)throw fail(403,'文件操作需要有效设备授权。');
  const run=this.pending.catch(()=>{}).then(async()=>{
   await this.ready();return withHistoryLock(this.directory,'library',async()=>{
    authorize();const fingerprint=sha(JSON.stringify(input)),old=this.db.prepare('SELECT * FROM receipts WHERE request_id=?').get(id);
    if(old){if(old.owner!==owner||old.fingerprint!==fingerprint)throw fail(409,'此请求编号已用于其他文件操作。');return JSON.parse(String(old.result)) as T;}
    const commit=await prepare();authorize();this.db.exec('BEGIN IMMEDIATE');let result:T;
    try{result=commit();this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(id,owner,fingerprint,JSON.stringify(result));this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}
    for(const digest of this.garbage){const used=this.db.prepare('SELECT 1 FROM entries WHERE digest=? UNION ALL SELECT 1 FROM versions WHERE digest=? LIMIT 1').get(digest,digest);if(!used)await rm(this.objectPath(digest),{force:true}).catch(()=>{});}this.garbage.clear();
    return result;
   });
  });this.pending=run;return run;
 }
 protected create(parent:string|null,name:string,kind:'file'|'folder',blob?:BlobRecord,category:'file'|'backup'='file'){
  const id=randomUUID(),now=new Date().toISOString();this.vacant(parent,name);
  this.db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,parent,name,this.nameKey(name),kind,category,libraryType(name),blob?.size??0,'application/octet-stream',blob?.digest??null,1,0,now,now,null,null);
  if(blob)this.version(id,1,blob);return this.row(id);
 }
 protected version(id:string,revision:number,blob:BlobRecord){
  this.db.prepare('INSERT INTO versions VALUES(?,?,?,?,?,?)').run(randomUUID(),id,revision,blob.digest,blob.size,new Date().toISOString());
  this.pruneVersions(id);
 }
 protected pruneVersions(id:string){
  const discarded=this.db.prepare('SELECT id,digest FROM versions WHERE file_id=? ORDER BY revision DESC LIMIT -1 OFFSET ?').all(id,LIBRARY_HISTORY_LIMIT);
  for(const row of discarded){this.garbage.add(String(row.digest));this.db.prepare('DELETE FROM versions WHERE id=?').run(row.id);}
 }
 /** Replace one live entry in-place. Catalog, history, sync triggers and the
  * editor's retry receipt are committed in the same SQLite transaction. */
 private replaceContent(target:{id:string;revision:number},blob:BlobRecord){
  const row=this.checked(target);if(row.kind!=='file')throw fail(400,'不能用文件替换文件夹。');
  const revision=row.revision+1;
  this.db.prepare('UPDATE entries SET digest=?,size=?,revision=?,updated_at=? WHERE id=?').run(blob.digest,blob.size,revision,new Date().toISOString(),row.id);
  this.version(row.id,revision,blob);return dto(this.row(row.id));
 }
 async editOriginal(owner:string,requestId:string,target:{id:string;revision:number},fingerprint:string,prepare:(entry:LibraryEntry)=>Promise<Buffer>,authorize:()=>void){
  // Keep the historical operation name for retries from older Office clients.
  return this.mutation(owner,requestId,{operation:'office-edit',...target,fingerprint},async()=>{
   const entry=dto(this.checked(target)),bytes=await prepare(entry);authorize();
   const blob=await this.saveBlob({name:entry.name,mime:entry.mime,bytes,size:bytes.length},authorize);
   return ()=>{const updated=this.replaceContent(target,blob);this.touch(target.id);return updated;};
  },authorize);
 }
 async lookupOriginal(owner:string,requestId:string,target:{id:string;revision:number},fingerprint:string){
  await this.ready();this.row(target.id);
  const row=this.db.prepare('SELECT owner,fingerprint,result FROM receipts WHERE request_id=?').get(uuid.parse(requestId));if(!row)return;
  if(row.owner!==owner||row.fingerprint!==sha(JSON.stringify({operation:'office-edit',...target,fingerprint})))throw fail(409,'此保存回执与设备、文件或修改内容不符。');
  return JSON.parse(String(row.result)) as LibraryEntry;
 }
 async lookupIngest(owner:string,requestId:string,metadata:AdmissionMetadata,content:{sha256:string;size:number}){
  await this.ready();const row=this.db.prepare('SELECT owner,fingerprint,result FROM receipts WHERE request_id=?').get(uuid.parse(requestId));if(!row)return;
  const fingerprint=sha(JSON.stringify({...metadata,name:this.normalized(metadata.name),digest:content.sha256}));
  if(row.owner!==owner||row.fingerprint!==fingerprint)throw fail(409,'上传回执与设备或文件内容不符。');return JSON.parse(String(row.result)) as LibraryActionResult;
 }
 async ingest(owner:string,requestId:string,metadata:AdmissionMetadata,source:RemoteFileSource,authorize:()=>void=()=>{}){
  const name=this.normalized(metadata.name);return this.mutation(owner,requestId,{...metadata,name,digest:source.expectedSha256??(source.bytes?sha(Buffer.from(source.bytes)):source.expectedFileVersion)},async()=>{
   this.parent(metadata.parentId);if(metadata.replaceId){const row=this.checked({id:metadata.replaceId,revision:metadata.revision!});if(row.kind!=='file')throw fail(400,'不能用文件替换文件夹。');}
   const blob=await this.saveBlob(source,authorize);
   return()=>{
    if(metadata.replaceId)return {items:[this.replaceContent({id:metadata.replaceId,revision:metadata.revision!},blob)]};
    const parent=this.parent(metadata.parentId);return {items:[dto(this.create(parent,this.unique(parent,name),'file',blob,metadata.category))]};
   };
  },authorize);
 }
 /** Resolve an external source only for the original admission. A lost reply
  * can be recovered even if that source has since moved or disappeared. */
 async importSource(owner:string,requestId:string,intent:{parentId?:string;path?:string;referenceId?:string},load:()=>Promise<RemoteFileSource>,authorize:()=>void=()=>{}){
  return this.mutation(owner,requestId,{operation:'import',...intent},async()=>{
   this.parent(intent.parentId);const source=await load(),name=this.normalized(source.name),blob=await this.saveBlob(source,authorize);
   return()=>{const parent=this.parent(intent.parentId);return {items:[dto(this.create(parent,this.unique(parent,name),'file',blob))]};};
  },authorize);
 }
 // The activity index contains opaque identifiers only. Catalog authorization precedes all joins.
 async referenceActivity(){
  await this.ready();
  const rows=this.db.prepare("SELECT * FROM center_activity WHERE instr(id,':')>0").all();
  return new Map(rows.map(row=>[String(row.id),{
   favorite:!!row.favorite,lastUsed:row.last_used?String(row.last_used):undefined,
   bookmarkOrder:Number(row.bookmark_order??(row.favorite||!row.last_used?1:0)),
  }]));
 }
 async bookmark(owner:string,input:{requestId:string;id:string;enabled:boolean},authorize:()=>void){
  return this.mutation(owner,input.requestId,{operation:'bookmark',...input},async()=>()=>{
   // The sequence is assigned in the mutation transaction so different aliases
   // for one file agree even when two devices act within the same millisecond.
   this.db.prepare(`INSERT INTO center_activity(id,favorite,bookmark_order)
    VALUES(?,?,(SELECT COALESCE(MAX(bookmark_order),1)+1 FROM center_activity))
    ON CONFLICT(id) DO UPDATE SET favorite=excluded.favorite,bookmark_order=excluded.bookmark_order`).run(input.id,Number(input.enabled));
   return {items:[]};
  },authorize);
 }
 private touch(id:string){
  this.db.prepare('INSERT INTO center_activity(id,last_used) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET last_used=excluded.last_used').run(id,new Date().toISOString());
 }
 async recordUse(owner:string,input:{requestId:string;id:string},authorize:()=>void){
  return this.mutation(owner,input.requestId,{operation:'use',id:input.id},async()=>()=>{
   if(!input.id.includes(':')){
    const row=this.row(input.id);
    if(row.kind!=='file'||row.category==='backup')throw fail(400,'请选择文件。');
   }
   this.touch(input.id);
   return {ok:true};
  },authorize);
 }
 async prepareAttachment<T>(owner:string,operation:'draft'|'space',input:LibraryDraft,prepare:()=>Promise<T>,authorize:()=>void){
  return this.mutation(owner,input.requestId,{operation,...input},async()=>{
   const result=await prepare();return ()=>{
    this.touch(input.source.id);
    return result;
   };
  },authorize);
 }
 async copyToSession<T>(owner:string,requestId:string,intent:{id:string;revision:number;threadId:string},copy:(source:RemoteFileSource)=>Promise<T>,authorize:()=>void=()=>{}){
  return this.mutation(owner,requestId,{operation:'attach',...intent},async()=>{const source=await this.source(intent.id,intent.revision),result=await copy(source);return()=>{this.touch(intent.id);return result;};},authorize);
 }
 async action(owner:string,input:LibraryAction,authorize:()=>void=()=>{}){
  const value=libraryAction.parse(input);return this.mutation(owner,value.requestId,value,async()=>()=>{
   if(value.action==='mkdir'){const parent=this.parent(value.parentId),name=this.normalized(value.name);return {items:[dto(this.create(parent,name,'folder'))]};}
   if(value.action==='rename'){const row=this.checked(value),name=this.normalized(value.name);this.vacant(row.parent_id,name,row.id);this.db.prepare('UPDATE entries SET name=?,name_key=?,file_type=?,revision=revision+1,updated_at=? WHERE id=?').run(name,this.nameKey(name),libraryType(name),new Date().toISOString(),row.id);return {items:[dto(this.row(row.id))]};}
   if(value.action==='restore-version'){const row=this.checked(value),version=this.db.prepare('SELECT * FROM versions WHERE id=? AND file_id=?').get(value.versionId,row.id);if(!version)throw fail(410,'此历史版本已不可用。');const blob={digest:String(version.digest),size:Number(version.size)},revision=row.revision+1;this.db.prepare('UPDATE entries SET digest=?,size=?,revision=?,updated_at=? WHERE id=?').run(blob.digest,blob.size,revision,new Date().toISOString(),row.id);this.version(row.id,revision,blob);return {items:[dto(this.row(row.id))]};}
   const rows=value.items.map(item=>this.checked(item,value.action==='restore'));
   if(value.action==='favorite'){for(const row of rows)this.db.prepare('UPDATE entries SET favorite=?,revision=revision+1,updated_at=? WHERE id=?').run(Number(value.enabled),new Date().toISOString(),row.id);return {items:rows.map(row=>dto(this.row(row.id)))};}
   // Do not process a selected child twice when its ancestor is also selected.
   const selected=new Set(rows.map(row=>row.id)),roots=rows.filter(row=>{let parent=row.parent_id;const seen=new Set<string>();while(parent){if(selected.has(parent))return false;if(seen.has(parent))throw fail(503,'文件夹关系无效。');seen.add(parent);parent=this.row(parent,true).parent_id;}return true;});
   if(value.action==='trash'){for(const row of roots){const now=new Date().toISOString();for(const child of this.descendants(row.id).filter(item=>!item.trashed_at))this.db.prepare('UPDATE entries SET trashed_at=?,trash_root=?,revision=revision+1,updated_at=? WHERE id=?').run(now,row.id,now,child.id);}return {items:roots.map(row=>dto(this.row(row.id,true)))};}
   if(value.action==='restore'){
    for(const row of roots){if(!row.trashed_at||row.trash_root!==row.id)throw fail(409,'请从回收站恢复完整目录。');let parent=row.parent_id;try{this.parent(parent);}catch{parent=null;}const name=this.unique(parent,row.name);this.db.prepare('UPDATE entries SET parent_id=?,name=?,name_key=? WHERE id=?').run(parent,name,this.nameKey(name),row.id);this.db.prepare('UPDATE entries SET trashed_at=NULL,trash_root=NULL,revision=revision+1,updated_at=? WHERE trash_root=?').run(new Date().toISOString(),row.id);}
    return {items:roots.map(row=>dto(this.row(row.id)))};
   }
   const parent=this.parent(value.parentId);
   for(const row of roots){const descendants=this.descendants(row.id);if(parent&&descendants.some(item=>item.id===parent))throw fail(409,'不能把文件夹放入自身或其子文件夹。');
    if(value.action==='move'){this.vacant(parent,row.name,row.id);this.db.prepare('UPDATE entries SET parent_id=?,revision=revision+1,updated_at=? WHERE id=?').run(parent,new Date().toISOString(),row.id);}
   }
   if(value.action==='move')return {items:roots.map(row=>dto(this.row(row.id)))};
   const copied:LibraryEntry[]=[];
   const copy=(row:Row,parent:string|null,name:string)=>{const created=this.create(parent,name,row.kind,row.digest?{digest:row.digest,size:row.size}:undefined,row.category);if(row.kind==='folder')for(const child of this.db.prepare('SELECT * FROM entries WHERE parent_id=? AND trashed_at IS NULL').all(row.id) as Row[])copy(child,created.id,child.name);return created;};
   for(const row of roots)copied.push(dto(copy(row,parent,this.unique(parent,row.name))));return {items:copied};
  },authorize);
 }
 async list(input:LibraryQuery={},collection?:FileCollection):Promise<LibraryPage>{
  await this.ready();const query=libraryQuery.parse(input),where=['1=1'],values:Array<string|number|null>=[],breadcrumbs:Array<{id:string;name:string}>=[];
  if(query.view==='trash')where.push('trashed_at IS NOT NULL AND trash_root=id');else where.push('trashed_at IS NULL');
  if(query.pick)where.push("category!='backup'");
  if(query.format){where.push("kind='file' AND center_format(name)=?");values.push(query.format);}
  if(query.collection){
   if(collection?.id!==query.collection)throw fail(404,'分类不存在，请刷新文件管理。');
   where.push("kind='file' AND center_key(id) IN (SELECT value FROM json_each(?))");values.push(JSON.stringify(collection.included));
  }
  if(query.view==='files'&&(query.parentId||(!query.q&&!query.format&&!query.collection))){const parent=this.parent(query.parentId);where.push('parent_id IS ?');values.push(parent);}
  if(query.view==='recent')where.push("kind='file'");if(query.view==='favorites')where.push('favorite=1');if(query.view==='photos')where.push("kind='file' AND file_type IN ('image','video')");if(query.view==='backups')where.push("kind='file' AND category='backup'");
  if(query.q){where.push('(instr(lower(name),lower(?))>0 OR parent_id IN (SELECT p.id FROM entries p WHERE instr(lower(p.name),lower(?))>0))');values.push(query.q,query.q);}
  if(query.parentId&&query.view==='files'){let row=this.row(query.parentId);const seen=new Set<string>();for(;;){if(seen.has(row.id))throw fail(503,'文件夹关系无效。');seen.add(row.id);breadcrumbs.unshift({id:row.id,name:row.name});if(!row.parent_id)break;row=this.row(row.parent_id);}}
  const byUse=query.view==='recent'&&!!query.picker;
  if(byUse)where.push('EXISTS (SELECT 1 FROM center_activity a WHERE a.id=entries.id AND a.last_used IS NOT NULL)');
  const condition=where.join(' AND '),total=Number(this.db.prepare('SELECT count(*) AS n FROM entries WHERE '+condition).get(...values)!.n);
  const recent=query.view==='recent',order=recent?'lastUsed':'updated_at';
  const used=byUse?',(SELECT a.last_used FROM center_activity a WHERE a.id=entries.id) AS lastUsed':recent?",max(updated_at,coalesce((SELECT a.last_used FROM center_activity a WHERE a.id=entries.id),'')) AS lastUsed":'';
  const items=(this.db.prepare('SELECT *, (SELECT p.name FROM entries p WHERE p.id=entries.parent_id) AS parentName'+used+' FROM entries WHERE '+condition+" ORDER BY CASE WHEN kind='folder' THEN 0 ELSE 1 END,"+order+" DESC,id LIMIT 60 OFFSET ?").all(...values,query.offset) as Row[]).map(dto);
  const count=this.db.prepare("SELECT sum(CASE WHEN kind='file' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS files,sum(CASE WHEN file_type IN ('image','video') AND kind='file' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS photos,sum(CASE WHEN category='backup' AND kind='file' AND trashed_at IS NULL THEN 1 ELSE 0 END) AS backups,sum(CASE WHEN trashed_at IS NOT NULL AND trash_root=id THEN 1 ELSE 0 END) AS trash FROM entries").get()!;
  if(query.picker)for(const item of items)item.collectionKey=collectionKey(item.id);
  return {items,total,nextOffset:query.offset+items.length<total?query.offset+items.length:null,breadcrumbs,counts:{files:Number(count.files??0),photos:Number(count.photos??0),backups:Number(count.backups??0),trash:Number(count.trash??0)},uploadLimit:LIBRARY_UPLOAD_LIMIT};
 }
 async entry(id:string){await this.ready();return dto(this.row(id));}
 async source(id:string,revision:number):Promise<RemoteFileSource>{await this.ready();const row=this.checked({id,revision});if(row.kind!=='file'||!row.digest)throw fail(400,'请选择文件。');return {...await describeSourceFile(this.objectPath(row.digest)),name:row.name,expectedSha256:row.digest};}
 async history(id:string):Promise<{items:LibraryVersion[]}>{await this.ready();this.row(id);return {items:this.db.prepare('SELECT id,revision,size,created_at AS createdAt FROM versions WHERE file_id=? ORDER BY revision DESC').all(id) as unknown as LibraryVersion[]};}
 async preview(id:string,revision:number):Promise<LibraryPreview>{
  const source=await this.source(id,revision),entry=await this.entry(id);if(entry.revision!==revision)throw fail(409,'文件已更新，请重新打开。');
  const handle=await openSourceFile(source);try{const buffer=Buffer.alloc(Math.min(source.size,256*1024)),part=await handle.read(buffer,0,buffer.length,0),bytes=buffer.subarray(0,part.bytesRead);let mime:string|undefined;
   if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mime='image/png';else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)mime='image/jpeg';else if(/^GIF8[79]a/.test(bytes.subarray(0,6).toString('ascii')))mime='image/gif';else if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')mime='image/webp';
   if(mime&&source.size<=20*1024*1024)return {entry:{...entry,mime},kind:'image'};
   if((entry.type==='code'||entry.type==='data'||/\.(txt|md|log|svg)$/i.test(entry.name))&&!bytes.includes(0))try{return {entry,kind:'text',text:new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:source.size>bytes.length}),truncated:source.size>bytes.length};}catch{/* Keep binary and unsupported text downloadable. */}
   return {entry,kind:'download'};
  }finally{await handle.close();}
 }
}
