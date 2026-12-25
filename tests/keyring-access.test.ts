import {expect,it,vi} from 'vitest';
import {publicEncrypt,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {controlHttpFixture} from './helpers/credential-control-fixture';
import {openPersonalKeyring,agentTarget} from '../src/shared/personal-keyring';
import {accessChallenge,accessDuration,type AccessChange} from '../src/shared/keyring-access';
import type {WebPasswordStatus} from '../src/shared/web-passwords';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {executePersonal} from '../src/server/credential-vault/personal-executor';
vi.mock('../src/server/credential-vault/personal-executor',()=>({executePersonal:vi.fn(async()=>({ok:true,status:200,body:'[]'}))}));

async function fixture(){
  vi.mocked(executePersonal).mockClear();
  const f=await controlHttpFixture(),{binding,vault,session}=f;
  const db=new BrainWebPasswords(f.root,binding.accountId,binding.brainId);
  const keyring=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,
    'synthetic owner passphrase',async op=>db.dispatch(op));
  const sample={kind:'api' as const,name:'Fixture API',username:'',target:'https://api.deepseek.com',password:'test-only-value'};
  await keyring.save(sample);
  const [row]=await keyring.list(),reference={id:row.id,revision:row.revision};
  const grant={kind:'grant' as const,reference,metadata:agentTarget(row)!};
  const call=(input:unknown,id:string=session.id)=>vault.agentAccess(binding,id,input,()=>{});
  const prepare=async(change:AccessChange=grant)=>{
    const challenge=accessChallenge.parse(await call({action:'challenge',change}));
    const ciphertext=change.kind==='grant'?publicEncrypt({key:challenge.publicKey,oaepHash:'sha256'},Buffer.from(await keyring.reveal(row))).toString('base64'):'';
    return {action:'apply',id:challenge.id,ciphertext,...await keyring.signAccess(challenge,change,ciphertext)};
  };
  const enable=async()=>{
    await call(await prepare());
    const list=await vault.call('butler_credentials_list',{}) as any;
    expect(list.records).toHaveLength(1);
    return list.records[0].id as string;
  };
  const request=(credentialId:string)=>vault.call('butler_credential_request',{credentialId,sessionId:session.id,operation:{kind:'api',operation:'deepseek-models'}}) as Promise<any>;
  const execute=(requestId:string,sessionId=session.id)=>vault.call('butler_credential_execute',{requestId,sessionId});
  return {...f,grant,call,prepare,enable,request,execute,keyring,sample,row,async close(){db.close();await f.close();}};
}

it('binds an explicit grant to the owner, session, slot, ciphertext and one-use challenge',async()=>{
  const f=await fixture();
  try{
    const first=await f.prepare();
    await expect(f.call(first,randomUUID())).rejects.toThrow();
    await expect(f.call({...first,ciphertext:'A'.repeat(342)+'=='})).rejects.toThrow();
    await expect(f.call(first)).rejects.toThrow();
    await expect(f.vault.agentAccess({...f.binding,accountId:randomUUID()},f.session.id,{action:'status'},()=>{})).rejects.toThrow();
    const next=await f.prepare();
    await expect(f.vault.agentAccess(f.binding,f.session.id,next,()=>{throw Error('revoked');})).rejects.toThrow();
    await f.keyring.rename(f.row,'Changed');
    await expect(f.call(next)).rejects.toThrow();
    expect(f.vault.control.access.adopted).toBe(false);
    expect(executePersonal).not.toHaveBeenCalled();
  }finally{await f.close();}
});

it('runs a fixed API only for the selected live session and never stores the cleartext or falls back to native',async()=>{
  const f=await fixture();
  try{
    const id=await f.enable(),ticket=await f.request(id);
    expect(ticket.state).toBe('approved');
    await expect(f.execute(ticket.requestId,randomUUID())).rejects.toThrow();
    await expect(f.execute(ticket.requestId)).resolves.toMatchObject({ok:true,auditRecorded:true});
    await expect(f.execute(ticket.requestId)).rejects.toThrow();
    expect(executePersonal).toHaveBeenCalledTimes(1);
    const second=await f.request(id);
    await f.keyring.save({...f.sample,password:'updated fixture'},f.row);
    await expect(f.execute(second.requestId)).rejects.toThrow();
    await expect(f.vault.call('butler_credentials_list',{})).resolves.toMatchObject({records:[]});
    expect(f.records.size).toBe(0);
    for(const file of ['credential-control.sqlite','credential-usage.sqlite'])
      expect(readFileSync(join(f.root,file)).includes(Buffer.from(f.sample.password))).toBe(false);
  }finally{await f.close();}
});

it.each(['timeout','pause','keeper'])('drops grants on %s without restoring old access',async reason=>{
  const f=await fixture();
  try{
    const id=await f.enable(),ticket=await f.request(id);
    if(reason==='timeout'){
      const end=Date.now()+accessDuration+5000;
      (f.vault as any).options.now=()=>end;
      (f.vault.control as any).options.now=()=>end;
    }else if(reason==='pause'){
      f.vault.control.pauseLocal(true,{paused:true});
      f.vault.control.pauseLocal(true,{paused:false});
    }else{
      f.setPrimary(false);
      await expect(f.vault.call('butler_credentials_list',{})).rejects.toThrow();
      f.setPrimary(true);
    }
    await expect(f.execute(ticket.requestId)).rejects.toThrow();
    await expect(f.vault.call('butler_credentials_list',{})).resolves.toMatchObject({records:[],storage:'personal-keyring'});
    expect(executePersonal).not.toHaveBeenCalled();
  }finally{await f.close();}
});

it('requires a separate decision for a configured Mac, rechecks while waking and stops on revocation',async()=>{
  const f=await fixture();
  try{
    const screen=(f.vault as any).options.hostScreen;
    const run=()=>f.vault.call('butler_host_unlock',{});
    const allow=async()=>f.call(await f.prepare({kind:'host',enabled:true}));
    await expect(allow()).rejects.toThrow();
    screen.status=async()=>({quickUnlockConfigured:true});
    screen.quickUnlock=vi.fn(async(check:()=>void)=>{check();return {state:'unlocked'};});
    await f.enable();
    await expect(run()).rejects.toThrow(/允许 Agent/);
    await allow();
    await expect(run()).resolves.toMatchObject({state:'unlocked',auditRecorded:true});
    expect((await f.vault.list(undefined,true)).usage[0]).toMatchObject({operation:'host-unlock',outcome:'success'});
    screen.quickUnlock.mockImplementationOnce(async(check:()=>void)=>{
      await f.call(await f.prepare({kind:'host',enabled:false}));check();
    });
    await expect(run()).rejects.toThrow(/不会自动重试/);
    await expect(run()).rejects.toThrow(/允许 Agent/);
    expect(screen.quickUnlock).toHaveBeenCalledTimes(2);
    await allow();f.vault.control.access.disableHost();
    await expect(run()).rejects.toThrow(/允许 Agent/);
  }finally{await f.close();}
});
