import {it,expect} from 'vitest';import {WebSocket,WebSocketServer} from 'ws';import {once} from 'node:events';import {PageGateway} from '../src/server/native-browser/page-gateway.js';
import {randomUUID} from 'node:crypto';
it('requires the native header and authenticated endpoint; metadata stays independent of cookie authority',async()=>{
 const gateway=new PageGateway({token:'x'.repeat(64)}),server=new WebSocketServer({port:0});await once(server,'listening');let allowed=true;
 server.on('connection',(ws,request)=>gateway.attach(ws,{owner:'paired-device',host:false,nativeHeader:request.headers['x-cloustra-pages'],authorized:()=>allowed}));
 const url='ws://127.0.0.1:'+(server.address() as any).port;const bad=new WebSocket(url);await once(bad,'close');
 const client=new WebSocket(url,{headers:{'X-Cloustra-Pages':'1'}});await once(client,'open');const receive=()=>once(client,'message').then(([v])=>JSON.parse(v.toString()));let message=receive();client.send(JSON.stringify({type:'hello',clientId:'12345678-1234-4234-8234-123456789012',name:'Air'}));expect((await message).type).toBe('ready');
 client.send(JSON.stringify({type:'publish',pages:[{id:'a',title:'A',url:'https://example.test/?token=secret',kind:'native',profile:'daily',revision:1}]}));message=receive();client.send(JSON.stringify({type:'request',id:'12345678-1234-4234-8234-123456789013',action:'list'}));const list=await message;expect(list.value.pages[0].url).toBe('https://example.test/');expect(list.value.pages[0].group).toBe('current');allowed=false;message=once(client,'close');client.send(JSON.stringify({type:'request',id:'12345678-1234-4234-8234-123456789014',action:'list'}));await message;gateway.close();await new Promise<void>(r=>server.close(()=>r()));
});

const receiverError='目标设备暂时无法连接网页所属主机，原网页已保留。';

async function receiverFixture(){
 const token='f'.repeat(64),gateway=new PageGateway({token});
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(server,'listening');
 const address=server.address();
 if(typeof address!=='object'||!address)throw Error('Server not listening');
 const url='ws://127.0.0.1:'+address.port;
 server.on('connection',(ws,req)=>{
  if(req.url==='/host')gateway.attachHost(ws,{authorization:req.headers.authorization,receiverHeader:req.headers['x-cloustra-page-receiver']});
  else gateway.attach(ws,{owner:'paired-device',host:false,nativeHeader:req.headers['x-cloustra-pages'],authorized:()=>true});
 });
 async function open(host=false,advertise=true){
  const ws=new WebSocket(url+(host?'/host':'/client'),{headers:{
   'X-Cloustra-Pages':'1',...(host?{Authorization:'Bearer '+token}:{}),...(advertise?{'X-Cloustra-Page-Receiver':'1'}:{})
  }});
  await once(ws,'open');
  const send=(v:unknown)=>ws.send(JSON.stringify(v));
  const next=(type:string,id?:string)=>new Promise<Record<string,any>>((resolve,reject)=>{
   const cleanup=()=>{ws.off('message',receive);ws.off('close',closed);};
   const closed=()=>{cleanup();reject(Error('Socket closed before '+type));};
   const receive=(raw:WebSocket.RawData)=>{
    const value=JSON.parse(raw.toString());
    if(value.type===type&&(!id||value.id===id)){cleanup();resolve(value);}
   };
   ws.on('message',receive);ws.once('close',closed);
  });
  const request=(action:string,fields={})=>{
   const id=randomUUID(),response=next('response',id);
   send({type:'request',id,action,...fields});
   return response;
  };
  const ready=next('ready');
  send({type:'hello',clientId:randomUUID(),name:host?'LabMBP':'Air'});
  await ready;
  return {ws,next,send,request};
 }
 async function close(){
  gateway.close();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
 return {open,close,gateway};
}

it('asks only the opted-in local host to connect, bounds concurrency and sends no host data back',async()=>{
 const f=await receiverFixture();
 try{
  const host=await f.open(true),viewer=await f.open();
  const {devices,viewerId}=(await viewer.request('list')).value;
  const local=devices.find((d:{host:boolean})=>d.host);
  expect(local.receiverConnect).toBe(true);
  expect(devices.find((d:{host:boolean})=>!d.host)).not.toHaveProperty('receiverConnect');
  const source={hostId:randomUUID(),epoch:randomUUID()},fields={...source,destinationId:local.id};
  const denied={ok:false,error:receiverError};
  expect(await host.request('connect-receiver',fields)).toMatchObject(denied);
  expect(await viewer.request('connect-receiver',{...fields,destinationId:viewerId})).toMatchObject(denied);
  const command=host.next('command'),response=viewer.request('connect-receiver',fields);
  const first=await command;
  expect(first.command).toEqual({kind:'connect-receiver',...source});
  expect(await viewer.request('connect-receiver',fields)).toMatchObject(denied);
  host.send({type:'reply',id:first.id,ok:true,value:{connected:true,details:'internal'}});
  expect((await response).value).toEqual({connected:true});
  const next=host.next('command'),retry=viewer.request('connect-receiver',fields);
  host.send({type:'reply',id:(await next).id,ok:false,error:'内部详情'});
  expect(await retry).toMatchObject(denied);
  const disconnected=host.next('command'),pending=viewer.request('connect-receiver',fields);
  await disconnected;
  host.ws.terminate();
  expect(await pending).toMatchObject(denied);
  expect((await viewer.request('list')).value.devices.find((d:{host:boolean})=>d.host)).not.toHaveProperty('receiverConnect');
 }finally{await f.close();}
});

it('keeps legacy hosts unchanged and rejects receiver requests carrying a URL or an invalid identity',async()=>{
 const f=await receiverFixture();
 try{
  await f.open(true,false);
  const viewer=await f.open(),host=f.gateway.registry.overview().devices.find(d=>d.host)!;
  expect(host).not.toHaveProperty('receiverConnect');
  const fields={hostId:randomUUID(),epoch:randomUUID(),destinationId:host.id};
  expect(await viewer.request('connect-receiver',fields)).toMatchObject({ok:false,error:receiverError});
  for(const patch of [{url:'https://example.test/'},{hostId:'bad'},{epoch:undefined},{destinationId:'origin'}]){
   const client=await f.open(),closed=once(client.ws,'close');
   client.send({type:'request',id:randomUUID(),action:'connect-receiver',...fields,...patch});
   expect((await closed)[0]).toBe(1008);
  }
 }finally{await f.close();}
});
