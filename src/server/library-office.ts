import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {LIBRARY_WORKSPACE_ID} from '../shared/office-workspace.js';
import {LIBRARY_TEXT_LIMIT,LIBRARY_IMAGE_LIMIT,libraryImageFormat,libraryTextKind,type LibraryEntry} from '../shared/host-library.js';
import type {RuntimeObserver} from './document-runtime.js';
import {inspectLibraryImage,saveLibraryImage} from './library-image.js';
import {decodeText,encodeText} from './uw/text-content.js';
import type {UwDocument,UwOfficeSave,UwTextContent,UwTextSave} from '../shared/uw-documents.js';
import type {HostLibrary} from './host-library.js';
import {openSourceFile} from './remote/source-file.js';
import {detectOfficeKind} from './uw/office-preview.js';
import {officeContentWorker,readOfficeContent} from './uw/office-content.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const sha=(input:Buffer|string)=>createHash('sha256').update(input).digest('hex');
const limit=50*1024*1024;
const format=(entry:LibraryEntry)=>{
 const kind=/\.docx$/i.test(entry.name)?'docx':/\.xlsx$/i.test(entry.name)?'xlsx':undefined;
 if(entry.kind!=='file'||!kind)throw fail(415,'文件库原件编辑支持 DOCX 和 XLSX。');
 if(entry.size>limit)throw fail(413,'原件超过编辑器的 50 MiB 上限，可在文件库下载。');
 return kind;
};
function classify(entry:LibraryEntry){
 if(entry.kind!=='file')throw fail(415,'请选择文件库中的文件。');
 const text=libraryTextKind(entry.name),image=libraryImageFormat(entry.name);
 if(text){if(entry.size>LIBRARY_TEXT_LIMIT)throw fail(413,'文本原件超过 128 KiB。');return 'text';}
 if(image){if(entry.size>LIBRARY_IMAGE_LIMIT)throw fail(413,'图片超过 50 MiB。');return 'image';}
 format(entry);return 'office';
}
function descriptor(entry:LibraryEntry):UwDocument{
 const category=classify(entry),url=`/api/uw/codex/sessions/${LIBRARY_WORKSPACE_ID}/documents/${entry.id}/native/download?revision=${entry.revision}`;
 const base={threadId:LIBRARY_WORKSPACE_ID,id:entry.id,name:entry.name,revision:entry.revision,updatedAt:entry.updatedAt,sourcePath:'',nativeDownloadUrl:url,downloadUrl:url};
 if(category==='image')return {...base,kind:'image',pageCount:1};
 if(category==='text')return {...base,kind:'file',pageCount:0,textKind:libraryTextKind(entry.name),textEditing:true};
 const kind=format(entry);return {...base,kind:'file',pageCount:0,originalKind:kind,nativeEditing:kind==='docx',visualEditing:kind==='docx',originalDownloadUrl:url};
}
function textFormat(bytes:Buffer){
 const form=decodeText(bytes);
 if(!encodeText(form.text,form).equals(bytes))throw fail(415,'文本含有混合换行，无法无损编辑原件。');
 if(Buffer.byteLength(form.text,'utf8')>LIBRARY_TEXT_LIMIT)throw fail(413,'文本解码后超过 128 KiB。');
 return form;
}
type Save={revision:number;requestId:string};
const nativeFingerprint=(type:'native'|'onlyoffice',content:{sha256:string;size:number})=>sha(JSON.stringify([type,content.sha256,content.size]));
/** Stateless editor view on a host-library entry. No companion UW document,
 * writable source path or second history exists. Only a worker's temporary
 * conversion inputs/outputs are disposable; CAS happens at the catalog. */
