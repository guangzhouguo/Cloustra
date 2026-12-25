import type {NativeChatState} from '../../shared/uw-native-chat.js';
import {randomUUID} from 'node:crypto';
import {mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {UwChatGptConversation,UwChatGptInput,UwChatGptRequest} from '../../shared/uw-chatgpt.js';
import type {OrdinaryCreationResult} from './ordinary-creation.js';
import {SessionMemoryStore} from '../session-memory-store.js';

export interface MemoryCheckpoint {version:1;covered:number;hash:string;summary:string;updatedAt:string}
export type MemoryChannel='main'|'chat';
export interface OrdinaryCreationReceipt {sessionId:string;requestId:string;generation:string;payloadHash:string;phase:'dispatching'|'pending'|'confirmed'|'not-sent';threadId?:string}

const conflict=(message:string)=>Object.assign(Error(message),{status:409});
/** A separate store: execution adapters have no reference to this database. */
export class UwChatGptStore {
 private db:DatabaseSync;
 readonly sourcedMemory:SessionMemoryStore;
 constructor(filename:string){
  mkdirSync(dirname(filename),{recursive:true,mode:0o700});this.db=new DatabaseSync(filename);chmodSync(filename,0o600);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS chat_requests(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL,requestId TEXT NOT NULL,status TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(sessionId,requestId));
   CREATE INDEX IF NOT EXISTS chat_session ON chat_requests(sessionId);
   CREATE UNIQUE INDEX IF NOT EXISTS chat_active_session ON chat_requests(sessionId) WHERE status IN ('queued','running');
   CREATE TABLE IF NOT EXISTS chat_conversations(sessionId TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS chat_native(sessionId TEXT PRIMARY KEY,threadId TEXT UNIQUE,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS chat_memory(sessionId TEXT NOT NULL,channel TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(sessionId,channel));
   CREATE TABLE IF NOT EXISTS chat_ordinary(sessionId TEXT NOT NULL,requestId TEXT NOT NULL,generation TEXT NOT NULL,payloadHash TEXT NOT NULL,phase TEXT NOT NULL,threadId TEXT,PRIMARY KEY(sessionId,requestId));
   CREATE UNIQUE INDEX IF NOT EXISTS ordinary_active_connection ON chat_ordinary(generation) WHERE phase IN ('dispatching','pending');
   UPDATE chat_ordinary SET phase='pending' WHERE phase='dispatching';`);
  this.sourcedMemory=new SessionMemoryStore(this.db);
  for(const row of this.db.prepare("SELECT body FROM chat_requests WHERE status IN ('queued','running')").all()){
   const value=JSON.parse(String(row.body)) as UwChatGptRequest;
   if(value.source==='native-desktop'&&(value.nativeDelivery!=='not-sent'||this.native(value.sessionId)?.pending?.requestId===value.requestId))continue; // Reconcile remote delivery after restart, never replay.
   this.write({...value,status:'failed',error:'主机服务重启，此次回复已中断；没有自动重新调用模型。',updatedAt:new Date().toISOString()});
  }
 }
 native(sessionId:string):NativeChatState|null{const row=this.db.prepare('SELECT body FROM chat_native WHERE sessionId=?').get(sessionId);return row?JSON.parse(String(row.body)):null;}
 ordinaryCreation(sessionId:string,requestId:string):OrdinaryCreationReceipt|null{const row=this.db.prepare('SELECT * FROM chat_ordinary WHERE sessionId=? AND requestId=?').get(sessionId,requestId);return row?{sessionId:String(row.sessionId),requestId:String(row.requestId),generation:String(row.generation),payloadHash:String(row.payloadHash),phase:row.phase as OrdinaryCreationReceipt['phase'],...(row.threadId?{threadId:String(row.threadId)}:{})}:null;}
 claimOrdinaryCreation(input:Pick<OrdinaryCreationReceipt,'sessionId'|'requestId'|'generation'|'payloadHash'>):'claimed'|'existing'|'busy'{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const old=this.ordinaryCreation(input.sessionId,input.requestId);
   if(old){if(old.payloadHash!==input.payloadHash)throw conflict('此请求编号对应的原始消息不一致。');this.db.exec('COMMIT');return 'existing';}
   const state=this.native(input.sessionId),request=this.find(input.sessionId,input.requestId);
   if(!request||!['queued','running'].includes(request.status)||request.source!=='native-desktop'||state?.selection.kind!=='new-chat'||state.threadId||state.pending?.requestId!==input.requestId)throw conflict('普通 Chat 创建任务不匹配。');
   if(this.db.prepare("SELECT 1 FROM chat_ordinary WHERE generation=? AND phase IN ('dispatching','pending')").get(input.generation)){this.db.exec('COMMIT');return 'busy';}
   this.db.prepare("INSERT INTO chat_ordinary VALUES (?,?,?,?,'dispatching',NULL)").run(input.sessionId,input.requestId,input.generation,input.payloadHash);
   state.pending.phase='sending';this.saveNative(input.sessionId,state);this.update(input.sessionId,request.id,{status:'running',nativeDelivery:'unknown'});
   this.db.exec('COMMIT');return 'claimed';
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 settleOrdinaryCreation(sessionId:string,requestId:string,result:OrdinaryCreationResult):void{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const old=this.ordinaryCreation(sessionId,requestId);if(!old)throw conflict('创建记录不存在。');
   if(old.phase==='confirmed'){if(result.phase==='confirmed'&&old.threadId!==result.threadId)throw conflict('原生会话绑定不一致。');this.db.exec('COMMIT');return;}
   if(old.phase==='not-sent'&&result.phase!=='not-sent')throw conflict('未派发的任务不能自动绑定。');
   const threadId=result.phase!=='not-sent'?result.threadId??old.threadId:old.threadId;
   if(result.phase==='confirmed'){
    const state=this.native(sessionId);if(!state||state.pending?.requestId!==requestId)throw conflict('讨论状态已变化，不能自动绑定。');
    this.saveNative(sessionId,{...state,threadId:result.threadId,mode:'chat'});
   }
   this.db.prepare('UPDATE chat_ordinary SET phase=?,threadId=? WHERE sessionId=? AND requestId=?').run(result.phase,threadId??null,sessionId,requestId);this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 pendingNativeSessions():string[]{return this.db.prepare('SELECT sessionId,body FROM chat_native').all().filter(row=>JSON.parse(String(row.body)).pending).map(row=>String(row.sessionId));}
 saveNative(sessionId:string,state:NativeChatState){
  const owner=state.threadId?this.db.prepare('SELECT sessionId FROM chat_native WHERE threadId=?').get(state.threadId):null;
  if(owner&&owner.sessionId!==sessionId)throw Object.assign(conflict('此原生会话已连接另一个 App Session。'),{safeForDisplay:true});
  this.db.prepare('INSERT INTO chat_native(sessionId,threadId,body) VALUES(?,?,?) ON CONFLICT(sessionId) DO UPDATE SET threadId=excluded.threadId,body=excluded.body').run(sessionId,state.threadId,JSON.stringify(state));
 }
 prepareNative(sessionId:string,input:UwChatGptInput,state:NativeChatState){
  this.db.exec('BEGIN IMMEDIATE');
  try{const request=this.create(sessionId,input,'native');this.update(sessionId,request.id,{source:'native-desktop',nativeDelivery:'not-sent'});this.saveNative(sessionId,{...state,pending:{requestId:input.requestId,phase:'preparing',mainHashes:[]}});this.db.exec('COMMIT');return this.get(sessionId,request.id)!;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 close(){this.db.close();}
 notificationStates(){return this.db.prepare("SELECT id,sessionId,status,rowid AS ordinal,json_extract(body,'$.updatedAt') AS updatedAt,length(json_extract(body,'$.reply'))>0 AS hasResult FROM chat_requests").all().map(row=>({id:String(row.id),sessionId:String(row.sessionId),status:String(row.status),updatedAt:String(row.updatedAt),ordinal:Number(row.ordinal),hasResult:!!row.hasResult}));}
 conversation(sessionId:string):UwChatGptConversation|null{const row=this.db.prepare('SELECT body FROM chat_conversations WHERE sessionId=?').get(sessionId);return row?JSON.parse(String(row.body)):null;}
 ensureConversation(sessionId:string,title:string):UwChatGptConversation{
  const fresh:UwChatGptConversation={id:randomUUID(),sessionId,title,createdAt:new Date().toISOString()};
  this.db.prepare('INSERT OR IGNORE INTO chat_conversations(sessionId,body) VALUES(?,?)').run(sessionId,JSON.stringify(fresh));
  const value={...this.conversation(sessionId)!,title};
  this.db.prepare('UPDATE chat_conversations SET body=? WHERE sessionId=?').run(JSON.stringify(value),sessionId);return value;
 }
 memory(sessionId:string,channel:MemoryChannel):MemoryCheckpoint|null{const row=this.db.prepare('SELECT body FROM chat_memory WHERE sessionId=? AND channel=?').get(sessionId,channel);return row?JSON.parse(String(row.body)):null;}
 saveMemory(sessionId:string,channel:MemoryChannel,value:MemoryCheckpoint){this.db.prepare('INSERT INTO chat_memory(sessionId,channel,body) VALUES(?,?,?) ON CONFLICT(sessionId,channel) DO UPDATE SET body=excluded.body').run(sessionId,channel,JSON.stringify(value));}
 list(sessionId:string):UwChatGptRequest[]{return this.db.prepare('SELECT body FROM chat_requests WHERE sessionId=? ORDER BY rowid').all(sessionId).map(row=>JSON.parse(String(row.body)) as UwChatGptRequest);}
 find(sessionId:string,requestId:string):UwChatGptRequest|null{const row=this.db.prepare('SELECT body FROM chat_requests WHERE sessionId=? AND requestId=?').get(sessionId,requestId);return row?JSON.parse(String(row.body)) as UwChatGptRequest:null;}
 get(sessionId:string,id:string):UwChatGptRequest|null{const row=this.db.prepare('SELECT body FROM chat_requests WHERE sessionId=? AND id=?').get(sessionId,id);return row?JSON.parse(String(row.body)) as UwChatGptRequest:null;}
 create(sessionId:string,input:UwChatGptInput,model:string):UwChatGptRequest{
  const existing=this.find(sessionId,input.requestId);if(existing){if(existing.text!==input.text)throw conflict('此请求编号已经用于另一条消息。');return existing;}
  if(this.list(sessionId).some(r=>r.status==='queued'||r.status==='running'))throw conflict('当前讨论仍在回复，请等待完成或先停止。');
  const now=new Date().toISOString();
  const value:UwChatGptRequest={id:randomUUID(),sessionId,...input,model,status:'queued',reply:'',error:null,context:null,inputTokens:null,outputTokens:null,createdAt:now,updatedAt:now};
  this.db.prepare('INSERT INTO chat_requests(id,sessionId,requestId,status,body) VALUES(?,?,?,?,?)').run(value.id,sessionId,input.requestId,value.status,JSON.stringify(value));return value;
 }
 /** Completed external turns share the discussion, never the execution stream.
  * Keep conversation creation and receipt insertion in one transaction. */
 saveExternal(sessionId:string,title:string,input:UwChatGptInput&{reply:string}):UwChatGptRequest{
  const requestId=`local-mcp:${input.requestId}`;
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const old=this.find(sessionId,requestId);
   if(old){
    if(old.source!=='local-mcp'||old.text!==input.text||old.reply!==input.reply)throw conflict('此请求编号已经用于另一条讨论。');
    this.db.exec('COMMIT');return old;
   }
   if(this.list(sessionId).some(r=>r.status==='queued'||r.status==='running'))throw conflict('当前讨论仍在回复，请等待完成或先停止。');
   const now=new Date().toISOString();
   const value:UwChatGptRequest={id:randomUUID(),sessionId,requestId,text:input.text,reply:input.reply,
    source:'local-mcp',model:'external-agent',status:'completed',error:null,context:null,inputTokens:null,outputTokens:null,createdAt:now,updatedAt:now};
   this.ensureConversation(sessionId,title);
   this.db.prepare('INSERT INTO chat_requests(id,sessionId,requestId,status,body) VALUES(?,?,?,?,?)').run(value.id,sessionId,requestId,value.status,JSON.stringify(value));
   this.db.exec('COMMIT');return value;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 private write(value:UwChatGptRequest){this.db.prepare('UPDATE chat_requests SET status=?,body=? WHERE id=? AND sessionId=?').run(value.status,JSON.stringify(value),value.id,value.sessionId);return value;}
 update(sessionId:string,id:string,patch:Partial<Pick<UwChatGptRequest,'status'|'reply'|'error'|'context'|'inputTokens'|'outputTokens'|'model'|'contextMode'|'source'|'nativeDelivery'>>):UwChatGptRequest|null{
  const old=this.get(sessionId,id);if(!old||!['queued','running'].includes(old.status))return old;
  return this.write({...old,...patch,updatedAt:new Date().toISOString()});
 }
}
