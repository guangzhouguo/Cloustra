import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
export interface MspaceSource {threadId:string;documentId:string;sourceFileId?:string}
export interface SharedFileInput {name:string;bytes:Buffer;source?:MspaceSource}
export interface SharedFile {id:string;name:string;size:number;revision:number;sha256:string}
export interface MspaceEvent {sequence:number;requestId:string;fileId:string;kind:'comment'|'edit';actor:string;text:string;status:string;revision?:number;error?:string;createdAt:number;result?:SharedFile}
export const MSPACE_FILE_LIMIT=50*1024*1024;
const totalLimit=200*1024*1024;
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
function assertNoFileDirectoryCollision(key:string,names:Iterable<string>){for(const other of names)if(key.startsWith(other+'/')||other.startsWith(key+'/'))throw fail(409,'同一名称不能同时作为文件和目录，请调整文件名。');}
export function sharedFileName(value:string):string {
 if(!value||value.length>240||value!==value.normalize('NFC')||value.split('/').some(part=>!part||part.startsWith('.')||/[\\:\u0000-\u001f\u007f<>"|?*]/u.test(part)||/[. ]$/.test(part)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)))throw fail(400,'文件名无效，请去掉隐藏目录、特殊字符或上级路径。');
 return value;
}
export class MspaceShares {
 private db:DatabaseSync;
 constructor(path:string){
  mkdirSync(dirname(path),{recursive:true,mode:0o700});this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,title TEXT NOT NULL,permission TEXT NOT NULL,tokenHash TEXT NOT NULL,expiresAt INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,spaceId TEXT NOT NULL,name TEXT NOT NULL,nameKey TEXT NOT NULL,revision INTEGER NOT NULL,sha256 TEXT NOT NULL,bytes BLOB NOT NULL,UNIQUE(spaceId,nameKey));
   CREATE TABLE IF NOT EXISTS sources(fileId TEXT PRIMARY KEY,spaceId TEXT NOT NULL,source TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,spaceId TEXT NOT NULL,requestId TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(spaceId,requestId));`);
 }
 close(){this.db.close();}
 private authorize(id:string,token:string,write=false){
  const row=this.db.prepare('SELECT * FROM spaces WHERE id=?').get(id);
  if(!row||!token||row.tokenHash!==digest(token)||row.revoked||Number(row.expiresAt)<=Date.now())throw fail(403,'分享链接无效、已过期或已被撤销。');
  if(write&&row.permission!=='edit')throw fail(403,'此空间只读，无法保存修改。');return row;
 }
 private dto(row:Record<string,unknown>):SharedFile{return {id:String(row.id),name:String(row.name),revision:Number(row.revision),size:Number(row.size),sha256:String(row.sha256)};}
 private quota(id:string,size:number,oldSize=0){
  if(size>MSPACE_FILE_LIMIT)throw fail(413,'单个文件不能超过 50 MB。');
  const row=this.db.prepare('SELECT count(*) AS count,coalesce(sum(length(bytes)),0) AS size FROM files WHERE spaceId=?').get(id)!;
  if(Number(row.size)-oldSize+size>totalLimit)throw fail(413,'试验版每个空间最多 200 MB。');return Number(row.count);
 }
 create(input:{title:string;permission:'read'|'edit';files:SharedFileInput[];expiresAt?:number}){
  const title=z.string().trim().min(1).max(120).parse(input.title),permission=z.enum(['read','edit']).parse(input.permission);
  if(!input.files.length||input.files.length>50)throw fail(400,'请选择 1 至 50 个文件。');
  const names=new Set<string>();let size=0;
  for(const file of input.files){const key=sharedFileName(file.name).toLowerCase();if(names.has(key))throw fail(409,'空间内不能有同名文件（不区分大小写）。');assertNoFileDirectoryCollision(key,names);names.add(key);if(file.bytes.length>MSPACE_FILE_LIMIT)throw fail(413,'单个文件不能超过 50 MB。');size+=file.bytes.length;}
  if(size>totalLimit)throw fail(413,'试验版每个空间最多 200 MB。');
  const id=randomUUID(),token=randomBytes(32).toString('hex'),expiresAt=input.expiresAt??Date.now()+7*86400_000;
  this.db.exec('BEGIN IMMEDIATE');try{
   this.db.prepare('INSERT INTO spaces(id,title,permission,tokenHash,expiresAt) VALUES(?,?,?,?,?)').run(id,title,permission,digest(token),expiresAt);
   for(const file of input.files){const fileId=randomUUID();this.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(fileId,id,file.name,file.name.toLowerCase(),1,digest(file.bytes),file.bytes);if(file.source)this.db.prepare('INSERT INTO sources VALUES(?,?,?)').run(fileId,id,JSON.stringify(file.source));}
   this.db.exec('COMMIT');return {id,token,expiresAt};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 source(id:string,token:string,fileId:string):MspaceSource|undefined{
  this.authorize(id,token);if(!this.db.prepare('SELECT id FROM files WHERE spaceId=? AND id=?').get(id,fileId))throw fail(404,'文件不在这个共享空间中。');
  const row=this.db.prepare('SELECT source FROM sources WHERE spaceId=? AND fileId=?').get(id,fileId);return row?JSON.parse(String(row.source)):undefined;
 }
 /** Only the authenticated owner router can add a binding, never guest input. */
 bindSource(id:string,fileId:string,source:MspaceSource,expectedDigest:string){
  const file=this.db.prepare('SELECT sha256 FROM files WHERE spaceId=? AND id=?').get(id,fileId);if(!file)throw fail(404,'共享文件不存在。');
  const prior=this.db.prepare('SELECT source FROM sources WHERE spaceId=? AND fileId=?').get(id,fileId);
  if(prior){if(String(prior.source)!==JSON.stringify(source))throw fail(409,'此文件已连接其他原文档。');return;}
  if(file.sha256!==expectedDigest)throw fail(409,'共享副本与原文档不同，请先核对修改，未切换原文档。');
  this.db.prepare('INSERT INTO sources VALUES(?,?,?)').run(fileId,id,JSON.stringify(source));
 }
 assertEdit(id:string,token:string){this.authorize(id,token,true);}
 events(id:string,token:string,after=0){
  this.authorize(id,token);const rows=after?this.db.prepare('SELECT * FROM events WHERE spaceId=? AND sequence>? ORDER BY sequence LIMIT 200').all(id,after):this.db.prepare('SELECT * FROM events WHERE spaceId=? ORDER BY sequence DESC LIMIT 200').all(id).reverse();
  const items=rows.map(row=>({...JSON.parse(String(row.payload)),sequence:Number(row.sequence)}) as MspaceEvent);return {items,nextAfter:items.at(-1)?.sequence??after};
 }
 beginEvent(id:string,token:string,event:Omit<MspaceEvent,'sequence'|'createdAt'>,fingerprint:string){
  this.assertEdit(id,token);this.source(id,token,event.fileId);
  const prior=this.db.prepare('SELECT sequence,fingerprint,payload FROM events WHERE spaceId=? AND requestId=?').get(id,event.requestId);
  if(prior){if(prior.fingerprint!==fingerprint)throw fail(409,'此请求编号已用于其他操作。');return {...JSON.parse(String(prior.payload)),sequence:Number(prior.sequence)} as MspaceEvent;}
  if(Number(this.db.prepare('SELECT count(*) AS count FROM events WHERE spaceId=?').get(id)!.count)>=5000)throw fail(413,'试验版共享交流记录已达上限。');
  this.db.prepare('INSERT INTO events(spaceId,requestId,fingerprint,payload) VALUES(?,?,?,?)').run(id,event.requestId,fingerprint,JSON.stringify({...event,createdAt:Date.now()}));
 }
 finishEvent(id:string,requestId:string,result:{status:string;revision?:number;error?:string;result?:SharedFile}){
  const row=this.db.prepare('SELECT payload FROM events WHERE spaceId=? AND requestId=?').get(id,requestId);if(!row)return;
  const payload={...JSON.parse(String(row.payload)),...result};if(result.status==='saved')delete payload.error;const serialized=JSON.stringify(payload);if(serialized===row.payload)return;
  // Moving the cursor on status changes lets an already-polling participant see completion.
  this.db.prepare('UPDATE events SET payload=?,sequence=(SELECT coalesce(max(sequence),0)+1 FROM events) WHERE spaceId=? AND requestId=?').run(serialized,id,requestId);
 }
 manifest(id:string,token:string){
  const row=this.authorize(id,token);
  const files=this.db.prepare('SELECT id,name,revision,sha256,length(bytes) AS size FROM files WHERE spaceId=? ORDER BY rowid').all(id).map(row=>this.dto(row));
  return {id,title:String(row.title),permission:row.permission as 'read'|'edit',expiresAt:Number(row.expiresAt),files};
 }
 read(id:string,token:string,fileId:string){
  this.authorize(id,token);const row=this.db.prepare('SELECT *,length(bytes) AS size FROM files WHERE spaceId=? AND id=?').get(id,fileId);
  if(!row)throw fail(404,'文件不在这个共享空间中。');return {file:this.dto(row),bytes:Buffer.from(row.bytes as Uint8Array)};
 }
 write(id:string,token:string,fileId:string,revision:number,bytes:Buffer){
  this.authorize(id,token,true);const current=this.read(id,token,fileId),hash=digest(bytes);
  if(current.file.revision!==revision){if(current.file.revision===revision+1&&current.file.sha256===hash)return current.file;throw fail(409,'文件已有新版本，当前修改未覆盖，请先另存并重新加载。');}
  if(hash===current.file.sha256)return current.file;
  this.quota(id,bytes.length,current.bytes.length);
  this.db.prepare('UPDATE files SET revision=revision+1,sha256=?,bytes=? WHERE id=? AND spaceId=?').run(hash,bytes,fileId,id);
  return {...current.file,revision:revision+1,sha256:hash,size:bytes.length};
 }
 add(id:string,token:string,file:SharedFileInput){
  this.authorize(id,token,true);const name=sharedFileName(file.name),key=name.toLowerCase(),hash=digest(file.bytes);
  const prior=this.db.prepare('SELECT *,length(bytes) AS size FROM files WHERE spaceId=? AND nameKey=?').get(id,key);
  if(prior){if(prior.name===name&&prior.sha256===hash)return this.dto(prior);throw fail(409,'空间中已有同名文件，请重新加载。');}
  assertNoFileDirectoryCollision(key,this.db.prepare('SELECT nameKey FROM files WHERE spaceId=?').all(id).map(row=>String(row.nameKey)));
  if(this.quota(id,file.bytes.length)>=50)throw fail(413,'试验版每个空间最多 50 个文件。');
  const fileId=randomUUID();this.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(fileId,id,name,key,1,hash,file.bytes);
  return {id:fileId,name,revision:1,sha256:hash,size:file.bytes.length};
 }
 revoke(id:string){this.db.prepare('UPDATE spaces SET revoked=1 WHERE id=?').run(id);}
 list(){return this.db.prepare('SELECT id,title,permission,expiresAt,revoked FROM spaces ORDER BY rowid DESC LIMIT 100').all();}
}
