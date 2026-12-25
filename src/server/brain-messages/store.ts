import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {DatabaseSync} from 'node:sqlite';
import {constants,closeSync,lstatSync,existsSync,openSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {InboxItem} from '../../shared/account-inbox.js';
import type {SocialMessage,SocialHistory} from '../../shared/account-social.js';
import {brainCanonical,brainDeliverySchema,brainMessageSchema,brainUuid,type BrainDelivery,type BrainKey} from '../../shared/brain-messages.js';
import {createBrainKey,openBrainMessage} from '../../shared/brain-message-crypto.js';

const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
function checkPrivate(path:string,directory:boolean){const s=lstatSync(path);if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile()||s.nlink!==1)||!privatePath(path,s))throw fail('主机消息存储权限不正确。');}
const digest=(value:unknown)=>createHash('sha256').update(brainCanonical(value)).digest('hex');
export class BrainMessageStore {
 private db:DatabaseSync;private closed=false;private generating?:Promise<BrainKey>;
 constructor(private options:{dataDir:string;accountId:string;brainId:string}){
  brainUuid.parse(options.accountId);brainUuid.parse(options.brainId);
  const root=join(options.dataDir,'account-messages'),directory=join(root,options.accountId);
  if(!existsSync(root))secureDirectory(root);checkPrivate(root,true);if(!existsSync(directory))secureDirectory(directory);checkPrivate(directory,true);
  const path=join(directory,'messages.sqlite');try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600));}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}checkPrivate(path,false);
  this.db=new DatabaseSync(path);this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS identity(accountId TEXT PRIMARY KEY,brainId TEXT NOT NULL,keys TEXT);
   CREATE TABLE IF NOT EXISTS messages(seq INTEGER UNIQUE NOT NULL,id TEXT NOT NULL,authorId TEXT NOT NULL,threadId TEXT NOT NULL,text TEXT NOT NULL,createdAt INTEGER NOT NULL,PRIMARY KEY(authorId,id));
   CREATE INDEX IF NOT EXISTS thread_messages ON messages(threadId,seq);
   CREATE TABLE IF NOT EXISTS inbox_archive(seq INTEGER PRIMARY KEY,threadId TEXT NOT NULL,authorId TEXT NOT NULL,
    id TEXT NOT NULL,packet TEXT NOT NULL,UNIQUE(authorId,id));
   CREATE INDEX IF NOT EXISTS inbox_archive_thread ON inbox_archive(threadId,seq);
   CREATE TABLE IF NOT EXISTS read_cursors(threadId TEXT PRIMARY KEY,seq INTEGER NOT NULL);`);
  this.db.prepare('INSERT OR IGNORE INTO identity(accountId,brainId) VALUES(?,?)').run(options.accountId,options.brainId);
  if(this.db.prepare('SELECT brainId FROM identity WHERE accountId=?').get(options.accountId)?.brainId!==options.brainId){this.db.close();throw fail('主机身份已变化，请先迁移密钥与记录。');}
 }
 archive(items:InboxItem[]){
  const insert=this.db.prepare('INSERT OR IGNORE INTO inbox_archive(seq,threadId,authorId,id,packet) VALUES(?,?,?,?,?)');
  const saved=this.db.prepare('SELECT packet FROM inbox_archive WHERE seq=?');
  this.tx(()=>{
   for(const i of items){
    if(i.wrap.recipientId!==this.options.accountId)throw fail('账号不匹配。',403);
    const {seq,threadId,authorId,id}=i.message,packet=brainCanonical(i);
    if(!insert.run(seq,threadId,authorId,id,packet).changes&&saved.get(seq)?.packet!==packet)throw fail('归档消息冲突。');
   }
  });
  return {count:items.length,digest:digest(items),saved:true};
 }
 archiveHistory(thread:string,joined:number,before:number){
  const rows=this.db.prepare('SELECT packet FROM inbox_archive WHERE threadId=? AND seq>=? AND seq<? ORDER BY seq DESC LIMIT 51')
    .all(thread,joined,before);
  return {items:rows.slice(0,50).map(r=>JSON.parse(String(r.packet))),more:rows.length>50};
 }
 async key():Promise<BrainKey>{
  const saved=this.db.prepare('SELECT keys FROM identity WHERE accountId=?').get(this.options.accountId)?.keys;
  if(saved)return JSON.parse(String(saved)).publicKey;
  if(!this.generating)this.generating=createBrainKey(this.options.accountId,this.options.brainId).then(keys=>{this.db.prepare('UPDATE identity SET keys=? WHERE accountId=? AND keys IS NULL').run(JSON.stringify(keys),this.options.accountId);return JSON.parse(String(this.db.prepare('SELECT keys FROM identity WHERE accountId=?').get(this.options.accountId)!.keys)).publicKey;}).finally(()=>{this.generating=undefined;});
  return this.generating;
 }
 private tx<T>(fn:()=>T){this.db.exec('BEGIN IMMEDIATE');try{const result=fn();this.db.exec('COMMIT');return result;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 private save(message:SocialMessage){
  const prior=this.db.prepare('SELECT * FROM messages WHERE authorId=? AND id=?').get(message.authorId,message.id);
  if(prior){if(brainCanonical(prior)!==brainCanonical(message))throw fail('消息编号已保存为其他内容。');return;}
  this.db.prepare('INSERT INTO messages(seq,id,authorId,threadId,text,createdAt) VALUES(?,?,?,?,?,?)').run(message.seq,message.id,message.authorId,message.threadId,message.text,message.createdAt);
 }
 async receive(input:BrainDelivery){
  const {message,envelope}=brainDeliverySchema.parse(input),key=await this.key();
  if(envelope.recipientId!==this.options.accountId||envelope.keyId!==key.keyId)throw fail('投递目标与主机不匹配。',403);
  const keys=JSON.parse(String(this.db.prepare('SELECT keys FROM identity WHERE accountId=?').get(this.options.accountId)!.keys));
  const content=await openBrainMessage(envelope,keys.privateJwk);
  if(message.id!==content.id||message.threadId!==content.threadId||message.authorId!==content.authorId)throw fail('投递元数据不匹配。');
  this.tx(()=>this.save(brainMessageSchema.parse({...message,...content})));
  return {seq:message.seq,id:message.id,authorId:message.authorId,saved:true as const};
 }
 importHistory(input:SocialMessage[]){const rows=z.array(brainMessageSchema).max(100).parse(input);this.tx(()=>{for(const m of rows)this.save(m);});return this.verify(rows);}
 verify(input:SocialMessage[]){const rows=z.array(brainMessageSchema).max(100).parse(input),saved=rows.map(m=>this.db.prepare('SELECT * FROM messages WHERE authorId=? AND id=?').get(m.authorId,m.id));return {count:rows.length,digest:digest(rows),matched:digest(rows)===digest(saved)};}
 history(threadId:string,input:{before?:number;limit?:number;joinedSeq?:number}={}):SocialHistory{
  brainUuid.parse(threadId);const limit=z.number().int().min(1).max(100).parse(input.limit??50),before=z.number().int().positive().parse(input.before??Number.MAX_SAFE_INTEGER),start=z.number().int().nonnegative().parse(input.joinedSeq??0);
  const rows=this.db.prepare('SELECT * FROM messages WHERE threadId=? AND seq>=? AND seq<? ORDER BY seq DESC LIMIT ?').all(threadId,start,before,limit+1) as unknown as SocialMessage[];
  return {messages:rows.slice(0,limit).reverse(),hasMore:rows.length>limit};
 }
 read(threadId:string,seq:number){brainUuid.parse(threadId);z.number().int().nonnegative().parse(seq);if(seq&&!this.db.prepare('SELECT 1 FROM messages WHERE threadId=? AND seq=?').get(threadId,seq))throw fail('消息尚未在主机保存。');this.db.prepare('INSERT INTO read_cursors VALUES(?,?) ON CONFLICT(threadId) DO UPDATE SET seq=MAX(seq,excluded.seq)').run(threadId,seq);return {readSeq:Number(this.db.prepare('SELECT seq FROM read_cursors WHERE threadId=?').get(threadId)!.seq)};}
 summaries(threads:Array<{threadId:string;joinedSeq:number;readSeq:number}>){
  const accountId=this.options.accountId;
  return threads.map(t=>{brainUuid.parse(t.threadId);const readSeq=Math.max(t.readSeq,Number(this.db.prepare('SELECT seq FROM read_cursors WHERE threadId=?').get(t.threadId)?.seq??0));
   const lastMessage=this.history(t.threadId,{joinedSeq:t.joinedSeq,limit:1}).messages.at(-1)??null;
   const unread=Number(this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE threadId=? AND seq>=? AND seq>? AND authorId<>?').get(t.threadId,t.joinedSeq,readSeq,accountId)!.n);
   return {threadId:t.threadId,lastMessage,unread,readSeq};
  });
 }
 close(){if(this.closed)return;this.closed=true;this.db.close();}
}
