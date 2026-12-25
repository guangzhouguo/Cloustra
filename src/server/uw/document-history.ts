import {constants} from 'node:fs';
import {copyFile,mkdir,open,readFile,rename,rm,lstat,readdir} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {basename,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import type {UwDocument} from '../../shared/uw-documents.js';
import {DOCUMENT_HISTORY_LIMIT,MAX_DOCUMENT_REVISION,type DocumentHistoryScope,type DocumentVersionCause,type UwDocumentHistory,type UwDocumentHistoryVersion} from '../../shared/document-history.js';
export interface DocumentVersionPayload {observationId?:string;document:UwDocument;backgroundPath:string;compositePath:string;nativePath?:string}
export interface HistorySeed {payload:DocumentVersionPayload;createdAt:string;cause:DocumentVersionCause;legacyOrder:number}
export interface PreparedDocumentVersion {scope:DocumentHistoryScope;transactionId:string;requestId:string;expectedVersionId:string;version:UwDocumentHistoryVersion;payload:DocumentVersionPayload;stateDigest:string;fingerprint?:string}
interface Index {version:1;currentVersionId:string;versions:UwDocumentHistoryVersion[];digests:Record<string,string>;receipts:Record<string,{digest:string;versionId:string;fingerprint?:string}>;garbage:string[]}
const uuid=z.string().uuid(),scopeSchema=z.object({threadId:uuid,sourceKey:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const historyError=(status:number,message:string)=>Object.assign(new Error(message),{status});
export const digestBytes=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)])):value;
const stableId=(value:string)=>{const h=digestBytes(value);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
export async function historyJson<T>(path:string):Promise<T>{
 const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=await h.stat();if(!s.isFile()||s.size>2_000_000)throw historyError(503,'版本记录暂不可用。');return JSON.parse(await h.readFile('utf8'));}finally{await h.close();}
}
export async function atomicHistoryJson(path:string,value:unknown){
 const tmp=path+'.'+randomUUID()+'.tmp',h=await open(tmp,'wx',0o600);
 try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}
 try{
  // Windows readers without FILE_SHARE_DELETE can briefly block replacement.
  // Keep the old index and the caller's lock intact; never unlink the target or
  // weaken its permissions. Permanent denials still fail after bounded retries.
  for(let attempt=0;;attempt++)try{await rename(tmp,path);break;}catch(error){
   if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes((error as NodeJS.ErrnoException).code??'')||attempt>=8)throw error;
   await delay(Math.min(25*2**attempt,250));
  }
 }finally{await rm(tmp,{force:true});}
}
/** Shared filesystem lock across instances; callers use distinct lock names for nested stages. */
export async function withHistoryLock<T>(directory:string,name:string,run:()=>Promise<T>):Promise<T>{
 await mkdir(directory,{recursive:true,mode:0o700});if(!(await lstat(directory)).isDirectory())throw historyError(503,'版本目录无效。');
 const path=join(directory,`.${name}.lock`);let handle;
 for(let n=0;n<2;n++)try{handle=await open(path,'wx',0o600);break;}catch(error){
  if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
  const pid=Number(await readFile(path,'utf8').catch(()=>''));let dead=false;
  if(Number.isSafeInteger(pid)&&pid>0)try{process.kill(pid,0);}catch(e){dead=(e as NodeJS.ErrnoException).code==='ESRCH';}
  if(!dead)throw historyError(409,'此文件正在提交，请稍后使用同一次请求重试。');await rm(path,{force:true});
 }
 if(!handle)throw historyError(409,'此文件正在提交。');
 try{await handle.writeFile(String(process.pid));return await run();}finally{await handle.close();await rm(path,{force:true});}
}
export class DocumentHistoryStore {
 readonly directory:string;
 constructor(options:{directory:string}){this.directory=resolve(options.directory);}
 folder(scope:DocumentHistoryScope){scopeSchema.parse(scope);return join(this.directory,scope.threadId,scope.sourceKey);}
 private async index(scope:DocumentHistoryScope){try{return await historyJson<Index>(join(this.folder(scope),'index.json'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}}
 private public(index:Index):UwDocumentHistory{return {limit:DOCUMENT_HISTORY_LIMIT,currentVersionId:index.currentVersionId,versions:structuredClone(index.versions)};}
 async read(scope:DocumentHistoryScope){const index=await this.index(scope);return index?this.public(index):undefined;}
 private async digest(payload:DocumentVersionPayload){
  const d=payload.document;
  return digestBytes(JSON.stringify(stable({background:digestBytes(await readFile(payload.backgroundPath)),native:payload.nativePath?digestBytes(await readFile(payload.nativePath)):null,observationId:payload.observationId,kind:d.kind,pageCount:d.pageCount,ink:d.ink??{version:1,objects:[]},marks:d.marks??[],comments:d.comments??[]})));
 }
 private version(payload:DocumentVersionPayload,versionId:string,sequence:number,cause:DocumentVersionCause,createdAt=new Date().toISOString(),restoredFrom?:string):UwDocumentHistoryVersion{
  const d=payload.document;return {versionId,sequence,createdAt,cause,documentId:d.id,revision:d.revision,name:d.name,kind:d.kind,pageCount:d.pageCount,...(restoredFrom?{restoredFrom}:{})};
 }
 private async capture(scope:DocumentHistoryScope,id:string,payload:DocumentVersionPayload){
  if(payload.document.threadId!==scope.threadId||payload.document.sourceKey&&payload.document.sourceKey!==scope.sourceKey)throw historyError(404,'版本不属于当前文件。');
  const folder=join(this.folder(scope),uuid.parse(id));await mkdir(folder,{recursive:true,mode:0o700});
  if(!(await lstat(folder)).isDirectory())throw historyError(503,'版本目录无效。');
  try{
   const existing=await this.storedPayload(scope,id);
   if(await this.digest(existing)!==await this.digest(payload))throw historyError(409,'此请求已准备其他版本内容。');
   return existing;
  }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const names:{backgroundPath:string;compositePath:string;nativePath?:string}={backgroundPath:'background',compositePath:'composite',...(payload.nativePath?{nativePath:'native'}:{})};
  for(const key of ['backgroundPath','compositePath','nativePath'] as const)if(payload[key]){
   const target=join(folder,names[key]!);if(resolve(payload[key]!)!==target)await copyFile(payload[key]!,target,constants.COPYFILE_EXCL).catch(error=>{if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;});
  }
  const stored={document:payload.document,...(payload.observationId?{observationId:payload.observationId}:{}),...names};await atomicHistoryJson(join(folder,'state.json'),stored);
  return {...stored,backgroundPath:join(folder,names.backgroundPath),compositePath:join(folder,names.compositePath),...(names.nativePath?{nativePath:join(folder,names.nativePath)}:{})};
 }
 async readPayload(scope:DocumentHistoryScope,id:string):Promise<DocumentVersionPayload>{
  uuid.parse(id);const index=await this.index(scope);if(!index?.versions.some(v=>v.versionId===id))throw historyError(410,'此版本已淘汰。');
  return this.storedPayload(scope,id);
 }
 async storedPayload(scope:DocumentHistoryScope,id:string):Promise<DocumentVersionPayload>{
  const folder=join(this.folder(scope),uuid.parse(id)),stored=await historyJson<DocumentVersionPayload>(join(folder,'state.json'));
  for(const key of ['backgroundPath','compositePath','nativePath'] as const)if(stored[key]){if(basename(stored[key]!)!==stored[key])throw historyError(503,'版本文件记录无效。');stored[key]=join(folder,stored[key]!);}
  return stored;
 }
 async migrate(scope:DocumentHistoryScope,seeds:HistorySeed[]):Promise<UwDocumentHistory>{
  return withHistoryLock(this.folder(scope),'index',async()=>{
   const prior=await this.index(scope);if(prior)return this.public(prior);if(!seeds.length)throw historyError(404,'没有可迁移的版本。');
   const ordered=[...seeds].sort((a,b)=>a.legacyOrder-b.legacyOrder||a.createdAt.localeCompare(b.createdAt));
   if(ordered.some((v,n)=>n&&v.legacyOrder===ordered[n-1].legacyOrder&&v.createdAt===ordered[n-1].createdAt))throw historyError(409,'旧历史的先后顺序待确认，原数据仍保留。');
   const versions:UwDocumentHistoryVersion[]=[],digests:Record<string,string>={};
   for(let n=Math.max(0,ordered.length-5);n<ordered.length;n++){
    const seed=ordered[n],digest=await this.digest(seed.payload),id=stableId(JSON.stringify([scope,seed.payload.document.id,seed.payload.document.revision,digest]));
    await this.capture(scope,id,seed.payload);versions.unshift(this.version(seed.payload,id,seed.legacyOrder,seed.cause,seed.createdAt));digests[id]=digest;
   }
   const index:Index={version:1,currentVersionId:versions[0].versionId,versions,digests,receipts:{},garbage:[]};await atomicHistoryJson(join(this.folder(scope),'index.json'),index);return this.public(index);
  });
 }
 async prepare(scope:DocumentHistoryScope,input:{requestId:string;expectedVersionId:string;payload:DocumentVersionPayload;cause:DocumentVersionCause;restoredFrom?:string;fingerprint?:string}):Promise<PreparedDocumentVersion>{
  uuid.parse(input.requestId);uuid.parse(input.expectedVersionId);const index=await this.index(scope);if(!index)throw historyError(404,'文件历史尚未初始化。');
  const digest=await this.digest(input.payload),prior=index.receipts[input.requestId];
  if(prior&&(prior.digest!==digest||prior.fingerprint!==input.fingerprint))throw historyError(409,'此请求已用于其他版本内容。');
  if(prior&&!index.versions.some(v=>v.versionId===prior.versionId))throw historyError(410,'此请求保存的版本已淘汰，不会重复保存。');
  if(!prior&&index.currentVersionId!==input.expectedVersionId)throw historyError(409,'文件已有新版本，请重新核对。');
  const unchanged=index.digests[index.currentVersionId]===digest,sequence=index.versions[0].sequence+1;
  if(sequence>MAX_DOCUMENT_REVISION)throw historyError(409,'版本序号已达到上限。');
  const id=prior?.versionId??(unchanged?index.currentVersionId:stableId(JSON.stringify([scope,input.requestId])));
  const existing=index.versions.find(v=>v.versionId===id),payload=existing?await this.storedPayload(scope,id):await this.capture(scope,id,input.payload);
  const prepared:PreparedDocumentVersion={scope,transactionId:id,requestId:input.requestId,expectedVersionId:input.expectedVersionId,version:existing??this.version(input.payload,id,sequence,input.cause,undefined,input.restoredFrom),payload,stateDigest:digest,...(input.fingerprint?{fingerprint:input.fingerprint}:{})};
  return prepared;
 }
 async publish(prepared:PreparedDocumentVersion):Promise<UwDocumentHistory>{
  return withHistoryLock(this.folder(prepared.scope),'index',async()=>{
   const index=await this.index(prepared.scope);if(!index)throw historyError(404,'文件历史尚未初始化。');
   if(await this.digest(prepared.payload)!==prepared.stateDigest)throw historyError(409,'准备中的版本内容已改变。');
   const prior=index.receipts[prepared.requestId];if(prior){if(prior.digest!==prepared.stateDigest||prior.versionId!==prepared.version.versionId||prior.fingerprint!==prepared.fingerprint)throw historyError(409,'此请求已用于其他版本。');return this.public(index);}
   if(index.currentVersionId!==prepared.expectedVersionId)throw historyError(409,'文件已有新版本，请重新核对。');
   if(prepared.version.versionId!==index.currentVersionId){
    const next=[prepared.version,...index.versions],removed=next.splice(DOCUMENT_HISTORY_LIMIT);index.garbage.push(...removed.map(v=>v.versionId));
    index.versions=next;index.currentVersionId=prepared.version.versionId;index.digests[prepared.version.versionId]=prepared.stateDigest;
    for(const v of removed)delete index.digests[v.versionId];
   }
   index.receipts[prepared.requestId]={digest:prepared.stateDigest,versionId:prepared.version.versionId,...(prepared.fingerprint?{fingerprint:prepared.fingerprint}:{})};
   for(const id of Object.keys(index.receipts).slice(0,-256))delete index.receipts[id];
   await atomicHistoryJson(join(this.folder(prepared.scope),'index.json'),index);return this.public(index);
  });
 }
 async committed(prepared:PreparedDocumentVersion):Promise<UwDocumentHistory|undefined>{
  const index=await this.index(prepared.scope),receipt=index?.receipts[prepared.requestId];if(!receipt)return;
  if(receipt.versionId!==prepared.version.versionId||receipt.digest!==prepared.stateDigest||receipt.fingerprint!==prepared.fingerprint||await this.digest(prepared.payload)!==prepared.stateDigest)throw historyError(409,'提交请求的内容已改变。');
  return this.public(index!);
 }
 async request(scope:DocumentHistoryScope,id:string,fingerprint:string):Promise<UwDocumentHistoryVersion|undefined>{
  const index=await this.index(scope),receipt=index?.receipts[uuid.parse(id)];if(!receipt)return;
  if(receipt.fingerprint!==fingerprint)throw historyError(409,'此请求已用于其他操作。');
  const version=index!.versions.find(v=>v.versionId===receipt.versionId);if(!version)throw historyError(410,'此请求的版本已淘汰，不会重复保存。');return version;
 }
 async discardPrepared(scope:DocumentHistoryScope,id:string){
  await withHistoryLock(this.folder(scope),'index',async()=>{
   const index=await this.index(scope);if(index?.versions.some(v=>v.versionId===id))return;
   try{const journal=await historyJson<{prepared:{transactionId:string}}>(join(this.folder(scope),'commit.json'));if(journal.prepared.transactionId===id)return;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
   await rm(join(this.folder(scope),uuid.parse(id)),{recursive:true,force:true});
  });
 }
 async collect(scope:DocumentHistoryScope){
  await withHistoryLock(this.folder(scope),'index',async()=>{const index=await this.index(scope);if(!index)return;
   for(const id of index.garbage)if(!index.versions.some(v=>v.versionId===id))await rm(join(this.folder(scope),uuid.parse(id)),{recursive:true,force:true});
   index.garbage=[];await atomicHistoryJson(join(this.folder(scope),'index.json'),index);
   let pending:string|undefined;try{pending=(await historyJson<{prepared:{transactionId:string}}>(join(this.folder(scope),'commit.json'))).prepared.transactionId;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
   // Crash-only orphans get a grace period so a concurrent prepare remains protected.
   for(const id of await readdir(this.folder(scope)))if(uuid.safeParse(id).success&&id!==pending&&!index.versions.some(v=>v.versionId===id)){
    const path=join(this.folder(scope),id),info=await lstat(path);if(info.isDirectory()&&info.mtimeMs<Date.now()-24*60*60*1000)await rm(path,{recursive:true,force:true});
   }
  });
 }
}
