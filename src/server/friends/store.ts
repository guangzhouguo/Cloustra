import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
export class FriendStore {
 private db:DatabaseSync;private closed=false;
 constructor(directory:string,private changed?:()=>void){mkdirSync(directory,{recursive:true,mode:0o700});const file=join(directory,'friends.sqlite');this.db=new DatabaseSync(file);chmodSync(file,0o600);this.db.exec('PRAGMA journal_mode=WAL;PRAGMA busy_timeout=3000;CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id));');}
 get<T>(kind:string,id:string):T|undefined {const row=this.db.prepare('SELECT value FROM records WHERE kind=? AND id=?').get(kind,id);return row?JSON.parse(String(row.value)):undefined;}
 all<T>(kind:string):T[]{return this.db.prepare('SELECT value FROM records WHERE kind=? ORDER BY rowid').all(kind).map(row=>JSON.parse(String(row.value)));}
 put(kind:string,id:string,value:unknown){this.db.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value').run(kind,id,JSON.stringify(value));
  if(kind==='friend'||kind==='task'||kind==='message')this.changed?.();
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
}
