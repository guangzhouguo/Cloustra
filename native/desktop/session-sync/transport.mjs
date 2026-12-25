import {readFile,lstat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {getCACertificates} from 'node:tls';
import WebSocket from 'ws';
import {privatePath} from '../generated/owned-browser.mjs';
import {SESSION_BYTES,SESSION_PROTOCOL} from './cookies.mjs';
import {CookieAuthority} from './authority.mjs';
import {CookieReplica} from './replica.mjs';

const send=(ws,value)=>new Promise((resolve,reject)=>{const text=JSON.stringify(value);if(ws.readyState!==WebSocket.OPEN||Buffer.byteLength(text)>SESSION_BYTES||ws.bufferedAmount>SESSION_BYTES)return reject(Error('网站会话连接不可用'));ws.send(text,error=>error?reject(Error('网站会话连接中断')):resolve());});

export async function startHostSessionSync({cookies,configPath,retryMs=1500,handlePageCommand}){
 const authority=new CookieAuthority({cookies});const cookieReady=await authority.start().then(()=>true,()=>false);let ws,timer,closed=false;
 const off=authority.onChange(delta=>{if(ws?.readyState===WebSocket.OPEN)void send(ws,delta).catch(()=>ws?.terminate());});
 const schedule=()=>{if(!closed){clearTimeout(timer);timer=setTimeout(connect,retryMs);timer.unref();}};
 async function connect(){try{
  const info=await lstat(configPath);if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(configPath,info)||!privatePath(dirname(configPath)))throw Error();
  const config=JSON.parse(await readFile(configPath,'utf8')),url=new URL(config.endpoint);if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.pathname!=='/api/native/desktop-browser'||! /^[a-f0-9]{64}$/.test(config.token))throw Error();url.pathname='/api/native/desktop-session';if(closed)return;
  const current=new WebSocket(url,{headers:{Authorization:'Bearer '+config.token},maxPayload:65536,perMessageDeflate:false,handshakeTimeout:5000});ws=current;
  current.on('open',()=>void send(current,{type:'ready'}).catch(()=>current.terminate()));current.on('error',()=>{});current.once('close',()=>{if(ws===current){ws=undefined;schedule();}});
  current.on('message',(raw,binary)=>{void(async()=>{
   if(binary||closed||ws!==current)throw Error();const m=JSON.parse(raw.toString());if(typeof m.id!=='string')throw Error();
   if(m.type==='page-command'){
    let value;try{if(!handlePageCommand)throw Error();value=await handlePageCommand(m.command);}catch{await send(current,{type:'page-reply',id:m.id,ok:false});return;}
    if(!closed&&ws===current)await send(current,{type:'page-reply',id:m.id,ok:true,value});return;
   }
   if(typeof m.clientId!=='string')throw Error();
   let value;try{if(!cookieReady)throw Error();value=m.type==='snapshot'?await authority.snapshot():m.type==='write'?await authority.write(m):m.type==='check'?{epoch:authority.epoch,version:authority.version}:undefined;if(value===undefined)throw Error();}
   catch{await send(current,{type:'reply',clientId:m.clientId,id:m.id,ok:false});return;}
   if(!closed&&ws===current)await send(current,{type:'reply',clientId:m.clientId,id:m.id,ok:true,value});
  })().catch(()=>current.close(1008,'Invalid session request'));});
 }catch{schedule();}}
 void connect();return {authority,async close(){if(closed)return;closed=true;clearTimeout(timer);off();ws?.terminate();authority.close();}};
}

