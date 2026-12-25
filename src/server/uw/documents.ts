import {isMacDownloadsPath} from './mac-downloads.js';
import {documentEnginePending} from '../document-engine.js';
import {observeWorker, type RuntimeObserver} from '../document-runtime.js';
import {LibraryOfficeDocuments} from '../library-office.js';
import type {HostLibrary} from '../host-library.js';
import {wordAssistanceRequestSchema,type WordAssistanceRequest,type WordAssistanceResult} from '../../shared/word-assistance.js';
import {prepareWordAssistance,readWordAssistance,wordAssistanceFolder,type WordReplyReceipt} from './word-assistance.js';
import {markdownImagePath} from '../../shared/markdown-image.js';
import {imageMime} from '../session-images.js';
import {referencedMarkdownImage} from './markdown-image.js';
import sharp from '../image-codec.js';
import {DocumentPreviewCache} from './document-preview-cache.js';
import {describeSourceFile,openSourceFile} from '../remote/source-file.js';
import {SessionFileMigration} from './session-file-migration.js';
import {atomicHistoryJson,historyJson} from './document-history.js';
import {SessionFileStore} from './session-files.js';
import {DocumentAssets} from './document-assets.js';
import {OfficeVersionPreviews} from './office-version-preview.js';
import {orderLegacyDocuments} from './document-history-migration.js';
import {textEditableKind,textPreviewKind,type UwTextContent,type UwTextSave} from '../../shared/uw-documents.js';
import {convertNotability,notabilityKind} from './notability-preview.js';
import {decodeText,encodeText,textSaveSchema,readTextSlice} from './text-content.js';
import {textSavePartSchema} from '../../shared/remote/documents.js';
import {saveTextParts} from './text-save-parts.js';
import {UW_RESULT_PURPOSE,UW_HISTORY_RESULT_PURPOSE,UW_FINAL_HOST_PATH_PREFIX,UW_CLEAN_EDITING_RULE} from '../../shared/uw-document-message.js';
import { constants } from 'node:fs';
import { chmod,copyFile,lstat,mkdir,open,readFile,readdir,realpath,rename,rm,stat,writeFile } from 'node:fs/promises';
import { createHash,randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { basename,dirname,extname,isAbsolute,join,relative,resolve,sep,toNamespacedPath } from 'node:path';
import { z } from 'zod';
import {homedir,platform} from 'node:os';
import {fileSearchFsFlags} from '../file-search-fs-safety.js';
import {OFFICE_WORKSPACE_ID} from '../../shared/office-workspace.js';
import type { UwDocument,UwDocumentInk,UwDocumentComment,UwDocumentEdit,UwDocumentMark,UwDocumentPage,UwDocumentPageSize,UwDocumentSave,UwOfficeSave,UwDocumentDraft } from '../../shared/uw-documents.js';
import type { CodexSendRequest } from '../../shared/codex-sync.js';
import { convertOfficeToPdf,detectOfficeKind } from './office-preview.js';
import { officeContentWorker,officeSaveSchema,readOfficeContent } from './office-content.js';
import {MAX_DOCUMENT_REVISION,type DocumentHistoryScope,type UwDocumentHistory,type UwDocumentRestore,type DocumentVersionCause} from '../../shared/document-history.js';
import {DocumentHistoryStore,type DocumentVersionPayload,type HistorySeed} from './document-history.js';
import {DocumentSourceCommitter,sameSourceIdentity,type DocumentSourceExpectation} from './document-source-commit.js';

type ResolvedSource=UwDocument & {separateSource?:true};

const MAX_BYTES=50*1024*1024;
const uuid=z.string().uuid();
const nativeSaveRequest=z.object({requestId:uuid,revision:z.number().int().min(0).max(MAX_DOCUMENT_REVISION)}).strict();
import {documentSaveSchema,documentSendSchema,documentRestoreSchema,documentApplyResultSchema,inkSchema,textCreateSchema} from '../../shared/remote/documents.js';
export {documentSaveSchema,documentSendSchema} from '../../shared/remote/documents.js';
const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});
const hash=(value:unknown)=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
// Keep canonical paths in records and authorization checks. Windows file tools
// without a long-path manifest need the extended spelling at their boundary.
const toolPath=(path:string)=>process.platform==='win32'&&/^[a-z]:[\\/]/i.test(path)&&path.length>=248?toNamespacedPath(path):path;
function importId(threadId:string,bytes:Buffer,source:string):string {
  const digest=hash([threadId,source,hash(bytes)]);
  return `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
}
function protectedOriginal(record:RecordData){
  return isMacDownloadsPath(record.sourcePath)||!!record.legacySourcePath&&isMacDownloadsPath(record.legacySourcePath);
}
/** Preserve a deleted path's identity, including symlinks in surviving parents. */
export async function recordedPath(path:string):Promise<string> {
  let parent=path;
  while(true){
    try{return resolve(await realpath(parent),relative(parent,path));}catch{
      const next=dirname(parent);if(next===parent)return path;parent=next;
    }
  }
}
function editDescription(edit:UwDocumentEdit):string {
  const content=Array.from((edit.text??'').replace(/\s+/gu,' ').trim());
  const quoted=content.slice(0,120).join('').replace(/[\\[\]`*_<>]/gu,'\\$&')+(content.length>120?'…':'');
  if(edit.type==='text')return `添加文字“${quoted}”`;
  if(edit.type==='replaceText')return content.length?`替换文字为“${quoted}”`:'删除文字';
  if(edit.type==='highlight')return '添加高亮标注';
  return edit.type==='rect'?'添加方框标注':'添加手绘标注';
}
function editSummary(edits:UwDocumentEdit[],kind:'pdf'|'image'):string {
  const pages=[...new Set(edits.map(edit=>edit.page))].sort((a,b)=>a-b);
  const lines=pages.slice(0,12).map(page=>{
    const descriptions=new Map<string,number>();
    for(const edit of edits.filter(edit=>edit.page===page)){
      const text=editDescription(edit);descriptions.set(text,(descriptions.get(text)??0)+1);
    }
    const entries=[...descriptions],summary=entries.slice(0,8).map(([text,count])=>text+(count>1?`（${count}处）`:'')).join('；');
    const remaining=entries.slice(8).reduce((total,[,count])=>total+count,0);
    return (kind==='pdf'?`第 ${page} 页：`:'')+summary+(remaining?`；另 ${remaining} 项修改`:'');
  });
  if(pages.length>12)lines.push(`另 ${pages.length-12} 页有修改`);
  return lines.join('\n');
}
import type {Revision,RecordData,SaveReceipt,ResultLink,ResultLedger} from './document-state.js';
const sourceWarnings={
  missing:'原文件暂不可用，仍可查看已保存的版本。',
  unreadable:'原文件更新暂不能打开，仍保留上次版本。',
  missingOnOpen:'原文件暂不可用，正在显示历史版本。',
  unreadableOnOpen:'无法读取原文件，正在显示历史版本。',
  noSnapshot:'原文件尚未下载，空间中的副本暂不可用。'
};
async function sourceNotDownloaded(path:string){
  if(platform()!=='darwin')return false;
  // getattrlist checks SF_DATALESS without opening the source. A failed probe
  // is inconclusive, so leave ordinary reads and their errors unchanged.
  return (await fileSearchFsFlags(path,new AbortController().signal).catch(()=>undefined))?.dataless===true;
}
function clearSourceWarnings(record:RecordData){
  delete record.sourceNotDownloaded;
  if(record.sourceMissing)record.sourceMissing=false;
  delete record.sourceError;
}
interface Membership {member:boolean;addedAt?:string}
interface ImportOptions {requestId?:string;convertToPages?:boolean;sourceObservation?:string;identity?:string;lineageKey?:string;preserveSeen?:boolean;initialMember?:boolean;transient?:boolean;transientSourceKey?:string}
function resultCommitId(requestId:string,digest:string,occurrence:number){const h=hash([requestId,digest,occurrence]);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;}
const recordSourceKey=(record:RecordData)=>record.lineageKey??(record.sourceFileId?hash(['session-file',record.sourceFileId]):hash([record.threadId,record.sourcePath]));
function stableMarkId(recordId:string,revision:number,index:number):string {
  const digest=hash([recordId,revision,index]);
  return `${digest.slice(0,8)}-${digest.slice(8,12)}-4${digest.slice(13,16)}-8${digest.slice(17,20)}-${digest.slice(20,32)}`;
}
function markForEdit(value:UwDocumentEdit,id:string):UwDocumentMark|undefined {
  if(value.type!=='ink'&&value.type!=='highlight'&&value.type!=='rect')return;
  let bounds=value.rect;
  if(value.type==='ink'&&value.points?.length){
    const xs=value.points.map(point=>point.x),ys=value.points.map(point=>point.y);
    const x=Math.max(0,Math.min(...xs)-.001),y=Math.max(0,Math.min(...ys)-.001);
    bounds={x,y,width:Math.min(1,Math.max(...xs)+.001)-x,height:Math.min(1,Math.max(...ys)+.001)-y};
  }
  return bounds?{id,page:value.page,type:value.type,rect:bounds}:undefined;
}
/** Older manifests keep drawing edits only. Derive stable identities without mutating old files. */
function annotationState(record:RecordData,revision:number):{marks:UwDocumentMark[];comments:UwDocumentComment[]} {
  let marks:UwDocumentMark[]=[],comments:UwDocumentComment[]=[];
  for(const [key,entry] of Object.entries(record.revisions).sort(([a],[b])=>Number(a)-Number(b))){
    if(Number(key)>revision)break;
    if(entry.sourceEdited){marks=[];comments=[];}
    if(entry.marks)marks=entry.marks;
    else marks=[...marks,...entry.edits.flatMap((value,index)=>{const mark=markForEdit(value,value.id??stableMarkId(record.id,Number(key),index));return mark?[mark]:[];})];
    if(entry.comments)comments=entry.comments;
  }
  return {marks,comments};
}
function validateCommentState(marks:UwDocumentMark[],comments:UwDocumentComment[]){
  const available=new Set(marks.map(mark=>mark.id)),assigned=new Set<string>(),identities=new Set<string>();
  if(available.size!==marks.length||marks.length>10000)throw failure(400,'标记编号重复或数量过多，请重新打开文件。');
  for(const comment of comments){
    if(identities.has(comment.id))throw failure(400,'批注编号重复。');
    identities.add(comment.id);
    for(const id of comment.markIds){
      if(!available.has(id))throw failure(400,'批注关联的标记不存在，请重新打开文件。');
      if(assigned.has(id))throw failure(400,'同一处标记只能关联一条批注。');
      assigned.add(id);
    }
  }
}
export interface UwDocumentsOptions {
  onRuntime?:RuntimeObserver;
  directory:string; python?:string; worker?:string;sessionFiles?:SessionFileStore;previewCache?:DocumentPreviewCache;
  soffice?:string;
  assertThread?:(threadId:string)=>Promise<void>;
  resolveCwd?:(threadId:string)=>Promise<string>;
  prepareImages?:(paths:string[])=>Promise<string[]>;
}
/** Files are immutable per revision; an atomic manifest is the commit point. */
export class UwDocuments {
  private directory:string;
  private previewOnly=false;
  private readableTextKind(name:string){return textPreviewKind(name);}
  private python:string;
  private worker:string;
  private locks=new Map<string,Promise<void>>();
  private composites=new Map<string,Promise<string>>();
  private libraryRecords=new Map<string,{stamp:string;bytes:number;record:RecordData}>();
  private previewCache:DocumentPreviewCache;
  private migrations:SessionFileMigration;
  private assets:DocumentAssets;
  private histories:DocumentHistoryStore;
  private officePreviews:OfficeVersionPreviews;
  private sourceCommitter:DocumentSourceCommitter;
  constructor(private options:UwDocumentsOptions){
    this.directory=resolve(options.directory);
    this.python=options.python??resolve('.local/pdf-editor-venv/bin/python');
    this.worker=options.worker??resolve('scripts/uw-document-worker.py');
    this.histories=new DocumentHistoryStore({directory:join(this.directory,'.history')});
    this.officePreviews=new OfficeVersionPreviews({directory:join(this.directory,'.office-previews'),soffice:options.soffice,inspect:path=>this.execute({action:'inspect',input:path})});
    this.previewCache=options.previewCache??new DocumentPreviewCache({directory:join(this.directory,'.preview-cache'),readonlyDirectory:join(this.directory,'.previews'),legacyDirectory:this.directory});
    this.migrations=new SessionFileMigration({documents:this});
    this.assets=new DocumentAssets({directory:this.directory,historyDirectory:this.histories.directory,sourceKey:recordSourceKey,renderComposite:(r,v)=>this.renderedFile(r,v)});
    this.sourceCommitter=new DocumentSourceCommitter({directory:this.histories.directory,history:this.histories,python:this.python,workerPath:this.worker,onRuntime:options.onRuntime});
  }
  createLibraryOfficeStore(library:HostLibrary,changed?:()=>void){
    return new LibraryOfficeDocuments(library,this.python,join(dirname(this.worker),'uw-office-worker.py'),changed,this.options.onRuntime);
  }
  createOfficeStore():UwDocuments{
    return new UwDocuments({...this.options,directory:resolve(this.directory,'../office-documents'),sessionFiles:undefined,previewCache:undefined,
      assertThread:async id=>{if(id!==OFFICE_WORKSPACE_ID)throw failure(404,'此文件不在独立文档空间中。');},resolveCwd:async()=>homedir()});
  }
  async assertThreadAccess(threadId:string):Promise<void>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
  }
  static async locateFile(path:string,cwd?:string){
    if(!path.trim()||path.length>8192||/[\u0000-\u001f\u007f]/u.test(path))throw failure(400,'请输入有效文件地址。');
    if(!isAbsolute(path)&&!cwd)throw failure(404,'会话没有提供文件的父目录。');
    const absolute=isAbsolute(path)?path:resolve(cwd!,path);
    const canonical=await realpath(absolute).catch(()=>{throw failure(404,'本机未找到该文件。');});
    const info=await stat(canonical).catch(()=>{throw failure(404,'本机未找到该文件。');});
    if(!info.isFile())throw failure(400,'该路径不是普通文件。');
    return canonical;
  }
  async fileLocation(threadId:string,path:string){
    await this.assertThreadAccess(threadId);
    return UwDocuments.locateFile(path,isAbsolute(path)?undefined:await this.options.resolveCwd?.(threadId)??process.cwd());
  }
  async savedFileLocation(threadId:string,id:string){
    const record=await this.record(threadId,id);
    return record.sourcePath;
  }
  async downloadSource(threadId:string,path:string){
    return describeSourceFile(await this.fileLocation(threadId,path));
  }
  /** Read native/background bytes directly, even when a disposable Office view cannot render. */
  async downloadManagedSource(threadId:string,id:string){
    await this.assertThreadAccess(threadId);const record=await this.record(threadId,id),revision=await this.currentRevision(record);
    let path:string;
    if(record.notabilityFormat&&record.originalFile){if(basename(record.originalFile)!==record.originalFile)throw failure(404,'文件记录无效。');path=join(this.folder(id),record.originalFile);}
    else{
      const scope=this.scope(record),history=await this.histories.read(scope),version=history?.versions.find(value=>value.documentId===id&&value.revision===revision);
      if(history&&!version)throw failure(410,'此版本已淘汰。');
      // readHistoryPayload/get intentionally prepare Office views; downloading never does.
      const payload=version?await this.histories.readPayload(scope,version.versionId):undefined;
      path=payload?(payload.nativePath??payload.backgroundPath):record.originalKind?this.nativeFile(record,revision):this.file(record,revision);
    }
    return {...await describeSourceFile(path),name:record.name};
  }
  /** Preview snapshots have no collection, editing or delivery API. */
  createPreviewStore(){
    const store=new UwDocuments({...this.options,directory:join(this.directory,'.previews'),prepareImages:undefined,previewCache:this.previewCache});
    store.previewOnly=true;
    const run=async<T>(threadId:string,work:()=>Promise<T>,id?:string):Promise<T>=>{
      if(id)await store.assertThreadAccess(threadId);
      await mkdir(store.directory,{recursive:true,mode:0o700});
      if(!(await lstat(store.directory)).isDirectory())throw failure(503,'文件预览缓存暂不可用。');
      await chmod(store.directory,0o700);
      // The lease protects against collection. Keep expensive new conversions
      // serialized, without blocking reads of already published snapshots.
      const release=await this.previewCache.holdReadonly();
      try{
        const value=await store.exclusive(id?'read:'+id:'preview-import',work);
        const documentId=id??(value&&typeof value==='object'&&'id' in value?String(value.id):undefined);
        if(documentId&&uuid.safeParse(documentId).success)await this.previewCache.trackSnapshot(store.folder(documentId));
        return value;
      }finally{release();}
    };
    return {
      open:(threadId:string,path:string,name?:string)=>run(threadId,()=>store.open(threadId,path,name,{convertToPages:true})),
      openBytes:(threadId:string,bytes:Buffer,name:string)=>run(threadId,()=>store.openBytes(threadId,bytes,name,{convertToPages:true})),
      get:(threadId:string,id:string)=>run(threadId,()=>store.get(threadId,id,0),id),
      markdownImage:(threadId:string,id:string,revision:number,ref:string,room:boolean)=>run(threadId,()=>store.markdownImage(threadId,id,revision,ref,room),id),
      textContent:(threadId:string,id:string,offset=0)=>run(threadId,()=>store.textContent(threadId,id,0,offset),id),
      pageSizes:(threadId:string,id:string)=>run(threadId,()=>store.pageSizes(threadId,id,0),id),
      page:(threadId:string,id:string,page:number)=>run(threadId,()=>store.page(threadId,id,page,0),id),
      png:(threadId:string,id:string,page:number,quality:'preview'|'original'|'thumbnail'|'compact'='preview')=>run(threadId,()=>store.png(threadId,id,page,0,false,quality),id),
      download:(threadId:string,id:string)=>run(threadId,()=>store.download(threadId,id,0),id),
      downloadOriginal:(threadId:string,id:string)=>run(threadId,()=>store.downloadOriginal(threadId,id),id),
    };
  }
  async collectPreviewCache(){return this.previewCache.collect();}
  async close(){if(!this.options.previewCache)await this.previewCache.close();}
  private async execute<T>(request:Record<string,unknown>):Promise<T>{
    if(documentEnginePending(this.python))throw failure(503,'文档组件正在自动准备，请稍后重新打开预览。');
    return new Promise((resolveResult,reject)=>{
      // stdout carries one JSON response. MuPDF diagnostics belong to stderr.
      const unavailable=()=>failure(503,'文档编辑组件暂不可用。请在主机上打开「功能状态」，点击「重新检测」。');
      let child;
      try{
        child=spawn(this.python,[this.worker],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYMUPDF_MESSAGE:'fd:2',PYTHONNOUSERSITE:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
      }catch{
        this.options.onRuntime?.('documents',false);
        return reject(unavailable());
      }
      observeWorker(child,'documents',this.options.onRuntime,'response');
      const chunks:Buffer[]=[];let size=0,settled=false;
      const finish=(error?:Error,value?:T)=>{if(settled)return;settled=true;clearTimeout(timer);if(!error)this.options.onRuntime?.('documents',true);error?reject(error):resolveResult(value!);};
      const timer=setTimeout(()=>{child.kill('SIGKILL');finish(failure(503,'文件处理超时，请减少编辑内容。'));},45000);
      child.on('error',()=>finish(unavailable()));
      child.stdout.on('data',(part:Buffer)=>{size+=part.length;if(size>2_000_000){child.kill('SIGKILL');finish(failure(413,'页面内容过多。'));}else chunks.push(part);});
      child.stderr.on('data',()=>{});
      child.stdin.on('error',()=>{});
      child.on('close',code=>{
        if(settled)return;
        // Exit 78 means the worker could not import its runtime before reading the document.
        if(code===78)return finish(unavailable());
        try{
          const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if(!result.ok)finish(failure(result.status??422,result.error??'文档处理失败。'));
          else finish(undefined,result.result as T);
        }catch{finish(failure(422,'文档处理失败，请检查文件格式。'));}
      });
      child.stdin.end(JSON.stringify({...request,...(typeof request.input==='string'?{input:toolPath(request.input)}:{}),...(typeof request.output==='string'?{output:toolPath(request.output)}:{})}));
    });
  }
  private async exclusive<T>(id:string,run:()=>Promise<T>):Promise<T>{
    const previous=this.locks.get(id)??Promise.resolve();let release!:()=>void;
    const current=new Promise<void>(resolveLock=>{release=resolveLock;});
    this.locks.set(id,current);await previous;
    const lockPath=join(this.directory,`.${id}.lock`);let file;
    try{
      await mkdir(this.directory,{recursive:true,mode:0o700});
      for(let attempt=0;attempt<2;attempt++){
        try{file=await open(lockPath,'wx',0o600);break;}catch(e){
          if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
          let dead=false;try{const pid=Number(await readFile(lockPath,'utf8'));if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(error){dead=(error as NodeJS.ErrnoException).code==='ESRCH';}}}catch{}
          if(!dead)throw failure(409,'此文件正在处理，请稍后重试。');
          await rm(lockPath,{force:true});
        }
      }
      if(!file)throw failure(409,'此文件正在处理，请稍后重试。');
      await file.writeFile(String(process.pid));return await run();
    }finally{if(file){await file.close();await rm(lockPath,{force:true});}release();if(this.locks.get(id)===current)this.locks.delete(id);}
  }
  private folder(id:string){return join(this.directory,uuid.parse(id));}
  private async record(threadId:string,id:string):Promise<RecordData>{
    uuid.parse(threadId);uuid.parse(id);
    if(this.previewOnly){try{const folder=await lstat(this.folder(id)),manifest=await lstat(join(this.folder(id),'manifest.json'));if(!folder.isDirectory()||!manifest.isFile())throw failure(503,'文件预览缓存暂不可用。');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;throw failure(404,'文件预览暂不可用。');}}
    let value:RecordData;try{value=JSON.parse(await readFile(join(this.folder(id),'manifest.json'),'utf8'));}catch{throw failure(404,'文件不存在或尚未保存。');}
    if(value.version!==1||value.id!==id||value.threadId!==threadId)throw failure(404,'此会话中没有该文件。');
    return value;
  }
  private async persist(record:RecordData){
    const path=join(this.folder(record.id),'manifest.json'),temporary=path+'.'+randomUUID()+'.tmp';
    const handle=await open(temporary,'wx',0o600);
    try{await handle.writeFile(JSON.stringify(record));await handle.sync();}finally{await handle.close();}
    await rename(temporary,path);
    this.libraryRecords.delete(record.id);
  }
  private descriptor(record:RecordData,revision=record.revision,includeAnnotations=true):UwDocument{
    this.file(record,revision);
    return {inkVersion:1,...(record.kind!=='file'?{documentFormat:'ink-v1' as const,...(includeAnnotations&&!record.revisions[String(revision)].inkFile?{ink:{version:1 as const,objects:[]}}:{})}:{}),...(record.sourceFileId?{sourceFileId:record.sourceFileId}:{}),id:record.id,threadId:record.threadId,name:record.name,kind:record.kind,pageCount:record.revisions[String(revision)].pageCount??record.pageCount,revision,sourcePath:record.sourcePath,downloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/download?revision=${revision}`,
      ...(record.notabilityFormat?{notabilityFormat:record.notabilityFormat,notabilityWarnings:record.notabilityWarnings,originalDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/original/download`}:{}),
      ...(record.kind==='file'&&this.readableTextKind(record.name)?{textKind:this.readableTextKind(record.name),textEditing:!this.previewOnly&&!!textEditableKind(record.name),originalDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/original/download`}:{}),
      backgroundRevision:this.backgroundRevision(record,revision),updatedAt:record.updatedAt,sourceKey:recordSourceKey(record),sourceMissing:record.sourceMissing??false,sourceNotDownloaded:record.sourceNotDownloaded,...(record.sourceError?{sourceError:record.sourceError}:{}),
      ...(record.originalKind?{originalKind:record.originalKind,nativeEditing:record.originalKind==='docx',visualEditing:record.originalKind==='docx',originalDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/original/download`,nativeDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/native/download?revision=${revision}`}:{ }),
      ...(!this.previewOnly&&record.kind==='pdf'?{focusPageSupported:true as const}:{}),
      ...(!this.previewOnly?{historyCapability:{limit:5 as const,writeSource:this.canWriteSource(record)}}:{}),
      ...(includeAnnotations?annotationState(record,revision):{}),
    };
  }
  private backgroundRevision(record:RecordData,revision:number):number{
    const file=record.revisions[String(revision)].file;
    return Math.min(...Object.entries(record.revisions).filter(([key,entry])=>Number(key)<=revision&&entry.file===file).map(([key])=>Number(key)));
  }
  private file(record:RecordData,revision:number){
    return this.assets.backgroundPath(record,revision);
  }
  private scope(record:RecordData):DocumentHistoryScope{return {threadId:record.threadId,sourceKey:recordSourceKey(record)};}
  private canWriteSource(record:RecordData){
    const local=relative(this.directory,record.sourcePath);
    return (record.kind!=='file'||!!record.sourceFileId)&&(!record.originalKind||!!record.sourceFileId)&&!record.notabilityFormat&&record.sourceExternal!==false&&isAbsolute(record.sourcePath)&&local!==''&&(local.startsWith('..')||isAbsolute(local));
  }
  private async captureRecord(record:RecordData,revision:number):Promise<DocumentVersionPayload>{
    return {...(record.sourceObservation?{observationId:record.sourceObservation}:{}),document:{...this.descriptor(record,revision),...(record.kind!=='file'?{ink:await this.inkState(record,revision)}:{})},backgroundPath:await this.assets.background(record,revision),compositePath:await this.assets.composite(record,revision),...(record.originalKind?{nativePath:this.nativeFile(record,revision)}:{})};
  }
  private async captureHistoryPayload(threadId:string,id:string,revision:number){return this.captureRecord(await this.record(threadId,id),revision);}
  private async ensureHistory(record:RecordData):Promise<UwDocumentHistory>{
    const scope=this.scope(record),prior=await this.histories.read(scope);if(prior)return prior;
    const records=orderLegacyDocuments((await this.records(record.threadId)).filter(r=>recordSourceKey(r)===scope.sourceKey),await this.resultLedger(record.threadId,scope.sourceKey));
    const ordered=records.flatMap(r=>Object.keys(r.revisions).map(Number).sort((a,b)=>a-b).map(revision=>({record:r,revision})));
    const seeds:HistorySeed[]=[];
    for(let n=Math.max(0,ordered.length-5);n<ordered.length;n++){const item=ordered[n];seeds.push({payload:await this.captureRecord(item.record,item.revision),createdAt:item.record.updatedAt,cause:n===0?'original':item.record.lineageKey?'codex':'manual',legacyOrder:n});}
    const history=await this.histories.migrate(scope,seeds);
    if(record.storageVersion===2){const head=history.versions[0],entry=record.revisions[String(head.revision)];entry.historyAsset=head.versionId;entry.sessionSource=undefined;if(entry.nativeSource){entry.nativeSource=undefined;entry.officePreviewKey=undefined;}record.historyVersionId=head.versionId;await this.persist(record);}
    await this.pruneComposites(record);return history;
  }
  async history(threadId:string,id:string):Promise<UwDocumentHistory>{
    await this.upgradeSessionSource(threadId,id,true);
    await this.assertThreadAccess(threadId);await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id);
    try{await this.sourceCommitter.recover(this.scope(record));}catch(error){if((error as {status?:number}).status!==409)throw error;}
    return this.ensureHistory(record);
  }
  async discardPending(threadId:string,id:string,transactionId:string){await this.assertThreadAccess(threadId);await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id);await this.sourceCommitter.discardConflict(this.scope(record),uuid.parse(transactionId));}
  async historyDocument(threadId:string,id:string,versionId:string):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    await this.assertThreadAccess(threadId);await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id);await this.ensureHistory(record);
    return this.historyDto(record,versionId);
  }
  /** Recover Office views without rewriting the original version payload or source. */
  private async readHistoryPayload(record:RecordData,versionId:string):Promise<DocumentVersionPayload>{
    const payload=await this.histories.readPayload(this.scope(record),versionId);
    if(!record.originalKind||payload.document.kind!=='file'||payload.nativePath)return payload;
    const preview=await this.officePreviews.read(await readFile(payload.backgroundPath),record.name);
    if(!preview)throw failure(415,'Office 原文件格式无效。');
    return {...payload,nativePath:payload.backgroundPath,backgroundPath:preview.path,compositePath:preview.path,document:{...payload.document,kind:'pdf',originalKind:preview.kind,nativeEditing:preview.kind==='docx',visualEditing:preview.kind==='docx',pageCount:preview.pageCount,documentFormat:'ink-v1',ink:payload.document.ink??{version:1,objects:[]},originalDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/original/download`,nativeDownloadUrl:`/api/uw/codex/sessions/${record.threadId}/documents/${record.id}/native/download?revision=${payload.document.revision}`}};
  }
  private async prepareSessionOffice(record:RecordData){
    if(this.previewOnly||!record.sourceFileId&&!/\.(doc|ppt)$/i.test(record.name)||record.kind!=='file'||record.originalKind||!/\.(doc|docx|ppt|pptx|xlsx)$/i.test(record.name)||!await this.isMember(record.threadId,recordSourceKey(record)))return;
    const history=await this.histories.read(this.scope(record)),head=history?.versions[0];
    if(head&&head.documentId!==record.id)return;
    const payload=head?await this.histories.readPayload(this.scope(record),head.versionId):undefined;
    const bytes=payload?await readFile(payload.backgroundPath):await readFile(this.file(record,record.revision));
    let preview;
    try{preview=await this.officePreviews.read(bytes,record.name);}
    catch(error){
      // An unavailable renderer must not strand a successfully enrolled native file.
      if([415,422,503].includes((error as {status?:number}).status??0))return;
      throw error;
    }
    if(!preview)return;
    record.originalKind=preview.kind;record.kind='pdf';record.pageCount=preview.pageCount;
    const revision=head?.revision??record.revision,entry=record.revisions[String(revision)];
    entry.officePreviewKey=preview.key;entry.pageCount=preview.pageCount;
    if(head){entry.historyAsset=head.versionId;entry.nativeHistoryBackground=true;}
    else if(record.sourceFileId){entry.sessionSource=undefined;entry.nativeSource=true;}else{entry.nativeFile=entry.file;}
    await this.persist(record);
  }
  private async historyDto(record:RecordData,versionId:string):Promise<UwDocument>{
    const payload=await this.readHistoryPayload(record,versionId);
    const pending=await this.sourceCommitter.pending(this.scope(record));
    const ledger=await this.resultLedger(record.threadId,recordSourceKey(record)),candidate=ledger?.links.filter(v=>v.candidateId&&v.conflict&&(v.order??0)>=ledger.acceptedOrder).sort((a,b)=>(b.order??0)-(a.order??0))[0];
    return {...payload.document,...(payload.document.kind==='file'&&textPreviewKind(payload.document.name)?{textKind:textPreviewKind(payload.document.name),textEditing:!this.previewOnly&&!!textEditableKind(payload.document.name)}:{}),...(record.sourceFileId?{sourceFileId:record.sourceFileId,sourcePath:record.sourcePath,sourceKey:recordSourceKey(record)}:{}),sourceError:record.sourceError,sourceMissing:record.sourceMissing??false,sourceNotDownloaded:record.sourceNotDownloaded,historyCapability:{limit:5,writeSource:this.canWriteSource(record)},historyVersionId:versionId,...(pending?{sourceCommitState:pending.state,pendingCommitId:pending.transactionId}:{}),...(candidate?.requestId?{pendingResult:{requestId:candidate.requestId,documentId:candidate.candidateId!,message:candidate.conflict!}}:{})};
  }
  private async historyAsset(record:RecordData,revision:number,background=false,native=false):Promise<string|undefined>{
    if(this.previewOnly)return;
    const scope=this.scope(record),history=await this.histories.read(scope);if(!history)return;
    const exact=history.versions.find(v=>v.documentId===record.id&&v.revision===revision);
    if(exact){const payload=await this.readHistoryPayload(record,exact.versionId);return native?payload.nativePath:background?payload.backgroundPath:payload.compositePath;}
    if(background)for(const version of history.versions.filter(v=>v.documentId===record.id)){
      const payload=await this.readHistoryPayload(record,version.versionId);if(payload.document.backgroundRevision===revision)return payload.backgroundPath;
    }
    throw failure(410,'此版本已淘汰。');
  }
  private async currentRevision(record:RecordData){const h=await this.histories.read(this.scope(record)),head=h?.versions[0];return head?.documentId===record.id?head.revision:record.revision;}
  private async hydrateHistory(record:RecordData){
    const h=await this.histories.read(this.scope(record));if(!h)return;
    const head=h.versions[0];if(head.documentId!==record.id)throw failure(409,'文件已有新来源版本，请重新打开后编辑。');
    if(record.historyVersionId===head.versionId&&record.revision===head.revision)return;
    const payload=await this.readHistoryPayload(record,head.versionId),doc=payload.document;record.sourceObservation=payload.observationId;
    const base=`history-${head.versionId}-background`,inkName=`history-${head.versionId}-ink.json`,nativeName=payload.nativePath?`history-${head.versionId}-native.${record.originalKind}`:undefined;
    if(record.storageVersion!==2)await copyFile(payload.backgroundPath,join(this.folder(record.id),base));
    if(doc.ink)await writeFile(join(this.folder(record.id),inkName),JSON.stringify(doc.ink),{mode:0o600});
    if(nativeName&&record.storageVersion!==2)await copyFile(payload.nativePath!,join(this.folder(record.id),nativeName));
    const legacyOffice=!!record.originalKind&&payload.nativePath===join(this.histories.folder(this.scope(record)),head.versionId,'background');
    const officeView=legacyOffice?{officePreviewKey:basename(dirname(payload.backgroundPath)),nativeHistoryBackground:true}:{};
    const bg=doc.backgroundRevision??head.revision;
    record.revisions[String(head.revision)]={file:base,...(record.storageVersion===2?{historyAsset:head.versionId,...officeView}:{}),edits:[],pageCount:doc.pageCount,marks:doc.marks??[],comments:doc.comments??[],...(doc.ink?{inkFile:inkName}:{}),...(nativeName?{nativeFile:nativeName}:{})};
    if(bg!==head.revision)record.revisions[String(bg)]={file:base,...(record.storageVersion===2?{historyAsset:head.versionId,...officeView}:{}),edits:[],pageCount:doc.pageCount};
    record.revision=head.revision;record.pageCount=doc.pageCount;record.updatedAt=doc.updatedAt??head.createdAt;record.historyVersionId=head.versionId;
    const source=await this.sourceCommitter.currentSource(this.scope(record));
    if(source&&(!record.sourceFileId||source.canonicalPath===record.sourcePath)&&head.cause!=='external'&&record.sourceExternal!==false&&!record.originalKind&&!record.notabilityFormat){record.sourcePath=source.canonicalPath;record.sourceDigest=source.digest;record.sourceIdentity=source;}
  }
  private async sourceExpectation(record:RecordData):Promise<DocumentSourceExpectation>{
    if(!this.canWriteSource(record))throw failure(415,'此文件没有可直接覆盖的主机图片或 PDF 来源。');
    if(record.linkedProjectOriginal){
      const allowed=record.sourceFileId&&await this.options.sessionFiles?.linkedProjectPath(record.threadId,record.sourceFileId,record.legacySourcePath);
      if(allowed!==record.sourcePath)throw failure(403,'当前会话已无法写入原文件。');
    }
    const stored=await this.sourceCommitter.currentSource(this.scope(record)),prior=record.sourceFileId&&stored?.canonicalPath!==record.sourcePath?undefined:stored,actual=await this.sourceCommitter.inspectSource(prior?.canonicalPath??record.sourcePath,{kind:record.originalKind?'file':record.kind});
    const history=await this.histories.read(this.scope(record));
    const expected=history?.versions[0].cause==='external'?record.sourceDigest:prior?.digest??record.sourceDigest??hash(await readFile(this.file(record,0)));
    const identity=history?.versions[0].cause==='external'?record.sourceIdentity:prior??record.sourceIdentity;
    if(actual.digest!==expected||identity&&!sameSourceIdentity(actual,identity))throw failure(409,'主机上的原文件已有变化，未覆盖。请先核对新内容。');return actual;
  }
  private async publishRecord(record:RecordData,input:{requestId:string;fingerprint:string;expectedVersionId:string;cause:DocumentVersionCause;writeSource?:boolean;restoredFrom?:string}){
    try{
    const payload=await this.captureRecord(record,record.revision);if(input.writeSource)payload.document.sourceCommitState='saved';
    const source=input.writeSource?await this.sourceExpectation(record):undefined;
    const prepared=await this.histories.prepare(this.scope(record),{...input,payload});
    const history=await this.sourceCommitter.commit({prepared,source});
    await this.hydrateHistory(record);if(record.saves[input.requestId])record.saves[input.requestId].revision=history.versions[0].revision;
    const sourceState=await this.sourceCommitter.currentSource(this.scope(record));if(sourceState&&input.cause!=='external'&&record.sourceExternal!==false)record.sourceDigest=sourceState.digest;
    await this.pruneWorking(record,history);await this.pruneComposites(record);await this.pruneDetachedWorking(record);await this.persist(record);return this.historyDto(record,history.currentVersionId);
    }catch(error){await this.cleanFailedWorking(record).catch(()=>{});throw error;}
  }
  private async cleanFailedWorking(record:RecordData){
    const saved=await this.record(record.threadId,record.id),used=new Set(Object.values(saved.revisions).flatMap(v=>[v.file,v.inkFile,v.nativeFile]));if(saved.originalFile)used.add(saved.originalFile);
    const held=Object.values(saved.dispatches).map(v=>v.request.text).join('\n');
    for(const [revision,entry] of Object.entries(record.revisions))for(const file of [entry.file,entry.inkFile,entry.nativeFile,...(!saved.revisions[revision]?[`composite-${revision}.${record.kind==='pdf'?'pdf':'png'}`]:[])])if(file&&basename(file)===file&&!used.has(file)&&!held.includes(join(this.folder(record.id),file)))await rm(join(this.folder(record.id),file),{force:true});
  }
  private async pruneDetachedWorking(record:RecordData){
    const scope=this.scope(record),history=await this.histories.read(scope);if(!history)return;const retained=new Set(history.versions.map(v=>v.documentId));
    for(const old of await this.records(record.threadId))if(recordSourceKey(old)===scope.sourceKey&&!retained.has(old.id)&&old.id!==record.id)await this.exclusive(old.id,async()=>{
      const current=await this.record(record.threadId,old.id),held=Object.values(current.dispatches).map(v=>v.request.text).join('\n');
      for(const name of await readdir(this.folder(old.id))){if(name==='manifest.json'||name===current.originalFile||Object.keys(current.dispatches).some(id=>name.startsWith(`dispatch-${id}-`)||name.startsWith(`dispatch-${id}.`)))continue;const path=join(this.folder(old.id),name);if(!held.includes(path)&&(await lstat(path)).isFile())await rm(path,{force:true});}
    });
  }
  private async pruneComposites(record:RecordData){
    const held=Object.values(record.dispatches).map(v=>v.request.text).join('\n');
    for(const name of await readdir(this.folder(record.id)))if(/^composite-\d+\.(png|pdf)$/.test(name)&&!held.includes(join(this.folder(record.id),name)))await rm(join(this.folder(record.id),name),{force:true});
  }
  private async pruneWorking(record:RecordData,history:UwDocumentHistory){
    const keep=new Set<number>([record.revision]);
    for(const version of history.versions.filter(v=>v.documentId===record.id)){
      keep.add(version.revision);const payload=await this.readHistoryPayload(record,version.versionId);keep.add(payload.document.backgroundRevision??version.revision);
    }
    const obsolete:string[]=[];
    for(const [key,entry] of Object.entries(record.revisions))if(!keep.has(Number(key))){obsolete.push(entry.file,...(entry.inkFile?[entry.inkFile]:[]),...(entry.nativeFile?[entry.nativeFile]:[]),`composite-${key}.${record.kind==='pdf'?'pdf':'png'}`);delete record.revisions[key];}
    const used=new Set(Object.values(record.revisions).flatMap(v=>[v.file,v.inkFile,v.nativeFile]).filter(Boolean));if(record.originalFile)used.add(record.originalFile);
    for(const file of obsolete)if(basename(file)===file&&!used.has(file)){
      const path=join(this.folder(record.id),file),held=Object.values(record.dispatches).some(v=>v.request.text.includes(path));if(!held)await rm(path,{force:true});
    }
    for(const key of Object.keys(record.saves).slice(0,-256))delete record.saves[key];
  }
  async restore(threadId:string,id:string,input:UwDocumentRestore):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    await this.assertThreadAccess(threadId);const request=documentRestoreSchema.parse(input);
    return this.exclusive(id,async()=>{
      await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id),scope=this.scope(record);await this.sourceCommitter.recover(scope);const history=await this.ensureHistory(record),fingerprint=hash({restore:request});
      const prior=await this.histories.request(scope,request.requestId,fingerprint);if(prior)return this.historyDto(record,prior.versionId);
      if(history.currentVersionId!==request.expectedVersionId)throw failure(409,'文件已有新版本，请重新核对。');await this.hydrateHistory(record);
      const target=await this.readHistoryPayload(record,request.targetVersionId),revision=record.revision+1;
      if(revision>MAX_DOCUMENT_REVISION)throw failure(409,'版本序号已达到上限。');
      const file=`restore-${request.requestId}.background`,inkFile=`restore-${request.requestId}.json`,native=target.nativePath?`restore-${request.requestId}.${record.originalKind}`:undefined;
      await copyFile(target.backgroundPath,join(this.folder(id),file));if(target.document.ink)await writeFile(join(this.folder(id),inkFile),JSON.stringify(target.document.ink),{mode:0o600});if(native)await copyFile(target.nativePath!,join(this.folder(id),native));
      record.revision=revision;record.pageCount=target.document.pageCount;record.updatedAt=new Date().toISOString();record.historyVersionId=undefined;
      record.revisions[String(revision)]={file,edits:[],sourceEdited:true,pageCount:record.pageCount,marks:target.document.marks??[],comments:target.document.comments??[],...(target.document.ink?{inkFile}:{}),...(native?{nativeFile:native}:{})};
      record.saves[request.requestId]={hash:fingerprint,revision};
      return this.publishRecord(record,{requestId:request.requestId,fingerprint,expectedVersionId:request.expectedVersionId,cause:'restore',writeSource:request.writeSource,restoredFrom:request.targetVersionId});
    });
  }
  private async hasSourceSnapshot(record:RecordData){
    try{
      const scope=this.scope(record),head=(await this.histories.read(scope))?.versions[0];
      if(head?head.documentId!==record.id:record.storageVersion===2)return false;
      const payload=head?await this.histories.storedPayload(scope,head.versionId):undefined;
      const paths=payload?[payload.backgroundPath,payload.compositePath,payload.nativePath]:[this.file(record,record.revision)];
      for(const path of paths)if(path&&(path===record.sourcePath||!(await lstat(path)).isFile()))return false;
      return true;
    }catch{return false;}
  }
  /** Called with the record locked. Never create a version from placeholder bytes. */
  private async retainSourceSnapshot(record:RecordData){
    const before=JSON.stringify(record);
    record.sourceMissing=false;
    if(await this.hasSourceSnapshot(record)){
      record.sourceNotDownloaded=true;
      if(record.sourceError&&Object.values(sourceWarnings).includes(record.sourceError))delete record.sourceError;
    }else{
      delete record.sourceNotDownloaded;
      record.sourceError=sourceWarnings.noSnapshot;
    }
    if(JSON.stringify(record)!==before)await this.persist(record);
  }
  private async canonicalSourcePath(threadId:string,path:string){
    if(!path.trim()||path.length>8192||path.includes('\0'))throw failure(400,'请输入有效文件地址。');
    const absolute=isAbsolute(path)?path:resolve(await this.options.resolveCwd?.(threadId)??process.cwd(),path);
    return realpath(absolute).catch(()=>{throw failure(404,'本机未找到该文件。');});
  }
  private async sourceBytes(threadId:string,path:string){
    return this.readCanonicalSource(await this.canonicalSourcePath(threadId,path));
  }
  private async readCanonicalSource(canonical:string){
    const handle=await open(canonical,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const info=await handle.stat();if(!info.isFile()||info.size<1&&!this.readableTextKind(canonical)||info.size>MAX_BYTES&&!this.readableTextKind(canonical))throw failure(413,'仅支持不超过 50 MB 的文件。');
      const bytes=Buffer.alloc(info.size+1);let offset=0;
      while(offset<bytes.length){const read=await handle.read(bytes,offset,bytes.length-offset,offset);if(!read.bytesRead)break;offset+=read.bytesRead;}
      if(offset!==info.size)throw failure(409,'文件读取时发生改变，请重新打开。');
      const after=await handle.stat();if(after.dev!==info.dev||after.ino!==info.ino||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw failure(409,'文件读取时发生改变，请重新打开。');
      return {canonical,bytes:bytes.subarray(0,offset)};
    }finally{await handle.close();}
  }
  private async upgradeSessionSource(threadId:string,id:string,readonly=false){
    if(!this.options.sessionFiles||this.previewOnly)return;const record=await this.record(threadId,id);await this.assertMember(record);if(!record.sourceFileId)try{await this.migrations.ensure(threadId,id);}catch(error){if(!readonly||(error as {status?:number}).status!==409||!await this.sourceCommitter.pending(this.scope(record)))throw error;}
    if(!readonly)await this.syncProjectOriginal(threadId,id,{onlyRebind:true});
  }
  /** Resolve only the document being opened. A versioned URL always reads its immutable history. */
  async openCurrent(threadId:string,id:string):Promise<UwDocument>{
    const record=await this.record(threadId,id);
    if(this.options.sessionFiles&&!this.previewOnly&&await this.isMember(threadId,recordSourceKey(record))){
      try{await this.upgradeSessionSource(threadId,id,true);await this.syncProjectOriginal(threadId,id);}
      catch(error){
        if(!['ENOENT','EACCES','EPERM'].includes((error as NodeJS.ErrnoException).code??''))throw error;
        await this.exclusive(id,async()=>{
          const current=await this.record(threadId,id);
          current.sourceMissing=(error as NodeJS.ErrnoException).code==='ENOENT';
          delete current.sourceNotDownloaded;
          current.sourceError=current.sourceMissing?sourceWarnings.missingOnOpen:sourceWarnings.unreadableOnOpen;
          await this.persist(current);
        });
      }
    }
    return this.get(threadId,id);
  }
  private async syncProjectOriginal(threadId:string,id:string,{onlyRebind=false,background=false}={}):Promise<boolean>{
    const files=this.options.sessionFiles;if(!files)return false;
    return this.exclusive(id,async()=>{
      const record=await this.record(threadId,id);
      if(!record.sourceFileId||record.notabilityFormat)return false;
      const path=await files.linkedProjectPath(threadId,record.sourceFileId,record.legacySourcePath,background);
      if(!path){
        if(record.linkedProjectOriginal)throw failure(403,'当前会话已无法访问原文件。');
        return false;
      }
      if(onlyRebind&&record.linkedProjectOriginal&&record.sourcePath===path)return true;
      if(await realpath(path)!==path)throw failure(409,'原文件的位置已改变，请重新确认来源。');
      if(!onlyRebind&&await sourceNotDownloaded(path)){await this.retainSourceSnapshot(record);return true;}
      const scope=this.scope(record);
      await this.sourceCommitter.recover(scope);
      const history=await this.ensureHistory(record);
      if(history.versions[0].documentId!==id)return false;
      await this.hydrateHistory(record);
      const identity=await this.sourceCommitter.inspectSource(path,{kind:record.originalKind?'file':record.kind});
      if(identity.canonicalPath!==path)throw failure(409,'原文件的位置已改变，请重新确认来源。');
      const wasLinked=record.linkedProjectOriginal,oldPath=record.sourcePath,previous=record.sourceIdentity;
      const receipt=await this.sourceCommitter.currentSource(scope);
      const expected=history.versions[0].cause==='external'?record.sourceDigest:receipt?.digest??record.sourceDigest;
      record.sourcePath=path;record.linkedProjectOriginal=true;
      if(expected!==identity.digest){
        const fresh=await this.sourceBytes(threadId,path);
        if(fresh.canonical!==path||hash(fresh.bytes)!==identity.digest)throw failure(409,'原文件正在更新，请重新打开。');
        await this.observeMappedSource(record,fresh.bytes,identity,history.currentVersionId);
      }else if(!wasLinked||oldPath!==path||!previous||!sameSourceIdentity(identity,previous)||previous.mode!==identity.mode||record.sourceMissing||record.sourceError||record.sourceNotDownloaded){
        record.sourceDigest=identity.digest;record.sourceIdentity=identity;clearSourceWarnings(record);
        await atomicHistoryJson(join(this.histories.folder(scope),'source.json'),identity);await this.persist(record);
      }
      return true;
    });
  }
  async migrateSessionSource(threadId:string,id:string):Promise<{fileId:string;documentId:string}>{
    await this.assertThreadAccess(threadId);const files=this.options.sessionFiles;if(!files||this.previewOnly)throw failure(409,'Session 文件存储尚未启用。');
    return this.exclusive(id,async()=>{
      const record=await this.record(threadId,id);if(record.sourceFileId){await files.get(threadId,record.sourceFileId);return {fileId:record.sourceFileId,documentId:id};}
      await this.sourceCommitter.recover(this.scope(record));
      const sourceKey=recordSourceKey(record),h=await this.ensureHistory(record),head=h.versions[0],payload=await this.readHistoryPayload(record,head.versionId);
      const folder=join(this.directory,'.migrations',threadId,sourceKey);await mkdir(folder,{recursive:true,mode:0o700});const journalPath=join(folder,'migration.json');
      type Journal={version:1;requestId:string;sourceKey:string;snapshot:string;name:string;insidePath?:string;fileId?:string};let journal:Journal|undefined;
      try{journal=await historyJson<Journal>(journalPath);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
      if(!journal){
        const source=record.originalKind?payload.nativePath:record.notabilityFormat&&record.originalFile?join(this.folder(record.id),basename(record.originalFile)):payload.compositePath;
        if(!source)throw failure(409,'恢复原格式所需资料缺失，不能用预览替代。');
        const snapshot=join(folder,'source'+(/^\.[a-z0-9]{1,16}$/i.test(extname(record.name))?extname(record.name):'.bin'));await copyFile(source,snapshot);
        const scope=await files.scope(threadId),canonical=await realpath(record.sourcePath).catch(()=>undefined),rel=canonical?relative(scope.root,canonical):'..';
        const inside=canonical&&rel!==''&&!rel.startsWith('..')&&!isAbsolute(rel)&&hash(await readFile(canonical))===hash(await readFile(snapshot))?canonical:undefined;
        journal={version:1,requestId:importId(threadId,Buffer.from(sourceKey),'session-migration'),sourceKey,snapshot:basename(snapshot),name:record.name,...(inside?{insidePath:inside}:{})};await atomicHistoryJson(journalPath,journal);
      }
      if(journal.version!==1||journal.sourceKey!==sourceKey||basename(journal.snapshot)!==journal.snapshot)throw failure(503,'迁移恢复记录无效。');
      const file=journal.fileId?await files.get(threadId,journal.fileId):journal.insidePath?await files.admitPath(threadId,journal.insidePath,{requestId:journal.requestId}):await files.admitBytes(threadId,await readFile(join(folder,journal.snapshot)),journal.name,{requestId:journal.requestId});
      journal.fileId=file.id;await atomicHistoryJson(journalPath,journal);
      record.legacySourcePath=record.sourcePath;record.storageVersion=2;record.sourceFileId=file.id;record.lineageKey=sourceKey;record.sourcePath=file.path;record.sourceExternal=true;record.sourceDigest=file.digest;clearSourceWarnings(record);
      record.sourceIdentity=await this.sourceCommitter.inspectSource(file.path,{kind:record.originalKind||record.notabilityFormat?'file':record.kind});
      // Force hydration into immutable history pointers; existing legacy files and URLs stay readable.
      record.historyVersionId=undefined;await this.hydrateHistory(record);record.sourcePath=file.path;record.sourceDigest=file.digest;record.sourceIdentity=await this.sourceCommitter.inspectSource(file.path,{kind:record.originalKind||record.notabilityFormat?'file':record.kind});
      await this.persist(record);await this.pruneComposites(record);await atomicHistoryJson(join(this.histories.folder(this.scope(record)),'source.json'),record.sourceIdentity);await rm(join(folder,journal.snapshot),{force:true});
      return {fileId:file.id,documentId:id};
    });
  }
  async enroll(threadId:string,fileId:string,requestId:string):Promise<UwDocument>{return this.registerSessionFile(threadId,fileId,requestId,true);}
  private async registerSessionFile(threadId:string,fileId:string,requestId:string,member:boolean):Promise<UwDocument>{
    await this.assertThreadAccess(threadId);uuid.parse(requestId);
    const files=this.options.sessionFiles;if(!files||this.previewOnly)throw failure(409,'Session 文件存储尚未启用。');
    const source=await files.get(threadId,fileId),existing=(await this.records(threadId)).find(record=>record.sourceFileId===fileId),id=existing?.id??importId(threadId,Buffer.from(fileId),'session-reference');
    await this.exclusive(id,async()=>{
      let record:RecordData;
      try{record=await this.record(threadId,id);}catch(error){
        if((error as {status?:number}).status!==404)throw error;
        const {bytes}=await this.sourceBytes(threadId,source.path),name=source.name;
        const pageKind=/\.(pdf|png|jpe?g|webp|bmp)$/i.test(name);
        const info=pageKind?await this.execute<{kind:'pdf'|'image';pageCount:number}>({action:'inspect',input:source.path}):{kind:'file' as const,pageCount:0};
        const now=new Date().toISOString();await mkdir(this.folder(id),{recursive:true,mode:0o700});
        record={version:1,storageVersion:2,sourceFileId:fileId,id,threadId,name,kind:info.kind,pageCount:info.pageCount,sourcePath:source.path,sourceExternal:true,sourceDigest:hash(bytes),revision:0,createdAt:now,updatedAt:now,sourceSeenAt:now,revisions:{'0':{file:'session-source',sessionSource:true,edits:[],pageCount:info.pageCount}},saves:{},dispatches:{}};
        if(this.canWriteSource(record))record.sourceIdentity=await this.sourceCommitter.inspectSource(source.path,{kind:record.kind});
        if(!member)await this.writeMembership(threadId,recordSourceKey(record),false);await this.persist(record);
      }
      if(member){
        await this.writeMembership(threadId,recordSourceKey(record),true);await this.prepareSessionOffice(record);const history=await this.ensureHistory(record),receipt=await this.sourceCommitter.currentSource(this.scope(record));
        const expected=history.versions[0].cause==='external'?record.sourceDigest:receipt?.canonicalPath===record.sourcePath?receipt.digest:record.sourceDigest;
        if(source.digest!==expected&&!record.originalKind&&!record.notabilityFormat&&!await files.linkedProjectPath(threadId,fileId,record.legacySourcePath)){
          const fresh=await this.sourceBytes(threadId,record.sourcePath),identity=await this.sourceCommitter.inspectSource(record.sourcePath,{kind:record.kind});if(identity.digest!==hash(fresh.bytes))throw failure(409,'原文件正在变化，请稍后重新加入。');
          await this.observeMappedSource(record,fresh.bytes,identity,history.currentVersionId);
        }
      }
    });
    return member?this.openCurrent(threadId,id):this.get(threadId,id);
  }
  async deliveryFile(threadId:string,id:string){
    await this.assertThreadAccess(threadId);const record=await this.record(threadId,id);
    if(record.sourceFileId&&this.options.sessionFiles){const path=await this.options.sessionFiles.linkedProjectPath(threadId,record.sourceFileId,record.legacySourcePath);if(path){const source=await this.sourceBytes(threadId,path);if(source.canonical!==path)throw failure(409,'原文件的位置已改变。');return {name:record.name,bytes:source.bytes};}const file=await this.options.sessionFiles.get(threadId,record.sourceFileId);return {name:record.name,bytes:await readFile(file.path)};}
    const file=record.originalKind?await this.downloadNative(threadId,id):record.notabilityFormat?await this.downloadOriginal(threadId,id):await this.download(threadId,id);
    return {name:record.name,bytes:file.bytes};
  }
  async open(threadId:string,path:string,name?:string,options:Pick<ImportOptions,'convertToPages'|'requestId'>={}):Promise<UwDocument>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    if(this.options.sessionFiles&&!this.previewOnly){const existing=await this.resolve(threadId,path,{includeRemoved:true});if(existing){await this.writeMembership(threadId,existing.sourceKey!,true);await this.upgradeSessionSource(threadId,existing.id);const current=await this.get(threadId,existing.id);if(current.sourceFileId)return this.enroll(threadId,current.sourceFileId,options.requestId??randomUUID());}const absolute=isAbsolute(path)?path:resolve(await this.options.resolveCwd?.(threadId)??process.cwd(),path);const file=await this.options.sessionFiles.admitPath(threadId,absolute,{requestId:options.requestId??randomUUID(),...(name?{name}:{})});return this.enroll(threadId,file.id,randomUUID());}
    const {canonical,bytes}=await this.sourceBytes(threadId,path);
    const absolute=isAbsolute(path)?resolve(path):resolve(await this.options.resolveCwd?.(threadId)??process.cwd(),path);
    const links=await this.resultLinks(threadId),target=links.find(link=>link.targetPath===canonical||link.targetPath===absolute);
    const resultRoot=join(await recordedPath(this.directory),'.results'),local=relative(resultRoot,canonical);
    if(target&&target.targetPath!==canonical||!target&&(local===''||!local.startsWith('..')&&!isAbsolute(local)))throw failure(404,'此会话中没有该结果文件。');
    if(this.previewOnly)return this.import(threadId,bytes,basename(name??canonical).slice(0,200)||'document',canonical,options);
    const records=await this.records(threadId),directory=await recordedPath(this.directory);
    const snapshot=records.find(record=>Object.values(record.revisions).flatMap(entry=>[entry.file,entry.nativeFile]).some(file=>file&&basename(file)===file&&join(directory,record.id,file)===canonical));
    if(snapshot){
      const ledger=await this.resultLedger(threadId,recordSourceKey(snapshot));
      if(ledger){await this.writeMembership(threadId,ledger.sourceKey,true);return this.get(threadId,ledger.documentId);}
    }
    const prior=(await this.currentSources(records,true)).get(canonical);
    const history=prior?await this.histories.read(this.scope(prior)):undefined;
    let observedIdentity:DocumentSourceExpectation|undefined;
    if(prior&&history){
      if(this.canWriteSource(prior))observedIdentity=await this.sourceCommitter.inspectSource(canonical,{kind:prior?.kind});
      const source=await this.sourceCommitter.currentSource(this.scope(prior));
      const expected=history.versions[0].cause==='external'?prior.sourceDigest:source?.digest??prior.sourceDigest;
      const identity=history.versions[0].cause==='external'?prior.sourceIdentity:source??prior.sourceIdentity;
      if(hash(bytes)===expected&&(!identity||observedIdentity&&sameSourceIdentity(identity,observedIdentity))){await this.writeMembership(threadId,recordSourceKey(prior),true);return this.get(threadId,history.versions[0].documentId);}
    }
    let document=target?await this.importResult(target,bytes):await this.import(threadId,bytes,basename(name??canonical).slice(0,200)||'document',canonical,{convertToPages:options.convertToPages??(prior?prior.kind!=='file':true),...(history?{sourceObservation:JSON.stringify([history.currentVersionId,observedIdentity]),identity:JSON.stringify(['external-observation',history.currentVersionId,canonical,hash(bytes),observedIdentity]),lineageKey:prior?recordSourceKey(prior):undefined}:{})});
    if(!target&&history&&document.id!==prior?.id){const next=await this.record(threadId,document.id);document=await this.publishRecord(next,{requestId:randomUUID(),fingerprint:hash(['external',canonical,hash(bytes)]),expectedVersionId:history.currentVersionId,cause:'external'});}
    if(!target)await this.exclusive(`${threadId}-result-${document.sourceKey}`,async()=>{
      const ledger=await this.resultLedger(threadId,document.sourceKey!);
      if(!ledger)return;
      if(prior&&prior.sourceDigest!==hash(bytes)){ledger.documentId=document.id;await this.persistResult(ledger);}
      document=await this.get(threadId,ledger.documentId);
    });
    await this.writeMembership(threadId,document.sourceKey!,true);
    return document;
  }
  async openBytes(threadId:string,bytes:Buffer,name:string,options:Pick<ImportOptions,'convertToPages'|'requestId'>={}):Promise<UwDocument>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    if(this.options.sessionFiles&&!this.previewOnly){const file=await this.options.sessionFiles.admitBytes(threadId,bytes,name,{requestId:options.requestId??randomUUID()});return this.enroll(threadId,file.id,randomUUID());}
    const document=await this.import(threadId,bytes,basename(name).slice(0,200)||'document',undefined,options);
    if(!this.previewOnly)await this.writeMembership(threadId,document.sourceKey!,true);
    return document;
  }
  /** Durable first-save identity; resubmitting an uncertain creation cannot duplicate it. */
  async createText(threadId:string,input:{requestId:string;name:string;text:string}):Promise<UwDocument>{
    await this.assertThreadAccess(threadId);const request=textCreateSchema.parse(input);
    return this.exclusive(`text-create-${threadId}-${request.requestId}`,async()=>{
      const folder=join(this.directory,'.text-creations',threadId);await mkdir(folder,{recursive:true,mode:0o700});
      const path=join(folder,request.requestId+'.json'),fingerprint=hash(request);
      let receipt:{fingerprint:string;document?:UwDocument}|undefined;
      try{receipt=await historyJson(path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      if(receipt&&receipt.fingerprint!==fingerprint)throw failure(409,'此新建请求已用于另一份内容。');
      if(receipt?.document)return receipt.document;
      if(!receipt)await atomicHistoryJson(path,{fingerprint});
      const bytes=Buffer.from(request.text,'utf8');
      const document=this.options.sessionFiles
        ?await this.openBytes(threadId,bytes,request.name,{convertToPages:false,requestId:request.requestId})
        :await this.import(threadId,bytes,request.name,undefined,{convertToPages:false,identity:'text-create:'+request.requestId});
      await this.writeMembership(threadId,document.sourceKey!,true);
      const result={...document,textCreationRequestId:request.requestId};await atomicHistoryJson(path,{fingerprint,document:result});return result;
    });
  }
  /** A conversation attachment remains readable without joining the M collection. */
  async attachBytes(threadId:string,bytes:Buffer,name:string,options:Pick<ImportOptions,'convertToPages'|'requestId'>={}):Promise<UwDocument>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    if(this.options.sessionFiles&&!this.previewOnly){const file=await this.options.sessionFiles.admitBytes(threadId,bytes,name,{requestId:options.requestId??randomUUID(),purpose:'chat'});return this.registerSessionFile(threadId,file.id,options.requestId??randomUUID(),false);}
    return this.import(threadId,bytes,basename(name).slice(0,200)||'document',undefined,{...options,initialMember:false});
  }
  /** Resolve collection membership without importing, refreshing or rendering source bytes. */
  async resolve(threadId:string,path:string,options:{includeRemoved?:boolean}={}):Promise<ResolvedSource|null>{
    const found=(await this.resolveSources(threadId,[path],options)).get(path)??null;
    if(found?.separateSource&&found.sourceFileId&&this.options.sessionFiles){
      const record=await this.record(threadId,found.id);
      if(await this.options.sessionFiles.linkedProjectPath(threadId,found.sourceFileId,record.legacySourcePath)){
        delete found.separateSource;
      }
    }
    return found;
  }
  /** Resolve a catalogue in one metadata pass; never render or read source bytes. */
  async resolveSources(threadId:string,paths:string[],options:{includeRemoved?:boolean;canonical?:boolean}={}):Promise<Map<string,ResolvedSource|null>>{
    if(!paths.length)return new Map();
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    if(paths.some(path=>!path.trim()||path.length>8192||path.includes('\0')))throw failure(400,'请输入有效文件地址。');
    const records=options.includeRemoved?await this.records(threadId):await this.collectionRecords(threadId);
    const directory=await recordedPath(this.directory);
    const links=await this.resultLinks(threadId),currentPaths=await this.currentSources(records,true),heads=await this.currentSources(records);
    const registeredPaths=await this.options.sessionFiles?.sourcePaths(threadId);
    const result=new Map<string,ResolvedSource|null>();
    for(const path of paths){
     const absolute=isAbsolute(path)?resolve(path):resolve(await this.options.resolveCwd?.(threadId)??process.cwd(),path),aliases=new Set(options.canonical?[absolute]:[absolute,await recordedPath(absolute)]);
     const matches=(value:string)=>{
      if(aliases.has(value))return true;
      const local=relative(this.directory,value);
      return local!==''&&!local.startsWith('..')&&!isAbsolute(local)&&aliases.has(join(directory,local));
     };
     const link=links.find(value=>matches(value.targetPath));
     const registeredIds=new Set([...aliases].map(alias=>registeredPaths?.get(alias)).filter(Boolean));
     const source=link?heads.get(link.sourceKey):[...currentPaths.values()].find(value=>
      matches(value.sourcePath)||
      !!value.legacySourcePath&&matches(value.legacySourcePath)||
      !!value.sourceFileId&&registeredIds.has(value.sourceFileId)
     )??records.find(record=>[record.originalFile,...Object.values(record.revisions).flatMap(entry=>[entry.file,entry.nativeFile])].some(file=>file&&basename(file)===file&&matches(join(this.folder(record.id),file))));
     const head=link?heads.get(link.sourceKey):source?heads.get(recordSourceKey(source)):undefined;
     // Admission may copy a project output into the session directory. These
     // paths share membership, but subsequent edits need not share contents.
     const separateSource=head?.sourceFileId&&!matches(head.sourcePath)&&
       (registeredIds.has(head.sourceFileId)||!!head.legacySourcePath&&matches(head.legacySourcePath));
     result.set(path,head?{...this.descriptor(head),latestSourceId:head.id,...(separateSource?{separateSource:true as const}:{})}:null);
    }
    return result;
  }
  /** Byte-only session assets use exactly the same scoped identity as explicit imports. */
  async resolveBytes(threadId:string,bytes:Buffer,name:string):Promise<UwDocument|null>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    if(bytes.length<1&&!textPreviewKind(name)||bytes.length>MAX_BYTES&&!textPreviewKind(name))throw failure(413,'仅支持不超过 50 MB 的文件。');
    const cleanName=basename(name).slice(0,200)||'document';
    const ids=[importId(threadId,bytes,cleanName),...(notabilityKind(cleanName)?[importId(threadId,bytes,'notability-v1:'+cleanName)]:[])],records=await this.collectionRecords(threadId);
    const record=ids.map(id=>records.find(value=>value.id===id)).find(Boolean);
    return record?this.existingDescriptor(records,recordSourceKey(record)):null;
  }
  private async existingDescriptor(records:RecordData[],sourceKey:string):Promise<UwDocument|null> {
    const current=(await this.currentSources(records)).get(sourceKey);
    return current?{...this.descriptor(current),latestSourceId:current.id}:null;
  }
  private async import(threadId:string,bytes:Buffer,name:string,sourcePath?:string,options:ImportOptions={}):Promise<UwDocument>{
    if(bytes.length<1&&!this.readableTextKind(name)||bytes.length>MAX_BYTES&&!this.readableTextKind(name))throw failure(413,'仅支持不超过 50 MB 的文件。');
    const text=!!this.readableTextKind(name),notability=options.convertToPages!==false?notabilityKind(name):undefined;
    const previewable=options.convertToPages!==false||/\.(pdf|png|jpe?g|webp|bmp)$/i.test(name);
    const pdf=previewable&&!text&&!notability&&bytes.subarray(0,1024).includes(Buffer.from('%PDF-'));
    const image=previewable&&!text&&!notability&&(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes[0]===255&&bytes[1]===216||bytes.subarray(0,2).toString()==='BM'||bytes.subarray(8,12).toString()==='WEBP');
    // Native file admission never executes or parses document containers. Existing
    // page-backed Office documents keep their separate conversion/editing path.
    let office:ReturnType<typeof detectOfficeKind>;
    if(options.convertToPages!==false&&!text&&!notability&&!pdf&&!image){
      try{office=detectOfficeKind(bytes,name);}
      catch(error){
        // An invalid package may still be downloaded. Never pass it to the renderer.
        if(!this.previewOnly||(error as {status?:number}).status!==415)throw error;
      }
    }
    let generic=!pdf&&!image&&!office&&!notability;
    // A partially written previewable source must not silently replace its last
    // valid snapshot with an opaque file during source synchronization.
    if(generic&&/\.(pdf|png|jpe?g|bmp|webp)$/i.test(name))throw failure(415,'文件格式不完整，请等待文件保存完成后重试。');
    // Do not reuse an older download-only snapshot after enabling Office rendering.
    const previewIdentity=this.previewOnly&&office?JSON.stringify(['office-preview-v1',name,sourcePath]):undefined;
    const id=importId(threadId,bytes,previewIdentity??options.identity??(notability?'notability-v1:'+(sourcePath??name):sourcePath??name));
    return this.exclusive(id,async()=>{
      try{
        const existing=await this.record(threadId,id),before=JSON.stringify(existing);
        if(!options.preserveSeen)existing.sourceSeenAt=new Date().toISOString();existing.sourceDigest??=hash(bytes);clearSourceWarnings(existing);if(options.lineageKey)existing.lineageKey=options.lineageKey;
        if(JSON.stringify(existing)!==before)await this.persist(existing);
        return this.descriptor(existing);
      }catch(error){if((error as {status?:number}).status!==404)throw error;}
      const folder=this.folder(id);await mkdir(folder,{recursive:true,mode:0o700});
      const original=join(folder,notability?`original.${notability}`:office?`original.${office}`:pdf?'original.pdf':generic?`original${/\.[a-zA-Z0-9]{1,16}$/.exec(name)?.[0]??'.bin'}`:'original.image');
      try{
        await writeFile(original,bytes,{mode:0o600});
        const note=notability?await convertNotability(original,folder,this.python).catch(error=>{
          // Unreadable notes remain downloadable, never treat them as PDF input.
          if(!this.previewOnly||(error as {status?:number}).status!==422)throw error;
          generic=true;
          return undefined;
        }):undefined;
        let input=note?.path??original;
        if(office){
          try{input=await convertOfficeToPdf(original,folder,office,{soffice:this.options.soffice});}
          catch(error){
            // A rendering failure cannot prevent storing the native file. Format
            // validation still runs above before invoking any preview process.
            if(this.previewOnly||![422,503].includes((error as {status?:number}).status??0))throw error;
            office=undefined;generic=true;
          }
        }
        const info=generic?{kind:'file' as const,pageCount:0}:await this.execute<{kind:'pdf'|'image';pageCount:number}>({action:'inspect',input});
        const now=new Date().toISOString();
        const record:RecordData={version:1,id,threadId,name,kind:info.kind,pageCount:info.pageCount,sourcePath:sourcePath??original,sourceExternal:!!sourcePath,sourceDigest:hash(bytes),...(options.sourceObservation?{sourceObservation:options.sourceObservation}:{}),revision:0,createdAt:now,updatedAt:now,sourceSeenAt:now,revisions:{'0':{file:basename(input),edits:[],pageCount:info.pageCount,...(office?{nativeFile:basename(original)}:{})}},saves:{},dispatches:{},...(office?{originalKind:office,originalFile:basename(original)}:{}),...(note?{notabilityFormat:note.kind,notabilityWarnings:note.warnings,originalFile:basename(original)}:{}),...(options.lineageKey?{lineageKey:options.lineageKey}:{}),...(options.transient?{transient:true,transientSourceKey:options.transientSourceKey}:{})};
        // Commit deferred membership before the manifest becomes discoverable.
        // Reusing an existing import above preserves its explicit membership choice.
        if(options.initialMember===false)await this.writeMembership(threadId,recordSourceKey(record),false);
        if(sourcePath&&this.canWriteSource(record)){const identity=await this.sourceCommitter.inspectSource(sourcePath);if(identity.digest!==hash(bytes))throw failure(409,'原文件在打开时发生变化，请重新打开。');record.sourceIdentity=identity;}
        await this.persist(record);return this.descriptor(record);
      }catch(error){await rm(folder,{recursive:true,force:true});throw error;}
    });
  }
  async get(threadId:string,id:string,revision?:number){
    let record=await this.record(threadId,id);
    if(record.kind==='file'&&/\.(doc|docx|ppt|pptx|xlsx)$/i.test(record.name)){await this.exclusive(id,async()=>this.prepareSessionOffice(await this.record(threadId,id)));record=await this.record(threadId,id);}
    revision??=await this.currentRevision(record);
    const history=await this.histories.read(this.scope(record));
    if(history){const version=history.versions.find(v=>v.documentId===id&&v.revision===revision);if(!version)throw failure(410,'此版本已淘汰。');return this.historyDto(record,version.versionId);}
    return {...this.descriptor(record,revision),...(record.kind!=='file'?{ink:await this.inkState(record,revision)}:{})};
  }
  private async inkState(record:RecordData,revision:number):Promise<UwDocumentInk>{
    this.file(record,revision);
    const name=record.revisions[String(revision)].inkFile;
    if(!name)return {version:1,objects:[]};
    if(basename(name)!==name)throw failure(404,'批注记录无效。');
    const handle=await open(join(this.folder(record.id),name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const info=await handle.stat();if(!info.isFile()||info.size>450*1024)throw failure(413,'批注记录无效或内容过多。');
      const content=await handle.readFile('utf8');if(Buffer.byteLength(content)>450*1024)throw failure(413,'批注内容过多。');
      return inkSchema.parse(JSON.parse(content));
    }finally{await handle.close();}
  }
  /** A composite is an expendable cache; only background + JSON are editing sources. */
  private async renderedFile(record:RecordData,revision:number):Promise<string>{
    const history=await this.histories.read(this.scope(record)),saved=history?.versions.find(v=>v.documentId===record.id&&v.revision===revision);if(saved)return (await this.readHistoryPayload(record,saved.versionId)).compositePath;
    const background=this.file(record,revision);
    if(!record.revisions[String(revision)].inkFile)return background;
    const key=`${record.id}:${revision}`,pending=this.composites.get(key);if(pending)return pending;
    const render=(async()=>{
      const output=join(this.folder(record.id),`composite-${revision}.${record.kind==='pdf'?'pdf':'png'}`);
      try{await stat(output);return output;}catch{}
      const temporary=join(this.folder(record.id),`composite-${revision}-${randomUUID()}.${record.kind==='pdf'?'pdf':'png'}`);
      try{
        const ink=await this.inkState(record,revision),annotations=annotationState(record,revision);
        await this.execute({action:'save',input:background,output:temporary,edits:ink.objects,...annotations});
        if((await stat(temporary)).size>MAX_BYTES)throw failure(413,'导出文件超过 50 MB。');
        await rename(temporary,output);return output;
      }finally{await rm(temporary,{force:true});}
    })();
    this.composites.set(key,render);
    try{return await render;}finally{this.composites.delete(key);}
  }
  /** Painting may follow an external, unannotated original, never a managed snapshot. */
  async paintOriginalPath(threadId:string,id:string,revision:number):Promise<string|null>{
    const record=await this.record(threadId,id);this.file(record,revision);
    const local=relative(this.directory,record.sourcePath);
    if(record.kind!=='image'||revision!==0||record.sourceExternal===false||!isAbsolute(record.sourcePath)||local===''||!local.startsWith('..')&&!isAbsolute(local))return null;
    return record.sourcePath;
  }
  private async records(threadId:string,includeTransient=false):Promise<RecordData[]>{
    uuid.parse(threadId);const names=await readdir(this.directory).catch(()=>[]),records:RecordData[]=[];
    for(const id of names)if(uuid.safeParse(id).success){try{const record=await this.record(threadId,id);if(includeTransient||!record.transient)records.push(record);}catch{}}
    return records;
  }
  private membershipPath(threadId:string,sourceKey:string):string {
    uuid.parse(threadId);if(!/^[0-9a-f]{64}$/.test(sourceKey))throw failure(400,'文件来源标识无效。');
    return join(this.directory,'.membership',threadId,`${sourceKey}.json`);
  }
  private async readMembership(threadId:string,sourceKey:string):Promise<Membership>{
    let handle;
    try{
      handle=await open(this.membershipPath(threadId,sourceKey),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const info=await handle.stat();if(!info.isFile()||info.nlink!==1||info.size>1024)throw Error('Invalid membership');
      const value=JSON.parse(await handle.readFile('utf8'));
      if(value.version!==1||value.threadId!==threadId||value.sourceKey!==sourceKey||typeof value.member!=='boolean')throw Error('Invalid membership');
      return {member:value.member,addedAt:value.member?(value.addedAt??info.mtime.toISOString()):undefined};
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {member:true};throw failure(503,'文件空间成员状态暂不可读取，请稍后重试。');}
    finally{await handle?.close();}
  }
  private async isMember(threadId:string,sourceKey:string){
    return (await this.readMembership(threadId,sourceKey)).member;
  }
  private async assertMember(record:RecordData){
    if(this.previewOnly||!await this.isMember(record.threadId,recordSourceKey(record)))throw failure(403,'请先加入 M 空间，再编辑或查看版本历史。');
    if(record.sourceFileId)await this.options.sessionFiles?.assertOwner(record.threadId,record.sourceFileId);
  }
  private async writeMembership(threadId:string,sourceKey:string,member:boolean):Promise<void>{
    const path=this.membershipPath(threadId,sourceKey);
    // Separate lineage metadata cannot be overwritten by a concurrent annotation save.
    await this.exclusive(`${threadId}-membership-${sourceKey}`,async()=>{
      if(await this.isMember(threadId,sourceKey)===member)return;
      const folder=dirname(path);await mkdir(folder,{recursive:true,mode:0o700});
      if(!(await lstat(folder)).isDirectory())throw failure(503,'文件空间成员状态暂不可保存。');
      const temporary=path+'.'+randomUUID()+'.tmp',handle=await open(temporary,'wx',0o600);
      try{await handle.writeFile(JSON.stringify({version:1,threadId,sourceKey,member,...(member?{addedAt:new Date().toISOString()}:{})}));await handle.sync();}
      finally{await handle.close();}
      await rename(temporary,path);
    });
  }
  private async collectionRecords(threadId:string,members=new Map<string,Membership>()):Promise<RecordData[]>{
    return this.memberRecords(threadId,await this.records(threadId),members);
  }
  private async memberRecords(threadId:string,records:RecordData[],members=new Map<string,Membership>()){
    for(const record of records){const key=recordSourceKey(record);if(!members.has(key))members.set(key,await this.readMembership(threadId,key));}
    const ledgers=await this.resultLedgers(threadId);
    return records.filter(record=>{
      if(!members.get(recordSourceKey(record))?.member)return false;
      const ledger=ledgers.find(value=>value.sourceKey===recordSourceKey(record));
      const request=ledger?.links.find(value=>value.targetPath===record.sourcePath);
      // A validated import is visible only after its ledger commit; interrupted imports stay private.
      return !request||!request.requestId&&!request.legacyDocuments||request.documentId===record.id||request.legacyDocuments?.includes(record.id)||ledger?.acceptedDocuments?.includes(record.id);
    });
  }
  /** Remove only this session's source card; immutable snapshots remain addressable. */
  async setMembership(threadId:string,id:string,member:boolean):Promise<{items:UwDocument[]}>{
    const record=await this.record(threadId,id);await this.options.assertThread?.(threadId);
    await this.exclusive(record.id,async()=>{
      await this.writeMembership(threadId,recordSourceKey(record),member);
      if(!member)await this.exclusive(`${threadId}-result-${recordSourceKey(record)}`,async()=>{const ledger=await this.resultLedger(threadId,recordSourceKey(record));if(ledger){for(const link of ledger.links)link.autoApplyDisabled=true;await this.persistResult(ledger);}});
    });
    if(member&&record.sourceFileId)await this.enroll(threadId,record.sourceFileId,randomUUID());
    return this.list(threadId);
  }
  /** Private server observer inventory; never exposed as a browser endpoint. */
  async syncSources():Promise<Array<{threadId:string;path:string}>>{
    const names=await readdir(this.directory).catch(()=>[]),values:Array<{threadId:string;path:string}>=[],threads=new Set<string>();
    for(const id of names)if(uuid.safeParse(id).success){
      const path=join(this.folder(id),'manifest.json');
      try{
        const record=JSON.parse(await readFile(path,'utf8')) as RecordData;
        if(record.version!==1||record.id!==id||!uuid.safeParse(record.threadId).success)continue;
        const key=recordSourceKey(record);
        values.push({threadId:record.threadId,path},{threadId:record.threadId,path:this.membershipPath(record.threadId,key)});threads.add(record.threadId);
        const local=relative(this.directory,record.sourcePath);
        if(record.sourceExternal!==false&&isAbsolute(record.sourcePath)&&(record.sourceExternal===true||local.startsWith('..')||isAbsolute(local))&&await this.isMember(record.threadId,key))values.push({threadId:record.threadId,path:record.sourcePath});
      }catch{/* A partial manifest is retried on the next inventory read. */}
    }
    for(const threadId of threads)for(const ledger of await this.resultLedgers(threadId)){
      if(await this.isMember(threadId,ledger.sourceKey).catch(()=>false))for(const link of ledger.links)values.push({threadId,path:link.targetPath});
    }
    return values;
  }
  private resultFolder(threadId:string,sourceKey:string){
    uuid.parse(threadId);if(!/^[0-9a-f]{64}$/.test(sourceKey))throw failure(400,'文件来源标识无效。');
    return join(this.directory,'.results',threadId,sourceKey);
  }
  /** v1 is read in place; a new dispatch upgrades only this lineage's ledger. */
  private async resultLedger(threadId:string,sourceKey:string):Promise<ResultLedger|undefined>{
    const folder=this.resultFolder(threadId,sourceKey),path=join(folder,'manifest.json');
    try{
      const info=await lstat(folder);if(!info.isDirectory())throw Error('Invalid result folder');
      const value=JSON.parse(await readFile(path,'utf8'));
      const canonical=await realpath(folder);
      const valid=(link:ResultLink)=>link.version===1&&link.threadId===threadId&&link.sourceKey===sourceKey&&uuid.safeParse(link.documentId).success&&typeof link.name==='string'&&['pdf','image','file'].includes(link.kind)
        &&(link.observedHash===''||/^[0-9a-f]{64}$/.test(link.observedHash))
        &&(!link.originalKind||['doc','docx','ppt','pptx','xlsx'].includes(link.originalKind))
        &&[...['png','pdf','doc','docx','ppt','pptx','xlsx'],...(link.kind==='file'&&/^\.[a-z0-9]{1,16}$/i.test(extname(link.name))?[extname(link.name).slice(1)]:link.kind==='file'?['bin']:[])].some(ext=>link.targetPath===join(canonical,...(link.requestId?[link.requestId]:[]),`result.${ext}`))
        &&(!link.requestId||uuid.safeParse(link.requestId).success&&Number.isSafeInteger(link.order)&&link.order!>0)
        &&(link.occurrence===undefined||Number.isSafeInteger(link.occurrence)&&link.occurrence>0)
        &&(link.legacyDocuments===undefined||Array.isArray(link.legacyDocuments)&&link.legacyDocuments.every(id=>uuid.safeParse(id).success));
      if(value.version===1&&valid(value))return {version:2,threadId,sourceKey,nextOrder:1,acceptedOrder:0,documentId:value.documentId,links:[value]};
      if(value.version===2&&value.threadId===threadId&&value.sourceKey===sourceKey&&uuid.safeParse(value.documentId).success&&Number.isSafeInteger(value.nextOrder)&&value.nextOrder>0&&Number.isSafeInteger(value.acceptedOrder)&&value.acceptedOrder>=0&&value.acceptedOrder<value.nextOrder&&Array.isArray(value.links)&&value.links.every(valid)&&(value.acceptedDocuments===undefined||Array.isArray(value.acceptedDocuments)&&value.acceptedDocuments.every((id:unknown)=>uuid.safeParse(id).success)))return value;
      throw Error('Invalid result ledger');
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw failure(503,'文件结果记录暂不可读取。');}
  }
  private async resultLedgers(threadId:string):Promise<ResultLedger[]>{
    uuid.parse(threadId);const names=await readdir(join(this.directory,'.results',threadId)).catch(()=>[]),values:ResultLedger[]=[];
    for(const key of names)if(/^[0-9a-f]{64}$/.test(key)){const value=await this.resultLedger(threadId,key);if(value)values.push(value);}
    return values;
  }
  private async resultLinks(threadId:string):Promise<ResultLink[]>{return (await this.resultLedgers(threadId)).flatMap(value=>value.links);}
  /** Writable outputs are limited to this already registered dispatch. */
  async dispatchDirectories(threadId:string,requestId:string,required=true):Promise<string[]>{
    uuid.parse(requestId);await this.assertThreadAccess(threadId);
    const links=(await this.resultLinks(threadId)).filter(link=>link.requestId===requestId);
    if(!links.length&&required)throw failure(404,'未找到此会话的文件修改请求。');
    return [...new Set(links.map(link=>dirname(link.targetPath)))];
  }
  private async persistResult(value:ResultLedger){
    const path=join(this.resultFolder(value.threadId,value.sourceKey),'manifest.json'),temporary=path+'.'+randomUUID()+'.tmp';
    const handle=await open(temporary,'wx',0o600);
    try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
    await rename(temporary,path);
  }
  /** Each new dispatch owns an initially absent output, never a seeded snapshot. */
  private async ensureResultTarget(record:RecordData,requestId:string):Promise<ResultLink>{
    const sourceKey=recordSourceKey(record),folder=this.resultFolder(record.threadId,sourceKey);
    return this.exclusive(`${record.threadId}-result-${sourceKey}`,async()=>{
      const selected=(await this.currentSources(await this.collectionRecords(record.threadId))).get(sourceKey);
      const ledger=await this.resultLedger(record.threadId,sourceKey)??{version:2 as const,threadId:record.threadId,sourceKey,nextOrder:1,acceptedOrder:0,documentId:selected?.id??record.id,links:[]};
      const existing=ledger.links.find(value=>value.requestId===requestId);if(existing)return existing;
      await mkdir(folder,{recursive:true,mode:0o700});
      if(!(await lstat(folder)).isDirectory())throw failure(503,'文件结果目录暂不可用。');
      const requestFolder=join(folder,uuid.parse(requestId));await mkdir(requestFolder,{recursive:true,mode:0o700});
      if(!(await lstat(requestFolder)).isDirectory())throw failure(503,'文件结果目录暂不可用。');
      const extension=record.originalKind??(record.kind==='file'?(/^\.[a-z0-9]{1,16}$/i.test(extname(record.name))?extname(record.name).slice(1):'bin'):record.kind==='pdf'?'pdf':'png'),targetPath=join(await realpath(requestFolder),`result.${extension}`);
      const value:ResultLink={version:1,requestId,order:ledger.nextOrder++,threadId:record.threadId,sourceKey,name:record.notabilityFormat?record.name.replace(/\.[^.]+$/,'')+'.pdf':record.name,kind:record.kind,...(record.originalKind?{originalKind:record.originalKind}:{}),targetPath,observedHash:'',documentId:record.id};
      const history=await this.histories.read(this.scope(record));if(history){value.basisVersionId=history.currentVersionId;if(this.canWriteSource(record))try{value.sourceExpectation=await this.sourceExpectation(record);}catch{value.conflict='原文件已有变化；结果将保留待核对，未自动覆盖。';}}
      ledger.links.push(value);await this.persistResult(ledger);return value;
    });
  }
  /** Receive one registered dispatch without polling all files or requiring an open M panel. */
  async receiveResultFile(threadId:string,path:string,reason:'change'|'lookup'='change'):Promise<'current'|'separate'|undefined>{
    if(!isAbsolute(path)||!/^result\.[a-z0-9]{1,16}$/i.test(basename(path)))return;
    const parts=path.split(sep),index=parts.lastIndexOf('.results');
    if(index<0||parts[index+1]!==threadId||![4,5].includes(parts.length-index))return;
    const sourceKey=parts[index+2];if(!/^[0-9a-f]{64}$/.test(sourceKey))return;
    await this.assertThreadAccess(threadId);
    const ledger=await this.resultLedger(threadId,sourceKey);
    if(!ledger||!await this.isMember(threadId,sourceKey))return;
    const canonical=await recordedPath(path),link=ledger.links.find(entry=>entry.targetPath===canonical);
    if(!link)return;
    if((link.order??0)<ledger.acceptedOrder)return 'separate';
    // Looking up a previously accepted card must not re-import its pending bytes over a newer source.
    if(reason==='lookup'&&link.observedHash&&link.documentId!==ledger.documentId)return;
    try{
      const result=await this.receiveRegisteredResult(link);
      return result.pendingResult?'separate':'current';
    }catch(error){
      // An absent output has no bytes to adopt. The last accepted version remains readable.
      if((error as {status?:number}).status===404)return;
      throw error;
    }
  }
  private async receiveRegisteredResult(link:ResultLink){
    const {canonical,bytes}=await this.sourceBytes(link.threadId,link.targetPath);
    if(canonical!==link.targetPath)throw failure(400,'返回结果路径已改变。');
    return this.importResult(link,bytes);
  }
  private async importResult(link:ResultLink,bytes:Buffer):Promise<UwDocument>{
    const digest=hash(bytes);
    const {ledger,current}=await this.exclusive(`${link.threadId}-result-${link.sourceKey}`,async()=>{
      const ledger=await this.resultLedger(link.threadId,link.sourceKey),current=ledger?.links.find(value=>value.targetPath===link.targetPath);
      if(!ledger||!current)throw failure(404,'结果记录不存在。');
      if(!current.requestId&&!current.legacyDocuments&&digest!==current.observedHash&&(current.order??0)>=ledger.acceptedOrder){
        // Capture established legacy history before any provisional import can become discoverable.
        const records=await this.records(link.threadId);
        current.legacyDocuments=[...new Set([current.documentId,...records.filter(record=>recordSourceKey(record)===link.sourceKey&&record.sourcePath===link.targetPath).map(record=>record.id)])];
        current.occurrence=Math.max(current.occurrence??0,current.legacyDocuments.length);
        await this.persistResult(ledger);
      }
      return {ledger,current};
    });
    const order=current.order??0;
    // Duplicate observations and old writers cannot select or reset an annotated snapshot.
    if(digest===current.observedHash||order<ledger.acceptedOrder)return this.get(link.threadId,ledger.documentId);
    const nativeOffice=link.originalKind??(/\.(doc|docx|ppt|pptx|xlsx)$/i.exec(link.name)?.[1].toLowerCase() as 'doc'|'docx'|'ppt'|'pptx'|'xlsx'|undefined),actualOffice=nativeOffice?detectOfficeKind(bytes,link.name):undefined;
    if(nativeOffice&&actualOffice!==nativeOffice)throw failure(415,'返回结果的 Office 格式无效，仍保留当前版本。');
    const isImage=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes[0]===255&&bytes[1]===216||bytes.subarray(0,2).toString()==='BM'||bytes.subarray(8,12).toString()==='WEBP';
    if(link.originalKind&&actualOffice!==link.originalKind||!link.originalKind&&link.kind!=='file'&&(link.kind==='pdf'?!bytes.subarray(0,1024).includes(Buffer.from('%PDF-')):!isImage))throw failure(415,'返回结果的格式与原文件不一致，仍保留当前版本。');
    if(await this.histories.read({threadId:link.threadId,sourceKey:link.sourceKey}))return this.importManagedResult(current,bytes);
    const occurrence=(current.occurrence??0)+1;
    const value=await this.import(link.threadId,bytes,link.name,link.targetPath,{lineageKey:link.sourceKey,preserveSeen:true,identity:JSON.stringify([link.targetPath,occurrence])});
    if(value.kind!==link.kind)throw failure(415,'返回结果的格式与原文件不一致。');
    return this.exclusive(`${link.threadId}-result-${link.sourceKey}`,async()=>{
      const latest=await this.resultLedger(link.threadId,link.sourceKey),entry=latest?.links.find(value=>value.targetPath===link.targetPath);
      if(!latest||!entry)throw failure(404,'结果记录不存在。');
      if(order<latest.acceptedOrder||entry.observedHash===digest||entry.observedHash!==current.observedHash||(entry.occurrence??0)!==(current.occurrence??0))return this.get(link.threadId,latest.documentId);
      // Rendering/import can take time. Publish only if the target still has the validated bytes.
      const after=await this.sourceBytes(link.threadId,link.targetPath);
      if(after.canonical!==link.targetPath||hash(after.bytes)!==digest)throw failure(409,'返回结果正在更新，仍保留当前版本。');
      latest.acceptedDocuments=[...new Set([...(latest.acceptedDocuments??[]),entry.documentId,value.id])];
      entry.observedHash=digest;entry.documentId=value.id;entry.occurrence=occurrence;latest.documentId=value.id;latest.acceptedOrder=order;
      await this.persistResult(latest);return value;
    });
  }
  private async updateResult(link:ResultLink,patch:Partial<ResultLink>,acceptedDocumentId?:string){
    await this.exclusive(`${link.threadId}-result-${link.sourceKey}`,async()=>{
      const ledger=await this.resultLedger(link.threadId,link.sourceKey),entry=ledger?.links.find(v=>v.targetPath===link.targetPath);if(!ledger||!entry)throw failure(404,'结果记录不存在。');
      Object.assign(entry,patch);
      if(acceptedDocumentId){ledger.documentId=acceptedDocumentId;ledger.acceptedOrder=Math.max(ledger.acceptedOrder,entry.order??0);ledger.acceptedDocuments=[...new Set([...(ledger.acceptedDocuments??[]),acceptedDocumentId])];}
      if(acceptedDocumentId)for(const old of ledger.links)if((old.order??0)<ledger.acceptedOrder){delete old.candidateId;delete old.candidateDigest;delete old.conflict;}
      await this.persistResult(ledger);await this.collectCandidates(link.threadId,link.sourceKey);
    });
  }
  private async collectCandidates(threadId:string,sourceKey:string){
    const ledger=await this.resultLedger(threadId,sourceKey),held=new Set(ledger?.links.map(v=>v.candidateId).filter(Boolean));
    for(const record of await this.records(threadId,true))if(record.transient&&record.transientSourceKey===sourceKey&&!held.has(record.id)){await rm(this.folder(record.id),{recursive:true,force:true});this.libraryRecords.delete(record.id);}
  }
  private async candidateFor(link:ResultLink,bytes:Buffer){
    const candidate=await this.import(link.threadId,bytes,link.name,undefined,{convertToPages:link.kind==='file'?false:undefined,identity:JSON.stringify(['result-candidate',link.sourceKey,link.requestId,hash(bytes)]),initialMember:false,transient:true,transientSourceKey:link.sourceKey});
    return this.record(link.threadId,candidate.id);
  }
  private async commitCandidate(link:ResultLink,candidate:RecordData,requestId:string,fingerprint:string,expectedVersionId:string,explicit=false):Promise<UwDocument>{
    const scope={threadId:link.threadId,sourceKey:link.sourceKey},history=await this.histories.read(scope);if(!history)throw failure(409,'文件历史尚未初始化。');
    const id=history.versions[0].documentId;
    return this.exclusive(id,async()=>{
      const record=await this.record(link.threadId,id);await this.assertMember(record);const prior=await this.histories.request(scope,requestId,fingerprint);
      if(prior)return this.historyDto(record,prior.versionId);
      const current=await this.histories.read(scope);if(current?.currentVersionId!==expectedVersionId)throw failure(409,'当前文件已变化，Codex 结果已保留待核对。');
      if(!explicit&&(await this.resultLedger(link.threadId,link.sourceKey))?.links.find(entry=>entry.targetPath===link.targetPath)?.autoApplyDisabled)throw failure(409,'此结果在移出 M 空间前发起，请预览后明确应用。');
      if(!explicit&&(!link.basisVersionId||expectedVersionId!==(link.lastAppliedVersionId??link.basisVersionId)))throw failure(409,'当前文件已变化，Codex 结果已保留待核对。');
      await this.hydrateHistory(record);
      const writeSource=this.canWriteSource(record);
      if(writeSource){const source=await this.sourceExpectation(record);if(!explicit&&(!link.sourceExpectation||source.digest!==link.sourceExpectation.digest||!sameSourceIdentity(source,link.sourceExpectation)))throw failure(409,'主机上的原文件已有变化，Codex 结果已保留待核对。');}
      const result=await this.captureRecord(candidate,0);
      // Office renderers include volatile PDF metadata. Equal native bytes are
      // unchanged even when the regenerated PDF differs, and must retain ink.
      if(record.originalKind&&result.nativePath&&hash(await readFile(this.nativeFile(record,record.revision)))===hash(await readFile(result.nativePath)))return this.historyDto(record,expectedVersionId);
      const revision=record.revision+1,file=`result-${requestId}.background`,native=result.nativePath?`result-${requestId}.${record.originalKind}`:undefined;
      if(revision>MAX_DOCUMENT_REVISION)throw failure(409,'版本序号已达到上限。');
      await copyFile(result.backgroundPath,join(this.folder(id),file));if(native)await copyFile(result.nativePath!,join(this.folder(id),native));
      record.revision=revision;record.pageCount=result.document.pageCount;record.updatedAt=new Date().toISOString();delete record.sourceError;
      record.revisions[String(revision)]={file,edits:[],sourceEdited:true,pageCount:record.pageCount,marks:[],comments:[],...(native?{nativeFile:native}:{})};record.saves[requestId]={hash:fingerprint,revision};
      return this.publishRecord(record,{requestId,fingerprint,expectedVersionId,cause:'codex',writeSource});
    });
  }
  private async importManagedResult(link:ResultLink,bytes:Buffer):Promise<UwDocument>{
    return this.exclusive(`${link.threadId}-result-commit-${link.sourceKey}`,async()=>{const ledger=await this.resultLedger(link.threadId,link.sourceKey),latest=ledger?.links.find(v=>v.targetPath===link.targetPath);if(!ledger||!latest)throw failure(404,'结果记录不存在。');if((latest.order??0)<ledger.acceptedOrder||latest.observedHash===hash(bytes))return this.get(link.threadId,ledger.documentId);await this.collectCandidates(link.threadId,link.sourceKey);return this.importManagedResultLocked(latest,bytes);});
  }
  private async importManagedResultLocked(link:ResultLink,bytes:Buffer):Promise<UwDocument>{
    const scope={threadId:link.threadId,sourceKey:link.sourceKey},history=(await this.histories.read(scope))!,digest=hash(bytes);
    link.requestId??=resultCommitId(link.threadId,hash(link.targetPath),0);
    const candidate=await this.candidateFor(link,bytes),occurrence=(link.occurrence??0)+1,requestId=resultCommitId(link.requestId,digest,occurrence),fingerprint=hash(['codex-result',link.requestId,digest,occurrence]);
    const after=await this.sourceBytes(link.threadId,link.targetPath);if(after.canonical!==link.targetPath||hash(after.bytes)!==digest)throw failure(409,'返回结果正在更新，仍保留当前版本。');
    try{
      const result=await this.commitCandidate(link,candidate,requestId,fingerprint,history.currentVersionId);
      await this.updateResult(link,{observedHash:digest,occurrence,documentId:result.id,lastAppliedVersionId:result.historyVersionId,sourceExpectation:await this.sourceCommitter.currentSource(scope),candidateId:undefined,candidateDigest:undefined,conflict:undefined},result.id);return this.get(link.threadId,result.id,result.revision);
    }catch(error){
      const status=(error as {status?:number}).status;if(![403,409,413,415].includes(status??0))throw error;
      const message='Codex 修改结果已保留；当前文件或来源已变化，请预览后再应用。';
      await this.updateResult(link,{requestId:link.requestId,candidateId:candidate.id,candidateDigest:digest,conflict:message});
      const record=await this.record(link.threadId,history.versions[0].documentId);record.sourceError=message;await this.persist(record);return this.historyDto(record,history.currentVersionId);
    }
  }
  async applyResult(threadId:string,id:string,input:{requestId:string;resultRequestId:string;expectedVersionId:string;expectedCandidateId:string}):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    await this.assertThreadAccess(threadId);await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id);return this.exclusive(`${threadId}-result-commit-${recordSourceKey(record)}`,()=>this.applyResultLocked(threadId,id,input));
  }
  private async applyResultLocked(threadId:string,id:string,input:{requestId:string;resultRequestId:string;expectedVersionId:string;expectedCandidateId:string}):Promise<UwDocument>{
    await this.assertThreadAccess(threadId);const request=documentApplyResultSchema.parse(input),record=await this.record(threadId,id),scope=this.scope(record),fingerprint=hash({apply:request});
    const prior=await this.histories.request(scope,request.requestId,fingerprint);if(prior)return this.historyDto(record,prior.versionId);
    const ledger=await this.resultLedger(threadId,scope.sourceKey),link=ledger?.links.find(v=>v.requestId===request.resultRequestId);
    if(!link?.candidateId||!link.candidateDigest||link.candidateId!==request.expectedCandidateId)throw failure(409,'待应用结果已改变，请重新打开核对。');
    const candidate=await this.record(threadId,link.candidateId),result=await this.commitCandidate(link,candidate,request.requestId,fingerprint,request.expectedVersionId,true);
    await this.updateResult(link,{observedHash:link.candidateDigest,occurrence:(link.occurrence??0)+1,documentId:result.id,lastAppliedVersionId:result.historyVersionId,sourceExpectation:await this.sourceCommitter.currentSource(scope),candidateId:undefined,candidateDigest:undefined,conflict:undefined},result.id);return this.get(threadId,result.id,result.revision);
  }
  private async currentSources(records:RecordData[],byPath=false):Promise<Map<string,RecordData>>{
    const sources=new Map<string,RecordData>();
    for(const record of [...records].sort((a,b)=>(a.sourceSeenAt??a.updatedAt).localeCompare(b.sourceSeenAt??b.updatedAt)))sources.set(byPath?record.sourcePath:recordSourceKey(record),record);
    if(!byPath&&records.length)for(const ledger of await this.resultLedgers(records[0].threadId)){
      const accepted=records.find(record=>record.id===ledger.documentId&&recordSourceKey(record)===ledger.sourceKey);
      if(accepted)sources.set(ledger.sourceKey,accepted);
    }
    if(!byPath)for(const [key,record] of sources){const history=await this.histories.read(this.scope(record));if(history){const head=records.find(r=>r.id===history.versions[0].documentId);if(head)sources.set(key,head);}}
    return sources;
  }
  async list(threadId:string,background=false):Promise<{items:UwDocument[]}>{
    const blocked=new Map<string,string>();
    // Migration resolves all project roots and can create a session directory in Downloads
    // even when the legacy document itself lives elsewhere. Explicit opens still migrate it.
    const deferMigration=background&&process.platform==='darwin';
    if(!deferMigration&&this.options.sessionFiles&&!this.previewOnly){
      const current=await this.currentSources(await this.collectionRecords(threadId));
      for(const record of current.values())if(!record.sourceFileId)try{
        await this.migrations.ensure(threadId,record.id);
      }catch(error){
        if((error as {status?:number}).status!==409||!await this.sourceCommitter.pending(this.scope(record)))throw error;
        blocked.set(recordSourceKey(record),'上次保存存在冲突，已保留旧内容；请在版本历史中核对后再迁移。');
      }
    }
    const memberships=new Map<string,Membership>(),addedAt=new Map<string,string>();
    const all=await this.collectionRecords(threadId,memberships),records:RecordData[]=[];
    for(const record of all){
      const key=recordSourceKey(record),joined=memberships.get(key)?.addedAt;
      // Legacy implicit members have no admission row. Their original document
      // folder survives manifest replacements, later versions and history pruning.
      const created=joined??record.createdAt??(await lstat(this.folder(record.id))).birthtime.toISOString();
      const earliest=addedAt.get(key);
      if(!earliest||created<earliest)addedAt.set(key,created);
      const h=await this.histories.read(this.scope(record));
      if(!h||h.versions.some(v=>v.documentId===record.id))records.push(record);
    }
    const sources=await this.currentSources(records);
    records.sort((a,b)=>{
      const left=recordSourceKey(a),right=recordSourceKey(b);
      return addedAt.get(right)!.localeCompare(addedAt.get(left)!)||left.localeCompare(right)
        ||Number(b.id===sources.get(right)?.id)-Number(a.id===sources.get(left)?.id)
        ||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id);
    });
    return {items:records.map(record=>{
      const source=sources.get(recordSourceKey(record))!;
      return {...this.descriptor(record,record.revision,false),latestSourceId:source.id,sourceMissing:source.sourceMissing??false,sourceNotDownloaded:source.sourceNotDownloaded,sourceError:blocked.get(recordSourceKey(record))??source.sourceError};
    })};
  }
  async sessionSources(threads?:ReadonlySet<string>,options?:Parameters<SessionFileStore['entries']>[1]){return this.options.sessionFiles?.entries(threads,options)??[];}
  /** Managed snapshots across accessible sessions, including files removed from a space. */
  async library(threads?:ReadonlySet<string>,membersOnly=false,members?:Set<string>):Promise<UwDocument[]> {
    const ids=(await readdir(this.directory).catch(()=>[])).filter(id=>uuid.safeParse(id).success);
    const present=new Set(ids);for(const id of this.libraryRecords.keys())if(!present.has(id))this.libraryRecords.delete(id);
    const records:RecordData[]=[],allowed=new Map<string,Promise<boolean>>();let cursor=0;
    // Bound disk pressure, read each manifest once, reuse unchanged parsed metadata.
    await Promise.all(Array.from({length:Math.min(8,ids.length)},async()=>{
      for(let index=cursor++;index<ids.length;index=cursor++){
        const id=ids[index];
        try{
          const folder=this.folder(id),path=join(folder,'manifest.json');
          const [directory,info]=await Promise.all([lstat(folder),lstat(path)]);
          if(!directory.isDirectory()||!info.isFile())continue;
          const stamp=`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
          const cached=this.libraryRecords.get(id);
          const value=cached?.stamp===stamp?cached.record:JSON.parse(await readFile(path,'utf8')) as RecordData;
          uuid.parse(value.threadId);
          if(threads&&!threads.has(value.threadId))continue;
          if(value.version!==1||value.id!==id||value.transient)continue;
          // Recheck session access on EVERY list, even when metadata is cached.
          if(!allowed.has(value.threadId))allowed.set(value.threadId,Promise.resolve().then(()=>this.options.assertThread?.(value.threadId)).then(()=>true,()=>false));
          if(!await allowed.get(value.threadId))continue;
          this.descriptor(value,value.revision,false);records.push(value);
          this.libraryRecords.delete(id);
          if(info.size<=1024*1024)this.libraryRecords.set(id,{stamp,bytes:info.size,record:value});
          let bytes=[...this.libraryRecords.values()].reduce((sum,entry)=>sum+entry.bytes,0);
          for(const [key,entry] of this.libraryRecords){if(bytes<=8*1024*1024&&this.libraryRecords.size<=256)break;this.libraryRecords.delete(key);bytes-=entry.bytes;}
        }catch{/* Incomplete or invalid private records are not library entries. */}
      }
    }));
    // Ledgers and history heads belong to a single owner. Never collapse two
    // sessions sharing a path or resolve a head against another owner's ledger.
    const byThread=new Map<string,RecordData[]>();
    for(const record of records.sort((a,b)=>a.id.localeCompare(b.id))){
      const group=byThread.get(record.threadId)??[];
      group.push(record);byThread.set(record.threadId,group);
    }
    const result:UwDocument[]=[];
    for(const [threadId,group] of byThread){
      const inSpace=membersOnly||members?await this.memberRecords(threadId,group):[];
      if(members)for(const record of inSpace)members.add(record.id);
      const current=await this.currentSources(membersOnly?inSpace:group);
      for(const record of current.values())result.push(this.descriptor(record,record.revision,false));
    }
    return result;
  }

  /** Copy the selected immutable revision, not the original path (which may have moved). */
  async addFromLibrary(threadId:string,sourceThreadId:string,sourceId:string,requestId?:string):Promise<UwDocument>{
    uuid.parse(threadId);uuid.parse(sourceThreadId);uuid.parse(sourceId);
    await this.options.assertThread?.(threadId);await this.options.assertThread?.(sourceThreadId);
    const source=await this.record(sourceThreadId,sourceId);
    if(this.options.sessionFiles&&source.sourceFileId){if(threadId===sourceThreadId)return this.enroll(threadId,source.sourceFileId,randomUUID());const copy=await this.options.sessionFiles.admitPath(threadId,source.sourcePath,{requestId:requestId??randomUUID()});return this.enroll(threadId,copy.id,randomUUID());}
    if(threadId===sourceThreadId){await this.writeMembership(threadId,recordSourceKey(source),true);await this.upgradeSessionSource(threadId,sourceId);return this.get(threadId,sourceId);}
    if(this.options.sessionFiles){const bytes=await this.deliveryFile(sourceThreadId,sourceId),file=await this.options.sessionFiles.admitBytes(threadId,bytes.bytes,source.name,{requestId:requestId??randomUUID()});return this.enroll(threadId,file.id,randomUUID());}
    const id=importId(threadId,Buffer.from(`${source.id}:${source.revision}`),'library');
    const document=await this.exclusive(id,async()=>{
      try{return this.descriptor(await this.record(threadId,id));}catch(error){if((error as {status?:number}).status!==404)throw error;}
      const folder=this.folder(id);await mkdir(folder,{recursive:true,mode:0o700});
      try{
        const file=source.kind==='pdf'?'library-original.pdf':source.kind==='image'?'library-original.image':`library-original${/\.[a-zA-Z0-9]{1,16}$/.exec(source.name)?.[0]??'.bin'}`;
        await copyFile(this.file(source,source.revision),join(folder,file));await chmod(join(folder,file),0o600);
        const native=source.originalKind||source.notabilityFormat?`library-original.${source.originalKind??source.notabilityFormat}`:undefined;
        const sourceInk=await this.inkState(source,source.revision);
        const inkFile=source.revisions[String(source.revision)].inkFile?'ink-0.json':undefined;
        if(inkFile)await writeFile(join(folder,inkFile),JSON.stringify(sourceInk),{mode:0o600,flag:'wx'});
        if(native){await copyFile(source.notabilityFormat?join(this.folder(source.id),basename(source.originalFile!)):this.nativeFile(source,source.revision),join(folder,native));await chmod(join(folder,native),0o600);}
        const now=new Date().toISOString(),pageCount=source.revisions[String(source.revision)].pageCount??source.pageCount;
        const record:RecordData={version:1,id,threadId,name:source.name,kind:source.kind,pageCount,sourcePath:source.sourcePath,sourceExternal:false,
          lineageKey:hash(['library',threadId,sourceThreadId,recordSourceKey(source)]),revision:0,createdAt:now,updatedAt:now,sourceSeenAt:now,
          revisions:{'0':{file,...(inkFile?{inkFile}:{}),edits:[],pageCount,...annotationState(source,source.revision),...(native?{nativeFile:native}:{})}},saves:{},dispatches:{},
          ...(source.originalKind?{originalKind:source.originalKind,originalFile:native}:{}),...(source.notabilityFormat?{notabilityFormat:source.notabilityFormat,notabilityWarnings:source.notabilityWarnings,originalFile:native}:{})};
        await this.persist(record);return this.descriptor(record);
      }catch(error){await rm(folder,{recursive:true,force:true});throw error;}
    });
    await this.writeMembership(threadId,document.sourceKey!,true);return document;
  }
  private async observeMappedSource(current:RecordData,bytes:Buffer,identity:DocumentSourceExpectation|undefined,expectedVersionId:string){
    const office=current.originalKind?await this.officePreviews.read(bytes,current.name):undefined;
    if(current.originalKind&&office?.kind!==current.originalKind)throw failure(415,'Office 原文件格式已变化，请重新核对。');
    const info=office??(current.kind==='file'?{pageCount:0}:await this.execute<{pageCount:number}>({action:'inspect',input:current.sourcePath}));
    const revision=current.revision+1,file=`external-${randomUUID()}.background`,native=office?`external-${randomUUID()}.${office.kind}`:undefined;
    await writeFile(join(this.folder(current.id),file),office?await readFile(office.path):bytes,{mode:0o600,flag:'wx'});
    if(native)await writeFile(join(this.folder(current.id),native),bytes,{mode:0o600,flag:'wx'});
    clearSourceWarnings(current);current.revision=revision;current.pageCount=info.pageCount;current.sourceDigest=hash(bytes);current.sourceIdentity=identity;current.sourceObservation=JSON.stringify([expectedVersionId,identity,hash(bytes)]);current.updatedAt=new Date().toISOString();
    current.revisions[String(revision)]={file,...(native?{nativeFile:native}:{}),edits:[],sourceEdited:true,pageCount:info.pageCount,marks:[],comments:[]};
    try{return await this.publishRecord(current,{requestId:randomUUID(),fingerprint:hash(['external',current.sourcePath,hash(bytes),expectedVersionId]),expectedVersionId,cause:'external'});}
    finally{if(native){await rm(join(this.folder(current.id),native),{force:true});await rm(join(this.folder(current.id),file),{force:true});}}
  }
  /** New source bytes create a new snapshot; neither saved nor in-flight annotations are overwritten. */
  async refresh(threadId:string,background=false):Promise<{items:UwDocument[]}>{
    uuid.parse(threadId);await this.options.assertThread?.(threadId);
    return this.exclusive(`${threadId}-refresh`,async()=>{
      const records=await this.collectionRecords(threadId),members=new Set(records.map(recordSourceKey));
      const heads=await this.currentSources(records),results=(await this.resultLinks(threadId)).filter(link=>members.has(link.sourceKey)),targetPaths=new Set(results.map(value=>value.targetPath));
      // Legacy result assets have a separate path until Session migration.
      // Once mapped, only the current primary is authoritative.
      const legacy=await this.currentSources(records.filter(record=>!heads.get(recordSourceKey(record))?.sourceFileId),true);
      const sources=[...[...heads.values()].filter(record=>!!record.sourceFileId),...legacy.values()];
      for(const record of sources){
        if(background&&protectedOriginal(record))continue;
        const local=relative(this.directory,record.sourcePath);
        if(targetPaths.has(record.sourcePath)||record.sourceExternal===false||record.sourceExternal===undefined&&local!==''&&!local.startsWith('..')&&!isAbsolute(local))continue;
        try{
          if(record.sourceFileId&&await this.syncProjectOriginal(threadId,record.id,{background}))continue;
          const canonical=await this.canonicalSourcePath(threadId,record.sourcePath);
          if(await sourceNotDownloaded(canonical)){
            await this.exclusive(record.id,async()=>{
              const current=await this.record(threadId,record.id);
              if(current.sourcePath===record.sourcePath)await this.retainSourceSnapshot(current);
            });
            continue;
          }
          const {bytes}=await this.readCanonicalSource(canonical);
          const before=record.sourceDigest??hash(await readFile(record.originalFile?join(this.folder(record.id),record.originalFile):this.file(record,0)));
          const history=await this.histories.read(this.scope(record)),receipt=history?await this.sourceCommitter.currentSource(this.scope(record)):undefined;
          const expected=history?.versions[0].cause==='external'?before:receipt?.digest??before;
          const identity=history&&this.canWriteSource(record)?await this.sourceCommitter.inspectSource(canonical,{kind:record.originalKind||record.notabilityFormat?'file':record.kind}):undefined,known=history?.versions[0].cause==='external'?record.sourceIdentity:receipt??record.sourceIdentity;
          const changed=hash(bytes)!==expected,identityChanged=!!(identity&&known&&!sameSourceIdentity(identity,known));if(history&&!changed){
            if(record.sourceError||record.sourceMissing||record.sourceNotDownloaded||identityChanged)await this.exclusive(record.id,async()=>{
              const current=await this.record(threadId,record.id),scope=this.scope(current),head=await this.histories.read(scope);if(head?.currentVersionId!==history.currentVersionId)return;
              if(identityChanged){
                if(await this.sourceCommitter.pending(scope))return;
                const actual=await this.sourceCommitter.inspectSource(current.sourcePath,{kind:current.originalKind||current.notabilityFormat?'file':current.kind});if(actual.digest!==hash(bytes))return;
                current.sourceIdentity=actual;current.sourceDigest=actual.digest;await atomicHistoryJson(join(this.histories.folder(scope),'source.json'),actual);
              }
              clearSourceWarnings(current);await this.persist(current);
            });
            continue;
          }
          if(record.storageVersion===2&&history&&changed){
            await this.exclusive(record.id,async()=>{
              const current=await this.record(threadId,record.id),head=await this.histories.read(this.scope(current));if(!head)throw failure(409,'文件历史尚未初始化。');
              await this.observeMappedSource(current,bytes,identity,head.currentVersionId);
            });continue;
          }
          const imported=await this.import(threadId,bytes,record.name,canonical,{convertToPages:record.kind!=='file',preserveSeen:!changed,lineageKey:record.lineageKey,...(history&&changed?{sourceObservation:JSON.stringify([history.currentVersionId,identity]),identity:JSON.stringify(['external-observation',history.currentVersionId,canonical,hash(bytes),identity])}:{})});
          if(history&&changed)await this.publishRecord(await this.record(threadId,imported.id),{requestId:randomUUID(),fingerprint:hash(['external',canonical,hash(bytes)]),expectedVersionId:history.currentVersionId,cause:'external'});
          if(changed)await this.exclusive(`${threadId}-result-${recordSourceKey(record)}`,async()=>{
            const ledger=await this.resultLedger(threadId,recordSourceKey(record));
            if(ledger){ledger.documentId=imported.id;await this.persistResult(ledger);}
          });
        }catch(error){
          await this.exclusive(record.id,async()=>{
            const current=await this.record(threadId,record.id),before=JSON.stringify(current);
            current.sourceMissing=(error as {status?:number}).status===404;
            delete current.sourceNotDownloaded;
            current.sourceError=current.sourceMissing?sourceWarnings.missing:sourceWarnings.unreadable;
            if(JSON.stringify(current)!==before)await this.persist(current);
          });
        }
      }
      for(const link of results){
        if(background&&isMacDownloadsPath(link.targetPath))continue;
        try{await this.receiveRegisteredResult(link);}
        catch{/* Preserve the last valid asset while the agent writes, or if no result exists yet. */}
      }
      return this.list(threadId,background);
    });
  }
  async pageSizes(threadId:string,id:string,revision?:number,background=false):Promise<{pages:UwDocumentPageSize[]}>{
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    if(record.kind==='file')throw failure(415,'此文件可下载或交给 Codex，不支持页面预览。');
    const input=await this.historyAsset(record,revision,background)??(background?this.file(record,revision):await this.renderedFile(record,revision));
    const result=await this.execute<{pages:UwDocumentPageSize[]}>({action:'page-sizes',input});
    if(record.kind==='image'){
      const {size}=await stat(input);
      for(const page of result.pages)page.sourceBytes=size;
    }
    return result;
  }
  async page(threadId:string,id:string,page:number,revision?:number,background=false):Promise<UwDocumentPage>{
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    if(record.kind==='file')throw failure(415,'此文件可下载或交给 Codex，不支持页面预览。');
    const result=await this.execute<Omit<UwDocumentPage,'imageUrl'>>({action:'page',input:await this.historyAsset(record,revision,background)??(background?this.file(record,revision):await this.renderedFile(record,revision)),page:z.number().int().min(1).max(200).parse(page)});
    return {...result,imageUrl:`/api/uw/codex/sessions/${threadId}/documents/${id}/${background?'background/':''}pages/${page}/image?revision=${revision}`};
  }
  private async previewLease(record:RecordData,page:number,revision:number,background=false,quality:'preview'|'original'|'thumbnail'|'compact'='preview'){
    const key=background?this.backgroundRevision(record,revision):revision,input=await this.historyAsset(record,revision,background)??(background?this.file(record,revision):await this.renderedFile(record,revision));
    const compact=quality==='compact';
    const renderVersion=compact?':compact-v1':record.kind==='image'&&quality==='preview'?':image-preview-v2':'';
    return this.previewCache.lease({fileId:record.sourceFileId??record.id,version:`${this.previewOnly?'readonly':'m'}:${record.id}:${background?'background':'composite'}:${key}${renderVersion}`,page,quality:compact?'preview':quality},async temporary=>{
      await this.execute({action:'render',input,page,output:temporary,quality:compact?'preview':quality});
      if(compact){
        const png=await readFile(temporary),webp=await sharp(png).webp({quality:82}).toBuffer();
        if(webp.length<png.length)await writeFile(temporary,webp);
      }
      if((await stat(temporary)).size>MAX_BYTES)throw failure(413,'原图内容过大，请继续使用预览或下载原文件。');
    });
  }
  async png(threadId:string,id:string,page:number,revision?:number,background=false,quality:'preview'|'original'|'thumbnail'|'compact'='preview'){
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);await this.historyAsset(record,revision,background);this.file(record,revision);z.number().int().min(1).max(record.revisions[String(revision)].pageCount??record.pageCount).parse(page);
    if(!['preview','original','thumbnail','compact'].includes(quality)||quality==='compact'&&record.kind!=='image')throw failure(400,'图片质量无效。');
    if(quality==='original'){
      // High quality is the version's source, never another cached PNG/PDF.
      const input=await this.historyAsset(record,revision,background)??(background?this.file(record,revision):await this.renderedFile(record,revision)),bytes=await readFile(input);
      const mime=record.kind==='pdf'?'application/pdf':bytes[0]===255?'image/jpeg':bytes.subarray(8,12).toString()==='WEBP'?'image/webp':bytes.subarray(0,2).toString()==='BM'?'image/bmp':'image/png';
      return {bytes,mime,name:record.name};
    }
    const lease=await this.previewLease(record,page,revision,background,quality);try{
      const bytes=await readFile(lease.path),webp=quality==='compact'&&bytes.toString('ascii',8,12)==='WEBP';
      return {bytes,mime:webp?'image/webp':'image/png',name:`page-${page}.${webp?'webp':'png'}`};
    }finally{lease.release();}
  }
  async download(threadId:string,id:string,revision?:number){
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    // Original image formats are kept intact; edited image revisions are PNG.
    const bytes=await readFile(await this.historyAsset(record,revision)??await this.renderedFile(record,revision));
    if(record.kind==='file')return {bytes,mime:'application/octet-stream',name:record.name};
    const mime=record.kind==='pdf'?'application/pdf':bytes[0]===255?'image/jpeg':bytes.subarray(8,12).toString()==='WEBP'?'image/webp':bytes.subarray(0,2).toString()==='BM'?'image/bmp':'image/png';
    const extension=record.kind==='pdf'?'pdf':mime==='image/jpeg'?'jpg':mime==='image/webp'?'webp':mime==='image/bmp'?'bmp':'png';
    return {bytes,mime,name:record.name.replace(/\.[^.]+$/,'')+`-r${revision}.${extension}`};
  }
  async downloadOriginal(threadId:string,id:string){
    const record=await this.record(threadId,id);
    if(record.originalKind&&!record.originalFile)return {bytes:await readFile(await this.historyAsset(record,0,false,true)??this.nativeFile(record,0)),mime:this.officeMime(record.originalKind),name:record.name};
    if(!(record.originalKind||record.notabilityFormat)||!record.originalFile)return this.download(threadId,id,0);
    if(basename(record.originalFile)!==record.originalFile)throw failure(404,'文件记录无效。');
    return {bytes:await readFile(join(this.folder(id),record.originalFile)),mime:record.notabilityFormat?'application/octet-stream':this.officeMime(record.originalKind!),name:record.name};
  }
  private officeMime(kind:'doc'|'docx'|'ppt'|'pptx'|'xlsx'){
    return kind==='ppt'?'application/vnd.ms-powerpoint':kind==='doc'?'application/msword':kind==='docx'?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':kind==='pptx'?'application/vnd.openxmlformats-officedocument.presentationml.presentation':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  private nativeFile(record:RecordData,revision:number){
    this.file(record,revision);
    if(!record.originalKind)throw failure(415,'此文件无需 Office 原文编辑，请使用页面编辑工具。');
    const entry=record.revisions[String(revision)],nativeHistory=entry.nativeHistoryAsset??entry.historyAsset;if(nativeHistory)return join(this.histories.folder(this.scope(record)),uuid.parse(nativeHistory),entry.nativeHistoryBackground?'background':'native');
    if(entry.nativeSource&&record.sourceFileId)return record.sourcePath;
    const name=entry.nativeFile??record.originalFile;
    if(!name||basename(name)!==name)throw failure(404,'文件记录无效。');
    return join(this.folder(record.id),name);
  }
  async downloadNative(threadId:string,id:string,revision?:number){
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    return {bytes:await readFile(await this.historyAsset(record,revision,false,true)??this.nativeFile(record,revision)),mime:this.officeMime(record.originalKind!),name:record.name.replace(/\.[^.]+$/,'')+`-r${revision}.${record.originalKind}`};
  }
  async markdownImage(threadId:string,id:string,revision:number,ref:string,room:boolean){
    await this.assertThreadAccess(threadId);
    const record=await this.record(threadId,id),path=markdownImagePath(ref);
    if(!path||this.previewOnly&&revision!==0||record.kind!=='file'||textPreviewKind(record.name)!=='md'||record.sourceExternal===false||!isAbsolute(record.sourcePath))throw failure(404,'此文稿没有可访问的本地配图。');
    const asset=await this.historyAsset(record,revision)??this.file(record,revision);
    if(!await referencedMarkdownImage(asset,path))throw failure(404,'此版本未引用该配图。');
    const registry=this.options.sessionFiles;
    const linked=record.sourceFileId&&await registry?.linkedProjectPath(threadId,record.sourceFileId,record.legacySourcePath);
    const directory=await realpath(dirname(linked||record.sourcePath)).catch(()=>{throw failure(404,'文稿来源目录不可用。');});
    const target=join(directory,path);
    let filePath:string;
    if(room){
      const fileId=(await registry?.sourcePaths(threadId))?.get(target);
      if(!registry||!fileId)throw failure(403,'此配图尚未共享到当前房间。');
      filePath=(await registry.get(threadId,fileId)).path;
    }else{
      filePath=await realpath(target).catch(()=>{throw failure(404,'在文稿来源目录中未找到配图。');});
      const rel=relative(directory,filePath);
      if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||rel.split(sep).some(part=>part.startsWith('.')))throw failure(403,'配图超出了文稿目录。');
    }
    const file=await describeSourceFile(filePath);
    if(file.size>50*1024*1024)throw failure(413,'配图超过 50 MB。');
    const handle=await openSourceFile(file);
    try{
      const head=Buffer.alloc(12);const {bytesRead}=await handle.read(head,0,head.length,0);const mime=imageMime(head.subarray(0,bytesRead));
      if(!mime)throw failure(415,'此文件不是支持的位图。');
      return {...file,mime,disposition:'inline' as const};
    }finally{await handle.close();}
  }
  async textContent(threadId:string,id:string,revision?:number,offset=0):Promise<UwTextContent>{
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    const kind=record.kind==='file'?this.readableTextKind(record.name):undefined;
    if(!kind)throw failure(415,'此文件不支持文本预览。');
    const content=await readTextSlice(await this.historyAsset(record,revision)??this.file(record,revision),offset);
    return {threadId,documentId:id,revision,kind,...content};
  }
  async saveTextPart(threadId:string,id:string,input:unknown){
    const part=textSavePartSchema.parse(input);await this.assertThreadAccess(threadId);uuid.parse(id);const record=await this.record(threadId,id);await this.assertMember(record);
    if(record.kind!=='file'||!textEditableKind(record.name))throw failure(415,'此文件不支持文本编辑。');
    return saveTextParts(join(this.folder(id),'.text-saves',part.requestId),part,await this.currentRevision(record),text=>this.saveText(threadId,id,{requestId:part.requestId,revision:part.revision,text}));
  }
  async saveText(threadId:string,id:string,input:UwTextSave):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    const request=textSaveSchema.parse(input);uuid.parse(id);uuid.parse(threadId);await this.options.assertThread?.(threadId);
    return this.exclusive(id,async()=>{
      await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id),kind=record.kind==='file'?textEditableKind(record.name):undefined;
      if(!kind)throw failure(415,'此文件不支持文本编辑。');
      const history=await this.histories.read(this.scope(record));if(history)await this.hydrateHistory(record);
      const fingerprint=hash({kind:'text',request}),prior=record.saves[request.requestId];
      if(history){const receipt=await this.histories.request(this.scope(record),request.requestId,fingerprint);if(receipt)return this.historyDto(record,receipt.versionId);}
      if(prior){if(prior.hash!==fingerprint)throw failure(409,'此保存请求已用于其他修改。');return this.descriptor(record,prior.revision);}
      if(record.revision!==request.revision)throw failure(409,'文件已有新版本，请重新打开后编辑；当前修改仍保留。');
      if(record.revision>=MAX_DOCUMENT_REVISION)throw failure(409,'此文件版本过多，请下载后重新打开。');
      const bytes=encodeText(request.text,decodeText(await readFile(this.file(record,request.revision))));
      const revision=record.revision+1,filename=`revision-${revision}-${randomUUID()}.${kind}`,output=join(this.folder(id),filename);
      try{
        await writeFile(output,bytes,{mode:0o600,flag:'wx'});
        record.revision=revision;record.updatedAt=new Date().toISOString();
        record.revisions[String(revision)]={file:filename,edits:[],pageCount:0,sourceEdited:true};record.saves[request.requestId]={hash:fingerprint,revision};
        if(history)return await this.publishRecord(record,{requestId:request.requestId,fingerprint,expectedVersionId:history.currentVersionId,cause:'manual',writeSource:!!record.sourceFileId&&this.canWriteSource(record)});
        await this.persist(record);return this.descriptor(record);
      }catch(error){await rm(output,{force:true});throw error;}
    });
  }
  async content(threadId:string,id:string,revision?:number){
    const record=await this.record(threadId,id);revision??=await this.currentRevision(record);
    if(record.originalKind==='ppt')throw failure(415,'旧版 PPT 支持浏览与批注，请在 PowerPoint 或 WPS 中编辑原文。');
    if(record.originalKind==='doc')throw failure(415,'旧版 DOC 支持浏览与批注；正文请交给 Agent 或在 Word/WPS 中编辑。');
    return readOfficeContent(this.python,await this.historyAsset(record,revision,false,true)??this.nativeFile(record,revision),record.originalKind!,revision,join(dirname(this.worker),'uw-office-worker.py'));
  }
  async saveContent(threadId:string,id:string,input:UwOfficeSave):Promise<UwDocument>{
    const request=officeSaveSchema.parse(input);
    return this.saveOfficeRevision(threadId,id,request,hash({type:'office-content',...request}),async(record,native)=>{
      if(record.originalKind==='ppt')throw failure(415,'旧版 PPT 支持浏览与批注，请在 PowerPoint 或 WPS 中编辑原文。');
    if(record.originalKind==='doc')throw failure(415,'旧版 DOC 正文请交给 Agent 或在 Word/WPS 中编辑。');
      if(record.originalKind!=='xlsx'&&request.changes.some(c=>c.style&&Object.keys(c.style).length))throw failure(415,'此内容接口仅支持 XLSX 单元格样式；Word 排版请使用排版编辑器。');
      await officeContentWorker(this.python,{action:'save',kind:record.originalKind!,input:this.nativeFile(record,request.revision),output:native,changes:request.changes},join(dirname(this.worker),'uw-office-worker.py'));
    });
  }
  async exportOfficeCopy(threadId:string,id:string,input:UwOfficeSave){
    const request=officeSaveSchema.parse(input),record=await this.record(threadId,id);await this.assertMember(record);
    if(record.originalKind!=='xlsx')throw failure(415,'此接口仅导出 XLSX 草稿副本。');
    if(record.revision!==request.revision)throw failure(409,'文件已有新版本，请重新打开后生成副本。');
    const output=join(this.folder(id),`.copy-${randomUUID()}.xlsx`);
    try{await officeContentWorker(this.python,{action:'save',kind:'xlsx',input:this.nativeFile(record,request.revision),output,changes:request.changes},join(dirname(this.worker),'uw-office-worker.py'));return {bytes:await readFile(output),name:record.name};}finally{await rm(output,{force:true});}
  }
  /** The original rich editor upload endpoint accepts DOCX only. */
  async saveNative(threadId:string,id:string,input:{requestId:string;revision:number},bytes:Buffer):Promise<UwDocument>{
    return this.commitOfficeBytes(threadId,id,input,bytes,'office-native');
  }
  /** A configured editor may replace the contents of an existing DOCX or XLSX. */
  async saveEditedOfficeFile(threadId:string,id:string,input:{requestId:string;revision:number},bytes:Buffer):Promise<UwDocument>{
    return this.commitOfficeBytes(threadId,id,input,bytes,'office-editor');
  }
  private async commitOfficeBytes(threadId:string,id:string,input:{requestId:string;revision:number},bytes:Buffer,type:'office-native'|'office-editor'):Promise<UwDocument>{
    const request=nativeSaveRequest.parse(input);
    if(!Buffer.isBuffer(bytes)||!bytes.length)throw failure(400,'文档内容为空。');
    if(bytes.length>MAX_BYTES)throw failure(413,'文档超过 50 MB。');
    return this.saveOfficeRevision(threadId,id,request,hash({type,...request,bytes:hash(bytes)}),async(record,native)=>{
      const kind=record.originalKind;
      if(type==='office-native'&&kind!=='docx')throw failure(415,'编辑结果必须是有效的 DOCX 文件。');
      if(kind!=='docx'&&kind!=='xlsx')throw failure(415,'此编辑器只支持 DOCX 或 XLSX 文件。');
      detectOfficeKind(bytes,'edited.'+kind,{requireMainPartBinding:type==='office-editor'});
      await writeFile(native,bytes,{mode:0o600,flag:'wx'});
    });
  }
  /** Recover an existing native save without converting or executing it again. */
  async lookupNativeSave(threadId:string,id:string,input:{requestId:string;revision:number},content:{size:number;sha256:string}):Promise<UwDocument|undefined>{
    const request=nativeSaveRequest.parse(input);
    const fingerprint=z.object({size:z.number().int().min(1).max(MAX_BYTES),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(content);
    await this.assertThreadAccess(threadId);uuid.parse(id);
    let record:RecordData;
    try{record=await this.record(threadId,id);}catch(error){if((error as {status?:number}).status===404)return;throw error;}
    const prior=record.saves[request.requestId];if(!prior)return;
    if(prior.hash!==hash({type:'office-native',...request,bytes:fingerprint.sha256}))throw failure(409,'此保存请求已用于其他修改。');
    if(record.originalKind!=='docx')return;
    const history=await this.histories.read(this.scope(record));
    if(history){
      const version=await this.histories.request(this.scope(record),request.requestId,prior.hash);
      if(version){const payload=await this.readHistoryPayload(record,version.versionId);if(!payload.nativePath)return;const bytes=await readFile(payload.nativePath);if(bytes.length!==fingerprint.size||hash(bytes)!==fingerprint.sha256)return;return this.historyDto(record,version.versionId);}
    }
    // An absent or changed immutable native revision cannot acknowledge the save.
    let file;
    try{file=await open(this.nativeFile(record,prior.revision),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return;}
    try{
      const info=await file.stat();if(!info.isFile()||info.size!==fingerprint.size)return;
      const bytes=Buffer.alloc(fingerprint.size+1);let offset=0;
      while(offset<bytes.length){const read=await file.read(bytes,offset,bytes.length-offset,offset);if(!read.bytesRead)break;offset+=read.bytesRead;}
      if(offset!==fingerprint.size||hash(bytes.subarray(0,offset))!==fingerprint.sha256)return;
    }finally{await file.close();}
    return this.savedDescriptor(record,prior);
  }
  private savedDescriptor(record:RecordData,receipt:SaveReceipt):UwDocument{
    const metadata=receipt.resultMetadata;
    return this.descriptor(metadata?{...record,updatedAt:metadata.updatedAt,sourceMissing:metadata.sourceMissing,sourceError:metadata.sourceError}:record,receipt.revision);
  }
  private async saveOfficeRevision(threadId:string,id:string,request:{requestId:string;revision:number},fingerprint:string,writeNative:(record:RecordData,path:string)=>Promise<void>):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    uuid.parse(id);uuid.parse(threadId);await this.options.assertThread?.(threadId);
    return this.exclusive(id,async()=>{
      const record=await this.record(threadId,id);await this.assertMember(record);const history=await this.histories.read(this.scope(record));if(history)await this.hydrateHistory(record);
      if(history){const receipt=await this.histories.request(this.scope(record),request.requestId,fingerprint);if(receipt)return this.historyDto(record,receipt.versionId);}
      const prior=record.saves[request.requestId];
      if(prior){if(prior.hash!==fingerprint)throw failure(409,'此保存请求已用于其他修改。');return this.savedDescriptor(record,prior);}
      if(record.revision!==request.revision)throw failure(409,'文件已有新版本，请重新打开后编辑。');
      if(record.revision>=MAX_DOCUMENT_REVISION)throw failure(409,'此文件版本过多，请下载后重新打开。');
      this.nativeFile(record,request.revision);
      const revision=record.revision+1;
      const nativeName=`source-${revision}-${randomUUID()}.${record.originalKind}`,native=join(this.folder(id),nativeName);
      const pdfName=`revision-${revision}-${randomUUID()}.pdf`,output=join(this.folder(id),pdfName),temporary=join(this.folder(id),`.convert-${randomUUID()}`);
      try{
        await writeNative(record,native);
        if((await stat(native)).size>MAX_BYTES)throw failure(413,'编辑后的文件超过 50 MB。');
        const converted=await convertOfficeToPdf(native,temporary,record.originalKind!,{soffice:this.options.soffice});
        await rename(converted,output);
        const info=await this.execute<{kind:'pdf';pageCount:number}>({action:'inspect',input:output});
        for(const entry of Object.values(record.revisions))entry.pageCount??=record.pageCount;
        record.revision=revision;record.pageCount=info.pageCount;record.updatedAt=new Date().toISOString();
        record.revisions[String(revision)]={file:pdfName,nativeFile:nativeName,sourceEdited:true,edits:[],pageCount:info.pageCount};
        record.saves[request.requestId]={hash:fingerprint,revision,resultMetadata:{updatedAt:record.updatedAt,sourceMissing:record.sourceMissing??false,...(record.sourceError?{sourceError:record.sourceError}:{})}};
        if(history)return await this.publishRecord(record,{requestId:request.requestId,fingerprint,expectedVersionId:history.currentVersionId,cause:'manual',writeSource:!!record.sourceFileId&&this.canWriteSource(record)});
        await this.persist(record);return this.descriptor(record);
      }catch(error){await rm(native,{force:true});await rm(output,{force:true});throw error;}
      finally{await rm(temporary,{recursive:true,force:true});}
    });
  }
  private async draftState(record:RecordData,revision:number,input:UwDocumentDraft){
    const previous=annotationState(record,revision),oldInk=await this.inkState(record,revision);
    const ink=input.ink as UwDocumentInk|undefined;
    if(ink&&input.edits.some(value=>value.type!=='replaceText'))throw failure(400,'新增批注应写入对象层。');
    const layered=!!ink||!!record.revisions[String(revision)].inkFile;
    const additions=input.edits.map(value=>({...value,...(['ink','highlight','rect'].includes(value.type)||layered&&value.type!=='replaceText'?{id:value.id??randomUUID()}:{})}));
    // Older clients still append edits. Preserve their drawing order in the object layer.
    const appended=layered&&!ink?additions.filter(value=>value.type!=='replaceText'):[];
    const edits=layered?additions.filter(value=>value.type==='replaceText'):additions;
    const priorObjects=new Set(oldInk.objects.map(object=>object.id));
    const nextInk=inkSchema.parse(ink??{version:1,objects:[...oldInk.objects,...appended]});
    if(nextInk.objects.some(object=>object.page>record.pageCount))throw failure(400,'批注页码不存在。');
    const marks=[...previous.marks.filter(mark=>!priorObjects.has(mark.id)),...edits.flatMap(value=>{const mark=markForEdit(value,value.id!);return mark?[mark]:[];}),...nextInk.objects.flatMap(value=>{const mark=markForEdit(value,value.id);return mark?[mark]:[];})];
    const comments=input.comments??previous.comments;
    validateCommentState(marks,comments);
    if(Buffer.byteLength(JSON.stringify(nextInk))>450*1024)throw failure(413,'批注内容过多，请减少笔迹或文字。');
    return {layered,edits,nextInk,oldInk,marks,comments};
  }
  async save(threadId:string,id:string,input:UwDocumentSave):Promise<UwDocument>{
    await this.upgradeSessionSource(threadId,id);
    const request=documentSaveSchema.parse(input);uuid.parse(id);uuid.parse(threadId);
    await this.options.assertThread?.(threadId);
    return this.exclusive(id,async()=>{
      await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id),fingerprint=hash(request);
      const managed=!!request.writeSource||!!request.expectedVersionId||!!await this.histories.read(this.scope(record));
      let history:UwDocumentHistory|undefined;
      if(managed){
        await this.sourceCommitter.recover(this.scope(record));history=await this.ensureHistory(record);
        const receipt=await this.histories.request(this.scope(record),request.requestId,fingerprint);if(receipt)return this.historyDto(record,receipt.versionId);
        if(request.expectedVersionId&&request.expectedVersionId!==history.currentVersionId)throw failure(409,'文件已有新版本，请重新核对。');
        await this.hydrateHistory(record);
      }
      const prior=record.saves[request.requestId];
      if(record.kind==='file')throw failure(415,'此文件不支持页面批注。');
      if(prior){if(prior.hash!==fingerprint)throw failure(409,'此保存请求已用于其他修改。');return this.get(threadId,id,prior.revision);}
      if(record.revision!==request.revision)throw failure(409,'文件已有新版本，请重新打开后编辑。');
      if(record.revision>=MAX_DOCUMENT_REVISION)throw failure(409,'此文件版本过多，请下载后重新打开。');
      const revision=record.revision+1,filename=`revision-${revision}-${randomUUID()}.${record.kind==='pdf'?'pdf':'png'}`,output=join(this.folder(id),filename);
      const {layered,edits,nextInk,oldInk,marks,comments}=await this.draftState(record,request.revision,request);
      const inkFile=layered?`ink-${revision}-${randomUUID()}.json`:undefined;
      const inkPath=inkFile?join(this.folder(id),inkFile):undefined;
      try{
        if(inkPath){
          const json=JSON.stringify(nextInk);if(Buffer.byteLength(json)>450*1024)throw failure(413,'批注内容过多，请减少笔迹或文字。');
          await writeFile(inkPath,json,{mode:0o600,flag:'wx'});
        }
        if(edits.length||!layered){
          await this.execute({action:'save',input:this.file(record,request.revision),output,edits,marks,comments:layered?[]:comments});
          const info=await stat(output);if(info.size>MAX_BYTES)throw failure(413,'编辑后的文件超过 50 MB，请减少内容。');
        }
        const file=edits.length||!layered?filename:record.revisions[String(request.revision)].file;
        const oldText=new Map(oldInk.objects.filter(object=>object.type==='text').map(object=>[object.id,JSON.stringify(object)]));
        const changedText=nextInk.objects.filter(object=>object.type==='text'&&oldText.get(object.id)!==JSON.stringify(object));
        if(changedText.length)await this.execute({action:'validate',input:edits.length||!layered?output:this.file(record,request.revision),edits:changedText});
        record.revision=revision;record.updatedAt=new Date().toISOString();record.revisions[String(revision)]={file,...(file===record.revisions[String(request.revision)].file?{historyAsset:record.revisions[String(request.revision)].historyAsset,sessionSource:record.revisions[String(request.revision)].sessionSource,officePreviewKey:record.revisions[String(request.revision)].officePreviewKey,nativeHistoryBackground:record.revisions[String(request.revision)].nativeHistoryBackground}:{}),...(inkFile?{inkFile}:{}),edits,marks,comments,pageCount:record.pageCount,...(record.originalKind?{nativeFile:basename(this.nativeFile(record,request.revision)),nativeHistoryAsset:record.revisions[String(request.revision)].nativeHistoryAsset??record.revisions[String(request.revision)].historyAsset,nativeHistoryBackground:record.revisions[String(request.revision)].nativeHistoryBackground}:{})};record.saves[request.requestId]={hash:fingerprint,revision};
        if(history)return await this.publishRecord(record,{requestId:request.requestId,fingerprint,expectedVersionId:history.currentVersionId,cause:'manual',writeSource:request.writeSource});
        await this.persist(record);return {...this.descriptor(record),...(layered?{ink:nextInk}:{})};
      }catch(error){await rm(output,{force:true});if(inkPath)await rm(inkPath,{force:true});throw error;}

    });
  }
  async buildWordAssistance(threadId:string,id:string,input:WordAssistanceRequest,inline=false):Promise<CodexSendRequest>{
    const body=wordAssistanceRequestSchema.parse(input);await this.assertThreadAccess(threadId);uuid.parse(id);
    return this.exclusive(id,async()=>{
      const record=await this.record(threadId,id);await this.assertMember(record);
      if(record.originalKind!=='docx'&&record.originalKind!=='xlsx'||record.originalKind==='xlsx'&&!body.sheet||record.originalKind==='docx'&&!!body.sheet)throw failure(415,'此文档与实时协作快照不匹配。');
      const fingerprint=hash({wordAssistance:body}),prior=record.dispatches[body.requestId];
      if(prior){if(prior.hash!==fingerprint||!prior.wordAssistance)throw failure(409,'同一请求不能改用另一份正文或要求。');return prior.request;}
      if(Object.keys(record.dispatches).length>=1000)throw failure(409,'此文件请求过多，请先另存副本。');
      const text=await prepareWordAssistance(wordAssistanceFolder(this.folder(id),body.requestId),body,inline);
      const request={requestId:body.requestId,text,documentSource:{threadId,documentId:id}};record.dispatches[body.requestId]={hash:fingerprint,request,wordAssistance:true};await this.persist(record);return request;
    });
  }
  async fileAssistanceDirectory(threadId:string,id:string,requestId:string,targetThreadId:string):Promise<string[]>{
    await this.assertThreadAccess(threadId);uuid.parse(id);uuid.parse(requestId);uuid.parse(targetThreadId);
    const record=await this.record(threadId,id);await this.assertMember(record);
    if(record.dispatches[requestId]?.targetThreadId!==targetThreadId)throw failure(403,'文件请求不属于当前助手。');
    const link=(await this.resultLedger(threadId,recordSourceKey(record)))?.links.find(link=>link.requestId===requestId);
    if(!link)throw failure(404,'未找到此文件请求的结果目录。');
    return [dirname(link.targetPath)];
  }
  async wordAssistanceDirectory(threadId:string,id:string,requestId:string,targetThreadId:string):Promise<string[]>{
    const value=await this.wordAssistance(threadId,id,requestId);
    if(value.targetThreadId!==targetThreadId)throw failure(403,'文字建议不属于所选会话。');
    return [join(wordAssistanceFolder(this.folder(id),requestId),'output')];
  }
  async wordAssistance(threadId:string,id:string,requestId?:string,receipt?:WordReplyReceipt):Promise<WordAssistanceResult>{
    await this.assertThreadAccess(threadId);uuid.parse(id);if(requestId)uuid.parse(requestId);
    const record=await this.record(threadId,id);await this.assertMember(record);
    const selected=requestId??Object.entries(record.dispatches).filter(([,value])=>value.wordAssistance).at(-1)?.[0];
    if(!selected)return {status:'idle',suggestions:[]};
    if(!record.dispatches[selected]?.wordAssistance)throw failure(404,'此文档没有这次文字建议请求。');
    return {requestId:selected,...await readWordAssistance(wordAssistanceFolder(this.folder(id),selected),receipt)};
  }
  async buildDispatch(threadId:string,id:string,revision:number,input:{requestId:string;targetThreadId?:string;note?:string;focusPage?:number;draft?:UwDocumentDraft}):Promise<CodexSendRequest>{
    await this.upgradeSessionSource(threadId,id);
    const request=documentSendSchema.parse({...input,revision});uuid.parse(id);uuid.parse(threadId);
    await this.options.assertThread?.(threadId);
    return this.exclusive(id,async()=>{
      await this.assertMember(await this.record(threadId,id));const record=await this.record(threadId,id),fingerprint=hash(request),prior=record.dispatches[request.requestId];
      if(prior){if(prior.hash!==fingerprint)throw failure(409,'此发送请求已用于其他文件内容。');return prior.request;}
      const managedHistory=await this.histories.read(this.scope(record));if(managedHistory)await this.hydrateHistory(record);
      if(record.revision!==revision)throw failure(409,'文件已有新版本，请重新打开确认后发送。');
      if(request.focusPage!==undefined&&(record.kind!=='pdf'||request.focusPage>record.pageCount))throw failure(400,'文件页码无效，请重新确认当前页面。');
      if(Object.keys(record.dispatches).length>=1000)throw failure(409,'此文件发送记录过多，请重新打开副本。');
      const latestSourceRevision=Math.max(0,...Object.entries(record.revisions).filter(([key,entry])=>Number(key)<=revision&&entry.sourceEdited).map(([key])=>Number(key)));
      if(request.draft&&record.kind==='file')throw failure(415,'此文件不支持页面批注。');
      const draft=request.draft?await this.draftState(record,revision,request.draft):undefined;
      let edited=draft?join(this.folder(id),`dispatch-${request.requestId}-${fingerprint.slice(0,16)}.${record.kind==='pdf'?'pdf':'png'}`):await this.renderedFile(record,revision);
      if(draft){
        const temporary=edited+'.'+randomUUID()+'.'+(record.kind==='pdf'?'pdf':'png');
        try{
          await this.execute({action:'save',input:this.file(record,revision),output:temporary,edits:[...draft.edits,...draft.nextInk.objects],marks:draft.marks,comments:draft.comments});
          if((await stat(temporary)).size>MAX_BYTES)throw failure(413,'批注副本超过 50 MB，请减少内容。');
          await rename(temporary,edited);
        }finally{await rm(temporary,{force:true});}
      }
      let cleanPath:string|undefined,cleanBackground:string|undefined;
      if(managedHistory&&record.kind!=='file'){
        const bytes=await readFile(this.file(record,revision)),extension=record.kind==='pdf'?'pdf':bytes[0]===255?'jpg':bytes.subarray(8,12).toString()==='WEBP'?'webp':bytes.subarray(0,2).toString()==='BM'?'bmp':'png';
        cleanBackground=join(this.folder(id),`dispatch-${request.requestId}-clean.${extension}`);await writeFile(cleanBackground,bytes,{mode:0o600});cleanPath=cleanBackground;
        if(record.originalKind){cleanPath=join(this.folder(id),`dispatch-${request.requestId}-clean-native.${record.originalKind}`);await copyFile(this.nativeFile(record,revision),cleanPath);}
        const reference=join(this.folder(id),`dispatch-${request.requestId}-reference.${record.kind==='pdf'?'pdf':'png'}`);await copyFile(edited,reference);edited=reference;
      }
      const edits=draft?.edits??Object.entries(record.revisions).filter(([key])=>Number(key)>=latestSourceRevision&&Number(key)<=revision).flatMap(([,entry])=>entry.edits);
      const ink=draft?.nextInk??await this.inkState(record,revision);
      const pages=[...new Set([...edits,...ink.objects].map(edit=>edit.page))].sort((a,b)=>a-b);
      const summary=record.kind==='file'?'':editSummary(ink.objects.length?ink.objects:draft?.edits??record.revisions[String(revision)].edits,record.kind);
      const annotations=draft??annotationState(record,revision),byId=new Map(annotations.marks.map(mark=>[mark.id,mark]));
      const comments=annotations.comments.map((comment,index)=>{
        const regions=comment.markIds.map((id,regionIndex)=>{
          const mark=byId.get(id)!,r=mark.rect,percent=(value:number)=>`${Math.round(value*1000)/10}%`;
          return `区域 ${regionIndex+1}：第 ${mark.page} 页，${mark.type==='highlight'?'高亮':mark.type==='ink'?'圈画':'方框'}，左 ${percent(r.x)}、上 ${percent(r.y)}、宽 ${percent(r.width)}、高 ${percent(r.height)}`;
        });
        return `批注 ${index+1}：${comment.text}\n${regions.join('\n')}`;
      }).join('\n\n');
      const recipient=request.targetThreadId&&request.targetThreadId!==threadId?request.targetThreadId:undefined;
      const provenance=recipient?{documentSource:{threadId,documentId:id,kind:'file' as const}}:{};
      const link=(label:string,path:string)=>`[${label.replace(/[\r\n]/g,' ').replace(/[\\[\]]/g,'\\$&')}](<${path.replace(/[\r\n<>]/g,encodeURIComponent)}>)`;
      if(record.kind==='file'){
        const extension=/^\.[a-z0-9]{1,16}$/i.test(extname(record.name))?extname(record.name):'.bin',clean=join(this.folder(id),`dispatch-${request.requestId}-native${extension}`);await copyFile(edited,clean);
        const target=await this.ensureResultTarget(record,request.requestId);
        const dispatch:CodexSendRequest={...provenance,requestId:request.requestId,text:[request.note?.trim()||'请查看这份文件。',`文件：${link(record.name,clean)}`,...(this.canWriteSource(record)?[`${UW_FINAL_HOST_PATH_PREFIX}${JSON.stringify(record.sourcePath)}`]:[]),`Magic Space 结果回写：\n${UW_HISTORY_RESULT_PURPOSE}\n结果路径：${toolPath(target.targetPath)}\n请保持原文件格式，将有效修改写入结果路径；仅讨论内容时无需改写。`].join('\n\n')};
        record.dispatches[request.requestId]={hash:fingerprint,request:dispatch,...(recipient?{targetThreadId:recipient}:{})};await this.persist(record);return dispatch;
      }
      const introduction=request.note?.trim()||(record.originalKind?'请查看这份文件及其 PDF 预览。':record.kind==='pdf'?'请查看这份 PDF。':'请查看这张图片。');
      const editedName=record.originalKind||record.notabilityFormat?record.name.replace(/\.[^.]+$/,'')+'.pdf':record.name;
      const cleanKind=record.originalKind==='doc'||record.originalKind==='docx'?'Word':record.originalKind==='ppt'||record.originalKind==='pptx'?'PPT':record.originalKind==='xlsx'?'Excel':record.kind==='pdf'?'PDF':'图片';
      const files=managedHistory&&cleanPath?[`Magic Space 文件修改 v2`,`编辑底图（${cleanKind}）：${link(record.name,cleanPath)}`,`批注参考副本（${record.kind==='pdf'?'PDF':'图片'}）：${link(editedName,edited)}`,`${UW_FINAL_HOST_PATH_PREFIX}${this.canWriteSource(record)?JSON.stringify(record.sourcePath):'仅保存在 Magic Space'}`,UW_CLEAN_EDITING_RULE]:[`${draft?'批注副本':revision?'修改文件':'文件'}（${record.originalKind?(edits.length?'PDF 批注版':'PDF 预览'):record.kind==='pdf'?'PDF':'图片'}）：${link(editedName,edited)}`];
      if(!managedHistory&&record.notabilityFormat&&record.originalFile)files.push(`Notability 原文件：${link(record.name,join(this.folder(id),record.originalFile))}`);
      else if(!managedHistory&&record.originalKind&&record.originalFile){
        const native=this.nativeFile(record,revision),type=record.originalKind==='doc'||record.originalKind==='docx'?'Word':record.originalKind==='ppt'||record.originalKind==='pptx'?'PPT':'Excel';
        files.push(`${type} ${basename(native)===record.originalFile?'原文件':'修改版'}：${link(record.name,native)}`);
        if(basename(native)!==record.originalFile)files.push(`原文件：${link(record.name,join(this.folder(id),record.originalFile))}`);
      }
      else if(!managedHistory&&(revision||draft)&&record.sourcePath!==edited)files.push(`原文件：${link(record.name,record.lineageKey?this.file(record,0):record.sourcePath)}`);
      const target=await this.ensureResultTarget(record,request.requestId);
      const resultHint=`Magic Space 结果回写：\n${managedHistory?UW_HISTORY_RESULT_PURPOSE:UW_RESULT_PURPOSE}\n结果路径：${toolPath(target.targetPath)}\n请保持原文件格式；图片请用图片工具编辑后，将生成结果复制到此路径。不要覆盖上方的原始快照或批注版本。仅解释或讨论内容时无需改写。`;
      const view=request.focusPage?[`Magic Space view at send time: revision ${revision}, page ${request.focusPage} of ${record.pageCount}.`]:[];
      const text=[introduction,files.join('\n'),...(summary?[`最近修改：\n${summary}`]:[]),...(comments?[`区域批注（同一条批注适用于其列出的全部区域，位置按页面左上角起算）：\n${comments}`]:[]),...view,resultHint].join('\n\n');
      let attachmentIds:string[]|undefined;
      if(this.options.prepareImages){
        const paths=[],leases:Array<{release():void}>=[];
        try{
        const previews=request.focusPage?[request.focusPage,...pages.filter(p=>p!==request.focusPage)]:pages.length?pages:[1];
        for(const page of previews.slice(0,managedHistory?5:10)){
          if(cleanBackground){const output=cleanBackground+`-page-${page}.png`;await this.execute({action:'render',input:cleanBackground,page,output});paths.push(output);}
          if(draft||managedHistory){
            const output=edited+`-page-${page}.png`,temporary=output+'.'+randomUUID()+'.png';
            try{await this.execute({action:'render',input:edited,page,output:temporary});await rename(temporary,output);}finally{await rm(temporary,{force:true});}
            paths.push(output);
          }else{const lease=await this.previewLease(record,page,revision);leases.push(lease);paths.push(lease.path);}
        }
        attachmentIds=await this.options.prepareImages(paths);
        }finally{for(const lease of leases)lease.release();}
      }
      const dispatch:CodexSendRequest={...provenance,requestId:request.requestId,text,...(attachmentIds?.length?{attachmentIds}:{})};
      record.dispatches[request.requestId]={hash:fingerprint,request:dispatch,...(recipient?{targetThreadId:recipient}:{})};await this.persist(record);return dispatch;
    });
  }
}
