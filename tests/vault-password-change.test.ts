import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openPersonalKeyring} from '../src/shared/personal-keyring';
import {authorizeWebsiteDevice,changeVaultPassword,createWebsiteWriter,hasRecoveryCode,openDeviceWebsite,
  openPasswordStore,openWebsiteSuggestions,prepareRecovery,prepareWebsiteSave,type PasswordTransport} from '../src/shared/web-password-crypto';
import {selectPasswordTransport} from '../src/shared/website-password-transport';
import type {WebPasswordOperation,WebPasswordStatus} from '../src/shared/web-passwords';

const first='fixture original passphrase',second='fixture replacement passphrase',third='fixture third passphrase';
const origin='https://example.test',login={username:'fixture website user',password:'fixture web secret'};
const ssh={kind:'ssh' as const,name:'Fixture Lab',target:'lab.example.test',username:'fixture',password:'fixture ssh secret',port:22};
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const finish of cleanup.splice(0))await finish();});
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'keyring-change-'));
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const connect=()=>new BrainWebPasswords(root,binding.accountId,binding.brainId);
  let db=connect();
  cleanup.push(async()=>{db.close();await rm(root,{recursive:true,force:true});});
  const traffic:WebPasswordOperation[]=[];
  const send:PasswordTransport=async op=>{traffic.push(op);return db.dispatch(op);};
  const status=()=>db.dispatch({action:'status'}) as WebPasswordStatus;
  const open=(phrase:string,state=status())=>openPersonalKeyring(binding,state,phrase,send);
  const current=await open(first);
  const change=(phrase=first,next=second,transport=send)=>changeVaultPassword(binding,status(),phrase,next,transport);
  const file=join(root,'web-passwords',binding.accountId,binding.brainId+'.sqlite');
  return {binding,open,current,change,send,status,traffic,file,root,restart(){db.close();db=connect();}};
}

it('changes the phrase without rewriting private entries, web records, or the owner signing identity',async()=>{
  const {binding,open,current,change,send,status,traffic,file,restart}=await fixture();
  const before=status(),oldTrust=await authorizeWebsiteDevice(binding,before,first,send);
  const original=await openPasswordStore(binding,before,first,send);
  const signer=await original.agentOwner.key('signing-v1');
  const signingEntry={signer:'fixture private signer'};
  await original.agentOwner.put(signer,signingEntry);
  await current.save(ssh);
  const website=await current.website(origin);
  await website.save(login,[],'Fixture alias');
  const [account]=await website.list(),rows=await current.list(),entry=rows.find(r=>r.kind==='ssh')!;
  const [signingRow]=await original.agentOwner.list();
  const staleWrite=traffic.find(op=>op.action==='put')!;
  const next=await change();
  expect(next).toMatchObject(status());
  expect(next.salt).not.toBe(before.salt);
  expect(next.wrapped?.salt).not.toBe(before.salt);
  restart();
  await expect(open(first)).rejects.toThrow();
  await expect(open(first,before)).rejects.toThrow();
  await expect(current.reveal(entry)).rejects.toThrow();
  await expect(send(staleWrite)).rejects.toMatchObject({status:409});
  await expect(openDeviceWebsite(binding,origin,before,oldTrust.token,send)).rejects.toThrow();
  const fresh=await open(second);
  expect(await fresh.list()).toEqual(rows);
  expect(await fresh.reveal(entry)).toBe(ssh.password);
  const reopened=await openPasswordStore(binding,status(),second,send);
  expect(await reopened.agentOwner.list()).toEqual([signingRow]);
  expect(await reopened.agentOwner.read(signingRow)).toEqual(signingEntry);
  const freshSite=await fresh.website(origin);
  expect(await freshSite.list()).toEqual([account]);
  expect(await freshSite.readCurrent(account)).toEqual(login);
  const grant=await authorizeWebsiteDevice(binding,status(),second,send);
  const trusted=await openDeviceWebsite(binding,origin,status(),grant.token,send);
  expect(await trusted.readCurrent(account)).toEqual(login);
  const suggestions=await openWebsiteSuggestions(binding,origin,status(),grant.token,send);
  expect(suggestions.rows).toEqual([account]);
  const writer=await createWebsiteWriter(binding,status(),second,send);
  const pending=await prepareWebsiteSave(writer,binding,origin,status(),{...login,username:'new fixture'},send);
  await pending.commit();
  expect(await freshSite.list()).toHaveLength(2);
  const serialized=JSON.stringify(traffic)+(await readFile(file)).toString('utf8');
  for(const hidden of [first,second,ssh.password,login.password,login.username,grant.token,signingEntry.signer])
    expect(serialized).not.toContain(hidden);
},15000);

