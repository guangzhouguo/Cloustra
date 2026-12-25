import {createHash,publicEncrypt,randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {privateTemp} from './helpers/private-temp';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {CredentialVaultService} from '../src/server/credential-vault/service';
import {executeLinuxSudo,getLinuxSudoUsername} from '../src/server/credential-vault/linux-sudo';
import type {CredentialStorage} from '../src/shared/credential-vault';
import {accessChallenge,accessDuration,accessStatus,type AccessChange} from '../src/shared/keyring-access';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';

// Run the real signed grant protocol on an isolated, encrypted fixture.
// Do not resolve an OS user, start any subprocess or access a native vault.
vi.mock('../src/server/credential-vault/linux-sudo',async original=>({
 ...await original<typeof import('../src/server/credential-vault/linux-sudo')>(),
 getLinuxSudoUsername:vi.fn(),executeLinuxSudo:vi.fn(),
}));
const account='fixture_user',secret='synthetic-sudo-secret',phrase='synthetic keyring phrase';
const operation={operation:'is-active',unit:'nginx.service'};
const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn();vi.resetAllMocks();});

async function fixture(storage:CredentialStorage='linux-secret-service'){
 const root=privateTemp(join(tmpdir(),'sudo-vault-'));
 cleanup.push(()=>rmSync(root,{force:true,recursive:true}));
 const binding={accountId:randomUUID(),brainId:randomUUID()},session=randomUUID();
 const owner=JSON.stringify([binding.accountId,binding.brainId]);
 const db=new BrainWebPasswords(root,binding.accountId,binding.brainId);
 cleanup.push(()=>db.close());
 const keyring=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,phrase,async op=>db.dispatch(op));
 await keyring.addSudo(account,secret);
 const [row]=await keyring.list(),reference={id:row.id,revision:row.revision};
 const grant={kind:'sudo' as const,account,reference};
 const native={storage,list:vi.fn(async()=>[]),put:vi.fn(),remove:vi.fn(),setEnabled:vi.fn(),ssh:vi.fn()};
 const clock={now:Date.now()},keeper=vi.fn(async()=>owner);
 vi.mocked(getLinuxSudoUsername).mockReturnValue(account);
 vi.mocked(executeLinuxSudo).mockResolvedValue({ok:true,exitCode:0});
 const options={requireKeeper:keeper,native,hostScreen:{} as never,dataDir:root,now:()=>clock.now};
 const vault=new CredentialVaultService(options);
 cleanup.push(()=>vault.close());
 vault.control.claimKeeper(createHash('sha256').update(owner).digest('hex'));
 const call=(input:unknown)=>vault.agentAccess(binding,session,input,()=>{});
 const status=async()=>accessStatus.parse(await call({action:'status',sudo:true}));
 const prepare=async(change:AccessChange=grant)=>{
  const c=accessChallenge.parse(await call({action:'challenge',change}));
  const ciphertext=change.kind==='sudo'?publicEncrypt({key:c.publicKey,oaepHash:'sha256'},Buffer.from(await keyring.reveal(row))).toString('base64'):'';
  return {action:'apply',id:c.id,sudo:true,ciphertext,...await keyring.signAccess(c,change,ciphertext)};
 };
 const enable=async()=>accessStatus.parse(await call(await prepare())).grants[0].grantId;
 const run=(id:string,cmd:unknown={id,...operation})=>vault.call('butler_sudo_run',cmd);
 const list=()=>vault.call('butler_credentials_list',{});
 return {root,owner,binding,session,clock,keeper,vault,native,keyring,row,grant,call,status,prepare,enable,run,list};
}

it.each(['host-keychain','windows-dpapi'] as const)('keeps sudo out of %s even with an opted-in client',async storage=>{
 const f=await fixture(storage);
 expect(await f.status()).not.toHaveProperty('sudoAccount');
 await expect(f.prepare()).rejects.toThrow();
 await expect(f.run(randomUUID())).rejects.toThrow(/Linux/);
 expect(getLinuxSudoUsername).not.toHaveBeenCalled();
 expect(executeLinuxSudo).not.toHaveBeenCalled();
});

