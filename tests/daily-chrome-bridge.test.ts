import {afterEach,describe,it,expect} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {DailyChromeBridge} from '../src/server/browser/daily-chrome/bridge';

const id='abcdefghijklmnopabcdefghijklmnop',token='a'.repeat(64),epoch='2121b12a-1067-4025-88e2-609199433960';
const clean:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const fn of clean.splice(0).reverse())await fn();});
async function fixture(options:{authorization?:string;origin?:string}={}){
 const bridge=new DailyChromeBridge({extensionId:id,token,requestTimeoutMs:1500}),server=createServer(),wss=new WebSocketServer({server});
 wss.on('connection',(socket,request)=>bridge.attach(socket,{authorization:request.headers.authorization,origin:request.headers.origin}));server.listen(0,'127.0.0.1');await once(server,'listening');
 const socket=new WebSocket('ws://127.0.0.1:'+(server.address() as {port:number}).port,{headers:{Authorization:options.authorization??'Bearer '+token,...(options.origin?{Origin:options.origin}:{})}});socket.on('error',()=>{});
 clean.push(async()=>{bridge.dispose();socket.terminate();wss.close();await new Promise<void>(r=>server.close(()=>r()));});
 await once(socket,'open');const packets:any[]=[];socket.on('message',raw=>packets.push(JSON.parse(raw.toString())));
 const hello=(value=epoch)=>socket.send(JSON.stringify({type:'hello',version:'daily-chrome/1',epoch:value,extensionId:id,chromeVersion:'143.0.7499.193',capabilities:{networkStream:true},sources:[]}));
 return {bridge,socket,packets,hello};
}
async function opened(f:Awaited<ReturnType<typeof fixture>>,owner='phone-a'){
 const pending=f.bridge.create(owner);await expect.poll(()=>f.packets.length).toBeGreaterThan(0);const request=f.packets.at(-1);
 f.socket.send(JSON.stringify({type:'response',version:'daily-chrome/1',epoch,sourceId:request.sourceId,requestId:request.requestId,ok:true,value:{url:'about:blank'}}));
 return pending;
}
describe('daily Chrome connection and source authority',()=>{
 it('reconnects more than eight retained sources in one validated hello without losing their owners',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);
  const sources=[];for(let n=0;n<10;n++){f.packets.length=0;sources.push((await opened(f)).sourceId);}
  f.socket.close();await expect.poll(()=>f.bridge.state.connected).toBe(false);
  const socket=new WebSocket(f.socket.url,{headers:{Authorization:'Bearer '+token}});clean.push(async()=>socket.terminate());await once(socket,'open');
  socket.send(JSON.stringify({type:'hello',version:'daily-chrome/1',epoch,extensionId:id,chromeVersion:'143',capabilities:{networkStream:true},sources}));
  await expect.poll(()=>f.bridge.state.connected).toBe(true);expect(f.bridge.sources('phone-a')).toEqual(sources);expect(f.bridge.sources('phone-b')).toEqual([]);
 });
 it('drops a source closed during disconnection rather than restoring or reusing its tab',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f);f.socket.close();await expect.poll(()=>f.bridge.state.connected).toBe(false);const socket=new WebSocket(f.socket.url,{headers:{Authorization:'Bearer '+token}});clean.push(async()=>socket.terminate());await once(socket,'open');socket.send(JSON.stringify({type:'hello',version:'daily-chrome/1',epoch,extensionId:id,chromeVersion:'143',capabilities:{networkStream:true},sources:[]}));await expect.poll(()=>f.bridge.state.connected).toBe(true);expect(f.bridge.sources('phone-a')).not.toContain(source.sourceId);
 });
 it('waits for the registered extension and creates only a new owned source',async()=>{
  const f=await fixture();expect(f.bridge.state.connected).toBe(false);f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);
  const source=await opened(f);expect(source.sourceId).toMatch(/^[a-f0-9-]{36}$/);expect(f.bridge.sources('phone-a')).toEqual([source.sourceId]);expect(f.bridge.sources('phone-b')).toEqual([]);
 });
 it('rejects browser-origin connections even if they claim a native bearer token',async()=>{
  const f=await fixture({origin:'https://malicious.example'});f.hello();await expect.poll(()=>f.socket.readyState).toBe(WebSocket.CLOSED);expect(f.bridge.state.connected).toBe(false);
 });
 it('does not send a command for another device or an unknown source',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f),before=f.packets.length;
  await expect(f.bridge.call('phone-b',source.sourceId,{kind:'close'})).rejects.toMatchObject({status:403});await expect(f.bridge.call('phone-a',randomUUID(),{kind:'close'})).rejects.toMatchObject({status:410});
  expect(f.packets.length).toBe(before);
 });
 it('streams resource bytes for a known source before any document-complete event',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f),seen:any[]=[];f.bridge.onEvent((sourceId,event)=>seen.push({sourceId,event}));
  f.socket.send(JSON.stringify({type:'event',version:'daily-chrome/1',epoch,sourceId:source.sourceId,event:{kind:'network.chunk',requestId:'r',data:'aGVsbG8='}}));
  await expect.poll(()=>seen.length).toBe(1);expect(seen[0]).toEqual({sourceId:source.sourceId,event:{kind:'network.chunk',requestId:'r',data:'aGVsbG8='}});
 });
 it('ignores a response for a different source rather than completing a pending action',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f);let complete=false;const pending=f.bridge.call('phone-a',source.sourceId,{kind:'reload'}).then(value=>{complete=true;return value;});
  await expect.poll(()=>f.packets.length).toBe(2);const request=f.packets[1];f.socket.send(JSON.stringify({type:'response',version:'daily-chrome/1',epoch,sourceId:randomUUID(),requestId:request.requestId,ok:true,value:{wrong:true}}));
  await new Promise(r=>setTimeout(r,25));expect(complete).toBe(false);f.socket.send(JSON.stringify({type:'response',version:'daily-chrome/1',epoch,sourceId:source.sourceId,requestId:request.requestId,ok:true,value:{accepted:true}}));expect(await pending).toEqual({accepted:true});
 });
 it('cancels a pending write on disconnect without replaying it',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f);const pending=f.bridge.call('phone-a',source.sourceId,{kind:'reload'});const failure=expect(pending).rejects.toMatchObject({status:503});await expect.poll(()=>f.packets.length).toBe(2);f.socket.close();await failure;expect(f.packets.length).toBe(2);
 });
 it('does not let a duplicate pending request id overwrite the original response owner',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f),requestId=randomUUID();const pending=f.bridge.call('phone-a',source.sourceId,{kind:'reload'},{requestId});const failure=expect(pending).rejects.toMatchObject({status:503});
  await expect(f.bridge.call('phone-a',source.sourceId,{kind:'close'},{requestId})).rejects.toMatchObject({status:409});f.socket.close();await failure;
 });
 it('never accepts a source event carrying an earlier browser epoch',async()=>{
  const f=await fixture();f.hello();await expect.poll(()=>f.bridge.state.connected).toBe(true);const source=await opened(f),seen:unknown[]=[];f.bridge.onEvent((_id,event)=>seen.push(event));
  f.socket.send(JSON.stringify({type:'event',version:'daily-chrome/1',epoch:randomUUID(),sourceId:source.sourceId,event:{kind:'source.closed'}}));await new Promise(r=>setTimeout(r,25));expect(seen).toEqual([]);expect(f.bridge.sources('phone-a')).toEqual([source.sourceId]);
 });
});
