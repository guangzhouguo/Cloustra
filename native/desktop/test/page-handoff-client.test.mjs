import test from 'node:test';import assert from 'node:assert/strict';import {WebSocketServer} from 'ws';import {once} from 'node:events';import {PageClient,hostPageConnection} from '../page-handoff/client.mjs';
import {mkdtemp,writeFile,link,chmod,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {secureDirectory,windowsScript} from '../../../src/shared/private-files.mjs';
for(const kind of ['private','hard-link','shared-file','shared-directory'])test(`host page registration respects ${kind} filesystem access`,async()=>{
 const dir=await mkdtemp(join(tmpdir(),'page-registration-'));secureDirectory(dir);const file=join(dir,'config.json');
 try{
  await writeFile(file,JSON.stringify({endpoint:'ws://127.0.0.1:4327/api/native/desktop-browser',token:'a'.repeat(64)}),{mode:0o600});
  if(kind==='hard-link')await link(file,join(dir,'alias.json'));
  if(kind.startsWith('shared')){
   const target=kind==='shared-file'?file:dir;
   if(process.platform==='win32')windowsScript('$directory=[System.IO.Directory]::Exists($env:TEST_REGISTRATION);if($directory){$acl=[System.IO.Directory]::GetAccessControl($env:TEST_REGISTRATION,[System.Security.AccessControl.AccessControlSections]::Access)}else{$acl=[System.IO.File]::GetAccessControl($env:TEST_REGISTRATION,[System.Security.AccessControl.AccessControlSections]::Access)};$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$acl.AddAccessRule($rule);if($directory){[System.IO.Directory]::SetAccessControl($env:TEST_REGISTRATION,$acl)}else{[System.IO.File]::SetAccessControl($env:TEST_REGISTRATION,$acl)}',{env:{TEST_REGISTRATION:target}});
   else await chmod(target,kind==='shared-file'?0o644:0o755);
  }
  if(kind==='private')assert.deepEqual(await hostPageConnection(file),{url:'ws://127.0.0.1:4327/api/native/desktop-pages',headers:{Authorization:'Bearer '+'a'.repeat(64)}});
  else await assert.rejects(hostPageConnection(file),/授权不可用/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('coalesces metadata without delaying navigation and rejects pending work on disconnect',async()=>{const server=new WebSocketServer({port:0});await once(server,'listening');const messages=[];let peer;server.on('connection',ws=>{peer=ws;ws.on('message',raw=>{const message=JSON.parse(raw);messages.push(message);if(message.type==='hello')ws.send(JSON.stringify({type:'ready',epoch:'e'}));if(message.type==='request'&&message.action==='list')ws.send(JSON.stringify({type:'response',id:message.id,ok:true,value:{epoch:'e',version:1,pages:[]}}));});});let title='A';const endpoint={snapshot:()=>[{id:'a',title}],handle:async()=>({}),close(){}};const client=new PageClient({endpoint,clientId:'12345678-1234-4234-8234-123456789012',name:'Air',connection:async()=>({url:'ws://127.0.0.1:'+server.address().port,headers:{}})});try{await client.list();for(let i=0;i<100;i++){title='B'+i;client.changed();}await new Promise(r=>setTimeout(r,380));assert(messages.filter(m=>m.type==='publish').length<=2);assert.equal(messages.filter(m=>m.type==='publish').at(-1).pages[0].title,'B99');const pending=client.take('page');peer.terminate();await assert.rejects(pending,/中断|连接/);}finally{client.close();await new Promise(r=>server.close(r));}});
test('a reconnect with a new host epoch exposes retained prepared pages',async()=>{const server=new WebSocketServer({port:0});await once(server,'listening');let connection=0,peer,recovered=0;server.on('connection',ws=>{peer=ws;ws.on('message',raw=>{const m=JSON.parse(raw);if(m.type==='hello')ws.send(JSON.stringify({type:'ready',epoch:'epoch-'+(++connection)}));if(m.type==='request')ws.send(JSON.stringify({type:'response',id:m.id,ok:true,value:{pages:[]}}));});});const client=new PageClient({endpoint:{snapshot:()=>[],recoverPending:()=>recovered++,close(){}},connection:async()=>({url:'ws://127.0.0.1:'+server.address().port,headers:{}}),clientId:'12345678-1234-4234-8234-123456789012',name:'Air'});try{await client.list();peer.terminate();await new Promise(r=>setTimeout(r,20));assert(recovered>=1);clearTimeout(client.retry);await client.connect();await client.list();assert(recovered>=2);}finally{client.close();await new Promise(r=>server.close(r));}});

test('receiver probes a stale directory once, without retrying denials or forwarding a transfer',async()=>{
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(server,'listening');
 let connections=0;
 const actions=[];
 server.on('connection',ws=>{
  const number=++connections;
  ws.on('message',raw=>{
   const msg=JSON.parse(raw);
   if(msg.type==='hello')ws.send(JSON.stringify({type:'ready',epoch:'source'}));
   if(msg.type==='request'){
    actions.push(msg.action);
    if(number>1)ws.send(JSON.stringify({type:'response',id:msg.id,ok:false,error:'目录拒绝'}));
   }
  });
 });
 const client=new PageClient({clientId:'12345678-1234-4234-8234-123456789012',name:'Laptop',
  endpoint:{snapshot:()=>[],close(){}},connection:async()=>({url:'ws://127.0.0.1:'+server.address().port})});
 try{
  await client.ensureConnected('source');
  assert.equal(connections,2);
  assert.equal(client.ready,true);
  await assert.rejects(client.ensureConnected('source'),/目录拒绝/);
  assert.equal(connections,2);
  assert.deepEqual(actions,['list','list']);
 }finally{client.close();await new Promise(resolve=>server.close(resolve));}
});
