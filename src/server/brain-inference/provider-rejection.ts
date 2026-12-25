export const isProviderRejectionStatus=(status:number)=>Number.isInteger(status)&&status>=400&&status<600;
const optionMessages={
 invalid_model:'供给主机的 Codex 当前不支持所选模型。',
 unsupported_reasoning_effort:'供给主机的 Codex 当前不支持所选思考强度。',
};
const stoppedMessages={
 native_model_overloaded:'所选模型当前繁忙，本次请求已结束，请稍后重试。',
 native_request_uncertain:'供给主机与模型服务的连接中断，原请求结果未确认；本轮已停止自动重试。',
 native_request_timeout:'供给主机等待模型响应超时，原请求结果未确认；本轮已停止自动重试。',
 native_connect_failed:'供给主机未能连接模型服务，本次请求已停止。',
 native_connect_timeout:'供给主机连接模型服务超时，本次请求已停止。',
 native_tls_error:'供给主机与模型服务的 TLS 配置或连接失败，本次请求已停止。',
 native_proxy_unavailable:'供给主机的模型服务连接代理不可用，本次请求已停止。',
 native_cancelled:'原模型请求已取消。',
};
/** The provider worker has ended; reading its receipt cannot resume generation. */
export class InferenceRequestStopped extends Error {
 readonly status=400;
 readonly code:keyof typeof stoppedMessages;
 constructor(code?:string){
  const safe=code&&Object.hasOwn(stoppedMessages,code)?code as keyof typeof stoppedMessages:'native_request_uncertain';
  super(stoppedMessages[safe]);this.code=safe;
 }
 static fromHeader(code:string|null){return code&&Object.hasOwn(stoppedMessages,code)?new InferenceRequestStopped(code):null;}
}
/** An ended model worker cannot resume generation by rereading its SSE. */
export function modelCapacityFailure(value:unknown){
 if(!value||typeof value!=='object')return;
 const event=value as {type?:string;error?:{code?:string};response?:{error?:{code?:string}};code?:string};
 if(!['error','response.failed'].includes(event.type??''))return;
 const code=event.error?.code??event.response?.error?.code??event.code;
 if(code==='server_is_overloaded'||code==='policy_capacity_unavailable')return 'native_model_overloaded' as const;
}
export function stoppedInferenceEvent(error:InferenceRequestStopped){
 // Codex treats response.incomplete (except interrupted/content_filter) as
 // terminal. A generic `error` event is retryable even after the worker ended.
 return 'event: response.incomplete\ndata: '+JSON.stringify({type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:error.message},error:{code:error.code,message:error.message}}})+'\n\n';
}
export class UnsupportedInferenceOption extends Error {
 readonly status=409;
 constructor(readonly code:keyof typeof optionMessages){super(optionMessages[code]);}
}
/** A recorded provider rejection; never an inferred transport/auth failure. */
export class ProviderInferenceRejected extends Error {
 readonly status:number;
 readonly optionCode?:keyof typeof optionMessages;
 constructor(readonly upstreamStatus:number,code?:string|null){
  if(!isProviderRejectionStatus(upstreamStatus))throw Error('Invalid provider rejection status');
  const option=upstreamStatus===400&&code&&Object.hasOwn(optionMessages,code)?code as keyof typeof optionMessages:undefined;
  super(option?optionMessages[option]:`供给主机的模型服务返回 HTTP ${upstreamStatus}，本次请求已被拒绝。`);
  this.optionCode=option;
  // This is a stored rejection from an ended worker. A native retry only reads
  // the same receipt. Preserve the upstream status in diagnostics, not as a
  // retryable status or a request to refresh the consumer's credentials.
  this.status=400;
 }
 static fromHeader(value:string|null,code?:string|null){
  const status=Number(value);
  return value===String(status)&&isProviderRejectionStatus(status)?new ProviderInferenceRejected(status,code):null;
 }
}
