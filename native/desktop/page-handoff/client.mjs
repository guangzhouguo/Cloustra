import {readFile,lstat} from 'node:fs/promises';import {dirname} from 'node:path';import {randomUUID} from 'node:crypto';import {getCACertificates} from 'node:tls';import WebSocket from 'ws';
import {privatePath} from '../generated/owned-browser.mjs';
const PROTOCOL='cloustra-pages-v1',BYTES=1024*1024;
export async function hostPageConnection(configPath){const info=await lstat(configPath);if(!info.isFile()||info.nlink!==1||info.size>8192||!privatePath(configPath,info)||!privatePath(dirname(configPath)))throw Error('主机网页目录授权不可用');const config=JSON.parse(await readFile(configPath,'utf8')),url=new URL(config.endpoint);if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||url.pathname!=='/api/native/desktop-browser'||! /^[a-f0-9]{64}$/.test(config.token))throw Error('主机网页目录配置无效');url.pathname='/api/native/desktop-pages';return {url:url.href,headers:{Authorization:'Bearer '+config.token}};}
/** No website resource awaits this channel. One connection per host context. */
export class PageClient {
 constructor({endpoint,connection,clientId,name,connectReceiver:receiveConnection,onChange=()=>{}}){Object.assign(this,{endpoint,connection,clientId,name,receiveConnection,onChange});this.pending=new Map();this.waiters=new Set();this.ready=false;this.closed=false;this.commands=new Set();this.attempt=0;void this.connect();}
 send(value){const data=JSON.stringify(value),ws=this.ws;if(!this.ready&&value.type!=='hello'||ws?.readyState!==WebSocket.OPEN||Buffer.byteLength(data)>BYTES||ws.bufferedAmount>BYTES)throw Error('网页目录连接不可用');ws.send(data,error=>{if(error)ws.terminate();});}
 async connect(){if(this.closed||this.connecting||this.ws)return;this.connecting=true;try{const config=await this.connection();if(this.closed)return;const ws=new WebSocket(config.url,PROTOCOL,{headers:{...config.headers,'X-Cloustra-Pages':'1',...(this.receiveConnection?{'X-Cloustra-Page-Receiver':'1'}:{})},ca:[...getCACertificates('default'),...getCACertificates('system')],maxPayload:BYTES,perMessageDeflate:false,handshakeTimeout:5000});this.ws=ws;
  const readyTimer=setTimeout(()=>{if(!this.ready&&this.ws===ws)ws.terminate();},6000);readyTimer.unref();
  ws.on('open',()=>{try{this.send({type:'hello',clientId:this.clientId,name:this.name.slice(0,80)});}catch{ws.terminate();}});ws.on('error',()=>{});
  ws.on('message',(raw,binary)=>{void(async()=>{if(binary||this.closed||this.ws!==ws)throw Error();const m=JSON.parse(raw.toString());
   if(m.type==='ready'){clearTimeout(readyTimer);this.ready=true;if(this.epoch&&this.epoch!==m.epoch)this.endpoint.recoverPending?.();this.epoch=m.epoch;this.attempt=0;this.lastPublished='';this.publish();for(const waiter of this.waiters)waiter();this.waiters.clear();this.onChange();return;}
   if(!this.ready)throw Error();if(m.type==='changed'){this.onChange();return;}
   if(m.type==='response'){const p=this.pending.get(m.id);if(!p)return;clearTimeout(p.timer);this.pending.delete(m.id);m.ok?p.resolve(m.value):p.reject(Error(typeof m.error==='string'?m.error:'网页操作未完成'));return;}
   if(m.type==='command'&&typeof m.id==='string'&&m.id.length<=80&&m.command&&this.commands.size<8){if(this.commands.has(m.id))throw Error();this.commands.add(m.id);try{
    const {kind,...request}=m.command;
    const value=kind==='connect-receiver'?await this.receiveConnection?.(request):await this.endpoint.handle(m.command);
    // A target opened and closed within one debounce interval can leave the
    // same inventory as before, but the registry has already moved the link.
    if(m.command.kind==='activate'||m.command.kind==='release')this.lastPublished='';
    if(this.ws===ws&&this.ready)this.send({type:'reply',id:m.id,ok:true,value});}
    catch(error){if(this.ws===ws&&this.ready)this.send({type:'reply',id:m.id,ok:false,error:/^[\u3400-\u9fff]/.test(error.message)?error.message.slice(0,200):'网页操作未完成'});}finally{this.commands.delete(m.id);this.changed();}return;}throw Error();
  })().catch(()=>ws.close(1008,'Invalid page message'));});
  ws.once('close',()=>{clearTimeout(readyTimer);if(this.ws!==ws)return;this.ws=undefined;this.ready=false;if(!this.closed)this.endpoint.recoverPending?.();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('网页目录连接中断；已打开网页不受影响'));}this.pending.clear();this.onChange();this.schedule();});
 }catch{this.schedule();}finally{this.connecting=false;}}
 schedule(){if(this.closed)return;clearTimeout(this.retry);this.retry=setTimeout(()=>void this.connect(),Math.min(10000,1500*2**Math.min(this.attempt++,3))+Math.random()*300);this.retry.unref();}
 changed(){if(this.closed||this.publishTimer)return;this.publishTimer=setTimeout(()=>{this.publishTimer=undefined;this.publish();},300);this.publishTimer.unref();}
 publish(){if(!this.ready)return;try{const pages=this.endpoint.snapshot(),encoded=JSON.stringify(pages);if(encoded===this.lastPublished)return;this.send({type:'publish',pages});this.lastPublished=encoded;}catch{this.ws?.terminate();}}
 async available(waitMs=2500){if(this.ready)return;if(this.closed)throw Error('网页目录连接已关闭');void this.connect();await new Promise((resolve,reject)=>{const finish=()=>{clearTimeout(timer);this.waiters.delete(finish);resolve();};const timer=setTimeout(()=>{this.waiters.delete(finish);reject(Error('所选主机尚未连接新版网页目录'));},waitMs);timer.unref();this.waiters.add(finish);});}
 async request(action,pageId,transfer={},timeoutMs=90000){
  await this.available();
  const id=randomUUID();
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{
    this.pending.delete(id);
    reject(Object.assign(Error('网页操作仍待确认，请刷新目录核对'),{code:'PAGE_REQUEST_TIMEOUT'}));
   },timeoutMs);
   timer.unref();this.pending.set(id,{resolve,reject,timer});
   try{this.send({type:'request',id,action,...transfer,...pageId?{pageId}:{}});}
   catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
  });
 }
 async connectReceiver(hostId,epoch,destinationId){
  return this.request('connect-receiver',undefined,{hostId,epoch,destinationId},30000);
 }
 async ensureConnected(epoch){
  // A socket may still look open after sleep. Check the actual registry,
  // not just a pong from an intermediate relay. Never retry a page transfer.
  await this.available(6000);
  const socket=this.ws;
  try{await this.list(4000);}
  catch(error){
   if(this.closed||this.pending.size||this.commands.size)throw error;
   if(socket===this.ws){
    if(error.code!=='PAGE_REQUEST_TIMEOUT')throw error;
    const closed=new Promise(resolve=>socket.once('close',resolve));
    socket.terminate();
    await closed;
   }
   await this.available(6000);
  }
  if(!this.ready||this.epoch!==epoch)throw Error('目标设备暂时无法连接网页所属主机，原网页已保留。');
 }
 async list(timeoutMs=10000){
  const value=await this.request('list',undefined,{},timeoutMs);
  this.deliveryEpoch=value.localDelivery?this.epoch:undefined;
  this.hostId=value.devices?.find(d=>d.host)?.id;
  return value;
 }
 async sendPage(pageId,sourceId,destinationId){
  if(destinationId!=='origin'&&destinationId!==this.hostId&&(!this.deliveryEpoch||this.deliveryEpoch!==this.epoch))
   throw Error('请先更新网页所属主机，才能发送到目标设备的本机网络。');
  return this.request('send',pageId,{sourceId,destinationId});
 }
 async take(id){const result=await this.request('take',id);if(result.state==='uncertain')this.endpoint.reveal(result.id);return result;}
 close(){if(this.closed)return;this.closed=true;clearTimeout(this.retry);clearTimeout(this.publishTimer);this.ws?.terminate();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('网页目录连接已关闭'));}this.pending.clear();this.endpoint.close();}
}
