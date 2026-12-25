import {randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {DAILY_CHROME_LIMITS,DAILY_CHROME_VERSION,dailyChromeCommandSchema,type DailyChromeCommand,type DailyChromeEvent,type DailyChromeHello} from '../../../shared/daily-chrome.js';
import {DailyChromePacketReader,packDailyChromeMessage} from '../../../shared/daily-chrome-wire.js';

const failure=(message:string,status:number)=>Object.assign(Error(message),{status});
interface Binding {owner:string;epoch:string}
interface Pending {sourceId:string;epoch:string;finish:(error?:Error,value?:unknown)=>void}
export class DailyChromeBridge {
 private transportError?:string;private socket?:WebSocket;private hello?:DailyChromeHello;private closed=false;
 private bindings=new Map<string,Binding>();private pending=new Map<string,Pending>();
 private childGrants=new Map<string,{owner:string;parentId:string;epoch:string;at:number}>();
 private events=new Set<(sourceId:string,event:DailyChromeEvent)=>void>();private connections=new Set<()=>void>();
 constructor(private options:{extensionId:string;token:string;requestTimeoutMs?:number}){}
 get state(){return {...(this.transportError?{transportError:this.transportError}:{}),connected:!!this.hello&&this.socket?.readyState===WebSocket.OPEN,...(this.hello?{epoch:this.hello.epoch,chromeVersion:this.hello.chromeVersion,capabilities:this.hello.capabilities}:{})};}
 onEvent(fn:(sourceId:string,event:DailyChromeEvent)=>void){this.events.add(fn);return()=>this.events.delete(fn);}
 onConnection(fn:()=>void){this.connections.add(fn);return()=>this.connections.delete(fn);}
 sources(owner:string){return [...this.bindings].filter(([,b])=>b.owner===owner).map(([id])=>id);}
 private notify(){for(const fn of this.connections)fn();}
 private disconnect(socket:WebSocket){if(this.socket!==socket)return;this.socket=undefined;this.hello=undefined;for(const p of [...this.pending.values()])p.finish(failure('日常 Chrome 连接已断开；操作不会自动重发。',503));this.notify();}
 attach(socket:WebSocket,meta:{authorization?:string;origin?:string}){
  const expected=Buffer.from('Bearer '+this.options.token),received=Buffer.from(meta.authorization??'');
  if(this.closed||meta.origin!==undefined||received.length!==expected.length||!timingSafeEqual(expected,received)){socket.close(1008,'Unauthorized native bridge');return;}
  let accepted=false;const reader=new DailyChromePacketReader(),timer=setTimeout(()=>{if(!accepted)socket.close(1008,'Native hello required');},5000);timer.unref();
  socket.on('close',()=>{reader.clear();clearTimeout(timer);this.disconnect(socket);});socket.on('error',()=>{reader.clear();this.disconnect(socket);});
  socket.on('message',(raw:RawData)=>{
   let stage='frame';try{const bytes=Array.isArray(raw)?Buffer.concat(raw):Buffer.from(raw as ArrayBuffer);if(bytes.length>DAILY_CHROME_LIMITS.nativeMessageBytes)throw Error('Native message limit');stage='json';const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(!accepted&&payload?.type!=='hello')throw Error('Native hello required');stage='packet';const m=reader.read(payload);if(!m)return;
    stage='dispatch';if(!accepted){if(m.type!=='hello'||m.extensionId!==this.options.extensionId)throw Error('Native hello mismatch');accepted=true;clearTimeout(timer);const old=this.socket,previousEpoch=[...this.bindings.values()][0]?.epoch;
     if(old&&old!==socket){this.disconnect(old);old.close(1000,'Native connection replaced');}if(previousEpoch&&previousEpoch!==m.epoch){this.bindings.clear();this.childGrants.clear();}this.socket=socket;this.hello=m;for(const [id]of this.bindings)if(!m.sources.includes(id)){this.bindings.delete(id);for(const fn of this.events)fn(id,{kind:'source.closed'});}for(const [id,g]of this.childGrants)if(g.epoch!==m.epoch||!m.sources.includes(id))this.childGrants.delete(id);this.notify();return;
    }
    if(this.socket!==socket||m.epoch!==this.hello?.epoch)return;
    if(m.type==='response'){const p=this.pending.get(m.requestId);if(!p||p.sourceId!==m.sourceId||p.epoch!==m.epoch)return;p.finish(m.ok?undefined:failure(m.error?.message??'Chrome 操作未完成。',m.error?.code==='SOURCE_CLOSED'?410:['DOCUMENT_CHANGED','REQUEST_EXPIRED','REQUEST_REUSED'].includes(m.error?.code??'')?409:502),m.value);}
    else if(m.type==='event'){const b=this.bindings.get(m.sourceId);if(!b||b.epoch!==m.epoch)return;if(m.event.kind==='source.child'){this.childGrants.set(m.event.childId,{owner:b.owner,parentId:m.sourceId,epoch:m.epoch,at:Date.now()});}if(m.event.kind==='source.childClosed')this.childGrants.delete(m.event.childId);for(const fn of this.events)fn(m.sourceId,m.event);if(m.event.kind==='source.closed'){this.bindings.delete(m.sourceId);for(const p of [...this.pending.values()])if(p.sourceId===m.sourceId)p.finish(failure('源 Chrome 标签已关闭。',410));}}
    else throw Error('Unexpected native envelope');
   }catch(error){const first=(error as {issues?:Array<{path?:Array<string|number>}>}).issues?.[0];this.transportError=stage+':'+(first?'schema '+(first.path??[]).join('.'):error instanceof Error?error.message.slice(0,120):'invalid');socket.close(1008,'Invalid native message');}
  });
 }
 async create(owner:string,input:{url?:string;viewport?:{width:number;height:number}}={}){
  if(!owner||owner.length>256)throw failure('浏览会话无效。',400);if(!this.state.connected)throw failure('请先连接日常 Chrome 扩展。',503);if(this.bindings.size>=DAILY_CHROME_LIMITS.sources)throw failure(`主机已有 ${this.bindings.size} 个远程页面，最多保留 ${DAILY_CHROME_LIMITS.sources} 个。请在网页管理中关闭不需要的页面。`,429);
  const sourceId=randomUUID(),epoch=this.hello!.epoch;this.bindings.set(sourceId,{owner,epoch});
  try{const value=await this.request(sourceId,{kind:'open',...input});return {sourceId,value};}catch(error){if((error as {status?:number}).status!==503)this.bindings.delete(sourceId);throw error;}
 }
 call(owner:string,sourceId:string,command:DailyChromeCommand,options:{signal?:AbortSignal;timeoutMs?:number;requestId?:string;beforeDispatch?:()=>void}={}){
  const b=this.bindings.get(sourceId);if(!b)return Promise.reject(failure('源 Chrome 标签已失效。',410));if(b.owner!==owner)return Promise.reject(failure('该源标签不属于此设备。',403));if(command.kind==='open')return Promise.reject(failure('不能替换已有源标签。',400));return this.request(sourceId,command,options);
 }
 async releasePending(owner:string,parentId:string,sourceId:string){const binding=this.bindings.get(sourceId),grant=this.childGrants.get(sourceId);if(binding?.owner!==owner&&!(grant?.owner===owner&&grant.parentId===parentId&&grant.epoch===this.hello?.epoch))throw failure('该子页面不属于此设备。',403);await this.request(sourceId,{kind:'release'});this.bindings.delete(sourceId);this.childGrants.delete(sourceId);}
 adopt(owner:string,parentId:string,sourceId:string){const existing=this.bindings.get(sourceId);if(existing){if(existing.owner!==owner)throw failure('该子页面不属于此设备。',403);return;}const grant=this.childGrants.get(sourceId);if(!grant||grant.owner!==owner||grant.parentId!==parentId||grant.epoch!==this.hello?.epoch||Date.now()-grant.at>900000)throw failure('新窗口的连接许可已失效。',410);this.bindings.set(sourceId,{owner,epoch:grant.epoch});}
 recover(owner:string,sourceId:string,epoch:string){const existing=this.bindings.get(sourceId);if(existing?.owner===owner&&existing.epoch===epoch&&epoch===this.hello?.epoch)return;if(!owner||owner.length>256||epoch!==this.hello?.epoch||!this.hello.sources.includes(sourceId))throw failure('源网页不属于当前 Chrome 会话。',410);if(existing&&existing.owner!==owner)throw failure('源网页所属设备不一致。',403);this.bindings.set(sourceId,{owner,epoch});}
 private request(sourceId:string,raw:DailyChromeCommand,options:{signal?:AbortSignal;timeoutMs?:number;requestId?:string;beforeDispatch?:()=>void}={}):Promise<unknown>{
  options.beforeDispatch?.();const command=dailyChromeCommandSchema.parse(raw),socket=this.socket,epoch=this.hello?.epoch;if(!socket||socket.readyState!==WebSocket.OPEN||!epoch)return Promise.reject(failure('日常 Chrome 尚未连接。',503));
  if(this.pending.size>=DAILY_CHROME_LIMITS.pendingRequests)return Promise.reject(failure('浏览器操作暂时积压。',429));const requestId=options.requestId??randomUUID();if(this.pending.has(requestId))return Promise.reject(failure('浏览器请求编号正在使用。',409));
  return new Promise((resolve,reject)=>{let done=false;const signal=options.signal;let timer:ReturnType<typeof setTimeout>;
   const finish=(error?:Error,value?:unknown)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);this.pending.delete(requestId);error?reject(error):resolve(value);};
   const abort=()=>finish(failure('浏览器操作已取消；不会自动重发。',499));this.pending.set(requestId,{sourceId,epoch,finish});timer=setTimeout(()=>finish(failure('日常 Chrome 操作未及时确认；不会自动重发。',408)),options.timeoutMs??this.options.requestTimeoutMs??DAILY_CHROME_LIMITS.requestMs);timer.unref();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted){abort();return;}
   let packets;try{packets=packDailyChromeMessage({version:DAILY_CHROME_VERSION,type:'request',epoch,sourceId,requestId,command});}catch{finish(failure('浏览器请求超过传输上限。',413));return;}
   void(async()=>{for(const packet of packets){if(done)return;await new Promise<void>(resolve=>socket.send(JSON.stringify(packet),error=>{if(error)finish(failure('日常 Chrome 传输已断开；不会自动重发。',503));resolve();}));}})();
  });
 }
 dispose(){if(this.closed)return;this.closed=true;const socket=this.socket;if(socket){this.disconnect(socket);socket.close(1000,'Butler bridge closed');}this.events.clear();this.connections.clear();}
}
