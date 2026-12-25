import {AsyncWorkQueue} from '../shared/async-work-queue';
import {SESSION_FILE_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL,SESSION_FILE_BINARY_PROTOCOL,FILE_UPLOAD_WINDOW_BLOCKS,FILE_REQUEST_BYTES,FILE_RESPONSE_BYTES,fileReadySchema,fileRequestSchema,fileResultSchema,fileBlockSchema,fileBinaryResultSchema,type FileCommand} from '../shared/session-file-socket';
import {encodeFileBinary,decodeFileBinary} from '../shared/session-file-binary';
import type {BusinessCommand} from '../shared/direct-business-protocol';
import type {RemoteJsonResult} from '../shared/remote/contracts';
import type {TransferBlock} from '../shared/remote/transfers';
interface Options {url:string;token:string;check:()=>void;signal?:AbortSignal;createSocket?:(url:string,protocol:string)=>WebSocket}
export interface SessionFilePeer {
 signal:AbortSignal;capabilities:{files:true;downloadRanges:true;uploadRanges?:boolean;uploadWindow?:2};close():void;
 transfer(command:Exclude<BusinessCommand,{kind:'call'}>,signal?:AbortSignal):Promise<RemoteJsonResult>;
 writeStream(id:string,index:number,bytes:Uint8Array,sha256:string,signal?:AbortSignal):Promise<RemoteJsonResult>;
 readStream(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>;
 readStreamRange(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>;
}
const interrupted=()=>Object.assign(Error('文件传输连接中断，请核对原传输后继续；不会自动重复提交。'),{code:'NETWORK'});
export async function openSessionFileSocket(options:Options):Promise<SessionFilePeer>{
 // Negotiation may retry only before a ready file peer is returned; no command has been dispatched.
 for(const protocol of [SESSION_FILE_BINARY_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL]){
  try{return await connectSessionFileSocket(options,protocol);}catch{options.check();options.signal?.throwIfAborted();}
 }
 return connectSessionFileSocket(options,SESSION_FILE_PROTOCOL);
}
async function connectSessionFileSocket(options:Options,protocol:string):Promise<SessionFilePeer>{
 options.check();options.signal?.throwIfAborted();
 const socket=options.createSocket?.(options.url,protocol)??new WebSocket(options.url,protocol),lifetime=new AbortController();
 socket.binaryType='arraybuffer';
 const downloadQueue=new AsyncWorkQueue(2),requestQueue=new AsyncWorkQueue(4);
 const pending=new Map<string,{resolve:(result:RemoteJsonResult)=>void;reject:(error:Error)=>void;clear:()=>void}>();let ended=false,ready=false,uploadRanges=false,binaryFiles=false;
 let resolveReady!:()=>void,rejectReady!:(error:Error)=>void;
 const opened=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 const close=()=>{if(ended)return;ended=true;clearTimeout(handshake);options.signal?.removeEventListener('abort',close);socket.removeEventListener('message',receive);socket.removeEventListener('close',close);socket.removeEventListener('error',close);lifetime.abort();rejectReady(interrupted());for(const call of pending.values()){call.clear();call.reject(interrupted());}pending.clear();socket.close();};
 const handshake=setTimeout(close,5000);
 function receive(event:MessageEvent){try{
  options.check();
  if(typeof event.data!=='string'){
   if(!ready||!binaryFiles)throw interrupted();
   const bytes=event.data instanceof ArrayBuffer?new Uint8Array(event.data):ArrayBuffer.isView(event.data)?new Uint8Array(event.data.buffer,event.data.byteOffset,event.data.byteLength):undefined;
   if(!bytes)throw interrupted();const decoded=decodeFileBinary(bytes),result=fileBinaryResultSchema.parse(decoded.header),call=pending.get(result.id);
   if(!call)return;pending.delete(result.id);call.clear();call.resolve({status:result.status,body:{...result.body,bytes:decoded.bytes}});return;
  }
  if(new TextEncoder().encode(event.data).byteLength>FILE_RESPONSE_BYTES)throw interrupted();
  const raw=JSON.parse(event.data);if(!ready&&fileReadySchema.safeParse(raw).success){const capabilities=fileReadySchema.parse(raw);uploadRanges=capabilities.uploadRanges===true;binaryFiles=protocol===SESSION_FILE_BINARY_PROTOCOL&&capabilities.binaryFiles===true;if(protocol===SESSION_FILE_BINARY_PROTOCOL&&!binaryFiles)throw interrupted();ready=true;clearTimeout(handshake);resolveReady();return;}
  const result=fileResultSchema.parse(raw),call=pending.get(result.id);if(!call)return;pending.delete(result.id);call.clear();call.resolve({status:result.status,body:result.body});
 }catch{close();}}
 socket.addEventListener('message',receive);socket.addEventListener('close',close);socket.addEventListener('error',close);options.signal?.addEventListener('abort',close,{once:true});if(options.signal?.aborted)close();
 try{await opened;options.check();}catch(error){close();throw error;}
 const dispatch=(command:FileCommand,signal?:AbortSignal,timeout=35000,binaryBytes?:Uint8Array):Promise<RemoteJsonResult>=>{
  options.check();signal?.throwIfAborted();if(ended||socket.readyState!==1)throw interrupted();
  const frame=fileRequestSchema.parse({type:'file.request',id:crypto.randomUUID(),csrfToken:options.token,command});
  const payload=binaryBytes?encodeFileBinary({...frame,command:{...frame.command,bytes:undefined}},binaryBytes):JSON.stringify(frame);
  if((typeof payload==='string'?new TextEncoder().encode(payload).byteLength:payload.byteLength)>FILE_REQUEST_BYTES||pending.size>=4||socket.bufferedAmount>(uploadRanges?2*FILE_REQUEST_BYTES:262144))throw interrupted();
  return new Promise((resolve,reject)=>{
   const cancel=()=>{const call=pending.get(frame.id);if(!call)return;pending.delete(frame.id);call.clear();reject(new DOMException('File request cancelled','AbortError'));close();};
   const timer=setTimeout(close,timeout);pending.set(frame.id,{resolve,reject,clear:()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}});signal?.addEventListener('abort',cancel,{once:true});
   try{socket.send(payload);}catch{close();}
  });
 };
 const request=(command:FileCommand,signal?:AbortSignal,timeout=35000,binaryBytes?:Uint8Array):Promise<RemoteJsonResult>=>{
  const active=signal?AbortSignal.any([signal,lifetime.signal]):lifetime.signal;
  const send=()=>requestQueue.run(()=>dispatch(command,signal,timeout,binaryBytes),active);
  return command.kind.startsWith('download-')||command.kind==='transfer-release'?downloadQueue.run(send,active):send();
 };
 const read=async(id:string,index:number,range:boolean,signal?:AbortSignal):Promise<TransferBlock>=>{
  const result=await request({kind:range?'download-read-range':'download-read',id,index},signal);if(result.status>=400)throw Object.assign(interrupted(),{status:result.status});
  const binary=result.body&&typeof result.body==='object'&&'bytes'in result.body&&result.body.bytes instanceof Uint8Array?result.body.bytes:undefined;
  const block=fileBlockSchema.parse(binary?{...result.body as object,bytes:''}:result.body);if(block.index!==index||block.offset!==index*65536)throw interrupted();
  const bytes=binary??Uint8Array.from(atob(block.bytes),char=>char.charCodeAt(0));if(bytes.length>(range?1048576:65536))throw interrupted();return {index,offset:block.offset,bytes,sha256:block.sha256};
 };
 return {signal:lifetime.signal,capabilities:{files:true,downloadRanges:true,...(uploadRanges?{uploadRanges:true,uploadWindow:2 as const}:{})},close,transfer:request,readStream:(id,index,signal)=>read(id,index,false,signal),readStreamRange:(id,index,signal)=>read(id,index,true,signal),writeStream:(id,index,bytes,sha256,signal)=>{if(!bytes.length||bytes.length>(uploadRanges?1048576:65536))throw Error('File block too large');
  if(binaryFiles&&uploadRanges)return request({kind:'upload-write-range',id,index,bytes:'',sha256},signal,35000*FILE_UPLOAD_WINDOW_BLOCKS,bytes);
  let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);return request({kind:uploadRanges?'upload-write-range':'upload-write',id,index,bytes:btoa(binary),sha256},signal,uploadRanges?35000*FILE_UPLOAD_WINDOW_BLOCKS:35000);}};
}
