import {CODEX_QUESTION_IGNORE_CAPABILITY,type CodexInteractionAnswer,type CodexInteractionView} from '../shared/codex-interactions';
import {writeRemoteUpload} from './remote-upload-writer';
import {sessionFilesSocketReady} from './session-sync-socket';
import {openSessionFileSocket,type SessionFilePeer} from './session-file-socket';
import {runQueuedUpload,sendUploadRequest} from './upload-transport';
import {uploadTransfer} from './upload-transfer';
import {cloudUploadBackend,prepareRemoteUploadIdentity,admitRemote,renewVerifiedQuestionAnswer,readRemoteOwnership,reconcileRemoteMutation} from './remote-mutation-journal';
export {pendingRemoteMutations,reconcileRemoteMutation} from './remote-mutation-journal';
import {getDirectController,directSelected,captureAccessCheck,getAccessSignal,getToken,getAccessMode,readUploadBytes,openServiceEventsSocket,serviceEventsUrl} from './api';
import {remoteReceiptOwner,remoteContract,validateRemoteCall} from '../shared/remote/registry';
import {isLegacyPreviewReadOperation} from '../shared/remote/documents';
import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts';
import {allowsEmptyUpload,downloadManifestSchema,uploadProgressSchema} from '../shared/remote/transfers';
import {computerUrl,isPairedRoomAccess} from './computer-scope';
import {createRemoteFile} from './remote-file-reader';
import {cachedDownloadRange} from './download-range-cache';
import {openCloudDownload} from './cloud-download';
import {digestFile} from './file-digest';
import {sha256} from '@noble/hashes/sha2.js';
import type {ServerEvent} from '../shared/session-sync';
import type {RemoteFile,TransferOptions} from './remote-transport-types';
export type {RemoteFile,TransferOptions} from './remote-transport-types';
import {directBrowserScope} from './message-route';
export interface RemoteTransferActivity {id:number;scope:string;threadId?:string;owner:'cloud'|'direct';kind:'upload'|'download';name:string;phase:string;loaded:number;confirmed:number;total:number}
let transferSequence=0,transfers:readonly RemoteTransferActivity[]=[];
const transferListeners=new Set<()=>void>();
export const getRemoteTransfers=()=>transfers;
export const subscribeRemoteTransfers=(listener:()=>void)=>{transferListeners.add(listener);return()=>{transferListeners.delete(listener);};};
export function trackTransfer(owner:'cloud'|'direct',kind:'upload'|'download',name:string,total:number,threadId?:string){
 const id=++transferSequence,signal=getAccessSignal();
 const publish=()=>{for(const listener of transferListeners)listener();};
 transfers=[...transfers,{id,scope:directBrowserScope(),threadId,owner,kind,name,phase:'queued',loaded:0,confirmed:0,total}];publish();
 const finish=()=>{signal.removeEventListener('abort',finish);if(transfers.some(row=>row.id===id)){transfers=transfers.filter(row=>row.id!==id);publish();}};
 signal.addEventListener('abort',finish,{once:true});
 return {finish,update:(value:Partial<Pick<RemoteTransferActivity,'phase'|'loaded'|'confirmed'|'total'|'name'>>)=>{if(!signal.aborted){transfers=transfers.map(row=>row.id===id?{...row,...value}:row);publish();}}};
}
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
export function remotePath(call:RemoteCall){const contract=remoteContract(call.operation)!;const path=contract.path.replace(/:([A-Za-z]+)/g,(_,name:string)=>encodeURIComponent(call.params[name]));const query=new URLSearchParams(call.query);return path+(query.size?'?'+query:'');}
function lifetime(signal?:AbortSignal){return AbortSignal.any([getAccessSignal(),...(signal?[signal]:[])]);}
/** A captured cloud handle may drain after selection changes, but never renew its deadline. */
export function captureCloudRemoteLifetime(){
 const controller=getDirectController(),access=getAccessSignal(),abort=new AbortController();
 let released=false,retired=false,timer:ReturnType<typeof setTimeout>|undefined,unsubscribe=()=>{};
 const release=()=>{if(released)return;released=true;clearTimeout(timer);unsubscribe();access.removeEventListener('abort',cancel);if(typeof window!=='undefined')window.removeEventListener('pagehide',cancel);};
 const cancel=()=>{if(released)return;abort.abort(new DOMException('Captured cloud connection closed','AbortError'));release();};
 const changed=()=>{if(!released&&!retired&&controller.snapshot.preference==='direct'){retired=true;timer=setTimeout(cancel,120000);timer.unref?.();}};
 unsubscribe=controller.subscribe(changed);access.addEventListener('abort',cancel,{once:true});if(typeof window!=='undefined')window.addEventListener('pagehide',cancel);changed();if(access.aborted)cancel();
 return {signal:abort.signal,release};
}
type FileLease=ReturnType<ReturnType<typeof getDirectController>['captureBusiness']>|{peer:SessionFilePeer;signal:AbortSignal;release:()=>void};
async function captureCloudFilePeer(signal?:AbortSignal,previouslyNegotiated=false):Promise<FileLease|undefined>{
 if(!previouslyNegotiated&&!sessionFilesSocketReady())return;
 const life=captureCloudRemoteLifetime(),active=AbortSignal.any([lifetime(signal),life.signal]),check=captureAccessCheck(active);let peer:SessionFilePeer|undefined;
 try{peer=await openSessionFileSocket({url:serviceEventsUrl(window.location.href,getToken()).toString(),token:getToken(),check,signal:active});check();return {peer,signal:peer.signal,release:()=>{peer?.close();life.release();}};}
 catch{peer?.close();life.release();check();return; /* Handshake only: no file operation has been dispatched. */}
}

