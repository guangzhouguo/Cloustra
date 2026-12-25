import {lstat,realpath} from 'node:fs/promises';
import {watch,type FSWatcher} from 'node:fs';
import {join,relative,isAbsolute,resolve,parse,sep} from 'node:path';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {localSyncTask,localSyncUpdate,localSyncReauthorize,type LocalSyncTask} from '../shared/file-sync.js';
import {DesktopFileSync} from './desktop-file-sync.js';
import {HttpSyncPeer,syncHome} from './file-sync-peer.js';
import {privateSyncDirectory,readSyncJson,saveSyncJson} from './file-sync-private.js';
import {z} from 'zod';

type Input=z.infer<typeof localSyncTask>;
type Stored={input:Input;task:LocalSyncTask;deviceId:string;deviceSecret:string;fingerprint:string};
type Running={agent:DesktopFileSync;controller:AbortController;watcher?:FSWatcher;timer?:ReturnType<typeof setTimeout>};
const overlap=(a:string,b:string)=>{const rel=relative(a,b);return !rel||!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
export class FileSyncManager {
 private records:Stored[];
 private live=new Map<string,Running>();
 private directory:string;
 private file:string;
 private timer:ReturnType<typeof setInterval>;
 private closed=false;
 private accountGeneration=0;
 private assertAccountCurrent(generation:number,accountId?:string){
  if(this.closed||accountId&&generation!==this.accountGeneration)throw Object.assign(Error('帐号授权已变化，请重新连接同步主机。'),{status:403});
 }
 private controllers=new Map<string,AbortController>();
 private operations=new Map<string,Promise<void>>();
 private creating:Promise<unknown>=Promise.resolve();
 constructor(dataDir:string){
  this.directory=join(dataDir,'file-sync-client');privateSyncDirectory(this.directory);this.file=join(this.directory,'tasks.json');
  this.records=readSyncJson<Stored[]>(this.file)??[];
  for(const record of this.records){record.task.state=record.task.paused?'paused':'idle';}
  this.timer=setInterval(()=>{for(const record of this.records)if(!record.task.paused)void this.run(record.task.id);},10000);this.timer.unref();
  for(const record of this.records)if(!record.task.paused)setImmediate(()=>void this.run(record.task.id));
 }
 private save(){saveSyncJson(this.file,this.records);}
 list(){return {tasks:this.records.map(r=>({...r.task})),platform:process.platform,background:true};}
 private record(id:string){const record=this.records.find(r=>r.task.id===id);if(!record)throw Object.assign(Error('本机同步任务不存在。'),{status:404});return record;}
 create(value:unknown){
  const generation=this.accountGeneration,input=localSyncTask.parse(value),fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const task=this.creating.catch(()=>{}).then(async()=>{
   this.assertAccountCurrent(generation,input.accountId);
   const existing=this.records.find(r=>r.task.id===input.requestId);if(existing){if(existing.fingerprint!==fingerprint)throw Object.assign(Error('任务编号已用于其他来源。'),{status:409});return {...existing.task};}
   if(this.records.length>=32)throw Error('本机最多配置 32 个同步来源。');syncHome(input.remoteUrl);
   if(!isAbsolute(input.sourcePath)||resolve(input.sourcePath)===parse(resolve(input.sourcePath)).root)throw Error('请选择具体资料文件夹，不能同步整个文件系统。');const info=await lstat(input.sourcePath);if(!info.isDirectory()||info.isSymbolicLink())throw Error('来源需要真实文件夹。');input.sourcePath=await realpath(input.sourcePath);
   if(this.records.some(r=>overlap(resolve(r.input.sourcePath),resolve(input.sourcePath))||overlap(resolve(input.sourcePath),resolve(r.input.sourcePath))))throw Object.assign(Error('此目录与已有同步来源重叠，请先处理原任务。'),{status:409});
   this.assertAccountCurrent(generation,input.accountId);
   const stored:Stored={input,deviceId:randomUUID(),deviceSecret:randomBytes(32).toString('base64url'),fingerprint,task:{id:input.requestId,name:input.name,sourcePath:input.sourcePath,mode:input.mode,source:input.source,remoteUrl:input.remoteUrl,targetName:input.targetName,bindingId:'',history:input.history,paused:false,state:'idle',lastSyncAt:null,error:null,stats:null}};
   this.records.push(stored);this.save();void this.run(stored.task.id);return {...stored.task};
  });this.creating=task;return task;
 }
 private async initialize(record:Stored){
  if(this.live.has(record.task.id))return this.live.get(record.task.id)!;
  const controller=new AbortController();this.controllers.set(record.task.id,controller);const request:typeof fetch=(input,init)=>fetch(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,controller.signal]):controller.signal});
  if(!record.task.bindingId){
   const b=await HttpSyncPeer.create(record.input.remoteUrl,record.input.credentials,{requestId:record.input.requestId,deviceId:record.deviceId,deviceSecret:record.deviceSecret,name:record.input.name,platform:process.platform==='darwin'?'macos':process.platform==='win32'?'windows':'linux',source:record.input.source,mode:record.input.mode,rootId:record.input.rootId,history:record.input.history},request);record.task.bindingId=b.id;this.save();
  }
  if(this.closed||record.task.paused){controller.abort();throw Error('同步已暂停。');}
  const peer=new HttpSyncPeer(record.input.remoteUrl,record.input.credentials,record.task.bindingId,request),agent=new DesktopFileSync(record.input.sourcePath,join(this.directory,record.task.id),peer,controller.signal),live:Running={agent,controller};this.live.set(record.task.id,live);
  try{
   live.watcher=watch(record.input.sourcePath,{recursive:true,persistent:false},()=>{if(live.timer)clearTimeout(live.timer);live.timer=setTimeout(()=>{if(!record.task.paused)void this.run(record.task.id);},1500);live.timer.unref();});
   live.watcher.on('error',()=>{live.watcher?.close();live.watcher=undefined;});
  }catch(error){
   // An unsupported watcher can fall back to periodic scanning. A denied
   // source must not be probed again by the scan that immediately follows.
   const code=(error as NodeJS.ErrnoException)?.code;
   if(code==='EACCES'||code==='EPERM')throw error;
  }
  return live;
 }
 run(id:string):Promise<void>{if(this.closed)return Promise.resolve();const old=this.operations.get(id);if(old)return old;const task=this.runTask(id).catch(error=>{const record=this.record(id);record.task.state='error';record.task.error=error instanceof Error?error.message.slice(0,200):'同步状态无法持久保存。';}).finally(()=>{this.operations.delete(id);});this.operations.set(id,task);return task;}
 private async runTask(id:string){
  if(this.closed)return;const record=this.record(id);if(record.task.paused||record.task.state==='running')return;
  record.task.state='running';record.task.error=null;
  try{
   const live=await this.initialize(record);
   record.task.stats=await live.agent.runOnce();
   if(live.agent.currentMode)record.task.mode=record.input.mode=live.agent.currentMode;
   record.task.lastSyncAt=new Date().toISOString();record.task.state=record.task.paused?'paused':'idle';record.task.error=null;
  }catch(error){
   const code=(error as NodeJS.ErrnoException)?.code;
   if(code==='EACCES'||code==='EPERM'){
    // Do not let the timer or filesystem events retry a denied local read.
    record.task.paused=true;
    const live=this.live.get(id);live?.watcher?.close();if(live?.timer)clearTimeout(live.timer);
    this.controllers.get(id)?.abort();this.controllers.delete(id);this.live.delete(id);
    record.task.error='本机文件访问被拒绝。请检查文件夹权限后恢复同步。';
   }else record.task.error=error instanceof Error?error.message.slice(0,250):'同步未完成。';
   record.task.state=record.task.paused?'paused':'error';
  }
  finally{if(!this.closed)this.save();}
 }
 async update(id:string,value:unknown){
  const input=localSyncUpdate.parse(value),record=this.record(id);
  if(input.mode||input.history){if(record.task.state==='running')throw Object.assign(Error('请先暂停并等待当前传输结束，再调整规则。'),{status:409});
   const url=new URL(`api/files/sync/bindings/${record.task.bindingId}`,syncHome(record.input.remoteUrl));
   const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{Origin:url.origin,Cookie:record.input.credentials.cookie,...record.input.credentials.cookie.includes('__Host-cloustra-account=')?{'X-Cloustra-Account':'1'}:{},'Content-Type':'application/json','X-Butler-Token':record.input.credentials.csrfToken},body:JSON.stringify({requestId:input.requestId,...input.mode?{mode:input.mode,resetBaseline:true}:{},...input.history?{history:input.history}:{}})});if(!response.ok)throw Error('主机未确认规则更新，原规则继续保留。');
   if(input.mode){record.input.mode=input.mode;record.task.mode=input.mode;}if(input.history){record.input.history=input.history;record.task.history=input.history;}
  }
  if(input.paused!==undefined){record.task.paused=input.paused;if(input.paused){this.controllers.get(id)?.abort();const live=this.live.get(id);live?.watcher?.close();if(live?.timer)clearTimeout(live.timer);await this.operations.get(id);this.live.delete(id);this.controllers.delete(id);}if(input.paused)record.task.state=record.task.state==='running'?'running':'paused';else{record.task.state='idle';record.task.error=null;}}
  this.save();if(!record.task.paused&&(input.runNow||input.paused===false))void this.run(id);return {...record.task};
 }
 async reauthorize(id:string,value:unknown){
  const generation=this.accountGeneration,input=localSyncReauthorize.parse(value),record=this.record(id);
  if(record.input.accountId&&input.accountId!==record.input.accountId)throw Object.assign(Error('请使用原帐号重新授权。'),{status:403});
  await this.update(id,{requestId:input.requestId,paused:true});
  this.assertAccountCurrent(generation,input.accountId);
  if(record.task.bindingId){const peer=new HttpSyncPeer(record.input.remoteUrl,input.credentials,record.task.bindingId);await peer.rebind(input.requestId,record.deviceId,record.deviceSecret);}else{try{const found=await HttpSyncPeer.recover(record.input.remoteUrl,input.credentials,{requestId:input.requestId,deviceId:record.deviceId,deviceSecret:record.deviceSecret});record.task.bindingId=found.id;}catch(error){if(!(error&&typeof error==='object'&&'status'in error&&error.status===404))throw error;}}
  this.assertAccountCurrent(generation,input.accountId);
  record.input.credentials=input.credentials;record.input.accountId=input.accountId;record.task.paused=false;record.task.state='idle';record.task.error=null;this.save();void this.run(id);return {...record.task};
 }
 async lockTarget(home:string){
  for(const record of this.records.filter(r=>r.input.remoteUrl===home)){
   await this.update(record.task.id,{requestId:randomUUID(),paused:true});record.input.credentials={cookie:'',csrfToken:''};record.task.error='主机登录已变化，请重新授权同步连接。';
  }this.save();return {paused:true};
 }
 async lockAccount(accountId?:string){
  this.accountGeneration++;
  for(const record of this.records.filter(r=>!!r.input.accountId&&(!accountId||r.input.accountId===accountId))){
   record.task.paused=true;const live=this.live.get(record.task.id);this.controllers.get(record.task.id)?.abort();live?.watcher?.close();if(live?.timer)clearTimeout(live.timer);await this.operations.get(record.task.id);this.live.delete(record.task.id);this.controllers.delete(record.task.id);record.input.credentials={cookie:'',csrfToken:''};record.task.state='paused';record.task.error='帐号已退出，请重新授权同步连接。';
  }this.save();return {paused:true};
 }
 async close(){this.closed=true;clearInterval(this.timer);for(const controller of this.controllers.values())controller.abort();for(const live of this.live.values()){live.controller.abort();live.watcher?.close();if(live.timer)clearTimeout(live.timer);}await this.creating.catch(()=>{});await Promise.allSettled([...this.operations.values()]);if(this.records.length)this.save();}
}
