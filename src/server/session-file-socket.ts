import {randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {FILE_UPLOAD_WINDOW_BLOCKS,FILE_REQUEST_BYTES,FILE_RESPONSE_BYTES,fileRequestSchema,fileBinaryRequestSchema,type FileCommand} from '../shared/session-file-socket.js';
import {encodeFileBinary,decodeFileBinary} from '../shared/session-file-binary.js';
import {remoteContract} from '../shared/remote/registry.js';
import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts.js';
import type {DirectTransferService} from './direct-business-manager.js';
import type {RemoteContext} from './remote/types.js';
import {isAllowedPublicRequest} from './public-policy.js';
import {sessionOperationError} from './session-operations.js';
type Authorization=Pick<RemoteContext,'accessMode'|'csrfToken'|'principal'>;
const equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const unavailable=()=>Object.assign(Error('文件连接授权已失效，请重新连接。'),{status:403});
/** Dedicated bounded channel; bulk frames never block the service /events socket. */
export function bindSessionFileSocket(socket:WebSocket,options:{transfers:DirectTransferService;authorize:()=>Authorization|null;uploadRanges?:boolean;binaryFiles?:boolean}){
 const calls=new Map<string,AbortController>(),downloads=new Set<string>(),transfers=new Set<string>();let stopped=false;
 const auth=()=>{try{return options.authorize();}catch{return null;}};
 const stop=()=>{if(stopped)return;stopped=true;for(const controller of calls.values())controller.abort();calls.clear();for(const id of downloads)void options.transfers.abandonDownload?.(id).catch(()=>{});downloads.clear();socket.off('message',receive);socket.off('close',stop);socket.off('error',stop);};
 function admit(id:string){if(!transfers.has(id)&&transfers.size>=2)throw Object.assign(Error('同时传输的文件过多。'),{status:429});transfers.add(id);}
 function policy(call:RemoteCall,context:RemoteContext){const contract=remoteContract(call.operation)!;if(['core.uploadAttachment','core.uploadCodexImage'].includes(call.operation))return;const path=contract.path.replace(/:([A-Za-z]+)/g,(_,name:string)=>encodeURIComponent(call.params[name]));if(context.accessMode==='public'&&!isAllowedPublicRequest(contract.method,path))throw unavailable();}
 async function execute(command:FileCommand|{kind:'upload-write-range';id:string;index:number;bytes:Uint8Array;sha256:string},context:RemoteContext):Promise<RemoteJsonResult>{
  const service=options.transfers;
  if(command.kind==='upload-create'){policy(command.metadata.purpose,context);admit(command.metadata.id);return {status:200,body:await service.createUpload(context,command.metadata)};}
  if(command.kind==='upload-status'){const result=await service.status(context,command.id);if(result.state==='uploading')admit(command.id);return {status:200,body:result};}
  if(command.kind==='upload-write-range'){if(!options.uploadRanges||!service.writeRange||!transfers.has(command.id))throw unavailable();return {status:200,body:await service.writeRange(context,command.id,command.index,typeof command.bytes==='string'?Buffer.from(command.bytes,'base64'):command.bytes,command.sha256)};}
  if(command.kind==='upload-write'){if(!transfers.has(command.id))throw unavailable();return {status:200,body:await service.writeChunk(context,command.id,command.index,Buffer.from(command.bytes,'base64'),command.sha256)};}
  if(command.kind==='upload-complete'){const result=await service.completeUpload(context,command.id);transfers.delete(command.id);return result;}
  if(command.kind==='transfer-release'){await service.release(context,command.id);downloads.delete(command.id);transfers.delete(command.id);return {status:200,body:{released:true}};}
  if(command.kind==='download-open'){
   policy(command.call,context);const id=randomUUID();downloads.add(id);
   try{const manifest=await service.openDownload(context,command.call,id);if(stopped||context.signal.aborted){await service.abandonDownload?.(id);context.signal.throwIfAborted();}return {status:200,body:manifest};}
   catch(error){downloads.delete(id);transfers.delete(id);await service.abandonDownload?.(id).catch(()=>{});throw error;}
  }
  if((command.kind!=='download-read'&&command.kind!=='download-read-range')||!downloads.has(command.id))throw unavailable();
  const range=command.kind==='download-read-range';
  const block=range&&service.readDownloadRange?await service.readDownloadRange(context,command.id,command.index):await service.readDownload(context,command.id,command.index);
  if(block.bytes.length>(range?1048576:65536))throw Error('Invalid file block');
  return {status:200,body:{index:block.index,offset:block.offset,sha256:block.sha256,bytes:options.binaryFiles?block.bytes:Buffer.from(block.bytes).toString('base64')}};
 }
 function receive(data:RawData,binary:boolean){
  const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.from(data as ArrayBuffer);
  if(binary&&!options.binaryFiles||bytes.length>FILE_REQUEST_BYTES){socket.close(1008,'Invalid file frame');return;}
  let frame:ReturnType<typeof fileRequestSchema.parse>|(ReturnType<typeof fileBinaryRequestSchema.parse>&{command:{bytes:Uint8Array}});
  try{if(binary){const decoded=decodeFileBinary(bytes),header=fileBinaryRequestSchema.parse(decoded.header);frame={...header,command:{...header.command,bytes:decoded.bytes}};}else frame=fileRequestSchema.parse(JSON.parse(bytes.toString()));}catch{socket.close(1008,'Invalid file frame');return;}
  if(calls.size>=4||calls.has(frame.id)){socket.close(1008,'Invalid file request');return;}
  const initial=auth(),controller=new AbortController();calls.set(frame.id,controller);
  const context:RemoteContext={accessMode:initial?.accessMode??'public',csrfToken:initial?.csrfToken??'',principal:initial?.principal,signal:controller.signal,assertAuthorized(){const fresh=auth();if(!initial?.principal||!fresh?.principal||fresh.accessMode!==initial.accessMode||JSON.stringify(fresh.principal)!==JSON.stringify(initial.principal)||!equal(frame.csrfToken,fresh.csrfToken))throw unavailable();}};
  const timeout=frame.command.kind==='upload-write-range'?30000*FILE_UPLOAD_WINDOW_BLOCKS:30000;
  const timer=setTimeout(()=>{controller.abort();socket.close(1013,'File request timeout');},timeout);timer.unref();
  void(async()=>{let result:RemoteJsonResult;try{context.assertAuthorized();result=await execute(frame.command,context);context.assertAuthorized();}catch(error){result=sessionOperationError(error);}
   if(controller.signal.aborted||stopped||socket.readyState!==WebSocket.OPEN)return;
   const body=result.body as {bytes?:unknown}|undefined,raw=body?.bytes;
   const payload=options.binaryFiles&&raw instanceof Uint8Array?encodeFileBinary({type:'file.result',id:frame.id,...result,body:{...body,bytes:undefined}},raw):JSON.stringify({type:'file.result',id:frame.id,...result});
   if((typeof payload==='string'?Buffer.byteLength(payload):payload.byteLength)>FILE_RESPONSE_BYTES||socket.bufferedAmount>2*FILE_RESPONSE_BYTES){socket.close(1013,'File connection busy');return;}
   socket.send(payload);
  })().catch(()=>socket.close(1011,'File response unavailable')).finally(()=>{clearTimeout(timer);calls.delete(frame.id);});
 }
 socket.on('message',receive);socket.on('close',stop);socket.on('error',stop);socket.send(JSON.stringify({type:'file.ready',version:1,...(options.uploadRanges&&options.transfers.writeRange?{uploadRanges:true}:{}),...(options.binaryFiles?{binaryFiles:true}:{})}));return stop;
}
