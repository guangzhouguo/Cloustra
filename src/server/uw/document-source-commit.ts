import {observeWorker, type RuntimeObserver} from '../document-runtime.js';
import {constants} from 'node:fs';
import {access,copyFile,lstat,open,readFile,realpath,rename,rm,stat} from 'node:fs/promises';
import {basename,dirname,join,resolve,toNamespacedPath} from 'node:path';
import {syncDirectory,windowsScript} from '../../shared/private-files.mjs';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {textPreviewKind} from '../../shared/uw-documents.js';
import type {DocumentHistoryScope,UwDocumentHistory} from '../../shared/document-history.js';
import {DocumentHistoryStore,atomicHistoryJson,digestBytes,historyError,historyJson,withHistoryLock,type PreparedDocumentVersion} from './document-history.js';
export interface DocumentSourceExpectation {canonicalPath:string;digest:string;dev:number;ino:number;mode:number;format:'png'|'jpeg'|'webp'|'bmp'|'pdf'|'file';parentDev:number;parentIno:number}
export const sameSourceIdentity=(a:DocumentSourceExpectation,b:DocumentSourceExpectation)=>a.canonicalPath===b.canonicalPath&&a.dev===b.dev&&a.ino===b.ino&&a.parentDev===b.parentDev&&a.parentIno===b.parentIno;
type Phase='prepared'|'source-replaced'|'published'|'before-collect';
interface Journal {prepared:PreparedDocumentVersion;source?:DocumentSourceExpectation;temporary?:string;exportPath?:string;afterDigest?:string;afterIdentity?:{dev:number;ino:number}}
const MAX_BYTES=50*1024*1024;
const toolPath=(path:string)=>process.platform==='win32'&&/^[a-z]:[\\/]/i.test(path)&&path.length>=248?toNamespacedPath(path):path;
export class DocumentSourceCommitter {
 constructor(private options:{directory:string;history:DocumentHistoryStore;python:string;workerPath:string;onRuntime?:RuntimeObserver;fault?:(phase:Phase)=>Promise<void>}){}
 private folder(scope:DocumentHistoryScope){return this.options.history.folder(scope);}
 private async sourceBytes(path:string){
  const absolute=resolve(path);
  if(!(await lstat(absolute)).isFile())throw historyError(409,'原文件位置已改变，请重新打开核对。');
  const canonical=await realpath(absolute);
  const h=await open(canonical,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const before=await h.stat();if(!before.isFile()||before.size>MAX_BYTES&&!textPreviewKind(path))throw historyError(413,'原文件大小无效或超过 50 MB。');
   const bytes=await h.readFile(),after=await h.stat();if(bytes.length!==before.size||before.ino!==after.ino||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw historyError(409,'原文件读取时发生变化。');
   return {canonical,bytes,info:after,parent:await stat(dirname(canonical))};
  }finally{await h.close();}
 }
 async inspectSource(path:string,options:{kind?:'image'|'pdf'|'file'}={}):Promise<DocumentSourceExpectation>{
  const {canonical,bytes,info,parent}=await this.sourceBytes(path);
  const format=options.kind==='file'?'file':bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':bytes[0]===255&&bytes[1]===216?'jpeg':bytes.subarray(8,12).toString()==='WEBP'?'webp':bytes.subarray(0,2).toString()==='BM'?'bmp':bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))?'pdf':undefined;
  if(!format)throw historyError(415,'此来源格式不支持原文件回写。');
  return {canonicalPath:canonical,digest:digestBytes(bytes),dev:info.dev,ino:info.ino,mode:info.mode,format,parentDev:parent.dev,parentIno:parent.ino};
 }
 async currentSource(scope:DocumentHistoryScope):Promise<DocumentSourceExpectation|undefined>{try{return await historyJson(join(this.folder(scope),'source.json'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
 async pending(scope:DocumentHistoryScope):Promise<{transactionId:string;state:'pending'|'conflict'}|undefined>{
  let journal:Journal;try{journal=await historyJson(join(this.folder(scope),'commit.json'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  let state:'pending'|'conflict'='pending';
  if(journal.source)try{const actual=await this.inspectSource(journal.source.canonicalPath,{kind:journal.source.format==='file'?'file':undefined}),before=sameSourceIdentity(actual,journal.source)&&actual.digest===journal.source.digest&&!!(actual.mode&0o222),after=actual.digest===journal.afterDigest&&actual.dev===journal.afterIdentity?.dev&&actual.ino===journal.afterIdentity?.ino;
   if(actual.canonicalPath!==journal.source.canonicalPath||actual.parentDev!==journal.source.parentDev||actual.parentIno!==journal.source.parentIno||!before&&!after)state='conflict';
  }catch{state='conflict';}
  return {transactionId:journal.prepared.transactionId,state};
 }
 async discardConflict(scope:DocumentHistoryScope,transactionId:string){
  await withHistoryLock(this.folder(scope),'commit',async()=>{
   const pending=await this.pending(scope);if(!pending)return;if(pending.transactionId!==transactionId||pending.state!=='conflict')throw historyError(409,'待处理提交已改变，请重新核对。');
   const journal=await historyJson<Journal>(join(this.folder(scope),'commit.json'));
   if(journal.temporary&&journal.source&&dirname(journal.temporary)===dirname(journal.source.canonicalPath)&&/^\.mac-butler-[a-f0-9-]{36}\.tmp$/.test(basename(journal.temporary)))await rm(journal.temporary,{force:true});
   await rm(join(this.folder(scope),'commit.json'));
   await this.options.history.discardPrepared(scope,journal.prepared.transactionId);
  });
 }
 private async verify(source:DocumentSourceExpectation){
  const current=await this.inspectSource(source.canonicalPath,{kind:source.format==='file'?'file':undefined});
  if(current.canonicalPath!==source.canonicalPath||current.digest!==source.digest||current.dev!==source.dev||current.ino!==source.ino||current.parentDev!==source.parentDev||current.parentIno!==source.parentIno)throw historyError(409,'主机上的原文件已有变化，未覆盖。请重新核对。');
  if(!(current.mode&0o222))throw historyError(403,'主机上的原文件为只读，未保存覆盖。');
  await access(source.canonicalPath,constants.W_OK);return current;
 }
 private async worker(input:string,output:string,format:DocumentSourceExpectation['format']){
  await new Promise<void>((yes,no)=>{
   const child=spawn(this.options.python,[this.options.workerPath],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONNOUSERSITE:'1',PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});let result='',settled=false;
   observeWorker(child,'documents',this.options.onRuntime,'response');
   const end=(e?:Error)=>{
    if(settled)return;settled=true;clearTimeout(timer);
    if(e)return no(e);
    this.options.onRuntime?.(format==='pdf'?'documents':'layeredImages',true);
    yes();
   };
   const timer=setTimeout(()=>{child.kill('SIGKILL');end(historyError(503,'原文件导出超时。'));},45000);
   child.on('error',()=>end(historyError(503,'原文件导出组件不可用。')));child.stdin.on('error',()=>{});child.stderr.on('data',()=>{});
   child.stdout.on('data',v=>{result+=v;if(result.length>10000){child.kill();end(historyError(503,'导出响应无效。'));}});
   child.on('close',()=>{try{const parsed=JSON.parse(result);if(!parsed.ok)end(historyError(parsed.status??422,parsed.error??'原文件导出失败。'));else end();}catch{end(historyError(422,'原文件导出失败。'));}});
   child.stdin.end(JSON.stringify({action:'export-source',input:toolPath(input),output:toolPath(output),format}));
  });
 }
 private async sourceLock<T>(source:DocumentSourceExpectation|undefined,run:()=>Promise<T>){return source?withHistoryLock(join(this.options.directory,'.sources',digestBytes(source.canonicalPath)),'write',run):run();}
 async commit(input:{prepared:PreparedDocumentVersion;source?:DocumentSourceExpectation}):Promise<UwDocumentHistory>{
  const {prepared,source}=input,scope=prepared.scope;
  return withHistoryLock(this.folder(scope),'commit',()=>this.sourceLock(source,async()=>{
   await this.recoverLocked(scope);const done=await this.options.history.committed(prepared);if(done)return done;
   const head=await this.options.history.read(scope);if(head?.currentVersionId!==prepared.expectedVersionId)throw historyError(409,'文件已有新版本，未覆盖原文件。');
   if(head.currentVersionId===prepared.version.versionId)return this.options.history.publish(prepared);
   let temporary:string|undefined,recorded=false;
   try{
    const journal:Journal={prepared,source};
    if(source){
     await this.verify(source);
     if(source.format==='file'?prepared.payload.document.kind!=='file'&&!prepared.payload.nativePath:(prepared.payload.document.kind==='pdf')!==(source.format==='pdf'))throw historyError(415,'修改结果和原文件格式不匹配。');
     const exportPath=join(this.folder(scope),prepared.version.versionId,'source-export.'+source.format);
     if(source.format==='file')await copyFile(prepared.payload.nativePath??prepared.payload.compositePath,exportPath);else await this.worker(prepared.payload.compositePath,exportPath,source.format);
     const bytes=await readFile(exportPath);if(bytes.length>MAX_BYTES&&!textPreviewKind(source.canonicalPath))throw historyError(413,'导出原文件超过 50 MB。');
     temporary=join(dirname(source.canonicalPath),'.mac-butler-'+randomUUID()+'.tmp');const h=await open(temporary,'wx',source.mode&0o777);
     try{
      // NTFS replacement retains the temporary file's DACL. Copy the original
      // access rules before writing bytes instead of inheriting its parent's ACL.
      if(process.platform==='win32')windowsScript('$section=[System.Security.AccessControl.AccessControlSections]::Access;$source=[System.IO.File]::GetAccessControl($env:BUTLER_SOURCE_FILE,$section);$acl=New-Object System.Security.AccessControl.FileSecurity;$acl.SetSecurityDescriptorBinaryForm($source.GetSecurityDescriptorBinaryForm(),$section);[System.IO.File]::SetAccessControl($env:BUTLER_TEMP_FILE,$acl)',{env:{BUTLER_SOURCE_FILE:source.canonicalPath,BUTLER_TEMP_FILE:temporary}});
      await h.writeFile(bytes);await h.chmod(source.mode&0o777);await h.sync();
     }finally{await h.close();}
     const identity=await stat(temporary);Object.assign(journal,{temporary,exportPath,afterDigest:digestBytes(bytes),afterIdentity:{dev:identity.dev,ino:identity.ino}});
    }
    await atomicHistoryJson(join(this.folder(scope),'commit.json'),journal);recorded=true;await this.options.fault?.('prepared');
    return await this.finish(journal,true);
   }finally{if(!recorded){if(temporary)await rm(temporary,{force:true});await this.options.history.discardPrepared(scope,prepared.transactionId);}}
  }));
 }
 private async finish(journal:Journal,inject=false):Promise<UwDocumentHistory>{
  const {prepared,source}=journal,scope=prepared.scope;
  let written:DocumentSourceExpectation|undefined;
  if(source){
   const actual=await this.sourceBytes(source.canonicalPath).catch(()=>{throw historyError(409,'主机上的原文件位置或内容已改变，未覆盖。');});
   const digest=digestBytes(actual.bytes);
   if(actual.canonical!==source.canonicalPath||actual.parent.dev!==source.parentDev||actual.parent.ino!==source.parentIno)throw historyError(409,'原文件所在目录已改变，未覆盖。');
   const alreadyWritten=digest===journal.afterDigest&&actual.info.dev===journal.afterIdentity?.dev&&actual.info.ino===journal.afterIdentity?.ino;
   if(!alreadyWritten){
    if(digest!==source.digest)throw historyError(409,'主机上的原文件在提交后又有变化，已保留修改结果，未覆盖。');
    await this.verify(source);
    if(!journal.temporary||!journal.afterDigest||digestBytes(await readFile(journal.temporary))!==journal.afterDigest)throw historyError(409,'提交材料已改变，保留原文件。');
    await rename(journal.temporary,source.canonicalPath);
    syncDirectory(dirname(source.canonicalPath));
   }
   if(inject)await this.options.fault?.('source-replaced');
   written=await this.inspectSource(source.canonicalPath,{kind:source.format==='file'?'file':undefined});
   if(written.digest!==journal.afterDigest)throw historyError(409,'主机上的原文件在提交时又有变化，已保留结果，未覆盖新内容。');
  }
  const result=await this.options.history.publish(prepared);
  if(written)await atomicHistoryJson(join(this.folder(scope),'source.json'),written);
  if(inject)await this.options.fault?.('published');
  if(inject)await this.options.fault?.('before-collect');
  await this.options.history.collect(scope);await rm(join(this.folder(scope),'commit.json'),{force:true});if(journal.temporary)await rm(journal.temporary,{force:true});return result;
 }
 private async recoverLocked(scope:DocumentHistoryScope){
  let journal:Journal;try{journal=await historyJson(join(this.folder(scope),'commit.json'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  if(journal.prepared.scope.threadId!==scope.threadId||journal.prepared.scope.sourceKey!==scope.sourceKey)throw historyError(503,'提交记录不属于此文件。');
  await this.finish(journal);
 }
 async recover(scope:DocumentHistoryScope){
  // Ordinary history reads must not briefly exclude a writer when there is no recovery work.
  try{await historyJson(join(this.folder(scope),'commit.json'));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  await withHistoryLock(this.folder(scope),'commit',async()=>{let journal:Journal|undefined;try{journal=await historyJson(join(this.folder(scope),'commit.json'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
   if(journal)await this.sourceLock(journal.source,()=>this.recoverLocked(scope));
  });
 }
}
