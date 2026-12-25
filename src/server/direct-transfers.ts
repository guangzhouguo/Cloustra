import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts.js';
import {remoteContract,validateRemoteCall} from '../shared/remote/registry.js';
import {uploadMetadataSchema,downloadManifestSchema,transferHashSchema,type UploadMetadata,type UploadProgress,type DownloadManifest,type TransferBlock} from '../shared/remote/transfers.js';
import type {RemoteContext,RemoteFileSource,FinalizeRemoteStagedUpload} from './remote/types.js';
import {canonicalReceipt,receiptResultDigest} from './remote/receipt-results.js';
import {BLOCK_BYTES,TRANSFER_TTL,COMPLETED_RETENTION,DirectTransferStore,transferError,transferId,type TransferRow} from './direct-transfer-store.js';
import {freezeDownload,hashStaging} from './direct-download-snapshots.js';
import type {DirectTransferService} from './direct-business-manager.js';
interface Options {
 dataDir:string;now?:()=>number;finalize:FinalizeRemoteStagedUpload;
 resolveFile:(call:RemoteCall,context:RemoteContext)=>Promise<RemoteFileSource>;
 /** Called only after matching the durable owner/purpose. Lookup, never execute. */
 lookupReceipt:(call:RemoteCall,context:RemoteContext,content:{size:number;sha256:string})=>Promise<RemoteJsonResult|undefined>;
 /** Synchronous cross-protocol admission, immediately followed by row insertion. */
 assertUploadAvailable?:(id:string)=>void;
 /** Host admission gate, also used by existing WebSocket/direct connections. */
 assertAvailable?:()=>void;
}
const digest=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const resultDigest=(result:RemoteJsonResult)=>receiptResultDigest({kind:'json',...result});
/** Durable owner-bound file service. No response bodies are archived here. */
export class DirectTransfers implements DirectTransferService {
 private store:DirectTransferStore;
 private locks=new Map<string,Promise<unknown>>();
 private timer:ReturnType<typeof setInterval>;
 private now:()=>number;
 constructor(private options:Options){this.now=options.now??Date.now;this.store=new DirectTransferStore(options.dataDir,this.now);this.timer=setInterval(()=>{void this.prune().catch(()=>{});},60000);this.timer.unref();}
 close(){clearInterval(this.timer);this.store.close();}
 hasUploadClaim(id:string){return this.store.claimed(id);}
 get activeOperations(){return this.locks.size;}
 private owner(context:RemoteContext){this.options.assertAvailable?.();context.assertAuthorized();context.signal.throwIfAborted();if(!context.principal)throw transferError('DIRECT_PRINCIPAL_REQUIRED',403);return digest(canonicalReceipt(context.principal));}
 private owned(context:RemoteContext,id:string,kind?:TransferRow['kind']){
  const owner=this.owner(context),row=this.store.row(id);if(!row)throw transferError('DIRECT_TRANSFER_NOT_FOUND',404);
  if(row.owner!==owner)throw transferError('DIRECT_TRANSFER_OWNER',403);if(kind&&row.kind!==kind)throw transferError('DIRECT_TRANSFER_KIND');
  if((row.state==='uploading'||row.kind==='download')&&row.updatedAt<=this.now()-TRANSFER_TTL)throw transferError('DIRECT_TRANSFER_EXPIRED',410);
  if(row.kind==='upload'&&row.state==='complete'&&row.completedAt!==null&&row.completedAt<=this.now()-COMPLETED_RETENTION)throw transferError('DIRECT_TRANSFER_EXPIRED',410);
  return row;
 }
 private async locked<T>(id:string,work:()=>Promise<T>):Promise<T>{id=transferId(id);const prior=this.locks.get(id)??Promise.resolve(),next=prior.catch(()=>{}).then(work);this.locks.set(id,next);try{return await next;}finally{if(this.locks.get(id)===next)this.locks.delete(id);}}
 private async progress(context:RemoteContext,row:TransferRow):Promise<UploadProgress>{
  let state=row.state as UploadProgress['state'],result:RemoteJsonResult|undefined;
  if(state!=='uploading'&&state!=='finalizing'){
   const meta:UploadMetadata=JSON.parse(row.metadata);
   result=await this.options.lookupReceipt(meta.purpose,context,{size:meta.size,sha256:meta.sha256});this.owned(context,row.id,'upload');
   if(result&&(!row.resultDigest||row.resultDigest===resultDigest(result))){state='complete';this.store.update(row.id,state,undefined,undefined,resultDigest(result));}
   else{state='uncertain';result=undefined;this.store.update(row.id,state);}
  }
  return {id:row.id,state,confirmedBytes:row.confirmedBytes,...(result?{result}:{})};
 }
 async createUpload(context:RemoteContext,input:UploadMetadata):Promise<UploadProgress>{
  const metadata=uploadMetadataSchema.parse(input);metadata.id=transferId(metadata.id);
  // The purpose committed here is exactly the one given to the business saver.
  if(metadata.purpose.query.name!==undefined&&metadata.purpose.query.name!==metadata.name||metadata.purpose.query.mime!==undefined&&metadata.purpose.query.mime!==metadata.mime)throw transferError('DIRECT_UPLOAD_METADATA');
  metadata.purpose=validateRemoteCall({...metadata.purpose,query:{...metadata.purpose.query,name:metadata.name,mime:metadata.mime}});
  const contract=remoteContract(metadata.purpose.operation)!;
  let businessId:string|null=null;
  if(contract.receiptOwner==='domain'){
   businessId=transferId(metadata.purpose.query.uploadId);metadata.purpose.query.uploadId=businessId;
  }else if(contract.receiptOwner==='ledger')z.string().uuid().parse(metadata.purpose.requestId);
  else throw transferError('DIRECT_UPLOAD_PURPOSE');
  if(metadata.mime.startsWith('image/')&&metadata.size>20*1024*1024&&metadata.purpose.operation==='core.uploadAttachment')throw transferError('DIRECT_UPLOAD_TOO_LARGE',413);
  return this.locked(metadata.id,async()=>{
   const owner=this.owner(context),prior=this.store.row(metadata.id);
   if(prior){const row=this.owned(context,metadata.id,'upload');if(row.metadata!==canonicalReceipt(metadata))throw transferError('DIRECT_UPLOAD_CONFLICT');return this.progress(context,row);}
   const row:TransferRow={id:metadata.id,owner,kind:'upload',metadata:canonicalReceipt(metadata),state:'uploading',confirmedBytes:0,hashes:'[]',updatedAt:this.now(),reserved:metadata.size,resultDigest:null,businessId,completedAt:null};
   if(businessId)this.options.assertUploadAvailable?.(businessId);
   this.store.reserve(row); // No await between business namespace check and claim.
   try{await this.store.createFile(row.id);this.owner(context);return {id:row.id,state:'uploading',confirmedBytes:0};}catch(error){await this.store.remove(row.id);throw error;}
  });
 }
 async writeChunk(context:RemoteContext,id:string,index:number,bytes:Uint8Array,sha256:string):Promise<UploadProgress>{
  if(!(bytes instanceof Uint8Array)||bytes.length>BLOCK_BYTES)throw transferError('DIRECT_UPLOAD_BLOCK');
  return this.writeRange(context,id,index,bytes,sha256);
 }
 async writeRange(context:RemoteContext,id:string,index:number,bytes:Uint8Array,sha256:string):Promise<UploadProgress>{
  if(!Number.isSafeInteger(index)||index<0||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>1048576)throw transferError('DIRECT_UPLOAD_BLOCK');
  transferHashSchema.parse(sha256);if(digest(bytes)!==sha256)throw transferError('DIRECT_UPLOAD_HASH');
  return this.locked(id,async()=>{
   const row=this.owned(context,id,'upload'),meta:UploadMetadata=JSON.parse(row.metadata),offset=index*BLOCK_BYTES,hashes:string[]=JSON.parse(row.hashes);
   if(offset>=meta.size||offset+bytes.length>meta.size||bytes.length%BLOCK_BYTES!==0&&offset+bytes.length!==meta.size)throw transferError('DIRECT_UPLOAD_SIZE');
   const blockHashes:string[]=[];for(let start=0;start<bytes.length;start+=BLOCK_BYTES)blockHashes.push(digest(bytes.subarray(start,start+BLOCK_BYTES)));
   if(offset<row.confirmedBytes){if(offset+bytes.length>row.confirmedBytes||blockHashes.some((hash,i)=>hashes[index+i]!==hash))throw transferError('DIRECT_UPLOAD_CONFLICT');return this.progress(context,row);}
   if(row.state!=='uploading'||offset!==row.confirmedBytes)throw transferError('DIRECT_UPLOAD_OFFSET');
   const file=await this.store.file(row.id,true);
   try{let written=0;while(written<bytes.length){this.owner(context);const n=await file.write(bytes,written,bytes.length-written,offset+written);if(!n.bytesWritten)throw transferError('DIRECT_DISK_WRITE',503);written+=n.bytesWritten;}await file.sync();this.owner(context);
    hashes.push(...blockHashes);this.store.update(row.id,'uploading',offset+bytes.length,JSON.stringify(hashes));
   }finally{await file.close();}
   return this.progress(context,this.owned(context,id,'upload'));
  });
 }
 async status(context:RemoteContext,id:string){return this.locked(id,async()=>this.progress(context,this.owned(context,id,'upload')));}
 async completeUpload(context:RemoteContext,id:string):Promise<RemoteJsonResult>{return this.locked(id,async()=>{
  const row=this.owned(context,id,'upload'),meta:UploadMetadata=JSON.parse(row.metadata);
  if(row.state!=='uploading'){const status=await this.progress(context,row);if(status.result)return status.result;throw transferError('DIRECT_FINALIZATION_UNCERTAIN');}
  if(row.confirmedBytes!==meta.size)throw transferError('DIRECT_UPLOAD_INCOMPLETE');
  if(await hashStaging(this.store,row.id,meta.size,context)!==meta.sha256)throw transferError('DIRECT_UPLOAD_HASH');
  this.owner(context);this.store.update(row.id,'finalizing');
  try{
   const result=await this.options.finalize(meta.purpose,{name:meta.name,mime:meta.mime,size:meta.size,path:this.store.path(row.id)},context);
   const uncertain=result.status>=500||!!(result.body&&typeof result.body==='object'&&'reconcileRequired' in result.body);
   this.store.update(row.id,uncertain?'uncertain':'complete',undefined,undefined,uncertain?undefined:resultDigest(result));
   await this.store.removeBytes(row.id);this.owner(context);return result;
  }catch(error){this.store.update(row.id,'uncertain');await this.store.removeBytes(row.id).catch(()=>{});throw error;}
 });}
 async openDownload(context:RemoteContext,input:RemoteCall,requestedId?:string):Promise<DownloadManifest>{
  const id=transferId(requestedId??randomUUID()),call=validateRemoteCall(input),contract=remoteContract(call.operation)!;
  if(contract.mutation!=='read'||contract.responseKind!=='file')throw transferError('DIRECT_DOWNLOAD_PURPOSE',400);
  // Resolve and freeze under the same lock used by cancellation. A caller knows
  // this ID before opening, so a lost manifest can still be reclaimed safely.
  return this.locked(id,async()=>{
   const owner=this.owner(context);
   if(this.store.row(id)){this.owned(context,id,'download');throw transferError('DIRECT_DOWNLOAD_CONFLICT');}
   const source=await this.options.resolveFile(call,context);this.owner(context);
   if(!Number.isSafeInteger(source.size)||source.size<0)throw transferError('DIRECT_STAGING_CAPACITY',503);
   const metadata={name:source.name,mime:source.mime,size:source.size};
   downloadManifestSchema.parse({id,...metadata,version:'pending',sha256:'0'.repeat(64),blockBytes:BLOCK_BYTES});
   this.store.reserve({id,owner,kind:'download',metadata:JSON.stringify(metadata),state:'copying',confirmedBytes:0,hashes:'[]',updatedAt:this.now(),reserved:source.size,resultDigest:null,businessId:null,completedAt:null});
   try{await this.store.createFile(id);const sha256=await freezeDownload(this.store,id,source,context),manifest:DownloadManifest={id,...metadata,version:sha256,sha256,blockBytes:BLOCK_BYTES};this.owner(context);this.store.db.prepare("UPDATE transfers SET state='ready',metadata=?,updatedAt=? WHERE id=?").run(JSON.stringify(manifest),this.now(),id);return manifest;}
   catch(error){await this.store.remove(id);throw error;}
  });
 }
 async readDownload(context:RemoteContext,id:string,index:number):Promise<TransferBlock>{return this.readDownloadBytes(context,id,index,BLOCK_BYTES);}
 async readDownloadRange(context:RemoteContext,id:string,index:number):Promise<TransferBlock>{return this.readDownloadBytes(context,id,index,1048576);}
 private async readDownloadBytes(context:RemoteContext,id:string,index:number,maxBytes:number):Promise<TransferBlock>{return this.locked(id,async()=>{
  const row=this.owned(context,id,'download');if(row.state!=='ready')throw transferError('DIRECT_DOWNLOAD_NOT_READY');const manifest:DownloadManifest=JSON.parse(row.metadata),offset=index*BLOCK_BYTES;
  if(!Number.isSafeInteger(index)||index<0||offset>=manifest.size)throw transferError('DIRECT_DOWNLOAD_RANGE',416);
  const file=await this.store.file(row.id),bytes=Buffer.alloc(Math.min(maxBytes,manifest.size-offset));
  try{if((await file.stat()).size!==manifest.size)throw transferError('DIRECT_SNAPSHOT_CHANGED');let read=0;while(read<bytes.length){const n=await file.read(bytes,read,bytes.length-read,offset+read);if(!n.bytesRead)throw transferError('DIRECT_SNAPSHOT_CHANGED');read+=n.bytesRead;}this.owner(context);return {index,offset,bytes,sha256:digest(bytes)};}finally{await file.close();}
 });}
 async releaseDownload(context:RemoteContext,id:string):Promise<void>{return this.locked(id,async()=>{const row=this.owned(context,id,'download');await this.store.remove(row.id);});}
 /** Trusted transport teardown only; uploads keep their resumable staging. */
 async abandonDownload(id:string):Promise<void>{return this.locked(id,async()=>{const row=this.store.row(id);if(row?.kind==='download')await this.store.remove(id);});}
 async release(context:RemoteContext,id:string):Promise<void>{return this.locked(id,async()=>{const row=this.owned(context,id);if(row.kind==='upload'&&row.state!=='uploading')await this.store.removeBytes(row.id);else await this.store.remove(row.id);});}
 async prune():Promise<void>{for(const candidate of this.store.all()){
  if(this.locks.has(candidate.id))continue;
  await this.locked(candidate.id,async()=>{
   // The sweep can yield for earlier files. Recheck after taking this ID's
   // lock: a new block or completed save must never inherit a stale decision.
   const row=this.store.row(candidate.id);if(!row)return;
   const expired=row.updatedAt<=this.now()-TRANSFER_TTL;
   const retired=row.kind==='upload'&&row.state==='complete'&&row.completedAt!==null&&row.completedAt<=this.now()-COMPLETED_RETENTION;
   if(retired||row.kind==='download'&&(row.state==='copying'||expired)||row.state==='uploading'&&expired)await this.store.remove(row.id);
   else if(row.kind==='upload'&&row.state!=='uploading'&&row.reserved)await this.store.removeBytes(row.id);
  });
 }}
}
