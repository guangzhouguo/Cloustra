import {createHash} from 'node:crypto';
import type {RemoteReceipts} from './receipts.js';
import express,{Router,type Request,type Response} from 'express';
import {stat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename} from 'node:path';
import type {RemoteCall,RemoteContract,RemoteJsonResult} from '../../shared/remote/contracts.js';
import {validateRemoteCall,remoteContract} from '../../shared/remote/registry.js';
import {sendRemoteOutcome,remoteHttpRequestId} from './http.js';
import type {RemoteContext,RemoteOutcome,RemoteFileSource,RemoteHandlers,FinalizeRemoteUpload,FinalizeRemoteStagedUpload} from './types.js';
import {sessionOperationError} from '../session-operations.js';
export type DomainHandler=(call:RemoteCall,context:RemoteContext,upload?:Buffer)=>Promise<RemoteOutcome|undefined>;
export type DomainHandlers=Record<string,DomainHandler>;
export function domainBuilder(contracts:readonly RemoteContract[]){
 const handlers:DomainHandlers={};
 return {handlers,register(method:string,path:string,handler:DomainHandler){const contract=contracts.find(c=>c.method===method&&c.path===path);if(!contract)throw Error('Missing domain contract: '+method+' '+path);handlers[contract.operation]=handler;}};
}
export function json(body:unknown,status=200,httpHeaders:Record<string,string>={}):RemoteOutcome{return {kind:'json',status,body,...(Object.keys(httpHeaders).length?{httpHeaders}:{})};}
function metadata(mime:string,httpHeaders:Record<string,string>,name?:string){
 const disposition=httpHeaders['Content-Disposition'];
 if(!name&&disposition){const encoded=/filename\*=UTF-8''(.+)$/i.exec(disposition);if(encoded)name=decodeURIComponent(encoded[1]);}
 const candidateMime=httpHeaders['Content-Type']??mime;
 return {name:basename(name??'download').replace(/[\\\x00-\x1f\x7f]/g,'').slice(0,240)||'download',mime:/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(candidateMime)?candidateMime:'application/octet-stream'};
}
export function remoteBytes(bytes:Uint8Array,mime:string,httpHeaders:Record<string,string>={},name?:string):RemoteOutcome{return {kind:'file',status:200,file:{...metadata(mime,httpHeaders,name),size:bytes.byteLength,expectedSha256:createHash('sha256').update(bytes).digest('hex'),bytes:Uint8Array.from(bytes)},httpHeaders};}
export async function remotePath(path:string,mime:string,httpHeaders:Record<string,string>={},name?:string):Promise<RemoteOutcome>{if(name&&!httpHeaders['Content-Disposition'])httpHeaders['Content-Disposition']=`attachment; filename*=UTF-8''${encodeURIComponent(name)}`;return {kind:'file',status:200,file:{...metadata(mime,httpHeaders,name??(httpHeaders['Content-Disposition']?undefined:basename(path))),size:(await stat(path)).size,path},httpHeaders};}
export function executableHandlers(handlers:DomainHandlers):RemoteHandlers{return Object.fromEntries(Object.entries(handlers).map(([operation,handler])=>[operation,async(call:RemoteCall,context:RemoteContext)=>{const outcome=await handler(call,context);if(!outcome)throw Error('Missing domain handler outcome');return outcome;}]));}
/** An unowned destination may fall through only while composing HTTP routers. */
async function runDomainUpload(handlers:DomainHandlers,call:RemoteCall,bytes:Uint8Array,context:RemoteContext):Promise<RemoteJsonResult|undefined>{
 context.assertAuthorized();context.signal.throwIfAborted();call=validateRemoteCall(call);const contract=remoteContract(call.operation)!;
 if(contract.bodyKind!=='binary')throw Object.assign(Error('此操作不接受文件。'),{status:400});
 if(bytes.byteLength>contract.bodyLimit)throw Object.assign(Error('请求内容过大。'),{status:413});
 const handler=handlers[call.operation];if(!handler)throw Object.assign(Error('此主机暂不支持此操作。'),{status:503});
 const outcome=await handler(call,context,Buffer.from(bytes));
 if(!outcome)return undefined;
 if(outcome.kind!=='json')throw Error('Invalid upload result');
 return {status:outcome.status,body:outcome.body};
}
export function createDomainUploadFinalizer(handlers:DomainHandlers,receipts?:RemoteReceipts){return async(call:RemoteCall,bytes:Uint8Array,context:RemoteContext)=>{
 try{
  context.assertAuthorized();context.signal.throwIfAborted();const checked=validateRemoteCall(call),contract=remoteContract(checked.operation)!;
  if(contract.bodyKind!=='binary')throw Object.assign(Error('此操作不接受文件。'),{status:400});
  if(bytes.byteLength>contract.bodyLimit)throw Object.assign(Error('请求内容过大。'),{status:413});
  const perform=async():Promise<RemoteOutcome>=>{const result=await runDomainUpload(handlers,checked,bytes,context);if(!result)throw Error('Invalid upload result');return {kind:'json',...result};};
  let outcome:RemoteOutcome;
  if(contract.receiptOwner==='ledger'&&(context.principal||checked.requestId)){
   if(!context.principal||!checked.requestId)throw Object.assign(Error('写操作需要配对主体和稳定请求编号。'),{status:400});
   if(!receipts)throw Object.assign(Error('写操作回执暂不可用。'),{status:503});
   outcome=await receipts.execute(context.principal,checked,perform,{sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.byteLength});
  }else outcome=await perform();
  if(outcome.kind!=='json')throw Error('Invalid upload result');return {status:outcome.status,body:outcome.body};
 }catch(error){return sessionOperationError(error);}
};}
/** Existing standalone routers and the application use these same business functions. */
export function domainRouter(handlers:DomainHandlers,contracts:readonly RemoteContract[],prefix:string,contextFactory?:(req:Request,res:Response)=>RemoteContext,receipts?:RemoteReceipts){
 const router=Router();
 const context=contextFactory??((_req:Request,res:Response):RemoteContext=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}));
 const owned=contracts.filter(c=>Object.hasOwn(handlers,c.operation));
 for(const contract of owned.filter(c=>c.bodyKind==='binary'))router[contract.method==='PUT'?'put':'post'](contract.path.slice(prefix.length),express.raw({type:contract.path.startsWith('/api/uw/')?['application/pdf','image/png','image/jpeg','image/webp','image/bmp','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/octet-stream']:'application/octet-stream',limit:contract.bodyLimit}),async(req,res,next)=>{
  if(!Buffer.isBuffer(req.body))return res.status(contract.path.startsWith('/api/uw/')?415:400).json({error:contract.path.startsWith('/api/uw/')?'文件上传格式无效，请重新选择文件。':contract.path.endsWith('/canvas')?'未收到当前画布。':contract.path.endsWith('/compose')?'请选择保存后的局部作品。':'未收到作品文件。'});
  let name:string;try{if(contract.path.startsWith('/api/uw/')&&(req.header('X-File-Name')?.length??0)>3000)throw Error('name');name=decodeURIComponent((contract.path.endsWith('/compose')?undefined:req.header('X-File-Name'))??(contract.path.endsWith('/upload')&&contract.path.startsWith('/api/uw/')?'document':'Canvas.psd'));}catch{return res.status(400).json({error:contract.path.startsWith('/api/uw/')?'文件名无效。':contract.path.endsWith('/canvas')?'画布名称无效。':'作品名称无效。'});}
  try{const requestId=remoteHttpRequestId(req),call={operation:contract.operation,params:req.params as Record<string,string>,query:{...req.query,name,mime:(req.header('Content-Type')??'application/octet-stream').split(';')[0]} as Record<string,string>,...(requestId?{requestId}:{})};
   const result=requestId?await createDomainUploadFinalizer(handlers,receipts)(call,req.body,context(req,res)):await runDomainUpload(handlers,call,req.body,context(req,res));if(!result)return next();return res.status(result.status).json(result.body);
  }catch(error){const result=sessionOperationError(error);return res.status(result.status).json(result.body);}
 });
 for(const contract of owned.filter(c=>c.bodyKind!=='binary')){
  const method=contract.method.toLowerCase() as 'get'|'post'|'put'|'delete';
  const parse=contract.bodyKind==='json'?express.json({limit:contract.bodyLimit}):(_req:Request,_res:Response,next:()=>void)=>next();
  router[method](contract.path.slice(prefix.length),parse,async(req,res,next)=>{
   try{const trusted=context(req,res);trusted.assertAuthorized();trusted.signal.throwIfAborted();
    const call=validateRemoteCall({operation:contract.operation,params:req.params,query:req.query,...(req.body===undefined?{}:{body:req.body})});
    const result=await handlers[contract.operation](call,trusted);if(!result)return next();return sendRemoteOutcome(res,result);
   }catch(error){const result=sessionOperationError(error);return res.status(result.status).json(result.body);}
  });
 }
 return router;
}

