import {DatabaseSync} from 'node:sqlite';
import {chmodSync,closeSync,openSync} from 'node:fs';
import {CodexControlSubmissionStore} from './codex-control-submissions.js';

export interface CodexQuestionDismissalIdentity {threadId:string;turnId:string;sourceItemId:string;fingerprint:string}
export interface CodexQuestionDismissalsPort {
  has(identity:CodexQuestionDismissalIdentity):boolean;
  ignore(identity:CodexQuestionDismissalIdentity):void;
  restore(identity:CodexQuestionDismissalIdentity):void;
}
/** Butler-owned metadata only. Never opens or edits the native Codex database. */
export class CodexQuestionDismissals implements CodexQuestionDismissalsPort {
  private db:DatabaseSync;
  readonly submissions:CodexControlSubmissionStore;
  constructor(filename:string,private now:()=>number=Date.now){
    if(filename!==':memory:'){closeSync(openSync(filename,'a',0o600));chmodSync(filename,0o600);}
    this.db=new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS codex_question_dismissals (
        threadId TEXT NOT NULL,turnId TEXT NOT NULL,sourceItemId TEXT NOT NULL,
        fingerprint TEXT NOT NULL,ignoredAt TEXT NOT NULL,
        PRIMARY KEY(threadId,turnId,sourceItemId,fingerprint))`);
    this.submissions=new CodexControlSubmissionStore(this.db,now);
  }
  private key(identity:CodexQuestionDismissalIdentity):[string,string,string,string]{return [identity.threadId,identity.turnId,identity.sourceItemId,identity.fingerprint];}
  has(identity:CodexQuestionDismissalIdentity):boolean{return !!this.db.prepare('SELECT 1 FROM codex_question_dismissals WHERE threadId=? AND turnId=? AND sourceItemId=? AND fingerprint=?').get(...this.key(identity));}
  ignore(identity:CodexQuestionDismissalIdentity):void{this.db.prepare('INSERT OR IGNORE INTO codex_question_dismissals VALUES (?,?,?,?,?)').run(...this.key(identity),new Date(this.now()).toISOString());}
  restore(identity:CodexQuestionDismissalIdentity):void{this.db.prepare('DELETE FROM codex_question_dismissals WHERE threadId=? AND turnId=? AND sourceItemId=? AND fingerprint=?').run(...this.key(identity));}
  close():void{this.db.close();}
}
