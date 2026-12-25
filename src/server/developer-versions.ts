import {copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve,sep} from 'node:path';
import {Worker} from 'node:worker_threads';
import {createHash,randomUUID} from 'node:crypto';
import {buildInfoSchema,releaseInfoSchema,type ReleaseInfo,type BuildInfo,type PreviewState,type PreviewRelease} from '../shared/build-info.js';
const fail=(text:string)=>Object.assign(new Error(text),{status:409});
const idPattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const downloadRuntimePattern=/^tools\/direct-download\/[1-9][0-9]*\/(worker\.js|bridge\.html)$/;
export function readBuildInfo(directory:string):BuildInfo|null {
 try{const file=join(directory,'build-info.json'),s=lstatSync(file);if(!s.isFile()||s.size>4096)return null;return buildInfoSchema.parse(JSON.parse(readFileSync(file,'utf8')));}catch{return null;}
}
export function readReleaseInfo(directory:string):ReleaseInfo|null {
 try{const file=join(directory,'release-info.json'),s=lstatSync(file);if(!s.isFile()||s.size>4096)return null;return releaseInfoSchema.parse(JSON.parse(readFileSync(file,'utf8')));}catch{return null;}
}
function digestFiles(directory:string):{digest:string;files:string[]} {
 const files:string[]=[];let size=0;
 function walk(path:string,prefix=''){
  for(const name of readdirSync(path).sort()){
   if(!prefix&&name==='snapshot.json')continue;
   // The download worker and HTML sandbox speak build-specific client protocols.
   // Keep both with the UI, leaving unrelated tools outside the snapshot.
   if(prefix==='tools/'&&name!=='direct-download'&&name!=='visualization')continue;
   if(name.startsWith('.')||/[\\\0\r\n]/.test(name))throw fail('预览包含不支持的文件名。');
   const file=join(path,name),s=lstatSync(file),relative=prefix+name;
   if(s.isSymbolicLink())throw fail('预览文件不能包含符号链接。');
   if(s.isDirectory())walk(file,relative+'/');
   else if(s.isFile()){size+=s.size;files.push(relative);if(size>128*1024*1024||files.length>5000)throw fail('预览界面文件超过 128 MiB 或 5000 个文件。');}
   else throw fail('预览包含不支持的文件。');
  }
 }
 walk(directory);const hash=createHash('sha256');
 for(const file of files)hash.update(file).update('\0').update(createHash('sha256').update(readFileSync(join(directory,file))).digest());
 return{digest:hash.digest('hex'),files};
}
export class DeveloperVersions {
 private root:string;private stateFile:string;readonly installedDirectory:string;
 readonly allowed:boolean;
 private pending?:{buildId:string|null;work:Promise<PreviewRelease>;generation:number};
 private blocked=false;
 private generation=0;
 constructor(options:{projectRoot:string;dataDir:string;allowed?:boolean;refresh?:'background'|'manual'}){
  this.allowed=options.allowed??(readReleaseInfo(join(options.projectRoot,'dist/server'))?.channel==='development');
  this.installedDirectory=join(options.projectRoot,'dist/client');this.root=join(options.dataDir,'developer-previews');this.stateFile=join(this.root,'selection.json');
  if(!this.allowed)return;
  mkdirSync(this.root,{recursive:true,mode:0o700});
  if(options.refresh==='manual')return;
  const enabled=this.status().enabled;
  const first=!existsSync(this.stateFile)&&existsSync(join(options.dataDir,'cloud-inbox.json'))&&readReleaseInfo(this.installedDirectory)?.channel==='development';
  if(!enabled&&!first)return;
  if(options.refresh==='background'){
   // Only preview requests wait. Do not serve a previous on-disk selection before verification.
   this.blocked=true;
   void this.refresh(true).catch(()=>console.warn('开发预览校验未完成，请检查当前构建后重试。'));
  }else{
   try{if(first)this.latest();else this.capture();}catch{/* Keep the last good selection. */}
  }
 }
 get busy(){return !!this.pending;}
 async settled(){await this.pending?.work.catch(()=>{});}
 refresh(enable=false):Promise<PreviewRelease>{
  this.assertAllowed();
  const buildId=readBuildInfo(this.installedDirectory)?.buildId??null;
  if(this.pending){
   // Never share a result across builds, or reuse a finished check on a later request.
   if(this.pending.buildId!==buildId)return Promise.reject(fail('当前构建正在变化，请稍后重试。'));
   const {work,generation}=this.pending;
   if(!enable)return work;
   return work.then(release=>{
    if(this.generation!==generation||this.selection().selected!==buildId)throw fail('预览选择已更改。');
    if(!this.selection().enabled)this.enable(true);
    return release;
   });
  }
  const generation=this.generation,previous=this.selection();
  const work=this.runWorker(buildId,previous,enable,generation).finally(()=>{this.pending=undefined;});
  this.pending={buildId,work,generation};
  return work;
 }
 private runWorker(buildId:string|null,previous:{enabled:boolean;selected:string|null},enable:boolean,generation:number){
  return new Promise<PreviewRelease>((accept,reject)=>{
   const source=import.meta.url.endsWith('.ts');
   const worker=new Worker(new URL(source?'./developer-preview-worker.ts':'./developer-preview-worker.js',import.meta.url),{
    execArgv:[],workerData:{projectRoot:resolve(this.installedDirectory,'../..'),dataDir:resolve(this.root,'..'),buildId,previous:previous.selected},
   });
   let published:PreviewRelease|undefined,failure:unknown;
   worker.on('message',({release,error,retained}:{release?:PreviewRelease;error?:string;retained?:string})=>{
    if(!release){
     if(retained&&retained===this.selection().selected)this.blocked=false;
     else if(previous.selected===buildId)this.blocked=true;
     failure=fail(error||'预览文件校验失败。');return;
    }
    try{
     const current=this.selection();
     if(this.generation!==generation||current.enabled!==previous.enabled||current.selected!==previous.selected)throw fail('预览选择已更改。');
     if(buildId!==release.buildId||readBuildInfo(this.installedDirectory)?.buildId!==buildId||!this.release(buildId))throw fail('当前构建正在变化，请稍后重试。');
     // The owner is the only writer of selection.json. A disable always wins, even during copying.
     this.save(enable||current.enabled,buildId);this.blocked=false;published=release;
    }catch(e){failure=e;}
    worker.postMessage(!!published);
   });
   worker.on('error',()=>{failure=fail('开发预览工作线程出错。');});
   worker.on('exit',code=>{
    if(failure||code||!published)reject(failure??fail('开发预览校验未完成。'));
    else accept(published);
   });
  });
 }
 private directory(id:string){if(!idPattern.test(id))throw fail('版本编号不正确。');return join(this.root,id);}
 private release(name:string):PreviewRelease|null {
  if(!idPattern.test(name))return null;
  try{
   const dir=this.directory(name);
   if(!lstatSync(dir).isDirectory())return null;
   const info=readBuildInfo(dir);if(!info||info.buildId!==name)return null;
   const {savedAt}=JSON.parse(readFileSync(join(dir,'snapshot.json'),'utf8'));
   if(typeof savedAt==='string'&&Number.isFinite(Date.parse(savedAt)))return {...info,savedAt};
  }catch{/* Incomplete or retired snapshot. */}
  return null;
 }
 private selection(){
  try{
   const saved=JSON.parse(readFileSync(this.stateFile,'utf8'));
   return {enabled:saved.enabled===true,selected:typeof saved.selected==='string'?saved.selected:null};
  }catch{return {enabled:false,selected:null};}
 }
 // Serving one file must not enumerate every release. Still honor disablement
 // and missing or invalid snapshots immediately, even across host processes.
 activePreview(){
  if(!this.allowed||this.blocked)return null;
  const {enabled,selected}=this.selection();
  return enabled&&selected?this.release(selected)?.buildId:null;
 }
 status():PreviewState {
  if(!this.allowed)return {enabled:false,selected:null,releases:[]};
  const releases:PreviewRelease[]=[];
  for(const name of readdirSync(this.root)){
   const item=this.release(name);if(item)releases.push(item);
  }
  releases.sort((a,b)=>b.savedAt.localeCompare(a.savedAt)||b.buildId.localeCompare(a.buildId));
  const saved=this.selection(),selected=releases.some(r=>r.buildId===saved.selected)?saved.selected:null;
  return {enabled:!this.blocked&&saved.enabled&&!!selected,selected,releases};
 }
 private assertAllowed(){if(!this.allowed)throw Object.assign(Error('仅开发版主机提供开发预览。'),{status:403});}
 private save(enabled:boolean,selected:string|null){this.assertAllowed();const temporary=this.stateFile+'.'+randomUUID();writeFileSync(temporary,JSON.stringify({enabled,selected}),{mode:0o600,flag:'wx'});renameSync(temporary,this.stateFile);}
 private downloadDirectory(id:string){
  this.directory(id);const root=join(this.root,'.download-runtimes');
  if(existsSync(root)&&lstatSync(root).isSymbolicLink())throw fail('下载组件路径不正确。');
  return join(root,id);
 }
 private retainDownloadRuntime(id:string){
  const directory=this.directory(id),source=digestFiles(directory);
  if(source.digest!==JSON.parse(readFileSync(join(directory,'snapshot.json'),'utf8')).digest)throw fail('旧预览文件校验失败。');
  const files=source.files.filter(file=>downloadRuntimePattern.test(file));if(!files.length)return;
  const dest=this.downloadDirectory(id),temporary=dest+'.staging-'+randomUUID();
  mkdirSync(temporary,{recursive:true,mode:0o700});
  try{
   for(const file of files){const target=join(temporary,file);mkdirSync(resolve(target,'..'),{recursive:true});copyFileSync(this.file(id,file),target);}
   if(existsSync(dest)){
    if(lstatSync(dest).isSymbolicLink()||digestFiles(dest).digest!==digestFiles(temporary).digest)throw fail('同一版本的下载组件已变化。');
   }else renameSync(temporary,dest);
  }finally{rmSync(temporary,{recursive:true,force:true});}
 }
 verifiedSnapshot(id:string){
  try{
   const dir=this.directory(id);
   return !!this.release(id)&&digestFiles(dir).digest===JSON.parse(readFileSync(join(dir,'snapshot.json'),'utf8')).digest;
  }catch{return false;}
 }
 prune(id:string){
  this.assertAllowed();
  for(const item of this.status().releases)if(item.buildId!==id&&this.selection().selected===id){
   // Open documents still address their original worker scope. Retain only
   // that build's tiny, immutable download runtime before removing its UI.
   this.retainDownloadRuntime(item.buildId);rmSync(this.directory(item.buildId),{recursive:true});
  }
 }
 latest(){this.capture();return this.enable(true);}
 capture():PreviewRelease {
  if(this.pending)throw fail('开发预览校验中。');
  const release=this.prepareSnapshot();
  this.save(this.status().enabled,release.buildId);this.blocked=false;
  this.prune(release.buildId);return release;
 }
 prepareSnapshot():PreviewRelease {
  this.assertAllowed();
  const info=readBuildInfo(this.installedDirectory);if(!info)throw fail('当前界面没有有效版本信息，请先使用新版构建命令运行 npm run build。');
  const source=digestFiles(this.installedDirectory);if(!source.files.includes('index.html'))throw fail('界面构建不完整。');
  const dest=this.directory(info.buildId);
  if(existsSync(dest)){
   if(lstatSync(dest).isSymbolicLink())throw fail('预览版本路径不正确。');
   const existing=JSON.parse(readFileSync(join(dest,'snapshot.json'),'utf8'));
   if(existing.digest!==source.digest)throw fail('同一版本的文件已变化，请重新构建生成新版本。');
   if(digestFiles(dest).digest!==source.digest)throw fail('预览文件校验失败，请重新构建生成新版本。');
   return{...info,savedAt:existing.savedAt};
  }
  const temporary=join(this.root,'.staging-'+randomUUID());mkdirSync(temporary,{mode:0o700});
  const savedAt=new Date().toISOString();
  try{
   for(const file of source.files){const target=join(temporary,file);mkdirSync(resolve(target,'..'),{recursive:true});copyFileSync(join(this.installedDirectory,file),target);}
   if(digestFiles(temporary).digest!==source.digest)throw fail('构建文件正在变化，请完成构建后重试。');
   writeFileSync(join(temporary,'snapshot.json'),JSON.stringify({savedAt,digest:source.digest}),{mode:0o600});renameSync(temporary,dest);
  }finally{rmSync(temporary,{recursive:true,force:true});}
  return{...info,savedAt};
 }
 select(id:string){if(this.pending||this.blocked)throw fail('请先完成预览校验。');const state=this.status();if(!state.releases.some(r=>r.buildId===id))throw fail('预览版本不存在。');this.save(state.enabled,id);return this.status();}
 enable(enabled:boolean){if(enabled&&(this.pending||this.blocked))throw fail('请先完成预览校验。');if(!enabled)this.generation++;const state=this.status();if(enabled&&!state.selected)throw fail('请先保存并选择一个预览版本。');this.save(enabled,state.selected);return this.status();}
 file(id:string,path:string):string {
  this.assertAllowed();
  let dir=this.directory(id);if(!path||path.startsWith('/')||path.split('/').some(p=>!p||p==='.'||p==='..'||p.startsWith('.'))||/[\\\0\r\n]/.test(path)||path==='snapshot.json')throw fail('预览文件路径不正确。');
  if(downloadRuntimePattern.test(path)&&!existsSync(join(dir,path)))dir=this.downloadDirectory(id);
  if(lstatSync(dir).isSymbolicLink())throw fail('预览路径不正确。');
  const file=join(dir,path),s=lstatSync(file),real=realpathSync(file);
  if(!s.isFile()||s.isSymbolicLink()||!real.startsWith(realpathSync(dir)+sep))throw fail('预览文件路径不正确。');
  return file;
 }
}
