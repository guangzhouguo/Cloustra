import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {CookieAuthority} from '../session-sync/authority.mjs';
import {CookieReplica} from '../session-sync/replica.mjs';
import {startClientSessionSync,startHostSessionSync} from '../session-sync/transport.mjs';
import {WebSocketServer} from 'ws';
import {createServer} from 'node:http';
import {secureDirectory,windowsScript} from '../../../src/shared/private-files.mjs';

// The platform API is replaced here; ordering, revisions and reconciliation
// are the production components. Real Electron storage is checked separately.
class CookieStore extends EventEmitter {
 values=new Map();writes=0;
 async get(){return [...this.values.values()].map(c=>({...c}));}
 async set(details){
  this.writes++;const u=new URL(details.url),domain=details.domain??u.hostname;
  const c={name:details.name,value:details.value,domain,path:details.path??'/',hostOnly:!details.domain,secure:!!details.secure,httpOnly:!!details.httpOnly,sameSite:details.sameSite??'lax',session:details.expirationDate===undefined,...(details.expirationDate===undefined?{}:{expirationDate:details.expirationDate})};
  const key=JSON.stringify([c.domain,c.path,c.name]),removed=details.expirationDate!==undefined&&details.expirationDate<2;
  const previous=this.values.get(key);if(previous&&!removed)this.emit('changed',{},previous,'overwrite',true);
  if(removed)this.values.delete(key);else this.values.set(key,c);
  this.emit('changed',{},c,removed?'expired-overwrite':'explicit',removed);
 }
}
const auth=value=>({url:'https://login.example/',name:'sid',value,path:'/',secure:true,httpOnly:true,sameSite:'strict'});
async function setup(){
 const host=new CookieStore(),client=new CookieStore();await host.set(auth('host-A'));
 const authority=new CookieAuthority({cookies:host});await authority.start();
 const replica=new CookieReplica({cookies:client,request:message=>message.type==='snapshot'?authority.snapshot():authority.write(message)});
 const off=authority.onChange(delta=>replica.receive(delta));await replica.start();
 return {host,client,authority,replica,close:()=>{off();replica.close();authority.close();}};
}
test('first synchronization replaces only the host replica and retains HttpOnly and host-only scope',async()=>{
 const host=new CookieStore(),client=new CookieStore(),local=new CookieStore();await host.set(auth('host-A'));await client.set(auth('stale'));await client.set({...auth('orphan'),name:'orphan'});await local.set(auth('local-B'));
 const authority=new CookieAuthority({cookies:host});await authority.start();const replica=new CookieReplica({cookies:client,request:()=>authority.snapshot()});
 try{await replica.start();assert.deepEqual((await client.get()).map(c=>[c.name,c.value,c.hostOnly,c.httpOnly,c.sameSite]),[['sid','host-A',true,true,'strict']]);assert.equal((await local.get())[0].value,'local-B');assert.equal(replica.ready,true);}finally{replica.close();authority.close();}
});
test('host logout removes the replica and an old write cannot resurrect it',async()=>{
 const s=await setup();try{
  const old=await s.authority.snapshot(),entry=old.entries.find(e=>e.cookie?.name==='sid');
  await s.host.set({...auth(''),expirationDate:1});await s.replica.idle();assert.deepEqual(await s.client.get(),[]);
  const reply=await s.authority.write({type:'write',epoch:old.epoch,key:entry.key,base:entry.revision,cookie:entry.cookie});assert.equal(reply.accepted,false);assert.deepEqual(await s.host.get(),[]);
 }finally{s.close();}
});
test('client changes reach host and applying host deltas does not echo back',async()=>{
 const s=await setup();try{
  await s.client.set(auth('new-login'));await s.replica.idle();assert.equal((await s.host.get())[0].value,'new-login');
  const count=s.host.writes;await s.host.set(auth('renewed'));await s.replica.idle();assert.equal((await s.client.get())[0].value,'renewed');assert.equal(s.host.writes,count+1);
 }finally{s.close();}
});
test('an obsolete host epoch and mismatching cookie key cannot change any cookie',async()=>{
 const s=await setup();try{const snapshot=await s.authority.snapshot(),e=snapshot.entries[0];
  const result=await s.authority.write({epoch:'previous-host',key:e.key,base:e.revision,cookie:{...e.cookie,value:'old'}});assert.equal(result.accepted,false);
  await assert.rejects(s.authority.write({epoch:snapshot.epoch,key:e.key,base:e.revision,cookie:{...e.cookie,domain:'other.example'}}));assert.equal((await s.host.get())[0].value,'host-A');
 }finally{s.close();}
});
test('lost synchronization blocks readiness and clears only its replica',async()=>{
 const s=await setup();try{await s.replica.invalidate();assert.equal(s.replica.ready,false);assert.deepEqual(await s.client.get(),[]);assert.equal((await s.host.get())[0].value,'host-A');}finally{s.close();}
});
test('rapid client renewals converge to the latest value without a logout echo',async()=>{
 const s=await setup();try{await Promise.all([s.client.set(auth('renewal-1')),s.client.set(auth('renewal-2')),s.client.set(auth('renewal-3'))]);await s.replica.idle();assert.equal((await s.host.get())[0]?.value,'renewal-3');assert.equal((await s.client.get())[0]?.value,'renewal-3');}finally{s.close();}
});
test('a delayed conflicting reply cannot restore cookies after a newer host logout',async()=>{
 const s=await setup();let release,arrived;const gate=new Promise(r=>release=r),seen=new Promise(r=>arrived=r),request=s.replica.request;
 s.replica.request=async message=>{if(message.type!=='write')return request(message);const snapshot=await s.authority.snapshot();arrived();await gate;return {accepted:false,...snapshot};};
 try{await s.client.set(auth('client-old'));await seen;await s.host.set({...auth(''),expirationDate:1});release();await s.replica.idle();assert.deepEqual(await s.client.get(),[]);assert.deepEqual(await s.host.get(),[]);}finally{release();s.close();}
});
test('a host logout wins over a client renewal waiting to reach the host',async()=>{
 const s=await setup();let release,arrived;const gate=new Promise(r=>release=r),seen=new Promise(r=>arrived=r),request=s.replica.request;
 s.replica.request=async message=>{if(message.type!=='write')return request(message);arrived();await gate;return request(message);};
 try{await s.client.set(auth('queued-renewal'));await seen;await s.host.set({...auth(''),expirationDate:1});release();await s.replica.idle();assert.deepEqual(await s.client.get(),[]);assert.deepEqual(await s.host.get(),[]);}finally{release();s.close();}
});
test('credential rotation while credentials are loading reconnects without another website request',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(resolve=>server.once('listening',resolve));
 server.on('connection',socket=>socket.on('message',raw=>{const m=JSON.parse(raw);socket.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:{epoch:'fixture',version:0,entries:[]}}));}));
 const config={url:`ws://127.0.0.1:${server.address().port}`,headers:{}};let release,started,ready,timer,calls=0;
 const loading=new Promise(resolve=>release=resolve),seen=new Promise(resolve=>started=resolve),connected=new Promise(resolve=>ready=resolve);
 const sync=startClientSessionSync({cookies:new CookieStore(),retryMs:10,connection:async()=>{calls++;if(calls===1){started();await loading;}return config;},onState:value=>{if(value)ready();}});
 const preparation=sync.prepare().catch(()=>{});
 try{await seen;sync.reconnect();await new Promise(resolve=>setImmediate(resolve));release();
  await Promise.race([connected,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('credential rotation did not reconnect')),1000);})]);assert.equal(sync.ready,true);assert.equal(calls,2);
 }finally{clearTimeout(timer);release();await sync.close();await preparation;for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}
});
test('cloud handshake rejection is visible separately from a host cookie synchronization failure',async()=>{
 const server=createServer();server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));server.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const sync=startClientSessionSync({cookies:new CookieStore(),connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}}),retryMs:10000});const preparing=sync.prepare().catch(()=>{});
 try{for(let n=0;n<100&&!sync.error?.includes('403');n++)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(sync.active,true);assert.match(sync.error,/403/);assert.equal(sync.ready,false);}finally{await sync.close();await preparing;await new Promise(resolve=>server.close(resolve));}
});
for (const [status,retain] of [[502,true],[503,true],[429,true],[408,true],[401,false],[403,false]]) {
 test(`a reconnect handshake returning HTTP ${status} ${retain?'retains':'clears'} the previously verified login`,async t=>{
  let statusToReturn=0,rejections=0,accepted=0,writes=0,socket;
  const server=new WebSocketServer({
   port:0,host:'127.0.0.1',
   verifyClient(_info,done){
    if(statusToReturn){rejections++;done(false,statusToReturn);}
    else done(true);
   },
  });
  await new Promise(resolve=>server.once('listening',resolve));
  const host=new CookieStore(),cookies=new CookieStore();
  await host.set(auth('verified-login'));
  const authority=new CookieAuthority({cookies:host});
  await authority.start();
  server.on('connection',current=>{
   accepted++;socket=current;
   current.on('message',async raw=>{
    const message=JSON.parse(raw);
    if(message.type==='write')writes++;
    current.send(JSON.stringify({type:'reply',id:message.id,ok:true,value:await authority.snapshot()}));
   });
  });
  const sync=startClientSessionSync({cookies,retryMs:10,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}})});
  try{
   await sync.prepare();
   assert.equal((await cookies.get())[0]?.value,'verified-login');
   statusToReturn=status;
   socket.terminate();
   // A second handshake means the first failed attempt finished its cleanup.
   await t.waitFor(()=>assert.ok(rejections>=2));
   assert.equal(sync.ready,false);
   assert.match(sync.error,new RegExp(String(status)));
   if(retain){
    assert.equal((await cookies.get())[0]?.value,'verified-login');
    assert.match(sync.error,/自动重试/);
   }else{
    assert.deepEqual(await cookies.get(),[]);
   }
   await cookies.set(auth('offline-edit'));
   await host.set(auth('current-host-login'));
   statusToReturn=0;
   await t.waitFor(()=>assert.equal(sync.ready,true));
   assert.equal(accepted,2);
   assert.equal((await cookies.get())[0]?.value,'current-host-login');
   assert.equal(writes,0);
   assert.equal(sync.error,'');
  }finally{
   await sync.close();authority.close();
   for(const current of server.clients)current.terminate();
   await new Promise(resolve=>server.close(resolve));
  }
 });
}
test('unavailable login synchronization does not indefinitely block browsing or repeatedly clear its cookies',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(resolve=>server.once('listening',resolve));let available=false,connections=0;
 server.on('connection',socket=>{connections++;socket.on('message',raw=>{if(!available)return;const m=JSON.parse(raw);socket.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:{epoch:'fixture',version:0,entries:[]}}));});});
 const cookies=new CookieStore();await cookies.set(auth('old-replica'));
 const sync=startClientSessionSync({cookies,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}}),retryMs:5});
 try{await sync.prepareBrowsing({waitMs:30});assert.equal(sync.degraded,true);assert.equal(sync.ready,false);assert.deepEqual(await cookies.get(),[]);
  await cookies.set(auth('browsing-login'));await sync.prepareBrowsing({waitMs:30});await new Promise(resolve=>setTimeout(resolve,50));assert.equal(connections,1);assert.equal((await cookies.get())[0].value,'browsing-login');
  available=true;sync.reconnect();await sync.prepare();assert.equal(sync.ready,true);assert.equal(sync.degraded,false);
 }finally{await sync.close();for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}
});
test('a failed cookie install releases browsing only after the partial replica is removed',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(resolve=>server.once('listening',resolve));
 const host=new CookieStore();await host.set(auth('good'));await host.set({...auth('bad'),name:'unsupported'});const authority=new CookieAuthority({cookies:host});await authority.start();
 server.on('connection',socket=>socket.on('message',async raw=>{const m=JSON.parse(raw);socket.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:await authority.snapshot()}));}));
 const cookies=new CookieStore(),original=cookies.set.bind(cookies);cookies.set=details=>details.name==='unsupported'?Promise.reject(Error('platform rejected cookie')):original(details);
 const sync=startClientSessionSync({cookies,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}})});
 try{await sync.prepareBrowsing({waitMs:500});assert.equal(sync.degraded,true);assert.deepEqual(await cookies.get(),[]);assert.equal((await host.get()).length,2);}
 finally{await sync.close();authority.close();for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}
});
test('a transient session-channel loss preserves an already synchronized login without replaying writes',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(resolve=>server.once('listening',resolve));
 const host=new CookieStore();await host.set(auth('host-login'));const authority=new CookieAuthority({cookies:host});await authority.start();let socket,writes=0;
 server.on('connection',current=>{socket=current;current.on('message',async raw=>{const m=JSON.parse(raw);if(m.type==='write')writes++;current.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:await authority.snapshot()}));});});
 const cookies=new CookieStore(),sync=startClientSessionSync({cookies,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}})});
 try{await sync.prepare();socket.close(1001);for(let n=0;n<100&&!sync.degraded;n++)await new Promise(resolve=>setTimeout(resolve,5));await sync.prepareBrowsing();assert.equal((await cookies.get())[0]?.value,'host-login');
  await cookies.set(auth('local-renewal'));assert.equal(writes,0);await host.set({...auth(''),expirationDate:1});sync.reconnect();await sync.prepare();assert.deepEqual(await cookies.get(),[]);assert.equal(writes,0);
 }finally{await sync.close();authority.close();for(const current of server.clients)current.terminate();await new Promise(resolve=>server.close(resolve));}
});
test('login completion barrier waits for writes and refuses a disconnected replica',async()=>{
 const s=await setup();let release;const old=s.replica.request;s.replica.request=async message=>{if(message.type==='check')return {epoch:s.authority.epoch,version:s.authority.version};if(message.type==='write')await new Promise(resolve=>release=resolve);return old(message);};
 try{await s.client.set(auth('signed-in'));let completed=false;const barrier=s.replica.flush().then(()=>completed=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(completed,false);release();await barrier;assert.equal((await s.host.get())[0].value,'signed-in');await s.replica.invalidate({clear:false});await assert.rejects(s.replica.flush(),/同步/);}finally{s.close();}
});
test('host page directory stays available even when optional cookie initialization fails',async()=>{
 const {startHostSessionSync}=await import('../session-sync/transport.mjs'),{mkdtemp,writeFile,rm}=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os'),{once}=await import('node:events');
 const dir=await mkdtemp(join(tmpdir(),'host-catalogue-'));secureDirectory(dir);const server=createServer(),wss=new WebSocketServer({server});server.listen(0,'127.0.0.1');await once(server,'listening');let host;
 const cookies=new CookieStore();cookies.get=async()=>{throw Error('unsupported cookie store');};
 try{const file=join(dir,'config.json');await writeFile(file,JSON.stringify({endpoint:`ws://127.0.0.1:${server.address().port}/api/native/desktop-browser`,token:'a'.repeat(64)}),{mode:0o600});const connection=once(wss,'connection');host=await startHostSessionSync({cookies,configPath:file,handlePageCommand:()=>({epoch:'e',pages:[]})});const [ws]=await connection;await once(ws,'message');const reply=once(ws,'message');ws.send(JSON.stringify({type:'page-command',id:'request',command:{kind:'pages'}}));const value=JSON.parse((await reply)[0]);assert.equal(value.ok,true);assert.deepEqual(value.value.pages,[]);}finally{await host?.close();for(const ws of wss.clients)ws.terminate();wss.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});

for(const kind of ['hard-link','shared-file','shared-directory'])test(`host session rejects ${kind} registration`,{timeout:10000},async()=>{
 const {mkdtemp,writeFile,link,chmod,rm}=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os'),{once}=await import('node:events');
 const dir=await mkdtemp(join(tmpdir(),'host-private-registration-'));secureDirectory(dir);
 const server=createServer(),wss=new WebSocketServer({server});let connections=0,host;
 wss.on('connection',()=>connections++);server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const file=join(dir,'config.json');await writeFile(file,JSON.stringify({endpoint:`ws://127.0.0.1:${server.address().port}/api/native/desktop-browser`,token:'a'.repeat(64)}),{mode:0o600});
  if(kind==='hard-link')await link(file,join(dir,'alias.json'));
  else{
   const target=kind==='shared-file'?file:dir;
   if(process.platform==='win32')windowsScript('$directory=[System.IO.Directory]::Exists($env:TEST_REGISTRATION);if($directory){$acl=[System.IO.Directory]::GetAccessControl($env:TEST_REGISTRATION,[System.Security.AccessControl.AccessControlSections]::Access)}else{$acl=[System.IO.File]::GetAccessControl($env:TEST_REGISTRATION,[System.Security.AccessControl.AccessControlSections]::Access)};$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$acl.AddAccessRule($rule);if($directory){[System.IO.Directory]::SetAccessControl($env:TEST_REGISTRATION,$acl)}else{[System.IO.File]::SetAccessControl($env:TEST_REGISTRATION,$acl)}',{env:{TEST_REGISTRATION:target}});
   else await chmod(target,kind==='shared-file'?0o644:0o755);
  }
  host=await startHostSessionSync({cookies:new CookieStore(),configPath:file,retryMs:100000});
  await new Promise(r=>setTimeout(r,250));assert.equal(connections,0,'unsafe registration must never receive the host token');
 }finally{await host?.close();for(const ws of wss.clients)ws.terminate();wss.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('a slow first snapshot completes in the background after browsing is released',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(r=>server.once('listening',r));let deliver,connections=0;
 server.on('connection',socket=>{connections++;socket.on('message',raw=>{const m=JSON.parse(raw);deliver=()=>socket.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:{epoch:'slow-host',version:0,entries:[]}}));});});
 const cookies=new CookieStore();await cookies.set(auth('stale-profile'));
 const sync=startClientSessionSync({cookies,retryMs:20,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}})});
 try{await sync.prepareBrowsing({waitMs:30});assert.equal(sync.ready,false);assert.deepEqual(await cookies.get(),[],'unverified stored login must not escape before reconciliation');
  assert.equal(typeof deliver,'function');deliver();
  for(let n=0;n<100&&!sync.ready;n++)await new Promise(r=>setTimeout(r,5));
  assert.equal(sync.ready,true,'late snapshot must restore sharing without another click');assert.equal(connections,1,'browsing timeout must not abort a healthy in-flight snapshot');
 }finally{await sync.close();for(const s of server.clients)s.terminate();await new Promise(r=>server.close(r));}
});