// At most one unused connection per page. It carries no file commands until
// claimed and is never shared across uploads, users or selected computers.
type SpareUpload = {
 valid:()=>boolean; take:(signal:AbortSignal)=>Promise<FileLease|undefined>; discard:()=>void;
};
let spareUpload:SpareUpload|undefined;
export function warmComposerUpload(){
 if(typeof window==='undefined'||!getToken()||isPairedRoomAccess()||directSelected()||!sessionFilesSocketReady())return;
 if(spareUpload?.valid())return;
 spareUpload?.discard();
 const controller=new AbortController(),access=getAccessSignal(),scope=directBrowserScope(),token=getToken(),mode=getAccessMode();
 const valid=()=>!access.aborted&&getAccessSignal()===access&&getToken()===token&&getAccessMode()===mode&&directBrowserScope()===scope&&!directSelected()&&!isPairedRoomAccess()&&sessionFilesSocketReady();
 const opening=captureCloudFilePeer(controller.signal).catch(()=>undefined);
 const detach=()=>{
  clearTimeout(timer);window.removeEventListener('pagehide',discard);access.removeEventListener('abort',discard);
  if(spareUpload===entry)spareUpload=undefined;
 };
 const discard=()=>{
  if(spareUpload!==entry)return;
  detach();controller.abort();void opening.then(peer=>peer?.release());
 };
 const take=async(signal:AbortSignal)=>{
  detach();
  const stop=()=>controller.abort();
  signal.addEventListener('abort',stop,{once:true});
  try{
   const peer=await opening;
   if(peer&&!signal.aborted&&!peer.signal.aborted&&valid())return peer;
   peer?.release();signal.throwIfAborted();
   return undefined;
  }finally{signal.removeEventListener('abort',stop);}
 };
 const entry={valid,take,discard};
 spareUpload=entry;
 const timer=setTimeout(discard,45000);timer.unref?.();
 window.addEventListener('pagehide',discard,{once:true});access.addEventListener('abort',discard,{once:true});
 void opening.then(peer=>{
  if(spareUpload!==entry)return;
  if(!peer||peer.signal.aborted||!valid())discard();
  else peer.signal.addEventListener('abort',discard,{once:true});
 });
}
async function composerPeer(signal:AbortSignal){
 const spare=spareUpload;
 if(!spare)return captureCloudFilePeer(signal);
 if(!spare.valid()){spare.discard();return captureCloudFilePeer(signal);}
 return spare.take(signal);
}
async function httpResult(response:Response):Promise<RemoteJsonResult>{return {status:response.status,body:response.status===204?undefined:await response.json()};}
function requireSuccess(result:RemoteJsonResult){if(result.status>=400)throw Object.assign(Error('操作结果待核对，请核对原操作；不会自动重发。'),{status:result.status,...(result.body&&typeof result.body==='object'&&'code'in result.body?{code:result.body.code}:{})});return result;}
// A retained transport receipt can outlive a failed async question submission.
// Recovery reads the same principal, route and exact native prompt. Only the
// submit that finds an older unresolved envelope can claim one replacement.
async function checkFencedAsyncAnswer(call:RemoteCall,owner:'cloud'|'direct',signal:AbortSignal):Promise<RemoteJsonResult|undefined>{
 const id=call.requestId!,uncertain=new RemoteUncertainError(id,owner);
 const answer=call.body as CodexInteractionAnswer;
 const access=captureAccessCheck(signal);
 const check=()=>{access();if(owner!==(directSelected()?'direct':'cloud'))throw uncertain;};
 check();
 if(call.operation!=='codex.answer'||!answer.answers||!/^async:[a-f0-9]{64}(?::[0-9]+)?$/.test(answer.requestId))throw uncertain;
 const original=await requestRemote({operation:'core.mutationReceipt',params:{id},query:{}},signal);
 check();
 const recorded=original.body as {threadId?:string;requestId?:string;status?:string;state?:string;reconcileRequired?:boolean}|null;
 const threadId=call.params.id;
 if(original.status===200&&recorded?.threadId===threadId&&recorded.requestId===answer.requestId&&['pending','resolved'].includes(recorded.status??'')){
  await reconcileRemoteMutation(id);check();
  return original;
 }
 if(original.status!==409||recorded?.reconcileRequired!==true||recorded.state!=='uncertain')throw uncertain;
 const read=await requestRemote({operation:'codex.interactions',params:{id:threadId},query:{source:'history',capabilities:CODEX_QUESTION_IGNORE_CAPABILITY}},signal);
 check();
 const history=read.body as CodexInteractionView|null;
 if(read.status!==200||history?.source!=='history'||history.threadId!==threadId||history.warning||!Array.isArray(history.questionHistory))throw uncertain;
 const item=history.questionHistory.find(row=>row.id===answer.requestId&&row.threadId===threadId);
 if(item?.kind!=='question'||!item.sourceItemId||item.state!=='unanswered'||item.responding!==false||item.deliveryStatus&&item.deliveryStatus!=='failed')throw uncertain;
 const remaining=item.questions?.filter(question=>!Object.hasOwn(item.answers??{},question.id));
 if(!remaining?.length||remaining.length!==Object.keys(answer.answers).length||!remaining.every(question=>Object.hasOwn(answer.answers!,question.id)))throw uncertain;
 // The caller decides whether it has already posted during this click.
 return undefined;
}
const postingAnswers = new Set<string>();
export function isPostingAnswer(requestId: string) { return postingAnswers.has(requestId); }
/** Every handle captures the selection before its first await. No fallback or replay. */
export async function requestRemote(input:RemoteCall,signal?:AbortSignal):Promise<RemoteJsonResult>{
 let call=structuredClone(validateRemoteCall(input));const direct=directSelected(),lease=direct?getDirectController().captureBusiness():undefined;
 const active=lifetime(signal),check=captureAccessCheck(active);let admitted=false,postingAnswer:string|undefined;
 try{check();
  // Older hosts require an envelope ID for these POST reads. A fresh transient
  // ID satisfies them without creating a write fence or retrying the request.
  if(getAccessMode()==='public'&&isLegacyPreviewReadOperation(call.operation)&&!call.requestId)call={...call,requestId:crypto.randomUUID()};
  if(getAccessMode()==='public'&&remoteReceiptOwner(call)==='ledger'){
    const ownership=await admitRemote(call,direct?'direct':'cloud');check();
    call={...call,requestId:ownership.entry.requestId};admitted=ownership.admitted;
    if(!ownership.admitted){
      const {owner,requestId}=ownership.entry;
      if(owner!==(direct?'direct':'cloud')||call.operation!=='codex.answer')throw new RemoteUncertainError(requestId,owner);
      const receipt=await checkFencedAsyncAnswer(call,owner,active);
      if(receipt)return receipt;
      check();
      if(direct!==directSelected())throw new RemoteUncertainError(requestId,owner);
      const replacement=await renewVerifiedQuestionAnswer(call,owner);
      check();
      if(!replacement||direct!==directSelected())throw new RemoteUncertainError(replacement??requestId,owner);
      call={...call,requestId:replacement};admitted=true;
    }
  }
  if(admitted&&call.operation==='codex.answer'&&call.requestId){postingAnswer=call.requestId;postingAnswers.add(postingAnswer);}
  const answerWrite=!!postingAnswer&&(call.body as CodexInteractionAnswer).requestId.startsWith('async:');
  let result:RemoteJsonResult;
  try {
    if(lease)result=await lease.peer.requestRemote(call,AbortSignal.any([active,lease.signal]));
    else {
      const headers:Record<string,string>={'Content-Type':'application/json','X-Butler-Token':getToken()};
      if(getAccessMode()==='public'&&call.requestId)headers['X-Butler-Request-Id']=call.requestId;
      result=await httpResult(await fetch(computerUrl(remotePath(call)),{method:remoteContract(call.operation)!.method,credentials:'same-origin',headers,
        ...(call.body===undefined?{}:{body:JSON.stringify(call.body)}),signal:active}));
    }
  }catch(error){
    check();
    if(direct&&admitted&&call.requestId&&error instanceof Error&&'notDispatched'in error&&error.notDispatched===true){
      await reconcileRemoteMutation(call.requestId);admitted=false;throw error;
    }
    throw error;
  }
  check();
  if(answerWrite&&result.status===409&&needsReconciliation(result))
    return {...result,body:{...(result.body as object),error:'这次提交未获主机确认，你的选择已保留。'}};
  if(getAccessMode()==='public'&&call.requestId&&remoteReceiptOwner(call)==='ledger'&&!needsReconciliation(result))await reconcileRemoteMutation(call.requestId);
  return result;
 }catch(error){

  if(admitted&&call.requestId&&!(error instanceof Error&&error.name==='AbortError'))throw new RemoteUncertainError(call.requestId,direct?'direct':'cloud');
  throw error;
 }finally{if(postingAnswer)postingAnswers.delete(postingAnswer);lease?.release();}
}

