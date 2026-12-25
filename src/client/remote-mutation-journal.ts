import {z} from 'zod';
import {sha256} from '@noble/hashes/sha2.js';
import {IndexedDbRoutingJournal} from './routing-journal';
import {directBrowserScope} from './message-route';
import type {RemoteCall} from '../shared/remote/contracts';
import {isLegacyPreviewReadOperation} from '../shared/remote/documents';
const entry=z.object({requestId:z.string().uuid(),owner:z.enum(['cloud','direct']),operation:z.string(),target:z.string().regex(/^[a-f0-9]{64}$/),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),kind:z.enum(['mutation','upload']),pending:z.boolean(),settledAt:z.number().int().nonnegative().optional(),prepared:z.boolean().optional()}).strict();
export type RemoteOwnership=z.infer<typeof entry>;
const entries=z.array(entry);
const prune=(rows:RemoteOwnership[])=>[...rows.filter(row=>row.pending),...rows.filter(row=>!row.pending&&row.settledAt!==undefined&&Date.now()-row.settledAt<7*86400000).reverse().sort((a,b)=>b.settledAt!-a.settledAt!).slice(0,512)];
const journal=new IndexedDbRoutingJournal();
const key=()=>`butler:remote-ownership-v2:${directBrowserScope()}`;
const parse=(value:unknown)=>value===undefined?[]:entries.parse(value);
function canonical(value:unknown):unknown {if(Array.isArray(value))return value.map(canonical);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));return value;}
const hash=(value:unknown)=>Array.from(sha256(new TextEncoder().encode(JSON.stringify(canonical(value)))),b=>b.toString(16).padStart(2,'0')).join('');
/** Metadata only. No bodies, responses, credentials, filenames or target paths persist. */
type Content={size:number;sha256:string;name?:string;mime?:string};
function identity(call:RemoteCall,kind:RemoteOwnership['kind'],content?:Content){
 const query={...call.query};if(kind==='upload')delete query.uploadId;
 // Display capability does not create new intent. Preserve pre-pagination
 // unknown-write fences across frontend upgrades and frontend-only rollback.
 if(call.operation==='documents.postCodexSessionsByThreadIdDocumentsByDocIdMembership'||call.operation==='browser.postBrowserJobsByIdStop')delete query.pages;
 return {fingerprint:hash({operation:call.operation,params:call.params,query,body:call.body,content}),target:hash({params:call.params,query})};
}
async function admission(call:RemoteCall,owner:RemoteOwnership['owner'],kind:RemoteOwnership['kind'],content:Content|undefined,id:string|undefined,prepare:boolean){
 if(id&&call.requestId&&id!==call.requestId)throw Error('原请求标识与恢复标识不符。');
 const {fingerprint,target}=identity(call,kind,content);
 const legacyFingerprint=kind==='upload'&&content?hash({operation:call.operation,params:call.params,query:call.query,body:call.body,content:{size:content.size,sha256:content.sha256}}):undefined;
 const result=await journal.transact(key(),current=>{
  const rows=prune(parse(current)),supplied=id??call.requestId;
  const known=supplied?rows.find(row=>row.requestId===supplied):rows.find(row=>row.pending&&row.kind===kind&&(row.fingerprint===fingerprint||row.prepared===undefined&&row.fingerprint===legacyFingerprint));
  if(known){
   if(known.fingerprint!==fingerprint||known.kind!==kind)throw Error('原请求标识与内容不符。');
   const admitted=!prepare&&known.pending&&known.prepared===true&&known.owner===owner;if(admitted)known.prepared=false;
   return {value:rows,result:{entry:known,admitted}};
  }
  // A supplied ID may have been evicted after reconciliation. Absence is never new intent.
  if(supplied)throw Error('原操作记录不可用；请核对实际状态，不会重建原请求。');
  const proposed:RemoteOwnership={requestId:crypto.randomUUID(),owner,operation:call.operation,target,fingerprint,kind,pending:true,prepared:prepare};rows.push(proposed);
  return {value:rows,result:{entry:proposed,admitted:!prepare}};
 });return result.result;
}
export function admitRemote(call:RemoteCall,owner:RemoteOwnership['owner'],kind:RemoteOwnership['kind']='mutation',content?:Content,id?:string){return admission(call,owner,kind,content,id,false);}
/** Claim the user's explicit submit after the host verified this exact async
 * answer is still outstanding. Only one tab may replace the old envelope. */
