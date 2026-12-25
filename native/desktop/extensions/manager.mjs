import {mkdir,readFile,writeFile,rename,rm,mkdtemp} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {storeExtensionId} from './store.mjs';
import {downloadCRX,verifyCRX,unpackExtension,extensionSummary} from './archive.mjs';
import {sessionDownloadFetch} from './session-download.mjs';

/** Separate inventories for persistent website sessions; never attach to control or task sessions. */
export class BrowserExtensionManager {
 constructor({profile,confirm,download,request}){Object.assign(this,{profile,confirm,download:download??((id,ses)=>downloadCRX(id,{fetcher:sessionDownloadFetch(ses,request)}))});this.states=new WeakMap();this.queues=new WeakMap();}
 serialized(ses,job){const next=(this.queues.get(ses)??Promise.resolve()).catch(()=>{}).then(job);this.queues.set(ses,next);return next;}
 async initialize(ses){
  if(this.states.has(ses))return this.states.get(ses);
  const path=ses.getStoragePath();if(!path||!ses.extensions)throw Error('此浏览器会话不支持扩展，请更新桌面客户端。');
  const directory=join(this.profile,'browser-extensions',createHash('sha256').update(path).digest('hex'));
  const state={directory,items:[]};this.states.set(ses,state);
  try{
   let raw;try{raw=await readFile(join(directory,'inventory.json'),'utf8');}catch(error){if(error.code==='ENOENT')return state;throw error;}
   if(raw.length>2*1024*1024)throw Error('扩展安装记录超过限制。');const items=JSON.parse(raw);
   if(!Array.isArray(items)||items.length>100)throw Error('扩展安装记录无法读取。');
   const ids=new Set();
   for(const item of items){if(!item||storeExtensionId(item.id)!==item.id||ids.has(item.id)||typeof item.enabled!=='boolean'||item.package!==undefined&&!/^[a-f0-9]{64}$/.test(item.package)||item.previousPackage!==undefined&&item.previousPackage!=='legacy'&&!/^[a-f0-9]{64}$/.test(item.previousPackage))throw Error('扩展安装记录无法读取。');ids.add(item.id);}
   for(const saved of items){
    const item={id:saved.id,enabled:saved.enabled,...(saved.package?{package:saved.package}:{}),...(saved.previousPackage?{previousPackage:saved.previousPackage}:{}),name:saved.id,version:'',permissions:[],optionalPermissions:[],warnings:[],popup:false,options:false};state.items.push(item);
    try{const manifest=JSON.parse(await readFile(join(this.packagePath(state,item),'manifest.json'),'utf8'));Object.assign(item,extensionSummary(item.id,manifest));if(item.previousPackage){try{const previous=JSON.parse(await readFile(join(this.packagePath(state,{id:item.id,package:item.previousPackage==='legacy'?undefined:item.previousPackage}),'manifest.json'),'utf8'));item.previousVersion=extensionSummary(item.id,previous).version;}catch{item.warnings.push('上一安装版本不可恢复。');delete item.previousPackage;}}if(item.enabled)await this.load(ses,state,item);}catch(error){item.error=error.message;}
   }
  }catch(error){state.error=error.message;}
  return state;
 }
 packagePath(state,item){return item.package?join(state.directory,'.packages',item.package,item.id):join(state.directory,item.id);}
 async removePackage(state,id,key){await rm(key&&key!=='legacy'?join(state.directory,'.packages',key):join(state.directory,id),{recursive:true,force:true});}
 async load(ses,state,item){const loaded=await ses.extensions.loadExtension(this.packagePath(state,item),{allowFileAccess:false});if(loaded.id!==item.id){ses.extensions.removeExtension(loaded.id);throw Error('扩展身份校验失败。');}item.name=loaded.name||item.name;item.version=loaded.version||item.version;delete item.error;}
 async save(state){
  await mkdir(state.directory,{recursive:true,mode:0o700});const path=join(state.directory,'inventory.json'),tmp=path+'.'+randomUUID()+'.tmp';
  try{await writeFile(tmp,JSON.stringify(state.items.map(({id,enabled,package:pkg,previousPackage})=>({id,enabled,...(pkg?{package:pkg}:{}),...(previousPackage?{previousPackage}:{})}))),{mode:0o600,flag:'wx'});await rename(tmp,path);}finally{await rm(tmp,{force:true});}
 }
 async snapshot(ses){const state=await this.initialize(ses);return {version:1,error:state.error??'',items:state.items.map(({package:pkg,previousPackage,...item})=>({...item,active:!!ses.extensions.getExtension(item.id)}))};}
 run(ses,request,{assertCurrent=()=>{}}={}){return this.serialized(ses,async()=>{
  assertCurrent();const state=await this.initialize(ses);assertCurrent();
  if(request.action==='list')return this.snapshot(ses);
  if(state.error)throw Error('无法修改扩展：'+state.error);
  const id=storeExtensionId(request.id),item=state.items.find(item=>item.id===id);
  if(request.action==='update'||request.action==='rollback'){
   if(!item)throw Error('扩展尚未安装。');
   await this.replace(ses,state,item,request.action,assertCurrent);
  }else if(request.action==='install'){
   if(item)throw Error('此扩展已安装。更新时请先卸载，再从商店安装。');
   if(state.items.length>=100)throw Error('最多安装 100 个扩展。');
   const bytes=await this.download(id,ses);assertCurrent();
   const {archive,key}=verifyCRX(bytes,id),{files,manifest}=unpackExtension(archive),summary=extensionSummary(id,manifest);
   if(!await this.confirm('install',summary))return {cancelled:true,...await this.snapshot(ses)};assertCurrent();
   await mkdir(state.directory,{recursive:true,mode:0o700});const pending=await mkdtemp(join(state.directory,'.pending-')),target=join(state.directory,id);let moved=false,added=false;
   try{
    for(const [name,bytes]of Object.entries(files)){const path=join(pending,name);await mkdir(dirname(path),{recursive:true,mode:0o700});await writeFile(path,bytes,{mode:0o600,flag:'wx'});}
    const raw=JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));raw.key=key;
    await writeFile(join(pending,'manifest.json'),JSON.stringify(raw),{mode:0o600});assertCurrent();
    // A prior incomplete installation is never trusted as an executable package.
    await rm(target,{recursive:true,force:true});await rename(pending,target);moved=true;
    const next={...summary,enabled:true};await this.load(ses,state,next);assertCurrent();state.items.push(next);added=true;
    await this.save(state);
   }catch(error){if(added)state.items=state.items.filter(entry=>entry.id!==id);ses.extensions.removeExtension(id);if(moved)await rm(target,{recursive:true,force:true});throw error;}
   finally{await rm(pending,{recursive:true,force:true});}
  }else if(request.action==='enable'){
   if(!item||typeof request.enabled!=='boolean')throw Error('扩展不存在或状态无效。');
   const previous=item.enabled;
   try{if(request.enabled)await this.load(ses,state,item);else ses.extensions.removeExtension(id);assertCurrent();item.enabled=request.enabled;await this.save(state);}
   catch(error){item.enabled=previous;if(previous&&!ses.extensions.getExtension(id))await this.load(ses,state,item).catch(()=>{});if(!previous)ses.extensions.removeExtension(id);throw error;}
  }else if(request.action==='uninstall'){
   if(!item)throw Error('扩展已卸载。');
   if(!await this.confirm('uninstall',item))return {cancelled:true,...await this.snapshot(ses)};assertCurrent();
   const previous=state.items;state.items=state.items.filter(entry=>entry.id!==id);
   try{await this.save(state);}catch(error){state.items=previous;throw error;}
   ses.extensions.removeExtension(id);await this.removePackage(state,id,item.package);if(item.previousPackage)await this.removePackage(state,id,item.previousPackage);
  }else throw Error('不支持的扩展操作。');
  return this.snapshot(ses);
 });}
 async replace(ses,state,item,action,assertCurrent){
  const id=item.id;let next,pending,prepared;
  try{
   if(action==='rollback'){
    if(!item.previousPackage)throw Error('没有可恢复的上一版本。');
    const pkg=item.previousPackage==='legacy'?undefined:item.previousPackage,manifest=JSON.parse(await readFile(join(this.packagePath(state,{id,package:pkg}),'manifest.json'),'utf8'));
    next={...extensionSummary(id,manifest),enabled:item.enabled,...(pkg?{package:pkg}:{})};
   }else{
    const bytes=await this.download(id,ses);assertCurrent();const {archive,key}=verifyCRX(bytes,id),{files,manifest}=unpackExtension(archive),summary=extensionSummary(id,manifest);
    if(summary.version===item.version&&!item.error)return;
    const newer=summary.version.split('.').map(Number),current=item.version.split('.').map(Number);let order=0;for(let i=0;i<4&&!order;i++)order=(newer[i]??0)-(current[i]??0);if(order<0)throw Error('商店返回了较旧版本，当前安装保持不变。');
    await mkdir(state.directory,{recursive:true,mode:0o700});pending=await mkdtemp(join(state.directory,'.pending-'));
    for(const [name,bytes]of Object.entries(files)){const path=join(pending,name);await mkdir(dirname(path),{recursive:true,mode:0o700});await writeFile(path,bytes,{mode:0o600,flag:'wx'});}
    const raw=JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));raw.key=key;await writeFile(join(pending,'manifest.json'),JSON.stringify(raw),{mode:0o600});
    next={...summary,enabled:item.enabled,package:createHash('sha256').update(bytes).update(randomUUID()).digest('hex')};
   }
   if(!await this.confirm(action,next))return;assertCurrent();
   if(pending){prepared=this.packagePath(state,next);await mkdir(dirname(prepared),{recursive:true,mode:0o700});await rename(pending,prepared);pending=undefined;}
   next.previousPackage=item.package??'legacy';next.previousVersion=item.version;const before=state.items;
   try{
    ses.extensions.removeExtension(id);if(next.enabled)await this.load(ses,state,next);assertCurrent();state.items=state.items.map(v=>v.id===id?next:v);await this.save(state);
   }catch(error){state.items=before;ses.extensions.removeExtension(id);if(item.enabled)await this.load(ses,state,item).catch(reason=>{item.error=reason.message;});throw error;}
   prepared=undefined;
   if(action==='update'&&item.previousPackage&&item.previousPackage!==next.package&&item.previousPackage!==next.previousPackage)await this.removePackage(state,id,item.previousPackage).catch(()=>{});
  }finally{if(pending)await rm(pending,{recursive:true,force:true});if(prepared)await rm(dirname(prepared),{recursive:true,force:true});}
 }
 async page(ses,id,kind){return this.serialized(ses,async()=>{
  const state=await this.initialize(ses);id=storeExtensionId(id);const item=state.items.find(item=>item.id===id);if(!item||!ses.extensions.getExtension(id))throw Error('请先启用此扩展。');
  const loaded=ses.extensions.getExtension(id),manifest=loaded.manifest;
  const path=kind==='popup'?manifest.action?.default_popup:kind==='options'?(manifest.options_ui?.page||manifest.options_page):null;
  if(typeof path!=='string'||!path||path.startsWith('/')||path.includes('\\')||path.split('/').includes('..'))throw Error('此扩展未提供有效的界面。');
  const url=new URL(path,`chrome-extension://${id}/`);if(url.protocol!=='chrome-extension:'||url.hostname!==id)throw Error('扩展页面地址无效。');return url.href;
 });}
}
