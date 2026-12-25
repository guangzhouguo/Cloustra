import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { AgentActor, AgentEvent, AgentHandoff, AgentMessage, AgentReply, AgentRun, AgentSession } from '../../shared/agents.js';
import { fault } from './protocol.js';
type Records = { sessions: AgentSession; runs: AgentRun; messages: AgentMessage; handoffs: AgentHandoff; replies: AgentReply };
export class AgentStore {
 readonly db: DatabaseSync; readonly changes = new EventEmitter();
 private handoffVersion=0;
 get handoffRevision(){return this.handoffVersion;}
 private frames:Array<Array<()=>void>>=[];
 constructor(path: string) {
  this.db = new DatabaseSync(path); if(path!==':memory:')chmodSync(path,0o600);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
   CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,session_id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(kind,id));
   CREATE INDEX IF NOT EXISTS records_session ON records(kind,session_id);
   CREATE TABLE IF NOT EXISTS requests(actor TEXT NOT NULL,key TEXT NOT NULL,signature TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(actor,key));
   CREATE TABLE IF NOT EXISTS grants(device TEXT PRIMARY KEY,enabled INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS events(cursor INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT NOT NULL,type TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS events_session ON events(session_id,cursor);
   CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
   INSERT OR IGNORE INTO settings VALUES('enabled',0);
   CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,entity TEXT NOT NULL,created_at TEXT NOT NULL);`);
  this.changes.setMaxListeners(64);
  this.transaction(()=>{
   for(const run of this.list('runs'))if(['running','queued'].includes(run.status))this.put('runs',{...run,status:'interrupted',error:'服务已重启；请新建请求，不会自动重放。'});
   for(const h of this.list('handoffs'))if(['delivering','delivered','cancel_requested'].includes(h.status))this.put('handoffs',{...h,status:'unknown',error:'服务已重启；请核对 Codex 原会话，不会自动重发。'});
   this.db.prepare('DELETE FROM events WHERE created_at < ?').run(new Date(Date.now()-7*86400000).toISOString());
  });
 }
 transaction<T>(fn:()=>T):T {
  const depth=this.frames.length,savepoint=`agent_${depth}`;
  this.db.exec(depth?`SAVEPOINT ${savepoint}`:'BEGIN IMMEDIATE');
  const callbacks:Array<()=>void>=[];this.frames.push(callbacks);
  let result:T;
  try {result=fn();this.db.exec(depth?`RELEASE ${savepoint}`:'COMMIT');}
  catch(error){this.db.exec(depth?`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`:'ROLLBACK');this.frames.pop();throw error;}
  this.frames.pop();
  if(depth)this.frames.at(-1)!.push(...callbacks);
  else for(const callback of callbacks)callback();
  return result;
 }
 afterCommit(callback:()=>void){const frame=this.frames.at(-1);if(frame)frame.push(callback);else callback();}
 private notify(){this.afterCommit(()=>{for(const listener of this.changes.rawListeners('change')){try{listener.call(this.changes);}catch{/* A disconnected observer cannot undo committed state. */}}});}
 enabled(){return this.db.prepare("SELECT value FROM settings WHERE key='enabled'").get()?.value===1;}
 setEnabled(enabled:boolean){this.transaction(()=>{this.db.prepare("UPDATE settings SET value=? WHERE key='enabled'").run(enabled?1:0);this.audit('local',enabled?'enable-experiment':'disable-experiment','agents');this.notify();});}

 get<K extends keyof Records>(kind:K,id:string):Records[K]|null {const row=this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(row.body as string):null;}
 list<K extends keyof Records>(kind:K,sessionId?:string):Records[K][] {const rows=sessionId===undefined?this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY rowid').all(kind):this.db.prepare('SELECT body FROM records WHERE kind=? AND session_id=? ORDER BY rowid').all(kind,sessionId);return rows.map(r=>JSON.parse(r.body as string));}
 put<K extends keyof Records>(kind:K,value:Records[K]) {const sessionId='sessionId' in value?value.sessionId:value.id;this.db.prepare('INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(kind,value.id,sessionId,JSON.stringify(value));
  if(kind==='handoffs'||kind==='replies')this.handoffVersion++;
  return value;
 }
 prior<K extends keyof Records>(actor:AgentActor,key:string,signature:string,kind:K):Records[K]|null {const row=this.db.prepare('SELECT * FROM requests WHERE actor=? AND key=?').get(actor,key);if(!row)return null;if(row.signature!==signature||row.kind!==kind)throw fault(409,'同一请求编号不能用于不同内容。');return this.get(kind,row.id as string);}
 receipt(actor:AgentActor,key:string,signature:string,kind:keyof Records,id:string){this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(actor,key,signature,kind,id);}
 audit(actor:AgentActor,action:string,entity:string){this.db.prepare('INSERT INTO audit(actor,action,entity,created_at) VALUES(?,?,?,?)').run(actor,action,entity,new Date().toISOString());}
 grant(device:string,enabled:boolean){this.db.prepare('INSERT INTO grants VALUES(?,?) ON CONFLICT(device) DO UPDATE SET enabled=excluded.enabled').run(device,enabled?1:0);this.audit('local',enabled?'grant-write':'revoke-write',device);this.notify();}
 canWrite(actor:AgentActor){return actor==='local'||this.db.prepare('SELECT enabled FROM grants WHERE device=?').get(actor.slice(7))?.enabled===1;}
 event(sessionId:string,type:string,payload:Record<string,unknown>={}) {this.db.prepare('INSERT INTO events(session_id,type,payload,created_at) VALUES(?,?,?,?)').run(sessionId,type,JSON.stringify(payload),new Date().toISOString());this.db.exec('DELETE FROM events WHERE cursor < (SELECT MAX(cursor)-10000 FROM events)');this.notify();}
 cursor(){return Number(this.db.prepare('SELECT COALESCE(MAX(cursor),0) AS n FROM events').get()!.n);}
 events(sessionId:string,cursor:number):{cursor:number;reset:boolean;events:AgentEvent[]} {const latest=this.cursor(),min=Number(this.db.prepare('SELECT COALESCE(MIN(cursor),0) AS n FROM events').get()!.n);const rows=this.db.prepare('SELECT * FROM events WHERE session_id=? AND cursor>? ORDER BY cursor LIMIT 200').all(sessionId,cursor);return {cursor:rows.length===200?Number(rows.at(-1)!.cursor):latest,reset:cursor>latest||(cursor>0&&cursor<min-1),events:rows.map(r=>({cursor:Number(r.cursor),sessionId:r.session_id as string,type:r.type as string,payload:JSON.parse(r.payload as string),createdAt:r.created_at as string}))};}
 close(){this.changes.removeAllListeners();this.db.close();}
}
