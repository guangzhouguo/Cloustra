import {afterEach,expect,it} from 'vitest';
import {createServer as createHttpServer} from 'node:http';
import {createServer,connect,Socket} from 'node:net';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {BrowserNetworkPolicy} from '../src/server/browser/network.js';
import {NativeNetworkGateway,NATIVE_NETWORK_PROTOCOL} from '../src/server/native-browser/network-gateway.js';
import {openCloudStream} from '../native/desktop/network/cloud.mjs';

const cleanups:Array<()=>Promise<unknown>|void>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function setup(){
 let authorized=true,connects=0;
 const tcpSockets=new Set<Socket>(),echo=createServer(socket=>{tcpSockets.add(socket);socket.on('close',()=>tcpSockets.delete(socket));socket.pipe(socket);});
 echo.listen(0,'127.0.0.1');await once(echo,'listening');
 cleanups.push(()=>{for(const s of tcpSockets)s.destroy();return new Promise<void>(r=>echo.close(()=>r()));});
 const policy=new BrowserNetworkPolicy(['http://network.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
 const gateway=new NativeNetworkGateway({policy:{validate:policy.validate.bind(policy),connect:async()=>{connects++;const s=connect((echo.address() as {port:number}).port,'127.0.0.1');await once(s,'connect');return s;}},authorized:()=>authorized});
 cleanups.push(()=>gateway.close());
 const server=createHttpServer(),wss=new WebSocketServer({server,maxPayload:16384,perMessageDeflate:false});
 wss.on('connection',ws=>gateway.attach(ws,'fixture-owner'));
 server.listen(0,'127.0.0.1');await once(server,'listening');
 cleanups.push(()=>{for(const ws of wss.clients)ws.terminate();wss.close();return new Promise<void>(r=>server.close(()=>r()));});
 const client=new WebSocket(`ws://127.0.0.1:${(server.address() as {port:number}).port}`,NATIVE_NETWORK_PROTOCOL);await once(client,'open');
 cleanups.push(()=>client.terminate());
 return {client,gateway,url:`ws://127.0.0.1:${(server.address() as {port:number}).port}`,revoke:()=>{authorized=false;gateway.closeInvalid();},connects:()=>connects};
}
const opened=(client:WebSocket)=>{const next=once(client,'message');client.send(JSON.stringify({type:'open',host:'network.test',port:80}));return next;};
it('streams partial binary data before either side ends and preserves bytes',async()=>{
 const {client}=await setup();expect(JSON.parse((await opened(client))[0].toString())).toEqual({type:'connected'});
 for(const data of [Buffer.from([0,255,13,10,0]),Buffer.alloc(16000,37)]){const response=once(client,'message');client.send(data);const [actual,binary]=await response;expect(binary).toBe(true);expect(actual).toEqual(data);}
});
it('counts website traffic for safe activation without counting long-lived health probes',async()=>{
 const {client,gateway,url}=await setup();expect(gateway.activeStreams).toBe(0);
 const ready=once(client,'message');client.send(JSON.stringify({type:'probe'}));await ready;expect(gateway.activeStreams).toBe(0);
 const website=new WebSocket(url,NATIVE_NETWORK_PROTOCOL);cleanups.push(()=>website.terminate());await once(website,'open');await opened(website);expect(gateway.activeStreams).toBe(1);
 const closed=once(website,'close');website.close();await closed;await expect.poll(()=>gateway.activeStreams).toBe(0);
 expect(client.readyState).toBe(WebSocket.OPEN);
});
it('closes an active stream immediately when pairing is revoked',async()=>{
 const {client,revoke}=await setup();await opened(client);const ended=once(client,'close');revoke();await ended;expect(client.readyState).toBe(WebSocket.CLOSED);
});
it.each([{type:'open',host:'127.0.0.1',port:80},{type:'open',host:'169.254.169.254',port:443},{type:'open',host:'network.test',port:22},{type:'open',host:'user@network.test',port:80}])('rejects forbidden destination %# before opening a socket',async request=>{
 const {client,connects}=await setup();const ended=once(client,'close');client.send(JSON.stringify(request));await ended;expect(connects()).toBe(0);
});
it('rejects data before the destination handshake',async()=>{
 const {client,connects}=await setup();const ended=once(client,'close');client.send(Buffer.from('early'));await ended;expect(connects()).toBe(0);
});
it('does not reopen or replay after client disconnect',async()=>{
 const {client,connects}=await setup();await opened(client);const ended=once(client,'close');client.close();await ended;expect(connects()).toBe(1);
});
it('desktop streams multiple megabytes through bounded binary frames with backpressure',async()=>{
 const {url}=await setup();const stream=await openCloudStream({url,headers:{}},'network.test',80);cleanups.push(()=>{stream.destroy();});
 const data=Buffer.alloc(3*1024*1024,73);let size=0;
 const completed=new Promise<void>((resolve,reject)=>{stream.on('error',reject);stream.on('data',(part:Buffer)=>{expect(part.every(x=>x===73)).toBe(true);size+=part.length;if(size===data.length)resolve();});});
 stream.write(data);await completed;expect(size).toBe(data.length);
});
it('desktop surfaces revoked connections and never retries their bytes',async()=>{
 const {url,revoke,connects}=await setup();const stream=await openCloudStream({url,headers:{}},'network.test',80);cleanups.push(()=>{stream.destroy();});
 const failed=once(stream,'error');revoke();await failed;expect(connects()).toBe(1);
});

it('sends every byte before EOF when the carrier completes writes asynchronously',async()=>{
 const {EventEmitter}=await import('node:events');
 const payload=Buffer.alloc(17962,73);
 const source=createServer(socket=>socket.end(payload));source.listen(0,'127.0.0.1');await once(source,'listening');
 cleanups.push(()=>new Promise<void>(r=>source.close(()=>r())));
 const policy=new BrowserNetworkPolicy(['http://tail.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
 let checks=0;const gateway=new NativeNetworkGateway({authorized:()=>{checks++;return true;},policy:{validate:policy.validate.bind(policy),connect:async()=>{const s=connect((source.address() as {port:number}).port,'127.0.0.1');await once(s,'connect');return s;}}});cleanups.push(()=>gateway.close());
 class DelayedWire extends EventEmitter {
  readyState=1;bufferedAmount=0;received:Array<string|Buffer>=[];
  send(data:string|Buffer,_options:unknown,done?:(error?:Error)=>void){setTimeout(()=>{this.received.push(data);done?.();},5);}
  pause(){}resume(){}close(){this.readyState=3;this.emit('close');}terminate(){this.close();}
 }
 const wire=new DelayedWire();gateway.attach(wire,'fixture');const closed=once(wire,'close');
 wire.emit('message',Buffer.from(JSON.stringify({type:'open',host:'tail.test',port:80})),false);await closed;
 expect(wire.received.at(-1)).toBe(JSON.stringify({type:'end'}));
 expect(Buffer.concat(wire.received.filter((part):part is Buffer=>Buffer.isBuffer(part)))).toEqual(payload);
 expect(checks).toBeLessThanOrEqual(11);
});

it('rejects a pre-cancelled desktop connection without creating a socket or unhandled error',async()=>{
 const {url,connects}=await setup();const abort=new AbortController();abort.abort();
 await expect(openCloudStream({url,headers:{}},'network.test',80,abort.signal)).rejects.toThrow();
 await new Promise(r=>setTimeout(r,30));expect(connects()).toBe(0);
});

it('checks Mac carrier health without accessing any website, and stops after revocation',async()=>{
 const {client,revoke,connects}=await setup();
 const reply=Promise.race([once(client,'message'),once(client,'close').then(()=>{throw Error('Health channel closed');})]);
 client.send(JSON.stringify({type:'probe'}));
 expect(JSON.parse((await reply)[0].toString())).toEqual({type:'ready'});
 const pong=once(client,'message');client.send(JSON.stringify({type:'ping'}));
 expect(JSON.parse((await pong)[0].toString())).toEqual({type:'pong'});expect(connects()).toBe(0);
 const ended=once(client,'close');revoke();await ended;expect(connects()).toBe(0);
});
