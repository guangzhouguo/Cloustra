import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {atomicHistoryJson,historyJson,withHistoryLock,historyError} from './document-history.js';
import type {UwDocument} from '../../shared/uw-documents.js';
import type {z} from 'zod';
import type {textSavePartSchema} from '../../shared/remote/documents.js';
type Part=z.infer<typeof textSavePartSchema>;
interface State {revision:number;next:number;final?:number;document?:UwDocument}
interface StoredPart {digest:string;final:boolean;text?:string}
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';

/** The per-message budget bounds transport memory, not document size. Each part
 * is durable before acknowledgement; only the complete save changes history. */
export async function saveTextParts(folder:string,part:Part,currentRevision:number,commit:(text:string)=>Promise<UwDocument>){
 return withHistoryLock(folder,'save',async()=>{
  const stateFile=join(folder,'state.json');let state:State;
  try{state=await historyJson<State>(stateFile);}catch(error){if(!absent(error))throw error;if(currentRevision!==part.revision)throw historyError(409,'文件已有新版本，请重新打开后编辑；当前修改仍保留。');state={revision:part.revision,next:0};await atomicHistoryJson(stateFile,state);}
  if(state.revision!==part.revision||part.index>state.next||state.final!==undefined&&part.index>state.final)throw historyError(409,'保存分段顺序或版本不匹配，请使用同一次保存重试。');
  const file=join(folder,part.index+'.json'),fingerprint=digest(part.text);let stored:StoredPart|undefined;
  try{stored=await historyJson<StoredPart>(file);}catch(error){if(!absent(error))throw error;}
  if(stored&&(stored.digest!==fingerprint||stored.final!==part.final))throw historyError(409,'此保存分段已用于其他内容。');
  if(!stored)await atomicHistoryJson(file,{digest:fingerprint,final:part.final,text:part.text});
  if(part.index===state.next){state.next++;if(part.final)state.final=part.index;await atomicHistoryJson(stateFile,state);}
  if(!part.final)return {requestId:part.requestId,index:part.index,accepted:true as const};
  if(!state.document){
   const texts:string[]=[];for(let index=0;index<state.next;index++){const value=await historyJson<StoredPart>(join(folder,index+'.json'));if(typeof value.text!=='string'||digest(value.text)!==value.digest)throw historyError(409,'保存分段尚未完整，请核对后重试。');texts.push(value.text);}
   state.document=await commit(texts.join(''));await atomicHistoryJson(stateFile,state);
  }
  // Keep compact retry proofs, not a second permanent copy of the document.
  for(let index=0;index<state.next;index++){const path=join(folder,index+'.json'),value=await historyJson<StoredPart>(path);if(value.text!==undefined)await atomicHistoryJson(path,{digest:value.digest,final:value.final});}
  return {requestId:part.requestId,index:part.index,accepted:true as const,document:state.document};
 });
}
