import {randomUUID} from 'node:crypto';
import type {HumanRuntimeFactory,HumanRuntime,HumanPageInfo,NativeJob,NativeExchange} from '../../../shared/human-browser.js';
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
type JobBody=NativeJob extends infer J?J extends NativeJob?Omit<J,'id'|'taskId'>:never:never;
interface Client {local:boolean;owner:string;id:string;label:string;seen:number;queue:Pending[];tasks:Set<string>;lost:Set<string>}
interface Pending {job:NativeJob;resolve:(value:NativeExchange['result'])=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}
/** In-memory command receipts only: no website bodies, inputs or cookies on disk. */
export class NativeBrowserBroker {
 private clients=new Map<string,Client>();private stopped=false;
 constructor(private options:{timeoutMs?:number;now?:()=>number;onHostJob?:()=>void}={}){}
 private now(){return this.options.now?.()??Date.now();}
 list(){return [...this.clients.values()].filter(c=>this.now()-c.seen<10000).map(c=>({clientId:c.id,label:c.label}));}
 pendingLogin(owner:string,clientId:string,check:NonNullable<NativeExchange['verifyLogin']>){
  const client=this.clients.get(clientId),job=client?.queue[0]?.job;
  return !this.stopped&&client?.local&&client.owner===owner&&this.now()-client.seen<10000&&
   job?.id===check.jobId&&job.taskId===check.taskId&&job.kind==='command'&&job.command.kind==='websiteLogin'&&
   job.command.origin===check.origin&&job.command.sessionId===check.sessionId;
 }
 exchange(owner:string,input:NativeExchange,local=false){
  if(this.stopped)throw fail('任务浏览器服务已停止。',503);
  let c=this.clients.get(input.clientId);
  if(c&&(c.owner!==owner||c.local!==local))throw fail('任务标签属于另一台设备。',403);
  if(!c&&this.clients.size>=48){
   for(const [id,old] of this.clients)if(!old.queue.length&&this.now()-old.seen>60000&&(!old.tasks.size||[...old.tasks].every(id=>old.lost.has(id))))this.clients.delete(id);
  }
  if(!c){if(this.clients.size>=64)throw fail('客户端连接已达上限，请重启任务服务后重试。',429);c={id:input.clientId,local,owner,label:input.label,seen:this.now(),queue:[],tasks:new Set(),lost:new Set()};this.clients.set(c.id,c);}
  c.seen=this.now();for(const id of input.lostTasks??[])if(c.tasks.has(id))c.lost.add(id);
  if(input.result){const p=c.queue.find(p=>p.job.id===input.result!.id);if(p){c.queue.splice(c.queue.indexOf(p),1);clearTimeout(p.timer);p.resolve(input.result);}}
  return {job:c.queue[0]?.job??null,ack:input.result?.id};
 }
 private async send(c:Client,taskId:string,body:JobBody){
  if(this.stopped||this.now()-c.seen>=10000)throw fail('原云舱客户端未连接；保留原标签，恢复连接后重试。',503);
  if(c.queue.length>=16)throw fail('客户端任务正在处理中。',429);
  const result=await new Promise<NativeExchange['result']>((resolve,reject)=>{
   const p:Pending={job:{...body,id:randomUUID(),taskId} as NativeJob,resolve,reject,timer:setTimeout(()=>{const i=c.queue.indexOf(p);if(i>=0)c.queue.splice(i,1);reject(fail('客户端操作结果未确认；不要重复提交，请连接原客户端核对页面。',504));},this.options.timeoutMs??20000)};
   c.queue.push(p);
   // The state socket only signals readiness. The leased host still fetches
   // the job and acknowledges it using the original authenticated exchange.
   if(c.local&&c.queue.length===1){
    try{this.options.onHostJob?.();}catch{/* The host heartbeat can still fetch this job. */}
   }
  });
  if(!result?.ok)throw fail(result?.lost?'原任务标签已关闭。':result?.error??'客户端操作未完成。',result?.lost?410:409);
  return result;
 }
 factory:HumanRuntimeFactory=async({taskId,url,clientId})=>{
  const online=this.list();if(!clientId){if(online.length!==1)throw fail(online.length?'请先选择云舱客户端 clientId。':'请先打开新版云舱浏览器并连接工作台。',503);clientId=online[0].clientId;}
  const c=this.clients.get(clientId);if(!c||!online.some(o=>o.clientId===clientId))throw fail('所选云舱客户端未连接。',503);
  return this.open(c,taskId,url);
 };
 private async open(c:Client,taskId:string,url:string){
  const clientId=c.id;
  c.lost.delete(taskId);c.tasks.add(taskId);let alive=true;let info:HumanPageInfo={pageId:taskId,epoch:randomUUID(),origin:new URL(url).origin,pages:[]};
  const run=async(body:JobBody)=>{try{const result=await this.send(c,taskId,body);if(body.kind==='open'&&!result.info)throw fail('未返回网页编号。');if(result.info)info=result.info;return result.value;}catch(error){if((error as {status?:number}).status===410)alive=false;throw error;}};
  try{await run({kind:'open',url});}catch(error){c.tasks.delete(taskId);throw error;}
  const runtime:HumanRuntime={clientId,alive:()=>alive&&!this.stopped&&!c.lost.has(taskId),info:()=>info,
   read:()=>run({kind:'command',command:{kind:'read'}}),act:async command=>{await run({kind:'command',command});},
   close:async()=>{await run({kind:'close'});alive=false;c.tasks.delete(taskId);c.lost.delete(taskId);},
  };return runtime;
 }
 close(){this.stopped=true;for(const c of this.clients.values())for(const p of c.queue){clearTimeout(p.timer);p.reject(fail('任务服务已停止。',503));}this.clients.clear();}
}
