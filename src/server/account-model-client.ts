import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {z} from 'zod';
import {readInferenceBytes} from '../shared/inference-request-body.js';
import {brainModelNotice,legacyModelChoices,modelIdSchema,type ModelConnection} from '../shared/model-service.js';

interface Options {
 connector:()=>{origin:string;basePath?:string;secret:string}|null;
 identity:()=>{accountId:string;hostId:string;brainId?:string|null}|null;
 onChange:()=>void;
 send?:typeof fetch;
}
const uuid=z.string().uuid();
const statusSchema=z.discriminatedUnion('configured',[
 z.object({configured:z.literal(false)}).strict(),
 z.object({configured:z.literal(true),model:modelIdSchema,revision:z.string().regex(/^[!-~]{1,100}$/),officialDeepSeek:z.literal(true).optional()}).strict(),
]);
const messageBytes=16*1024*1024;
const unavailable=()=>Object.assign(Error('账号主机的模型服务不可用或配置已变化，请重新发起请求。'),{status:503});
const digest=(values:string[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');

function binding(options:Options){
 try{
  const identity=options.identity();
  if(!identity?.brainId||identity.hostId===identity.brainId)return null;
  const {accountId,hostId,brainId}=identity;
  if(![accountId,hostId,brainId].every(id=>uuid.safeParse(id).success))return null;
  const connector=options.connector();
  if(!connector||connector.basePath!=='/computers/'+hostId)return null;
  const {origin,basePath,secret}=connector,url=new URL(origin);
  if(url.origin!==origin||url.protocol!=='https:'||!secret||!/^[!-~]+$/.test(secret))return null;
  return {origin,accountId,hostId,brainId,secret,url:origin+basePath+'/api/hub/account-model'};
 }catch{return null;}
}
type Binding=NonNullable<ReturnType<typeof binding>>;
type CatalogIssue='empty'|'missing-route';
interface Catalog {model:string;revision:string;remote:string;officialDeepSeek?:true}
interface Turn {stop:()=>void;controller:AbortController;catalog:Catalog}

/** Official-only callers accept only a locally issued turn for a host-verified destination. */
export function officialDeepSeekRelay(c:ModelConnection){
 return c.accountRelay===true&&c.officialDeepSeek===true&&!c.protocol&&/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(c.baseUrl);
}

async function readResponse(response:Response,signal:AbortSignal,limit:number,receive:(chunk:Uint8Array)=>Promise<void>){
 if(!response.body||Number(response.headers.get('content-length'))>limit)throw unavailable();
 const reader=response.body.getReader();
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 try{
  let total=0;
  for(;;){
   signal.throwIfAborted();
   const next=await reader.read();
   signal.throwIfAborted();
   if(next.done)break;
   total+=next.value.byteLength;
   if(total>limit)throw unavailable();
   await receive(next.value);
  }
  if(!total)throw unavailable();
 }finally{signal.removeEventListener('abort',cancel);cancel();}
}
function reject(res:ServerResponse,status:number){
 if(res.headersSent||res.destroyed){res.destroy();return;}
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
 res.end(JSON.stringify({type:'error',error:{type:'api_error',message:'云舱模型请求未完成。'}}));
}

/** Only this process knows the connector. Each local model turn gets a revocable loopback key. */
export class AccountModelClient {
 private route:Binding|null=null;
 private catalog:Catalog|null=null;
 private checkedAt=-Infinity;
 private catalogIssue?:CatalogIssue;
 private pending?:{controller:AbortController;work:Promise<void>};
 private closed=false;
 private readonly turns=new Map<string,Turn>();
 private readonly server=createServer({requestTimeout:30_000},(req,res)=>{
  void this.handle(req,res).catch(()=>reject(res,502));
 });
 private listening?:Promise<string>;
 constructor(private readonly options:Options){}

 private sync(){
  const next=this.closed?null:binding(this.options),old=this.route;
  if(next&&old&&next.url===old.url&&next.secret===old.secret&&next.accountId===old.accountId&&next.brainId===old.brainId)return old;
  if(next!==old){
   this.route=next;
   this.invalidate();
  }
  return next;
 }
 private invalidate(){
  // A status already in flight may predate the host's refusal of this revision.
  this.pending?.controller.abort();this.pending=undefined;
  this.checkedAt=-Infinity;
  this.catalogIssue=undefined;
  this.publish(null);
 }
 private publish(value:Catalog|null){
  if(this.catalog?.revision===value?.revision)return;
  this.catalog=value;
  for(const turn of this.turns.values())turn.stop();
  this.options.onChange();
 }
 private send(route:Binding,body:string,signal:AbortSignal,revision?:string){
  signal.throwIfAborted();
  return (this.options.send??fetch)(route.url,{
   method:'POST',body,signal,redirect:'error',
   headers:{Origin:route.origin,Authorization:'Bearer '+route.secret,'Content-Type':'application/json',
    'X-Model-Account':route.accountId,'X-Model-Brain':route.brainId,'X-Model-Action':revision?'messages':'status',
    ...(revision?{'X-Model-Revision':revision}:{})},
  });
 }
 async refresh(force=false):Promise<void>{
  const route=this.sync();
  if(!route)return;
  if(this.pending){
   await this.pending.work;
   // A background read started before the first save may still report an empty host.
   if(!force||this.sync()!==route||this.catalog)return;
   return this.pending?.work??this.refresh(true);
  }
  if(!force&&performance.now()-this.checkedAt<15_000)return;
  const controller=new AbortController();
  const work=Promise.resolve().then(async()=>{
   let value:Catalog|null=null,issue:CatalogIssue|undefined;
   try{
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)]);
    const response=await this.send(route,'{}',signal);
    if(response.redirected||![200,403].includes(response.status)){
     await response.body?.cancel().catch(()=>{});
     throw unavailable();
    }
    const chunks:Uint8Array[]=[];
    await readResponse(response,signal,8192,async chunk=>{chunks.push(chunk);});
    const body=JSON.parse(Buffer.concat(chunks).toString());
    if(response.status===403){
     // Older gateways forward the unknown connector route to the public page guard.
     if(body?.code==='PUBLIC_ROUTE_DENIED')issue='missing-route';
     throw unavailable();
    }
    const status=statusSchema.parse(body);
    if(!status.configured)issue='empty';
    else{
     const {model,revision:remote,officialDeepSeek}=status;
     const revision='account-'+digest([route.origin,route.accountId,route.hostId,route.brainId,model,remote,...(officialDeepSeek?['officialDeepSeek']:[])]);
     value={model,revision,remote,officialDeepSeek};
    }
   }catch{controller.abort();}
   if(this.sync()!==route||this.pending?.controller!==controller)return;
   this.checkedAt=performance.now();
   this.catalogIssue=issue;
   this.publish(value);
  }).finally(()=>{if(this.pending?.controller===controller)this.pending=undefined;});
  this.pending={controller,work};
  return work;
 }
 /** A new message may arrive before bootstrap, or just after saving on the host.
  * Bypass only a missing catalog. Never retry or send a message here. */
 async prepareTurn(){
  const route=this.sync();
  if(route)await this.refresh(!this.catalog);
  if(!route||this.sync()!==route||!this.catalog){
   const issue=route&&route===this.route?this.catalogIssue:undefined;
   const reason=issue==='empty'?brainModelNotice:issue==='missing-route'
    ?'当前账号网关未提供云舱模型转发，请联系管理员更新网关。无需重新填写 API 密钥。'
    :'暂时无法读取模型连接。请确认账号主机在线后重试。';
   throw Object.assign(Error(reason),{status:503});
  }
  return this.catalog.revision;
 }
 view(){
  this.sync();
  if(!this.catalog)return null;
  const {model,revision}=this.catalog;
  const label=legacyModelChoices.find(item=>item.id===model)?.label??(model==='deepseek-flash'?'DeepSeek Flash':model);
  return {model,revision,models:[{id:model,label}],...(this.catalog.officialDeepSeek?{officialDeepSeek:true as const}:{})};
 }
 private async listen(){
  this.server.listen(0,'127.0.0.1');
  await once(this.server,'listening');
  this.server.unref();
  if(this.closed){this.server.close();throw unavailable();}
  const address=this.server.address();
  if(!address||typeof address==='string')throw unavailable();
  return 'http://127.0.0.1:'+address.port;
 }
 async begin(model:string){
  const route=this.sync();
  await this.refresh();
  const catalog=this.catalog;
  if(!route||this.sync()!==route||!catalog||catalog.model!==model)throw unavailable();
  const baseUrl=await (this.listening??=this.listen().catch(()=>{this.listening=undefined;throw unavailable();}));
  if(this.sync()!==route||this.catalog!==catalog)throw unavailable();
  const apiKey=randomBytes(32).toString('base64url'),controller=new AbortController();
  const connection:ModelConnection=Object.freeze({baseUrl,model,apiKey,revision:catalog.revision,accountRelay:true,...(catalog.officialDeepSeek?{officialDeepSeek:true as const}:{})});
  const stop=()=>{
   clearTimeout(expiry);
   this.turns.delete(apiKey);
   controller.abort();
  };
  const expiry=setTimeout(stop,15*60_000).unref();
  this.turns.set(apiKey,{controller,catalog,stop});
  const assertActive=async()=>{
   if(controller.signal.aborted)throw unavailable();
   await this.refresh();
   if(this.sync()!==route||controller.signal.aborted||this.catalog!==catalog)throw unavailable();
  };
  return {connection,assertActive,finish:async(_result:'completed'|'unknown')=>stop()};
 }

 private async handle(req:IncomingMessage,res:ServerResponse){
  const route=this.sync(),key=req.headers['x-api-key'],turn=typeof key==='string'&&this.turns.get(key);
  if(!route||!turn||req.method!=='POST'||req.url!=='/v1/messages'||req.headers.host!=='127.0.0.1:'+req.socket.localPort||
   req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined){
   req.resume();return reject(res,403);
  }
  let body:string;
  try{
   body=new TextDecoder('utf-8',{fatal:true}).decode(await readInferenceBytes(req,messageBytes,false));
   const data=JSON.parse(body);
   if(data?.model!==turn.catalog.model||!Array.isArray(data.messages)||!data.messages.length||
    data.stream!==undefined&&typeof data.stream!=='boolean'||
    Object.keys(data).some(k=>/^(?:url|base_?url|endpoint|api_?key|headers|authorization)$/i.test(k)))throw unavailable();
  }catch(error){
   req.resume();
   const status=(error as {status?:number}).status;
   return reject(res,status===413||status===415?status:400);
  }
  if(this.sync()!==route||turn.controller.signal.aborted||res.destroyed)return reject(res,403);
  const signal=AbortSignal.any([turn.controller.signal,AbortSignal.timeout(300_000)]);
  res.once('close',()=>{if(!res.writableFinished)turn.stop();});
  let invalidate=true;
  try{
   // Never retry a submission, even when the upstream disconnects before headers.
   const response=await this.send(route,body,signal,turn.catalog.remote);
   const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
   if(response.status!==200||response.redirected||type!=='text/event-stream'&&type!=='application/json'){
    invalidate=![400,402,413,415,422,429].includes(response.status);
    throw unavailable();
   }
   res.setHeader('Content-Type',type);
   res.setHeader('Cache-Control','no-store');
   await readResponse(response,signal,messageBytes,async chunk=>{
    if(this.sync()!==route||signal.aborted)throw unavailable();
    if(!res.write(chunk))await once(res,'drain',{signal});
   });
   res.end();
  }catch{
   if(invalidate&&!turn.controller.signal.aborted&&this.catalog===turn.catalog)this.invalidate();
   turn.stop();reject(res,502);
  }
 }
 close(){
  this.closed=true;
  this.sync();
  if(this.server.listening){this.server.close();this.server.closeAllConnections();}
 }
}
