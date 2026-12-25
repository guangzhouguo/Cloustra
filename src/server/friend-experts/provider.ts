import {z} from 'zod';
import {brainUuid} from '../../shared/brain-messages.js';
import {expertBindingSchema,expertCallId,expertGrantSchema,expertMessagesSchema,expertResultSchema,expertRunSchema,type ExpertGrant,type ExpertResult,type ExpertWireMessage} from '../../shared/friend-experts.js';
import type {ModelConnection,ModelChoice} from '../../shared/model-service.js';
import {RecipientExperts} from './recipient.js';
import {expertTools} from './tools.js';
const fail=(message:string,status=503)=>Object.assign(Error(message),{status});
export async function requestExpertHub(connector:{origin:string;secret:string;basePath?:string},operation:'authorize'|'inference',input:unknown,signal?:AbortSignal,send:typeof fetch=fetch):Promise<unknown>{
 if(!connector.basePath)throw fail('请先完成账号主机接入。');const response=await send(connector.origin+connector.basePath+'/api/hub/expert-'+operation,{method:'POST',redirect:'error',signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(150000)]),headers:{Origin:connector.origin,Authorization:'Bearer '+connector.secret,'Content-Type':'application/json'},body:JSON.stringify(input)});
 const value=await response.json().catch(()=>null);if(!response.ok)throw fail(value?.error??'专家连接未完成，请核对授权与网络。',response.status);return value;
}
export async function callExpertModel(connection:ModelConnection,grant:ExpertGrant,messages:ExpertWireMessage[]):Promise<ExpertResult>{
 const url=connection.baseUrl.replace(/\/+$/,'');const response=await fetch(url+(url.endsWith('/v1')?'/messages':'/v1/messages'),{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),headers:{'Content-Type':'application/json','x-api-key':connection.apiKey,'anthropic-version':'2023-06-01'},body:JSON.stringify({model:connection.model,max_tokens:grant.maxOutputTokens,thinking:{type:'disabled'},stream:false,system:'You are a shared expert. Work only on the recipient-provided context. Tools execute on the recipient and enforce its grant. Host accounts, files and credentials are not accessible. Ordinary text never dispatches tools.\n'+grant.instructions+'\nPublished skills:\n'+grant.skills.map(s=>s.name+'@'+s.version+'\n'+s.text).join('\n'),tools:expertTools,messages})});
 if(!response.ok){await response.body?.cancel();throw fail('提供方模型未完成请求，请检查配置或额度。');}const chunks:Uint8Array[]=[];let length=0;const reader=response.body?.getReader();if(!reader)throw fail('模型未返回内容。');try{for(;;){const r=await reader.read();if(r.done)break;length+=r.value.byteLength;if(length>2*1024*1024)throw fail('模型返回过大，未执行其中的工具。');chunks.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
 const raw=JSON.parse(Buffer.concat(chunks).toString());return expertResultSchema.parse({content:raw.content,stopReason:raw.stop_reason,usage:{inputTokens:(raw.usage?.input_tokens??0)+(raw.usage?.cache_read_input_tokens??0)+(raw.usage?.cache_creation_input_tokens??0),outputTokens:raw.usage?.output_tokens??0}});
}
interface Options {dataDir:string;session:(id:string)=>{id:string;cwd:string;nativeThreadId:string|null}|null;sessions:()=>Array<{id:string;title:string;cwd:string;nativeThreadId?:string|null}>;models:()=>ModelChoice[];connection:(modelId:string)=>ModelConnection|Promise<ModelConnection>;artifact:(sessionId:string,name:string,text:string,requestId:string)=>Promise<{id:string;name:string}>;hub:(operation:'authorize'|'inference',input:unknown,signal?:AbortSignal)=>Promise<unknown>}
export class BrainExpertService {
 private recipient:RecipientExperts;
 constructor(private o:Options){this.recipient=new RecipientExperts({...o,authorize:async grant=>{const current=expertGrantSchema.parse(await o.hub('authorize',{grantId:grant.id}));if(current.profileHash!==grant.profileHash||current.revision!==grant.revision||JSON.stringify(current.binding)!==JSON.stringify(grant.binding))throw fail('专家授权已改变，请重新核对。',403);},infer:async(g,requestId,messages,signal)=>expertResultSchema.parse(await o.hub('inference',{grantId:g.id,requestId,messages},signal))});}
 async dispatch(accountId:string,brainId:string,operation:string,input:unknown):Promise<unknown>{
  if(operation==='expert-catalog'){z.object({}).strict().parse(input);const models=this.o.models();return {models,modelRevision:models.length?(await this.o.connection(models[0].id)).revision:null,sessions:this.o.sessions().filter(s=>s.nativeThreadId).map(s=>({id:s.id,title:s.title,cwd:s.cwd}))};}
  if(operation==='expert-infer'){const v=z.object({grant:expertGrantSchema,messages:expertMessagesSchema}).strict().parse(input),g=v.grant;if(g.providerAccountId!==accountId||g.providerBrainId!==brainId||g.state!=='accepted'||g.expiresAt<=Date.now()||!this.o.models().some(m=>m.id===g.modelId))throw fail('提供方模型未获此授权。',403);const connection=await this.o.connection(g.modelId);if(!g.modelRevision||g.modelRevision!==connection.revision)throw fail('提供方模型配置已变化，请重新创建专家邀请。',403);return callExpertModel(connection,g,v.messages);}
  if(operation==='expert-accept'){const g=expertGrantSchema.parse(input);if(g.recipientAccountId!==accountId||g.binding?.recipientBrainId!==brainId)throw fail('接收主机与账号不匹配。',403);return this.recipient.accept(accountId,g);}
  if(operation==='expert-run'){const v=z.object({grant:expertGrantSchema,request:expertRunSchema}).strict().parse(input);if(v.grant.recipientAccountId!==accountId||v.grant.binding?.recipientBrainId!==brainId)throw fail('接收主机与账号不匹配。',403);return this.recipient.start(accountId,v.grant,v.request);}
  if(operation==='expert-tasks'){const v=z.object({grantId:brainUuid,before:z.number().int().positive().optional()}).strict().parse(input);return this.recipient.list(accountId,v.grantId,v.before);}
  if(operation==='expert-state'||operation==='expert-stop'){const v=z.object({grantId:brainUuid,id:brainUuid}).strict().parse(input),state=this.recipient.state(accountId,v.id);if(state.grantId!==v.grantId)throw fail('任务与专家授权不匹配。',403);return operation==='expert-stop'?this.recipient.stop(accountId,v.id):state;}
  throw fail('专家操作不支持。',400);
 }
 close(){return this.recipient.close();}
}
