import {EventEmitter} from 'node:events';

const WINDOW=65536,FRAME=16384,STREAMS=64;
const packet=(type:number,id:number,payload:Uint8Array=Buffer.alloc(0))=>{const bytes=Buffer.alloc(5+payload.length);bytes[0]=type;bytes.writeUInt32BE(id,1);bytes.set(payload,5);return bytes;};
type Callback=(error?:Error)=>void;

/** Adapts the existing authenticated SCTP carrier to per-connection byte streams.
 * Credit is returned only as the consumer drains data; pause never grows a queue.
 */
export class NativeNetworkMux {
 private streams=new Map<number,NativeNetworkWire>();private next=0;private lastRemote=0;private ended=false;
 constructor(private role:'client'|'server',private sendPacket:(bytes:Uint8Array)=>Promise<void>,private accepted?:(wire:NativeNetworkWire)=>void){}
 open():NativeNetworkWire {
  if(this.role!=='client'||this.ended||this.streams.size>=STREAMS||this.next>=0xffffffff)throw Error('Native stream unavailable');
  const wire=this.create(++this.next);wire.readyState=0;
  void this.transmit(1,wire.id).then(()=>{if(wire.readyState!==0)return;wire.readyState=1;wire.emit('open');},()=>wire.terminate());return wire;
 }
 private create(id:number){const wire=new NativeNetworkWire(id,this);this.streams.set(id,wire);return wire;}
 async transmit(type:number,id:number,payload?:Uint8Array){if(this.ended)return Promise.reject(Error('Direct transport closed'));return this.sendPacket(packet(type,id,payload));}
 remove(id:number){this.streams.delete(id);}
 receive(raw:Uint8Array){
  if(this.ended)return;if(raw.length<5||raw.length>FRAME+5)throw Error('Native packet size');
  const bytes=Buffer.from(raw.buffer,raw.byteOffset,raw.byteLength),type=bytes[0],id=bytes.readUInt32BE(1),payload=bytes.subarray(5);
  if(!id||![1,2,3,4,5].includes(type))throw Error('Native packet header');
  if(type===1){
   if(this.role!=='server'||payload.length||id<=this.lastRemote||this.streams.size>=STREAMS)throw Error('Native open limit');
   this.lastRemote=id;this.accepted?.(this.create(id));return;
  }
  const wire=this.streams.get(id);if(!wire){if(id<=(this.role==='server'?this.lastRemote:this.next))return;throw Error('Unknown native stream');}
  wire.receive(type,payload);
 }
 close(){if(this.ended)return;this.ended=true;for(const wire of [...this.streams.values()])wire.terminate();}
}

export class NativeNetworkWire extends EventEmitter {
 readyState=1;bufferedAmount=0;private credit=WINDOW;private receiveCredit=WINDOW;private paused=false;private flushing=false;private remoteClosed=false;
 private output:Array<{bytes:Buffer;binary:boolean;done:Callback}>=[];
 private input:Array<{bytes:Buffer;binary:boolean}>=[];
 constructor(readonly id:number,private mux:NativeNetworkMux){super();}
 send(value:string|Buffer,options:{binary:boolean},done:Callback=()=>{}){
  const bytes=typeof value==='string'?Buffer.from(value):value;
  if(this.readyState!==1||!bytes.length||bytes.length>FRAME||this.bufferedAmount+bytes.length>WINDOW){done(Error('Native send limit'));return;}
  this.bufferedAmount+=bytes.length;this.output.push({bytes,binary:options.binary,done});void this.flush();
 }
 private async flush(){
  if(this.flushing||this.readyState!==1)return;this.flushing=true;
  try{while(this.output.length&&this.readyState===1){const item=this.output[0];if(item.bytes.length>this.credit)break;
   this.credit-=item.bytes.length;await this.mux.transmit(item.binary?2:3,this.id,item.bytes);
   if(this.readyState!==1)break;this.output.shift();this.bufferedAmount-=item.bytes.length;item.done();
  }}catch{this.terminate();}finally{this.flushing=false;}
 }
 receive(type:number,bytes:Buffer){
  if(this.readyState===3)return;
  if(type===4){if(bytes.length)throw Error('Native close');this.remoteClosed=true;if(!this.input.length)this.finish();return;}
  if(type===5){if(bytes.length!==4)throw Error('Native credit');const amount=bytes.readUInt32BE();if(!amount||this.credit+amount>WINDOW)throw Error('Native credit overflow');this.credit+=amount;void this.flush();return;}
  if(this.remoteClosed||!bytes.length||bytes.length>this.receiveCredit)throw Error('Native receive window');
  this.receiveCredit-=bytes.length;this.input.push({bytes:Buffer.from(bytes),binary:type===2});this.drain();
 }
 private drain(){
  let consumed=0;
  while(!this.paused&&this.readyState===1&&this.input.length){const entry=this.input.shift()!;consumed+=entry.bytes.length;this.emit('message',entry.bytes,entry.binary);}
  if(consumed&&this.readyState===1){this.receiveCredit+=consumed;const bytes=Buffer.alloc(4);bytes.writeUInt32BE(consumed);void this.mux.transmit(5,this.id,bytes).catch(()=>this.terminate());}
  if(this.remoteClosed&&!this.input.length)this.finish();
 }
 pause(){this.paused=true;}
 resume(){this.paused=false;this.drain();}
 close(_code?:number,_reason?:string){this.terminate();}
 terminate(){if(this.readyState===3)return;void this.mux.transmit(4,this.id).catch(()=>{});this.finish();}
 private finish(){if(this.readyState===3)return;this.readyState=3;this.mux.remove(this.id);for(const item of this.output.splice(0))item.done(Error('Direct connection closed'));this.input=[];this.bufferedAmount=0;this.emit('close',1006);}
}
