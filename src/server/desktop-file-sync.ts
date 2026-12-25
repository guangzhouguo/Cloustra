import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,lstat,readdir,realpath,mkdir,rename,rm} from 'node:fs/promises';
import {join,dirname,relative,isAbsolute,sep} from 'node:path';
import {SYNC_BLOCK_BYTES,SYNC_FILE_LIMIT,syncPath,type SyncFile,type SyncManifest,type SyncSnapshot,type SyncCommit} from '../shared/file-sync.js';
import {type SyncPeer,SyncPeerError} from './file-sync-peer.js';
import {privateSyncDirectory,readSyncJson,saveSyncJson} from './file-sync-private.js';

const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
interface LocalFile {path:string;size:number;sha256:string;blocks:string[];identity:string;stamp:string}
interface Base {remote:SyncFile;localPath:string;localHash:string;identity:string;absent?:boolean}
type Pending={kind:'upload';intent:SyncManifest;commitId:string;localPath:string;identity:string}|{kind:'delete';requestId:string;fileId:string;revision:number};
interface State {version:1;generation:number;files:Record<string,Base>;pending:Pending|null;snapshot?:SyncSnapshot;rootIdentity?:string}
export interface SyncRunResult {uploaded:number;downloaded:number;recycled:number;conflicts:number;transferredBytes:number;reusedBytes:number;files:number}

/** The same Node agent runs on Windows, macOS and Linux. Its filesystem writes
 * are confined to one explicitly chosen root; local removals are recoverable. */
