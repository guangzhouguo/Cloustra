import {expect,it} from 'vitest';
import {NativeNetworkMux} from '../src/server/native-browser/direct-mux.js';
it('streams duplex bytes with a bounded paused receive window',async()=>{
 let serverWire:any;let client:NativeNetworkMux,server:NativeNetworkMux;
 client=new NativeNetworkMux('client',async packet=>{queueMicrotask(()=>server.receive(packet));});
 server=new NativeNetworkMux('server',async packet=>{queueMicrotask(()=>client.receive(packet));},wire=>{serverWire=wire;wire.pause();});
 const wire=client.open();await new Promise<void>(r=>wire.once('open',r));
 let received=0,acknowledged=0;serverWire.on('message',(bytes:Buffer)=>{received+=bytes.length;});
 for(let i=0;i<4;i++)wire.send(Buffer.alloc(16384,42),{binary:true},error=>{expect(error).toBeUndefined();acknowledged++;});
 await new Promise(r=>setTimeout(r,10));wire.send(Buffer.alloc(16384,42),{binary:true},error=>{expect(error).toBeUndefined();acknowledged++;});
 await new Promise(r=>setTimeout(r,10));expect(received).toBe(0);expect(acknowledged).toBe(4);expect(wire.bufferedAmount).toBe(16384);
 serverWire.resume();await new Promise(r=>setTimeout(r,10));expect(received).toBe(81920);expect(acknowledged).toBe(5);
 client.close();server.close();expect(wire.readyState).toBe(3);
});
it('rejects peer data exceeding the granted receive window',()=>{
 const server=new NativeNetworkMux('server',async()=>{},wire=>wire.pause());
 const frame=(type:number,payload:Buffer)=>{const b=Buffer.alloc(5+payload.length);b[0]=type;b.writeUInt32BE(1,1);payload.copy(b,5);return b;};
 server.receive(frame(1,Buffer.alloc(0)));
 for(let i=0;i<4;i++)server.receive(frame(2,Buffer.alloc(16384)));
 expect(()=>server.receive(frame(2,Buffer.alloc(1)))).toThrow();server.close();
});

it('retains received tails across remote close until a paused consumer drains',async()=>{
 let receiver:any;let client:NativeNetworkMux,server:NativeNetworkMux;
 client=new NativeNetworkMux('client',async packet=>{queueMicrotask(()=>server.receive(packet));});
 server=new NativeNetworkMux('server',async packet=>{queueMicrotask(()=>client.receive(packet));},wire=>{receiver=wire;wire.pause();});
 const sender=client.open();await new Promise<void>(r=>sender.once('open',r));
 const events:string[]=[];receiver.on('message',(bytes:Buffer)=>events.push(bytes.toString()));receiver.on('close',()=>events.push('close'));
 await new Promise<void>((resolve,reject)=>sender.send(Buffer.from('tail'),{binary:true},error=>error?reject(error):resolve()));sender.close();
 await new Promise(r=>setTimeout(r,10));expect(events).toEqual([]);receiver.resume();expect(events).toEqual(['tail','close']);client.close();server.close();
});

it('cleans up a wire even when transport authorization throws synchronously',async()=>{
 let authorized=true;const mux=new NativeNetworkMux('client',()=>{if(!authorized)throw Error('Expired');return Promise.resolve();});
 const wire=mux.open();await new Promise<void>(r=>wire.once('open',r));authorized=false;
 expect(()=>wire.close()).not.toThrow();expect(wire.readyState).toBe(3);mux.close();
});
