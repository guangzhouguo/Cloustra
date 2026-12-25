import type {Attachment} from '../shared/types';
import {UploadTransportFailure,type UploadProgressListener} from './upload-transport';

export const UPLOAD_CHUNK_BYTES=65536;
export interface TransferRequest {
  method:'GET'|'POST'|'PUT';path:string;body?:unknown;headers?:Record<string,string>;
  signal:AbortSignal;onProgress?:UploadProgressListener;
}
interface Options {
  resumeOnly?:boolean;
  lookupOnly?:boolean;
  id:string;kind:'codex-images'|'attachments';threadId?:string;name:string;mime:string;bytes:ArrayBuffer;
  signal:AbortSignal;request:(request:TransferRequest)=>Promise<unknown>;onProgress?:UploadProgressListener;onConfirmed?:(bytes:number,total:number)=>void;
}
interface Status {id:string;status:'uploading'|'finalizing'|'complete';nextIndex:number;receivedBytes:number;attachment?:Attachment}
export class UploadTransferUnavailable extends Error {}
const cancelled=()=>new DOMException('Upload cancelled','AbortError');
const check=(signal:AbortSignal)=>{if(signal.aborted)throw cancelled();};
const digest=async(bytes:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),value=>value.toString(16).padStart(2,'0')).join('');
const retryable=(error:unknown)=>{
  const value=error as {name?:string;status?:number;code?:string}|null;
  if(value?.name==='AbortError'||value?.code==='UPLOAD_FINALIZATION_UNCERTAIN')return false;
  if(typeof value?.status==='number')return value.status===429||value.status>=500;
  return error instanceof TypeError||['NETWORK','TIMEOUT','RESPONSE'].includes(value?.code??'');
};
const wait=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
  check(signal);const abort=()=>{clearTimeout(timer);reject(cancelled());};
  const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
  signal.addEventListener('abort',abort,{once:true});
});
function validStatus(value:unknown,id:string,size:number):Status {
  const state=value as Status|null,count=Math.ceil(size/UPLOAD_CHUNK_BYTES);
  if(!state||state.id!==id||!['uploading','finalizing','complete'].includes(state.status)||!Number.isInteger(state.nextIndex)||state.nextIndex<0||state.nextIndex>count||state.receivedBytes!==Math.min(size,state.nextIndex*UPLOAD_CHUNK_BYTES)||state.status!=='uploading'&&state.nextIndex!==count)throw new Error('上传进度记录不匹配，已停止自动重试。');
  if(state.status==='complete'){
    const item=state.attachment;
    if(!item||typeof item.id!=='string'||!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(item.id)||typeof item.name!=='string'||!item.name||typeof item.mimeType!=='string'||!/^[\w.+-]+\/[\w.+-]+$/.test(item.mimeType)||!Number.isSafeInteger(item.size)||item.size<1||item.url!==`/api/attachments/${item.id}`)throw new Error('上传结果不完整，已保留原文件并停止自动重试。');
    return {...state,attachment:{id:item.id,name:item.name,mimeType:item.mimeType,size:item.size,url:item.url}};
  }
  return state;
}

/** Stable transfer/chunk identities make these retries safe. A finalization
 * uncertainty is terminal: only the server's recorded receipt proves success. */
