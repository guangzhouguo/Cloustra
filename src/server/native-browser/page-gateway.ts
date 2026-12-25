import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket} from 'ws';
import {z} from 'zod';
import {PageRegistry,type Endpoint} from './page-registry.js';
export const PAGE_PROTOCOL='cloustra-pages-v1',PAGE_BYTES=1024*1024;
const uuid=z.string().uuid();
const messageSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('hello'),clientId:uuid,name:z.string().trim().min(1).max(80)}).strict(),
 z.object({type:z.literal('publish'),pages:z.unknown()}).strict(),
 z.discriminatedUnion('action',[
  z.object({type:z.literal('request'),id:uuid,action:z.enum(['list','take','send']),pageId:uuid.optional(),sourceId:uuid.optional(),destinationId:z.union([uuid,z.literal('origin')]).optional()}).strict(),
  z.object({type:z.literal('request'),id:uuid,action:z.literal('connect-receiver'),hostId:uuid,epoch:uuid,destinationId:uuid}).strict(),
 ]),
 z.object({type:z.literal('reply'),id:uuid,ok:z.boolean(),value:z.unknown().optional(),error:z.string().max(200).optional()}).strict(),
]);
type Peer={ws:WebSocket;endpoint?:Endpoint;pending:Map<string,{resolve:(v:unknown)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>;requests:Set<string>;authorized:()=>boolean;alive:boolean};
export class PageGateway {
 onDirectoryChange?:()=>void;
 readonly registry:PageRegistry;private peers=new Set<Peer>();private changedTimer?:ReturnType<typeof setTimeout>;private heartbeat:ReturnType<typeof setInterval>;
 constructor(private options:{token:string}){
  this.registry=new PageRegistry(()=>{if(!this.changedTimer){this.changedTimer=setTimeout(()=>{this.changedTimer=undefined;this.onDirectoryChange?.();for(const p of this.peers)if(p.endpoint)this.send(p,{type:'changed'});},300);this.changedTimer.unref();}});
  this.heartbeat=setInterval(()=>{for(const p of this.peers){if(!p.alive||!this.valid(p)){p.ws.terminate();continue;}p.alive=false;p.ws.ping();}},20000);this.heartbeat.unref();
 }
 private valid(p:Peer){try{return p.ws.readyState===WebSocket.OPEN&&p.authorized();}catch{return false;}}
 private send(p:Peer,value:unknown){const body=JSON.stringify(value);if(!this.valid(p)||Buffer.byteLength(body)>PAGE_BYTES||p.ws.bufferedAmount>PAGE_BYTES){p.ws.close(1008,'Page channel unavailable');return false;}p.ws.send(body,e=>{if(e)p.ws.terminate();});return true;}
 attachHost(ws:WebSocket,meta:{authorization?:string;origin?:string;receiverHeader?:unknown}){
  const expected=Buffer.from('Bearer '+this.options.token),actual=Buffer.from(meta.authorization??'');
  if(meta.origin!==undefined||actual.length!==expected.length||!timingSafeEqual(actual,expected)){ws.close(1008,'Unauthorized');return;}
  this.attach(ws,{owner:'host',host:true,nativeHeader:'1',authorized:()=>true,receiverConnect:meta.receiverHeader==='1'});
 }
 attach(ws:WebSocket,meta:{owner:string;host:boolean;nativeHeader:unknown;authorized:()=>boolean;receiverConnect?:boolean}){
  const p:Peer={ws,pending:new Map(),requests:new Set(),authorized:meta.authorized,alive:true};if(meta.nativeHeader!=='1'||!this.valid(p)||this.peers.size>=128){ws.close(1008,'Unauthorized');return;}this.peers.add(p);
  const hello=setTimeout(()=>{if(!p.endpoint)ws.close(1008,'Page registration required');},5000);hello.unref();
  ws.on('pong',()=>p.alive=true);ws.on('error',()=>ws.terminate());ws.once('close',()=>{clearTimeout(hello);this.peers.delete(p);if(p.endpoint)this.registry.disconnect(p.endpoint);for(const request of p.pending.values()){clearTimeout(request.timer);request.reject(Error('设备连接中断'));}p.pending.clear();});
  const call=(command:Record<string,unknown>)=>new Promise<unknown>((resolve,reject)=>{
   if(!this.valid(p)||p.pending.size>=8)return reject(Error('网页控制连接不可用'));const id=randomUUID();
   const timer=setTimeout(()=>{p.pending.delete(id);reject(Error('网页操作确认超时'));},30000);timer.unref();p.pending.set(id,{resolve,reject,timer});
   if(!this.send(p,{type:'command',id,command})){clearTimeout(timer);p.pending.delete(id);reject(Error('设备连接中断'));}
  });
  ws.on('message',(raw,binary)=>{void(async()=>{
   if(binary||!this.valid(p))throw Error();const m=messageSchema.parse(JSON.parse(raw.toString()));
   if(!p.endpoint){
    if(m.type!=='hello')throw Error();
    const key=meta.host?'host':createHash('sha256').update(meta.owner+'\0'+m.clientId).digest('hex');
    p.endpoint=this.registry.connect(key,{ref:createHash('sha256').update('page-device-v1:'+m.clientId).digest('hex').slice(0,32),
     name:m.name,host:meta.host,receiverConnect:meta.host&&meta.receiverConnect===true,authorized:()=>this.valid(p),call});
    clearTimeout(hello);this.send(p,{type:'ready',epoch:this.registry.epoch});return;
   }
   if(m.type==='publish'){this.registry.register(p.endpoint,m.pages);return;}
   if(m.type==='reply'){const pending=p.pending.get(m.id);if(!pending)return;clearTimeout(pending.timer);p.pending.delete(m.id);if(m.ok)pending.resolve(m.value);else pending.reject(Error(m.error||'网页操作未完成'));return;}
   if(m.type!=='request'||p.requests.has(m.id)||p.requests.size>=8)throw Error();p.requests.add(m.id);
   try{
    let value;
    switch(m.action){
     case 'list':value=this.registry.list(p.endpoint);break;
     case 'connect-receiver':value=await this.registry.connectReceiver(p.endpoint,m);break;
     case 'send':value=await this.registry.send(p.endpoint,m.pageId??'',m.sourceId??'',m.destinationId??'');break;
     case 'take':value=await this.registry.take(p.endpoint,m.pageId??'');break;
    }
    this.send(p,{type:'response',id:m.id,ok:true,value});
   }
   catch(error){this.send(p,{type:'response',id:m.id,ok:false,error:error instanceof Error&&/^[\u3400-\u9fff]/.test(error.message)?error.message.slice(0,200):'网页操作未完成，请刷新目录重试'});}
   finally{p.requests.delete(m.id);}
  })().catch(()=>ws.close(1008,'Invalid page message'));});
 }
 close(){this.registry.close();clearInterval(this.heartbeat);clearTimeout(this.changedTimer);for(const p of this.peers)p.ws.terminate();}
}