it('preserves recovery for an existing vault, permits recovery-based changes and rejects revoked codes',async()=>{
  const {binding,current,change,send,status,traffic}=await fixture();
  const enabled=()=>hasRecoveryCode(binding,status(),send);
  expect(await enabled()).toBe(false);
  await current.save(ssh);
  const [row]=await current.list();
  const recovery=await prepareRecovery(binding,status(),first,send);
  await recovery.activate();
  await change();
  expect(await enabled()).toBe(true);
  const recover=(recoveryCode:string)=>openPersonalKeyring(binding,status(),{recoveryCode},send);
  expect(await (await recover(recovery.code)).reveal(row)).toBe(ssh.password);
  const replacement=await prepareRecovery(binding,status(),second,send);
  await replacement.activate();
  await expect(recover(recovery.code)).rejects.toThrow();
  await expect(changeVaultPassword(binding,status(),{recoveryCode:recovery.code},third,send)).rejects.toThrow();
  await changeVaultPassword(binding,status(),{recoveryCode:replacement.code},third,send);
  await expect(openPersonalKeyring(binding,status(),second,send)).rejects.toThrow();
  const recovered=await recover(replacement.code);
  expect(await recovered.reveal(row)).toBe(ssh.password);
  await (await prepareRecovery(binding,status(),third,send)).revoke();
  expect(await enabled()).toBe(false);
  await expect(recovered.reveal(row)).rejects.toThrow();
  await expect(recover(replacement.code)).rejects.toThrow();
  expect(JSON.stringify(traffic)).not.toContain(replacement.code);
},15000);

it('rejects invalid input, parallel changes, modified envelopes and races with recovery setup',async()=>{
  const {binding,open,change,send,status,traffic}=await fixture();
  const original=status();
  await expect(change('wrong phrase')).rejects.toThrow();
  await expect(change(first,first)).rejects.toThrow();
  await expect(change(first,'short')).rejects.toThrow();
  expect(traffic.some(op=>op.action==='change-password')).toBe(false);
  const prepared=await prepareRecovery(binding,original,first,send);
  await expect(change(first,second,async op=>{
    if(op.action==='change-password')await prepared.activate();
    return send(op);
  })).rejects.toMatchObject({status:409});
  expect(status()).toEqual(original);
  const results=await Promise.allSettled([change(),change(first,third)]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const winner=results[0].status==='fulfilled'?second:third;
  const snapshot=status();
  const damaged=structuredClone(snapshot);
  damaged.wrapped!.box.iv='A'.repeat(16);
  await expect(open(winner,damaged)).rejects.toThrow();
  await expect(open(winner,snapshot)).resolves.toBeDefined();
  const mutation=traffic.find(op=>op.action==='change-password')!;
  await expect(send(mutation)).rejects.toMatchObject({status:409});
  expect(status()).toEqual(snapshot);
},15000);

it('routes changes directly to the owner host once and does not repeat an uncertain commit',async()=>{
  const {change,send,open}=await fixture();
  const attempts:string[]=[];
  const transport=selectPasswordTransport(async op=>{
    if(op.action==='change-password')throw Error('legacy gateway');
    return send(op);
  },async op=>{
    attempts.push(op.action);
    await send(op);
    throw Error('missing receipt');
  });
  await expect(change(first,second,transport)).rejects.toThrow('missing receipt');
  expect(attempts).toEqual(['change-password']);
  await expect(open(second)).resolves.toBeDefined();
});

it('requires the original foreground workbench and accepts a renewed website grant after a change',async()=>{
  // @ts-expect-error The desktop bridge is native JavaScript.
  const {workbenchKeyring}=await import('../native/desktop/web-passwords.mjs');
  const {send,binding,status,open,root,current}=await fixture(),sessionId=crypto.randomUUID();
  await (await current.website(origin)).save(login,[]);
  const grants=new Map<string,string>();
  let focused=true,leave=true,posts=0;
  const event={sender:{isFocused:()=>focused}};
  const bridge=workbenchKeyring({
    origin,generation:1,data:{account:{id:binding.accountId,brainId:binding.brainId},
      session:{id:sessionId,expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]},
    safeStorage:{
      isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
      encryptString(value:string){const id=crypto.randomUUID();grants.set(id,value);return Buffer.from(id);},
      decryptString(value:Buffer){return grants.get(value.toString());},
    },
    credential:()=>({token:'fixture only'}),
    request:async(_path:string,{body}:{body:{operation:WebPasswordOperation}})=>({value:await send(body.operation)}),
    fetch:async(_url:string,init:RequestInit)=>{
      if(!init.method){
        if(leave)focused=false;
        return Response.json({...binding,sessionId,csrfToken:'fixture proof'});
      }
      posts++;
      return Response.json(await send(JSON.parse(String(init.body)).operation));
    },
  },()=>{},root);
  const {handle}=await bridge(event,null);
  const transport:PasswordTransport=op=>bridge(event,handle,op);
  const before=await transport({action:'status'}) as WebPasswordStatus;
  const previous=await authorizeWebsiteDevice(binding,before,first,transport);
  await bridge(event,handle,{action:'website-trust',...previous});
  const trusted=()=>bridge(event,handle,{action:'website-trusted'});
  expect(await trusted()).toBe(true);
  await expect(changeVaultPassword(binding,before,first,second,transport)).rejects.toThrow();
  expect(posts).toBe(0);
  expect(status()).toEqual(before);
  focused=true;leave=false;
  const saved=await changeVaultPassword(binding,before,first,second,transport);
  expect(posts).toBe(1);
  expect(saved).toEqual(status());
  await expect(open(second)).resolves.toBeDefined();
  expect(await trusted()).toBe(false);
  await expect(bridge(event,handle,{action:'website-trust',...previous})).rejects.toThrow();
  const replacement=await authorizeWebsiteDevice(binding,saved,second,transport);
  await bridge(event,handle,{action:'website-trust',...replacement});
  expect(await trusted()).toBe(true);
  const suggestions=await openWebsiteSuggestions(binding,origin,saved,replacement.token,transport);
  expect(await suggestions.readCurrent(suggestions.rows[0])).toEqual(login);
});
