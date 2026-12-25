import {createReadStream} from 'node:fs';
import {mkdir,open,readFile,readdir,writeFile,rename,rm,stat} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';

const CHUNK=65536,MAX=100*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function saveDownloadToHost(job,request,signal,onProgress=()=>{}){
 const size=(await stat(job.path)).size;if(!size||size>MAX)throw Error('当前主机保存支持 1 字节至 100 MiB 的文件');
 const digest=createHash('sha256');for await(const bytes of createReadStream(job.path,{signal}))digest.update(bytes);
 const meta={id:job.id,kind:'browser-downloads',name:job.name,mime:job.mime||'application/octet-stream',size,sha256:digest.digest('hex')};
 // Creation, numbered chunks and completion share a durable ID. Retrying this
 // transfer reconciles receipts; it never repeats the website's download POST.
 let result=await request('',{method:'POST',body:JSON.stringify(meta),signal});
 if(result.status==='complete')return result;
 const file=await open(job.path,'r');
 try{
  for(let index=result.nextIndex;index*CHUNK<size;index++){
   const bytes=Buffer.alloc(Math.min(CHUNK,size-index*CHUNK)),read=await file.read(bytes,0,bytes.length,index*CHUNK);if(read.bytesRead!==bytes.length)throw Error('下载缓存已改变');
   result=await request(`/${job.id}/chunks/${index}`,{method:'PUT',body:bytes,headers:{'Content-Type':'application/octet-stream','X-Butler-Chunk-SHA256':hash(bytes)},signal});onProgress(result.receivedBytes,size);
  }
 }finally{await file.close();}
 return request(`/${job.id}/complete`,{method:'POST',body:'{}',signal});
}

