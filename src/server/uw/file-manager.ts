import {isMacDownloadsPath} from './mac-downloads.js';
import {withHistoryLock,atomicHistoryJson} from './document-history.js';
import {fileManagerPreferences,type FileManagerPreferences} from '../../shared/file-manager.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,stat,writeFile,rm} from 'node:fs/promises';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {FILE_APPS,FILE_TYPES,collectionMatches,fileManagerSettings,managerQuery,type FileManagerSettings,type FileManagerPage,type FileSession,type ManagedFile,type ManagerQuery} from '../../shared/file-manager.js';
import type {SessionDetail} from '../../shared/types.js';
import {UwDocuments,recordedPath} from './documents.js';
import {fileFormat,type CenterFilters} from '../../shared/host-library.js';
import {OFFICE_WORKSPACE_ID,isOfficeWorkspace,isLibraryWorkspace} from '../../shared/office-workspace.js';
import {FileLibrary} from './file-library.js';
import {fileReferenceId} from './file-reference-store.js';
import type {RemoteFileSource} from '../remote/types.js';
import {downloadProvenance,fileApplications} from './file-provenance.js';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const sessionKey=(owner:string,fileId:string)=>digest(JSON.stringify([owner,digest(JSON.stringify(['session-file',fileId]))]));
const referenceKey=(owner:string,path:string)=>digest(JSON.stringify([owner,digest(JSON.stringify([owner,path]))]));
/** Project a fresh settings snapshot. A choice on the current file takes
 * precedence over its older aliases, and only a user save changes the store. */
