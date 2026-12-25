import {randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';

export const NATIVE_SESSION_PROTOCOL='cloustra-native-session-v1';
export const NATIVE_SESSION_BYTES=8*1024*1024;
type Client={ws:WebSocket;authorized:()=>boolean;pending:Map<string,ReturnType<typeof setTimeout>>};
const object=(raw:RawData,max:number)=>{const bytes=Array.isArray(raw)?Buffer.concat(raw):Buffer.from(raw as ArrayBuffer);if(bytes.length>max)throw Error();const v=JSON.parse(bytes.toString('utf8'));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;};
/** Cookie data has no HTTP endpoint and is never included in diagnostics.
 * Authorization is mandatory. The extra upgrade header prevents ordinary web
 * pages (whose WebSocket API cannot set headers) from exporting HttpOnly cookies.
 */
export class NativeSessionGateway {
 private host?:WebSocket;private ready=false;private clients=new Map<string,Client>();private timer?:ReturnType<typeof setInterval>;
 private hostPending=new Map<string,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 constructor(private options:{token:string}){}
 get connected(){return this.ready&&this.host?.readyState===WebSocket.OPEN;}
 callHost(command:Record<string,unknown>):Promise<unknown>{
  if(!this.connected)return Promise.reject(Error('主机浏览器尚未连接，请在所选主机启动云舱。'));
  if(this.hostPending.size>=16)return Promise.reject(Error('主机网页请求繁忙，请稍后重试。'));
  const id=randomUUID();return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.hostPending.delete(id);reject(Error('主机网页请求超时，请刷新目录。'));},15000);timer.unref();
   this.hostPending.set(id,{resolve,reject,timer});this.send(this.host!,{type:'page-command',id,command});
  });
 }
 private rejectHostPending(){for(const p of this.hostPending.values()){clearTimeout(p.timer);p.reject(Error('主机浏览器连接已中断。'));}this.hostPending.clear();}
 private rejection(c:Client){
  try{if(!c.authorized())return 'Session authorization required';}
  catch{return 'Session authorization required';}
  if(!this.connected)return 'Host browser unavailable';
 }
 private checkClient(id:string,c:Client){
  const reason=this.rejection(c);
  if(reason)this.remove(id,reason);
  return !reason;
 }
 private send(ws:WebSocket,value:unknown){const data=JSON.stringify(value);if(ws.readyState!==WebSocket.OPEN||Buffer.byteLength(data)>NATIVE_SESSION_BYTES||ws.bufferedAmount>NATIVE_SESSION_BYTES){ws.close(1013,'Session unavailable');return;}ws.send(data,error=>{if(error)ws.terminate();});}
 private remove(id:string,reason='Session unavailable'){const c=this.clients.get(id);if(!c)return;this.clients.delete(id);for(const timer of c.pending.values())clearTimeout(timer);c.ws.close(1008,reason);if(!this.clients.size){clearInterval(this.timer);this.timer=undefined;}}
 attachHost(ws:WebSocket,meta:{authorization?:string;origin?:string}){
  const expected=Buffer.from('Bearer '+this.options.token),given=Buffer.from(meta.authorization??'');
  if(meta.origin!==undefined||given.length!==expected.length||!timingSafeEqual(expected,given)){ws.close(1008,'Unauthorized');return;}
  if(this.host){const old=this.host;this.host=undefined;this.ready=false;this.rejectHostPending();this.closeInvalid();old.close(1000,'Replaced');}this.host=ws;this.ready=false;
  const timer=setTimeout(()=>{if(!this.ready)ws.close(1008,'Session not ready');},5000);timer.unref();
  ws.on('error',()=>ws.terminate());ws.once('close',()=>{clearTimeout(timer);if(this.host===ws){this.host=undefined;this.ready=false;this.rejectHostPending();this.closeInvalid();}});
  ws.on('message',(raw,binary)=>{try{
   if(binary||this.host!==ws)throw Error();const m=object(raw,NATIVE_SESSION_BYTES);
   if(!this.ready){if(m.type!=='ready'||Object.keys(m).length!==1)throw Error();this.ready=true;clearTimeout(timer);return;}
   if(m.type==='page-reply'){
    const pending=this.hostPending.get(m.id);if(!pending)return;clearTimeout(pending.timer);this.hostPending.delete(m.id);
    if(m.ok===true)pending.resolve(m.value);else pending.reject(Error('主机网页操作未完成，请刷新目录后重试。'));return;
   }
   if(m.type==='reply'){
    const c=this.clients.get(m.clientId);if(!c)return;if(!this.checkClient(m.clientId,c))return;
    const pending=c.pending.get(m.id);if(!pending)return;clearTimeout(pending);c.pending.delete(m.id);this.send(c.ws,{type:'reply',id:m.id,ok:m.ok===true,...(m.ok===true?{value:m.value}:{error:'网站会话同步未完成'})});return;
   }
   if(['delta','reset','unavailable'].includes(m.type)){for(const[id,c]of this.clients){if(this.checkClient(id,c))this.send(c.ws,m);}return;}throw Error();
  }catch{ws.close(1008,'Invalid session message');}});
 }
 attachClient(ws:WebSocket,{nativeHeader,authorized}:{nativeHeader:unknown;authorized:()=>boolean}){
  const c:Client={ws,authorized,pending:new Map()};
  const reason=nativeHeader==='1'?this.rejection(c):'Session authorization required';
  if(reason||this.clients.size>=32){ws.close(1008,reason??'Session unavailable');return;}
  const id=randomUUID();this.clients.set(id,c);
  if(!this.timer){this.timer=setInterval(()=>this.closeInvalid(),1000);this.timer.unref();}
  ws.once('close',()=>this.remove(id));ws.on('error',()=>ws.terminate());
  ws.on('message',(raw,binary)=>{try{
   if(!this.checkClient(id,c))return;if(binary)throw Error();const m=object(raw,65536);
   if(!['snapshot','write','check'].includes(m.type)||typeof m.id!=='string'||!/^[-a-f0-9]{36}$/.test(m.id)||m.clientId!==undefined||c.pending.has(m.id)||c.pending.size>=16||[...this.clients.values()].reduce((n,x)=>n+x.pending.size,0)>=128)throw Error();
   const allowed=m.type==='write'?['type','id','epoch','key','base','cookie']:['type','id'];if(Object.keys(m).some(k=>!allowed.includes(k)))throw Error();
   const timer=setTimeout(()=>this.remove(id),15000);timer.unref();c.pending.set(m.id,timer);this.send(this.host!,{...m,clientId:id});
  }catch{this.remove(id);}});
 }
 closeInvalid(){for(const[id,c]of this.clients)this.checkClient(id,c);}
 close(){this.ready=false;this.rejectHostPending();this.closeInvalid();this.host?.terminate();this.host=undefined;clearInterval(this.timer);}
}