export class RemoteUncertainError extends Error {
 readonly code='REMOTE_UNCERTAIN';
 constructor(public readonly requestId:string,public readonly owner:'cloud'|'direct'){super('尚未收到原操作的确认，已保留发送记录。');}
}
function needsReconciliation(result:RemoteJsonResult){return result.status>=500||!!(result.body&&typeof result.body==='object'&&'reconcileRequired'in result.body&&result.body.reconcileRequired);}
/** A missing/expired receipt stays uncertain. A mode switch never resubmits it. */
export async function lookupRemoteMutation(requestId:string,signal?:AbortSignal){
 const ownership=await readRemoteOwnership(requestId);if(!ownership)throw Error('原操作记录不可用。');
 if(remoteReceiptOwner(ownership)!=='ledger'||ownership.owner!==(directSelected()?'direct':'cloud'))throw new RemoteUncertainError(requestId,ownership.owner);
 const result=await requestRemote({operation:'core.mutationReceipt',params:{id:requestId},query:{}},signal);
 if(result.status>=400||needsReconciliation(result))throw new RemoteUncertainError(requestId,ownership.owner);
 await reconcileRemoteMutation(requestId);return result;
}

/** Reserve a fresh domain identity before passing it to any owning UI/domain code. */
export async function prepareRemoteUpload(input:RemoteCall,file:File,signal?:AbortSignal){
 const call=structuredClone(validateRemoteCall(input)),owner=directSelected()?'direct':'cloud',active=lifetime(signal),check=captureAccessCheck(active);check();
 const digest=await digestFile(file,active);check();return (await prepareRemoteUploadIdentity(call,owner,{size:file.size,sha256:digest,name:file.name,mime:file.type||'application/octet-stream'})).entry;
}
export async function uploadRemote(input:RemoteCall,file:File,options:TransferOptions={}):Promise<RemoteJsonResult>{
 let call=structuredClone(validateRemoteCall(input));const contract=remoteContract(call.operation)!;
 if(contract.bodyKind!=='binary'||!file.size&&!allowsEmptyUpload(call,file.name)||file.size>contract.bodyLimit)throw Error('文件不符合上传限制。');
 if(options.resumeId&&call.query.uploadId&&options.resumeId!==call.query.uploadId)throw Error('原上传标识与恢复标识不符。');
 const direct=directSelected();let lease:FileLease|undefined=direct?getDirectController().captureBusiness():undefined;
 const recoveryLife=direct?undefined:captureCloudRemoteLifetime();
 const lifetimeSignal=AbortSignal.any([lifetime(options.signal),...(lease?[lease.signal]:[]),...(recoveryLife?[recoveryLife.signal]:[])]),authorization=captureAccessCheck(lifetimeSignal),uploadToken=getToken();
 const activity=trackTransfer(direct?'direct':'cloud','upload',file.name,file.size,options.displayThreadId??call.params.threadId??call.query.threadId),originalOptions=options;
 options={...options,onProgress:(confirmed,total)=>{activity.update({confirmed,total});originalOptions.onProgress?.(confirmed,total);},onUploadProgress:progress=>{activity.update(progress);originalOptions.onUploadProgress?.(progress);}};
 const report=(loaded:number,total:number)=>{options.onProgress?.(loaded,total);options.onUploadProgress?.({phase:loaded===total?'processing':'uploading',loaded,total});};
 try{options.onUploadProgress?.({phase:'queued',loaded:0,total:file.size});return await runQueuedUpload(async signal=>{
  const check=()=>{authorization();signal.throwIfAborted();lease?.signal.throwIfAborted();};check();
  const composer=call.operation==='core.uploadCodexImage'||call.operation==='documents.postCodexSessionsByThreadIdDocumentsUpload'&&call.query.membership==='deferred';
  let bytes:ArrayBuffer|undefined;
  let digest:string;
  options.onUploadProgress?.({phase:'reading',loaded:0,total:file.size});
  if(!direct&&composer&&file.size<=4*1024*1024){
   // Read once while negotiating. Bound the snapshot to 4 MiB per active
   // upload. The journal and any reconnect must use the exact same bytes.
   const opening=composerPeer(signal);
   const reading=readUploadBytes(file,signal).then(data=>{
    if(data.byteLength!==file.size)throw Error('所选文件未读取完整。');
    return {data,hash:hex(sha256(new Uint8Array(data)))};
   });
   try{
    const [peer,snapshot]=await Promise.all([opening,reading]);
    lease=peer;bytes=snapshot.data;digest=snapshot.hash;
   }catch(error){void opening.then(peer=>peer?.release(),()=>{});throw error;}
  }else{
   if(!direct)lease=await (composer?composerPeer(signal):captureCloudFilePeer(signal));check();
   bytes=lease?undefined:await readUploadBytes(file,signal);check();
   if(bytes&&bytes.byteLength!==file.size)throw Error('所选文件未读取完整。');
   digest=bytes?hex(sha256(new Uint8Array(bytes))):await digestFile(file,signal);
  }
  check();
  const owner=direct?'direct':'cloud',ownership=await admitRemote(call,owner,'upload',{size:file.size,sha256:digest,name:file.name,mime:file.type||'application/octet-stream'},options.resumeId??(contract.receiptOwner==='domain'?call.query.uploadId:undefined));check();
  const id=ownership.entry.requestId,resume=!ownership.admitted,lookupOnly=!ownership.entry.pending;if(ownership.entry.owner!==owner)throw new RemoteUncertainError(id,ownership.entry.owner);
  if(!direct){
   const backend=await cloudUploadBackend(ownership.entry,lease?'websocket':'http',ownership.admitted);check();
   if(backend==='http'&&lease){lease.release();lease=undefined;}
   if(backend==='websocket'&&!lease)throw new RemoteUncertainError(id,'cloud');
   if(!lease&&!bytes){bytes=await readUploadBytes(file,signal);check();if(bytes.byteLength!==file.size)throw Error('所选文件未读取完整。');}
  }
  options.onTransport?.(direct?'direct':lease?'websocket':'https');
  if(!lease){
   const kind=call.operation==='core.uploadAttachment'?'attachments':call.operation==='core.uploadCodexImage'?'codex-images':undefined;
   let result:RemoteJsonResult;
   if(kind){
    const body=await uploadTransfer({id,resumeOnly:resume,lookupOnly,kind,threadId:call.query.threadId,name:file.name,mime:file.type||'application/octet-stream',bytes:bytes!,signal,onConfirmed:options.onProgress,onProgress:options.onUploadProgress,request:async value=>{
     check();const response=value.method==='PUT'?await sendUploadRequest(value.path,{'Content-Type':'application/octet-stream','X-Butler-Token':uploadToken,'X-Butler-Upload-Id':id,...value.headers},value.body as Blob,value.signal,value.onProgress,'PUT'):await fetch(computerUrl(value.path),{method:value.method,credentials:'same-origin',headers:{'Content-Type':'application/json','X-Butler-Token':uploadToken,'X-Butler-Upload-Id':id,...value.headers},...(value.body===undefined?{}:{body:value.body instanceof Blob?value.body:JSON.stringify(value.body)}),signal:value.signal});const outcome=await httpResult(response);check();requireSuccess(outcome);return outcome.body;
    }});result={status:201,body};
   }else{
    // Explicit document/library retries retain the domain request ID and exact
    // journal-validated bytes. Its immutable save receipt prevents a second revision.
    const domainSaveRetry=(call.operation==='documents.postCodexSessionsByThreadIdDocumentsByDocIdNative'||call.operation==='files.upload'||call.operation==='clipboard.boardUpload')&&contract.receiptOwner==='domain';
    if(resume&&!domainSaveRetry)throw new RemoteUncertainError(id,owner);
    result=await httpResult(await sendUploadRequest(remotePath(call),{'Content-Type':file.type||'application/octet-stream','X-Butler-Token':uploadToken,...(getAccessMode()==='public'?{'X-Butler-Request-Id':id}:{}),'X-Butler-Upload-Id':id,'X-File-Name':encodeURIComponent(file.name)},new Blob([bytes!],{type:file.type||'application/octet-stream'}),signal,options.onUploadProgress,contract.method as 'POST'));if(result.status<400)options.onProgress?.(file.size,file.size);}
   check();if(!needsReconciliation(result))await reconcileRemoteMutation(id);return result;
  }
  if(contract.receiptOwner==='domain')call={...call,query:{...call.query,uploadId:id}};
  else if(contract.receiptOwner==='ledger')call={...call,requestId:id};
  let queryOriginal=resume,finalizationDispatched=false,recoveries=0,confirmed=0;
  let uncertainCompletion:RemoteJsonResult|undefined;
  for(;;){
   try{
    const peer=lease!.peer;
    const progress=uploadProgressSchema.parse(requireSuccess(await peer.transfer(queryOriginal?{kind:'upload-status',id}:{kind:'upload-create',metadata:{id,purpose:call,name:file.name,mime:file.type||'application/octet-stream',size:file.size,sha256:digest}},signal)).body);check();
    if(progress.id!==id)throw Error('上传回执与原文件不匹配。');
    if(progress.state==='complete'&&progress.result){await reconcileRemoteMutation(id);return progress.result;}
    if(uncertainCompletion)return uncertainCompletion;
    if(lookupOnly||finalizationDispatched||progress.state!=='uploading')throw new RemoteUncertainError(id,owner);
    const offset=progress.confirmedBytes;if(offset<confirmed||offset>file.size||offset%65536!==0&&offset!==file.size)throw Error('上传进度无效。');
    confirmed=offset;report(offset,file.size);
    const ranges=peer.capabilities?.uploadRanges===true;
    await writeRemoteUpload(bytes?new Uint8Array(bytes):file,offset,{rangeBytes:ranges?1048576:65536,window:ranges&&'uploadWindow' in peer.capabilities!&&peer.capabilities.uploadWindow===2?2:1,signal,check,onConfirmed:bytes=>{confirmed=bytes;report(bytes,file.size);},write:async(offset,bytes,signal)=>{const next=uploadProgressSchema.parse(requireSuccess(await peer.writeStream(id,offset/65536,bytes,hex(sha256(bytes)),signal)).body);if(next.id!==id||next.state!=='uploading')throw Error('上传进度无效。');return next.confirmedBytes;}});
    check();finalizationDispatched=true;
    const result=await peer.transfer({kind:'upload-complete',id},signal);check();
    if(needsReconciliation(result)){
     // A failed completion response can follow a durable save. Read the
     // original receipt once, preserving the error if the save is unconfirmed.
     uncertainCompletion=result;queryOriginal=true;
     options.onUploadProgress?.({phase:'recovering',loaded:confirmed,total:file.size});continue;
    }
    await reconcileRemoteMutation(id);return result;
   }catch(error){
    authorization();signal.throwIfAborted();
    // Reopen only the original file backend. A finalized operation is queried,
    // never replayed; HTTP and direct-mode migration are not recovery paths.
    if(direct||directSelected()||recoveries>=2||!lease!.signal.aborted||!(error instanceof Error)||'status'in error||!('code'in error&&error.code==='NETWORK'||error.name==='AbortError'))throw error;
    queryOriginal=true;recoveries++;lease!.release();
    options.onUploadProgress?.({phase:'recovering',loaded:confirmed,total:file.size});
    await new Promise<void>((resolve,reject)=>{
     const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};
     const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},recoveries*250);
     signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    });
    authorization();signal.throwIfAborted();if(directSelected())throw new RemoteUncertainError(id,owner);
    const replacement=await captureCloudFilePeer(signal,true);
    if(!replacement)throw new RemoteUncertainError(id,owner);lease=replacement;authorization();signal.throwIfAborted();
   }
  }
 },lifetimeSignal,lease||['core.uploadAttachment','core.uploadCodexImage'].includes(call.operation)?Math.max(120000,Math.ceil(file.size/65536)*2000):120000);}finally{activity.finish();lease?.release();recoveryLife?.release();}
}
/** Trust only a syntactically valid declared media type. Parameters describe
 * its encoding; the native sink accepts the normalized essence only. */
