import {parentPort} from 'node:worker_threads';
import {readSource,type ImageLocator} from './session-image-source.js';
parentPort!.on('message',async({source,full,expected}:{source:ImageLocator;full:boolean;expected?:string})=>{
 try{
  const image=await readSource(source,full,expected);
  if(!image){parentPort!.postMessage(undefined);return;}
  const bytes=Uint8Array.from(image.bytes);parentPort!.postMessage({...image,bytes},[bytes.buffer]);
 }catch{parentPort!.postMessage(undefined);}
});
