import type {Socket} from 'node:net';
import {WebSocket,type RawData} from 'ws';
import {NativeNetworkMux} from './direct-mux.js';
import type {BrowserNetworkPolicy} from '../browser/network.js';

export const NATIVE_NETWORK_PROTOCOL='butler-native-tcp-v1';
const FRAME=16384,OWNER_STREAMS=64,GLOBAL_STREAMS=256;
interface Options {
 policy:Pick<BrowserNetworkPolicy,'validate'|'connect'>;
 authorized(owner:string):boolean;
 connectOnlyOffice?:(signal:AbortSignal)=>Promise<Socket>;
}
export interface NetworkWire {
 readyState:number;bufferedAmount:number;
 send(data:string|Buffer,options:{binary:boolean},callback:(error?:Error)=>void):void;
 on(event:string,listener:(...args:any[])=>void):unknown;
 once(event:string,listener:(...args:any[])=>void):unknown;
 close(code?:number,reason?:string):void;terminate():void;pause():void;resume():void;
}
interface Stream {owner:string;ws:NetworkWire;abort:AbortController;socket?:Socket;active():boolean;close():void}

/** Each website connection has its own bounded byte stream, including TLS.
 * No request replay, body collection, URL rewriting or site-specific handling.
 */
export class NativeNetworkGateway {
 private streams=new Set<Stream>();
 private timer:ReturnType<typeof setInterval>;
 constructor(private options:Options){this.timer=setInterval(()=>this.closeInvalid(),1000);this.timer.unref();}
 /** Health probes are permanent control traffic, not website work. */
 get activeStreams(){return [...this.streams].filter(stream=>stream.active()).length;}
 private authorized(owner:string){try{return this.options.authorized(owner);}catch{return false;}}
 attach(ws:NetworkWire,owner:string,allowMux=false):void {
  if(!this.authorized(owner)||this.streams.size>=GLOBAL_STREAMS||[...this.streams].filter(s=>s.owner===owner).length>=OWNER_STREAMS){ws.close(1008,'Unavailable');return;}
  let phase:'initial'|'probe'|'connecting'|'open'|'ended'|'closed'='initial';
  let handshake:ReturnType<typeof setTimeout>;
  let mux:NativeNetworkMux|undefined;
  const stream:Stream={owner,ws,abort:new AbortController(),active:()=>['connecting','open','ended'].includes(phase),close:()=>stop(1008)};
  const stop=(code=1000)=>{if(phase==='closed')return;phase='closed';clearTimeout(handshake);mux?.close();stream.abort.abort();stream.socket?.destroy();this.streams.delete(stream);if(ws.readyState===WebSocket.OPEN){ws.close(code,'Stream closed');const timeout=setTimeout(()=>ws.terminate(),1000);timeout.unref();ws.once('close',()=>clearTimeout(timeout));}};
  const valid=()=>{if(phase==='closed')return false;if(this.authorized(owner))return true;stop(1008);return false;};
  // Callers have checked this event already. Recheck on asynchronous continuation.
  const sendAuthorized=(value:string|Buffer,done?:()=>void)=>{
   if(ws.readyState!==WebSocket.OPEN||ws.bufferedAmount>1024*1024){stop(1011);return;}
   ws.send(value,{binary:typeof value!=='string'},error=>{if(error)stop(1011);else if(done&&valid())done();});
  };
  this.streams.add(stream);
  handshake=setTimeout(()=>stop(1008),10000);handshake.unref();
  ws.on('error',()=>stop(1011));ws.on('close',()=>stop());
  ws.on('message',(raw:RawData,binary:boolean)=>{void(async()=>{
   if(!valid())return;
   const data=Array.isArray(raw)?Buffer.concat(raw):Buffer.isBuffer(raw)?raw:Buffer.from(raw);
   if(phase==='probe'&&binary&&mux){mux.receive(data);return;}
   if(data.length>FRAME)throw Error('Frame');
   if(phase==='initial'){
    if(binary||data.length>1024)throw Error('Handshake');
    const request=JSON.parse(data.toString('utf8')) as Record<string,unknown>;
    if(request.type==='probe'&&Object.keys(request).length===1){
      phase='probe';clearTimeout(handshake);handshake=setTimeout(()=>stop(),35000);handshake.unref();
      if(allowMux){
        // Each child reuses the normal destination, owner quota and revocation checks.
        mux=new NativeNetworkMux('server',packet=>new Promise((resolve,reject)=>{
          if(ws.readyState!==WebSocket.OPEN)return reject(Error('Cloud connection closed'));
          ws.send(Buffer.from(packet.buffer,packet.byteOffset,packet.byteLength),{binary:true},error=>error?reject(error):resolve());
        }),child=>this.attach(child,owner));
      }
      sendAuthorized(JSON.stringify(mux?{type:'ready',mux:1}:{type:'ready'}));return;
    }
    phase='connecting';
    let socket:Socket;
    if(request.type==='onlyoffice'&&Object.keys(request).length===1&&this.options.connectOnlyOffice){
      socket=await this.options.connectOnlyOffice(stream.abort.signal);
    }else{
      if(Object.keys(request).sort().join(',')!=='host,port,type'||request.type!=='open'||typeof request.host!=='string'||request.host.length>253||!request.host||/[\s/@?#\\]/.test(request.host)||![80,443].includes(Number(request.port))||typeof request.port!=='number')throw Error('Destination');
      const hostname=request.host.includes(':')?`[${request.host}]`:request.host;
      const target=await this.options.policy.validate(`${request.port===443?'https':'http'}://${hostname}:${request.port}/`,stream.abort.signal);
      if(!valid())return;
      socket=await this.options.policy.connect(target,stream.abort.signal);
    }
    socket.pause();
    if(!valid()){socket.destroy();return;}
    stream.socket=socket;phase='open';clearTimeout(handshake);
    socket.setTimeout(120000,()=>stop());socket.on('error',()=>stop(1011));
    // Socket close can follow EOF before the carrier has drained its final
    // packet. Retire only after that packet's send callback, preserving tails.
    let receivedEnd=false,sendingChunk=false;
    const finishEnd=()=>{if(receivedEnd&&!sendingChunk&&valid())sendAuthorized(JSON.stringify({type:'end'}),()=>stop());};
    socket.on('close',()=>{if(!receivedEnd)stop();});
    socket.on('end',()=>{receivedEnd=true;finishEnd();});
    socket.on('drain',()=>{if(valid())ws.resume();});
    socket.on('data',(chunk:Buffer)=>{
     if(!valid())return;
     socket.pause();sendingChunk=true;let offset=0;
     const next=()=>{if(offset===chunk.length){sendingChunk=false;if(receivedEnd)finishEnd();else socket.resume();return;}const part=chunk.subarray(offset,offset+FRAME);offset+=part.length;sendAuthorized(part,next);};next();
    });
    sendAuthorized(JSON.stringify({type:'connected'}),()=>socket.resume());return;
   }
   if(phase==='probe'){
    if(binary||data.toString()!==JSON.stringify({type:'ping'}))throw Error('Probe');
    clearTimeout(handshake);handshake=setTimeout(()=>stop(),35000);handshake.unref();sendAuthorized(JSON.stringify({type:'pong'}));return;
   }
   if(phase!=='open')throw Error('State');
   if(binary){if(!data.length)throw Error('Empty');if(!stream.socket!.write(data))ws.pause();return;}
   const control=JSON.parse(data.toString('utf8'));
   if(control?.type!=='end'||Object.keys(control).length!==1)throw Error('Control');
   phase='ended';stream.socket!.end();
  })().catch(()=>stop(1008));});
 }
 closeInvalid(){
  const owners=new Map<string,boolean>();
  for(const stream of this.streams){
   if(!owners.has(stream.owner))owners.set(stream.owner,this.authorized(stream.owner));
   if(!owners.get(stream.owner))stream.close();
  }
 }
 close(){clearInterval(this.timer);for(const stream of this.streams)stream.close();}
}
