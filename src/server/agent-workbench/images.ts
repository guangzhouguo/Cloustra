import {createHash} from 'node:crypto';
import {mkdirSync,statSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import type {ServerMessage} from '../../shared/agent-workbench.js';
import {decodeImageDataUrl} from '../session-images.js';

/** Fields from the native ImageGenerationItem; never forward result bytes or prompts. */
export interface NativeGeneratedImage {
 id:string;status?:string;savedPath?:string;result?:string;
 failure?:{type?:string}|null;
}
export function generatedImageMessage(item:NativeGeneratedImage,turnId:string,directory:string):ServerMessage {
 const message:ServerMessage={id:item.id,role:'assistant',kind:'imageGeneration',text:'',turnId};
 if(item.status!=='completed'){
  message.text=item.status==='failed'?(item.failure?.type==='usageLimitExceeded'?'图片生成额度暂不可用。':'图片生成失败。'):'正在生成图片…';
  return message;
 }
 let path='';
 // Current engines already save an original. Keep that reference, not a second copy.
 if(typeof item.savedPath==='string'&&item.savedPath.length<=4096&&isAbsolute(item.savedPath)&&!/[\u0000-\u001f\u007f]/u.test(item.savedPath)){
  try{if(statSync(item.savedPath).isFile())path=item.savedPath;}catch{}
 }
 // Older engines return only base64. Save one content-addressed file on the host.
 if(!path&&typeof item.result==='string'){
  const decoded=decodeImageDataUrl(item.result.startsWith('data:')?item.result:'data:image/png;base64,'+item.result);
  if(decoded)try{
   const folder=join(directory,'images'),hash=createHash('sha256').update(decoded.bytes).digest('hex');
   mkdirSync(folder,{recursive:true,mode:0o700});
   const candidate=join(folder,hash+'.'+decoded.mime.split('/')[1]);
   try{writeFileSync(candidate,decoded.bytes,{flag:'wx',mode:0o600});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   path=candidate;
  }catch{}
 }
 // Keep an unavailable card when output is absent; never claim the image was shown.
 message.imageSources=[{id:item.id,name:'生成的图片.png',path}];
 return message;
}
