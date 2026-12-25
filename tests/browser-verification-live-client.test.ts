import {it,expect,vi,afterEach} from 'vitest';
import {createLiveVerificationSession} from '../src/client/browser-verification-live';
class Socket {
  readyState=0;sent:any[]=[];onopen:any;onclose:any;onerror:any;onmessage:any;
  send(value:string){this.sent.push(JSON.parse(value));}
  open(){this.readyState=1;this.onopen?.({});}
  message(value:unknown){this.onmessage?.({data:JSON.stringify(value)});}
  close(){this.readyState=3;this.onclose?.({code:1006});}
}
const frame={id:'frame1',verificationId:'verify',width:480,height:800,image:'data:image/jpeg;base64,/9j/2Q=='};
afterEach(()=>vi.useRealTimers());
it.each(['setVisible','setEnabled'] as const)('requires a newly presented frame after %s resumes, even if the socket is ready',async(toggle)=>{
  vi.useFakeTimers();const sockets:Socket[]=[];
  const session=createLiveVerificationSession('job','verify',()=>{const socket=new Socket();sockets.push(socket);return socket as any;});
  try{
    void session.refresh();sockets[0].open();sockets[0].message({type:'verification.ready'});sockets[0].message({type:'verification.frame',frame});session.presented(frame.id);
    session[toggle](false);session[toggle](true);sockets[1].open();sockets[1].message({type:'verification.ready'});
    expect(session.getSnapshot().requiresRefresh).toBe(true);
    await session.input({kind:'click',x:10,y:20},frame.id);
    for(let i=0;i<10;i++){sockets[1].message({type:'verification.ping'});await vi.advanceTimersByTimeAsync(1000);}
    expect(sockets.length).toBeGreaterThan(2);
    expect(sockets[1].sent.map(m=>m.type)).toEqual(['verification.open']);
  }finally{session.close();}
});
it.each([false,true])('bounds first-picture waiting despite server heartbeats, ready=%s',async(ready)=>{
  vi.useFakeTimers();const sockets:Socket[]=[];
  const session=createLiveVerificationSession('job','verify',()=>{const socket=new Socket();sockets.push(socket);return socket as any;});
  try{
    void session.refresh();sockets[0].open();if(ready)sockets[0].message({type:'verification.ready'});
    for(let i=0;i<10;i++){
      sockets[0].message({type:'verification.ping'});await vi.advanceTimersByTimeAsync(1000);
    }
    expect(sockets.length).toBeGreaterThan(1);
    expect(sockets.flatMap(socket=>socket.sent).some(m=>['verification.input','verification.restart'].includes(m.type))).toBe(false);
  }finally{session.close();}
});
it('shows a recoverable stopped connection instead of an endless spinner when the page cannot be streamed',async()=>{
  vi.useFakeTimers();const socket=new Socket(),session=createLiveVerificationSession('job','verify',()=>socket as any);
  try{
    void session.refresh();socket.open();socket.message({type:'verification.ready'});socket.message({type:'verification.frame',frame});session.presented(frame.id);
    socket.message({type:'verification.error',status:403,recovery:'reload'});
    expect(session.getSnapshot().syncStatus).toBe('unavailable');
    expect(session.getSnapshot().frame?.id).toBe(frame.id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent.some(m=>m.type==='verification.restart')).toBe(false);
    socket.message({type:'verification.frame',frame:{...frame,id:'recovered',pageKind:'results'}});session.presented('recovered');
    expect(session.getSnapshot().syncStatus).toBe('live');
    expect(session.getSnapshot().requiresRefresh).toBe(false);
  }finally{session.close();}
});
it('never enters a refresh loop when the stream is not ready or its refresh fails',async()=>{
  vi.useFakeTimers();const sockets:Socket[]=[];
  const session=createLiveVerificationSession('job','verify',()=>{const socket=new Socket();sockets.push(socket);return socket as any;});
  try{
    void session.refresh();sockets[0].open();
    sockets[0].message({type:'verification.error',status:409,recovery:'wait'});
    expect(sockets[0].sent.map(m=>m.type)).toEqual(['verification.open']);
    sockets[0].message({type:'verification.error',status:409});
    sockets[0].message({type:'verification.error',status:409});
    expect(sockets[0].sent.filter(m=>m.type==='verification.refresh').length).toBeLessThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets.length).toBe(2);
  }finally{session.close();}
});
it('waits for actual presentation, sends input immediately and never resends input after reconnect',async()=>{
  vi.useFakeTimers();const sockets:Socket[]=[];
  const session=createLiveVerificationSession('job','verify',()=>{const socket=new Socket();sockets.push(socket);return socket as any;});
  void session.refresh();sockets[0].open();sockets[0].message({type:'verification.ready'});sockets[0].message({type:'verification.frame',frame});
  expect(sockets[0].sent.some(m=>m.type==='verification.presented')).toBe(false);
  session.presented(frame.id);
  const input=session.input({kind:'click',x:10,y:20},frame.id);
  expect(sockets[0].sent.filter(m=>m.type==='verification.input').length).toBe(1);
  sockets[0].close();await input;
  expect(session.getSnapshot().frame?.id).toBe(frame.id);
  expect(session.getSnapshot().requiresRefresh).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);sockets[1].open();
  expect(sockets[1].sent.map(m=>m.type)).toEqual(['verification.open']);
  sockets[1].message({type:'verification.ready'});sockets[1].message({type:'verification.frame',frame:{...frame,id:'new'}});session.presented('new');
  expect(session.getSnapshot().requiresRefresh).toBe(false);session.close();
});
it('waits for stream readiness and makes a rejected human input visible without replay',async()=>{
  const socket=new Socket(),session=createLiveVerificationSession('job','verify',()=>socket as any);
  try{
    void session.refresh();socket.open();socket.message({type:'verification.frame',frame});session.presented(frame.id);
    const early=session.input({kind:'click',x:10,y:20},frame.id);expect(socket.sent.some(m=>m.type==='verification.input')).toBe(false);await early;
    socket.message({type:'verification.ready'});
    const input=session.input({kind:'click',x:10,y:20},frame.id);const sent=socket.sent.find(m=>m.type==='verification.input');
    socket.message({type:'verification.error',status:409,recovery:'wait',requestId:sent.body.requestId});await input;
    expect(session.getSnapshot().error).toContain('未发送');expect(socket.sent.filter(m=>m.type==='verification.input')).toHaveLength(1);
  }finally{session.close();}
});
it('rejects unpainted and out of bounds input; closes hidden sessions without replay',async()=>{
  const socket=new Socket();const session=createLiveVerificationSession('job','verify',()=>socket as any);
  void session.refresh();socket.open();socket.message({type:'verification.frame',frame});
  await session.input({kind:'click',x:10,y:20},frame.id);expect(socket.sent.some(m=>m.type==='verification.input')).toBe(false);
  session.presented(frame.id);await session.input({kind:'click',x:-1,y:20},frame.id);
  expect(socket.sent.some(m=>m.type==='verification.input')).toBe(false);
  session.setVisible(false);expect(socket.readyState).toBe(3);expect(session.getSnapshot().syncStatus).toBe('paused');session.close();
});
it('receives a host-completed job even after the verification frame connection was interrupted',async()=>{
  vi.useFakeTimers();const sockets:Socket[]=[];
  const session=createLiveVerificationSession('job','verify',()=>{const socket=new Socket();sockets.push(socket);return socket as any;});
  try{
    void session.refresh();sockets[0].open();sockets[0].message({type:'verification.frame',frame});session.presented(frame.id);
    sockets[0].close();await vi.advanceTimersByTimeAsync(1000);sockets[1].open();
    sockets[1].message({type:'verification.job',job:{id:'job',status:'running',verification:undefined}});
    expect(session.getSnapshot().jobUpdate).toMatchObject({id:'job',status:'running'});
    await vi.advanceTimersByTimeAsync(10000);expect(sockets).toHaveLength(2);
    expect(sockets[1].sent.some(m=>m.type==='verification.input')).toBe(false);
  }finally{session.close();}
});
it('terminates an already active legacy HTTP session at manual switch without migrating its input or completion',async()=>{
 const api=await import('../src/client/api');api.setAccessMode('public');api.getDirectController().setPreference('cloud');
 const requests:string[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string)=>{requests.push(url);return Response.json(frame);}));
 const session=createLiveVerificationSession('job','verify',()=>{throw Error('legacy host');});
 try{
  await session.refresh();await Promise.resolve();await Promise.resolve();
  expect(requests.length).toBeGreaterThan(0);
  api.getDirectController().setPreference('direct');
  expect(session.getSnapshot().syncStatus).toBe('paused');expect(session.getSnapshot().frame).toBeNull();
  const count=requests.length;await session.input({kind:'click',x:10,y:20},frame.id);await session.complete('skip',value=>value as any);await session.refresh();expect(requests).toHaveLength(count);
 }finally{session.close();api.getDirectController().setPreference('cloud');api.setAccessMode('local');vi.unstubAllGlobals();}
});
it('does not complete an old live interaction on the newly selected transport',async()=>{
 const api=await import('../src/client/api');api.setAccessMode('public');api.getDirectController().setPreference('cloud');
 const fetch=vi.fn(async()=>Response.json({id:'job'}));vi.stubGlobal('fetch',fetch);
 const socket=new Socket(),session=createLiveVerificationSession('job','verify',()=>socket as any);
 try{await session.refresh();socket.open();socket.message({type:'verification.ready'});socket.message({type:'verification.frame',frame});session.presented(frame.id);api.getDirectController().setPreference('direct');
  await session.complete('continue',value=>value as any);expect(session.getSnapshot().syncStatus).toBe('paused');expect(fetch).not.toHaveBeenCalled();
 }finally{session.close();api.getDirectController().setPreference('cloud');api.setAccessMode('local');vi.unstubAllGlobals();}
});
