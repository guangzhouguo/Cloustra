import {AsyncWorkQueue} from '../shared/async-work-queue.js';
import {Router,json,type Request,type Response} from 'express';
import {z} from 'zod';
import type {DirectTransfers} from './direct-transfers.js';
import type {RemoteContext} from './remote/types.js';
import {sessionOperationError} from './session-operations.js';
import {validateRemoteCall} from '../shared/remote/registry.js';

/** Mount behind pairing and CSRF gates. Clients never supply filesystem paths or owners. */
export function downloadTransferRoutes(service:DirectTransfers,context:(req:Request,res:Response)=>RemoteContext){
 const router=Router();router.use(json({limit:'32kb',inflate:false}));
 const ranges=new AsyncWorkQueue(16);
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 router.get('/',(req,res)=>{context(req,res).assertAuthorized();res.json({version:1,rangeBytes:1048576});});
 router.post('/',async(req,res)=>{
  let createdId:string|undefined;
  const reclaim=()=>{if(createdId&&!res.writableFinished)void service.abandonDownload(createdId).catch(()=>{});};
  res.once('close',reclaim);
  try{
   const {id,call}=z.object({id:z.string().uuid().optional(),call:z.unknown()}).strict().parse(req.body);
   const manifest=await service.openDownload(context(req,res),validateRemoteCall(call),id);createdId=manifest.id;
   if(res.destroyed){reclaim();return;}res.status(201).json(manifest);
  }catch(error){if(!res.destroyed){const result=sessionOperationError(error);res.status(result.status).json(result.body);}}
 });
 router.get('/:id/ranges/:index',async(req,res)=>{
  const abort=new AbortController(),cancel=()=>abort.abort();res.once('close',cancel);
  try{await ranges.run(async()=>{
  const id=z.string().uuid().parse(req.params.id),index=z.coerce.number().int().nonnegative().refine(n=>n%16===0&&Number.isSafeInteger(n*65536)).parse(req.params.index);
  const block=await service.readDownloadRange(context(req,res),id,index);
  res.setHeader('X-Cloustra-Range-Sha256',block.sha256);res.setHeader('X-Cloustra-Range-Offset',block.offset);if(!res.destroyed)await new Promise<void>((resolve,reject)=>{
   const cleanup=()=>{res.removeListener('finish',done);res.removeListener('close',done);};
   const done=()=>{cleanup();resolve();};
   res.once('finish',done);res.once('close',done);
   try{res.type('application/octet-stream').send(Buffer.from(block.bytes));}catch(error){cleanup();reject(error);}
  });
  },abort.signal);
 }catch(error){if(!res.destroyed){const result=sessionOperationError(error);res.status(result.status).json(result.body);}}finally{res.removeListener('close',cancel);}});
 router.delete('/:id',async(req,res)=>{try{await service.releaseDownload(context(req,res),z.string().uuid().parse(req.params.id));res.status(204).end();}catch(error){const result=sessionOperationError(error);res.status(result.status).json(result.body);}});
 return router;
}
