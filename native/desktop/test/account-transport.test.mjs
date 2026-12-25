import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:https';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {accountFetch} from '../account-transport.mjs';
const execute=promisify(execFile);
async function certificate(root){
 const key=join(root,'key.pem'),cert=join(root,'cert.pem');
 await execute('openssl',['req','-x509','-newkey','rsa:2048','-keyout',key,'-out',cert,'-days','1','-nodes','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1']);
 return {cert,tls:{key:await readFile(key),cert:await readFile(cert)}};
}
test('login, refresh and the device directory use the account gateway when an inherited desktop proxy is stopped',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-account-transport-'));let server;
 try{
  const {cert,tls}=await certificate(root);
  const id='11111111-1111-4111-8111-111111111111',phone='22222222-2222-4222-8222-222222222222';
  const hostApi='/computers/'+id+'/api/',token='t'.repeat(43),calls=[];let origin,mode='ok';
  server=createServer(tls,(req,res)=>{
   calls.push({path:req.url,method:req.method,cookie:req.headers.cookie,hostGrant:req.headers['x-butler-token']});req.resume();
   if(mode==='redirect'){res.writeHead(302,{Location:origin+'/credentials-must-not-arrive'});res.end();return;}
   if(mode==='oversized'){res.end('x'.repeat(262145));return;}
   if(mode==='stall')return;
   res.setHeader('Content-Type','application/json');if(req.url==='/api/account/login')res.setHeader('Set-Cookie','__Host-cloustra-account='+token+'; Secure; HttpOnly');
   if(req.url===hostApi+'phone-devices')return res.end(JSON.stringify({phones:[{id:phone,name:'Android',online:true}],hostDisplayName:null,csrfToken:'fixture-host-grant'}));
   if(req.url===hostApi+'device-name')return res.end(JSON.stringify({name:'Desk'}));
   if(req.url===hostApi+'phone-devices/'+phone+'/name')return res.end(JSON.stringify({id:phone,name:'Pocket'}));
   res.end(JSON.stringify({account:{id,username:'fixture'},session:{id,expiresAt:Date.now()+60000},csrfToken:'c'.repeat(64),hosts:[{id,name:'Guo',online:true,url:origin+'/computers/'+id+'/'}]}));
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='https://127.0.0.1:'+server.address().port;
  const module=new URL('../accounts.mjs',import.meta.url).href;
  const devices=new URL('../account-phones.mjs',import.meta.url).href;
  const script=`import {AccountClient} from ${JSON.stringify(module)};
import {loadAccountDirectory,renameAccountDevice} from ${JSON.stringify(devices)};
const client=new AccountClient({origin:process.argv[1],profile:process.argv[2],safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s)}});
await client.login('login',{username:'fixture',password:'fixture-only'});await client.refresh();
const rows=await loadAccountDirectory(client),host=rows[0],phone=host?.phones[0];
const names=phone?[await renameAccountDevice(client,rows,phone,'Pocket'),await renameAccountDevice(client,rows,{hostId:host.hostId},'Desk')]:[];
console.log(JSON.stringify({status:client.status,online:client.snapshot().hosts[0].online,phone:phone?.name,names}));`;
  const {stdout}=await execute(process.execPath,['--input-type=module','-e',script,origin,join(root,'profile')],{timeout:8000,env:{...process.env,NODE_USE_ENV_PROXY:'1',NODE_EXTRA_CA_CERTS:cert,HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',ALL_PROXY:'http://127.0.0.1:9',http_proxy:'http://127.0.0.1:9',https_proxy:'http://127.0.0.1:9',NO_PROXY:'',no_proxy:''}});
  assert.deepEqual(JSON.parse(stdout),{status:'online',online:true,phone:'Android',names:['Pocket','Desk']});
  assert.deepEqual(calls.map(c=>[c.method,c.path]),[['POST','/api/account/login'],['GET','/api/account/session'],
   ['GET',hostApi+'phone-devices'],['POST',hostApi+'phone-devices/'+phone+'/name'],['POST',hostApi+'device-name']]);
  assert.equal(calls[0].cookie,undefined);assert.ok(calls.slice(1).every(c=>c.cookie==='__Host-cloustra-account='+token));
  assert.ok(calls.slice(3).every(c=>c.hostGrant==='fixture-host-grant'));
  for(const [method,path,originHeader] of [['POST',hostApi+'phone-devices',origin],['GET',hostApi+'device-name',origin],
    ['GET',hostApi+'other',origin],['GET',hostApi+'phone-devices','https://other.example']]){
   await assert.rejects(accountFetch(origin+path,{method,headers:{Origin:originHeader}}),/帐号请求地址无效/);
  }
  await assert.rejects(accountFetch(origin+'/api/account/session'),error=>['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code));
  const transport=new URL('../account-transport.mjs',import.meta.url).href;
  for(const [scenario,expected] of [['redirect','重定向'],['oversized','过大'],['stall','AbortError']]){
   mode=scenario;
   const timeout=scenario==='stall'?150:3000;
   const script=`import {accountFetch} from ${JSON.stringify(transport)};
try{await accountFetch(process.argv[1]+'/api/account/session',{headers:{Cookie:'fixture-only'},signal:AbortSignal.timeout(${timeout})});process.exitCode=1;}catch(e){console.log(e.name+':'+e.message);}`;
   const {stdout}=await execute(process.execPath,['--input-type=module','-e',script,origin],{timeout:5000,env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
   assert.match(stdout,new RegExp(expected));
  }
  assert.equal(calls.some(c=>c.path==='/credentials-must-not-arrive'),false);
 }finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(root,{recursive:true,force:true});}
});

test('the account vault can negotiate and submit model setup through the desktop HTTPS transport',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-model-transport-'));let server;
 try{
  const {cert,tls}=await certificate(root),calls=[];
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()},sessionId=crypto.randomUUID();
  const offer={ticket:crypto.randomUUID(),publicKey:Buffer.alloc(65,4).toString('base64')};
  const setup={configured:false,offer},proof={...binding,sessionId,csrfToken:'fixture-csrf',setup};
  const input={ticket:offer.ticket,publicKey:Buffer.alloc(65,5).toString('base64'),
   model:'deepseek-flash',box:{iv:'A'.repeat(16),data:'B'.repeat(48)}};
  server=createServer(tls,async(req,res)=>{
   let body='';for await(const chunk of req)body+=chunk;
   calls.push({method:req.method,path:req.url,origin:req.headers.origin,cookie:req.headers.cookie,
    account:req.headers['x-cloustra-account'],csrf:req.headers['x-butler-token'],body});
   res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify(req.method==='GET'?proof:{configured:true}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='https://127.0.0.1:'+server.address().port;
  const script=`import assert from 'node:assert/strict';
import {AccountClient} from ${JSON.stringify(new URL('../accounts.mjs',import.meta.url).href)};
import {workbenchKeyring} from ${JSON.stringify(new URL('../web-passwords.mjs',import.meta.url).href)};
const {origin,binding,sessionId,setup,input}=JSON.parse(process.argv[1]);
const client=new AccountClient({origin,profile:process.argv[2]});
client.token='fixture-only';
client.data={account:{id:binding.accountId,brainId:binding.brainId,username:'fixture'},
 session:{id:sessionId,expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]};
const event={sender:{isFocused:()=>true}},bridge=workbenchKeyring(client,e=>assert.equal(e,event));
const {handle}=await bridge(event,null);
const send=input=>bridge(event,handle,{action:'model-setup',input});
assert.deepEqual(await send(null),setup);
assert.deepEqual(await send(input),{configured:true});`;
  await execute(process.execPath,['--input-type=module','-e',script,JSON.stringify({origin,binding,sessionId,setup,input}),root],
   {timeout:8000,env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
  const route={path:'/computers/'+binding.brainId+'/api/credentials/model-setup',origin,cookie:'__Host-cloustra-account=fixture-only',account:'1'};
  assert.deepEqual(calls.map(call=>({...call,body:call.body&&JSON.parse(call.body)})),[
   {...route,method:'GET',csrf:undefined,body:''},
   {...route,method:'POST',csrf:proof.csrfToken,body:{binding,sessionId,input}}]);
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(root,{recursive:true,force:true});}
});

test('only model management POST can retrieve a larger, still bounded assignment list',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-model-targets-'));let server;
 try{
  const {cert,tls}=await certificate(root);
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()},sessionId=crypto.randomUUID();
  const offer={ticket:crypto.randomUUID(),publicKey:Buffer.alloc(65,4).toString('base64')};
  const setup={configured:true,management:{generation:crypto.randomUUID(),offer}};
  const proof={...binding,sessionId,csrfToken:'fixture-csrf',setup};
  const sessions=Array.from({length:2000},(_,i)=>({id:crypto.randomUUID(),name:'A'.repeat(100)+i,projectId:binding.brainId}));
  const payload=JSON.stringify({configured:true,managed:{kind:'targets',targets:{projects:[],sessions}}});
  assert.ok(payload.length>256*1024);
  server=createServer(tls,(req,res)=>{
   req.resume();
   res.setHeader('Content-Type','application/json');
   if(req.headers['x-size']==='large')return res.end('x'.repeat(2*1024*1024+1));
   res.end(req.method==='GET'&&!req.headers['x-size']?JSON.stringify(proof):payload);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='https://127.0.0.1:'+server.address().port;
  const script=`import assert from 'node:assert/strict';
import {accountFetch} from ${JSON.stringify(new URL('../account-transport.mjs',import.meta.url).href)};
import {createModelSetupTransport} from ${JSON.stringify(new URL('../generated/owned-browser.mjs',import.meta.url).href)};
const {origin,binding,sessionId}=JSON.parse(process.argv[1]);
const base=origin+'/computers/'+binding.brainId+'/';
const send=createModelSetupTransport(base,binding,sessionId,(url,init)=>accountFetch(url,{...init,headers:{...init.headers,Origin:origin}}));
const {management:{offer}}=await send(null);
const reply=await send({...offer,intent:'manage',box:{iv:'A'.repeat(16),data:'B'.repeat(48)},
 owner:{publicKey:Buffer.alloc(91,1).toString('base64'),signature:Buffer.alloc(64,2).toString('base64')}});
assert.equal(reply.managed.targets.sessions.length,2000);
const model=base+'api/credentials/model-setup';
const headers={Origin:origin,'X-Size':'normal'},manage={...headers,'X-Cloustra-Model-Manage':'1'};
await assert.rejects(accountFetch(model,{headers:manage}),/过大/);
await assert.rejects(accountFetch(model,{method:'POST',headers}),/过大/);
await assert.rejects(accountFetch(base+'api/credentials/website-passwords',{method:'POST',headers:manage}),/过大/);
await assert.rejects(accountFetch(model,{method:'POST',headers:{...manage,'X-Size':'large'}}),/过大/);`;
  await execute(process.execPath,['--input-type=module','-e',script,JSON.stringify({origin,binding,sessionId})],
   {timeout:8000,env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
 }finally{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}await rm(root,{recursive:true,force:true});}
});

test('model setup admits only the precise host route, matching origin and GET or POST',async()=>{
 const origin='https://hub.example.test',path='/computers/'+crypto.randomUUID()+'/api/credentials/model-setup';
 // Stop before opening a socket even if the allowlist unexpectedly accepts a URL.
 const signal=AbortSignal.abort();
 for(const [method,url,source] of [
  ['PUT',origin+path,origin],['DELETE',origin+path,origin],['GET',origin+path,null],
  ['POST',origin+path,'https://other.example.test'],['GET',origin+path+'/other',origin],
  ['GET',origin+path+'?extra=1',origin],['POST',origin+path+'#fragment',origin],
  ['POST',origin+path.replace('model-setup','control'),origin],['GET',origin+path.replace(/computers\/[^/]+/,'computers/invalid'),origin],
  ['GET','http://hub.example.test'+path,'http://hub.example.test'],
 ]){
  await assert.rejects(accountFetch(url,{method,headers:source?{Origin:source}:{},signal}),/帐号请求地址无效/);
 }
});

test('password requests reuse TLS only within the same origin and never replay an interrupted save',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-password-transport-')),servers=[],calls=[];
 try{
  const {cert,tls}=await certificate(root);
  async function listen(){
   const server=createServer(tls,async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const action=body?JSON.parse(body).operation.action:req.method;
    calls.push({socket:req.socket,action,cookie:req.headers.cookie});
    if(action==='put'){req.socket.destroy();return;}
    res.end('{}');
   });
   servers.push(server);
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   return 'https://127.0.0.1:'+server.address().port;
  }
  const first=await listen(),second=await listen();
  const transport=new URL('../account-transport.mjs',import.meta.url).href;
  const script=`import {accountFetch} from ${JSON.stringify(transport)};
import assert from 'node:assert/strict';
const [first,second]=process.argv.slice(1),gateway='/api/account/website-passwords';
const host='/computers/11111111-1111-4111-8111-111111111111/api/credentials/website-passwords';
const post=(origin,action)=>accountFetch(origin+gateway,{method:'POST',headers:{Origin:origin,Cookie:'fixture-'+action},body:JSON.stringify({operation:{action}})});
await post(first,'status');
await post(first,'list');
await post(second,'status');
await accountFetch(first+host,{headers:{Origin:first}});
await accountFetch(first+'/api/account/session');
await assert.rejects(post(first,'put'),{code:'ECONNRESET'});
await post(first,'list');`;
  await execute(process.execPath,['--input-type=module','-e',script,first,second],{
   timeout:8000,env:{...process.env,NODE_EXTRA_CA_CERTS:cert,NODE_USE_ENV_PROXY:'1',HTTPS_PROXY:'http://127.0.0.1:9',NO_PROXY:''}});
  assert.deepEqual(calls.map(c=>c.action),['status','list','status','GET','GET','put','list']);
  assert.deepEqual(calls.map(c=>c.cookie),['fixture-status','fixture-list','fixture-status',undefined,undefined,'fixture-put','fixture-list']);
  const sockets=calls.map(c=>c.socket);
  for(const i of [1,3,5])assert.equal(sockets[i],sockets[0]);
  assert.equal(new Set(sockets).size,4);
 }finally{
  for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await rm(root,{recursive:true,force:true});
 }
});
