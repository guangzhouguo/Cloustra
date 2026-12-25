import {once} from 'node:events';
import {connect,createServer, type Socket} from 'node:net';
import {randomBytes} from 'node:crypto';
import {Duplex} from 'node:stream';
import {WebSocketServer} from 'ws';
import {beforeAll,expect,it} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {NativeNetworkGateway} from '../src/server/native-browser/network-gateway.js';
import {BrowserNetworkPolicy} from '../src/server/browser/network.js';
import {connectCloud} from '../native/desktop/network/cloud.mjs';

beforeAll(async()=>{await promisify(execFile)(process.execPath,['scripts/prepare-desktop-browser.mjs']);},30000);

it.each([true,false])('uses the negotiated cloud carrier and isolates simultaneous website streams (support %s)',async supported=>{
 const echo=createServer(socket=>socket.pipe(socket));
 echo.listen(0,'127.0.0.1');await once(echo,'listening');
 const port=(echo.address() as {port:number}).port;
 const policy=new BrowserNetworkPolicy(['http://fixture.test'],{lookup:async()=>[{address:'127.0.0.1',family:4}]});
 let authorized=true,upgrades=0;
 const gateway=new NativeNetworkGateway({authorized:()=>authorized,policy:{validate:policy.validate.bind(policy),connect:async()=>{
   const socket:Socket=connect(port,'127.0.0.1');await once(socket,'connect');return socket;
 }}});
 const ws=new WebSocketServer({port:0,host:'127.0.0.1',maxPayload:16389});await once(ws,'listening');
 ws.on('connection',(wire,request)=>{upgrades++;gateway.attach(wire,'test',supported&&request.headers['x-cloustra-network-mux']==='1');});
 const url='ws://127.0.0.1:'+(ws.address() as {port:number}).port;
 const carrier=await connectCloud({url,headers:{}},new AbortController().signal,()=>{});
 const streams:Duplex[]=[];
 try{
  for(let i=0;i<3;i++)streams.push(await carrier.open('fixture.test',80));
  await Promise.all(streams.map(async(stream,i)=>{
   const expected=randomBytes(170000+i*1024),parts:Buffer[]=[];
   const received=(async()=>{for await(const chunk of stream)parts.push(Buffer.from(chunk));})();
   stream.end(expected);await received;expect(Buffer.concat(parts).equals(expected)).toBe(true);
  }));
  expect(upgrades).toBe(supported?1:4);
  const held=await carrier.open('fixture.test',80);streams.push(held);
  const closed=once(held,'close').catch(()=>{});authorized=false;gateway.closeInvalid();await closed;
 }finally{for(const stream of streams)stream.destroy();carrier.close();gateway.close();for(const client of ws.clients)client.terminate();await new Promise<void>(r=>ws.close(()=>r()));await new Promise<void>(r=>echo.close(()=>r()));policy.close();}
});
