import {Worker} from 'node:worker_threads';
import {existsSync} from 'node:fs';
import type {ImageData,ImageLocator} from './session-image-source.js';

interface Read {source:ImageLocator;full:boolean;expected?:string;resolve:(image:ImageData|undefined)=>void;reject:(error:Error)=>void}
const unavailable=()=>Object.assign(Error('图片读取繁忙，请稍后重试。'),{status:503});
/** One bounded image decoder, separate from native history and host heartbeats. */
export class SessionImageReader {
 private worker?:Worker;
 private queue:Read[]=[];
 private active?:Read;
 private timer?:ReturnType<typeof setTimeout>;
 private closed=false;
 read(source:ImageLocator,full:boolean,expected?:string):Promise<ImageData|undefined>{
  if(this.closed||this.queue.length>=32)return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{this.queue.push({source,full,expected,resolve,reject});this.next();});
 }
 private next(){
  if(this.active||this.closed)return;
  const read=this.queue.shift();if(!read){this.worker?.unref();return;}
  const worker=this.worker??this.start();this.active=read;worker.ref();
  this.timer=setTimeout(()=>this.failed(worker),15000);
  try{worker.postMessage({source:read.source,full:read.full,expected:read.expected});}catch{this.failed(worker);}
 }
 private start(){
  const js=new URL('./session-image-worker.js',import.meta.url),url=existsSync(js)?js:new URL('./session-image-worker.ts',import.meta.url);
  const worker=new Worker(url,{execArgv:url.pathname.endsWith('.ts')?['--import','tsx']:[]});this.worker=worker;
  worker.on('message',(image:ImageData|undefined)=>{
   if(this.worker!==worker)return;
   clearTimeout(this.timer);const read=this.active;this.active=undefined;
   read?.resolve(image?{...image,bytes:Buffer.from(image.bytes)}:undefined);this.next();
  });
  worker.once('error',()=>this.failed(worker));worker.once('exit',()=>this.failed(worker));return worker;
 }
 private failed(worker:Worker){
  if(this.worker!==worker)return;
  clearTimeout(this.timer);this.worker=undefined;const read=this.active;this.active=undefined;read?.reject(unavailable());
  for(const queued of this.queue.splice(0))queued.reject(unavailable());
  void worker.terminate();
 }
 async close(){
  this.closed=true;const worker=this.worker;if(worker){this.failed(worker);await worker.terminate();}
 }
}