it('requires a fresh signed approval for the verified Linux account and preserves legacy status responses',async()=>{
 const f=await fixture();
 expect(await f.call({action:'status'})).toEqual({hostSupported:false,hostEnabled:false,paused:false,grants:[]});
 expect(await f.status()).toMatchObject({sudoAccount:account});
 await expect(f.run(randomUUID())).rejects.toThrow();
 await expect(f.prepare({...f.grant,account:'someone_else'})).rejects.toThrow();
 vi.mocked(getLinuxSudoUsername).mockImplementationOnce(()=>{throw Error('unavailable');});
 expect(await f.status()).not.toHaveProperty('sudoAccount');
 const stale=await f.prepare();
 vi.mocked(getLinuxSudoUsername).mockReturnValueOnce('someone_else');
 await expect(f.call(stale)).rejects.toThrow();
 const next=await f.prepare();
 await expect(f.call({...next,ciphertext:''})).rejects.toThrow();
 await expect(f.call(next)).rejects.toThrow();
 const accepted=await f.prepare();
 expect(await f.call(accepted)).toMatchObject({sudoAccount:account,grants:[{reference:f.grant.reference}]});
 await expect(f.call(accepted)).rejects.toThrow();
 await expect(f.prepare()).rejects.toThrow();
 expect(await f.call({action:'status'})).not.toHaveProperty('sudoAccount');
 expect(executeLinuxSudo).not.toHaveBeenCalled();
});

it('isolates a sudo grant from SSH, terminal requests, plaintext reads and arbitrary execution',async()=>{
 const f=await fixture(),id=await f.enable(),catalog=await f.list();
 expect(catalog).toMatchObject({storage:'personal-keyring',records:[
  {name:'Linux sudo',id,action:'butler_sudo_run',operation:{kind:'sudo'},expiresAt:f.clock.now+accessDuration},
 ]});
 for(const value of [account,secret,phrase,f.grant.reference.id])expect(JSON.stringify(catalog)).not.toContain(value);
 expect(()=>f.vault.control.access.open(f.owner,id)).toThrow();
 await expect(f.vault.call('butler_ssh_run',{credentialId:id,command:'fixture'})).rejects.toThrow();
 for(const operation of [{kind:'sudo'},{kind:'ssh',command:'fixture'}]){
  await expect(f.vault.call('butler_credential_request',{credentialId:id,sessionId:f.session,operation})).rejects.toThrow();
 }
 for(const invalid of [{command:'anything'},{account},{args:[]},{password:'fixture'},{unit:'a.service b.service'},
  {operation:'restart',unit:'shutdown.service'},{operation:'shell'}]){
  await expect(f.run(id,{id,...operation,...invalid})).rejects.toThrow();
 }
 expect(executeLinuxSudo).not.toHaveBeenCalled();
 let received=false;
 vi.mocked(executeLinuxSudo).mockImplementationOnce(async(_request,bytes,user,authorize)=>{
  await authorize();
  received=bytes.equals(Buffer.from(secret))&&user===account;
  return {ok:true,exitCode:0,stdout:secret,stderr:secret};
 });
 await expect(f.run(id)).resolves.toEqual({ok:true,exitCode:0,auditRecorded:true});
 expect(received).toBe(true);
 const [[request,bytes]]=vi.mocked(executeLinuxSudo).mock.calls;
 expect(request).toEqual(operation);
 expect(bytes.every(byte=>byte===0)).toBe(true);
 await expect(f.run(id)).rejects.toThrow(/频繁/);
 await f.call(await f.prepare({kind:'withdraw',reference:f.grant.reference,grantId:id}));
 f.clock.now+=6000;
 await expect(f.run(id)).rejects.toThrow();
 await expect(f.list()).resolves.toMatchObject({records:[]});
 expect(executeLinuxSudo).toHaveBeenCalledTimes(1);
 expect(f.native.list).not.toHaveBeenCalled();
 expect(f.native.put).not.toHaveBeenCalled();
 const {usage}=await f.vault.list(undefined,true);
 expect(usage).toContainEqual(expect.objectContaining({operation:'sudo-run',outcome:'success',credentialId:id}));
 for(const file of ['credential-control.sqlite','credential-usage.sqlite']){
  const bytes=readFileSync(join(f.root,file));
  for(const term of [secret,phrase,account,operation.unit])expect(bytes.includes(Buffer.from(term))).toBe(false);
 }
});