test('lost session automatically reconnects and accepts host logout without replaying disconnected edits',async()=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(r=>server.once('listening',r));
 const host=new CookieStore();await host.set(auth('host-login'));const authority=new CookieAuthority({cookies:host});await authority.start();let socket,writes=0,connections=0;
 server.on('connection',current=>{connections++;socket=current;current.on('message',async raw=>{const m=JSON.parse(raw);if(m.type==='write')writes++;current.send(JSON.stringify({type:'reply',id:m.id,ok:true,value:await authority.snapshot()}));});});
 const cookies=new CookieStore(),sync=startClientSessionSync({cookies,retryMs:80,connection:async()=>({url:`ws://127.0.0.1:${server.address().port}`,headers:{}})});
 try{await sync.prepare();socket.terminate();for(let n=0;n<50&&sync.ready;n++)await new Promise(r=>setTimeout(r,2));
  assert.equal((await cookies.get())[0]?.value,'host-login','a transient interruption must retain verified local state');
  await cookies.set(auth('disconnected-renewal'));await host.set({...auth(''),expirationDate:1});
  for(let n=0;n<200&&(!sync.ready||connections<2);n++)await new Promise(r=>setTimeout(r,5));
  assert.equal(sync.ready,true);assert.equal(connections,2);assert.deepEqual(await cookies.get(),[]);assert.equal(writes,0);
 }finally{await sync.close();authority.close();for(const s of server.clients)s.terminate();await new Promise(r=>server.close(r));}
});
test('a stale failed write cannot erase the login installed by a later synchronization',async()=>{
 const s=await setup();let rejectWrite,started;const seen=new Promise(r=>started=r),request=s.replica.request;
 s.replica.request=m=>{if(m.type==='write'){started();return new Promise((_,reject)=>rejectWrite=reject);}return request(m);};
 try{await s.client.set(auth('pending'));await seen;await s.replica.invalidate({clear:false});await s.replica.start();
  rejectWrite(Object.assign(Error('old connection closed'),{syncTransport:true}));await new Promise(r=>setImmediate(r));await s.replica.queue;
  assert.equal(s.replica.ready,true);assert.equal((await s.client.get())[0].value,'host-A');
 }finally{s.close();}
});

test('a missing host is distinguished from revoked access on successive reconnects',async t=>{
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 await new Promise(resolve=>server.once('listening',resolve));
 let reason='Host browser unavailable';
 server.on('connection',socket=>socket.close(1008,reason));
 const sync=startClientSessionSync({cookies:new CookieStore(),retryMs:25,connection:async()=>({url:'ws://127.0.0.1:'+server.address().port,headers:{}})});
 const preparing=sync.prepare().catch(()=>{});
 try{
  await t.waitFor(()=>assert.match(sync.error,/主机浏览器尚未就绪/),{timeout:1500});
  reason='Session authorization required';
  await t.waitFor(()=>assert.match(sync.error,/授权已失效/),{timeout:1500});
 }finally{await sync.close();await preparing;for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));}
});