export async function renewVerifiedQuestionAnswer(call:RemoteCall,owner:RemoteOwnership['owner']):Promise<string|null>{
 const answer=call.body as {requestId?:string;answers?:unknown;decision?:unknown};
 if(call.operation!=='codex.answer'||!call.requestId||!answer?.answers||answer.decision!==undefined||!answer.requestId?.startsWith('async:'))return null;
 const {fingerprint}=identity(call,'mutation');
 const change=await journal.transact(key(),current=>{
  const rows=parse(current);
  const old=rows.find(row=>row.requestId===call.requestId);
  if(!old?.pending||old.kind!=='mutation'||old.owner!==owner||old.fingerprint!==fingerprint)return {value:rows,result:null};
  const next:RemoteOwnership={...old,requestId:crypto.randomUUID(),prepared:false};
  old.pending=false;old.settledAt=Date.now();
  return {value:prune([...rows,next]),result:next.requestId};
 });
 return change.result;
}
/** Generates and durably registers a new domain upload identity; accepts no caller UUID. */
export function prepareRemoteUploadIdentity(call:RemoteCall,owner:RemoteOwnership['owner'],content:Content){if(call.requestId||call.query.uploadId)throw Error('已有标识只能查询或恢复。');return admission(call,owner,'upload',content,undefined,true);}
// Older clients journaled these preview reads as writes. This explicit list
// never retires unknown operations, uploads or real writes based on a later
// contract change. No request is dispatched and no result is marked saved.
const obsoletePreviewRead=(row:RemoteOwnership)=>row.pending&&row.kind==='mutation'&&isLegacyPreviewReadOperation(row.operation);
export async function pendingRemoteMutations(){
 const scopeKey=key(),current=parse(await journal.read(scopeKey));
 if(!current.some(obsoletePreviewRead))return current.filter(row=>row.pending);
 const change=await journal.transact(scopeKey,value=>{
  const rows=parse(value),settledAt=Date.now();
  for(const row of rows)if(obsoletePreviewRead(row)){row.pending=false;row.prepared=false;row.settledAt=settledAt;}
  return {value:prune(rows),result:rows.filter(row=>row.pending)};
 });return change.result;
}
export async function readRemoteOwnership(requestId:string){return prune(parse(await journal.read(key()))).find(row=>row.requestId===requestId);}
/** Match an in-memory intent without persisting its body or confusing another form's fence. */
export async function matchesRemoteMutation(requestId:string,call:RemoteCall){const row=await readRemoteOwnership(requestId);return !!row&&row.kind==='mutation'&&row.fingerprint===identity(call,'mutation').fingerprint;}
/** Explicit actual-state reconciliation only retires the fence. It never executes anything. */
export async function reconcileRemoteMutation(requestId:string){await journal.transact(key(),current=>{const rows=parse(current),row=rows.find(r=>r.requestId===requestId);if(!row)throw Error('原操作记录不可用。');if(row.pending)row.settledAt=Date.now();row.pending=false;row.prepared=false;return {value:prune(rows),result:undefined};});}

/** Separate metadata key keeps the strict v2 ownership journal readable by older
 * frontends. An absent backend on a dispatched legacy upload means HTTPS. */
export async function cloudUploadBackend(ownership:RemoteOwnership,preferred:'http'|'websocket',admitted:boolean):Promise<'http'|'websocket'>{
 if(ownership.owner!=='cloud'||ownership.kind!=='upload')throw Error('文件通路记录无效。');
 const scope=key(),retained=prune(parse(await journal.read(scope))),ids=new Set(retained.map(row=>row.requestId));
 if(!ids.has(ownership.requestId))throw Error('原上传记录不可用。');
 const result=await journal.transact(scope+':file-backend-v1:'+ownership.requestId,value=>{
  const backend=value===undefined?(admitted?preferred:'http'):z.enum(['http','websocket']).parse(value);
  return {value:backend,result:backend};
 });return result.result;
}
