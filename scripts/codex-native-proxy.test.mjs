import {it,expect} from 'vitest';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket,{WebSocketServer} from 'ws';
import {nativeProxyServer} from './codex-native-proxy.mjs';

it('keeps the v4 connection after a large history response and a following RPC',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'native-proxy-frame-'));
 const native=new WebSocketServer({host:'127.0.0.1',port:0});await once(native,'listening');
 native.on('connection',s=>s.on('message',bytes=>{
  const m=JSON.parse(bytes);s.send(JSON.stringify({id:m.id,result:m.method==='thread/read'?{history:'x'.repeat(16*1024*1024)}:{ready:true}}));
 }));
 const endpoint='ws://127.0.0.1:'+native.address().port,gui=new WebSocket(endpoint);await once(gui,'open');
 let proxy,client;
 try{
  proxy=await nativeProxyServer({endpoint,directory,gui,output:()=>{},onGuiClose:()=>{}});
  client=new WebSocket(proxy.endpoint);await once(client,'open');
  const rpc=(id,method)=>new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>done(Error('RPC timeout')),3000);
   const closed=()=>done(Error('connection closed'));
   const message=bytes=>{const value=JSON.parse(bytes);if(value.id===id)done(null,value.result);};
   const done=(error,value)=>{clearTimeout(timer);client.off('message',message);client.off('close',closed);error?reject(error):resolve(value);};
   client.on('message',message);client.once('close',closed);client.send(JSON.stringify({id,method,params:{threadId:'fixture'}}));
  });
  expect((await rpc(1,'thread/read')).history.length).toBe(16*1024*1024);
  expect(await rpc(2,'model/list')).toEqual({ready:true});
 }finally{
  client?.terminate();await proxy?.close();gui.terminate();for(const socket of native.clients)socket.terminate();
  await new Promise(resolve=>native.close(resolve));await rm(directory,{recursive:true,force:true});
 }
});
