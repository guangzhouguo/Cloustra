import {mkdir,readFile,open} from 'node:fs/promises';
import {join,extname,resolve} from 'node:path';import {createHash} from 'node:crypto';import {z} from 'zod';
import {sessionInputRequestSchema,type SessionInputRequest,type PreparedSessionInputs} from '../../shared/session-files.js';
import type {SessionFileStore} from './session-files.js';import type {CodexImages} from '../codex-images.js';import type {UwDocuments} from './documents.js';
import {atomicHistoryJson,historyError,historyJson,withHistoryLock} from './document-history.js';
const digest=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const fixedId=(value:string)=>{const h=digest(value);return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
interface Manifest {version:1;threadId:string;fingerprint:string;body:SessionInputRequest;prepared:PreparedSessionInputs}
/** Delivery snapshots are protected inputs, not preview cache or M version history. */
export class SessionFileInputs {
 private directory:string;
 constructor(private options:{dataDir:string;files:SessionFileStore;images:CodexImages;documents:UwDocuments}){this.directory=resolve(options.dataDir,'session-inputs');}
 private folder(threadId:string){return join(this.directory,z.string().uuid().parse(threadId));}
 async receipt(threadId:string,requestId:string):Promise<PreparedSessionInputs>{
  await this.options.documents.assertThreadAccess(threadId);z.string().uuid().parse(requestId);
  try{const manifest=await historyJson<Manifest>(join(this.folder(threadId),requestId,'manifest.json'));if(manifest.threadId!==threadId||manifest.prepared.requestId!==requestId)throw historyError(409,'附件准备记录不匹配。');return manifest.prepared;}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw historyError(404,'原附件准备结果尚未找到。');throw error;}
 }
 async prepare(threadId:string,input:SessionInputRequest):Promise<PreparedSessionInputs>{
  await this.options.documents.assertThreadAccess(threadId);const parsed=sessionInputRequestSchema.safeParse(input);if(!parsed.success)throw historyError(400,'附件准备参数无效。');const body=parsed.data,fingerprint=digest(JSON.stringify(body)),base=this.folder(threadId);
  return withHistoryLock(base,'prepare',async()=>{
   const folder=join(base,body.requestId);let prior:Manifest|undefined;
   try{prior=await historyJson<Manifest>(join(folder,'manifest.json'));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
   if(prior){if(prior.fingerprint!==fingerprint||prior.threadId!==threadId)throw historyError(409,'此准备请求已用于其他附件。');return prior.prepared;}
   const messagePath=join(base,'message-'+body.messageRequestId+'.json');let reservation:{requestId:string;fingerprint:string}|undefined;
   try{reservation=await historyJson(messagePath);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
   if(reservation&&(reservation.fingerprint!==fingerprint||reservation.requestId!==body.requestId))throw historyError(409,'这次消息已绑定另一份附件准备。');
   await atomicHistoryJson(messagePath,{requestId:body.requestId,fingerprint});await mkdir(folder,{recursive:true,mode:0o700});
   const prepared:PreparedSessionInputs={requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[],files:[]};
   for(const [index,documentId] of body.documentIds.entries()){
    const file=await this.options.documents.deliveryFile(threadId,documentId),ext=extname(file.name),path=join(folder,`file-${index}${/^\.[a-z0-9]{1,16}$/i.test(ext)?ext:'.bin'}`),hash=digest(file.bytes);
    try{const handle=await open(path,'wx',0o600);try{await handle.writeFile(file.bytes);await handle.sync();}finally{await handle.close();}}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;if(digest(await readFile(path))!==hash)throw historyError(409,'未完成准备的文件已有变化，请核对原操作。');}
    prepared.files.push({documentId,name:file.name,path,digest:hash});
   }
   for(const [index,id] of body.imageIds.entries())prepared.attachmentIds.push((await this.options.images.freeze(id,threadId,fixedId(JSON.stringify([threadId,body.requestId,index])))).id);
   await atomicHistoryJson(join(folder,'manifest.json'),{version:1,threadId,fingerprint,body,prepared} satisfies Manifest);return prepared;
  });
 }
 async resolveImages(threadId:string,messageRequestId:string,ids:string[]):Promise<string[]>{
  const base=this.folder(threadId);z.string().uuid().parse(messageRequestId);let reservation:{requestId:string};
  try{reservation=await historyJson(join(base,'message-'+messageRequestId+'.json'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return this.options.images.resolve(ids,threadId);throw e;}
  const prepared=await this.receipt(threadId,reservation.requestId);if(JSON.stringify(ids)!==JSON.stringify(prepared.attachmentIds))throw historyError(409,'消息图片与已准备内容不一致。');return this.options.images.resolve(ids,threadId);
 }
}
