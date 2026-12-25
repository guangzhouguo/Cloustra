import {it,expect} from 'vitest';import {createHash,publicEncrypt,constants} from 'node:crypto';import {mkdtempSync,rmSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {CredentialVaultService} from '../src/server/credential-vault/service';
const metadata={name:'Fixture SSH',purpose:'Deployment checks',kind:'ssh' as const,host:'example.invalid',port:22,account:'tester',agentEnabled:true};
function fixture(requireKeeper=async()=>JSON.stringify(['fixture','brain'])){
 const dir=mkdtempSync(join(tmpdir(),'vault-service-')),records=new Map<string,any>();let uses=0;
 const native={list:async()=>[...records.values()].map(({password,...v})=>v),
  read:async()=>{throw Error('No raw secret interface is permitted');},
  put:async(r:any)=>{records.set(r.id,r);},remove:async(id:string)=>{records.delete(id);},
  setEnabled:async(id:string,enabled:boolean)=>{records.get(id).agentEnabled=enabled;},
  ssh:async(id:string,command:string)=>{uses++;expect(records.has(id)).toBe(true);return {ok:true,exitCode:0,stdout:command,stderr:'',truncated:false,uncertain:false};}};
 const screen={status:async()=>({state:'locked',quickUnlockConfigured:true,accessibility:true}),quickUnlock:async()=>({state:'unlocked'})};
 const service=new CredentialVaultService({requireKeeper,native,hostScreen:screen as any,dataDir:dir});
 service.control.claimKeeper(createHash('sha256').update(JSON.stringify(['fixture','brain'])).digest('hex'));
 return {service,records,dir,native,uses:()=>uses,close:()=>{service.close();rmSync(dir,{recursive:true,force:true});}};
}
async function save(f:ReturnType<typeof fixture>,metadataValue=metadata){const c=await f.service.challenge('local',metadataValue);const ciphertext=publicEncrypt({key:c.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('synthetic-password')).toString('base64');return {c,ciphertext};}
it('binds encrypted saves to owner and metadata, consumes once and never lists a password',async()=>{const f=fixture();try{const {c,ciphertext}=await save(f);await expect(f.service.save('other',{challengeId:c.id,ciphertext})).rejects.toThrow();await f.service.save('local',{challengeId:c.id,ciphertext});await expect(f.service.save('local',{challengeId:c.id,ciphertext})).rejects.toThrow();const list=await f.service.list();expect(list.records).toHaveLength(1);expect(list.records[0]).toMatchObject(metadata);expect(JSON.stringify(list)).not.toContain('synthetic-password');expect([...f.records.values()][0].password).toBe('synthetic-password');}finally{f.close();}});
it('requires approval for SSH including legacy direct calls and refuses disabled/deleted records',async()=>{const f=fixture();try{const {c,ciphertext}=await save(f);await f.service.save('local',{challengeId:c.id,ciphertext});const catalog:any=await f.service.call('butler_credentials_list',{}),id=catalog.records[0].id;expect(catalog.hostUnlock.configured).toBe(true);await expect(f.service.call('butler_ssh_run',{credentialId:id,command:'whoami'})).rejects.toThrow(/审批/);expect(f.uses()).toBe(0);await expect(f.service.call('butler_ssh_run',{credentialId:id,command:'whoami',host:'other.invalid'})).rejects.toThrow();await f.service.setEnabled({id,agentEnabled:false});await expect(f.service.call('butler_ssh_run',{credentialId:id,command:'whoami'})).rejects.toThrow();await f.service.remove(id);await expect(f.service.call('butler_ssh_run',{credentialId:id,command:'whoami'})).rejects.toThrow();await expect(f.service.call('butler_read_password',{credentialId:id})).rejects.toThrow();}finally{f.close();}});
it('does not treat an existing local OS password as owner consent to Agent unlock',async()=>{const f=fixture();try{await expect(f.service.call('butler_host_unlock',{})).rejects.toThrow(/允许 Agent/);const list=await f.service.list();expect(list.usage).toHaveLength(0);const bytes=readFileSync(join(f.dir,'credential-usage.sqlite'));expect(bytes.includes(Buffer.from('synthetic-password'))).toBe(false);expect(bytes.includes(Buffer.from('whoami'))).toBe(false);}finally{f.close();}});
it('expires a settings challenge and rejects malformed targets without storing a password',async()=>{const f=fixture();try{await expect(f.service.challenge('local',{...metadata,host:'-oProxyCommand=bad'})).rejects.toThrow();const {c,ciphertext}=await save(f);(f.service as any).options.now=()=>c.expiresAt+1;await expect(f.service.save('local',{challengeId:c.id,ciphertext})).rejects.toThrow();expect(f.records.size).toBe(0);}finally{f.close();}});
it('exposes only names, purpose and operation IDs to agents, keeping account settings in the owner panel',async()=>{
 const f=fixture();try{
  const {c,ciphertext}=await save(f);await f.service.save('local',{challengeId:c.id,ciphertext});
  const agent:any=await f.service.call('butler_credentials_list',{}),owner=await f.service.list();
  expect(agent.records[0]).toMatchObject({name:metadata.name,purpose:metadata.purpose,action:'butler_credential_request'});
  expect(agent.records[0]).not.toHaveProperty('host');expect(agent.records[0]).not.toHaveProperty('account');expect(agent.records[0]).not.toHaveProperty('password');expect(agent).not.toHaveProperty('usage');
  expect(owner.records[0]).toMatchObject({host:metadata.host,account:metadata.account});
 }finally{f.close();}
});

it('refuses unverified or secondary hosts before touching legacy SSH copies and refuses Agent unlock',async()=>{
 let offline=false,reads=0;
 const f=fixture(async()=>{throw Object.assign(Error('fixture'),{status:offline?503:403});});
 try{
  const id='7e66011e-9921-424f-b1f5-26e7fa3543db';
  f.records.set(id,{...metadata,id,updatedAt:new Date().toISOString(),password:'fixture'});
  const read=f.native.list;
  f.native.list=async()=>{reads++;return read();};
  for(offline of [false,true]){
   await expect(f.service.list()).rejects.toMatchObject({status:offline?503:403});
   await expect(f.service.call('butler_credentials_list',{})).rejects.toThrow(/主机/);
   await expect(f.service.call('butler_ssh_run',{credentialId:id,command:'fixture'})).rejects.toThrow(/主机/);
   await expect(f.service.challenge('owner',metadata)).rejects.toThrow(/主机/);
   await expect(f.service.setEnabled({id,agentEnabled:false})).rejects.toThrow(/主机/);
   await expect(f.service.remove(id)).rejects.toThrow(/主机/);
  }
  expect(reads).toBe(0);expect(f.uses()).toBe(0);
  expect(f.records.get(id)?.agentEnabled).toBe(true);
  await expect(f.service.call('butler_host_unlock',{})).rejects.toThrow(/主机/);
 }finally{f.close();}
});