it.each(['expired','changed','removed','paused','keeper','account'])('drops the grant permanently when %s',async reason=>{
 const f=await fixture(),id=await f.enable();
 if(reason==='expired')f.clock.now+=accessDuration;
 if(reason==='changed'){
  const {kind,name,target,username}=f.row;
  if(kind==='website')throw Error('Unexpected fixture');
  await f.keyring.save({kind,name,target,username,password:'changed fixture value'},f.row);
 }
 if(reason==='removed')await f.keyring.remove(f.row);
 if(reason==='paused'){
  f.vault.control.pauseLocal(true,{paused:true});
  f.vault.control.pauseLocal(true,{paused:false});
 }
 if(reason==='keeper')f.keeper.mockRejectedValueOnce(Object.assign(Error('offline'),{status:403}));
 if(reason==='account')vi.mocked(getLinuxSudoUsername).mockReturnValueOnce('other_account');
 await expect(f.run(id)).rejects.toThrow();
 expect((await f.status()).grants).toEqual([]);
 expect(executeLinuxSudo).not.toHaveBeenCalled();
});

it('keeps an inactive query usable but revokes on authentication failure or uncertainty',async()=>{
 const f=await fixture(),id=await f.enable();
 vi.mocked(executeLinuxSudo).mockResolvedValueOnce({ok:false,exitCode:3,reason:'failed'});
 await expect(f.run(id)).resolves.toMatchObject({exitCode:3});
 f.clock.now+=6000;
 vi.mocked(executeLinuxSudo).mockResolvedValueOnce({ok:false,exitCode:1,reason:'failed'});
 await expect(f.run(id)).resolves.toMatchObject({ok:false,exitCode:1,auditRecorded:true});
 expect((await f.status()).grants).toEqual([]);
 const next=await f.enable();
 await expect(f.run(next)).rejects.toThrow(/频繁/);
 f.clock.now+=6000;
 vi.mocked(executeLinuxSudo).mockRejectedValueOnce(Error(secret));
 await expect(f.run(next)).rejects.toThrow(/不会自动重试/);
 expect((await f.status()).grants).toEqual([]);
 expect((await f.vault.list(undefined,true)).usage[0]).toMatchObject({credentialId:next,operation:'sudo-run',outcome:'failed'});
 for(const [,bytes] of vi.mocked(executeLinuxSudo).mock.calls)expect(bytes.every(byte=>byte===0)).toBe(true);
});

it('rechecks consent after starting a command and refuses concurrent calls',async()=>{
 const f=await fixture(),id=await f.enable();
 let start!:()=>void,finish!:()=>void;
 const started=new Promise<void>(resolve=>start=resolve),done=new Promise<void>(resolve=>finish=resolve);
 vi.mocked(executeLinuxSudo).mockImplementationOnce(async()=>{
  start();await done;return {ok:true,exitCode:0};
 });
 const pending=f.run(id);
 await started;
 f.clock.now+=6000;
 await expect(f.run(id)).rejects.toThrow(/正在使用/);
 await f.call(await f.prepare({kind:'withdraw',reference:f.grant.reference,grantId:id}));
 const next=await f.enable();
 await expect(f.run(next)).rejects.toThrow(/正在使用/);
 finish();
 await expect(pending).rejects.toThrow(/不会自动重试/);
 expect(executeLinuxSudo).toHaveBeenCalledTimes(1);
});

it('refuses to submit to a delayed prompt if the owner pauses delegation',async()=>{
 const f=await fixture(),id=await f.enable();
 let sent=false;
 vi.mocked(executeLinuxSudo).mockImplementationOnce(async(_request,_bytes,_user,authorize)=>{
  f.vault.control.pauseLocal(true,{paused:true});
  await authorize();
  sent=true;
  return {ok:true,exitCode:0};
 });
 await expect(f.run(id)).rejects.toThrow(/不会自动重试/);
 expect(sent).toBe(false);
 expect(vi.mocked(executeLinuxSudo).mock.calls[0][1].every(byte=>byte===0)).toBe(true);
});