export class LibraryOfficeDocuments{
 constructor(private library:HostLibrary,private python:string,private worker:string,private changed?:()=>void,private onRuntime?:RuntimeObserver){}
 private async bytes(entry:LibraryEntry){
  const category=classify(entry);
  const source=await this.library.source(entry.id,entry.revision),handle=await openSourceFile(source);
  try{
   const bytes=await handle.readFile();
   if(bytes.length!==entry.size||sha(bytes)!==source.expectedSha256)throw fail(409,'文件内容校验失败，请重开原件。');
   if(category==='office')detectOfficeKind(bytes,entry.name,{requireMainPartBinding:true});
   else if(category==='image')await inspectLibraryImage(bytes,entry.name);
   else textFormat(bytes);
   return bytes;
  }finally{await handle.close();}
 }
 private async entry(id:string,revision?:number){
  const entry=await this.library.entry(id);classify(entry);
  if(revision!==undefined&&entry.revision!==revision)throw fail(409,'文件库原件已有新版本，请重新打开；你的修改未覆盖原件。');
  return entry;
 }
 async get(id:string,revision?:number){
  const entry=await this.entry(id,revision);await this.bytes(entry);return descriptor(entry);
 }
 async download(id:string,revision?:number){
  const entry=await this.entry(id,revision),bytes=await this.bytes(entry);
  const category=classify(entry);
  if(category!=='office')return {bytes,name:entry.name,mime:category==='text'?'text/plain':'image/'+libraryImageFormat(entry.name)};
  return {bytes,name:entry.name,mime:'application/vnd.openxmlformats-officedocument.'+(format(entry)==='docx'?'wordprocessingml.document':'spreadsheetml.sheet')};
 }
 async text(id:string,revision?:number,offset=0):Promise<UwTextContent>{
  const entry=await this.entry(id,revision),kind=libraryTextKind(entry.name);
  if(!kind)throw fail(415,'请选择支持的纯文本或 Markdown 文件。');
  if(offset!==0)throw fail(400,'文件库文本不支持非零读取位置。');
  const form=decodeText(await this.bytes(entry));
  return {threadId:LIBRARY_WORKSPACE_ID,documentId:id,revision:entry.revision,kind,text:form.text,encoding:form.encoding,offset:0,totalBytes:entry.size};
 }
 async saveText(owner:string,guard:()=>void,id:string,request:UwTextSave){
  if(Buffer.byteLength(request.text,'utf8')>LIBRARY_TEXT_LIMIT)throw fail(413,'修改后的文本超过 128 KiB。');
  if(/[\ud800-\udfff]/u.test(request.text))throw fail(415,'文本包含无法编码的字符。');
  const saved=await this.library.editOriginal(owner,request.requestId,{id,revision:request.revision},sha(JSON.stringify(['text',request.text])),async entry=>{
   if(!libraryTextKind(entry.name))throw fail(415,'此原件不是受支持的文本。');
   const form=decodeText(await this.bytes(entry)),bytes=encodeText(request.text,form);
   if(bytes.length>LIBRARY_TEXT_LIMIT)throw fail(413,'按原编码保存后超过 128 KiB。');
   return bytes;
  },guard);this.changed?.();return descriptor(saved);
 }
 private async withInput<T>(entry:LibraryEntry,run:(input:string,output:string)=>Promise<T>){
  format(entry);
  const bytes=await this.bytes(entry),directory=await mkdtemp(join(this.library.directory,'.office-'));
  try{
   const suffix='.'+format(entry),input=join(directory,'input'+suffix);
   await writeFile(input,bytes,{mode:0o600});return await run(input,join(directory,'edited'+suffix));
  }finally{await rm(directory,{recursive:true,force:true});}
 }
 async content(id:string,revision?:number){
  const entry=await this.entry(id,revision);
  return this.withInput(entry,input=>readOfficeContent(this.python,input,format(entry),entry.revision,this.worker));
 }
 async saveContent(owner:string,guard:()=>void,id:string,request:UwOfficeSave){
  const saved=await this.library.editOriginal(owner,request.requestId,{id,revision:request.revision},sha(JSON.stringify(['content',request.changes])),entry=>this.withInput(entry,async(input,output)=>{
   await officeContentWorker(this.python,{action:'save',input,output,kind:format(entry),changes:request.changes},this.worker);
   const bytes=await readFile(output);this.validateResult(entry,bytes);return bytes;
  }),guard);this.changed?.();return descriptor(saved);
 }
 private validateResult(entry:LibraryEntry,bytes:Buffer){
  if(bytes.length>limit)throw fail(413,'保存结果超过编辑器的 50 MiB 上限。');
  detectOfficeKind(bytes,entry.name,{requireMainPartBinding:true});
 }
 async saveBytes(owner:string,guard:()=>void,id:string,request:Save,bytes:Buffer,type:'native'|'onlyoffice'){
  if(bytes.length>limit)throw fail(413,'保存结果超过编辑器的 50 MiB 上限。');
  const fingerprint=nativeFingerprint(type,{size:bytes.length,sha256:sha(bytes)});
  const saved=await this.library.editOriginal(owner,request.requestId,{id,revision:request.revision},fingerprint,async entry=>{
   if(type==='native'&&libraryImageFormat(entry.name)){
    return saveLibraryImage(await this.bytes(entry),bytes,entry.name,{python:this.python,script:join(dirname(this.worker),'paint-patch.py'),directory:this.library.directory,onRuntime:this.onRuntime});
   }
   const kind=format(entry);
   if(type==='native'&&kind!=='docx')throw fail(415,'此入口只保存 DOCX。');
   this.validateResult(entry,bytes);return bytes;
  },guard);this.changed?.();return descriptor(saved);
 }
 async lookupNative(owner:string,id:string,request:Save,content:{sha256:string;size:number}){
  const saved=await this.library.lookupOriginal(owner,request.requestId,{id,revision:request.revision},nativeFingerprint('native',content));
  return saved&&descriptor(saved);
 }
 onlyOffice(owner:string,guard:()=>void){
  return {
   assertThreadAccess:async(threadId:string)=>{guard();if(threadId!==LIBRARY_WORKSPACE_ID)throw fail(403,'无权打开其他文档空间。');},
   history:async(_thread:string,id:string)=>{guard();format(await this.entry(id));},
   get:(_thread:string,id:string)=>this.get(id),downloadNative:(_thread:string,id:string,revision?:number)=>this.download(id,revision),
   saveEditedOfficeFile:(_thread:string,id:string,request:Save,bytes:Buffer)=>this.saveBytes(owner,guard,id,request,bytes,'onlyoffice'),
  };
 }
}
