import {Duplex} from 'node:stream';
import {getCACertificates} from 'node:tls';
import WebSocket from 'ws';

const FRAME=16384;
const wire=(connection,multiplex=false)=>new WebSocket(connection.url,'butler-native-tcp-v1',{
 headers:multiplex?{...connection.headers,'X-Cloustra-Network-Mux':'1'}:connection.headers,
 perMessageDeflate:false,maxPayload:multiplex?FRAME+5:FRAME,
 handshakeTimeout:10000,ca:[...getCACertificates('default'),...getCACertificates('system')],
});
// An application-level heartbeat reaches the Mac, not merely the cloud relay.
// It opens no website TCP socket and does not touch website cache or cookies.
export async function connectCloud(connection,signal,onFailure){
 const {NativeNetworkMux}=await import('../generated/direct-mux.mjs');
 return new Promise((resolve,reject)=>{
  if(signal?.aborted)return reject(Error('连接已取消'));
  const ws=wire(connection,true);let ready=false,closed=false,timer,pending=false,mux;
  const close=()=>{if(closed)return;closed=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);mux?.close();ws.terminate();};
  const fail=error=>{if(closed)return;close();if(ready)onFailure(error);else reject(error);};
  const abort=()=>fail(Error('连接已取消'));
  const deadline=()=>{clearTimeout(timer);timer=setTimeout(()=>fail(Error('网页网络心跳超时')),10000);timer.unref();};
  const check=()=>{if(closed||pending||!ready)return;pending=true;deadline();ws.send(JSON.stringify({type:'ping'}),error=>{if(error)fail(error);});};
  const healthy=()=>{pending=false;clearTimeout(timer);timer=setTimeout(check,10000);timer.unref();};
  signal?.addEventListener('abort',abort,{once:true});deadline();
  ws.on('open',()=>ws.send(JSON.stringify({type:'probe'}),error=>{if(error)fail(error);}));
  ws.on('message',(bytes,binary)=>{
   try{
    if(binary){if(!ready||!mux)throw Error();mux.receive(bytes);if(pending)timer.refresh();return;}
    const value=JSON.parse(bytes.toString());
    if(!ready&&value.type==='ready'){
     if(value.mux===1)mux=new NativeNetworkMux('client',packet=>new Promise((sent,failed)=>{
      if(ws.readyState!==WebSocket.OPEN)return failed(Error('云端通道已关闭'));
      ws.send(packet,{binary:true},error=>error?failed(error):sent());
     }));
     const open=async(host,port,abort)=>{
      if(closed||abort?.aborted)return Promise.reject(Error('网页连接已取消'));
      return mux?streamFromWire(mux.open(),host,port,abort):openCloudStream(connection,host,port,abort);
     };
     ready=true;healthy();resolve({open,check,close});return;
    }
    if(ready&&pending&&value.type==='pong'){healthy();return;}throw Error();
   }catch{fail(Error('网页网络健康检查响应无效'));}
  });
  ws.on('error',()=>fail(Error('网页网络暂不可达，正在重连')));
  ws.on('close',()=>fail(Error('网页网络通道已断开')));
  if(signal?.aborted)abort();
 });
}
/** One authenticated, bounded duplex stream. No automatic reconnect/replay. */
export function openCloudStream(connection,host,port,signal){
  if(signal?.aborted)return Promise.reject(Error('网页连接已取消'));
  const ws=wire(connection);
 return streamFromWire(ws,host,port,signal);
}
export function openOnlyOfficeCloudStream(connection,signal){
 if(signal?.aborted)return Promise.reject(Error('编辑器连接已取消'));
 return connectedStream(wire(connection),{type:'onlyoffice'},signal);
}
export function streamFromWire(ws,host,port,signal){
 return connectedStream(ws,{type:'open',host,port},signal);
}
function connectedStream(ws,handshake,signal){
 return new Promise((resolve,reject)=>{
  let ready=false,ended=false;
  const stream=new Duplex({highWaterMark:65536,allowHalfOpen:true,
   read(){ws.resume();},
   write(chunk,_encoding,done){
    let offset=0;
    const next=()=>{
     if(ws.readyState!==WebSocket.OPEN)return done(Error('主机连接已断开'));
     if(offset===chunk.length)return done();
     const bytes=chunk.subarray(offset,offset+FRAME);offset+=bytes.length;
     ws.send(bytes,{binary:true},error=>error?done(error):next());
    };next();
   },
   final(done){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'end'}),{binary:false},done);else done(Error('主机连接已断开'));},
   destroy(error,done){clearTimeout(timer);signal?.removeEventListener('abort',abort);ws.terminate();done(error);},
  });
  // A connection may be revoked just before its caller attaches listeners.
  stream.on('error',()=>{});
  const fail=error=>{if(!ready)reject(error);stream.destroy(error);};
  const timer=setTimeout(()=>fail(Error('连接主机超时')),10000);timer.unref();
  const abort=()=>fail(Error('网页连接已取消'));
  signal?.addEventListener('abort',abort,{once:true});
  ws.on('open',()=>ws.send(JSON.stringify(handshake),{binary:false},error=>{if(error)fail(error);}));
  ws.on('error',()=>fail(Error('无法连接主机；请在云舱页检查配对和连接')));
  ws.on('message',(data,binary)=>{
   try{
    if(binary){if(!ready||ended)throw Error('Invalid stream');if(!stream.push(data))ws.pause();return;}
    const message=JSON.parse(data.toString());
    if(message.type==='connected'&&!ready){ready=true;clearTimeout(timer);resolve(stream);return;}
    if(message.type==='end'&&ready&&!ended){ended=true;stream.push(null);return;}
    throw Error('Invalid control');
   }catch{fail(Error('主机返回了无效的数据流'));}
  });
  ws.on('close',()=>{if(!ended)fail(Error('主机连接已断开'));else if(stream.readableEnded)stream.destroy();else stream.once('end',()=>stream.destroy());});
  if(signal?.aborted)abort();
 });
}
