import {z} from 'zod';
import type {BrainSupplyStatus} from '../../shared/brain-inference.js';

export interface InferenceSupply {
 status(accountId:string):Promise<BrainSupplyStatus>;
 stream(accountId:string,body:unknown,signal:AbortSignal,expectedPoolIdentity?:string,consumerAccountId?:string):Promise<Response>;
}
const accountResult=z.object({account:z.object({type:z.string(),email:z.string().max(320).nullable().optional(),planType:z.string().max(128).nullable().optional()}).nullable()});

/** Observes the existing native connection. It never starts login, exports tokens,
 * changes providers, or owns the original Codex process. Login alone does not
 * qualify the unfinished cross-device inference bridge. */
export class ExistingCodexSupply implements InferenceSupply {
 constructor(private readAccount?:()=>Promise<unknown>){}
 async status(_accountId:string):Promise<BrainSupplyStatus>{
  const unavailable:BrainSupplyStatus={source:'existing-codex',loginState:'unavailable',authorized:false,available:false,email:null,planType:null,models:[],reason:'主机现有 Codex 连接暂不可用，请检查原 Agent 连接。'};
  if(!this.readAccount)return unavailable;
  try{
   const {account}=accountResult.parse(await this.readAccount());
   if(!account)return {...unavailable,loginState:'signed-out',reason:'主机 Codex 尚未登录；请在原 Codex 账号入口处理，本功能不新增登录。'};
   if(account.type==='apiKey')return {...unavailable,loginState:'api-key',reason:'主机当前使用 API Key；共用主机仅使用订阅账号额度，不转用付费 API。'};
   if(account.type!=='chatgpt')return {...unavailable,loginState:'unsupported',reason:'主机现有登录不是 Codex 的 ChatGPT 订阅来源。'};
   return {...unavailable,loginState:'subscription',authorized:true,email:account.email??null,planType:account.planType??null,reason:'已检测到主机 Codex 现有登录；当前主机缺少可用的原生推理组件。'};
  }catch{return unavailable;}
 }
 async stream(_accountId:string,_body:unknown,_signal:AbortSignal):Promise<Response>{
  throw Object.assign(Error('现有 Codex 登录的推理桥接尚未完成；未发起模型请求。'),{status:503});
 }
}
