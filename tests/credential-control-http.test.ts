import {it,expect} from 'vitest';import {generateKeyPairSync,createHash,sign,publicEncrypt,constants} from 'node:crypto';
import {controlHttpFixture,jsonRequest} from './helpers/credential-control-fixture';import {challengeMessage,type ControlAction} from '../src/shared/credential-control';import {isAllowedPublicRequest} from '../src/server/public-policy';import {classifyRemoteRoute} from '../src/shared/remote/registry';
it('allows only explicitly classified paired control routes and preserves local-only legacy management',()=>{
 for(const action of ['enroll','challenge','mutate']){expect(isAllowedPublicRequest('POST','/api/credentials/control/'+action)).toBe(true);expect(classifyRemoteRoute('POST','/api/credentials/control/'+action)).toBe('control');}
 expect(isAllowedPublicRequest('POST','/api/credentials/control/approve-local')).toBe(false);for(const action of ['read','export','password','ssh','save'])expect(isAllowedPublicRequest('POST','/api/credentials/'+action)).toBe(false);
});
it('runs phone provisioning and laptop delegation through actual public authentication, CSRF, role and session gates',async()=>{
 const f=await controlHttpFixture();try{
 const phone=f.terminal('Phone'),laptop=f.terminal('Laptop'),other=f.terminal('Untrusted');
 const path='/api/credentials/control';
 expect((await jsonRequest(f.remoteBase+path,'GET',{Host:'fixture.invalid',Origin:'https://fixture.invalid'})).status).toBe(401);
 expect((await jsonRequest(f.remoteBase+path+'/enroll','POST',{...phone.headers,'X-Butler-Token':'wrong'},{})).status).toBe(403);
 const enroll=async(t:typeof phone,role:'manager'|'executor')=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),r=await jsonRequest(f.remoteBase+path+'/enroll','POST',t.headers,{name:role,role,publicKey:pair.publicKey.export({format:'pem',type:'spki'}).toString()});expect(r.status).toBe(200);return {...t,pair,deviceId:r.value.id};};
 const a=await enroll(phone,'manager'),b=await enroll(laptop,'executor');
 expect((await jsonRequest(f.remoteBase+path+'/approve-local','POST',phone.headers,{deviceId:a.deviceId})).status).toBe(403);
 for(const t of [a,b])expect((await jsonRequest(f.localBase+path+'/approve-local','POST',f.localHeaders,{deviceId:t.deviceId})).status).toBe(200);
 const call=async(t:typeof a,action:ControlAction,body:unknown)=>{const nonce=await jsonRequest(f.remoteBase+path+'/challenge','POST',t.headers,{deviceId:t.deviceId,action,digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')});expect(nonce.status).toBe(200);const signature=sign('sha256',Buffer.from(challengeMessage(nonce.value)),{key:t.pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');return jsonRequest(f.remoteBase+path+'/mutate','POST',t.headers,{action,body,proof:{challenge:nonce.value,signature}});};
 const c=await call(a,'provision-challenge',{kind:'api',provider:'github',resource:'fixture/repository',name:'Fixture API',purpose:'Tests',agentEnabled:true,projectIds:[f.project.id]});expect(c.status).toBe(200);
 const ciphertext=publicEncrypt({key:c.value.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('synthetic-http-control-secret')).toString('base64');const saved=await call(a,'provision-save',{challengeId:c.value.id,ciphertext});expect(saved.status).toBe(200);expect(f.records.get(saved.value.id).password).toBe('synthetic-http-control-secret');
 const request={credentialId:saved.value.id,projectId:f.project.id,sessionId:f.session.id,operation:{kind:'api',operation:'github-issues'}};
 const proposed=await call(b,'request',request);expect(proposed.status).toBe(200);const requestId=proposed.value.requestId;
 expect((await call(b,'decide',{requestId,decision:'once'})).status).toBe(403);expect((await call(a,'decide',{requestId,decision:'once'})).status).toBe(200);
 const executed=await call(b,'execute',{requestId,request});expect(executed.status).toBe(200);expect(executed.value).toMatchObject({ok:true,status:200});expect(JSON.stringify(executed.value)).not.toContain('synthetic-http-control-secret');expect(f.calls()).toBe(1);expect((await call(b,'execute',{requestId,request})).status).toBe(403);
 const foreign=await jsonRequest(f.remoteBase+path+'?deviceId='+a.deviceId,'GET',other.headers);expect(foreign.value.devices).toEqual([]);expect(foreign.value.requests).toEqual([]);
 f.access.revokeAccountGrant(phone.grant);expect((await jsonRequest(f.remoteBase+path,'GET',phone.headers)).status).toBe(401);
 }finally{await f.close();}
},20000);

