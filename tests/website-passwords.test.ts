import {callPasswordHost,selectPasswordTransport} from '../src/shared/website-password-transport';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {expect,it} from 'vitest';
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {privatePath,secureDirectory} from '../src/shared/private-files.mjs';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openWebsitePasswords,type PasswordTransport} from '../src/shared/web-password-crypto';
import {websiteOrigin,type WebPasswordStatus} from '../src/shared/web-passwords';
import {createFormOffer,openWebsiteFill,sealWebsiteFill} from '../src/shared/website-fill';
import {createApp,type AppOptions} from '../src/server/app';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {CodexAdapter} from '../src/server/adapters/codex';
import {Store} from '../src/server/store';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
const origin='https://login.example.test',phrase='example-only vault phrase',login={username:'owner@example.test',password:'synthetic-only website password'};
it.skipIf(process.platform!=='win32')('rejects an existing password directory readable by other Windows users',async()=>{
  const data=await mkdtemp(join(tmpdir(),'website-password-acl-'));
  try{
    secureDirectory(data);
    const root=join(data,'web-passwords');await mkdir(root);
    execFileSync('icacls.exe',[root,'/grant','*S-1-1-0:(RX)'],{windowsHide:true,stdio:'ignore'});
    expect(privatePath(root)).toBe(false);
    expect(()=>new BrainWebPasswords(data,binding.accountId,binding.brainId)).toThrow('权限');
  }finally{await rm(data,{recursive:true,force:true});}
});
it('reopens an encrypted owner vault on another device, with origin isolation and revision checks',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'website-passwords-'));let store=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const send:PasswordTransport=async op=>store.dispatch(op);
  const open=async(site=origin,key=phrase)=>openWebsitePasswords(binding,site,await send({action:'status'}) as WebPasswordStatus,key,send);
  try{
    const first=await open();await first.save(login,[]);
    store.close();store=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
    const second=await open(),rows=await second.list();expect(rows.map(row=>row.username)).toEqual([login.username]);
    expect(await second.read(rows[0])).toEqual(login);
    await expect(open(origin,'wrong passphrase')).rejects.toThrow('口令');
    const other=await open('https://other.example.test');expect(await other.list()).toEqual([]);await expect(other.read(rows[0])).rejects.toThrow();
    await second.save({...login,password:'changed synthetic password'},rows);
    await expect(first.save(login,rows)).rejects.toMatchObject({status:409});await expect(second.remove(rows[0])).rejects.toMatchObject({status:409});
    const file=join(dir,'web-passwords',binding.accountId,binding.brainId+'.sqlite'),raw=await readFile(file);
    for(const secret of [login.username,login.password,phrase,origin,'changed synthetic password'])expect(raw.includes(Buffer.from(secret))).toBe(false);
    expect(privatePath(file)).toBe(true);
    if(process.platform!=='win32')expect((await stat(file)).mode&0o777).toBe(0o600);
    await second.remove((await second.list())[0]);expect(await first.list()).toEqual([]);
    expect(()=>store.dispatch({action:'put',...login})).toThrow();
  }finally{store.close();await rm(dir,{recursive:true,force:true});}
},30000);
it('binds protected filling to a particular site, document, tab, lease, and one offer',async()=>{
  const scope={tabId:crypto.randomUUID(),documentId:crypto.randomUUID(),leaseId:crypto.randomUUID(),origin};
  const {offer,privateKey}=await createFormOffer();const sealed=await sealWebsiteFill(scope,offer,login);
  expect(sealed.action).toBe('fill');if(sealed.action!=='fill')throw Error();
  expect(JSON.stringify(sealed)).not.toContain(login.password);expect(await openWebsiteFill(privateKey,sealed)).toEqual(login);
  for(const key of ['origin','tabId','documentId','leaseId','ticket'] as const)
    await expect(openWebsiteFill(privateKey,{...sealed,[key]:key==='origin'?'https://different.test':crypto.randomUUID()})).rejects.toThrow();
  expect(websiteOrigin('https://name:password@example.test')).toBeNull();expect(websiteOrigin('http://example.test')).toBeNull();
});

it('shares a verified fallback route across suggestion panels only for the same reader and never replays a failure',async()=>{
 const route:{direct?:boolean}={},traffic:string[]=[];
 let upgraded=false;
 const panel=(session:{direct?:boolean})=>selectPasswordTransport(async op=>{
  traffic.push('gateway '+op.action);
  if(!upgraded)throw Object.assign(Error('missing'),{status:404});
  return {};
 },async op=>{
  traffic.push('host '+op.action);
  if(upgraded)throw Error('old route unavailable');
  return {};
 },session);
 const status={action:'status'} as const,list={action:'list',site:'a'.repeat(64)} as const;
 await panel(route)(status);
 const next=panel(route);
 await next(list);
 upgraded=true;
 await expect(next(list)).rejects.toThrow('old route unavailable');
 expect(traffic.splice(0)).toEqual(['gateway status','host status','host list','host list']);
 await panel({})(status);
 route.direct=false;
 await next(status);
 await next(list);
 expect(traffic).toEqual(['gateway status','gateway status','gateway list']);
});

