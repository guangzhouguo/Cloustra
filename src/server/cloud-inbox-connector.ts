import {existsSync,lstatSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {z} from 'zod';
import {privatePath} from '../shared/private-files.mjs';
interface Message {requestId:string;threadId:string;deviceId:string;text:string;lease:string}
interface Receipt {status:string;text:string;attachmentIds?:string[]}
interface DeliveryPort {validDevice:(id:string)=>boolean;canSend:()=>Promise<boolean>;receipt:(threadId:string,id:string)=>Receipt|null;send:(threadId:string,input:{requestId:string;text:string})=>Promise<Receipt>}
type Result={status:'delivered'|'needs_review'|'failed'|'waiting';detail:string|null};
function statusOf(receipt:Receipt):Result {if(['queued','accepted','running','completed'].includes(receipt.status))return{status:'delivered',detail:'已交给 Codex，执行结果回到原会话。'};if(['failed','cancelled','interrupted'].includes(receipt.status))return{status:'failed',detail:'Codex 未完成交付，请查看原会话。'};return{status:'needs_review',detail:'已有提交记录，送达结果待核对；不会自动重发。'};}
export async function deliverCloudMessage(message:Message,port:DeliveryPort):Promise<Result>{
  if(!port.validDevice(message.deviceId))return{status:'failed',detail:'设备已移除，未派发留言。'};
  const prior=port.receipt(message.threadId,message.requestId);
  if(prior){if(prior.text!==message.text||prior.attachmentIds?.length)return{status:'needs_review',detail:'发送编号与现有记录不匹配，已暂停。'};return statusOf(prior);}
  if(!await port.canSend())return{status:'waiting',detail:'等待 Codex 连接恢复。'};
  try{return statusOf(await port.send(message.threadId,{requestId:message.requestId,text:message.text}));}
  catch{return{status:'needs_review',detail:'交付未得到可靠确认，请查看原会话；不会自动重发。'};}
}
const configSchema=z.object({origin:z.string().url(),secret:z.string().regex(/^[A-Za-z0-9_-]{43}$/),basePath:z.string().regex(/^\/computers\/[a-f0-9-]{36}$/i).optional()}).strict();
const messageSchema=z.object({requestId:z.string().uuid(),threadId:z.string().uuid(),deviceId:z.string().uuid(),text:z.string().max(50000),lease:z.string().uuid()}).passthrough();
export function startCloudInboxConnector(options:DeliveryPort&{dataDir:string;origin:string;devices:()=>{id:string;deviceName:string;tokenHash:string}[];threads:()=>Promise<{id:string;title:string}[]>;revoke:(id:string)=>void}){
 const file=join(options.dataDir,'cloud-inbox.json');if(!existsSync(file))return()=>{};
 const info=lstatSync(file);if(!info.isFile()||info.nlink!==1||!privatePath(file,info))throw Error('Cloud inbox configuration permissions invalid');
 const config=configSchema.parse(JSON.parse(readFileSync(file,'utf8')));if(config.origin!==options.origin||new URL(config.origin).protocol!=='https:')throw Error('Cloud inbox origin mismatch');
 let stopped=false,ready=false,lastThreads=0,threads:{id:string;title:string}[]=[];
 let timer:ReturnType<typeof setTimeout>|undefined,heartbeatTimer:ReturnType<typeof setTimeout>|undefined;
 let syncing:Promise<void>|undefined;
 const lifetime=new AbortController();
 const post=async(path:string,value:unknown)=>{const response=await fetch(config.origin+(config.basePath??'')+'/api/cloud/connector/'+path,{method:'POST',headers:{Authorization:`Bearer ${config.secret}`,'Content-Type':'application/json'},body:JSON.stringify(value),signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(12000)])});if(!response.ok)throw Error('Cloud inbox unavailable');return response.json();};
 // Device presence must not wait for Codex, inventory reads or an accepted
 // delivery. Share one sync in flight so two heartbeat writers cannot race.
 const sync=()=>{
  if(stopped)return Promise.resolve();
  if(syncing)return syncing;
  syncing=(async()=>{
   const result=await post('sync',{devices:options.devices(),threads,canExecute:ready});
   if(stopped)return;
   for(const id of z.array(z.string().uuid()).parse(result.revoked))options.revoke(id);
  })().finally(()=>{syncing=undefined;});
  return syncing;
 };
 const heartbeat=async()=>{
  if(stopped)return;
  try{await sync();}catch{/* The next heartbeat reconnects independently of task progress. */}
  finally{if(!stopped){heartbeatTimer=setTimeout(()=>void heartbeat(),5000);heartbeatTimer.unref();}}
 };
 const tick=async()=>{if(stopped)return;let delay=3000;try{
   ready=false;
   if(Date.now()-lastThreads>60000){threads=await options.threads();lastThreads=Date.now();}
   if(stopped)return;
   ready=await options.canSend();
   if(stopped)return;
   await sync();
   if(!ready||stopped)return;
   // The cloud holds an empty claim and wakes it immediately after persisting
   // a message. The bounded wait also keeps the online heartbeat fresh.
   const claimed=await post('claim',{waitMs:8000});if(stopped)return;
   delay=0;if(!claimed.message)return;
   const message=messageSchema.parse(claimed.message);if(stopped)return;
   const result=await deliverCloudMessage(message,options);
   await post('ack',{requestId:message.requestId,lease:message.lease,...result});
   if(result.status==='waiting')delay=3000;
 }catch{delay=3000;/* Keep durable IDs and receipts; never blindly replay a send. */}
 finally{if(!stopped){timer=setTimeout(()=>void tick(),delay);timer.unref();}}};
 void tick();heartbeatTimer=setTimeout(()=>void heartbeat(),1000);heartbeatTimer.unref();
 return()=>{stopped=true;clearTimeout(timer);clearTimeout(heartbeatTimer);lifetime.abort();};
}
