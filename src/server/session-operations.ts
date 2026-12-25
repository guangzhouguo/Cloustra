import {z} from 'zod';
import type {ParsedDirectOperation} from '../shared/direct-protocol.js';
import {redactError} from './security.js';
import type {ExecuteRemote,RemoteContext} from './remote/types.js';
import type {RemoteCall} from '../shared/remote/contracts.js';

export type SessionOperationContext=Pick<RemoteContext,'accessMode'|'publicSessionId'|'csrfToken'|'signal'|'assertAuthorized'>;
export interface SessionOperationResult {status:number;body:unknown}
export type SessionOperationHandlers = {[K in ParsedDirectOperation['type']]:(operation:Extract<ParsedDirectOperation,{type:K}>,context:SessionOperationContext)=>Promise<SessionOperationResult>};
/** Executes already validated operations. HTTP and direct share these concrete closures. */
export function createSessionOperations(handlers:SessionOperationHandlers) {
 return {async execute(operation:ParsedDirectOperation,context:SessionOperationContext):Promise<SessionOperationResult>{
  try {
   const handler=handlers[operation.type] as ((operation:ParsedDirectOperation,context:SessionOperationContext)=>Promise<SessionOperationResult>)|undefined;
   if(!Object.hasOwn(handlers,operation.type)||!handler)return {status:400,body:{error:'请求参数不正确。'}};
   return await handler(operation,context);
  } catch(error) {return sessionOperationError(error);}
 }};
}
export function sessionOperationError(error:unknown):SessionOperationResult {
 const value=error as {status?:number;type?:string};
 const status=value?.type==='entity.too.large'?413:error instanceof z.ZodError||error instanceof SyntaxError?400:[400,403,404,409,410,413,415,422,501,502,503].includes(value?.status??0)?value.status!:500;
 return {status,body:{error:error instanceof z.ZodError?'请求参数不正确。':redactError(error)}};
}

/** v1 preserves its envelopes and parsed query shapes while invoking the same
 * core/Codex functions as v2 and HTTP. Its manager already owns authorization. */
export function createRemoteSessionOperations(executeRemote:ExecuteRemote){
 return {async execute(operation:ParsedDirectOperation,context:SessionOperationContext):Promise<SessionOperationResult>{
  const call:RemoteCall={operation:'',params:{},query:{}};
  switch(operation.type){
   case 'bootstrap':call.operation='core.bootstrap';break;
   case 'bridge':call.operation='codex.bridge';break;
   case 'sessions':call.operation='core.sessions';call.params={app:'codex'};break;
   case 'session':call.operation='core.session';call.params={app:'codex',id:operation.sessionId};break;
   case 'sidebar':call.operation='codex.sidebar';break;
   case 'history':case 'sync':case 'deliveries':case 'send':call.operation='codex.'+operation.type;call.params={id:operation.sessionId};break;
   default:return {status:400,body:{error:'请求参数不正确。'}};
  }
  if('query' in operation)call.query=Object.fromEntries(Object.entries(operation.query).filter(([,value])=>value!==undefined).map(([key,value])=>[key,Array.isArray(value)?value.join(','):String(value)]));
  if(operation.type==='send')call.body=operation.request;
  if(!['local','remote','public'].includes(context.accessMode))return {status:403,body:{error:'此连接未获授权。'}};
  const result=await executeRemote(call,context);
  return result.kind==='json'?{status:result.status,body:result.body}:{status:400,body:{error:'请求参数不正确。'}};
 }};
}
