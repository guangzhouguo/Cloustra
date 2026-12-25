import {createServer} from 'node:net';
import {randomUUID} from 'node:crypto';
import WebSocket,{WebSocketServer} from 'ws';
import {NativeThreadRouting,requiresNativeThreadRouting} from './codex-native-routing.mjs';
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const escapedDesktopId='cloustra-desktop:';
// Every client owns its native WS and original server-request namespace. Only
// loading/admission is coordinated; notifications and tool approvals stream on.
export function nativeProxyChannel({upstream,routing,output,onClose=()=>{},desktop=false}){
 const pending=new Map();let closed=false;
 const call=(method,params)=>new Promise((resolve,reject)=>{
  if(closed||upstream.readyState!==WebSocket.OPEN){reject(Error('Native transport closed'));return;}
  const id='cloustra-'+randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(Object.assign(Error('Native RPC outcome unknown'),{uncertain:true}));},30000);timer.unref();
  pending.set(id,{resolve,reject,timer});upstream.send(JSON.stringify({id,method,params}),error=>{if(error){clearTimeout(timer);pending.delete(id);reject(Object.assign(error,{uncertain:true}));}});
 });
 const close=()=>{if(closed)return;closed=true;for(const p of pending.values()){clearTimeout(p.timer);p.reject(Object.assign(Error('Native transport closed'),{uncertain:true}));}pending.clear();routing.disconnect(call);upstream.terminate();onClose();};
 upstream.on('close',close);upstream.on('error',close);
 upstream.on('message',bytes=>{
  let m;try{m=JSON.parse(bytes.toString());}catch{close();return;}
  if(m.method==='thread/closed'&&typeof m.params?.threadId==='string')routing.nativeThreadClosed(m.params.threadId);
  const p=m.method===undefined?pending.get(m.id):null;
  if(p){pending.delete(m.id);clearTimeout(p.timer);if(m.error){const e=Error(m.error.message??'Native RPC failed');e.code=m.error.code;p.reject(e);}else p.resolve(m.result);}
  else if(!closed){
   if(desktop&&m.method===undefined&&typeof m.id==='string'&&m.id.startsWith(escapedDesktopId)){
    output(JSON.stringify({...m,id:m.id.slice(escapedDesktopId.length)}));
   }else output(bytes.toString());
  }
 });
 const input=async line=>{
  let m;try{m=JSON.parse(line);}catch{close();return;}
  if(!m||typeof m!=='object'||closed)return;
  if(typeof m.method!=='string'||m.id===undefined){upstream.send(line);return;}
  if(desktop&&!requiresNativeThreadRouting(m.method)&&!m.method.startsWith('cloustra/')){
   // The window owns the deadlines for native RPCs that need no relay work.
   // Escape the relay's private ID namespace so concurrent calls cannot clash.
   const reserved=typeof m.id==='string'&&m.id.startsWith('cloustra-');
   upstream.send(reserved?JSON.stringify({...m,id:escapedDesktopId+m.id}):line);
   return;
  }
  try{
   let result;
   if(m.method==='cloustra/inference/restore-personal'&&!desktop){const p=object(m.params);result=await routing.restorePersonal(p.threadId,p.baseUrl,call);}
   else if(m.method==='cloustra/inference/proof'){const p=object(m.params);result={bound:await routing.proof(p.threadId,p.baseUrl)||await routing.adopt(p.threadId,p.baseUrl,call)};}
   else if(m.method==='cloustra/inference/request'){
    const p=object(m.params);if(!['thread/start','thread/resume','thread/fork','thread/queue/add','thread/queue/start','thread/queue/update','thread/settings/update','turn/steer','turn/start'].includes(p.method))throw Error('Unsupported native routing operation');
    result=await routing.request(p.method,p.params,call,p.baseUrl);
   }else if(m.method.startsWith('cloustra/'))throw Error('Unsupported native routing operation');
   else {
    // A native window may resume directly or interleave reads from multiple
    // windows. Its startup selectors are never an explicit settings change.
    result=await routing.request(m.method,m.params,call,undefined,desktop&&m.method==='thread/resume',desktop);
   }
   if(!closed)output(JSON.stringify({id:m.id,result}));
  }catch(error){if(!closed)output(JSON.stringify({id:m.id,error:{code:error.delivery==='not-sent'?-32090:error.delivery==='unknown'?-32091:Number.isInteger(error.code)?error.code:-32001,message:error.message,...(error.delivery==='not-sent'&&error.reason==='native-permissions-required'?{data:{reason:error.reason}}:{})}}));}
 };
 return {input,close};
}
// The native byte proxy forwards stdin/stdout verbatim. Its private Unix peer
// accepts JSON lines; only the native app-server side uses WebSocket frames.
function stdioPeer(serverSocket, endpoint, routing) {
 const upstream=new WebSocket(endpoint,{handshakeTimeout:2000,perMessageDeflate:false,maxPayload:128*1024*1024});
 const limit=128*1024*1024;
 let channel;
 serverSocket.on('error',()=>serverSocket.destroy());
 serverSocket.on('close',()=>{channel?.close();upstream.terminate();});
 upstream.on('error',()=>serverSocket.destroy());
 upstream.once('close',()=>serverSocket.destroy());
 upstream.once('open',()=>{
  if(serverSocket.destroyed){upstream.terminate();return;}
  channel=nativeProxyChannel({
   upstream,routing,
   output:line=>{
    if(!serverSocket.write(line+'\n'))upstream.pause();
   },
   onClose:()=>serverSocket.destroy()
  });
  serverSocket.on('drain',()=>upstream.resume());
  let fragments=[],size=0;
  serverSocket.on('data',chunk=>{
   let start=0;
   while(start<chunk.length){
    const end=chunk.indexOf(10,start);
    const part=chunk.subarray(start,end===-1?chunk.length:end);
    size+=part.length;
    if(size>limit){serverSocket.destroy();return;}
    fragments.push(part);
    if(end===-1)break;
    if(size)void channel.input(Buffer.concat(fragments,size).toString()).catch(()=>serverSocket.destroy());
    fragments=[];size=0;start=end+1;
   }
  });
  serverSocket.resume();
 });
}
export async function nativeProxyServer({endpoint,stdioSocket,directory,codexHome,gui,output,onGuiClose}){
 const routing=new NativeThreadRouting({directory,codexHome}),channels=new Set();
 const guiChannel=nativeProxyChannel({upstream:gui,routing,output,onClose:onGuiClose,desktop:true});
 if(stdioSocket){
  const peers=new Set();
  const server=createServer({pauseOnConnect:true},peer=>{
   peers.add(peer);peer.once('close',()=>peers.delete(peer));
   stdioPeer(peer,endpoint,routing);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(stdioSocket,resolve);});
  return {endpoint:stdioSocket,input:guiChannel.input,close:async()=>{
   guiChannel.close();for(const peer of peers)peer.destroy();
   await new Promise(resolve=>server.close(resolve));
  }};
 }
 const server=new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:128*1024*1024,perMessageDeflate:false,verifyClient:({origin,req},done)=>done(!origin&&req.url==='/',403)});
 await new Promise((r,j)=>{server.once('listening',r);server.once('error',j);});
 server.on('connection',client=>{
  const upstream=new WebSocket(endpoint,{handshakeTimeout:2000,perMessageDeflate:false,maxPayload:128*1024*1024});upstream.on('error',()=>{});let channel;const queued=[];let queuedBytes=0;
  client.on('message',bytes=>{if(channel)void channel.input(bytes.toString());else if((queuedBytes+=bytes.length)<=8*1024*1024)queued.push(bytes.toString());else client.close(1009);});
  client.on('close',()=>{channel?.close();upstream.terminate();});client.on('error',()=>client.close());
  upstream.once('open',()=>{
   if(client.readyState!==WebSocket.OPEN){upstream.terminate();return;}
   channel=nativeProxyChannel({upstream,routing,output:line=>{if(client.readyState===WebSocket.OPEN){client.send(line);if(client.bufferedAmount>128*1024*1024)client.close(1009);}},onClose:()=>{channels.delete(channel);client.close();}});channels.add(channel);
   for(const line of queued)void channel.input(line);queued.length=0;
  });
  upstream.once('error',()=>client.close());
 });
 return {endpoint:'ws://127.0.0.1:'+server.address().port,input:guiChannel.input,close:async()=>{guiChannel.close();for(const channel of channels)channel.close();for(const client of server.clients)client.terminate();await new Promise(r=>server.close(r));}};
}
