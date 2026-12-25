import {observeWorker, type RuntimeObserver} from '../document-runtime.js';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {detectOfficeKind} from '../uw/office-preview.js';
import {readOfficeContent} from '../uw/office-content.js';
import {join,resolve} from 'node:path';
import {z} from 'zod';
import type {HostLibrary} from '../host-library.js';
import type {FileManager} from '../uw/file-manager.js';
import {openSourceFile,fileSourceVersion} from '../remote/source-file.js';
import {atomicHistoryJson,withHistoryLock} from '../uw/document-history.js';
import type {TaskFileEntry} from './dsh-butler-plugin/file-tools.js';

export type TaskFiles=TaskFileEntry[];
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const fileId=z.string().regex(new RegExp('^(?:library:'+uuid+':[1-9][0-9]{0,15}|agent:[0-9a-f]{64}|(?:saved|session):'+uuid+':'+uuid+')$'));
export const sharedFileIds=z.array(fileId).min(1).max(8).refine(ids=>new Set(ids).size===ids.length);
const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const fail=(code:string,status:number)=>Object.assign(Error(code),{code,status});
const maxFileSize=512*1024,maxTotal=2*1024*1024;
export const fileSummary=(files:TaskFiles)=>files.map(({id,name,size,sha256})=>({id,name,size,sha256}));
interface Readers {python:string;scripts:string;onRuntime?:RuntimeObserver}
async function documentText(name:string,bytes:Buffer,readers:Readers):Promise<string|undefined>{
 if(!/\.(pdf|docx|xlsx|pptx)$/i.test(name))return;
 const dir=await mkdtemp(join(tmpdir(),'butler-task-document-'));
 try{
  const path=join(dir,'snapshot');await writeFile(path,bytes,{mode:0o600});let text:string;
  if(/\.pdf$/i.test(name)){
   if(!bytes.subarray(0,1024).includes('%PDF-'))return;
   const job=promisify(execFile)(readers.python,[join(readers.scripts,'pdf-preview-worker.py'),path,'--text'],{timeout:15000,maxBuffer:maxFileSize});
   observeWorker(job.child,'documents',readers.onRuntime);
   text=(await job).stdout;
  }else{
   const kind=detectOfficeKind(bytes,name);if(!kind||kind==='doc')return;
   const doc=await readOfficeContent(readers.python,path,kind,0,join(readers.scripts,'uw-office-worker.py'));
   text=doc.sections.map(s=>[s.title,...s.blocks.map(b=>b.address?b.address+' '+b.text:b.text)].join('\n')).join('\n\n');
  }
  if(text.trim()&&Buffer.byteLength(text)<=maxFileSize)return text;
 }catch{/* Unsupported, scanned and encrypted files remain available as exact bytes. */}
 finally{await rm(dir,{recursive:true,force:true});}
}
export function saveFileBundle(dir:string,files:TaskFiles){
 const json=JSON.stringify(files),digest=hash(json),folder=join(dir,'task-file-snapshots'),path=join(folder,digest+'.json');
 mkdirSync(folder,{recursive:true,mode:0o700});
 if(!existsSync(path)){
  const temp=join(folder,randomUUID()+'.tmp');
  try{writeFileSync(temp,json,{flag:'wx',mode:0o600});renameSync(temp,path);}finally{rmSync(temp,{force:true});}
 }
 return digest;
}
export function loadFileBundle(dir:string,digest:string):TaskFiles{
 if(!/^[a-f0-9]{64}$/.test(digest))throw fail('TASK_FILE_SNAPSHOT_INVALID',409);
 const bytes=readFileSync(join(dir,'task-file-snapshots',digest+'.json'));
 if(hash(bytes)!==digest)throw fail('TASK_FILE_SNAPSHOT_INVALID',409);
 return JSON.parse(bytes.toString('utf8'));
}