/** Task 5 hands this function an already completed, server-owned staging source. */
export function createStagedUploadFinalizer(finalize:FinalizeRemoteUpload):FinalizeRemoteStagedUpload{return async(call,source,context)=>{
 try{
  context.assertAuthorized();context.signal.throwIfAborted();
  const checked=validateRemoteCall(call),contract=remoteContract(checked.operation)!;
  if(contract.bodyKind!=='binary')throw Object.assign(Error('此操作不接受文件。'),{status:400});
  if(!Number.isSafeInteger(source.size)||source.size<0)throw Object.assign(Error('文件大小无效。'),{status:400});
  if(source.size>contract.bodyLimit)throw Object.assign(Error('请求内容过大。'),{status:413});
  let bytes:Uint8Array;
  if(source.bytes)bytes=source.bytes;
  else{
   const handle=await open(source.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{const before=await handle.stat();if(!before.isFile()||before.size!==source.size)throw Object.assign(Error('上传文件发生变化。'),{status:409});
    const bounded=Buffer.alloc(source.size+1);let offset=0;while(offset<bounded.length){const read=await handle.read(bounded,offset,bounded.length-offset,offset);if(!read.bytesRead)break;offset+=read.bytesRead;}bytes=bounded.subarray(0,offset);const after=await handle.stat();if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Object.assign(Error('上传文件发生变化。'),{status:409});
   }finally{await handle.close();}
  }
  if(bytes.byteLength!==source.size)throw Object.assign(Error('上传文件发生变化。'),{status:409});
  context.assertAuthorized();context.signal.throwIfAborted();
  return finalize({...checked,query:{...checked.query,name:source.name,mime:source.mime}},bytes,context);
 }catch(error){return sessionOperationError(error);}
};}
