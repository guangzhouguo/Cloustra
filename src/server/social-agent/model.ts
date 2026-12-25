/** Independent text-only DeepSeek adapter. No Harness, tools, shell, or inherited agent context. */
import {officialDeepSeekRelay} from '../account-model-client.js';
import type {TextConnection} from '../model-service.js';
export type SocialConnection=TextConnection;
export interface ModelRequest {purpose:'chat'|'memory'|'self'|'peer'|'report';system:string;messages:{role:'user'|'assistant';content:string}[];maxTokens:number;signal:AbortSignal}
export interface ModelResult {text:string;inputTokens:number;outputTokens:number}
export type SocialModel=(request:ModelRequest,connection:SocialConnection)=>Promise<ModelResult>;
export class SocialError extends Error {constructor(message:string,readonly status=400){super(message);}}
export const callDeepSeek:SocialModel=async(input,connection)=>{
 const base=new URL(connection.baseUrl);
 const official=base.protocol==='https:'&&base.hostname==='api.deepseek.com'&&base.pathname.replace(/\/+$/u,'')==='/anthropic'&&!base.search&&!base.hash&&!base.username&&!base.password;
 if(connection.accountRelay?!officialDeepSeekRelay(connection):!official)throw new SocialError('实验版请在云舱模型设置中选择 DeepSeek 官方服务。',409);
 const signal=AbortSignal.any([input.signal,AbortSignal.timeout(60000)]);
 let response:Response;
 try {response=await fetch(base.href.replace(/\/+$/u,'')+'/v1/messages',{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json','x-api-key':connection.apiKey,'anthropic-version':'2023-06-01'},body:JSON.stringify({model:connection.model,max_tokens:input.maxTokens,thinking:{type:'disabled'},system:input.system,messages:input.messages,stream:false})});}
 catch {if(input.signal.aborted)throw new SocialError('本次活动已停止。',409);throw new SocialError('DeepSeek 连接超时或不可用，请稍后重试。',503);}
 if(!response.ok){await response.body?.cancel();throw new SocialError(response.status===401||response.status===403?'DeepSeek 密钥未通过验证，请检查云舱的模型设置。':response.status===429?'DeepSeek 请求较多，请稍后再试。':'DeepSeek 暂未完成请求，请稍后再试。',503);}
 let data:{stop_reason?:string;content?:{type:string;text?:string}[];usage?:{input_tokens?:number;output_tokens?:number}};
 try{const text=await response.text();if(text.length>1000000)throw Error();data=JSON.parse(text);}catch{throw new SocialError('DeepSeek 返回格式异常，本次结果未采纳。',502);}
 if(data.stop_reason!=='end_turn'||!Array.isArray(data.content))throw new SocialError('DeepSeek 本次回答未完整结束，结果未采纳。',502);
 const text=data.content.filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n').trim();
 if(!text)throw new SocialError('DeepSeek 未返回可显示的内容。',502);
 return {text,inputTokens:Math.max(0,Number(data.usage?.input_tokens)||0),outputTokens:Math.max(0,Number(data.usage?.output_tokens)||0)};
};
