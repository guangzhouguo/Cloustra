import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {it,expect,vi} from 'vitest';
import {bindVerificationSocket} from '../src/server/browser/verification-socket';
import {createLiveVerificationSession} from '../src/client/browser-verification-live';

it('reconnects a stream whose host page closed, without replaying input or requesting a page reload',async()=>{
  const server=createServer(),sockets=new WebSocketServer({server});
  const id=randomUUID(),verificationId=randomUUID();let emitError!:(error:Error)=>void,opens=0;
  const requests:string[]=[];
  const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_id:string,_verification:string,frame:any,error:any)=>{
    opens++;emitError=error;
    frame({id:randomUUID(),verificationId,width:480,height:800,image:'data:image/jpeg;base64,/9j/2Q==',pageKind:'challenge'});
    return {input:async()=>{},refresh:async()=>{},close:async()=>{}};
  }};
  sockets.on('connection',ws=>{ws.on('message',data=>requests.push(JSON.parse(String(data)).type));bindVerificationSocket(ws,service as any,()=>true);});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const session=createLiveVerificationSession(id,verificationId,()=>new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}`) as any);
  try{
    void session.refresh();await expect.poll(()=>opens).toBe(1);
    await expect.poll(()=>session.getSnapshot().frame?.id).toBeTruthy();session.presented(session.getSnapshot().frame!.id);
    emitError(Object.assign(Error('Host closed'),{status:410}));
    await expect.poll(()=>opens,{timeout:2000}).toBe(2);
    await expect.poll(()=>session.getSnapshot().syncStatus).toBe('live');
    expect(requests.filter(type=>type==='verification.open')).toHaveLength(2);
    expect(requests.some(type=>['verification.restart','verification.input'].includes(type))).toBe(false);
  }finally{session.close();for(const ws of sockets.clients)ws.terminate();sockets.close();await new Promise<void>(r=>server.close(()=>r()));}
});

it('recovers a failed stream opening with a bounded reconnect instead of a refresh loop',async()=>{
  const server=createServer(),sockets=new WebSocketServer({server});const wires:WebSocket[]=[];
  const verificationId=randomUUID();let refreshMessages=0;
  const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:vi.fn(async()=>{throw Object.assign(Error('busy'),{status:409});})};
  sockets.on('connection',ws=>{ws.on('message',raw=>{if(JSON.parse(String(raw)).type==='verification.refresh')refreshMessages++;});bindVerificationSocket(ws,service as any,()=>true);});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const session=createLiveVerificationSession(randomUUID(),verificationId,()=>{const ws=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}`);wires.push(ws);return ws as any;});
  try{
    void session.refresh();await expect.poll(()=>service.openVerificationStream.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(refreshMessages).toBeLessThanOrEqual(1);expect(service.openVerificationStream.mock.calls.length).toBeLessThan(4);
  }finally{session.close();for(const ws of wires)ws.terminate();for(const ws of sockets.clients)ws.terminate();sockets.close();await new Promise<void>(r=>server.close(()=>r()));}
});

it('bounds pending frames, sends input acknowledgements independently and checks revocation on every operation',async()=>{
  const server=createServer(),sockets=new WebSocketServer({server,maxPayload:16384});
  let publish!:(frame:any)=>void,allowed=true;
  const id=randomUUID(),verificationId=randomUUID();
  const port={input:vi.fn(async(_body:unknown)=>{}),close:vi.fn(async()=>{}),refresh:vi.fn(async()=>{})};
  const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:vi.fn(async(_id:string,_verification:string,frame:any)=>{publish=frame;return port;})};
  sockets.on('connection',ws=>bindVerificationSocket(ws,service as any,()=>allowed));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const client=new WebSocket(`ws://127.0.0.1:${(server.address() as any).port}`),messages:any[]=[];
  client.on('message',data=>messages.push(JSON.parse(String(data))));
  await new Promise<void>(r=>client.once('open',r));
  const send=(data:unknown)=>client.send(JSON.stringify(data));
  try{
    send({type:'verification.open',jobId:id,verificationId});
    await expect.poll(()=>messages.some(m=>m.type==='verification.ready')).toBe(true);
    const frame=(n:number)=>({id:randomUUID(),verificationId,width:480,height:800,image:`data:image/jpeg;base64,${Buffer.from(String(n)).toString('base64')}`});
    const first=frame(0),last=frame(20);publish(first);for(let i=1;i<20;i++)publish(frame(i));publish(last);
    await expect.poll(()=>messages.filter(m=>m.type==='verification.frame').length).toBe(2);
    send({type:'verification.presented',frameId:first.id});
    await expect.poll(()=>messages.filter(m=>m.type==='verification.frame').length).toBe(2);
    expect(messages.filter(m=>m.type==='verification.frame').at(-1).frame.id).toBe(last.id);
    let releaseRefresh!:()=>void;port.refresh.mockImplementationOnce(()=>new Promise<void>(resolve=>{releaseRefresh=resolve;}));
    send({type:'verification.refresh'});await expect.poll(()=>typeof releaseRefresh).toBe('function');
    const requestId=randomUUID();
    send({type:'verification.input',body:{requestId,verificationId,frameId:first.id,action:{kind:'click',x:10,y:20}}});
    await expect.poll(()=>messages.some(m=>m.type==='verification.ack'&&m.requestId===requestId)).toBe(true);
    expect(port.input).toHaveBeenCalledTimes(1);
    releaseRefresh();
    allowed=false;send({type:'verification.input',body:{requestId:randomUUID(),verificationId,frameId:first.id,action:{kind:'click',x:10,y:20}}});
    await expect.poll(()=>client.readyState).toBe(WebSocket.CLOSED);expect(port.input).toHaveBeenCalledTimes(1);
    expect(port.close).toHaveBeenCalledTimes(1);
  }finally{client.terminate();for(const ws of sockets.clients)ws.terminate();sockets.close();await new Promise<void>(r=>server.close(()=>r()));}
});
