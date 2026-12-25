import {readFile,lstat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {createHash} from 'node:crypto';
import WebSocket from 'ws';
import {nativeBrowserConnectionSchema,DAILY_CHROME_VERSION,DAILY_CHROME_LIMITS,DailyChromePacketReader,packDailyChromeMessage,privatePath} from '../generated/owned-browser.mjs';
/** Authenticated loopback source transport. A reconnect never recreates a page
 * or repeats a command; the host requests fresh document state instead. */
export function startNativeBrowserConnection({source,configPath,onState=()=>{},retryMs=1000}){
 let socket,timer,closed=false,connecting=false;const ids=new Set(),receipts=new Map();let queue=Promise.resolve(),queuedBytes=0;
 const status=(connected,error='')=>onState({connected,error});
 const send=async(value,target=socket)=>{
  if(target?.readyState!==WebSocket.OPEN)return Promise.resolve();const packets=packDailyChromeMessage(value).map(value=>JSON.stringify(value)),size=packets.reduce((n,value)=>n+Buffer.byteLength(value),0);if(queuedBytes+size>16777216){target.close(1013,'Source queue full');return Promise.resolve();}queuedBytes+=size;
  const pending=queue.catch(()=>{}).then(async()=>{for(const data of packets){if(closed||socket!==target||target.readyState!==WebSocket.OPEN)return;await new Promise((resolve,reject)=>target.send(data,error=>error?reject(error):resolve()));}}).finally(()=>queuedBytes-=size);queue=pending;return pending;
 };
 const receive=async(request,target)=>{
  const digest=createHash('sha256').update(JSON.stringify([request.sourceId,request.command])).digest('hex');let record=receipts.get(request.requestId);
  if(record&&record.digest!==digest){await send({version:DAILY_CHROME_VERSION,type:'response',epoch:source.state.epoch,sourceId:request.sourceId,requestId:request.requestId,ok:false,error:{code:'REQUEST_REUSED',message:'请求编号已用于其他操作。'}},target);return;}
  if(!record){const value=(async()=>{
   if(request.command.kind==='open'){
    if(ids.has(request.sourceId))throw Object.assign(Error('网页标识已登记。'),{code:'REQUEST_REUSED'});ids.add(request.sourceId);
    try{const input={...(request.command.url?{url:request.command.url}:{}),...(request.command.viewport?{viewport:request.command.viewport}:{})};return(await source.create('native-source',Object.keys(input).length?input:undefined,request.sourceId)).value;}catch(error){ids.delete(request.sourceId);throw error;}
   }
   if(!ids.has(request.sourceId))throw Object.assign(Error('源网页已关闭。'),{code:'SOURCE_CLOSED'});
   return source.call('native-source',request.sourceId,request.command,{requestId:request.requestId});
  })();record={digest,value,done:false};receipts.set(request.requestId,record);value.then(()=>record.done=true,()=>record.done=true);if(receipts.size>2048)for(const[id,entry]of receipts){if(receipts.size<=1024)break;if(entry.done)receipts.delete(id);}}
  try{const value=await record.value;await send({version:DAILY_CHROME_VERSION,type:'response',epoch:source.state.epoch,sourceId:request.sourceId,requestId:request.requestId,ok:true,value},target);}catch(error){await send({version:DAILY_CHROME_VERSION,type:'response',epoch:source.state.epoch,sourceId:request.sourceId,requestId:request.requestId,ok:false,error:{code:typeof error.code==='string'?error.code:'SOURCE_ERROR',message:'网页操作未完成，请重新读取状态。'}},target);}
 };
 const off=source.onEvent((id,event)=>{if(event.kind==='source.child')ids.add(event.childId);if(ids.has(id))void send({version:DAILY_CHROME_VERSION,type:'event',epoch:source.state.epoch,sourceId:id,event}).catch(()=>socket?.close());if(event.kind==='source.closed')ids.delete(id);});
 const schedule=()=>{if(!closed){clearTimeout(timer);timer=setTimeout(()=>void connect(),retryMs);timer.unref?.();}};
 async function connect(){if(closed||connecting||socket?.readyState===WebSocket.OPEN)return;connecting=true;let current;
  try{
   const info=await lstat(configPath);if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(configPath,info)||!privatePath(dirname(configPath)))throw Error('Private source registration required');const config=nativeBrowserConnectionSchema.parse(JSON.parse(await readFile(configPath,'utf8')));if(closed)return;
   current=new WebSocket(config.endpoint,{headers:{Authorization:'Bearer '+config.token},handshakeTimeout:5000,maxPayload:DAILY_CHROME_LIMITS.nativeMessageBytes,perMessageDeflate:false});socket=current;const reader=new DailyChromePacketReader();
   current.on('open',()=>{if(closed||socket!==current){current.close();return;}void send({version:DAILY_CHROME_VERSION,type:'hello',epoch:source.state.epoch,extensionId:config.clientId,chromeVersion:process.versions.chrome??'native',capabilities:source.state.capabilities,sources:[...ids]},current).then(()=>status(true),()=>current.close());});
   current.on('message',raw=>{try{const message=reader.read(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(raw))));if(!message)return;if(message.type!=='request'||message.epoch!==source.state.epoch)throw Error('Unexpected source message');void receive(message,current).catch(()=>current.close(1008,'Invalid source request'));}catch{current.close(1008,'Invalid source request');}});
   current.on('error',()=>{});current.on('close',()=>{reader.clear();if(socket===current){socket=undefined;status(false,'浏览器连接暂时中断，正在恢复。');schedule();}});
  }catch{status(false,'正在连接主机浏览器。');schedule();}finally{connecting=false;}
 }
 void connect();return{get connected(){return socket?.readyState===WebSocket.OPEN;},async close(){if(closed)return;closed=true;clearTimeout(timer);off();socket?.terminate();socket=undefined;await queue.catch(()=>{});}};
}