it('uses an older gateway only after a status miss and pins the host, account, and session before sending a write',async()=>{
 const session=crypto.randomUUID(),site='https://vault.example.test/computers/'+binding.brainId+'/';
 const requests:string[]=[],proof={...binding,sessionId:session,csrfToken:'fixture'};
 let valid=true;
 const direct:PasswordTransport=op=>callPasswordHost(site,binding,session,op,async(url,init)=>{
  expect(url).toBe(site+'api/credentials/website-passwords');requests.push(init.method??'GET');
  return Response.json(init.method==='POST'?{saved:true}:{...proof,sessionId:valid?session:crypto.randomUUID()});
 });
 let attempted=0;const absent=Object.assign(Error('unavailable'),{status:404});
 const send=selectPasswordTransport(async()=>{attempted++;throw absent;},direct);
 await expect(send({action:'list',site:'a'.repeat(64)})).rejects.toBe(absent);expect(requests).toEqual([]);
 await send({action:'status'});expect(requests).toEqual(['GET','POST']);valid=false;
 await expect(send({action:'remove',site:'a'.repeat(64),id:'a'.repeat(64),revision:crypto.randomUUID()})).rejects.toThrow('登录设备');
 expect(requests).toEqual(['GET','POST','GET']);expect(attempted).toBe(2);
 expect(isAllowedPublicRequest('GET','/api/credentials/website-passwords')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/credentials/website-passwords')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/browser/chrome/website-fill')).toBe(true);
});

it('only reuses a negotiated proof for lists from this reader, origin, account, brain and session',async()=>{
 const site='https://vault.example.test/',session=crypto.randomUUID(),traffic:string[]=[];
 const list={action:'list',site:'a'.repeat(64)} as const,status={salt:'fixture-salt',check:null};
 const reader:NonNullable<Parameters<typeof callPasswordHost>[5]>={};
 let mode:'fast'|'legacy'|'fail'|'invalid'='fast';
 const call=(base=site,owner=binding,id=session,device=reader)=>callPasswordHost(base,owner,id,list,async(_url,init)=>{
   traffic.push(init.method??'GET');
   if(!init.method){
     expect(new Headers(init.headers).get('X-Cloustra-Password-Read')).toBe('1');
     const proof={...owner,sessionId:id,csrfToken:'fixture'};
     return Response.json(mode==='legacy'?proof:{...proof,listSession:true,status:mode==='invalid'?null:status});
   }
   const body=mode==='legacy'?{binding:owner,operation:list}:{binding:owner,operation:list,sessionId:id};
   expect(JSON.parse(String(init.body))).toEqual(body);
   return Response.json({}, {status:mode==='fail'?403:200});
 },device);
 await call();await call();
 expect(traffic.splice(0)).toEqual(['GET','POST','POST']);
 reader.hostProof!.expiresAt=0;
 await call();await call(site,binding,session,{});
 await call('https://other.example.test/');await call();
 await call(site,{...binding,accountId:crypto.randomUUID()});await call();
 await call(site,{...binding,brainId:crypto.randomUUID()});await call();
 await call(site,binding,crypto.randomUUID());await call();
 expect(traffic.splice(0)).toEqual(Array(10).fill(['GET','POST']).flat());
 mode='fail';
 await expect(call()).rejects.toThrow();
 expect(traffic.splice(0)).toEqual(['POST']);expect(reader.hostProof).toBeUndefined();
 mode='legacy';await call();await call();
 expect(traffic.splice(0)).toEqual(['GET','POST','GET','POST']);
 mode='invalid';await expect(call()).rejects.toThrow();
 expect(traffic).toEqual(['GET']);expect(reader.hostProof).toBeUndefined();
});

