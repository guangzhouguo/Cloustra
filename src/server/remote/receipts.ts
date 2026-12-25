import {createHash} from 'node:crypto';
import {mkdirSync,openSync,closeSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import type {DirectPrincipal} from '../direct-manager.js';
import type {RemoteCall} from '../../shared/remote/contracts.js';
import {remoteReceiptOwner,remoteContract,validateRemoteCall} from '../../shared/remote/registry.js';
import type {RemoteOutcome} from './types.js';
import {canonicalReceipt as canonical,receiptResultDigest,projectReceiptReference,parseReceiptReference,resolveStaticReceipt,type ReceiptResultReader} from './receipt-results.js';

const RETENTION_MS=7*24*60*60*1000;
const CAPACITY=10000;
type Content={sha256:string;size:number};
type Row={fingerprint:string;state:string;completedAt:number|null;result:string|null};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
function scope(principal:DirectPrincipal){return digest(canonical(principal));}
function state(status:number,value:string):RemoteOutcome{return {kind:'json',status,body:{state:value,reconcileRequired:true}};}

/** Private bounded result ledger. Admission is an intentional NEW write only.
 * After an unknown send, use lookup exclusively, then inspect actual business
 * state before a new user action. Missing/expired never authorize replay.
 * Domain-owned receipts are NOT routed here and keep their existing policies. */
export class RemoteReceipts {
 private db:DatabaseSync;
 private closed=false;
 private queues=new Map<string,Promise<unknown>>();
 private now:()=>number;
 private authorize:(principal:DirectPrincipal)=>void;
 private resultReader?:ReceiptResultReader;
 constructor(filename:string,options:{now?:()=>number;authorize?:(principal:DirectPrincipal)=>void;resultReader?:ReceiptResultReader}={}){
  this.now=options.now??Date.now;this.authorize=options.authorize??(()=>{});this.resultReader=options.resultReader;
  mkdirSync(dirname(filename),{recursive:true,mode:0o700});
  closeSync(openSync(filename,'a',0o600));chmodSync(filename,0o600);
  this.db=new DatabaseSync(filename);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS remote_mutation_receipts (
    scope TEXT NOT NULL, requestId TEXT NOT NULL, fingerprint TEXT NOT NULL,
    state TEXT NOT NULL, completedAt INTEGER, result TEXT, PRIMARY KEY(scope,requestId));
   CREATE INDEX IF NOT EXISTS remote_receipts_completed ON remote_mutation_receipts(completedAt);
   UPDATE remote_mutation_receipts SET state='uncertain' WHERE state='pending' OR (state='complete' AND (result IS NULL OR completedAt IS NULL OR NOT json_valid(result)));`);
  // Old response snapshots are incompatible with metadata-only persistence.
  // Fence and scrub them instead of silently trusting or relocating the body.
  for(const row of this.db.prepare('SELECT scope,requestId,result FROM remote_mutation_receipts WHERE result IS NOT NULL').all()){
   let valid=false;try{valid=parseReceiptReference(JSON.parse(String(row.result))).success;}catch{}
   if(!valid)this.db.prepare("UPDATE remote_mutation_receipts SET state='uncertain',result=NULL WHERE scope=? AND requestId=?").run(String(row.scope),String(row.requestId));
  }
  this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
 }
 private row(owner:string,id:string):Row|undefined{return this.db.prepare('SELECT fingerprint,state,completedAt,result FROM remote_mutation_receipts WHERE scope=? AND requestId=?').get(owner,id) as Row|undefined;}
 private async outcome(principal:DirectPrincipal,id:string,row:Row):Promise<RemoteOutcome> {
  this.authorize(principal);
  if(row.state==='complete'){
   if(!row.result||row.completedAt===null)return this.unavailable(principal,id);
   if(row.completedAt<=this.now()-RETENTION_MS)return state(410,'expired');
   let resolved:RemoteOutcome|undefined;
   try{
    const reference=parseReceiptReference(JSON.parse(row.result));
    if(reference.success){
     const fixed=resolveStaticReceipt(reference.data.locator);
     const body=fixed.resolved?fixed.body:await this.resultReader?.(principal,reference.data);
     const result:RemoteOutcome={kind:'json',status:reference.data.status,body};
     if((fixed.resolved||this.resultReader)&&receiptResultDigest(result)===reference.data.digest)resolved=result;
    }
   }catch{/* Missing/changed material is a durable fence, never a replay. */}
   this.authorize(principal);
   return resolved??this.unavailable(principal,id);
  }
  return state(409,row.state==='pending'?'pending':'uncertain');
 }
 private unavailable(principal:DirectPrincipal,id:string){this.db.prepare("UPDATE remote_mutation_receipts SET state='uncertain' WHERE scope=? AND requestId=?").run(scope(principal),id);return state(409,'uncertain');}
 /** No admission, handler invocation or retry. Missing result material may
  * harden an existing record to uncertain, without changing business state. */
 async lookup(principal:DirectPrincipal,requestId:string):Promise<RemoteOutcome>{
  z.string().uuid().parse(requestId);this.authorize(principal);
  const row=this.row(scope(principal),requestId);return row?this.outcome(principal,requestId,row):state(404,'missing');
 }
 /** Internal staged-upload reconciliation: the original call and content must
  * match the existing ledger fingerprint. This method never admits a write. */
 async lookupUpload(principal:DirectPrincipal,call:RemoteCall,content:Content):Promise<RemoteOutcome>{
  this.authorize(principal);
  if(remoteContract(call.operation)?.bodyKind!=='binary')throw Error('Binary receipt required.');
  const identity=this.identity(principal,call,content),row=this.row(identity.owner,identity.id);
  if(!row)return state(404,'missing');
  if(row.fingerprint!==identity.fingerprint)return state(409,'conflict');
  return this.outcome(principal,identity.id,row);
 }
 prune():void{this.db.prepare("DELETE FROM remote_mutation_receipts WHERE state='complete' AND completedAt<=?").run(this.now()-RETENTION_MS);}
 private identity(principal:DirectPrincipal,input:RemoteCall,content?:Content){
  const call=validateRemoteCall(input),contract=remoteContract(call.operation)!;
  const id=z.string().uuid().parse(call.requestId),owner=scope(principal);
  if(remoteReceiptOwner(call)!=='ledger')throw Error('This mutation has an existing receipt owner.');
  if(contract.bodyKind==='binary'){
   if(!content||!Number.isSafeInteger(content.size)||content.size<0||content.size>contract.bodyLimit||!/^[a-f0-9]{64}$/.test(content.sha256))throw Error('Missing validated upload fingerprint.');
  }else if(content)throw Error('Unexpected upload fingerprint.');
  return {id,owner,call,content,fingerprint:digest(canonical({operation:call.operation,params:contract.params.parse(call.params),query:contract.query.parse(call.query),body:contract.body.parse(call.body),content})),
   // Different operations on the same task/target cannot interleave. Root
   // operations serialize conservatively; transport call IDs never enter here.
   task:owner+':'+canonical(contract.params.parse(call.params))};
 }
 private async serialized<T>(key:string,run:()=>Promise<T>|T):Promise<T>{
  const previous=this.queues.get(key)??Promise.resolve();
  const result=previous.catch(()=>{}).then(run);this.queues.set(key,result);
  try{return await result;}finally{if(this.queues.get(key)===result)this.queues.delete(key);}
 }
 private admit(identity:ReturnType<RemoteReceipts['identity']>):{prior:Row}|{outcome:RemoteOutcome}|undefined {
  const prior=this.row(identity.owner,identity.id);
  if(prior)return prior.fingerprint===identity.fingerprint?{prior}:{outcome:state(409,'conflict')};
  this.prune();
  if(Number(this.db.prepare('SELECT COUNT(*) AS count FROM remote_mutation_receipts').get()!.count)>=CAPACITY)return {outcome:state(503,'full')};
  this.db.prepare("INSERT INTO remote_mutation_receipts VALUES(?,?,?,'pending',NULL,NULL)").run(identity.owner,identity.id,identity.fingerprint);
 }
 private complete(identity:ReturnType<RemoteReceipts['identity']>,result:RemoteOutcome):RemoteOutcome {
  if(result.kind!=='json'||result.status>=500){this.uncertain(identity);return state(409,'uncertain');}
  const reference=projectReceiptReference(identity.call,result,identity.content);
  const status=reference.locator.kind==='unavailable'?'uncertain':'complete';
  this.db.prepare('UPDATE remote_mutation_receipts SET state=?,completedAt=?,result=? WHERE scope=? AND requestId=?').run(status,this.now(),JSON.stringify(reference),identity.owner,identity.id);
  return result;
 }
 private uncertain(identity:ReturnType<RemoteReceipts['identity']>){this.db.prepare("UPDATE remote_mutation_receipts SET state='uncertain' WHERE scope=? AND requestId=?").run(identity.owner,identity.id);}
 /** The pending fence is committed BEFORE any irreversible external effect.
  * Cancellation after admission does not undo the mutation or erase ownership.
  * content is trusted finalizer metadata, never a caller-declared digest. */
 async execute(principal:DirectPrincipal,call:RemoteCall,perform:()=>Promise<RemoteOutcome>|RemoteOutcome,content?:Content):Promise<RemoteOutcome>{
  const identity=this.identity(principal,call,content);
  return this.serialized(identity.task,async()=>{
   this.authorize(principal);this.db.exec('BEGIN IMMEDIATE');let existing:ReturnType<RemoteReceipts['admit']>;
   try{existing=this.admit(identity);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}
   if(existing)return 'prior' in existing?this.outcome(principal,identity.id,existing.prior):existing.outcome;
   try{return this.complete(identity,await perform());}catch{this.uncertain(identity);return state(409,'uncertain');}
  });
 }
 /** Only synchronous state changes on THIS SQLite connection belong here.
  * State + receipt commit or roll back together; no network/filesystem effects
  * and no awaiting inside this transaction. Existing stores keep their owners. */
 async executeAtomic(principal:DirectPrincipal,call:RemoteCall,perform:(database:DatabaseSync)=>RemoteOutcome):Promise<RemoteOutcome>{
  const identity=this.identity(principal,call);
  return this.serialized(identity.task,async()=>{
   this.authorize(principal);this.db.exec('BEGIN IMMEDIATE');
   let admission:ReturnType<RemoteReceipts['admit']>;
   try{
    admission=this.admit(identity);
    if(!admission){const result=this.complete(identity,perform(this.db));this.db.exec('COMMIT');return result;}
    this.db.exec('COMMIT');
   }catch(error){this.db.exec('ROLLBACK');throw error;}
   return 'prior' in admission?this.outcome(principal,identity.id,admission.prior):admission.outcome;
  });
 }
 close():void{if(!this.closed){this.closed=true;this.db.close();}}
}
