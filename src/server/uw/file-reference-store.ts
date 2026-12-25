import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync,chmodSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import type {FileLibraryItem} from '../../shared/file-library.js';
export type FileReference=Pick<FileLibraryItem,'name'|'kind'|'sourcePath'|'available'|'size'|'updatedAt'|'apps'|'delivered'>;
export const fileReferenceId=(threadId:string,path:string)=>'agent:'+createHash('sha256').update(JSON.stringify([threadId,path])).digest('hex');
const location=(directory:string)=>join(directory,'catalog.sqlite');
function records(db:DatabaseSync,threads?:ReadonlySet<string>,id?:string):FileLibraryItem[]{
 if(threads?.size===0)return [];
 const where=id?' WHERE id=?':threads?` WHERE thread_id IN (${[...threads].map(()=>'?').join(',')})`:'';
 const columns=new Set(db.prepare('PRAGMA table_info(references_index)').all().map(column=>column.name));
 const metadata=['apps','delivered'].map(name=>columns.has(name)?name:'NULL AS '+name).join(',');
 return (db.prepare('SELECT thread_id,name,kind,path,size,available,updated_at,'+metadata+' FROM references_index'+where+' ORDER BY rowid DESC').all(...(id?[id]:threads?[...threads]:[])) as Array<{thread_id:string;name:string;kind:FileLibraryItem['kind'];path:string;size:number|null;available:number;updated_at:string|null;apps:string|null;delivered:number|null}>).map(row=>{
  let apps:string[]|undefined;try{const value=row.apps&&row.apps.length<=4096?JSON.parse(row.apps):null;if(Array.isArray(value)&&value.length<=64&&value.every(item=>typeof item==='string'&&item.length<=80))apps=value;}catch{/* Older or invalid enrichment is repaired by background registration. */}
  return {id:fileReferenceId(row.thread_id,row.path),threadId:row.thread_id,origin:'agent',name:row.name,kind:row.kind,sourcePath:row.path,available:!!row.available,...(row.size!==null?{size:row.size}:{}),...(row.updated_at?{updatedAt:row.updated_at}:{}),...(apps?{apps}:{}),...(row.delivered===1?{delivered:true}:{})};
 });
}
/** Permanent file registration metadata, separate from disposable preview caches. */
export function readFileReferenceScope(directory:string,threads?:ReadonlySet<string>,id?:string):FileLibraryItem[]{
 if(!existsSync(location(directory)))return [];
 const db=new DatabaseSync(location(directory),{readOnly:true});try{return records(db,threads,id);}finally{db.close();}
}
export function readFileReferences(directory:string,threadId:string):{references:FileReference[];exists:boolean}{
 if(!existsSync(location(directory)))return {references:[],exists:false};
 const db=new DatabaseSync(location(directory),{readOnly:true});try{db.exec('PRAGMA query_only=ON; BEGIN');return {references:records(db,new Set([threadId])),exists:!!db.prepare('SELECT 1 FROM registered_threads WHERE thread_id=?').get(threadId)};}finally{db.close();}
}
async function updateIndex<T>(directory:string,write:(db:DatabaseSync)=>T):Promise<T>{
 await mkdir(directory,{recursive:true,mode:0o700});const db=new DatabaseSync(location(directory));chmodSync(location(directory),0o600);
 try{
  db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=1000;
   CREATE TABLE IF NOT EXISTS registered_threads(thread_id TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS references_index(thread_id TEXT NOT NULL,path TEXT NOT NULL,id TEXT,name TEXT NOT NULL,kind TEXT NOT NULL,size INTEGER,available INTEGER NOT NULL,updated_at TEXT,PRIMARY KEY(thread_id,path)); BEGIN IMMEDIATE;`);
  // Additive upgrade for an earlier metadata index; neither sources nor identities change.
  const columns=new Set(db.prepare('PRAGMA table_info(references_index)').all().map(column=>column.name));
  if(!columns.has('id'))db.exec('ALTER TABLE references_index ADD COLUMN id TEXT');
  if(!columns.has('apps'))db.exec('ALTER TABLE references_index ADD COLUMN apps TEXT');
  if(!columns.has('delivered'))db.exec('ALTER TABLE references_index ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0');
  const updateId=db.prepare('UPDATE references_index SET id=? WHERE thread_id=? AND path=?');
  for(const row of db.prepare('SELECT thread_id,path FROM references_index WHERE id IS NULL').all())updateId.run(fileReferenceId(String(row.thread_id),String(row.path)),row.thread_id,row.path);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS references_identity ON references_index(id)');
  const value=write(db);db.exec('COMMIT');return value;
 }finally{db.close();}
}
/** A historical link can only classify an existing registration, never admit a new path. */
export async function markFileDeliveries(directory:string,threadId:string,paths:string[]):Promise<boolean>{
 if(!paths.length||!existsSync(location(directory)))return false;
 return updateIndex(directory,db=>{
  const update=db.prepare('UPDATE references_index SET delivered=1 WHERE thread_id=? AND path=? AND delivered=0');
  let changed=false;
  for(const path of paths)if(update.run(threadId,path).changes)changed=true;
  return changed;
 });
}
export async function writeFileReferences(directory:string,threadId:string,references:FileReference[],initialize=false):Promise<{references:FileReference[];changed:boolean}>{
 return updateIndex(directory,db=>{
  let changed=false;
  if(initialize||references.length)changed=db.prepare('INSERT OR IGNORE INTO registered_threads VALUES (?)').run(threadId).changes>0;
  // A later patch or metadata refresh does not revoke a delivery for this owner and path.
  const insert=db.prepare(`INSERT INTO references_index(thread_id,path,id,name,kind,size,available,updated_at,apps,delivered) VALUES (?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(thread_id,path) DO UPDATE SET name=excluded.name,kind=excluded.kind,size=excluded.size,available=excluded.available,updated_at=excluded.updated_at,apps=COALESCE(excluded.apps,references_index.apps),delivered=MAX(references_index.delivered,excluded.delivered)
   WHERE name IS NOT excluded.name OR kind IS NOT excluded.kind OR size IS NOT excluded.size OR available IS NOT excluded.available OR updated_at IS NOT excluded.updated_at OR (excluded.apps IS NOT NULL AND apps IS NOT excluded.apps) OR delivered<excluded.delivered`);
  for(const file of references)if(insert.run(threadId,file.sourcePath,fileReferenceId(threadId,file.sourcePath),file.name,file.kind,file.size??null,Number(file.available),file.updatedAt??null,file.apps?JSON.stringify([...new Set(file.apps)].sort()):null,Number(file.delivered===true)).changes)changed=true;
  return {references:records(db,new Set([threadId])),changed};
 });
}