export async function uploadTransfer(options:Options):Promise<Attachment> {
  const {id,bytes,signal,onProgress}=options,size=bytes.byteLength,base=`/api/upload-transfers/${encodeURIComponent(id)}`;
  check(signal);
  const sha256=await digest(bytes);check(signal);
  const metadata={id,kind:options.kind,...(options.threadId?{threadId:options.threadId}:{}),name:options.name,mime:options.mime,size,sha256};
  let confirmed=0;
  const request=async(method:TransferRequest['method'],path:string,body?:unknown,headers?:Record<string,string>,progress?:UploadProgressListener):Promise<Status>=>{
    check(signal);const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    let abort!:()=>void;
    const deadline=new Promise<never>((_resolve,reject)=>{
      abort=()=>{controller.abort();reject(cancelled());};signal.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>{reject(new UploadTransportFailure('TIMEOUT'));controller.abort();},15000);
    });
    try{
      const value=await Promise.race([options.request({method,path,body,headers,signal:controller.signal,onProgress:progress}),deadline]);check(signal);
      const state=validStatus(value,id,size);
      if(state.receivedBytes<confirmed)throw new Error('主机上的上传进度已改变，请重新选择文件。');
      confirmed=state.receivedBytes;options.onConfirmed?.(confirmed,size);return state;
    }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  };
  const recover=async(missingAllowed=false):Promise<Status|null>=>{
    let failure:unknown;
    for(let attempt=0;attempt<3;attempt++){
      check(signal);if(attempt)await wait(attempt*500,signal);
      try{return await request('GET',base);}
      catch(error){check(signal);if(missingAllowed&&(error as {status?:number}).status===404)return null;if(!retryable(error))throw error;failure=error;}
    }
    throw failure;
  };
  let state:Status|null=options.resumeOnly?await recover():null;
  if(options.lookupOnly&&state?.status!=='complete')throw Object.assign(Error('原上传已核对，仅可查询保存回执。'),{code:'UPLOAD_FINALIZATION_UNCERTAIN'});
  if(options.resumeOnly&&state?.status==='finalizing')throw Object.assign(Error('原上传正在核对，不会重复保存。'),{code:'UPLOAD_FINALIZATION_UNCERTAIN'});
  for(let attempt=0;attempt<3&&!state;attempt++){
    try{state=await request('POST','/api/upload-transfers',metadata);}
    catch(error){
      check(signal);
      // Compatibility only when the first create proves the endpoint absent.
      // A transfer that may already exist must never fall back to a full POST.
      if(attempt===0&&(error as {status?:number}).status===404)throw new UploadTransferUnavailable();
      if(!retryable(error))throw error;state=await recover(true);if(!state&&attempt===2)throw error;
    }
  }
  if(!state)throw new UploadTransportFailure('NETWORK');
  while(state.status==='uploading'&&state.receivedBytes<size){
    const index=state.nextIndex,start=state.receivedBytes,chunk=bytes.slice(start,Math.min(size,start+UPLOAD_CHUNK_BYTES));
    const sha=await digest(chunk);check(signal);
    for(let attempt=0;attempt<3;attempt++){
      onProgress?.({phase:'uploading',loaded:start,total:size});
      try{
        state=await request('PUT',`${base}/chunks/${index}`,new Blob([chunk],{type:'application/octet-stream'}),{'X-Butler-Chunk-SHA256':sha},progress=>{
          if(signal.aborted)return;const loaded=Math.min(size,start+progress.loaded);onProgress?.({phase:loaded===size?'processing':'uploading',loaded,total:size});
        });
        if(state.nextIndex<=index)throw new Error('主机未确认此文件分块，请重新选择文件。');
      }catch(error){check(signal);if(!retryable(error))throw error;state=(await recover())!;if(state.nextIndex<=index&&attempt===2)throw error;}
      if(state.nextIndex>index)break;
    }
    onProgress?.({phase:state.receivedBytes===size?'processing':'uploading',loaded:state.receivedBytes,total:size});
  }
  onProgress?.({phase:'processing',loaded:size,total:size});
  for(let attempt=0;state.status!=='complete'&&attempt<3;attempt++){
    try{state=state.status==='finalizing'?(await recover())!:await request('POST',`${base}/complete`,{});}
    catch(error){check(signal);if(!retryable(error))throw error;state=(await recover())!;if(state.status!=='complete'&&attempt===2)throw error;}
    if(state.status==='complete')break;
    // Another same-transfer completion may still be running on the Mac.
    await wait(500,signal);state=(await recover())!;
  }
  check(signal);if(state.status!=='complete')throw new UploadTransportFailure('TIMEOUT');
  return state.attachment!;
}