export class DesktopFileSync {
 private state:State;
 private cache=new Map<string,LocalFile>();
 private root='';
 private lastFullSnapshot=0;
 private rootIdentity='';
 private running?:Promise<SyncRunResult>;
 private stateFile:string;
 constructor(private source:string,private stateDirectory:string,private peer:SyncPeer,private signal?:AbortSignal){
  privateSyncDirectory(stateDirectory);this.stateFile=join(stateDirectory,'state.json');this.state=readSyncJson<State>(this.stateFile)??{version:1,generation:0,files:{},pending:null};
  if(this.state.version!==1)throw Error('同步客户端状态版本不兼容。');
 }
 private save(){saveSyncJson(this.stateFile,this.state);}
 private identity(info:Awaited<ReturnType<typeof lstat>>){return `${info.dev}:${info.ino}:${info.birthtimeMs}`;}
 private async initialize(){
  const info=await lstat(this.source);if(!info.isDirectory()||info.isSymbolicLink())throw Error('同步来源需要真实文件夹。');
  const root=await realpath(this.source),identity=this.identity(await lstat(root));
  if((this.rootIdentity||this.state.rootIdentity)&&identity!==(this.rootIdentity||this.state.rootIdentity))throw Error('同步来源被替换，已停止传播变化；请恢复原目录后重试。');
  this.root=root;this.rootIdentity=identity;if(!this.state.rootIdentity){this.state.rootIdentity=identity;this.save();}
 }
 private async path(value:string,createParents=false){
  syncPath.parse(value);const target=join(this.root,...value.split('/')),rel=relative(this.root,target);
  if(isAbsolute(rel)||rel==='..'||rel.startsWith('..'+sep))throw Error('文件超出授权同步范围。');
  let current=this.root;const parts=value.split('/');
  for(let i=0;i<parts.length;i++){
   current=join(current,parts[i]);let info;
   try{info=await lstat(current);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;if(createParents&&i<parts.length-1){await mkdir(current);info=await lstat(current);}else continue;}
   if(info&&(info.isSymbolicLink()||i<parts.length-1&&!info.isDirectory()))throw Error('同步路径包含链接或无效目录，已停止操作。');
  }return target;
 }
 private async describe(path:string):Promise<LocalFile>{
  const target=await this.path(path),info=await lstat(target);if(!info.isFile()||info.isSymbolicLink())throw Error('同步文件不是普通文件。');
  if(info.size>SYNC_FILE_LIMIT)throw Error('同步文件超过当前 4 GiB 上限。');
  const identity=this.identity(info),stamp=`${identity}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`,cached=this.cache.get(path);if(cached?.stamp===stamp)return cached;
  const file=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW),whole=createHash('sha256'),blocks:string[]=[];
  try{const buffer=Buffer.alloc(SYNC_BLOCK_BYTES);for(let offset=0;offset<info.size;offset+=SYNC_BLOCK_BYTES){this.signal?.throwIfAborted();const size=Math.min(SYNC_BLOCK_BYTES,info.size-offset);let read=0;while(read<size){const part=await file.read(buffer,read,size-read,offset+read);if(!part.bytesRead)throw Error('源文件正在变化，稍后重试。');read+=part.bytesRead;}const bytes=buffer.subarray(0,size);whole.update(bytes);blocks.push(digest(bytes));}
   const after=await file.stat();if(after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw Error('源文件正在变化，稍后重试。');
  }finally{await file.close();}
  const value={path,size:info.size,sha256:whole.digest('hex'),blocks,identity,stamp};this.cache.set(path,value);return value;
 }
 private async scan(){
  await this.initialize();const files:LocalFile[]=[];
  const walk=async(directory:string,depth:number)=>{
   if(depth>32)throw Error('同步目录层数超过上限。');
   for(const item of await readdir(directory,{withFileTypes:true})){this.signal?.throwIfAborted();
    if(item.name.startsWith('.')||['node_modules','Library'].includes(item.name)||/\.(?:app|photoslibrary|photolibrary)$/i.test(item.name))continue;
    const path=relative(this.root,join(directory,item.name)).split(sep).join('/');syncPath.parse(path);
    if(item.isSymbolicLink()){if(Object.values(this.state.files).some(b=>b.localPath===path))throw Error('已同步文件变成符号链接，请先处理。');continue;}
    if(item.isDirectory())await walk(await this.path(path),depth+1);else if(item.isFile())files.push(await this.describe(path));
    if(files.length>10000)throw Error('此来源超过 10000 个文件，请拆分同步来源。');
   }
  };await walk(this.root,0);return files;
 }
 private async bytes(file:LocalFile,index:number){
  const target=await this.path(file.path),handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW),bytes=Buffer.alloc(Math.min(SYNC_BLOCK_BYTES,file.size-index*SYNC_BLOCK_BYTES));
  try{let read=0;while(read<bytes.length){const part=await handle.read(bytes,read,bytes.length-read,index*SYNC_BLOCK_BYTES+read);if(!part.bytesRead)throw Error('源文件正在变化。');read+=part.bytesRead;}if(digest(bytes)!==file.blocks[index])throw Error('源文件已改变，需要重新准备上传。');return bytes;}finally{await handle.close();}
 }
 private async localStateDirectory(kind:string){
  let path=this.root;
  for(const part of ['.cloustra-sync',kind]){path=join(path,part);try{const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())throw Error('本地恢复目录包含链接或无效目录，已停止操作。');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}privateSyncDirectory(path);}
  return path;
 }
 private async recycle(path:string,expectedHash?:string){
  const target=await this.path(path);let file:LocalFile;
  try{file=await this.describe(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  if(expectedHash&&file.sha256!==expectedHash)throw Error('本地文件出现新修改，已保留并停止覆盖。');
  const recovery=join(await this.localStateDirectory('recycle'),randomUUID());await mkdir(recovery,{mode:0o700});
  await rename(target,join(recovery,path.split('/').at(-1)!));this.cache.delete(path);
 }
 private adopt(remote:SyncFile,local:LocalFile){this.state.files[remote.id]={remote,localPath:local.path,localHash:local.sha256,identity:local.identity};this.state.pending=null;this.save();}
 private async finishUpload(result:SyncCommit,pending:Extract<Pending,{kind:'upload'}>,stats:SyncRunResult){
  if(result.file.path!==pending.localPath){
   let original:LocalFile|undefined;try{original=await this.describe(pending.localPath);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
   if(original){const target=await this.path(result.file.path,true);try{await lstat(target);throw Error('冲突副本目标已存在，请在文件中心处理。');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}await rename(await this.path(pending.localPath),target);this.cache.delete(pending.localPath);}
  }
  let local:LocalFile|undefined;try{local=await this.describe(result.file.path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(pending.intent.fileId&&pending.intent.fileId!==result.file.id)delete this.state.files[pending.intent.fileId];
  // Record the uploaded content as the baseline, even if another editor has
  // already produced a newer local change while the receipt was in flight.
  this.state.files[result.file.id]={remote:result.file,localPath:result.file.path,localHash:pending.intent.sha256,identity:local?.identity??pending.identity};this.state.pending=null;this.save();stats.uploaded++;if(result.conflict)stats.conflicts++;
 }
 private async upload(local:LocalFile,previous:SyncFile|undefined,stats:SyncRunResult){
  const pending:Extract<Pending,{kind:'upload'}>={kind:'upload',intent:{requestId:randomUUID(),path:local.path,size:local.size,sha256:local.sha256,blocks:local.blocks,...previous?{fileId:previous.id,baseRevision:previous.revision}:{}},commitId:randomUUID(),localPath:local.path,identity:local.identity};
  this.state.pending=pending;this.save();await this.resumeUpload(pending,stats);
 }
 private async resumeUpload(pending:Extract<Pending,{kind:'upload'}>,stats:SyncRunResult){
  try{const done=await this.peer.commit(pending.intent.requestId,pending.commitId);await this.finishUpload(done,pending,stats);return;}catch(error){if(!(error instanceof SyncPeerError)||![404,409].includes(error.status))throw error;}
  const local=await this.describe(pending.localPath);
  if(local.sha256!==pending.intent.sha256||local.path!==pending.intent.path){this.state.pending=null;this.save();throw Error('待传文件已变化，下一轮会使用新内容重新准备。');}
  let prepared;try{prepared=await this.peer.prepare(pending.intent);}catch(error){if(!(error instanceof SyncPeerError)||error.status!==410)throw error;pending.intent.requestId=randomUUID();pending.commitId=randomUUID();this.save();prepared=await this.peer.prepare(pending.intent);}if(prepared.result){await this.finishUpload(prepared.result,pending,stats);return;}
  stats.reusedBytes+=prepared.reusedBytes;
  for(const index of prepared.missing){const bytes=await this.bytes(local,index);await this.peer.write(prepared.uploadId,index,bytes);stats.transferredBytes+=bytes.length;}
  await this.finishUpload(await this.peer.commit(prepared.uploadId,pending.commitId),pending,stats);
 }
 private async pull(remote:SyncFile,local:LocalFile|undefined,stats:SyncRunResult){
  syncPath.parse(remote.path);const manifest=await this.peer.manifest(remote.id,remote.revision);
  if(manifest.blockBytes!==SYNC_BLOCK_BYTES||manifest.sha256!==remote.sha256||manifest.size!==remote.size||manifest.size>SYNC_FILE_LIMIT||manifest.blocks.length!==Math.ceil(manifest.size/SYNC_BLOCK_BYTES))throw Error('下载清单与文件版本不符。');
  const directory=await this.localStateDirectory('staging');
  const staging=join(directory,remote.id),receipt=staging+'.json';let progress=readSyncJson<{sha256:string;received:boolean[]}>(receipt);
  if(progress?.sha256!==manifest.sha256){await rm(staging,{force:true});progress={sha256:manifest.sha256,received:manifest.blocks.map(()=>false)};saveSyncJson(receipt,progress);}
  const output=await open(staging,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600),whole=createHash('sha256');
  try{
   await output.truncate(manifest.size);
   for(let index=0;index<manifest.blocks.length;index++){this.signal?.throwIfAborted();
    const length=Math.min(SYNC_BLOCK_BYTES,manifest.size-index*SYNC_BLOCK_BYTES);let bytes:Uint8Array|undefined;
    if(progress.received[index]){const saved=Buffer.alloc(length);const part=await output.read(saved,0,length,index*SYNC_BLOCK_BYTES);if(part.bytesRead===length&&digest(saved)===manifest.blocks[index])bytes=saved;}
    if(!bytes&&local){const sourceIndex=local.blocks.indexOf(manifest.blocks[index]);if(sourceIndex>=0){const candidate=await this.bytes(local,sourceIndex);if(candidate.length===length){bytes=candidate;stats.reusedBytes+=length;}}}
    if(!bytes){bytes=await this.peer.block(remote.id,remote.revision,index);stats.transferredBytes+=bytes.length;}
    if(bytes.length!==length||digest(bytes)!==manifest.blocks[index])throw Error('下载块校验失败，保留原文件。');
    let written=0;while(written<bytes.length){const part=await output.write(bytes,written,bytes.length-written,index*SYNC_BLOCK_BYTES+written);if(!part.bytesWritten)throw Error('本地磁盘写入失败。');written+=part.bytesWritten;}
    whole.update(bytes);await output.sync();progress.received[index]=true;saveSyncJson(receipt,progress);
   }
   if(whole.digest('hex')!==manifest.sha256)throw Error('下载文件完整性校验失败。');await output.sync();
  }finally{await output.close();}
  const target=await this.path(remote.path,true);let existing:LocalFile|undefined;
  try{existing=await this.describe(remote.path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const sameLocation=!!existing&&!!local&&(existing.path===local.path||await realpath(target)===await realpath(await this.path(local.path)));
  if(existing){if(!local||!sameLocation||existing.sha256!==local.sha256)throw Error('下载位置出现本地修改，已保留并等待下轮核对。');await this.recycle(existing.path,existing.sha256);}
  await rename(staging,target);await rm(receipt,{force:true});this.cache.delete(remote.path);
  if(local&&local.path!==remote.path&&!sameLocation){await this.recycle(local.path,local.sha256);stats.recycled++;}
  this.adopt(remote,await this.describe(remote.path));stats.downloaded++;
 }
 runOnce(){if(this.running)return this.running;const task=this.run().finally(()=>{if(this.running===task)this.running=undefined;});this.running=task;return task;}
 get currentMode(){return this.state.snapshot?.mode;}
 private async run():Promise<SyncRunResult>{
  const stats:SyncRunResult={uploaded:0,downloaded:0,recycled:0,conflicts:0,transferredBytes:0,reusedBytes:0,files:0};await this.initialize();
  let snapshot:SyncSnapshot;
  if(this.state.snapshot&&this.peer.changes&&Date.now()-this.lastFullSnapshot<60000){const change=await this.peer.changes(this.state.snapshot.cursor);snapshot=!change.changed&&change.generation===this.state.generation?this.state.snapshot:change.snapshot??await this.peer.snapshot();}else{snapshot=await this.peer.snapshot();this.lastFullSnapshot=Date.now();}
  if(this.state.generation!==snapshot.generation){this.state={version:1,generation:snapshot.generation,rootIdentity:this.rootIdentity,files:{},pending:null};this.save();}
  const hadPending=!!this.state.pending;
  if(this.state.pending?.kind==='upload')await this.resumeUpload(this.state.pending,stats);
  else if(this.state.pending?.kind==='delete'){const p=this.state.pending;await this.peer.remove(p.fileId,p.revision,p.requestId);delete this.state.files[p.fileId];this.state.pending=null;this.save();}
  if(hadPending)snapshot=await this.peer.snapshot();
  const locals=await this.scan(),remoteFiles=snapshot.files.filter(f=>f.kind==='file'),remoteMap=new Map(remoteFiles.map(f=>[f.id,f])),handledLocal=new Set<string>(),handledRemote=new Set<string>();stats.files=locals.length;
  const disappeared=Object.values(this.state.files).filter(base=>remoteMap.has(base.remote.id)&&!locals.some(f=>f.path===base.localPath||f.identity===base.identity));
  if(snapshot.mode==='two-way'&&disappeared.length>=20&&disappeared.length*2>=Object.keys(this.state.files).length)throw Error('检测到大量删除，请先在主机文件中心确认；本轮未传播删除。');
  for(const [id,base] of Object.entries(this.state.files)){
   const remote=remoteMap.get(id);let local=locals.find(f=>f.path===base.localPath);
   if(!local)local=locals.find(f=>f.identity===base.identity&&!handledLocal.has(f.path));
   if(local)handledLocal.add(local.path);handledRemote.add(id);
   const localChanged=!!local&&(local.sha256!==base.localHash||local.path!==base.localPath),remoteChanged=!!remote&&(remote.sha256!==base.remote.sha256||remote.path!==base.remote.path);
   if(!local){
    if(snapshot.mode==='backup'){base.absent=true;continue;}
    if(remote){const pending:Pending={kind:'delete',requestId:randomUUID(),fileId:id,revision:remoteChanged?base.remote.revision:remote.revision};this.state.pending=pending;this.save();const result=await this.peer.remove(id,pending.revision,pending.requestId);this.state.pending=null;delete this.state.files[id];this.save();if(result.conflict){stats.conflicts++;await this.pull(remote,undefined,stats);}}
    else delete this.state.files[id];continue;
   }
   if(!remote){if(snapshot.mode==='two-way'&&!localChanged&&snapshot.removedIds.includes(id)){await this.recycle(local.path,local.sha256);stats.recycled++;delete this.state.files[id];this.save();}else{const previous=snapshot.removedIds.includes(id)?base.remote:undefined;await this.upload(local,previous,stats);if(!previous)delete this.state.files[id];}continue;}
   if(local.sha256===remote.sha256&&local.path===remote.path){this.adopt(remote,local);continue;}
   if(localChanged){await this.upload(local,remoteChanged?base.remote:remote,stats);}
   else if(remoteChanged&&snapshot.mode==='two-way')await this.pull(remote,local,stats);
   else if(remoteChanged){base.remote=remote;this.save();}
  }
  for(const remote of remoteFiles){
   if(handledRemote.has(remote.id)||this.state.files[remote.id])continue;
   const local=locals.find(f=>f.path===remote.path&&!handledLocal.has(f.path));
   if(local){handledLocal.add(local.path);if(local.sha256===remote.sha256)this.adopt(remote,local);else{await this.upload(local,undefined,stats);if(snapshot.mode==='two-way')await this.pull(remote,undefined,stats);}}
   else if(snapshot.mode==='two-way')await this.pull(remote,undefined,stats);
  }
  for(const local of locals){if(handledLocal.has(local.path)||Object.values(this.state.files).some(b=>b.localPath===local.path))continue;await this.upload(local,undefined,stats);}
  this.state.snapshot=snapshot;this.save();await this.peer.ack(snapshot.cursor,snapshot.generation);return stats;
 }
}
