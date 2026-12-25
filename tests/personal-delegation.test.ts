import {it,expect,vi} from 'vitest';
import {createHash,generateKeyPairSync,publicEncrypt,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {controlHttpFixture} from './helpers/credential-control-fixture';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openPersonalKeyring,agentTarget} from '../src/shared/personal-keyring';
import type {ControlAction} from '../src/shared/credential-control';
import type {WebPasswordStatus} from '../src/shared/web-passwords';
import {executePersonal} from '../src/server/credential-vault/personal-executor';
vi.mock('../src/server/credential-vault/personal-executor',()=>({executePersonal:vi.fn(async()=>({ok:true,status:200,body:'[]'}))}));
async function setup(){
 const f=await controlHttpFixture(),c=f.vault.control;
 const db=new BrainWebPasswords(f.root,f.binding.accountId,f.binding.brainId);
 const ring=await openPersonalKeyring(f.binding,db.dispatch({action:'status'}) as WebPasswordStatus,'synthetic owner passphrase',async op=>db.dispatch(op));
 const entry={kind:'ssh' as const,name:'Example',target:'server.example.org',port:22,username:'fixture',password:'test-only-synthetic-value'};
 await ring.save(entry);
 const item=(await ring.list())[0],reference={id:item.id,revision:item.revision};
 const terminal=(name:string,role:'manager'|'executor')=>{
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const d=c.enroll(name,{name,role,publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString()});
  c.approveLocal('local',true,{deviceId:d.id});
  const call=(action:ControlAction,body:unknown)=>{
   const challenge=c.challenge(name,{deviceId:d.id,action,digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')});
   const signature=sign('sha256',Buffer.from(JSON.stringify({nonce:challenge.nonce,deviceId:d.id,action,digest:challenge.digest,expiresAt:challenge.expiresAt,hostId:challenge.hostId})),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
   return c.mutate(name,action,body,{challenge,signature});
  };
  return {d,call};
 };
 const manager=terminal('manager','manager'),executor=terminal('worker','executor');
 const link={reference,metadata:agentTarget(item)};
 const {id}=await manager.call('personal-link',link) as {id:string};
 const request={credentialId:id,sessionId:f.session.id,projectId:f.project.id,operation:{kind:'ssh',command:'hostname'}};
 const {requestId}=await executor.call('request',request) as {requestId:string};
 const approval={requestId,request,...link};
 const envelope=async()=>{
  const challenge=await manager.call('personal-challenge',approval) as {id:string;publicKey:string};
  return {requestId,decision:'once',envelope:{challengeId:challenge.id,ciphertext:publicEncrypt({key:challenge.publicKey,oaepHash:'sha256'},Buffer.from(entry.password)).toString('base64')}};
 };
 return {f,ring,c,entry,item,manager,executor,link,request,requestId,approval,envelope,id,close:async()=>{db.close();await f.close();}};
}
it('links a single owner record, requires signed one-shot approval and never provisions an OS copy',async()=>{
 vi.mocked(executePersonal).mockClear();
 const t=await setup();
 try{
  const {manager,executor,request,requestId,link,approval,c,f,entry,id}=t;
  expect(f.records.size).toBe(0);
  expect(await f.vault.call('butler_credentials_list',{})).toMatchObject({records:[{id,action:'butler_credential_request'}]});
  await expect(executor.call('personal-link',link)).rejects.toThrow();
  await expect(manager.call('decide',{requestId,decision:'once'})).rejects.toThrow();
  await expect(manager.call('personal-challenge',{...approval,request:{...request,operation:{kind:'ssh',command:'whoami'}}})).rejects.toThrow();
  await expect(manager.call('personal-challenge',{...approval,metadata:{...link.metadata,host:'other.example.org'}})).rejects.toThrow();
  const approvalBody=await t.envelope();
  await expect(manager.call('decide',{...approvalBody,decision:'session'})).rejects.toThrow();
  await manager.call('decide',approvalBody);
  expect(JSON.stringify(c.catalog('manager',false,manager.d.id))).not.toContain(approvalBody.envelope.ciphertext);
  const calls=await Promise.allSettled([1,2].map(()=>executor.call('execute',{requestId,request})));
  expect(calls.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(executePersonal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({password:entry.password,host:entry.target}),request.operation);
  const data=readFileSync(join(f.root,'credential-control.sqlite'));
  for(const secret of [entry.password,approvalBody.envelope.ciphertext])expect(data.includes(Buffer.from(secret))).toBe(false);
  expect(f.records.size).toBe(0);
 }finally{await t.close();}
});
it.each(['edit','remove','pause','revoke','unlink'] as const)('invalidates outstanding approval on %s',async change=>{
 const t=await setup();vi.mocked(executePersonal).mockClear();
 try{
  await t.manager.call('decide',await t.envelope());
  if(change==='edit')await t.ring.save({...t.entry,password:'another-synthetic-value'},t.item);
  if(change==='remove')await t.ring.remove(t.item);
  if(change==='pause')await t.manager.call('pause',{paused:true});
  if(change==='revoke')await t.manager.call('revoke-device',{deviceId:t.manager.d.id});
  if(change==='unlink')await t.manager.call('personal-unlink',{id:t.id});
  await expect(t.executor.call('execute',{requestId:t.requestId,request:t.request})).rejects.toThrow();
  expect(executePersonal).not.toHaveBeenCalled();
  if(change==='edit'||change==='remove'||change==='unlink'){
   expect((await t.f.vault.list(undefined,true)).records).toEqual([]);
   expect((await t.f.vault.call('butler_credentials_list',{}))).toMatchObject({records:[]});
  }
 }finally{await t.close();}
});

it('does not depend on the native inventory and refuses changed or missing keeper identity',async()=>{
 const t=await setup();
 const read=vi.spyOn(t.f.records,'values').mockImplementation(()=>{throw Error('fixture: native store unavailable');});
 try{
  const {f,id,manager,executor,request,requestId}=t;
  await manager.call('decide',await t.envelope());
  expect(await f.vault.list(undefined,true)).toMatchObject({personalIds:[id]});
  expect(await f.vault.call('butler_credentials_list',{})).toMatchObject({storage:'personal-keyring',records:[{id}]});
  await expect(f.vault.list(()=>false,true)).rejects.toThrow();
  f.setPrimary(false);
  await expect(executor.call('execute',{request,requestId})).rejects.toThrow();
  f.setPrimary(true);
  await expect(executor.call('execute',{request,requestId})).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
 }finally{read.mockRestore();await t.close();}
});

it('rejects grants after expiry and forbids a changed revision or plaintext in a link',async()=>{
 const t=await setup();
 try{
  await expect(t.manager.call('personal-link',{...t.link,password:'invalid-test-input'})).rejects.toThrow();
  await expect(t.manager.call('personal-link',{...t.link,reference:{...t.link.reference,revision:crypto.randomUUID()}})).rejects.toThrow();
  await t.manager.call('decide',await t.envelope());
  const clock=vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
  try{await expect(t.executor.call('execute',{requestId:t.requestId,request:t.request})).rejects.toThrow();}
  finally{clock.mockRestore();}
 }finally{await t.close();}
});
