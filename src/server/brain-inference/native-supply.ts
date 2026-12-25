import type {InferenceSupply} from './existing-codex.js';
import type {BrainSupplyStatus} from '../../shared/brain-inference.js';
import {z} from 'zod';
import {UnsupportedInferenceOption} from './provider-rejection.js';
type NativeRequest={operation:'status'|'models'|'responses';expectedIdentity?:string;body?:unknown};
const snapshotSchema=z.object({nativeVersion:z.literal('0.166.0-alpha.6'),loginState:z.literal('subscription'),identity:z.string().regex(/^[a-f0-9]{64}$/),email:z.string().max(320).nullable(),planType:z.string().max(128).nullable()});
const catalogText=z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const effortSchema=catalogText.max(30);
const modelSchema=z.object({id:catalogText,label:catalogText,efforts:z.array(effortSchema).min(1).max(10),defaultEffort:effortSchema}).refine(m=>new Set(m.efforts).size===m.efforts.length&&m.efforts.includes(m.defaultEffort));
const catalogSchema=z.object({identity:snapshotSchema.shape.identity,nativeVersion:snapshotSchema.shape.nativeVersion,models:z.array(modelSchema).min(1).max(256)}).refine(c=>new Set(c.models.map(m=>m.id)).size===c.models.length);
type Snapshot=z.infer<typeof snapshotSchema>;
const fail=(message:string,status=503)=>Object.assign(Error(message),{status});
const nativeErrors:Record<string,string>={
 native_signed_out:'指定主机的 Codex 尚未登录。',
 native_auth_unavailable:'指定主机无法读取当前 Codex 登录。',
 native_account_changed:'指定主机的 Codex 登录已变化，请刷新主机状态。',
 native_config_unavailable:'指定主机无法读取 Codex 配置。',
 invalid_native_config:'指定主机无法解析 Codex 配置。',
 native_config_not_qualified:'指定主机的 Codex 配置暂不支持订阅转发。',
 native_route_not_qualified:'指定主机的 Codex 模型服务地址暂不支持订阅转发。',
 managed_configuration_not_qualified:'指定主机使用了当前供给组件尚未支持的托管配置。',
 native_policy_unavailable:'指定主机无法读取 Codex 托管策略。',
 external_auth_not_supported:'指定主机的外部登录方式暂不支持订阅转发。',
 subscription_required:'指定主机需要可用于推理的 Codex 订阅登录。',
 native_catalog_unavailable:'指定主机未能从模型服务取得模型目录。',
 native_catalog_incompatible:'指定主机收到的模型目录格式暂不兼容。',
 native_catalog_too_large:'指定主机收到的模型目录超过读取上限。',
 native_network_unavailable:'指定主机无法连接 Codex 模型服务。',
};
class NativeSupplyError extends Error {
 readonly status=503;
 constructor(readonly code:string){super(nativeErrors[code]);}
}
async function readNative<T>(response:Response,schema:z.ZodType<T>,limit:number){
 const reader=response.body?.getReader();if(!reader)throw fail('主机原生状态不可用。');const parts:Uint8Array[]=[];let size=0;
 try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>limit)throw fail('主机原生状态不可用。');parts.push(chunk.value);}}
 finally{await reader.cancel().catch(()=>{});}
 let body:unknown;
 try{body=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail('主机原生状态不兼容。');}
 if(!response.ok){
  const data=z.object({error:z.object({code:z.string()})}).safeParse(body);
  if(data.success&&Object.hasOwn(nativeErrors,data.data.error.code))throw new NativeSupplyError(data.data.error.code);
  throw fail('主机现有订阅登录或原生配置暂不可用。');
 }
 try{return schema.parse(body);}catch{throw fail('主机原生状态不兼容。');}
}
/** The designated host connects to its native login; catalogs are optional UI data. Pool
 * membership and the provider's member-access grant are authorized by the
 * gateway/RPC layer; they do not require a second per-account qualification. */