function declaredMime(value:string|null):string {
 if(!value)return 'application/octet-stream';
 const token="[!#$%&'*+.^_`|~0-9A-Za-z-]+";
 const parameter=new RegExp('^'+token+'=(?:'+token+'|"(?:[\\t !#-\\[\\]-~]|\\\\[\\t -~])*")$');
 const parts=value.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/),mime=parts.shift()!.trim().toLowerCase();
 if(!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime)||parts.some(part=>!parameter.test(part.trim())))return 'application/octet-stream';
 return mime;
}
export async function readRemoteFile(input:RemoteCall,options:TransferOptions & {showTransfer?:boolean}={}):Promise<RemoteFile>{
 const call=structuredClone(validateRemoteCall(input)),contract=remoteContract(call.operation)!;if(contract.responseKind!=='file'||contract.mutation!=='read')throw Error('文件地址无效。');
 const direct=directSelected(),lease:FileLease|undefined=direct?getDirectController().captureBusiness():await captureCloudFilePeer(options.signal),cloudLife=lease?undefined:captureCloudRemoteLifetime(),peerAbort=new AbortController();
 const peerClosed=()=>peerAbort.abort(lease?.signal.reason);lease?.signal.addEventListener('abort',peerClosed,{once:true});
 const activity=options.showTransfer===false?undefined:trackTransfer(direct?'direct':'cloud','download','文件',0);
 if(activity){
  const {onProgress}=options;
  options={...options,onProgress:(confirmed,total)=>{activity.update({phase:'reading',loaded:confirmed,confirmed,total});onProgress?.(confirmed,total);}};
 }
 const signal=AbortSignal.any([lifetime(options.signal),peerAbort.signal,...(cloudLife?[cloudLife.signal]:[])]),check=captureAccessCheck(signal);
 if(lease){let id:string|undefined;const release=async()=>{activity?.finish();try{if(id&&!lease.signal.aborted)await lease.peer.transfer({kind:'transfer-release',id},AbortSignal.timeout(5000));}finally{lease.signal.removeEventListener('abort',peerClosed);lease.release();}};
  try{check();const result=requireSuccess(await lease.peer.transfer({kind:'download-open',call},signal));const candidate=(result.body as {id?:unknown})?.id;if(typeof candidate==='string'&&/^[a-f0-9-]{36}$/i.test(candidate))id=candidate;const manifest=downloadManifestSchema.parse(result.body);id=manifest.id;activity?.update({name:manifest.name,total:manifest.size});check();return createRemoteFile(manifest,{read:(index,readSignal)=>lease.peer.readStream(manifest.id,index,AbortSignal.any([signal,readSignal])),...(lease.peer.capabilities?.downloadRanges&&lease.peer.readStreamRange?{readRange:(index:number,readSignal:AbortSignal)=>{const active=AbortSignal.any([signal,readSignal]),read=()=>lease.peer.readStreamRange!(manifest.id,index,active);return options.retainDownload?cachedDownloadRange(manifest,index,active,read):read();}}:{}),release},{...options,signal});}catch(error){void release().catch(()=>{});throw error;}
 }
 try{check();if(options.retainDownload){const file=await openCloudDownload(call,options,signal,getToken(),check,()=>{activity?.finish();cloudLife?.release();});if(file){activity?.update({name:file.name,total:file.size});return file;}}
 // A file read may require an explicit, CSRF-protected POST. Preserve that
 // contract if the peer disappears before we open the download.
 const init:RequestInit=contract.method==='POST'
  ?{method:'POST',headers:{'X-Butler-Token':getToken(),'Content-Type':'application/json'},body:JSON.stringify(call.body)}
  :{headers:{'X-Butler-Token':getToken()}};
 const response=await fetch(computerUrl(remotePath(call)),{...init,credentials:'same-origin',signal});check();if(!response.ok||!response.body)throw Object.assign(Error('文件读取失败。'),{status:response.status});
 const size=Number(response.headers.get('Content-Length')),reader=response.body.getReader();if(!Number.isSafeInteger(size)||size<0||!response.headers.has('Content-Length')){void reader.cancel();throw Error('文件大小不可用。');}
 let pending:Uint8Array|undefined,offset=0,closed=false;let controller:ReadableStreamDefaultController<Uint8Array>;
 const cancel=async(reason?:unknown)=>{if(closed)return;closed=true;activity?.finish();cloudLife?.release();signal.removeEventListener('abort',abort);pending=undefined;controller.error(reason??new DOMException('Aborted','AbortError'));await reader.cancel(reason);};
 const abort=()=>{void cancel(signal.reason).catch(()=>{});};
 const stream=new ReadableStream<Uint8Array>({start:c=>{controller=c;signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();},async pull(c){try{check();if(!pending?.length){const part=await reader.read();check();if(part.done){if(offset!==size)throw Error('文件长度校验失败。');closed=true;activity?.finish();cloudLife?.release();signal.removeEventListener('abort',abort);c.close();return;}pending=part.value;}const bytes=pending.slice(0,65536);pending=pending.subarray(bytes.length);offset+=bytes.length;if(offset>size)throw Error('文件长度校验失败。');options.onProgress?.(offset,size);c.enqueue(bytes);}catch(error){await cancel(error);}},cancel:reason=>cancel(reason)},{highWaterMark:0});
 const disposition=response.headers.get('Content-Disposition')??'';let name='download';try{name=decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]??/filename="([^"]+)"/i.exec(disposition)?.[1]??name);}catch{}
 activity?.update({name,total:size});
 return {name:name.replace(/[\\/\x00-\x1f]/g,'_'),mime:declaredMime(response.headers.get('Content-Type')),size,version:response.headers.get('ETag')??'',stream,cancel};
 }catch(error){activity?.finish();cloudLife?.release();throw error;}
}
const eventListeners=new Set<(event:ServerEvent)=>void>();
export function publishRemoteEvent(event:ServerEvent){for(const listener of eventListeners)listener(event);}
export function subscribeRemote(listener:(event:ServerEvent)=>void):()=>void{eventListeners.add(listener);return()=>{eventListeners.delete(listener);};}

