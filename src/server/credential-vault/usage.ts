import {DatabaseSync} from 'node:sqlite';import {mkdirSync,chmodSync} from 'node:fs';import {dirname} from 'node:path';import {randomUUID} from 'node:crypto';import type {CredentialUse} from '../../shared/credential-vault.js';
export class CredentialUsage {
 private db:DatabaseSync;
 constructor(path:string){mkdirSync(dirname(path),{recursive:true,mode:0o700});this.db=new DatabaseSync(path);chmodSync(path,0o600);this.db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS uses(id TEXT PRIMARY KEY,at TEXT NOT NULL,credentialId TEXT NOT NULL,operation TEXT NOT NULL,outcome TEXT NOT NULL,channel TEXT NOT NULL)');}
 record(credentialId:string,operation:CredentialUse['operation'],outcome:CredentialUse['outcome'],channel='local-agent'){this.db.prepare('INSERT INTO uses VALUES(?,?,?,?,?,?)').run(randomUUID(),new Date().toISOString(),credentialId,operation,outcome,channel);this.db.exec('DELETE FROM uses WHERE rowid NOT IN (SELECT rowid FROM uses ORDER BY rowid DESC LIMIT 1000)');}
 list(channel='local-agent'):CredentialUse[]{return this.db.prepare("SELECT id,at,credentialId,operation,outcome,'local-agent' AS channel FROM uses WHERE channel=? ORDER BY rowid DESC LIMIT 50").all(channel) as unknown as CredentialUse[];}
 close(){this.db.close();}
}