it('blocks other accounts and keeps a secondary host from serving its old vault or issuing new challenges',async()=>{
 const f=await controlHttpFixture();
 try{
  const path='/api/credentials',owner=f.terminal('Primary'),other=f.terminal('Other',crypto.randomUUID());
  const catalog=await jsonRequest(f.remoteBase+path+'/control','GET',owner.headers);
  expect(catalog.status).toBe(200);
  expect(catalog.value).toMatchObject({keeperVerified:true,keeperDigest:createHash('sha256').update(JSON.stringify([f.binding.accountId,f.binding.brainId])).digest('hex')});
  expect(JSON.stringify(catalog.value)).not.toContain(f.binding.accountId);
  for(const suffix of ['','/control'])expect((await jsonRequest(f.remoteBase+path+suffix,'GET',other.headers)).status).toBe(403);
  f.setPrimary(false);
  for(const suffix of ['','/control']){
   const reply=await jsonRequest(f.localBase+path+suffix);
   expect(reply.status).toBe(403);
   expect(reply.value.error).toContain('主机');
   expect(reply.value).not.toHaveProperty('records');
  }
  for(const suffix of ['/challenge','/save','/remove','/agent','/control/enroll','/control/challenge','/control/approve-local']){
   const reply=await jsonRequest(f.localBase+path+suffix,'POST',f.localHeaders,{id:crypto.randomUUID()});
   expect(reply.status).toBe(403);
  }
  expect(f.records.size).toBe(0);
  expect(f.calls()).toBe(0);
 }finally{await f.close();}
},20000);

it('requires local confirmation of the current keeper before exposing a historical vault and resets old trust',async()=>{
 const f=await controlHttpFixture(false);
 try{
  const path='/api/credentials',url=f.localBase+path,phone=f.terminal('Phone');
  const id=crypto.randomUUID();
  f.records.set(id,{id,kind:'ssh',name:'Historic',purpose:'Test',host:'fixture.invalid',port:22,account:'test',
   agentEnabled:true,updatedAt:new Date().toISOString(),password:'historical-fixture-secret'});
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const old=f.vault.control.enroll('previous',{name:'Old manager',role:'manager',
   publicKey:pair.publicKey.export({format:'pem',type:'spki'}).toString()});
  f.vault.control.approveLocal('local',true,{deviceId:old.id});
  for(const suffix of ['','/control']){
   const remote=await jsonRequest(f.remoteBase+path+suffix,'GET',phone.headers);
   expect(remote.status).toBe(403);
   expect(remote.value).not.toHaveProperty('keeperDigest');
   expect(remote.value).not.toHaveProperty('records');
  }
  await expect(f.vault.call('butler_credentials_list',{})).rejects.toThrow(/接管/);
  await expect(f.vault.call('butler_ssh_run',{credentialId:id,command:'test'})).rejects.toThrow(/接管/);
  expect(f.vault.control.keeperDigest).toBeNull();
  const response=await jsonRequest(url);
  const keeperDigest=createHash('sha256').update(JSON.stringify([f.binding.accountId,f.binding.brainId])).digest('hex');
  expect(response.status).toBe(409);
  expect(response.value).toEqual({code:'KEEPER_CLAIM_REQUIRED',keeperDigest,error:expect.stringContaining('接管')});
  const claim=(value=keeperDigest)=>jsonRequest(url+'/claim','POST',f.localHeaders,{keeperDigest:value});
  expect((await jsonRequest(f.remoteBase+path+'/claim','POST',phone.headers,{keeperDigest})).status).toBe(403);
  expect((await claim('0'.repeat(64))).status).toBe(409);
  f.setPrimary(false);
  expect((await claim()).status).toBe(403);
  f.setPrimary(true);
  expect(f.vault.control.keeperDigest).toBeNull();
  const concurrent=await Promise.all([claim(),claim()]);
  expect(concurrent.map(r=>r.status).sort()).toEqual([200,409]);
  expect(concurrent.find(r=>r.status===200)?.value).toEqual({claimed:true});
  const catalog=await jsonRequest(url);
  expect(catalog.status).toBe(200);
  expect(catalog.value.records).toMatchObject([{id,delegationOnly:true}]);
  expect(JSON.stringify(catalog.value)).not.toContain('historical-fixture-secret');
  expect(f.records.get(id)).not.toHaveProperty('delegationOnly');
  expect(f.vault.control.catalog('local',true).devices).toMatchObject([{id:old.id,status:'pending',fingerprint:old.fingerprint}]);
  await expect(f.vault.call('butler_ssh_run',{credentialId:id,command:'test'})).rejects.toThrow(/审批/);
  expect(f.calls()).toBe(0);
 }finally{await f.close();}
},process.platform==='win32'?90000:20000);
