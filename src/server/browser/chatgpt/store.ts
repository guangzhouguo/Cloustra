import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {QualificationProbe,ChatGptWindowOwner} from '../../../shared/chatgpt-browser.js';

/** Login payloads and screenshots never enter this database. Chrome owns credentials. */
export class ChatGptBrowserStore {
 private readonly db:DatabaseSync;
 constructor(filename:string){
  mkdirSync(dirname(filename),{recursive:true,mode:0o700});chmodSync(dirname(filename),0o700);
  this.db=new DatabaseSync(filename);chmodSync(filename,0o600);
  this.db.exec('CREATE TABLE IF NOT EXISTS connection (id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL)');
  this.db.exec('CREATE TABLE IF NOT EXISTS qualification (id TEXT PRIMARY KEY, app_session TEXT NOT NULL, data TEXT NOT NULL)');
  this.rotateGeneration();
 }
 connection():{generation:string}{return this.db.prepare('SELECT generation FROM connection WHERE id=1').get() as unknown as {generation:string};}
 rotateGeneration():string{const generation=randomUUID();this.db.prepare('INSERT INTO connection VALUES (1,?) ON CONFLICT(id) DO UPDATE SET generation=excluded.generation').run(generation);return generation;}
 getProbe(id:string):QualificationProbe|null{const row=this.db.prepare('SELECT data FROM qualification WHERE id=?').get(id) as {data:string}|undefined;return row?JSON.parse(row.data):null;}
 saveProbe(probe:QualificationProbe):void{this.db.prepare('INSERT INTO qualification VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(probe.id,probe.appSessionId,JSON.stringify(probe));}
 latestProbe(appSessionId?:string,owner?:ChatGptWindowOwner):QualificationProbe|null{
  const rows=appSessionId?this.db.prepare('SELECT data FROM qualification WHERE app_session=? ORDER BY rowid DESC LIMIT 100').all(appSessionId):this.db.prepare('SELECT data FROM qualification ORDER BY rowid DESC LIMIT 100').all();
  for(const row of rows){const probe=JSON.parse(row.data as string) as QualificationProbe;if(!owner||JSON.stringify(probe.owner)===JSON.stringify(owner))return probe;}return null;
 }
 close():void{this.db.close();}
}
