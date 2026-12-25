import {privatePath} from '../../../shared/private-files.mjs';
import {createPrivateDirectory} from '../private-storage.js';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,existsSync,lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {acquireInstanceLock} from '../../instance.js';
import type {Decision,Thread,Ticket,Trigger,TriggerDisposition,Repositories} from './upstream/index.ts';

/** Separate additive database: no migration or rewrite of the existing execution ledgers. */
export class SuperStore implements Repositories {
  readonly db!: DatabaseSync;
  private depth=0;
  private release:()=>void;
  constructor(directory:string) {
    createPrivateDirectory(directory);
    const dir=lstatSync(directory);
    if(!dir.isDirectory()||dir.isSymbolicLink()||!privatePath(directory,dir))throw Error('SUPER_UNSAFE_STORAGE');
    for(const name of ['superagent.sqlite','instance.sqlite']){
      const path=join(directory,name);if(!existsSync(path))continue;const s=lstatSync(path);
      if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(path,s))throw Error('SUPER_UNSAFE_STORAGE');
    }
    this.release=acquireInstanceLock(directory);
    try{
      const path=join(directory,'superagent.sqlite');this.db=new DatabaseSync(path);chmodSync(path,0o600);
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)>1)throw Error('SUPER_SCHEMA_UNSUPPORTED');
      this.db.exec(`CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(kind,id));
        CREATE TABLE IF NOT EXISTS effects(kind TEXT NOT NULL,id TEXT NOT NULL,generation INTEGER NOT NULL DEFAULT 1,body TEXT NOT NULL,due INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(kind,id));
        CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,ticket TEXT NOT NULL,at INTEGER NOT NULL,type TEXT NOT NULL,text TEXT NOT NULL);
        PRAGMA user_version=1;`);
    }catch(e){this.db!?.close();this.release();throw e;}
  }
  atomic<T>(work:()=>T):T {
    if(this.depth)return work();this.db.exec('BEGIN IMMEDIATE');this.depth++;
    try{const value=work();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}finally{this.depth--;}
  }
  get<T>(kind:string,id:string):T|undefined {const r=this.db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind,id);return r?JSON.parse(String(r.body)):undefined;}
  set(kind:string,id:string,value:unknown){this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body WHERE records.body<>excluded.body').run(kind,id,JSON.stringify(value));}
  list<T>(kind:string):T[]{return this.db.prepare('SELECT body FROM records WHERE kind=? ORDER BY rowid').all(kind).map(r=>JSON.parse(String(r.body)));}
  remove(kind:string,id:string){this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind,id);}
  triggers={get:(id:string)=>this.get<Trigger>('trigger',id),save:(v:Trigger)=>this.set('trigger',v.id,v),disposition:(id:string)=>this.get<TriggerDisposition>('disposition',id),saveDisposition:(id:string,v:TriggerDisposition)=>this.set('disposition',id,v)};
  threads={get:(id:string)=>this.get<Thread>('thread',id),save:(v:Thread)=>this.set('thread',v.key,v),list:()=>this.list<Thread>('thread'),active:()=>this.list<Thread>('thread').filter(v=>v.pending.length||v.evaluating)};
  tickets={get:(id:string)=>this.get<Ticket>('ticket',id),save:(v:Ticket)=>this.set('ticket',v.id,v),list:()=>this.list<Ticket>('ticket'),open:()=>this.list<Ticket>('ticket').filter(v=>!v.ended),active:()=>this.list<Ticket>('ticket').filter(v=>v.undelivered.length||v.assignments.at(-1)?.state!=='ended')};
  decisions={get:(id:string)=>this.get<Decision>('decision',id),save:(v:Decision)=>this.set('decision',v.id,v),byThread:(id:string)=>this.list<Decision>('decision').filter(v=>v.threadKey===id)};
  event(ticket:string,type:string,text:string){this.db.prepare('INSERT INTO events(ticket,at,type,text) VALUES(?,?,?,?)').run(ticket,Date.now(),type,text);}
  events(ticket:string){return this.db.prepare('SELECT at,type,text FROM events WHERE ticket=? ORDER BY seq').all(ticket) as unknown as {at:number;type:string;text:string}[];}
  enqueue(kind:string,id:string,body:unknown){this.db.prepare(`INSERT INTO effects(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body,generation=generation+1,due=0,attempts=0`).run(kind,id,JSON.stringify(body));}
  effects(){return this.db.prepare('SELECT * FROM effects WHERE due<=? ORDER BY CASE kind WHEN \'stop\' THEN 0 WHEN \'wake\' THEN 1 ELSE 2 END,rowid LIMIT 50').all(Date.now()) as unknown as {kind:string;id:string;generation:number;body:string;attempts:number}[];}
  complete(row:{kind:string;id:string;generation:number}){this.db.prepare('DELETE FROM effects WHERE kind=? AND id=? AND generation=?').run(row.kind,row.id,row.generation);}
  defer(row:{kind:string;id:string;generation:number;attempts:number}){this.db.prepare('UPDATE effects SET due=?,attempts=attempts+1 WHERE kind=? AND id=? AND generation=?').run(Date.now()+Math.min(60000,2000*2**Math.min(row.attempts,5)),row.kind,row.id,row.generation);}
  close(){this.db.close();this.release();}
}
