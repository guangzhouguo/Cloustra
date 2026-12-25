import type {RemoteCall} from '../shared/remote/contracts';
import {downloadManifestSchema,type TransferBlock} from '../shared/remote/transfers';
import {computerUrl} from './computer-scope';
import {createRemoteFile} from './remote-file-reader';
import {cachedDownloadRange} from './download-range-cache';
import type {RemoteFile,TransferOptions} from './remote-transport-types';
import {sha256} from '@noble/hashes/sha2.js';

/** Same immutable range contract as direct mode, carried over authenticated HTTP.
 * Each response is at most 1 MiB; no single multi-minute response owns the file. */
export async function openCloudDownload(call:RemoteCall,options:TransferOptions,signal:AbortSignal,token:string,check:()=>void,finished:()=>void):Promise<RemoteFile|undefined>{
 const base=computerUrl('/api/download-transfers'),headers={'X-Butler-Token':token};
 const capability=await fetch(base,{credentials:'same-origin',headers,signal});check();
 if(capability.status===404){await capability.body?.cancel();return undefined;}
 if(capability.status===403&&(await capability.clone().json().catch(()=>null))?.code==='PUBLIC_ROUTE_DENIED'){await capability.body?.cancel();return undefined;}
 if(!capability.ok)throw Error('下载连接不可用，请稍后重试。');
 const support=await capability.json();if(support.version!==1||support.rangeBytes!==1048576)throw Error('请更新主机后重试下载。');check();
 // A failed cleanup is retried before opening another snapshot. This per-tab
 // record survives reload without allowing a second tab to cancel a live save.
 const key=base+':pending:'+Array.from(sha256(new TextEncoder().encode(token+'\n'+JSON.stringify(call))),n=>n.toString(16).padStart(2,'0')).join('');
 const pending=()=>{try{return sessionStorage.getItem(key);}catch{return null;}};
 const remember=(value:string|null)=>{try{if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key);}catch{}};
 const remove=async(value:string)=>{const response=await fetch(`${base}/${value}`,{method:'DELETE',credentials:'same-origin',headers,signal:AbortSignal.timeout(5000)});await response.body?.cancel();if(response.ok||response.status===404||response.status===410){if(pending()===value)remember(null);return;}throw Error('原下载尚未清理，请稍后重试。');};
 const locks=typeof navigator!=='undefined'?navigator.locks:undefined;
 const hold=(value:string):Promise<(()=>void)|undefined>=>new Promise((resolve,reject)=>{
  if(!locks){resolve(undefined);return;}
  void locks.request(base+':active:'+value,{ifAvailable:true},async lock=>{
   if(!lock){resolve(undefined);return;}
   await new Promise<void>(release=>resolve(release));
  }).catch(reject);
 });
 let id:string|undefined,released=false,unlock:(()=>void)|undefined;
 const release=async()=>{if(released)return;released=true;finished();try{if(id)await remove(id).catch(()=>{});}finally{unlock?.();}};
 try{
  const previous=pending();if(previous&&/^[a-f0-9-]{36}$/i.test(previous)&&locks){
   // sessionStorage may be copied into a new tab. Only reclaim a snapshot when
   // no live tab holds it; never wait for and then cancel someone else's save.
   const releasePrevious=await hold(previous);
   if(releasePrevious){try{await remove(previous);check();}finally{releasePrevious();}}
  }
  id=crypto.randomUUID();unlock=await hold(id);remember(id);check();
  const response=await fetch(base,{method:'POST',credentials:'same-origin',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({id,call}),signal});check();
  if(!response.ok)throw Object.assign(Error('文件读取失败，请重新打开下载。'),{status:response.status});
  const manifest=downloadManifestSchema.parse(await response.json());if(manifest.id!==id)throw Error('下载任务编号不符。');check();
  const readRange=(index:number,readSignal:AbortSignal)=>{
   const active=AbortSignal.any([signal,readSignal]);
   const read=async():Promise<TransferBlock>=>{
    // Retry only this immutable read, with one bounded overall recovery budget.
    const deadline=AbortSignal.any([active,AbortSignal.timeout(20000)]);
    for(let attempt=0;;attempt++){
     try{
      check();deadline.throwIfAborted();
      const response=await fetch(`${base}/${manifest.id}/ranges/${index}`,{credentials:'same-origin',headers,signal:deadline});
      if(!response.ok){await response.body?.cancel();throw Object.assign(Error('下载连接中断，请重试下载。'),{status:response.status});}
      const size=Math.min(1048576,manifest.size-index*65536),offset=Number(response.headers.get('X-Cloustra-Range-Offset'));
      if(Number(response.headers.get('Content-Length'))!==size||offset!==index*65536){await response.body?.cancel();throw Error('文件范围长度无效。');}
      const bytes=new Uint8Array(await response.arrayBuffer());check();deadline.throwIfAborted();
      return {index,offset,bytes,sha256:response.headers.get('X-Cloustra-Range-Sha256')??''};
     }catch(error){
      check();deadline.throwIfAborted();
      if(attempt>=2||!(error instanceof TypeError||error instanceof Error&&'status'in error&&[502,503,504].includes(Number(error.status))))throw error;
      await new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(deadline.reason);};const timer=setTimeout(()=>{deadline.removeEventListener('abort',abort);resolve();},250*(attempt+1));deadline.addEventListener('abort',abort,{once:true});if(deadline.aborted)abort();});
     }
    }
   };
   return cachedDownloadRange(manifest,index,active,read);
  };
  return createRemoteFile(manifest,{read:readRange,readRange,release},{...options,signal});
 }catch(error){void release();throw error;}
}