export async function createDownloads({profile,home,homeSession,onChange,resolveTarget}){
 const directory=join(profile,'downloads');await mkdir(directory,{recursive:true,mode:0o700});
 const jobs=[],items=new Map(),active=new Set(),controllers=new Map(),writes=new Map(),abort=new AbortController();let queue=Promise.resolve();
 const publish=()=>onChange(jobs.map(({id,name,state,savedPath,retryable,received,size,destination,target})=>({id,name,state,savedPath,retryable,received,size,destination,target})));
 const persist=job=>{
  const path=join(directory,job.id+'.json'),snapshot=JSON.stringify(job);
  const next=(writes.get(job.id)??Promise.resolve()).catch(()=>{}).then(async()=>{await writeFile(path+'.tmp',snapshot,{mode:0o600});await rename(path+'.tmp',path);});
  writes.set(job.id,next);void next.finally(()=>{if(writes.get(job.id)===next)writes.delete(job.id);}).catch(()=>{});return next;
 };
 const canRetry=job=>job.phase==='sending'||job.phase==='permission-denied';
 const persistenceError=(job,error)=>{job.state=`下载记录未能保存：${error.message}`;job.retryable=canRetry(job);publish();};
 const update=async(job,value)=>{Object.assign(job,value);publish();await persist(job);};
 const requestFor=async(job,signal)=>{
  const unavailable=()=>Object.assign(Error('原下载目标尚未确认，请先打开对应连接网页版后重试。'),{code:'TARGET_UNAVAILABLE'});
  const target=job.target?await (resolveTarget?.(job.target)??Promise.reject(unavailable())):{home,homeSession};
  if(!target?.home||!target.homeSession||job.target&&new URL(target.home).href!==job.target.url)throw unavailable();
  const targetHome=new URL(target.home),targetSession=target.homeSession;
  const response=await targetSession.fetch(new URL('api/bootstrap',targetHome).href,{credentials:'include',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
  if(!response.ok)throw Error('请先在连接网页版完成配对');const {csrfToken}=await response.json();if(typeof csrfToken!=='string')throw Error('未取得主机保存授权');
  return async(path,options)=>{
   const response=await targetSession.fetch(new URL('api/upload-transfers'+path,targetHome).href,{...options,credentials:'include',redirect:'error',headers:{Origin:targetHome.origin,'X-Butler-Token':csrfToken,'Content-Type':'application/json',...options.headers},signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
   const result=await response.json();
   if(!response.ok)throw Object.assign(Error(result.error||`主机保存失败（${response.status}）`),{code:result.code});
   return result;
  };
 };
 function send(job){
  if(active.has(job.id)||abort.signal.aborted)return;active.add(job.id);const controller=new AbortController();controllers.set(job.id,controller);const signal=AbortSignal.any([abort.signal,controller.signal]);
  queue=queue.catch(()=>{}).then(async()=>{
   let error;
   try{
    for(let attempt=0;attempt<5&&!signal.aborted;attempt++){
     try{
      await update(job,{state:attempt?'连接恢复中，正在继续保存…':`正在保存到 ${job.target?.name||'原主机'}…`,retryable:false,phase:'sending'});
      const request=await requestFor(job,signal);
      const result=await saveDownloadToHost(job,request,signal,(received,size)=>{Object.assign(job,{received,size});publish();});
      if(result.status!=='complete'||typeof result.savedPath!=='string')throw Error('主机未确认保存位置，请更新主机');
      await update(job,{phase:'saved',state:`已保存到 ${job.target?.name||'原主机'}`,savedPath:result.savedPath,retryable:false});await rm(job.path,{force:true});return;
     }catch(cause){
      error=cause;
      if(signal.aborted||error.code==='TARGET_UNAVAILABLE'||error.code==='DOWNLOAD_ACCESS_DENIED')break;
      if(attempt<4)await sleep(Math.min(8000,500*2**attempt),undefined,{signal}).catch(()=>{});
     }
    }
    // A host folder denial requires a manual retry, even after restarting the app.
    if(!signal.aborted)await update(job,{phase:error?.code==='DOWNLOAD_ACCESS_DENIED'?'permission-denied':'sending',state:`保存到 ${job.target?.name||'原主机'} 未完成：${error?.message||'连接中断'}`,retryable:true});
   }catch(error){persistenceError(job,error);}finally{active.delete(job.id);controllers.delete(job.id);}
  });
  void queue.catch(()=>{});
 }
 // Persisted transfer IDs retain their exact host receipts across app restarts.
 for(const name of (await readdir(directory)).filter(name=>/^[\da-f-]{36}\.json$/.test(name)).slice(-200)){
  try{const job=JSON.parse(await readFile(join(directory,name),'utf8'));if(job.id+'.json'!==name)continue;job.path=join(directory,job.id+'.bin');jobs.push(job);if(job.phase==='sending')send(job);else if(job.phase==='receiving'){job.state='源文件下载曾中断，请在原网页重新下载';job.retryable=false;}}catch{}
 }
 function capture(_event,item,destination='host',target){
  // The authenticated home session already receives files from the host. Let
  // Chromium save those on this device; sending them back would both duplicate
  // the original and incorrectly apply the separate host-upload size limit.
  const client=destination==='client';
  const bound=target&&(!client||target.accountId)?{id:target.id,url:target.url,name:target.name,...(target.accountId?{accountId:target.accountId}:{})}:undefined;
  const id=randomUUID(),job={id,name:basename(item.getFilename()),mime:item.getMimeType(),path:join(directory,id+'.bin'),destination:client?'client':'host',target:bound,phase:'receiving',state:client?'正在下载到此设备…':`正在下载，完成后保存到 ${bound?.name||'原主机'}…`,retryable:false};
  jobs.push(job);items.set(id,item);if(!client)item.setSavePath(job.path);void persist(job).catch(error=>persistenceError(job,error));publish();
  item.on('updated',(_event,status)=>{
   job.received=item.getReceivedBytes();job.size=item.getTotalBytes();
   if(!client&&(job.received>MAX||job.size>MAX)){job.state='当前主机保存上限为 100 MiB';job.tooLarge=true;item.cancel();}
   else if(status==='interrupted')job.state='源文件下载中断';publish();
  });
  item.once('done',(_event,status)=>{
   items.delete(id);
   if(status==='completed'&&client){void update(job,{phase:'saved',state:'已保存到此设备',savedPath:item.getSavePath(),retryable:false}).catch(error=>persistenceError(job,error));}
   else if(status==='completed'){job.phase='sending';void persist(job).then(()=>send(job)).catch(error=>persistenceError(job,error));}
   else void update(job,{phase:'failed',state:job.tooLarge?'当前主机保存上限为 100 MiB':status==='cancelled'?'源文件下载已取消':'源文件下载失败，请在原网页重试',retryable:false}).then(()=>rm(job.path,{force:true})).catch(error=>persistenceError(job,error));
  });
 }
 publish();
 return {capture,cancelAccount:accountId=>{for(const job of jobs)if(job.target?.accountId===accountId){items.get(job.id)?.cancel();controllers.get(job.id)?.abort();if(job.phase==='sending')void update(job,{state:'帐号已退出，重新登录原帐号后可继续保存。',retryable:true}).catch(error=>persistenceError(job,error));}},isBusy:targetId=>jobs.some(job=>(targetId===undefined||job.target?.id===targetId)&&(items.has(job.id)||active.has(job.id))),retry:id=>{const job=jobs.find(job=>job.id===id);if(job&&canRetry(job))send(job);},close:async()=>{abort.abort();for(const item of items.values())item.cancel();await queue.catch(()=>{});await Promise.allSettled(writes.values());}};
}
