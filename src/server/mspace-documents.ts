import {createHash} from 'node:crypto';
import type {UwDocuments} from './uw/documents.js';
import type {UwDocument,UwOfficeSave} from '../shared/uw-documents.js';
import {MspaceShares} from './mspace-shares.js';
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const cleanError=(error:unknown)=>typeof (error as {status?:unknown})?.status==='number'?error as Error&{status:number}:fail(503,'主机文档操作失败，请保留修改后重试。');
/** Capability-bound views over the host's existing single-primary document pipeline. */
export class MspaceDocuments {
 constructor(readonly store:MspaceShares,private documents?:UwDocuments){}
 private async linked(id:string,token:string,fileId:string){
  const source=this.store.source(id,token,fileId);if(!source)return;
  if(!this.documents)throw fail(503,'此主机未启用原文档编辑。');
  const listed=await this.documents.list(source.threadId),item=listed.items.find(item=>item.id===source.documentId||source.sourceFileId&&item.sourceFileId===source.sourceFileId);
  if(!item)throw fail(410,'原文档已移出 M 空间，请联系发送者。');
  const doc=await this.documents.get(source.threadId,item.id);if(doc.sourceMissing)throw fail(410,'原文档暂不可用，请联系发送者。');if(doc.originalKind!=='docx')throw fail(415,'此原文档不支持 Word 编辑。');
  return {source,doc};
 }
 private async file(id:string,token:string,fileId:string,doc:UwDocument){
  const base=this.store.manifest(id,token).files.find(file=>file.id===fileId)!;
  const bytes=(await this.documents!.downloadNative(doc.threadId,doc.id,doc.revision)).bytes;
  return {file:{...base,size:bytes.length,sha256:hash(bytes),revision:doc.revision+1,mode:'live' as const,kind:'docx' as const,pageCount:doc.pageCount},bytes};
 }
 async manifest(id:string,token:string){
  const manifest=this.store.manifest(id,token),files=[];
  for(const file of manifest.files){const linked=await this.linked(id,token,file.id);files.push(linked?(await this.file(id,token,file.id,linked.doc)).file:file);}
  return {...manifest,files};
 }
 async read(id:string,token:string,fileId:string){const linked=await this.linked(id,token,fileId);return linked?this.file(id,token,fileId,linked.doc):this.store.read(id,token,fileId);}
 async content(id:string,token:string,fileId:string){
  const linked=await this.linked(id,token,fileId);if(!linked)throw fail(415,'此文件是共享副本，尚未连接原 Word。');
  const content=await this.documents!.content(linked.doc.threadId,linked.doc.id,linked.doc.revision);return {...content,revision:content.revision+1};
 }
 async preview(id:string,token:string,fileId:string,page:number,revision?:number){
  const linked=await this.linked(id,token,fileId);if(!linked)throw fail(415,'此文件没有原文档页面。');
  return this.documents!.png(linked.doc.threadId,linked.doc.id,page,revision===undefined?linked.doc.revision:revision-1);
 }
 private async edit(id:string,token:string,fileId:string,input:{requestId:string;revision:number;actor?:string;note?:string},fingerprint:string,write:(doc:UwDocument)=>Promise<UwDocument>){
  this.store.assertEdit(id,token);if(!this.store.source(id,token,fileId))throw fail(415,'此文件尚未连接原 Word。');
  const prior=this.store.beginEvent(id,token,{requestId:input.requestId,fileId,kind:'edit',actor:input.actor??'参与者',text:input.note??'保存 Word 修改',status:'pending'},fingerprint);
  if(prior?.status==='saved'&&prior.result)return prior.result;
  this.store.finishEvent(id,input.requestId,{status:'pending',error:undefined});let committed=false;
  try{
   const linked=await this.linked(id,token,fileId);if(!linked)throw fail(415,'此文件尚未连接原 Word。');
   const saved=await write(linked.doc);if(saved.sourceMissing||saved.sourceCommitState==='pending'||saved.sourceCommitState==='conflict'||saved.pendingResult)throw fail(409,'原文档保存待核对或冲突，请保留修改并在主机版本历史中处理。');
   committed=true;const file=(await this.file(id,token,fileId,saved)).file;this.store.finishEvent(id,input.requestId,{status:'saved',revision:file.revision,result:file});return file;
  }catch(error){const safe=cleanError(error);this.store.finishEvent(id,input.requestId,{status:committed?'uncertain':safe.status===409?'conflict':'failed',error:safe.message});throw safe;}
 }
 async saveContent(id:string,token:string,fileId:string,input:UwOfficeSave&{actor?:string;note?:string}){
  return this.edit(id,token,fileId,input,hash(JSON.stringify(input)),doc=>this.documents!.saveContent(doc.threadId,doc.id,{requestId:input.requestId,revision:input.revision-1,changes:input.changes}));
 }
 async write(id:string,token:string,fileId:string,revision:number,bytes:Buffer,requestId?:string){
  this.store.assertEdit(id,token);const source=this.store.source(id,token,fileId);if(!source)return this.store.write(id,token,fileId,revision,bytes);
  const sha=hash(bytes),seed=hash(JSON.stringify([id,fileId,revision,sha]));
  requestId??=[seed.slice(0,8),seed.slice(8,12),'4'+seed.slice(13,16),'a'+seed.slice(17,20),seed.slice(20,32)].join('-');
  return this.edit(id,token,fileId,{requestId,revision,actor:'网页或客户端'},hash(JSON.stringify({requestId,revision,sha})),doc=>this.documents!.saveNative(doc.threadId,doc.id,{requestId:requestId!,revision:revision-1},bytes));
 }
 comment(id:string,token:string,input:{requestId:string;fileId:string;actor:string;text:string}){
  this.store.beginEvent(id,token,{...input,kind:'comment',status:'posted'},hash(JSON.stringify(input)));return {posted:true};
 }
}