export class NativeCodexSupply implements InferenceSupply {
 private generation=0;
 invalidate(){this.generation++;this.lifetime.abort(fail('主机连接已更新。'));this.lifetime=new AbortController();this.catalogCache=undefined;this.connection=undefined;}
 private lifetime=new AbortController();
 private connection?:{accountId:string;result:Promise<Snapshot>};
 private catalogCache?:{key:string;state:'loading'|'ready'|'unavailable';retryAfter:number;models:z.infer<typeof modelSchema>[]};
 constructor(private o:{native:{request(input:NativeRequest,signal:AbortSignal):Promise<Response>};ownerAccountId:()=>string|null;cacheAllowed?:()=>boolean}){}
 private owner(accountId:string){
  const current=this.o.ownerAccountId();
  if(!accountId||current!==accountId){
   // A late call from the previous account must not revoke the current connection.
   if(this.connection?.accountId!==current)this.invalidate();
   throw fail('主机不属于当前账号或已撤销。',403);
  }
 }
 private async inspect(accountId:string,signal:AbortSignal){this.owner(accountId);const response=await this.o.native.request({operation:'status'},signal);try{this.owner(accountId);}catch(e){await response.body?.cancel();throw e;}const snapshot=await readNative(response,snapshotSchema,16384);this.owner(accountId);return snapshot;}
 private catalog(accountId:string,snapshot:Snapshot){
  const key=JSON.stringify([accountId,snapshot.identity,snapshot.nativeVersion]);
  const cached=this.catalogCache;
  if(cached?.key===key&&(cached.state!=='unavailable'||cached.retryAfter>Date.now()))return cached;
  const entry:NonNullable<NativeCodexSupply['catalogCache']>={key,state:'loading',retryAfter:0,models:[]};
  this.catalogCache=entry;
  const generation=this.generation,signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(60_000)]);
  const current=()=>{signal.throwIfAborted();if(generation!==this.generation)throw fail('主机连接已更新。');this.owner(accountId);};
  void (async()=>{
   const response=await this.o.native.request({operation:'models',expectedIdentity:snapshot.identity},signal);
   try{current();}catch(error){await response.body?.cancel();throw error;}
   const catalog=await readNative(response,catalogSchema,1024*1024);current();
   if(catalog.identity!==snapshot.identity||catalog.nativeVersion!==snapshot.nativeVersion)throw fail('主机原生账号或模型目录已变化。');
   if(this.catalogCache===entry){entry.models=catalog.models;entry.state='ready';}
  })().catch(()=>{
   if(this.catalogCache===entry){entry.state='unavailable';entry.retryAfter=Date.now()+30_000;}
  });
  return entry;
 }
 async status(accountId:string):Promise<BrainSupplyStatus>{
  this.owner(accountId);
  const generation=this.generation;
  const unavailable:BrainSupplyStatus={source:'existing-codex',loginState:'unavailable',authorized:false,available:false,email:null,planType:null,models:[],reason:'主机原生订阅连接暂不可用。'};
  try{const snapshot=await this.connect(accountId);this.owner(accountId);
   const catalog=this.catalog(accountId,snapshot);
   return {...unavailable,loginState:'subscription',authorized:true,available:true,email:snapshot.email,planType:snapshot.planType,models:catalog.models,catalogState:catalog.state,reason:undefined};}
  catch(error){
   if(generation===this.generation)this.catalogCache=undefined;
   this.owner(accountId);
   if(error instanceof NativeSupplyError){
    return {...unavailable,loginState:error.code==='native_signed_out'?'signed-out':'unavailable',reason:error.message};
   }
   return {...unavailable,reason:'读取指定主机的原生 Codex 登录状态失败。'};
  }
 }
 private connect(accountId:string){
  this.owner(accountId);
  if(this.connection&&this.connection.accountId!==accountId)this.invalidate();
  // A missing file watcher requires a fresh login read, not cancellation of
  // other sessions using the same connection lifetime.
  if(this.o.cacheAllowed?.()===false)this.connection=undefined;
  if(this.connection?.accountId!==accountId){
   const generation=this.generation,signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(15000)]);
   const result=this.inspect(accountId,signal).then(snapshot=>{
    if(generation!==this.generation)throw fail('主机连接已更新。');
    return snapshot;
   });
   const connection={accountId,result};this.connection=connection;
   void result.catch(()=>{if(this.connection===connection)this.connection=undefined;});
  }
  return this.connection.result;
 }
 async stream(accountId:string,body:unknown,signal:AbortSignal):Promise<Response>{
  signal.throwIfAborted();
  const supply=await this.connect(accountId);
  const callerSignal=signal;
  signal=AbortSignal.any([signal,this.lifetime.signal]);signal.throwIfAborted();
  const input=z.record(z.string(),z.unknown()).parse(body),model=input.model;
  if(typeof model!=='string'||!model.trim())throw new UnsupportedInferenceOption('invalid_model');
  if(input.reasoning!==undefined&&input.reasoning!==null){
   const reasoning=z.record(z.string(),z.unknown()).safeParse(input.reasoning),effort=reasoning.success?reasoning.data.effort:undefined;
   if(!reasoning.success||(effort!==undefined&&effort!==null&&typeof effort!=='string'))throw new UnsupportedInferenceOption('unsupported_reasoning_effort');
  }
  const check=()=>signal.throwIfAborted();
  check();const response=await this.o.native.request({operation:'responses',expectedIdentity:supply.identity,body:input},callerSignal);
  try{check();}catch(e){await response.body?.cancel();throw e;}
  if(!response.body)return response;const reader=response.body.getReader();
  const stream=new ReadableStream<Uint8Array>({async pull(controller){try{check();const chunk=await reader.read();check();if(chunk.done)controller.close();else controller.enqueue(chunk.value);}catch(error){await reader.cancel().catch(()=>{});controller.error(error);}},async cancel(){await reader.cancel().catch(()=>{});}});
  return new Response(stream,{status:response.status,headers:response.headers});
 }
}
