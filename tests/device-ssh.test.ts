import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,publicEncrypt} from 'node:crypto';
import {DeviceSsh} from '../src/server/credential-vault/device-ssh';
import {CredentialVaultService} from '../src/server/credential-vault/service';
import {brainKeeper} from '../src/server/credential-vault/brain-keeper';
import {isAllowedPublicRequest} from '../src/server/public-policy';

const clean:(()=>void)[]=[];
afterEach(()=>{while(clean.length)clean.pop()!();});
async function fixture(){
 const identity={accountId:randomUUID(),hostId:randomUUID(),brainId:randomUUID()};
 const {accountId,hostId,brainId}=identity;
 const account={id:accountId,brainId},session={id:randomUUID(),expiresAt:Date.now()+100000};
 const owner={generation:1,binding:{accountId,brainId},session:session.id,handle:randomUUID()};
 const accounts={data:{account,session,hosts:[{id:hostId},{id:brainId}]},status:'online',generation:1};
 const target={grantId:randomUUID(),reference:{id:'b'.repeat(64),revision:randomUUID()}};
 const status={continuous:true,paused:false,grants:[{...target,expiresAt:null as number|null}]};
 const metadata={kind:'ssh',name:'Test SSH',host:'ssh.example.invalid',purpose:'fixture',account:'operator',port:2222,agentEnabled:true};
 const secret='synthetic-device-fixture';
 const connector={basePath:'/computers/'+hostId,origin:'https://example.invalid',secret:'fixture'};
 const source={identity:()=>identity,registeredBrain:vi.fn(async()=>({...identity})),isManaged:async()=>false};
 const keeper=brainKeeper(()=>source,()=>connector);
 const exec=vi.fn(async(record:any,operation:any)=>{
  expect(record).toMatchObject({...metadata,password:secret});expect(operation).toEqual({kind:'ssh',command:'true'});
  return {ok:true,exitCode:0,stdout:'fixture',stderr:'',uncertain:false,truncated:false};
 });
 const desktopModule='../native/desktop/device-ssh.mjs';
 const {deviceSshPermissions}=await import(desktopModule);
 const auth=vi.fn(async()=>status);
 const desktop=deviceSshPermissions({accounts,hostId:()=>hostId,readStatus:auth,
  local:(body:unknown,guard:()=>void)=>service.manageDeviceSsh(body,guard)});
 const check=vi.fn((cmd:Record<string,unknown>)=>desktop.check(cmd));
 const deviceSsh=new DeviceSsh({...keeper,execute:exec,check});
 const dataDir=mkdtempSync(join(tmpdir(),'device-ssh-'));
 const requireKeeper=vi.fn(keeper.requireKeeper);
 const service=new CredentialVaultService({requireKeeper,native:{} as any,hostScreen:{} as any,dataDir,deviceSsh});
 clean.push(()=>{service.close();rmSync(dataDir,{recursive:true,force:true});});
 const list=()=>service.call('butler_credentials_list',{}) as Promise<{records:{id:string}[]}>;
 const run=(credentialId:string)=>service.call('butler_ssh_run',{credentialId,command:'true'});
 const manage=(operation:string,more={})=>desktop.manage(owner,{operation,target,...more},()=>{});
 const begin=async()=>{
  const ch=await manage('begin',{metadata});
  return {challengeId:ch.id,ciphertext:publicEncrypt({key:ch.publicKey,oaepHash:'sha256'},Buffer.from(secret)).toString('base64')};
 };
 const grant=async()=>{const envelope=await begin();await manage('save',envelope);return (await list()).records[0].id;};
 return {status,identity,accounts,source,requireKeeper,check,exec,desktop,service,secret,dataDir,auth,manage,grant,run,list,begin,metadata,owner};
}

it('executes locally on a secondary desktop without transferring vault custody or exposing SSH secrets',async()=>{
 const f=await fixture();
 expect((await f.list()).records).toEqual([]);
 const id=await f.grant();
 const list=await f.list();
 expect(list.records).toMatchObject([{action:'butler_ssh_run',name:'Test SSH',id}]);
 expect(await f.run(id)).toMatchObject({ok:true,auditRecorded:true});
 expect(f.exec).toHaveBeenCalledTimes(1);
 expect(f.exec.mock.calls[0][0].password).toBe('');
 const {usage}=await f.manage('usage');
 expect(usage).toMatchObject([{credentialId:id,operation:'ssh-run',outcome:'success'}]);
 expect(f.requireKeeper).not.toHaveBeenCalled();
 for(const text of [JSON.stringify([list,f.check.mock.calls,usage]),readFileSync(join(f.dataDir,'credential-usage.sqlite')).toString()]){
  for(const v of [f.secret,f.metadata.account,f.metadata.host,'ciphertext','"command"'])expect(text).not.toContain(v);
 }
 await expect(f.run(id)).rejects.toThrow(/频繁/);
 await expect(f.service.call('butler_credential_request',{})).rejects.toThrow();
 await expect(f.service.list()).rejects.toThrow();
 expect(isAllowedPublicRequest('POST','/api/credentials/device-ssh')).toBe(false);
});
it('rejects persistent or non-SSH grants, replay and calls without the bound desktop',async()=>{
 const f=await fixture();
 await expect(f.manage('begin',{metadata:{...f.metadata,kind:'api'}})).rejects.toThrow();
 await expect(f.manage('begin',{metadata:{...f.metadata,projectIds:[]}})).rejects.toThrow();
 const sealed=await f.begin();
 await f.manage('save',sealed);
 await expect(f.manage('save',sealed)).rejects.toThrow();
 const id=(await f.list()).records[0].id;
 f.desktop.clear();await expect(f.run(id)).rejects.toThrow();
 expect(f.exec).not.toHaveBeenCalled();
});
it.each(['pause','withdraw','expire','account','pairing','offline','logout','remove','revision'])('fails closed on %s',async reason=>{
 const f=await fixture(),id=await f.grant();
 switch(reason){
 case 'pause':f.status.paused=true;break;
 case 'withdraw':f.status.grants=[];break;
 case 'expire':f.status.grants[0].expiresAt=Date.now()-1;break;
 case 'account':f.accounts.data.account.id=randomUUID();break;
 case 'pairing':f.source.registeredBrain.mockResolvedValue({...f.identity,brainId:randomUUID()});break;
 case 'offline':f.auth.mockRejectedValue(Error());break;
 case 'logout':f.accounts.generation++;break;
 case 'remove':await f.manage('remove');break;
 case 'revision':f.status.grants[0].reference={...f.status.grants[0].reference,revision:randomUUID()};break;
 }
 await expect(f.run(id)).rejects.toThrow();
 expect(f.exec).not.toHaveBeenCalled();
});
it('suppresses results and never repeats a command if authorization changes in flight',async()=>{
 const f=await fixture(),id=await f.grant();
 f.exec.mockImplementationOnce(async()=>{f.status.paused=true;return {ok:true,exitCode:0,stdout:'private',stderr:'',uncertain:false,truncated:false};});
 await expect(f.run(id)).rejects.toThrow(/未确认/);
 expect(f.exec).toHaveBeenCalledTimes(1);
 expect((await f.manage('usage')).usage[0].outcome).toBe('failed');
});
