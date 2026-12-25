import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {DatabaseSync} from 'node:sqlite';
import {constants,closeSync,chmodSync,lstatSync,existsSync,openSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {MailDraft,MailDraftInput,MailMessage,MailSendReceipt} from '../../shared/mail.js';
import type {InboxSnapshot,StoredMailAccount} from './types.js';
import {MailError} from './errors.js';

type AccountRow={payload:string;removing:number};
type SendRow={payload:string;fingerprint:string};
export class MailStore {
 private db:DatabaseSync;
 private closed=false;
 constructor(directory:string){
  if(!existsSync(directory))secureDirectory(directory);
  const folder=lstatSync(directory);
  if(!folder.isDirectory()||folder.isSymbolicLink()||!privatePath(directory,folder))throw new MailError('邮箱数据目录不可用。',503);
  chmodSync(directory,0o700);
  const filename=join(directory,'mail.sqlite');
  if(existsSync(filename)){const existing=lstatSync(filename);if(!existing.isFile()||existing.nlink!==1||!privatePath(filename,existing))throw new MailError('邮箱数据文件不可用。',503);}
  const handle=openSync(filename,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);closeSync(handle);
  this.db=new DatabaseSync(filename);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS mail_accounts(id TEXT PRIMARY KEY,payload TEXT NOT NULL,removing INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS mail_drafts(id TEXT PRIMARY KEY,account TEXT NOT NULL,payload TEXT NOT NULL,updated TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS mail_sends(id TEXT PRIMARY KEY,account TEXT NOT NULL,fingerprint TEXT NOT NULL,payload TEXT NOT NULL,frozen TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS mail_inbox(account TEXT PRIMARY KEY REFERENCES mail_accounts(id) ON DELETE CASCADE,revision INTEGER NOT NULL,payload TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS mail_inbox_body(account TEXT REFERENCES mail_accounts(id) ON DELETE CASCADE,folder TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(account,folder,id));
   CREATE TABLE IF NOT EXISTS mail_cache(account TEXT NOT NULL,key TEXT NOT NULL,payload TEXT NOT NULL,saved TEXT NOT NULL,touched TEXT NOT NULL,size INTEGER NOT NULL,PRIMARY KEY(account,key));
   CREATE INDEX IF NOT EXISTS mail_draft_account ON mail_drafts(account,updated);
   CREATE INDEX IF NOT EXISTS mail_cache_lru ON mail_cache(touched);`);
  chmodSync(filename,0o600);
  for(const row of this.db.prepare('SELECT id,payload FROM mail_sends').all() as unknown as Array<{id:string;payload:string}>){
   const value=JSON.parse(row.payload) as MailSendReceipt;
   if(value.status==='sending')this.finishSend(row.id,'uncertain','主机已重新启动，请核对邮箱中的已发送记录。');
  }
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
 private transaction<T>(work:()=>T):T{
  this.db.exec('BEGIN IMMEDIATE');
  try{const value=work();this.db.exec('COMMIT');return value;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 accounts():StoredMailAccount[]{
  return (this.db.prepare('SELECT payload FROM mail_accounts WHERE removing=0 ORDER BY rowid DESC').all() as unknown as Array<{payload:string}>).map(row=>JSON.parse(row.payload));
 }
 account(id:string):StoredMailAccount|null{
  const row=this.db.prepare('SELECT payload FROM mail_accounts WHERE id=?').get(id) as {payload:string}|undefined;
  return row?JSON.parse(row.payload):null;
 }
 assertAccount(id:string,revision?:number):StoredMailAccount{
  const row=this.db.prepare('SELECT payload,removing FROM mail_accounts WHERE id=?').get(id) as AccountRow|undefined;
  if(!row)throw new MailError('邮箱连接不存在。',404);
  if(row.removing)throw new MailError('正在移除此邮箱连接。',409);
  const value=JSON.parse(row.payload) as StoredMailAccount;
  if(revision!==undefined&&value.revision!==revision)throw new MailError('邮箱连接已变化，请重新打开。',409);
  return value;
 }
 putAccount(account:StoredMailAccount){
  this.db.prepare('INSERT INTO mail_accounts(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(account.id,JSON.stringify(account));
 }
 findAccount(provider:StoredMailAccount['provider'],address:string){
  const row=this.db.prepare("SELECT payload,removing FROM mail_accounts WHERE json_extract(payload,'$.provider')=? AND lower(json_extract(payload,'$.address'))=? LIMIT 1").get(provider,address.toLowerCase()) as AccountRow|undefined;
  if(row?.removing)throw new MailError('正在移除此邮箱连接。',409);
  return row?JSON.parse(row.payload) as StoredMailAccount:undefined;
 }
 setLoginStatus(account:StoredMailAccount,message?:string){
  this.transaction(()=>{
   const current=this.assertAccount(account.id,account.revision);
   current.status=message?'needs-login':'ready';
   if(message)current.lastError=message;else delete current.lastError;
   this.putAccount(current);
  });
 }
 private assertNotSending(id:string){
  if(this.db.prepare("SELECT 1 FROM mail_sends WHERE account=? AND json_extract(payload,'$.status')='sending' LIMIT 1").get(id))
   throw new MailError('此邮箱有正在发送的邮件，请先核对发送结果。',409);
 }
 reconnect(previous:StoredMailAccount,credentialId:string,authMethod:StoredMailAccount['authMethod']){
  return this.transaction(()=>{
   const current=this.assertAccount(previous.id,previous.revision);
   if(current.status!=='needs-login'||current.credentialId!==previous.credentialId||current.provider!==previous.provider||current.address!==previous.address)
    throw new MailError('邮箱连接已变化，请重新打开。',409);
   this.assertNotSending(current.id);
   const next:StoredMailAccount={...current,credentialId,authMethod,status:'ready',revision:current.revision+1,updatedAt:new Date().toISOString()};
   delete next.lastError;
   this.putAccount(next);
   this.keepInbox(current,next);
   return next;
  });
 }
 private keepInbox(current:StoredMailAccount,next:StoredMailAccount){
  // The same mailbox retains its bodies. A new observer supplies a fresh IMAP cursor.
  this.db.prepare("UPDATE mail_inbox SET revision=?,payload=json_set(payload,'$.page.cursor',null) WHERE account=? AND revision=?")
   .run(next.revision,current.id,current.revision);
  this.db.prepare("UPDATE mail_cache SET key=?||substr(key,instr(key,':')) WHERE account=? AND key LIKE ? AND key NOT LIKE ?")
   .run(String(next.revision),current.id,current.revision+':%',current.revision+':list:%');
 }
 setAgent(id:string,enabled:boolean):StoredMailAccount{
  return this.transaction(()=>{
   const account=this.assertAccount(id);
   const next={...account,agentEnabled:enabled,revision:account.revision+1,updatedAt:new Date().toISOString()};
   this.putAccount(next);
   if(account.provider==='qq'||account.provider==='gmail')this.keepInbox(account,next);
   return next;
  });
 }
 markRemoving(id:string){
  this.transaction(()=>{
   this.assertAccount(id);
   this.assertNotSending(id);
   this.db.prepare('UPDATE mail_accounts SET removing=1 WHERE id=?').run(id);
  });
 }
 isRemoving(id:string){return this.db.prepare('SELECT removing FROM mail_accounts WHERE id=?').get(id)?.removing===1;}
 removeAccount(id:string){
  this.transaction(()=>{
   this.db.prepare('DELETE FROM mail_cache WHERE account=?').run(id);
   this.db.prepare('DELETE FROM mail_drafts WHERE account=?').run(id);
   this.db.prepare("UPDATE mail_sends SET frozen='{}' WHERE account=?").run(id);
   this.db.prepare('DELETE FROM mail_accounts WHERE id=?').run(id);
  });
 }
 draft(id:string):MailDraft|null{
  const row=this.db.prepare('SELECT payload FROM mail_drafts WHERE id=?').get(id) as {payload:string}|undefined;
  return row?JSON.parse(row.payload):null;
 }
 drafts(accountId:string,offset=0,limit=50){
  this.assertAccount(accountId);
  const rows=this.db.prepare('SELECT payload FROM mail_drafts WHERE account=? ORDER BY updated DESC LIMIT ? OFFSET ?').all(accountId,limit,offset) as unknown as Array<{payload:string}>;
  const total=Number(this.db.prepare('SELECT COUNT(*) AS n FROM mail_drafts WHERE account=?').get(accountId)!.n);
  return {items:rows.map(row=>JSON.parse(row.payload) as MailDraft),total,nextOffset:offset+rows.length<total?offset+rows.length:null};
 }
 saveDraft(input:MailDraftInput):MailDraft{
  return this.transaction(()=>{
   this.assertAccount(input.accountId);
   const existing=input.id?this.draft(input.id):null;
   if(input.id&&!existing)throw new MailError('草稿不存在。',404);
   if(existing&&existing.accountId!==input.accountId)throw new MailError('不能改变草稿所属邮箱。',409);
   if(existing&&input.revision!==existing.revision)throw new MailError('草稿已变化，请重新读取后保存。',409);
   const value:MailDraft={id:existing?.id??randomUUID(),revision:(existing?.revision??0)+1,accountId:input.accountId,to:input.to,cc:input.cc??'',bcc:input.bcc??'',subject:input.subject,text:input.text,attachmentIds:input.attachmentIds??[],...(input.reply?{reply:input.reply}:{}),updatedAt:new Date().toISOString()};
   this.db.prepare('INSERT INTO mail_drafts(id,account,payload,updated) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated=excluded.updated').run(value.id,value.accountId,JSON.stringify(value),value.updatedAt);
   return value;
  });
 }
 send(id:string):MailSendReceipt|null{
  const row=this.db.prepare('SELECT payload FROM mail_sends WHERE id=?').get(id) as {payload:string}|undefined;
  return row?JSON.parse(row.payload):null;
 }
 sendRetry(id:string,fingerprint:string):MailSendReceipt|null{
  const row=this.db.prepare('SELECT payload,fingerprint FROM mail_sends WHERE id=?').get(id) as SendRow|undefined;
  if(!row)return null;
  if(row.fingerprint!==fingerprint)throw new MailError('此发送请求已用于其他内容。',409);
  return JSON.parse(row.payload) as MailSendReceipt;
 }
 reserveSend(receipt:MailSendReceipt,fingerprint:string,draft:MailDraft,accountRevision:number):{receipt:MailSendReceipt;created:boolean}{
  return this.transaction(()=>{
   const existing=this.db.prepare('SELECT payload,fingerprint FROM mail_sends WHERE id=?').get(receipt.requestId) as SendRow|undefined;
   if(existing){if(existing.fingerprint!==fingerprint)throw new MailError('此发送请求已用于其他内容。',409);return {receipt:JSON.parse(existing.payload),created:false};}
   for(const row of this.db.prepare('SELECT payload,frozen FROM mail_sends WHERE account=?').all(draft.accountId) as unknown as Array<{payload:string;frozen:string}>){
    const prior=JSON.parse(row.payload) as MailSendReceipt,frozen=JSON.parse(row.frozen) as Partial<MailDraft>;
    if(prior.draftId===draft.id&&frozen.revision===draft.revision&&prior.status!=='failed')throw new MailError('这版草稿已有发送记录，请先核对发送结果，不要重复发送。',409);
   }
   if(this.assertAccount(draft.accountId,accountRevision).status!=='ready')throw new MailError('请先重新授权此邮箱。',401);
   const current=this.draft(draft.id);
   if(!current||current.revision!==draft.revision)throw new MailError('草稿已变化，请重新核对。',409);
   this.db.prepare('INSERT INTO mail_sends(id,account,fingerprint,payload,frozen) VALUES(?,?,?,?,?)').run(receipt.requestId,receipt.accountId,fingerprint,JSON.stringify(receipt),JSON.stringify(draft));
   return {receipt,created:true};
  });
 }
 finishSend(id:string,status:MailSendReceipt['status'],error?:string):MailSendReceipt{
  const current=this.send(id);if(!current)throw new MailError('发送记录不存在。',404);
  if(current.status==='sent')return current;
  const value:MailSendReceipt={...current,status,updatedAt:new Date().toISOString(),...(error?{error}:{})};
  if(!error)delete value.error;
  this.db.prepare('UPDATE mail_sends SET payload=? WHERE id=?').run(JSON.stringify(value),id);return value;
 }
 // This is the bounded host inbox, independent of the short-lived request cache.
 inbox(account:StoredMailAccount):InboxSnapshot|undefined{
  const row=this.db.prepare('SELECT payload FROM mail_inbox WHERE account=? AND revision=?').get(account.id,account.revision);
  if(row)return JSON.parse(String(row.payload));
 }
 putInbox(account:StoredMailAccount,snapshot:InboxSnapshot){
  this.assertAccount(account.id,account.revision);
  const {folderId,page}=snapshot;
  if(page.items.length>30||page.items.some(item=>item.folderId!==folderId))throw new MailError('收件箱索引无效。',502);
  return this.transaction(()=>{
   this.db.prepare('INSERT OR REPLACE INTO mail_inbox(account,revision,payload) VALUES(?,?,?)').run(account.id,account.revision,JSON.stringify(snapshot));
   // Only keep bodies still referenced by this exact account, folder and UID generation.
   this.db.prepare('DELETE FROM mail_inbox_body WHERE account=? AND (folder<>? OR id NOT IN (SELECT value FROM json_each(?)))')
    .run(account.id,folderId,JSON.stringify(page.items.map(item=>item.id)));
   const saved=new Set(this.db.prepare('SELECT id FROM mail_inbox_body WHERE account=? AND folder=?').all(account.id,folderId).map(row=>row.id));
   return page.items.filter(item=>!saved.has(item.id));
  });
 }
 inboxBodyProgress(account:StoredMailAccount,snapshot:InboxSnapshot,limit:number){
  const ids=snapshot.page.items.slice(0,limit).map(item=>item.id);
  const count=this.db.prepare('SELECT COUNT(*) AS n FROM mail_inbox_body WHERE account=? AND folder=? AND id IN (SELECT value FROM json_each(?))')
   .get(account.id,snapshot.folderId,JSON.stringify(ids))!;
  return {bodyCount:Number(count.n),bodyTotal:ids.length};
 }
 putInboxBody(account:StoredMailAccount,body:MailMessage){
  const inbox=this.inbox(account);
  if(inbox?.folderId!==body.folderId||!inbox.page.items.some(item=>item.id===body.id))return false;
  this.db.prepare('INSERT OR REPLACE INTO mail_inbox_body(account,folder,id,payload) VALUES(?,?,?,?)').run(account.id,body.folderId,body.id,JSON.stringify(body));
  return true;
 }
 inboxBody(account:StoredMailAccount,folderId:string,id:string){
  const inbox=this.inbox(account);
  if(inbox?.folderId!==folderId)return;
  const item=inbox.page.items.find(m=>m.id===id);
  if(!item)return;
  const row=this.db.prepare('SELECT payload FROM mail_inbox_body WHERE account=? AND folder=? AND id=?').get(account.id,folderId,id);
  if(row)return {...JSON.parse(String(row.payload)) as MailMessage,unread:item.unread,flagged:item.flagged};
 }
 cache<T>(accountId:string,key:string):{value:T;savedAt:string}|undefined{
  const row=this.db.prepare('SELECT payload,saved FROM mail_cache WHERE account=? AND key=?').get(accountId,key) as {payload:string;saved:string}|undefined;
  if(!row)return;
  this.db.prepare('UPDATE mail_cache SET touched=? WHERE account=? AND key=?').run(new Date().toISOString(),accountId,key);
  return {value:JSON.parse(row.payload) as T,savedAt:row.saved};
 }
 putCache(accountId:string,key:string,value:unknown){
  this.assertAccount(accountId);
  const payload=JSON.stringify(value),size=Buffer.byteLength(payload),now=new Date().toISOString();
  if(size>8*1024*1024)return;
  this.db.prepare('INSERT INTO mail_cache VALUES(?,?,?,?,?,?) ON CONFLICT(account,key) DO UPDATE SET payload=excluded.payload,saved=excluded.saved,touched=excluded.touched,size=excluded.size').run(accountId,key,payload,now,now,size);
  const totals=this.db.prepare('SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS bytes FROM mail_cache').get()!;
  let count=Number(totals.count),bytes=Number(totals.bytes);
  if(count<=2000&&bytes<=64*1024*1024)return;
  for(const row of this.db.prepare('SELECT account,key,size FROM mail_cache ORDER BY touched').all() as unknown as Array<{account:string;key:string;size:number}>){
   this.db.prepare('DELETE FROM mail_cache WHERE account=? AND key=?').run(row.account,row.key);count--;bytes-=row.size;
   if(count<=2000&&bytes<=64*1024*1024)break;
  }
 }
 clearCache(accountId:string){this.db.prepare('DELETE FROM mail_cache WHERE account=?').run(accountId);}
 sends(accountId:string,offset=0,limit=30){
  this.assertAccount(accountId);
  const rows=this.db.prepare('SELECT payload FROM mail_sends WHERE account=? ORDER BY rowid DESC LIMIT ? OFFSET ?').all(accountId,limit,offset) as unknown as Array<{payload:string}>;
  const total=Number(this.db.prepare('SELECT COUNT(*) AS n FROM mail_sends WHERE account=?').get(accountId)!.n);
  return {items:rows.map(row=>JSON.parse(row.payload) as MailSendReceipt),total,nextOffset:offset+rows.length<total?offset+rows.length:null};
 }
}