/** Channel readiness is distinct from network readiness. No write is replayed. */
export function startClientSessionSync({cookies,connection,onState=()=>{},retryMs=2000}){
 let ws,timer,heartbeat,closed=false,generation=0,connecting=false,active=false,lastError='',degraded=false,degrading,browsing,reconnecting,initializing,verified=false,clearOnFailure=false,released=false,failures=0;
 const pending=new Map(),waiters=new Set();
 const unavailable=message=>Object.assign(Error(message),{syncTransport:true});
 const report=message=>{lastError=message;onState(replica.ready);};
 const replica=new CookieReplica({cookies,onFailure:({clear=true}={})=>{clearOnFailure ||= clear;if(!lastError)report(clear?'主机网站登录资料未能应用，正在自动重试':'主机登录更新暂未确认，正在自动重试');ws?.terminate();},onState:ready=>{
  if(ready){lastError='';verified=true;degraded=false;clearOnFailure=false;failures=0;}onState(ready);
  if(ready)for(const waiter of [...waiters])waiter.finish();
 },request:message=>{
  const current=ws;if(current?.readyState!==WebSocket.OPEN)return Promise.reject(unavailable('主机登录同步尚未连接'));
  const id=randomUUID();return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{pending.delete(id);reject(unavailable('主机登录同步超时'));current.terminate();},15000);timeout.unref();pending.set(id,{resolve,reject,timeout});void send(current,{...message,id}).catch(error=>{clearTimeout(timeout);pending.delete(id);reject(unavailable('主机登录同步中断'));});});
 }});
 const rejectPending=()=>{for(const p of pending.values()){clearTimeout(p.timeout);p.reject(unavailable('主机登录同步中断'));}pending.clear();};
 const schedule=()=>{if(!closed&&active){clearTimeout(timer);timer=setTimeout(()=>{timer=undefined;void connect();},Math.min(30000,retryMs*2**Math.min(failures,4)));timer.unref();}};
 // Only invalidate after a real channel failure. A browsing deadline must not
 // cancel an otherwise healthy snapshot. Preserve verified state on transient
 // loss; a fresh host snapshot wins before writes are enabled again.
 function degrade(){
  if(degrading)return degrading;if(closed)return Promise.reject(Error('主机连接已关闭'));
  degraded=true;released=true;++generation;clearTimeout(timer);clearInterval(heartbeat);const previous=ws;ws=undefined;
  const reset=replica.invalidate({clear:clearOnFailure});previous?.terminate();rejectPending();
  const work=reset.finally(()=>{if(degrading===work)degrading=undefined;if(!closed){onState(false);schedule();failures++;}});degrading=work;return work;
 }
 async function connect(){
  if(closed||connecting||degrading||ws&&(ws.readyState===WebSocket.OPEN||ws.readyState===WebSocket.CONNECTING))return;
  connecting=true;const version=++generation;
  try{
   // Discard an unverified jar once at context startup, not on every request or
   // retry. This is separate from the slow network snapshot.
   if(!initializing)initializing=replica.invalidate();await initializing;
   const config=await connection();if(closed||version!==generation)return;
   const current=new WebSocket(config.url,SESSION_PROTOCOL,{headers:{...config.headers,'X-Cloustra-Native-Session':'1'},ca:[...getCACertificates('default'),...getCACertificates('system')],maxPayload:SESSION_BYTES,perMessageDeflate:false,handshakeTimeout:10000});ws=current;
   current.on('unexpected-response',(_request,response)=>{
    if(ws===current){
     const status=response.statusCode;
     const temporary=status===408||status===429||(status>=500&&status<600);
     clearOnFailure ||= !temporary;
     report(temporary?`主机登录同步暂不可用（HTTP ${status}），正在自动重试`:`主机登录同步连接被云端拒绝（${status??'未知状态'}）`);
    }
    response.resume();current.terminate();
   });
   current.on('error',error=>{if(ws!==current||lastError)return;const code=typeof error.code==='string'&&/^[A-Z_0-9]{1,64}$/.test(error.code)?error.code:'NETWORK';report(`主机登录同步连接失败（${code}），正在自动重试`);});
   current.once('close',(code,reason)=>{
    if(ws!==current)return;
    if(code===1008){
     clearOnFailure=true;
     switch(reason.toString()){
      case 'Host browser unavailable': report('主机浏览器尚未就绪，正在自动重连');break;
      case 'Session authorization required': report('网站会话同步授权已失效，请检查所选主机的连接授权');break;
      default: report('主机网站会话同步暂不可用，正在自动重试');
     }
    }
    void degrade().catch(()=>{});
   });
   current.on('message',(raw,binary)=>{if(ws!==current||closed)return;try{if(binary)throw Error();const message=JSON.parse(raw.toString());if(message.type==='reply'){const p=pending.get(message.id);if(!p)return;pending.delete(message.id);clearTimeout(p.timeout);message.ok?p.resolve(message.value):p.reject(unavailable('主机登录同步未完成'));}else replica.receive(message);}catch{current.close(1008,'Invalid session response');}});
   current.on('open',()=>{void replica.start().then(()=>{if(ws!==current||closed)return;heartbeat=setInterval(()=>{
    if(ws!==current)return;
    void replica.request({type:'check'}).then(value=>{if(ws===current&&(value.epoch!==replica.epoch||value.version!==replica.version))replica.receive({type:'reset'});},()=>current.terminate());
   },20000);heartbeat.unref();},()=>{if(ws===current){clearOnFailure=true;if(!lastError)report('主机网站登录初始化未完成，正在自动重试');current.terminate();}});});
  }catch{if(version===generation&&!closed){report('无法读取连接授权，正在重新核对登录状态');void degrade().catch(()=>{});}}
  finally{connecting=false;if(!closed&&version!==generation&&!degrading)schedule();}
 }
 const prepare=()=>{
  if(closed)return Promise.reject(Error('主机连接已关闭'));if(reconnecting)return reconnecting.then(prepare);if(replica.ready)return Promise.resolve();
  active=true;if(!timer)void connect();
  return new Promise((resolve,reject)=>{const waiter={finish:error=>{clearTimeout(timeout);waiters.delete(waiter);error?reject(error):resolve();}};const timeout=setTimeout(()=>waiter.finish(Error(lastError||'主机登录仍在自动同步，请稍后接管')),20000);timeout.unref();waiters.add(waiter);});
 };
 const prepareBrowsing=({waitMs=2000}={})=>{
  if(closed)return Promise.reject(Error('主机连接已关闭'));if(reconnecting)return reconnecting.then(()=>prepareBrowsing({waitMs}));if(replica.ready)return Promise.resolve();
  if(released)return Promise.all([initializing,degrading]).then(()=>{});if(browsing)return browsing;
  let deadline;const prepared=prepare();
  const attempt=Promise.race([prepared,new Promise(resolve=>{deadline=setTimeout(resolve,waitMs);deadline.unref();})]).catch(error=>{if(closed)throw error;}).then(async()=>{
   await initializing;await degrading;released=true;if(!replica.ready)onState(false);
  }).finally(()=>{clearTimeout(deadline);if(browsing===attempt)browsing=undefined;});browsing=attempt;return attempt;
 };
 return {replica,prepare,prepareBrowsing,async flush(){await prepare();await replica.flush();},get degraded(){return degraded||released&&!replica.ready;},get error(){return lastError;},get active(){return active;},get state(){return lastError||'正在同步主机网站登录…';},get ready(){return replica.ready;},reconnect(){
  if(closed||reconnecting)return;active=true;const version=++generation;clearTimeout(timer);timer=undefined;clearInterval(heartbeat);const previous=ws;ws=undefined;
  // Credential rotation invalidates queued writes before rejecting old requests.
  const reset=replica.invalidate({clear:!verified||clearOnFailure});previous?.terminate();rejectPending();browsing=undefined;
  const pendingReset=reset.then(()=>{if(closed||version!==generation)return;degraded=false;degrading=undefined;lastError='';clearOnFailure=false;failures=0;void connect();}).finally(()=>{if(reconnecting===pendingReset)reconnecting=undefined;});reconnecting=pendingReset;void pendingReset.catch(()=>{});
 },async close(){if(closed)return;closed=true;++generation;clearTimeout(timer);clearInterval(heartbeat);const reset=replica.invalidate();ws?.terminate();ws=undefined;rejectPending();for(const w of [...waiters])w.finish(Error('主机连接已关闭'));await reset;replica.close();}};
}