/** The browser submits registry IDs only. The stored selection and bytes survive exact create retries. */
export class AgentFileLibrary{
 private readonly pending=new Map<string,{selection:string;result:Promise<TaskFiles>}>();
 constructor(private manager:Pick<FileManager,'hostCatalog'|'download'>|undefined,private dir:string,
  private readers:Readers={python:resolve('.local/pdf-editor-venv/bin/python'),scripts:resolve('scripts')},
  private library?:Pick<HostLibrary,'list'|'source'>){}
 async list(q:string,offset:number){
  // One offset across two catalogs. The recent view includes files inside folders and excludes trash.
  const host=await this.library?.list({view:'recent',q,offset});
  const items=(host?.items??[]).map(file=>({id:'library:'+file.id+':'+file.revision,name:file.name,type:file.type,available:file.size<=maxFileSize}));
  if(host?.nextOffset!=null||!this.manager)return {items,nextOffset:host?.nextOffset??null};
  const registered=await this.manager.hostCatalog(q,Math.max(0,offset-(host?.total??0)));
  items.push(...registered.items.slice(0,60-items.length).map(({id,name,type,available})=>({id,name,type,available})));
  return {items,nextOffset:offset+items.length<(host?.total??0)+registered.total?offset+items.length:null};
 }
 async freeze(requestId:string,raw:string[]):Promise<TaskFiles>{
  const ids=sharedFileIds.parse(raw);z.string().uuid().parse(requestId);
  const selection=JSON.stringify(ids),inFlight=this.pending.get(requestId);
  if(inFlight){if(inFlight.selection!==selection)throw fail('TASK_FILE_SELECTION_CHANGED',409);return inFlight.result;}
  const result=this.capture(requestId,ids);this.pending.set(requestId,{selection,result});
  try{return await result;}finally{this.pending.delete(requestId);}
 }
 private source(id:string){
  if(id.startsWith('library:')){
   const [,key,revision]=id.split(':');
   if(!this.library||!Number.isSafeInteger(Number(revision)))throw fail('TASK_FILE_NOT_FOUND',404);
   return this.library.source(key,Number(revision));
  }
  if(!this.manager)throw fail('TASK_FILE_NOT_FOUND',404);
  return this.manager.download(undefined,id);
 }
 private async capture(requestId:string,ids:string[]):Promise<TaskFiles>{
  const requests=join(this.dir,'task-file-selections'),path=join(requests,requestId+'.json');
  return withHistoryLock(requests,requestId,async()=>{
   let previous:{ids:string[];digest:string}|undefined;
   try{previous=JSON.parse(await readFile(path,'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
   if(previous){
    if(JSON.stringify(ids)!==JSON.stringify(previous.ids))throw fail('TASK_FILE_SELECTION_CHANGED',409);
    return loadFileBundle(this.dir,previous.digest);
   }
   const files:TaskFiles=[];let total=0;
   for(const id of ids){
    const source=await this.source(id);
    total+=source.size;
    if(!Number.isSafeInteger(source.size)||source.size<0||source.size>maxFileSize||total>maxTotal)throw fail('TASK_FILE_SIZE_LIMIT',413);
    let bytes:Buffer;
    if(source.bytes)bytes=Buffer.from(source.bytes);
    else{
     const handle=await openSourceFile(source);
     try{
      bytes=Buffer.alloc(source.size);
      let n=0;
      while(n<bytes.length){const {bytesRead}=await handle.read(bytes,n,bytes.length-n,n);if(!bytesRead)throw fail('TASK_FILE_CHANGED',409);n+=bytesRead;}
      const info=await handle.stat();
      if(info.size!==bytes.length||source.expectedFileVersion&&fileSourceVersion(info)!==source.expectedFileVersion)throw fail('TASK_FILE_CHANGED',409);
     }finally{await handle.close();}
    }
    const sha256=hash(bytes);
    if(bytes.length!==source.size||source.expectedSha256&&sha256!==source.expectedSha256)throw fail('TASK_FILE_CHANGED',409);
    const extractedText=await documentText(source.name,bytes,this.readers);
    files.push({...(extractedText!==undefined?{extractedText}:{}),id:'F'+(files.length+1),name:source.name,size:bytes.length,sha256,data:bytes.toString('base64')});
   }
   await atomicHistoryJson(path,{ids,digest:saveFileBundle(this.dir,files)});return files;
  });
 }
}