export function openDirectVerificationSocket(){
 const lease=getDirectController().captureBusiness();
 try{if(!lease.peer.openVerification)throw Error('此连接暂不支持验证画面。');return lease.peer.openVerification(()=>lease.release());}catch(error){lease.release();throw error;}
}
/** Freeze the selected transport for this stream; never fall back mid-read. */
export function openRemoteBrowserSocket():import('./remote-transport-types').BrowserDataSocket {
 const check=captureAccessCheck();check();
 if(directSelected()){
  const lease=getDirectController().captureBusiness();
  try{if(!lease.peer.openBrowser)throw Error('此直连暂不支持浏览器数据流，请更新主机。');const socket=lease.peer.openBrowser(()=>lease.release());return Object.assign(socket,{transport:'direct'});}catch(error){lease.release();throw error;}
 }
 const life=captureCloudRemoteLifetime(),ws=openServiceEventsSocket();ws.binaryType='arraybuffer';let ended=false;
 const finish=(code:number)=>{if(ended)return;ended=true;life.release();life.signal.removeEventListener('abort',abort);socket.readyState=3;socket.onclose?.({code});};
 const abort=()=>{ws.close();finish(4001);};
 const socket:import('./remote-transport-types').BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,
  send:value=>{check();if(ended||ws.readyState!==WebSocket.OPEN)throw Error('Browser stream closed');ws.send(value);},close:()=>{ws.close();finish(1000);},
 };
 ws.onopen=()=>{try{check();socket.readyState=1;socket.onopen?.();}catch{abort();}};
 ws.onmessage=event=>{try{check();if(ended)return;if(event.data instanceof ArrayBuffer)socket.onmessage?.({data:new Uint8Array(event.data)});}catch{abort();}};
 ws.onclose=event=>finish(event.code);ws.onerror=()=>socket.onerror?.();life.signal.addEventListener('abort',abort,{once:true});if(life.signal.aborted)abort();
 return Object.assign(socket,{transport:'cloud'});
}
