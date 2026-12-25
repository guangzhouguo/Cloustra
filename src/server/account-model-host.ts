import {timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import type {RequestHandler,Response as HttpResponse} from 'express';
import {z} from 'zod';
import {readInferenceBytes} from '../shared/inference-request-body.js';
import {officialModelBase} from '../shared/model-service.js';
import {isPublicRequest} from './public-access.js';
import type {ModelService} from './model-service.js';

type Connector={origin:string;basePath?:string;secret:string};
type Options={
 service:ModelService;
 publicAccess?:{origin:string;basePath:string};
 connector:()=>Connector|null;
 send?:typeof fetch;
};
const limit=16*1024*1024;
const fail=(status:number)=>Object.assign(Error('主机模型请求未完成。'),{status});
const bindingSchema=z.object({accountId:z.string().uuid(),brainId:z.string().uuid()});
const messages=z.object({model:z.string().min(1).max(200),messages:z.array(z.unknown()).min(1),stream:z.boolean().optional()});
const statusCodes=[400,401,402,403,409,413,415,422,429,502,503,504];

// Strip all provider headers and failures. Buffer only complete SSE lines
// (or one bounded JSON result) so reflected credentials cannot cross chunks.
async function deliver(response:Response,res:HttpResponse,apiKey:string,signal:AbortSignal,check:()=>void){
 const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
 if(response.status!==200||!response.body||type!=='application/json'&&type!=='text/event-stream'){
  await response.body?.cancel().catch(()=>{});
  throw fail(response.status===200?502:response.status);
 }
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 const escaped=JSON.stringify(apiKey).slice(1,-1);
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 let bytes=0,pending='';
 async function write(value:string){
  if(!value)return;
  const line=value.trim();
  if(value.includes(apiKey)||/^event:\s*error$/i.test(line))throw fail(502);
  const data=type==='application/json'?value:line.startsWith('data:')?line.slice(5).trim():'';
  if(data&&data!=='[DONE]'){
   const parsed=JSON.parse(data);
   if(!parsed||typeof parsed!=='object'||parsed.error||parsed.type==='error'||JSON.stringify(parsed).includes(escaped))throw fail(502);
  }
  signal.throwIfAborted();
  if(!res.headersSent)res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Accel-Buffering':'no'});
  if(!res.write(value))await once(res,'drain',{signal});
 }
 try{
  for(;;){
   signal.throwIfAborted();
   const chunk=await reader.read();
   check();
   if(chunk.done)break;
   bytes+=chunk.value.byteLength;
   if(bytes>limit)throw fail(502);
   const piece=decoder.decode(chunk.value,{stream:true});
   pending+=piece;
   if(type==='text/event-stream'&&piece.includes('\n')){
    const lines=pending.split('\n');pending=lines.pop()!;
    for(const line of lines)await write(line+'\n');
   }
  }
  if(!bytes)throw fail(502);
  await write(pending+decoder.decode());
  res.end();
 }finally{signal.removeEventListener('abort',cancel);cancel();}
}

/** Connector-only model execution. Custody and the provider endpoint come
 * exclusively from the account host's personal ModelService. */
export function accountModelHost(o:Options):RequestHandler{
 return async(req,res)=>{
  const disconnected=new AbortController();
  res.once('close',()=>disconnected.abort());
  let release:(()=>void)|undefined;
  try{
   const access=o.publicAccess,connector=o.connector(),service=o.service;
   const token=Buffer.from(req.headers.authorization??''),expected=Buffer.from('Bearer '+(connector?.secret??''));
   if(!isPublicRequest(req)||req.method!=='POST'||!access||!connector?.secret||
      connector.origin!==access.origin||connector.basePath!==access.basePath||req.headers.origin!==access.origin||
      req.headers.host!==new URL(access.origin).host||token.length!==expected.length||!timingSafeEqual(token,expected))throw fail(403);
   const binding=bindingSchema.parse({accountId:req.header('X-Model-Account'),brainId:req.header('X-Model-Brain')});
   if(connector.basePath!=='/computers/'+binding.brainId)throw fail(403);
   const action=req.header('X-Model-Action');
   if(action!=='status'&&action!=='messages')throw fail(400);
   const signal=AbortSignal.any([disconnected.signal,AbortSignal.timeout(action==='status'?20_000:300_000)]);
   const check=()=>{
    signal.throwIfAborted();
    const now=o.connector();
    if(now?.secret!==connector.secret||now.basePath!==connector.basePath||now.origin!==connector.origin)throw fail(403);
    service.assertAccountModel(binding);
   };
   const raw=await readInferenceBytes(req,action==='status'?1024:limit,false);
   let body:unknown;
   try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{throw fail(400);}
   signal.throwIfAborted();
   if(action==='status'){
    z.object({}).strict().parse(body);
    await service.ensureKeeper();
    check();
    res.set('Cache-Control','no-store');
    const profile=service.publicSettings(false);
    if(!profile.credentialConfigured)return res.json({configured:false});
    // Bind the provider restriction to the same revision checked on each Messages call.
    return res.json({configured:true,model:profile.model,revision:service.connectionRevision(),
     ...(officialModelBase(profile.baseUrl)?{officialDeepSeek:true}:{})});
   }
   const input=messages.parse(body),revision=req.header('X-Model-Revision');
   if(!revision||!/^[!-~]{1,100}$/.test(revision))throw fail(400);
   if(Object.keys(body as object).some(key=>/^(?:url|base_?url|endpoint|api_?key|headers|authorization)$/i.test(key)))throw fail(400);
   const connection=await service.authorizedSnapshot();
   check();
   if(connection.protocol||connection.accountRelay||connection.revision!==revision||input.model!==connection.model)throw fail(409);
   release=service.registerLifecycle({busy:()=>true,invalidate:async()=>{}});
   const base=connection.baseUrl.replace(/\/+$/u,'');
   const response=await (o.send??fetch)(base+(base.endsWith('/v1')?'/messages':'/v1/messages'),{
    method:'POST',redirect:'error',signal,
    headers:{'Content-Type':'application/json','anthropic-version':'2023-06-01','x-api-key':connection.apiKey},
    // Canonicalize duplicate JSON fields before sending the validated model.
    body:JSON.stringify(body),
   });
   await deliver(response,res,connection.apiKey,signal,check);
  }catch(error){
   if(res.headersSent||res.destroyed){res.destroy();return;}
   const status=error instanceof z.ZodError?400:(error as {status?:number})?.status??503;
   res.set('Cache-Control','no-store').status(statusCodes.includes(status)?status:503).json({error:'主机模型请求未完成。'});
  }finally{release?.();disconnected.abort();}
 };
}
