import {mkdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {SocialState} from '../../shared/social-agent.js';
import {SocialError} from './model.js';
export const emptySocialState=():SocialState=>({version:1,revision:0,messages:[],memories:[],reports:[],operation:null});
export class SocialStore {
 private db:DatabaseSync;
 constructor(directory:string){mkdirSync(directory,{recursive:true,mode:0o700});const path=join(directory,'social.sqlite');this.db=new DatabaseSync(path);chmodSync(path,0o600);this.db.exec('CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL);');}
 load():SocialState{const row=this.db.prepare('SELECT body FROM state WHERE id=1').get();return row?JSON.parse(String(row.body)):emptySocialState();}
 hasRequest(id:string,fingerprint:string){const row=this.db.prepare('SELECT fingerprint FROM receipts WHERE id=?').get(id);if(row&&row.fingerprint!==fingerprint)throw new SocialError('同一请求编号不能用于不同内容。',409);return !!row;}
 save(state:SocialState,receipt?:{id:string;fingerprint:string}){this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(state));if(receipt)this.db.prepare('INSERT INTO receipts VALUES(?,?)').run(receipt.id,receipt.fingerprint);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}}
 close(){this.db.close();}
}
