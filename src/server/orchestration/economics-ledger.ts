import {privatePath} from '../../shared/private-files.mjs';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,existsSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {economicsPolicySchema} from './economics-policy.js';
import type {EconomicsCall,EconomicsPolicy} from '../../shared/code-economics.js';
import type {TokenUsageCounts} from './types.js';
const fault=(code:string):never=>{throw Object.assign(Error(code),{code});};
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
export interface Admission {key:string;commandId:string;role:string;provider:'codex'|'deepseek';model:string;round:number;input:string;fullInputChars:number}
/** Session-owned SQLite sidecar. Reservations commit before outbound invocation.
 * Unknown delivery retains its estimate; observations may exceed it. This is admission,
 * not an exact monetary or in-flight native tool-loop cap. */
export class EconomicsLedger {
 private db:DatabaseSync;
 readonly policy:EconomicsPolicy;
 constructor(path:string,policy:EconomicsPolicy,initialize=false){
  this.policy=economicsPolicySchema.parse(policy);
  if(!existsSync(path)&&!initialize)fault('ECONOMICS_LEDGER_MISSING');
  if(existsSync(path)){const s=lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(path,s))fault('UNSAFE_STORAGE');}
  const existed=existsSync(path);this.db=new DatabaseSync(path);chmodSync(path,0o600);
  try{
   if(existed){if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)!==1)fault('ECONOMICS_SCHEMA_UNSUPPORTED');const tables=new Set(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));if(!['policy','calls','events'].every(t=>tables.has(t)))fault('ECONOMICS_SCHEMA_UNSUPPORTED');}
   this.db.exec(`PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS policy(value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS calls(key TEXT PRIMARY KEY,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,key TEXT NOT NULL,type TEXT NOT NULL,reason TEXT);`);
   if(!existed&&initialize)this.db.exec('PRAGMA user_version=1');
   if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)!==1)fault('ECONOMICS_SCHEMA_UNSUPPORTED');
   const old=this.db.prepare('SELECT value FROM policy').get() as {value:string}|undefined;
   if(!old){if(!initialize)fault('ECONOMICS_POLICY_MISSING');this.db.prepare('INSERT INTO policy VALUES(?)').run(JSON.stringify(this.policy));}
   else if(old.value!==JSON.stringify(this.policy))fault('ECONOMICS_POLICY_MISMATCH');
  }catch(e){this.db.close();throw e;}
 }
 calls():EconomicsCall[]{return (this.db.prepare('SELECT body FROM calls ORDER BY rowid').all() as {body:string}[]).map(r=>JSON.parse(r.body));}
 events(){return this.db.prepare('SELECT at,key,type,reason FROM events ORDER BY seq').all() as unknown as {at:number;key:string;type:string;reason:string|null}[];}
 private event(key:string,type:string,reason:string|null,now:number){this.db.prepare('INSERT INTO events(at,key,type,reason) VALUES(?,?,?,?)').run(now,key,type,reason);}
 private save(row:EconomicsCall){this.db.prepare('INSERT INTO calls VALUES(?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body').run(row.key,JSON.stringify(row));}
 admit(input:Admission,now=Date.now()):{allowed:boolean;reason:string|null}{
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(input.fullInputChars)||input.fullInputChars<0)fault('ECONOMICS_INPUT_INVALID');
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const calls=this.calls(),old=calls.find(r=>r.key===input.key);
   if(old)fault('ECONOMICS_DUPLICATE_DISPATCH');
   const active=calls.filter(r=>r.state!=='denied'),reserve=this.policy.reserveTokens[input.provider];
   const charged=active.reduce((sum,r)=>sum+(r.state==='observed'?r.tokens!:Math.max(r.reservedTokens,r.tokens??0)),0);
   const start=active.length?Math.min(...active.map(r=>r.startedAt)):now;
   const reason=now<start?'BUDGET_CLOCK_REGRESSION':now-start>=this.policy.elapsedMsLimit?'BUDGET_TIME_ADMISSION':active.length>=this.policy.maxRequests?'BUDGET_REQUEST_ADMISSION':charged+reserve>this.policy.tokenLimit?'BUDGET_TOKEN_ADMISSION':null;
   const row:EconomicsCall={key:input.key,commandId:input.commandId,role:input.role,provider:input.provider,model:input.model,round:input.round,state:reason?'denied':'reserved',reservedTokens:reason?0:reserve,tokens:null,inputTokens:null,cachedInputTokens:null,outputTokens:null,costUsd:null,inputChars:input.input.length,fullInputChars:input.fullInputChars,inputHash:hash(input.input),startedAt:now,finishedAt:reason?now:null,reason};
   this.save(row);this.event(row.key,reason?'denied':'reserved',reason,now);this.db.exec('COMMIT');return {allowed:!reason,reason};
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 settle(key:string,tokens:TokenUsageCounts|null,terminal:boolean,at:number|null,now=Date.now(),responseCount:number|null=null){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const row=this.calls().find(r=>r.key===key);if(!row||row.state==='denied'){this.db.exec('COMMIT');return;}
   if(tokens&&(!Object.values(tokens).every(v=>Number.isSafeInteger(v)&&v>=0)||tokens.cachedInputTokens>tokens.inputTokens||tokens.reasoningOutputTokens>tokens.outputTokens||tokens.totalTokens!==tokens.inputTokens+tokens.outputTokens))fault('ECONOMICS_USAGE_INVALID');
   if(row.state==='observed'&&(!terminal||!tokens||tokens.totalTokens<row.tokens!)){this.db.exec('COMMIT');return;}
   const state=terminal&&tokens?'observed':'unknown';
   const rate=this.policy.rates?.find(r=>r.provider===row.provider&&r.model===row.model);
   const updated={...row,state,...(responseCount!==null?{responseCount}:{}),tokens:tokens?.totalTokens??row.tokens,inputTokens:tokens?.inputTokens??row.inputTokens,cachedInputTokens:tokens?.cachedInputTokens??row.cachedInputTokens,outputTokens:tokens?.outputTokens??row.outputTokens,
    costUsd:tokens&&rate?((tokens.inputTokens-tokens.cachedInputTokens)*rate.inputPerMillion+tokens.cachedInputTokens*rate.cachedInputPerMillion+tokens.outputTokens*rate.outputPerMillion)/1e6:row.costUsd,
    finishedAt:terminal?(at??row.finishedAt):row.finishedAt,reason:state==='unknown'?'USAGE_OR_TERMINAL_UNKNOWN':null} as EconomicsCall;
   if(JSON.stringify(updated)!==JSON.stringify(row)){this.save(updated);this.event(key,state,updated.reason,now);}
   this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 close(){this.db.close();}
}