function projectCollections(settings:FileManagerSettings,aliases:Map<string,string>){
 for(const set of settings.collections){
  const direct=new Set([...set.included,...set.excluded]);
  const project=(keys:string[])=>new Set(keys.flatMap(key=>{
   const current=aliases.get(key);
   return current&&direct.has(current)?[]:[current??key];
  }));
  const excluded=project(set.excluded);
  set.excluded=[...excluded];
  set.included=[...project(set.included)].filter(key=>!excluded.has(key));
 }
}
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
export type SessionLabels=()=>Map<string,Pick<FileSession,'title'|'projectName'>>;
interface Options {activity?:()=>Promise<Map<string,{favorite:boolean;lastUsed?:string;bookmarkOrder?:number}>>;officeDocuments?:UwDocuments;sessionLabels?:SessionLabels;settingsPath?:string;registeredOnly?:boolean;projectThreads?:(threadId:string)=>Promise<string[]>;provenance?:(path:string)=>Promise<string[]>}
export class FileManager {
 private preferenceMemory:FileManagerPreferences={revision:0,grouping:'apps'};
 private preferenceWrites:Promise<unknown>=Promise.resolve();
 private memory:FileManagerSettings={revision:0,pins:process.platform==='darwin'?['safari','wps','nutstore']:['wps','nutstore','vscode'],collections:[]};
 private writes:Promise<unknown>=Promise.resolve();
 private metadata=new Map<string,{stamp:string;apps:string[]}>();
 private library:FileLibrary;
 private previews:ReturnType<UwDocuments['createPreviewStore']>|undefined;
 constructor(private documents:UwDocuments,readSession?:((id:string)=>Promise<SessionDetail>),private options:Options={}){this.library=new FileLibrary(documents,readSession,options.settingsPath?options.settingsPath+'.sources':undefined,options.registeredOnly);}
 async settings():Promise<FileManagerSettings>{
  if(!this.options.settingsPath)return structuredClone(this.memory);
  try{return fileManagerSettings.parse(JSON.parse(await readFile(this.options.settingsPath,'utf8')));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return structuredClone(this.memory);throw fail('文件分类设置暂不可读，已保留主机原记录。',503);}
 }
 async updateSettings(input:unknown):Promise<FileManagerSettings>{
  const value=fileManagerSettings.parse(input);
  const work=this.writes.catch(()=>{}).then(async()=>{
   const before=await this.settings();
   if(before.revision!==value.revision)throw fail('分类已在其他窗口更新，请刷新后再修改。');
   const next={...value,revision:value.revision+1};
   for(const set of next.collections)if(set.directory){const path=set.directory==='~'?homedir():set.directory.startsWith('~/')?join(homedir(),set.directory.slice(2)):set.directory;if(!isAbsolute(path))throw fail('收录目录需要主机上的完整路径。',400);set.directory=await recordedPath(resolve(path));}
   if(this.options.settingsPath){
    const path=this.options.settingsPath,temp=path+'.'+randomUUID()+'.tmp';await mkdir(dirname(path),{recursive:true,mode:0o700});
    try{await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx'});await rename(temp,path);}finally{await rm(temp,{force:true});}
   }else this.memory=structuredClone(next);
   return structuredClone(next);
  });this.writes=work;return work;
 }
 async preferences():Promise<FileManagerPreferences>{
  if(!this.options.settingsPath)return structuredClone(this.preferenceMemory);
  try{return fileManagerPreferences.parse(JSON.parse(await readFile(this.options.settingsPath+'.preferences','utf8')));}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {revision:0,grouping:'apps'};throw fail('归类偏好暂不可读。',503);}
 }
 async updatePreferences(input:unknown):Promise<FileManagerPreferences>{
  const value=fileManagerPreferences.parse(input),run=async()=>{const before=await this.preferences();if(value.revision!==before.revision)throw fail('归类已在其他窗口更新，请重新选择。');const next={...value,revision:value.revision+1};if(this.options.settingsPath)await atomicHistoryJson(this.options.settingsPath+'.preferences',next);else this.preferenceMemory=next;return structuredClone(next);};
  const path=this.options.settingsPath,work=this.preferenceWrites.catch(()=>{}).then(()=>path?withHistoryLock(dirname(path),'file-manager-preferences',run):run());this.preferenceWrites=work;return work;
 }
 private async apps(path:string,name:string):Promise<string[]>{
  if(isMacDownloadsPath(path))return fileApplications(path,name,[]);
  const info=await stat(path).catch(()=>null),stamp=info?`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`:'missing',cached=this.metadata.get(path);
  const provenance=cached?.stamp===stamp?cached.apps:await(this.options.provenance??downloadProvenance)(path).catch(()=>[]);
  this.metadata.delete(path);this.metadata.set(path,{stamp,apps:provenance});while(this.metadata.size>512)this.metadata.delete(this.metadata.keys().next().value!);
  return fileApplications(path,name,provenance);
 }
 async catalog(threadId:string,input:ManagerQuery):Promise<FileManagerPage>{
  return this.catalogFor(threadId,input);
 }
 /** A host-authorized entry point; each registered source retains its owner check. */
 async hostCatalog(q='',offset=0,filters:Pick<ManagerQuery,'mspace'|'owner'>&CenterFilters={}){return this.catalogFor(undefined,{scope:'computer',q,offset,mspace:filters.mspace,owner:filters.owner,collection:filters.collection},filters);}
 private async catalogFor(threadId:string|undefined,input:ManagerQuery,{center,format,projectOf,picker,fileOrigin:origin}:CenterFilters={}):Promise<FileManagerPage>{
  if(threadId)await this.documents.assertThreadAccess(threadId);const query=managerQuery.parse(input);
  if((query.mspace&&query.scope!=='computer')||(query.owner&&!query.mspace&&!center))throw fail('请从各会话 M 文件选择来源会话。',400);
  const combined=center==='recent'||center==='favorites'||center==='search';
  if(projectOf){
   const projectView=center==='sessions'&&origin!=='office'||picker&&combined&&origin==='sessions';
   if(!projectView||query.owner||threadId||!this.options.projectThreads)throw fail('请选择有效的来源项目。',400);
   await this.documents.assertThreadAccess(projectOf);
  }
  const anchor=projectOf??threadId;
  const project=new Set(anchor&&(projectOf||query.scope==='project')?await this.options.projectThreads?.(anchor):[]);
  if(anchor)project.add(anchor);
  // The current-session picker supplies an explicit origin. A general session
  // selector still needs the other authorized owners to populate its menu.
  const ownerOnly=(center==='recent'||picker&&center==='sessions'&&origin==='sessions')?query.owner:undefined;
  const threads=projectOf?project:ownerOnly?new Set([ownerOnly]):query.scope==='computer'?undefined:project;
  const members=center?new Set<string>():undefined,officeOnly=center==='office'||origin==='office',onlySaved=officeOnly||!!query.mspace;
  const includeOffice=(combined||center==='office')&&origin!=='sessions'&&!query.mspace;
  // The M view only needs existing manifests, never the larger attachment
  // registry, session transcripts or per-file filesystem provenance.
  const [sessionDocs,discovery,settings,registered,office,activity]=await Promise.all([
   officeOnly?[]:this.documents.library(threads,!!query.mspace,members),onlySaved?{items:[],available:true}:(this.options.registeredOnly||!threadId?this.library.registeredFiles(threads):this.library.discovered(threadId)).then(items=>({items,available:true}),()=>({items:[],available:false})),this.settings(),onlySaved?[]:this.documents.sessionSources(threads,{background:true}),
   includeOffice?this.options.officeDocuments?.library(new Set([OFFICE_WORKSPACE_ID]),true):[],
   center?this.options.activity?.():undefined,
  ]);
  const saved=office?[...sessionDocs,...office]:sessionDocs;
  const records:ManagedFile[]=saved.map(doc=>({id:`saved:${doc.threadId}:${doc.id}`,key:digest(JSON.stringify([doc.threadId,doc.sourceKey??doc.id])),name:doc.name,threadId:doc.threadId,documentId:doc.id,sourcePath:doc.sourcePath,available:true,type:fileFormat(doc.name),apps:[],updatedAt:doc.updatedAt}));
  const indexed=new Set(saved.map(doc=>JSON.stringify([doc.threadId,doc.sourcePath])));
  for(const file of registered)if(!indexed.has(JSON.stringify([file.threadId,file.path]))){indexed.add(JSON.stringify([file.threadId,file.path]));records.push({id:`session:${file.threadId}:${file.id}`,key:sessionKey(file.threadId,file.id),name:file.name,threadId:file.threadId,sourcePath:file.path,available:file.available,type:fileFormat(file.name),apps:[],updatedAt:file.updatedAt});}
  const knownKeys=new Set(records.map(item=>item.key));
  const references=discovery.items.filter(item=>!indexed.has(JSON.stringify([item.threadId,item.sourcePath])));
  const aliasesByOwner=new Map<string,Awaited<ReturnType<UwDocuments['resolveSources']>>>();
  const savedOwners=new Set(saved.map(doc=>doc.threadId));
  for(const owner of new Set(references.map(item=>item.threadId)))if(savedOwners.has(owner))aliasesByOwner.set(owner,await this.documents.resolveSources(owner,references.filter(item=>item.threadId===owner).map(item=>item.sourcePath),{includeRemoved:true,canonical:true}));
   for(const item of references){
    const alias=aliasesByOwner.get(item.threadId)?.get(item.sourcePath);
    const key=alias?.sourceKey?digest(JSON.stringify([item.threadId,alias.sourceKey])):referenceKey(item.threadId,item.sourcePath);
    if(knownKeys.has(key))continue;knownKeys.add(key);
    records.push({...item,key,type:fileFormat(alias?.name??item.name),apps:[],...(alias?{id:`saved:${alias.threadId}:${alias.id}`,documentId:alias.id,name:alias.name,sourcePath:alias.sourcePath,available:true}: {})});
   }
  // An agent link can become a session attachment and then a saved document.
  // Resolve prior activity only within the same authorized owner.
  const previous=new Map<string,string[]>();
  if(picker&&(activity?.size||settings.collections.length)){
   const byPath=new Map(records.filter(f=>!f.id.startsWith('agent:')).map(f=>[JSON.stringify([f.threadId,f.sourcePath]),f]));
   const keys=new Map<string,string>();
   const alias=(owner:string,path:string,id:string,oldKey:()=>string)=>{
    const current=byPath.get(JSON.stringify([owner,path]));
    if(!current||current.id===id)return;
    if(activity?.has(id))previous.set(current.id,[...(previous.get(current.id)??[]),id]);
    if(settings.collections.length){const key=oldKey();if(key!==current.key)keys.set(key,current.key);}
   };
   for(const file of registered)alias(file.threadId,file.path,`session:${file.threadId}:${file.id}`,()=>sessionKey(file.threadId,file.id));
   for(const file of discovery.items)alias(file.threadId,aliasesByOwner.get(file.threadId)?.get(file.sourcePath)?.sourcePath??file.sourcePath,file.id,()=>referenceKey(file.threadId,file.sourcePath));
   if(query.mspace)for(const {threadId,sourcePath,sourceFileId} of sessionDocs){
    if(sourceFileId)alias(threadId,sourcePath,`session:${threadId}:${sourceFileId}`,()=>sessionKey(threadId,sourceFileId));
    alias(threadId,sourcePath,fileReferenceId(threadId,sourcePath),()=>referenceKey(threadId,sourcePath));
   }
   if(keys.size)projectCollections(settings,keys);
  }
  const manual=new Set(picker?settings.collections.flatMap(c=>c.included):[]);
  for(const item of records){
   const mark=activity?.get(item.id);
   if(activity)item.favorite=!!mark?.favorite;
   if(picker){
    let last=mark?.lastUsed,bookmark=mark;
    for(const id of previous.get(item.id)??[]){
     const earlier=activity?.get(id);
     if(earlier&&(!bookmark||(earlier.bookmarkOrder??1)>(bookmark.bookmarkOrder??1)))bookmark=earlier;
     if(earlier?.lastUsed&&(!last||earlier.lastUsed>last))last=earlier.lastUsed;
    }
    item.favorite=!!bookmark?.favorite;
    if(center==='recent'&&last)item.lastUsed=last;
    // Admitted files are kept even for uncommon extensions. Background
    // changes alone are not a delivery, even if the result is a PDF.
    if(item.id.startsWith('agent:')&&!item.delivered&&!item.favorite&&!manual.has(item.key))item.processFile=true;
   }else if(center==='recent'&&mark?.lastUsed&&mark.lastUsed>(item.updatedAt??''))item.lastUsed=mark.lastUsed;
  }
  const visible=(file:ManagedFile)=>picker!=='normal'||!file.processFile;
  let sessions:FileSession[]|undefined;
  const labels=(query.mspace||center)?this.options.sessionLabels?.():undefined;
  if(query.mspace||center){
   const counts=new Map<string,number>();
   for(const file of records)if(visible(file)&&!isOfficeWorkspace(file.threadId)&&!isLibraryWorkspace(file.threadId))counts.set(file.threadId,(counts.get(file.threadId)??0)+1);
   sessions=Array.from(counts,([id,count])=>({threadId:id,count,...labels?.get(id)}));
  }
  const scoped=records.filter(item=>center?
   (!picker||center!=='recent'||item.lastUsed)&&(center!=='favorites'||item.favorite)&&!isLibraryWorkspace(item.threadId)&&(isOfficeWorkspace(item.threadId)?includeOffice:!officeOnly&&(!query.owner||query.owner===item.threadId)):
   query.mspace?(!query.owner||query.owner===item.threadId):query.scope==='computer'||(query.scope==='project'?project.has(item.threadId):item.threadId===threadId));
  if(this.options.registeredOnly||query.mspace){
   const provenance=new Map(discovery.items.map(item=>[JSON.stringify([item.threadId,item.sourcePath]),item.apps??[]]));
   for(const [owner,aliases] of aliasesByOwner)for(const item of references.filter(item=>item.threadId===owner)){const alias=aliases.get(item.sourcePath);if(alias){const key=JSON.stringify([owner,alias.sourcePath]);provenance.set(key,[...new Set([...(provenance.get(key)??[]),...(item.apps??[])])]);}}
   for(const item of scoped)item.apps=fileApplications(item.sourcePath,item.name,provenance.get(JSON.stringify([item.threadId,item.sourcePath])));
  }else{
   let cursor=0;await Promise.all(Array.from({length:Math.min(8,scoped.length)},async()=>{for(let i=cursor++;i<scoped.length;i=cursor++)scoped[i].apps=await this.apps(scoped[i].sourcePath,scoped[i].name);}));
  }
  const set=settings.collections.find(s=>s.id===query.collection);
  if(query.collection&&!set)throw fail('分类不存在，请刷新文件管理。',404);
  const q=query.q.trim().toLocaleLowerCase();
  const candidates=scoped.filter(item=>(!format||item.type===format)&&(!query.app||item.apps.includes(query.app))&&(!set||collectionMatches(item,set))&&(query.type==='all'||item.type===query.type)&&(!q||item.name.toLocaleLowerCase().includes(q)||!!(center&&labels?.get(item.threadId)?.title?.toLocaleLowerCase().includes(q))));
  const matches=candidates.filter(visible).sort((a,b)=>(center==='recent'?0:Number(!!a.processFile)-Number(!!b.processFile))||(b.lastUsed??b.updatedAt??'').localeCompare(a.lastUsed??a.updatedAt??'')||a.id.localeCompare(b.id));
  const items=matches.slice(query.offset,query.offset+60);
  if(center){
   // Resolve metadata only for the visible page. Never accept client paths for attachment requests.
   let cursor=0;await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
    for(let i=cursor++;i<items.length;i=cursor++){
     const item=items[i];if(!item.available)continue;
     if(!item.documentId&&isMacDownloadsPath(item.sourcePath)){item.metadataDeferred=true;continue;}
     if(item.documentId&&!isOfficeWorkspace(item.threadId))item.inSpace=members?.has(item.documentId);
     try{
      const source=item.documentId?await this.download(undefined,item.id):await this.documents.downloadSource(item.threadId,item.sourcePath);
      item.size=source.size;item.fileVersion=source.expectedFileVersion;
     }catch{item.available=false;}
    }
   }));
  }
  const counted=scoped.filter(visible);
  return {...(picker?{picker,processCount:candidates.length-matches.length}:{}),...(sessions?{sessions}:{}),...(projectOf?{projectOf}:{}),items,total:matches.length,nextOffset:query.offset+60<matches.length?query.offset+60:null,settings,discoveryAvailable:discovery.available,
   apps:FILE_APPS.map(app=>({...app,count:counted.filter(item=>item.apps.includes(app.id)).length})),collections:settings.collections.map(set=>({id:set.id,count:counted.filter(item=>collectionMatches(item,set)).length})),types:FILE_TYPES.map(([id])=>({id,count:counted.filter(item=>id==='all'||item.type===id).length}))};
 }
 /** Reuse this session's original identity, annotations and history. Other
  * owners (including Office) must go through the verified copy path. */
 async enrollLocal(threadId:string,id:string,requestId:string){
  const owner=id.startsWith('agent:')?(await this.library.registeredFile(id))?.threadId:id.split(':')[1];
  if(owner===threadId)return this.library.add(threadId,id,requestId);
 }
 async download(threadId:string|undefined,id:string):Promise<RemoteFileSource>{
  if(threadId)await this.documents.assertThreadAccess(threadId);
  const saved=/^saved:([0-9a-f-]{36}):([0-9a-f-]{36})$/.exec(id);
  if(saved){
   if(!threadId&&isOfficeWorkspace(saved[1])&&this.options.officeDocuments)return this.options.officeDocuments.downloadManagedSource(saved[1],saved[2]);
   return this.documents.downloadManagedSource(saved[1],saved[2]);
  }
  if(/^session:[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(id)){
   const item=(await this.documents.sessionSources(new Set([id.split(':')[1]]),{id:id.split(':')[2]})).find(file=>`session:${file.threadId}:${file.id}`===id);
   if(!item||!item.available)throw fail('原文件暂不可读。',404);
   return this.documents.downloadSource(item.threadId,item.path);
  }
  const item=await this.library.selectedFile(id,threadId);
  if(!item||!item.available)throw fail('原文件暂不可读，请刷新后重试。',404);
  return this.documents.downloadSource(item.threadId,item.sourcePath);
 }
 async open(threadId:string,id:string){
  await this.documents.assertThreadAccess(threadId);const previews=this.previews??=this.documents.createPreviewStore();
  const saved=/^saved:([0-9a-f-]{36}):([0-9a-f-]{36})$/.exec(id);let doc,native:Partial<import('../../shared/uw-documents.js').UwDocument>={};
  if(saved){await this.documents.assertThreadAccess(saved[1]);const current=await this.documents.get(saved[1],saved[2]),file=await this.documents.download(saved[1],saved[2],current.revision);doc=await previews.openBytes(threadId,file.bytes,current.originalKind||current.notabilityFormat?file.name:current.name);if(current.originalKind||current.notabilityFormat)native={name:current.name,...(current.originalKind?{originalKind:current.originalKind,nativeDownloadUrl:current.nativeDownloadUrl}:{}),originalDownloadUrl:current.nativeDownloadUrl??current.originalDownloadUrl};}
  else if(/^session:[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(id)){const item=(await this.documents.sessionSources(new Set([id.split(':')[1]]),{id:id.split(':')[2]})).find(file=>`session:${file.threadId}:${file.id}`===id);if(!item||!item.available)throw fail('原文件暂不可读。',404);doc=await previews.open(threadId,item.path,item.name);}
  else{const item=await this.library.selectedFile(id,threadId);if(!item||!item.available)throw fail('原文件暂不可读，请刷新后重试。',404);doc=await previews.open(threadId,item.sourcePath,item.name);}
  const base=`/api/uw/codex/sessions/${threadId}/documents/previews/${doc.id}`;
  return {...doc,sourcePath:'',downloadUrl:`${base}/download?revision=0`,originalDownloadUrl:`${base}/original/download`,...native};
 }
}