it('combines status with the opt-in host proof and checks every list against live CSRF, session and brain',async()=>{
 const root=privateTemp(join(tmpdir(),'website-password-host-')),store=new Store(join(root,'state.sqlite'));
 const site='https://vault.example.test',basePath='/computers/'+binding.brainId;
 await writeFile(join(root,'cloud-inbox.json'),JSON.stringify({origin:site,basePath,secret:'t'.repeat(43)}),{mode:0o600});
 const access=new PublicAccess({dataDir:root,origin:site,basePath});
 const user={accountId:binding.accountId,sessionId:crypto.randomUUID(),deviceName:'fixture'},grant=access.accountGrant(user);
 let checks=0,primary=true;
 const directory={identity:()=>null,registeredBrain:async()=>{checks++;return {...binding,hostId:primary?binding.brainId:crypto.randomUUID()};}};
 const app=createApp({store,publicAccess:access,roomInferenceDevice:directory as AppOptions['roomInferenceDevice'],
   adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'test-token',
   runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);
 try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const traffic:string[]=[],reader={},list={action:'list',site:'a'.repeat(64)} as const;
  const request=(_url:string,init:RequestInit)=>new Promise<Response>((resolve,reject)=>{
    traffic.push(init.method??'GET');
    const req=httpRequest({host:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/credentials/website-passwords',
      method:init.method,headers:{Host:new URL(site).host,Origin:site,Cookie:publicSessionCookie(grant.token).split(';')[0],...Object.fromEntries(new Headers(init.headers))}},
      res=>{let body='';res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve(new Response(body,{status:res.statusCode})));});
    req.on('error',reject);req.end(init.body);
  });
  const call:PasswordTransport=op=>callPasswordHost(site+basePath+'/',binding,user.sessionId,op,request,reader);
  const plain=await (await request('',{})).json();
  expect(plain).not.toHaveProperty('status');expect(plain).not.toHaveProperty('listSession');
  traffic.length=0;
  await call({action:'initialize',check:{iv:'a'.repeat(16),data:'abcd'}});
  expect(traffic.splice(0)).toEqual(['GET','POST']);
  checks=0;
  const status=await call({action:'status'});
  expect(status).toMatchObject({check:{data:'abcd'}});
  expect(await call(list)).toEqual({records:[],status});
  expect(await call(list)).toEqual({records:[],status});
  expect(traffic.splice(0)).toEqual(['GET','POST','POST']);expect(checks).toBe(3);
  await call({action:'initialize',check:{iv:'a'.repeat(16),data:'abcd'}});
  expect(traffic.splice(0)).toEqual(['GET','POST']);
  const post=(sessionId:string,csrf=grant.session.csrfToken,operation:unknown=list)=>request('',{method:'POST',
    headers:{'Content-Type':'application/json','X-Butler-Token':csrf},body:JSON.stringify({binding,operation,sessionId})});
  expect((await post(crypto.randomUUID())).status).toBe(403);
  expect((await post(user.sessionId,'incorrect')).status).toBe(403);
  expect((await post(user.sessionId,undefined,{action:'initialize',check:{iv:'a'.repeat(16),data:'abcd'}})).status).toBe(400);
  primary=false;traffic.length=0;
  await expect(call(list)).rejects.toThrow();expect(traffic.splice(0)).toEqual(['POST']);
  primary=true;access.revokeAccountGrant(user);
  await expect(call(list)).rejects.toThrow();expect(traffic).toEqual(['GET']);
 }finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await app.locals.closeBrainMessages();await app.locals.directManager.close();await closeTestApp(app);await app.locals.officeDocuments?.close();
  store.close();await rm(root,{recursive:true,force:true,maxRetries:5});
 }
},20000);

it('encrypts optional aliases, preserves old login boxes, and only fills the latest revision without the alias',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'website-alias-')),db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 const alias='work fixture alias';
 const send:PasswordTransport=async op=>{expect(JSON.stringify(op)).not.toContain(alias);return db.dispatch(op);};
 const open=async()=>openWebsitePasswords(binding,origin,await send({action:'status'}) as WebPasswordStatus,phrase,send);
 try{
  const first=await open();await first.save(login,[]);
  const [legacy]=await first.list();expect(legacy.alias).toBeUndefined();
  await first.rename(legacy,alias);
  const second=await open(),[named]=await second.list();
  expect(named.alias).toBe(alias);
  expect(await first.readCurrent(legacy)).toBeNull();
  await expect(first.rename(legacy,'old write')).rejects.toMatchObject({status:409});
  expect(await second.readCurrent(named)).toEqual(login);
  await expect(second.rename(named,'a'.repeat(49))).rejects.toThrow('48');
  await second.save({...login,password:'synthetic update'},[named]);
  const [updated]=await first.list();expect(updated.alias).toBe(alias);
  expect(await second.readCurrent(named)).toBeNull();
  await first.rename(updated,'');
  const [cleared]=await first.list();expect(cleared.alias).toBeUndefined();
  await first.remove(cleared);expect(await second.readCurrent(cleared)).toBeNull();
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
