import {it,expect} from 'vitest';
import {generateKeyPairSync,sign,createHash,publicEncrypt,constants,verify} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {CredentialVaultService} from '../src/server/credential-vault/service';
import {challengeMessage,type ControlAction} from '../src/shared/credential-control';
const projectId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222';
function fixture(requireKeeper=async()=>JSON.stringify(['fixture','brain'])){
 const root=mkdtempSync(join(tmpdir(),'credential-control-')),records=new Map<string,any>();let now=Date.now(),uses=0;
 const native={list:async()=>[...records.values()].map(({password,...r})=>r),put:async(r:any)=>{records.set(r.id,r);},remove:async(id:string)=>{records.delete(id);},setEnabled:async(id:string,agentEnabled:boolean)=>{records.get(id).agentEnabled=agentEnabled;},ssh:async(_id:string,_command:string)=>{uses++;return {ok:true,exitCode:0,stdout:'fixture result',stderr:'',truncated:false,uncertain:false};},api:async()=>{uses++;return {ok:true,status:200,body:'[]'};}};
 const vault=new CredentialVaultService({requireKeeper,native,dataDir:root,hostScreen:{status:async()=>({quickUnlockConfigured:false,accessibility:true})} as any,now:()=>now});
 const control=vault.control;
 control.claimKeeper(createHash('sha256').update(JSON.stringify(['fixture','brain'])).digest('hex'));
 control.validateScope=(p,s)=>p===projectId&&s===sessionId;
 const terminal=(principal:string,role:'manager'|'executor'='manager')=>{const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),d=control.enroll(principal,{name:principal,role,publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString()});return {principal,pair,d};};
 const approve=(t:ReturnType<typeof terminal>)=>control.approveLocal('local',true,{deviceId:t.d.id});
 const proof=(t:ReturnType<typeof terminal>,action:ControlAction,body:unknown)=>{const c=control.challenge(t.principal,{deviceId:t.d.id,action,digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')});return {challenge:c,signature:sign('sha256',Buffer.from(challengeMessage(c)),{key:t.pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')};};
 const call=async(t:ReturnType<typeof terminal>,action:ControlAction,body:unknown)=>control.mutate(t.principal,action,body,proof(t,action,body));
 const save=async(t:ReturnType<typeof terminal>,extra:any={})=>{const metadata=JSON.parse(JSON.stringify({kind:'api',provider:'github',resource:'fixture/repository',name:'Fixture',purpose:'Tests',agentEnabled:true,...extra}));const c:any=await call(t,'provision-challenge',metadata);const expected={hostId:c.hostId,id:c.id,expiresAt:c.expiresAt,publicKey:c.publicKey};expect(verify('sha256',Buffer.from(JSON.stringify(expected)),{key:control.catalog('local',true).hostPublicKey,dsaEncoding:'ieee-p1363'},Buffer.from(c.signature,'base64'))).toBe(true);const ciphertext=publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('synthetic-control-api-secret')).toString('base64');return await call(t,'provision-save',{challengeId:c.id,ciphertext}) as {id:string};};
 const request=async(t:ReturnType<typeof terminal>,id:string,extra:any={})=>{const value={credentialId:id,projectId,sessionId,operation:{kind:'api',operation:'github-issues'},...extra};const r=await call(t,'request',value) as {requestId:string};return {requestId:r.requestId,request:value};};
 return {root,vault,control,native,records,terminal,approve,proof,call,save,request,uses:()=>uses,advance:(ms:number)=>now+=ms,close:()=>{vault.close();rmSync(root,{recursive:true,force:true});}};
}
it('requires an approved terminal and binds management proofs to the owner, payload, action and a single challenge',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('other');expect(()=>f.control.challenge(a.principal,{deviceId:a.d.id,action:'remove',digest:'a'.repeat(64)})).toThrow();expect(()=>f.control.approveLocal(a.principal,false,{deviceId:a.d.id})).toThrow();f.approve(a);f.approve(b);
 const body={id:'33333333-3333-4333-8333-333333333333'},proof=f.proof(a,'remove',body);
 await expect(f.control.mutate(b.principal,'remove',body,proof)).rejects.toThrow();await expect(f.control.mutate(a.principal,'remove',body,proof)).rejects.toThrow();
 const altered=f.proof(a,'remove',body);await expect(f.control.mutate(a.principal,'agent',{...body,agentEnabled:true},altered)).rejects.toThrow();
 const c=f.proof(a,'remove',body);f.advance(60001);await expect(f.control.mutate(a.principal,'remove',body,c)).rejects.toThrow();
 const invalid=f.proof(a,'remove',body);invalid.signature=sign('sha256',Buffer.from(challengeMessage(invalid.challenge)),{key:b.pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');await expect(f.control.mutate(a.principal,'remove',body,invalid)).rejects.toThrow();
 }finally{f.close();}
});
it('provisions end to end and never persists the API token in the control store or returns it in inventories',async()=>{
 const f=fixture();try{const a=f.terminal('phone');f.approve(a);const {id}=await f.save(a);expect(f.records.get(id).password).toBe('synthetic-control-api-secret');expect(JSON.stringify(await f.vault.list())).not.toContain('synthetic-control-api-secret');expect(JSON.stringify(f.control.catalog(a.principal,false,a.d.id))).not.toContain('synthetic-control-api-secret');expect(readFileSync(join(f.root,'credential-control.sqlite')).includes(Buffer.from('synthetic-control-api-secret'))).toBe(false);
 }finally{f.close();}
});
it('separates executor rights from management, binds execution to exact device/project/session/operation, and consumes a one-use grant',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('laptop','executor'),c=f.terminal('other','executor');[a,b,c].forEach(f.approve);const {id}=await f.save(a);const r=await f.request(b,id);
 await expect(f.call(b,'decide',{requestId:r.requestId,decision:'once'})).rejects.toThrow();await expect(f.call(b,'provision-challenge',{})).rejects.toThrow();await expect(f.call(b,'execute',r)).rejects.toThrow();
 await f.call(a,'decide',{requestId:r.requestId,decision:'once'});await expect(f.call(c,'execute',r)).rejects.toThrow();
 for(const request of [{...r.request,projectId:sessionId},{...r.request,sessionId:projectId},{...r.request,operation:{kind:'api',operation:'deepseek-models'}}])await expect(f.call(b,'execute',{...r,request})).rejects.toThrow();
 expect(await f.call(b,'execute',r)).toMatchObject({ok:true,status:200,body:'[]'});expect(f.uses()).toBe(1);await expect(f.call(b,'execute',r)).rejects.toThrow();expect(f.control.catalog(b.principal,false,b.d.id).devices).toEqual([]);
 }finally{f.close();}
});
it('denies mismatched project bindings, archived sessions and connector operations before requesting approval',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('laptop','executor');[a,b].forEach(f.approve);const {id}=await f.save(a,{projectIds:[sessionId]});await expect(f.request(b,id)).rejects.toThrow();const unrestricted=await f.save(a);await expect(f.request(b,unrestricted.id,{sessionId:projectId})).rejects.toThrow();await expect(f.request(b,unrestricted.id,{operation:{kind:'api',operation:'deepseek-models'}})).rejects.toThrow();
 }finally{f.close();}
});
it('expires and revokes grants and invalidates them on credential replacement or terminal revocation',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('laptop','executor');[a,b].forEach(f.approve);const {id}=await f.save(a);
 const grant=async()=>{const r=await f.request(b,id);await f.call(a,'decide',{requestId:r.requestId,decision:'session',minutes:1});return r;};
 const expired=await grant();f.advance(60001);await expect(f.call(b,'execute',expired)).rejects.toThrow();const revoked=await grant();await f.call(a,'revoke',{requestId:revoked.requestId});await expect(f.call(b,'execute',revoked)).rejects.toThrow();
 const replaced=await grant();await f.save(a,{id});await expect(f.call(b,'execute',replaced)).rejects.toThrow();
 const deviceRevoked=await grant();await f.call(a,'revoke-device',{deviceId:b.d.id});await expect(f.call(b,'execute',deviceRevoked)).rejects.toThrow();expect(f.uses()).toBe(0);
 }finally{f.close();}
});
it('rejects concurrent reuse and in-flight authorization changes without starting another upstream call',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('laptop','executor');[a,b].forEach(f.approve);const {id}=await f.save(a);const r=await f.request(b,id);await f.call(a,'decide',{requestId:r.requestId,decision:'once'});const outcomes=await Promise.allSettled([f.call(b,'execute',r),f.call(b,'execute',r)]);expect(outcomes.filter(v=>v.status==='fulfilled')).toHaveLength(1);expect(f.uses()).toBe(1);
 const next=await f.request(b,id);await f.call(a,'decide',{requestId:next.requestId,decision:'session',minutes:1});f.advance(5001);const original=f.native.list;let release!:()=>void;f.native.list=async()=>{await new Promise<void>(r=>release=r);return original();};const pending=f.call(b,'execute',next);await Promise.resolve();await f.call(a,'revoke',{requestId:next.requestId});release();await expect(pending).rejects.toThrow();expect(f.uses()).toBe(1);
 }finally{f.close();}
});
it('persists terminal trust and the host identity but drops pending requests and grants across restarts',async()=>{
 const f=fixture();let reopened:CredentialVaultService|undefined;try{const a=f.terminal('phone'),b=f.terminal('laptop','executor');[a,b].forEach(f.approve);const {id}=await f.save(a);const r=await f.request(b,id);await f.call(a,'decide',{requestId:r.requestId,decision:'session'});const before=f.control.catalog(a.principal,false,a.d.id);f.vault.close();reopened=new CredentialVaultService({requireKeeper:async()=>JSON.stringify(['fixture','brain']),native:f.native,dataDir:f.root,hostScreen:{} as any});const after=reopened.control.catalog(a.principal,false,a.d.id);expect(after.hostId).toBe(before.hostId);expect(after.hostPublicKey).toBe(before.hostPublicKey);expect(after.device?.status).toBe('trusted');expect(after.requests).toEqual([]);
 }finally{reopened?.close();rmSync(f.root,{recursive:true,force:true});}
});
it('keeps newly managed SSH credentials out of the legacy unscoped MCP and preserves delegation mode on replacement',async()=>{
 const f=fixture();try{const a=f.terminal('phone');f.approve(a);const {id}=await f.save(a,{kind:'ssh',provider:undefined,resource:undefined,host:'example.invalid',port:22,account:'fixture'});expect(f.records.get(id).delegationOnly).toBe(true);expect((await f.vault.call('butler_credentials_list',{}) as any).records[0].action).toBe('butler_credential_request');await expect(f.vault.call('butler_ssh_run',{credentialId:id,command:'whoami'})).rejects.toThrow();
 const c=await f.vault.challenge('local',{id,kind:'ssh',name:'Replaced',purpose:'Test',host:'example.invalid',port:22,account:'fixture',agentEnabled:true});await f.vault.save('local',{challengeId:c.id,ciphertext:publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('new-synthetic-secret')).toString('base64')});expect(f.records.get(id).delegationOnly).toBe(true);
 }finally{f.close();}
});
it('connects real Agent tools to the same approval path without accepting a device or project from model arguments',async()=>{
 const f=fixture();try{const manager=f.terminal('phone');f.approve(manager);f.control.resolveProject=s=>s===sessionId?projectId:null;const {id}=await f.save(manager);const args={credentialId:id,sessionId,operation:{kind:'api',operation:'github-issues'}};
 const pending:any=await f.vault.call('butler_credential_request',args);expect(pending.state).toBe('terminal-pending');expect(f.control.catalog('local',true).devices.find(d=>d.id===pending.deviceId)?.role).toBe('executor');f.control.approveLocal('local',true,{deviceId:pending.deviceId});
 await expect(f.vault.call('butler_credential_request',{...args,projectId,deviceId:manager.d.id})).rejects.toThrow();const proposed:any=await f.vault.call('butler_credential_request',args);await expect(f.vault.call('butler_credential_execute',{requestId:proposed.requestId,sessionId})).rejects.toThrow();await f.call(manager,'decide',{requestId:proposed.requestId,decision:'once'});expect(await f.vault.call('butler_credential_execute',{requestId:proposed.requestId,sessionId})).toMatchObject({ok:true});await expect(f.vault.call('butler_credential_execute',{requestId:proposed.requestId,sessionId})).rejects.toThrow();expect(f.uses()).toBe(1);
 }finally{f.close();}
});
it('invalidates grants and stale save challenges before a write and rejects requests and concurrent edits while storage is changing',async()=>{
 const f=fixture();try{const a=f.terminal('phone'),b=f.terminal('laptop','executor');[a,b].forEach(f.approve);const {id}=await f.save(a);const r=await f.request(b,id);await f.call(a,'decide',{requestId:r.requestId,decision:'session'});
 const metadata={id,kind:'api',provider:'github',resource:'fixture/repository',name:'Replaced',purpose:'Tests',agentEnabled:true};const stale=await f.vault.challenge('local',metadata);const ciphertext=publicEncrypt({key:stale.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('stale-synthetic-value')).toString('base64');
 const original=f.native.put;let release!:()=>void,entered!:()=>void;const start=new Promise<void>(r=>entered=r);f.native.put=async v=>{entered();await new Promise<void>(r=>release=r);await original(v);};const saving=f.save(a,{id});await start;
 await expect(f.call(b,'execute',r)).rejects.toThrow();await expect(f.request(b,id)).rejects.toThrow();await expect(f.vault.setEnabled({id,agentEnabled:false})).rejects.toThrow();await expect(f.vault.save('local',{challengeId:stale.id,ciphertext})).rejects.toThrow();release();await saving;expect(f.uses()).toBe(0);
 }finally{f.close();}
});
it('persists a host pause, invalidates approvals and requires a new grant after resuming',async()=>{
 const f=fixture();
 try{
  const admin=f.terminal('admin'),worker=f.terminal('worker','executor');
  f.approve(admin);f.approve(worker);
  const {id}=await f.save(admin),req=await f.request(worker,id);
  await f.call(admin,'decide',{requestId:req.requestId,decision:'once'});
  const signed=f.proof(worker,'execute',req);
  expect(()=>f.control.pauseLocal(false,{paused:true})).toThrow();
  await expect(f.call(worker,'pause',{paused:true})).rejects.toThrow();
  await f.call(admin,'pause',{paused:true});
  expect(f.control.catalog('local',true).paused).toBe(true);
  await expect(f.vault.call('butler_host_unlock',{})).rejects.toThrow(/暂停/);
  await expect(f.request(worker,id)).rejects.toThrow(/暂停/);
  const reopened=new CredentialVaultService({requireKeeper:async()=>JSON.stringify(['fixture','brain']),native:f.native,dataDir:f.root,hostScreen:{} as any});
  try{expect(reopened.control.paused).toBe(true);}finally{reopened.close();}
  f.control.pauseLocal(true,{paused:false});
  await expect(f.control.mutate(worker.principal,'execute',req,signed)).rejects.toThrow();
  await expect(f.call(worker,'execute',req)).rejects.toThrow();
  expect(f.uses()).toBe(0);
  expect((await f.request(worker,id)).requestId).not.toBe(req.requestId);
  expect(f.control.catalog('local',true).audit.map(v=>v.action)).toEqual(expect.arrayContaining(['pause','resume']));
 }finally{f.close();}
});

it('invalidates approvals, signed challenges and in-flight secret provisioning when a computer stops being the head',async()=>{
 let primary=true;
 const f=fixture(async()=>{
  if(!primary)throw Object.assign(Error('secondary'),{status:403});
  return JSON.stringify(['fixture','brain']);
 });
 try{
  const manager=f.terminal('manager'),executor=f.terminal('executor','executor');
  f.approve(manager);f.approve(executor);
  const {id}=await f.save(manager);
  const pending=await f.request(executor,id);
  await f.call(manager,'decide',{requestId:pending.requestId,decision:'session'});
  const proof=f.proof(executor,'execute',pending);
  const metadata={kind:'api',provider:'github',resource:'example/project',name:'Fixture',purpose:'test',agentEnabled:true};
  const challenge=await f.vault.challenge('local',metadata);
  const save={challengeId:challenge.id,ciphertext:publicEncrypt({key:challenge.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('fixture')).toString('base64')};
  const original=f.native.list;
  f.native.list=async()=>{primary=false;return original();};
  await expect(f.call(executor,'execute',pending)).rejects.toThrow(/主机/);
  f.native.list=original;
  await expect(f.vault.save('local',save)).rejects.toThrow(/主机/);
  await expect(f.call(manager,'provision-challenge',metadata)).rejects.toThrow(/主机/);
  await expect(f.vault.call('butler_credential_request',{})).rejects.toThrow(/主机/);
  expect(f.records.size).toBe(1);
  expect(f.uses()).toBe(0);
  primary=true;
  await expect(f.control.mutate(executor.principal,'execute',pending,proof)).rejects.toThrow();
  await expect(f.vault.save('local',save)).rejects.toThrow(/过期/);
  await expect(f.call(executor,'execute',pending)).rejects.toThrow(/授权已失效/);
  expect(f.uses()).toBe(0);
  expect(f.control.catalog(manager.principal,false,manager.d.id).device?.status).toBe('trusted');
  expect((await f.request(executor,id)).requestId).not.toBe(pending.requestId);
 }finally{f.close();}
});

it('does not let a different head or a new account take over the previous keeper after restart',async()=>{
 const f=fixture();
 try{
  const manager=f.terminal('manager');f.approve(manager);
  await f.save(manager);
  const fingerprint=f.control.catalog('local',true).hostFingerprint;
  f.vault.close();
  for(const principal of [['other','brain'],['fixture','other'],['fixture','brain']]){
   const reopened=new CredentialVaultService({native:f.native,dataDir:f.root,hostScreen:{status:async()=>({accessibility:false})} as any,requireKeeper:async()=>JSON.stringify(principal)});
   try{
    if(principal.includes('other'))await expect(reopened.list()).rejects.toThrow(/原账号和主机/);
    else{
     expect((await reopened.list()).records).toHaveLength(1);
     expect(reopened.control.catalog('local',true).hostFingerprint).toBe(fingerprint);
    }
   }finally{reopened.close();}
  }
 }finally{rmSync(f.root,{recursive:true,force:true});}
});
