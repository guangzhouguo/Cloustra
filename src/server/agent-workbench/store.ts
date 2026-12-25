import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import type {ServerSession} from '../../shared/agent-workbench.js';
export class CodexServerStore {
 private db:DatabaseSync;private closed=false;
 constructor(filename:string){mkdirSync(dirname(filename),{recursive:true,mode:0o700});this.db=new DatabaseSync(filename);chmodSync(filename,0o600);
  this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, fingerprint TEXT NOT NULL);');
  this.db.exec('CREATE TABLE IF NOT EXISTS request_sources(id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, fingerprint TEXT NOT NULL);');
 }
 all():ServerSession[]{return this.db.prepare('SELECT body FROM sessions ORDER BY rowid DESC').all().map(row=>JSON.parse(String(row.body)));}
 save(session:ServerSession){if(!this.closed)this.db.prepare('INSERT INTO sessions VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(session.id,JSON.stringify({...session,pending:[]}));}
 receipt(id:string){return this.db.prepare('SELECT sessionId,fingerprint FROM requests WHERE id=?').get(id) as {sessionId:string;fingerprint:string}|undefined;}
 sourceMatches(id:string,sessionId:string,fingerprint:string,bind=false){
  if(bind)this.db.prepare('INSERT INTO request_sources VALUES(?,?,?) ON CONFLICT(id) DO NOTHING').run(id,sessionId,fingerprint);
  const row=this.db.prepare('SELECT sessionId,fingerprint FROM request_sources WHERE id=?').get(id);
  return !row||row.sessionId===sessionId&&row.fingerprint===fingerprint;
 }
 reserve(id:string,fingerprint:string,session:ServerSession){this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO requests VALUES(?,?,?)').run(id,session.id,fingerprint);this.save(session);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}}
 close(){if(!this.closed){this.closed=true;this.db.close();}}
}
