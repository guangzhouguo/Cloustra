import {randomUUID} from 'node:crypto';
import {closeSync,constants,existsSync,lstatSync,openSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {z} from 'zod';
import type {preparedWebArchiveSchema} from '../../shared/remote/mail.js';
import {sameLetter} from '../../shared/webmail-identity.js';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {MailError} from './errors.js';

type Snapshot=z.infer<typeof preparedWebArchiveSchema>;
type Room=Pick<Snapshot,'provider'|'address'>&{id:string;updatedAt:number};
type Body=NonNullable<Snapshot['message']>;
type Summary=Snapshot['rows'][number];
const sameSummary=(a:Summary,b:Summary)=>sameLetter(a,b)&&a.hasAttachments===b.hasAttachments;
const pageSize=20;
const missing=()=>new MailError('主机尚未保存这封邮件或对应收件箱。',404);

// One archive per host, accessible only through the authenticated mail API.
// These rooms carry no credentials and never become protocol or Agent accounts.
export class WebArchive {
 private connection?:DatabaseSync;
 private closed=false;
 constructor(private readonly directory:string){}
 private get db(){
  if(this.closed)throw new MailError('主机邮件归档已关闭。',503);
  return this.connection??=this.open();
 }
 private open(){
  const {directory}=this;
  secureDirectory(directory);
  const unsafe=()=>new MailError('主机邮件归档路径不可用。',503);
  if(!privatePath(directory)||!lstatSync(directory).isDirectory())throw unsafe();
  const file=join(directory,'web-archive.sqlite');
  for(const suffix of ['','-wal','-shm','-journal']){
   const path=file+suffix;
   if(!existsSync(path))continue;
   const info=lstatSync(path);
   if(!info.isFile()||info.nlink!==1||!privatePath(path,info))throw unsafe();
  }
  closeSync(openSync(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600));
  const db=new DatabaseSync(file);
  try{
   db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS rooms(
     id TEXT PRIMARY KEY,provider TEXT NOT NULL,address TEXT NOT NULL,updatedAt INTEGER NOT NULL,
     folder TEXT NOT NULL,total INTEGER,UNIQUE(provider,address));
   CREATE TABLE IF NOT EXISTS letters(
     room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
     key TEXT NOT NULL,position INTEGER NOT NULL,summary TEXT NOT NULL,
     PRIMARY KEY(room,key));
   CREATE TABLE IF NOT EXISTS pending_views(
     room TEXT NOT NULL,key TEXT NOT NULL,PRIMARY KEY(room,key),
     FOREIGN KEY(room,key) REFERENCES letters(room,key) ON DELETE CASCADE);
   CREATE TABLE IF NOT EXISTS bodies(
     room TEXT NOT NULL,key TEXT NOT NULL,size INTEGER NOT NULL,body TEXT NOT NULL,
     PRIMARY KEY(room,key),FOREIGN KEY(room,key) REFERENCES letters(room,key) ON DELETE CASCADE);`);
   // Version zero contains the original ordered, 100-row snapshots. Keep
   // their positions and bodies. Only this migration scans all old rows.
   if(db.prepare('PRAGMA user_version').get()?.user_version===0){
    db.exec(`BEGIN IMMEDIATE;
     ALTER TABLE rooms ADD COLUMN stored INTEGER NOT NULL DEFAULT 0;
     UPDATE rooms SET stored=(SELECT COUNT(*) FROM letters WHERE room=rooms.id);
     ALTER TABLE letters ADD COLUMN cursor TEXT;
     UPDATE letters SET cursor=lower(hex(randomblob(16)));
     CREATE UNIQUE INDEX letters_cursor ON letters(room,cursor);
     CREATE UNIQUE INDEX letters_position ON letters(room,position);
     CREATE TRIGGER count_insert AFTER INSERT ON letters BEGIN
       UPDATE rooms SET stored=stored+1 WHERE id=NEW.room;
     END;
     CREATE TRIGGER count_delete AFTER DELETE ON letters BEGIN
       UPDATE rooms SET stored=stored-1 WHERE id=OLD.room;
     END;
     CREATE TABLE cache_size(bytes INTEGER NOT NULL);
     INSERT INTO cache_size SELECT COALESCE(SUM(size),0) FROM bodies;
     CREATE TRIGGER bytes_insert AFTER INSERT ON bodies BEGIN UPDATE cache_size SET bytes=bytes+NEW.size; END;
     CREATE TRIGGER bytes_delete AFTER DELETE ON bodies BEGIN UPDATE cache_size SET bytes=bytes-OLD.size; END;
     PRAGMA user_version=1;
     COMMIT;`);
   }
   return db;
  }catch(error){db.close();throw error;}
 }
 close(){
  if(this.closed)return;
  this.closed=true;
  this.connection?.close();
 }
 // Scope the town badge to the recent inbox. Old partial snapshots must
 // not indefinitely signal an unread message that has left the first page.
 recentUnread(id:string):number{
  return Number(this.db.prepare(`SELECT count(*) AS unread FROM (
    SELECT summary FROM letters WHERE room=? ORDER BY position LIMIT ?
   ) WHERE json_extract(summary,'$.unread')=1`).get(id,pageSize)?.unread??0);
 }
 list():Room[]{
  return this.db.prepare('SELECT id,provider,address,updatedAt FROM rooms ORDER BY updatedAt DESC').all() as unknown as Room[];
 }
 read(id:string,cursor?:string,prepared=false){
  const room=this.db.prepare('SELECT folder,total,updatedAt,stored FROM rooms WHERE id=?').get(id);
  if(!room)throw missing();
  // Resolve the opaque anchor inside this room. A new first page may have
  // shifted the prefix, so seek from the letter itself, never a page offset.
  const anchor=cursor===undefined?undefined:
   this.db.prepare('SELECT position FROM letters WHERE room=? AND cursor=?').get(id,cursor);
  if(cursor!==undefined&&!anchor)throw new MailError('邮件列表已变化，请刷新后继续。',409);
  const letters=this.db.prepare(`SELECT letters.key,summary,cursor,size,size IS NOT NULL AS present
   FROM letters LEFT JOIN bodies USING(room,key)
   WHERE letters.room=? AND position>? ORDER BY position LIMIT ?`)
   .all(id,Number(anchor?.position??Number.MIN_SAFE_INTEGER),pageSize+1);
  const nextCursor=letters.length>pageSize?String(letters[pageSize-1].cursor):undefined;
  const page=letters.slice(0,pageSize);
  // Optional page bundle. Use the same ordered index for summaries and
  // bodies and bound the work before decoding any (possibly large) JSON.
  // A body outside the budget remains addressable by its normal endpoint.
  const bodies:Body[]=[];
  if(prepared){
   let budget=512*1024;
   const body=this.db.prepare('SELECT body FROM bodies WHERE room=? AND key=?');
   for(const row of page){
    if(!row.present||Number(row.size)>budget)continue;
    const value=body.get(id,row.key)?.body;
    if(typeof value!=='string')continue;
    bodies.push(JSON.parse(value) as Body);
    budget-=Number(row.size);
   }
  }
  return {...(prepared?{bodies}:{}),folder:String(room.folder),updatedAt:Number(room.updatedAt),stored:Number(room.stored),
   ...(room.total===null?{}:{total:Number(room.total)}),...(nextCursor?{nextCursor}:{}),
   rows:page.map(item=>JSON.parse(String(item.summary)) as Summary),
   saved:page.filter(item=>item.present).map(item=>String(item.key))};
 }
 summary(id:string,key:string):Summary|undefined{
  const row=this.db.prepare('SELECT summary FROM letters WHERE room=? AND key=?').get(id,key);
  return row?.summary?JSON.parse(String(row.summary)) as Summary:undefined;
 }
 message(id:string,key:string):Body{
  const entry=this.db.prepare('SELECT body FROM bodies WHERE room=? AND key=?').get(id,key);
  if(!entry?.body)throw missing();
  return JSON.parse(String(entry.body)) as Body;
 }
 // Compare the visible inbox, never the raw unread bit of an outstanding
 // receipt. A positive read can acknowledge the receipt even if the visible
 // list did not change. It needs no room revision or notification.
 reconcileViews(id:string,rows:Summary[],confirmedRead:ReadonlySet<string>){
  const pending=this.db.prepare(`SELECT l.summary FROM pending_views v JOIN letters l USING(room,key)
   WHERE v.room=? AND v.key IN (SELECT value FROM json_each(?))`).all(id,JSON.stringify(rows.map(r=>r.key)));
  if(!pending.length)return rows;
  const seen=new Map(pending.map(item=>{
   const prior=JSON.parse(String(item.summary)) as Summary;
   return [prior.key,prior];
  }));
  const confirmed:string[]=[];
  const visible=rows.map(row=>{
   const old=seen.get(row.key);
   if(!old||!sameSummary(old,row))return row;
   if(!row.unread&&confirmedRead.has(row.key))confirmed.push(row.key);
   return row.unread?{...row,unread:false}:row;
  });
  if(confirmed.length)this.db.prepare('DELETE FROM pending_views WHERE room=? AND key IN (SELECT value FROM json_each(?))')
   .run(id,JSON.stringify(confirmed));
  return visible;
 }
 save(input:Snapshot,confirmedRead?:ReadonlySet<string>):Room{
  const {provider,folder,rows,total,message}=input,address=input.address.toLowerCase();
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const previous=this.db.prepare('SELECT id,updatedAt,total FROM rooms WHERE provider=? AND address=?').get(provider,address);
   // A cached reader may finish after a room was removed, or after the
   // provider reused a key. A view receipt cannot create or reorder mail.
   if(input.viewedIn){
    if(previous?.id!==input.viewedIn)throw missing();
    const row=rows[0];
    const result=this.db.prepare(`SELECT l.summary FROM letters l JOIN bodies b USING(room,key)
     WHERE l.room=? AND l.key=?`).get(previous.id,row.key);
    if(!result)throw missing();
    const old=JSON.parse(String(result.summary)) as Summary;
    if(!sameSummary(old,row))throw missing();
    if(old.unread)this.db.prepare('INSERT OR IGNORE INTO pending_views(room,key) VALUES(?,?)').run(previous.id,row.key);
   }
   if(!previous&&Number(this.db.prepare('SELECT COUNT(*) AS n FROM rooms').get()!.n)>=32)
    throw new MailError('主机已保存 32 个网页邮箱，请先移除不用的房间。',409);
   const id=previous?String(previous.id):randomUUID(),updatedAt=Math.max(Date.now(),Number(previous?.updatedAt??0)+1);
   const count=message&&previous?previous.total:total??previous?.total??null;
   this.db.prepare(`INSERT INTO rooms(id,provider,address,updatedAt,folder,total) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET updatedAt=excluded.updatedAt,folder=excluded.folder,total=excluded.total`)
    .run(id,provider,address,updatedAt,folder,count);

   // Only a fresh list can redefine the head. An older viewport overlaps
   // previous pages, and a body reply may refer to a much older snapshot.
   const front=!input.older&&!message;
   const batch=message&&previous?rows.filter(row=>row.key===message.key):rows;
   const head=front?this.db.prepare('SELECT key FROM letters WHERE room=? ORDER BY position LIMIT ?').all(id,batch.length):[];
   const prepend=front&&batch.some((row,i)=>head[i]?.key!==row.key);
   const edge=this.db.prepare(prepend?'SELECT MIN(position) AS n FROM letters WHERE room=?':
    'SELECT MAX(position) AS n FROM letters WHERE room=?').get(id);
   let position=Number(edge?.n??0)+(prepend?-batch.length:1);
   const find=this.db.prepare(`SELECT position,summary,v.key AS viewed FROM letters
    LEFT JOIN pending_views v USING(room,key) WHERE letters.room=? AND letters.key=?`);
   const clearView=this.db.prepare('DELETE FROM pending_views WHERE room=? AND key=?');
   const store=this.db.prepare(`INSERT INTO letters(room,key,position,summary,cursor) VALUES(?,?,?,?,lower(hex(randomblob(16))))
     ON CONFLICT(room,key) DO UPDATE SET position=excluded.position,summary=excluded.summary,
     cursor=CASE WHEN ? THEN excluded.cursor ELSE letters.cursor END`);
   const dropBody=this.db.prepare('DELETE FROM bodies WHERE room=? AND key=?');
   for(const row of batch){
    const item=find.get(id,row.key);
    const rank=prepend||!item?position++:Number(item.position);
    const old=item?JSON.parse(String(item.summary)) as Summary:undefined;
    // Body writes can carry a stale flag. Only a provider list may acknowledge
    // the local view. Recycled keys and changed summaries never inherit it.
    const pending=!!item?.viewed&&old&&sameSummary(old,row);
    const acknowledged=!message&&!input.viewedIn&&!row.unread&&(!confirmedRead||confirmedRead.has(row.key));
    if(item?.viewed&&(!pending||acknowledged))clearView.run(id,row.key);
    const serialized=JSON.stringify(message&&old?{...row,unread:old.unread}:pending?{...row,unread:false}:row);
    if(item&&item.summary===serialized&&item.position===rank)continue;
    const changed=!!old&&!sameLetter(old,row);
    if(changed&&message)throw new MailError('邮件摘要已变化，请刷新后重试。',409);
    if(changed)dropBody.run(id,row.key);
    store.run(id,row.key,rank,serialized,Number(changed));
   }
   // Absence from a partial page never proves deletion. A complete inbox
   // snapshot is authoritative, including an explicitly empty inbox.
   if(front&&total===batch.length){
    this.db.prepare(`DELETE FROM letters WHERE room=? AND position>=(
     SELECT position FROM letters WHERE room=? ORDER BY position LIMIT 1 OFFSET ?)`).run(id,id,batch.length);
   }
   if(message){
    // A legacy viewer can submit a text-only copy after host enrichment.
    // Keep the verified presentation only for the exact same body.
    let value=message;
    if(!message.rich){
     const stored=this.db.prepare('SELECT body FROM bodies WHERE room=? AND key=?').get(id,message.key);
     if(stored){
      const prior=JSON.parse(String(stored.body)) as Body;
      if(prior.rich&&prior.key===message.key&&prior.subject===message.subject&&prior.from===message.from&&
       prior.date===message.date&&prior.text===message.text)value={...message,rich:prior.rich};
     }
    }
    const serialized=JSON.stringify(value);
    dropBody.run(id,message.key);
    this.db.prepare('INSERT INTO bodies(room,key,size,body) VALUES(?,?,?,?)')
     .run(id,message.key,Buffer.byteLength(serialized),serialized);
    // Evict oldest bodies only when the host-wide byte counter exceeds 64 MiB.
    const bytes=this.db.prepare('SELECT bytes FROM cache_size');
    const evict=this.db.prepare('DELETE FROM bodies WHERE rowid=(SELECT MIN(rowid) FROM bodies)');
    while(Number(bytes.get()?.bytes)>67108864&&evict.run().changes){}
   }
   this.db.exec('COMMIT');
   return {id,provider,address,updatedAt};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 remove(id:string){this.db.prepare('DELETE FROM rooms WHERE id=?').run(id);}
}
