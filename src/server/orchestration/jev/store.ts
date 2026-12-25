import {DatabaseSync} from 'node:sqlite';
import {chmodSync,existsSync,lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import type {JevStage,JevResponse} from './provider.js';

export interface JevRecord {
 id:string;schema:1;taskId:string;stage:JevStage;version:string;inputHash:string;requestedModel:string;
 observedAt:number;completedAt?:number;status:'pending'|'recorded'|'failed'|'skipped';
 reason?:string;latencyMs?:number;facts:Record<string,unknown>;response?:JevResponse;
}
/** Separate audit ledger; contains hashes/metadata, never task prose or credentials. */
export class JevStore {
 private db:DatabaseSync;
 constructor(directory:string){
  mkdirSync(directory,{recursive:true,mode:0o700});
  const dir=lstatSync(directory);if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)||dir.uid!==process.getuid?.())throw Error('UNSAFE_STORAGE');
  const file=join(directory,'shadow.sqlite');
  for(const p of [file,file+'-wal',file+'-shm',file+'-journal'])if(existsSync(p)){const s=lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.())throw Error('UNSAFE_STORAGE');}
  this.db=new DatabaseSync(file);
  try{
   chmodSync(file,0o600);this.db.exec('PRAGMA busy_timeout=50; PRAGMA synchronous=FULL;');
   if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)>1)throw Error('UNSUPPORTED_SCHEMA');
   this.db.exec('CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY,day TEXT NOT NULL,charged INTEGER NOT NULL,body TEXT NOT NULL); PRAGMA user_version=1;');
  }catch(e){this.db.close();throw e;}
 }
 reserve(record:JevRecord,dailyLimit:number):'call'|'skip'|'duplicate'|'full'{
  this.db.exec('BEGIN IMMEDIATE');
  try{
   if(this.db.prepare('SELECT id FROM observations WHERE id=?').get(record.id)){this.db.exec('COMMIT');return 'duplicate';}
   if(Number(this.db.prepare('SELECT count(*) AS n FROM observations').get()!.n)>=10000){this.db.exec('COMMIT');return 'full';}
   const day=new Date(record.observedAt).toISOString().slice(0,10),used=Number(this.db.prepare('SELECT coalesce(sum(charged),0) AS n FROM observations WHERE day=?').get(day)!.n);
   const call=!record.reason&&used<dailyLimit;
   if(!call){record.status='skipped';record.reason??='DAILY_LIMIT';}
   this.db.prepare('INSERT INTO observations VALUES(?,?,?,?)').run(record.id,day,Number(call),JSON.stringify(record));
   this.db.exec('COMMIT');return call?'call':'skip';
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 finish(record:JevRecord){this.db.prepare('UPDATE observations SET body=? WHERE id=?').run(JSON.stringify(record),record.id);}
 recent():JevRecord[]{return this.db.prepare('SELECT body FROM observations ORDER BY rowid DESC LIMIT 50').all().map(r=>JSON.parse(String(r.body)));}
 close(){this.db.close();}
}
