import {z} from 'zod';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {openSourceFile,sourceFileChunks} from './source-file.js';
import {sessionOperationError} from '../session-operations.js';
import type {Router,Request,Response} from 'express';
import {REMOTE_CONTRACTS} from '../../shared/remote/registry.js';
import type {RemoteContract,RemoteCall} from '../../shared/remote/contracts.js';
import type {ExecuteRemote,RemoteContext,RemoteOutcome} from './types.js';
/** This header supplies only business identity; authority comes from context. */
export function remoteHttpRequestId(req:Request):string|undefined{return z.string().uuid().optional().parse(req.header('X-Butler-Request-Id'));}
export async function sendRemoteOutcome(res:Response,result:RemoteOutcome){
 if(result.httpHeaders)for(const [key,value] of Object.entries(result.httpHeaders))res.setHeader(key,value);
 if(result.kind==='json')return result.status===204?res.status(204).end():res.status(result.status).json(result.body);
 const {file}=result;res.status(result.status).type(file.mime);
 if(file.disposition==='attachment')res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
 else if(file.disposition==='inline')res.setHeader('Content-Disposition','inline');
 if(file.sandbox)res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
 if(file.path&&file.expectedFileVersion){
  const handle=await openSourceFile(file);
  try{res.setHeader('Content-Length',file.size);await pipeline(Readable.from(sourceFileChunks(handle,file)),res);}catch(error){res.destroy(error instanceof Error?error:undefined);}finally{await handle.close();}
  return res;
 }
 return file.bytes?res.send(Buffer.from(file.bytes)):res.sendFile(file.path!,{dotfiles:'allow'});
}
/** Mount after existing authentication/CSRF; JSON bodies must already be parsed. */
export function bindRemoteHttp(router:Router,execute:ExecuteRemote,context:(req:Request,res:Response)=>RemoteContext,contracts:readonly RemoteContract[]=REMOTE_CONTRACTS,prefix=''){
 for(const contract of contracts){
  if(contract.bodyKind==='binary')continue;
  const path=prefix?contract.path.slice(prefix.length):contract.path;
  router[contract.method.toLowerCase() as 'get'|'post'|'put'|'delete'](path,async(req:Request,res:Response)=>{
   // Keep repeated query values as arrays until validation rejects them. Never
   // coerce caller-controlled headers or auth into the business call.
   try{
    const requestId=remoteHttpRequestId(req);
    const call={operation:contract.operation,params:req.params,query:req.query,...(req.body===undefined?{}:{body:req.body}),...(requestId?{requestId}:{})} as RemoteCall;
    return sendRemoteOutcome(res,await execute(call,context(req,res)));
   }catch(error){return sendRemoteOutcome(res,{kind:'json',...sessionOperationError(error)});}
  });
 }
}
