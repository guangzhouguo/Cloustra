import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords.js';
import {openPersonalKeyring} from '../src/shared/personal-keyring.js';
import {
  createWebsiteWriter,openWebsitePasswords,prepareWebsiteSave,type PasswordTransport,
} from '../src/shared/web-password-crypto.js';
import type {WebPasswordOperation,WebPasswordStatus} from '../src/shared/web-passwords.js';

const origin='https://login.example.test',phrase='synthetic writer fixture phrase';
const login={username:'Fixture@Example.test',password:'synthetic fixture website password'};
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const clean of cleanups.splice(0))await clean();});
async function fixture(){
  const dir=await mkdtemp(join(tmpdir(),'website-writer-'));
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const store=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  cleanups.push(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
  const traffic:WebPasswordOperation[]=[];
  const send:PasswordTransport=async op=>{traffic.push(op);return store.dispatch(op);};
  const status=()=>store.dispatch({action:'status'}) as WebPasswordStatus;
  const open=(site=origin)=>openWebsitePasswords(binding,site,status(),phrase,send);
  const issue=()=>createWebsiteWriter(binding,status(),phrase,send);
  return {binding,traffic,send,status,open,issue};
}

it('grants only non-exportable encryption and signing, and defers every insert until confirmation',async()=>{
  const {binding,send,status,traffic,issue,open}=await fixture();
  const writer=await issue();
  expect(Object.keys(writer).sort()).toEqual(['aes','binding','check','hmac','salt']);
  expect(writer.aes.usages).toEqual(['encrypt']);
  expect(writer.hmac.usages).toEqual(['sign']);
  for(const key of [writer.aes,writer.hmac]){
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw',key)).rejects.toThrow();
  }
  await expect(crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(12)},writer.aes,new Uint8Array(16))).rejects.toThrow();
  expect(traffic.filter(op=>op.action!=='status').map(op=>op.action)).toEqual(['initialize']);
  const decrypt=vi.spyOn(crypto.subtle,'decrypt');
  const pending=await prepareWebsiteSave(writer,binding,origin,status(),login,send);
  expect(pending.action).toBe('save');
  expect(traffic.some(op=>op.action==='put')).toBe(false);
  await pending.commit();
  await expect(pending.commit()).rejects.toThrow();
  expect(decrypt).not.toHaveBeenCalled();
  const inserts=traffic.filter(op=>op.action==='put');
  expect(inserts).toHaveLength(2);
  expect(inserts.every(op=>op.revision===null)).toBe(true);
  for(const text of [origin,login.username,login.password,phrase]){
    expect(JSON.stringify({traffic,writer,pending})).not.toContain(text);
  }
  const vault=await open(),rows=await vault.list();
  expect(rows).toHaveLength(1);
  expect(await vault.readCurrent(rows[0])).toEqual(login);
  const ring=await openPersonalKeyring(binding,status(),phrase,send);
  expect(await ring.list()).toEqual([expect.objectContaining({kind:'website',target:origin})]);
});

it('requires a full unlock to preserve an existing encrypted alias, matching exact usernames and origins',async()=>{
  const {binding,send,status,traffic,issue,open}=await fixture();
  const vault=await open(),alias='Synthetic label';
  await vault.save(login,[],alias);
  const writer=await issue();
  traffic.length=0;
  const decrypt=vi.spyOn(crypto.subtle,'decrypt');
  const duplicate=await prepareWebsiteSave(writer,binding,origin,status(),{...login,password:'other'},send);
  expect(duplicate.action).toBe('unlock');
  await expect(duplicate.commit()).rejects.toThrow(/解锁/);
  expect(traffic.every(op=>op.action==='list'||op.action==='status')).toBe(true);
  const lower={...login,username:login.username.toLowerCase()};
  const otherOrigin=origin+':8443';
  await (await prepareWebsiteSave(writer,binding,origin,status(),lower,send)).commit();
  await (await prepareWebsiteSave(writer,binding,otherOrigin,status(),login,send)).commit();
  expect(decrypt).not.toHaveBeenCalled();
  const rows=await vault.list();
  expect(rows).toHaveLength(2);
  const existing=rows.find(row=>row.username===login.username)!;
  expect(existing.alias).toBe(alias);
  expect(await vault.readCurrent(existing)).toEqual(login);
  expect((await (await open(otherOrigin)).list()).map(row=>row.username)).toEqual([login.username]);
});

it('cannot replace an account inserted elsewhere between preparation and the confirmation click',async()=>{
  const {binding,send,status,issue,open}=await fixture();
  const writer=await issue(),vault=await open();
  // Seed the site directory so the conflict is specifically on the login insert.
  await vault.save({...login,username:'unrelated fixture'},[]);
  const pending=await prepareWebsiteSave(writer,binding,origin,status(),login,send);
  const concurrent={...login,password:'synthetic concurrent password'};
  await vault.save(concurrent,[],'keep this alias');
  await expect(pending.commit()).rejects.toMatchObject({status:409});
  const record=(await vault.list()).find(row=>row.username===login.username)!;
  expect(record.alias).toBe('keep this alias');
  expect(await vault.readCurrent(record)).toEqual(concurrent);
});

it('rejects wrong phrases, stale initialization and a verifier from a different brain before any write',async()=>{
  const {binding,send,status,traffic,issue}=await fixture();
  const empty=status();
  await expect(createWebsiteWriter(binding,empty,'short',send)).rejects.toThrow();
  expect(traffic).toHaveLength(0);
  const switched={...binding};
  await expect(createWebsiteWriter(switched,empty,phrase,async op=>{
    switched.brainId=crypto.randomUUID();
    return send(op);
  })).rejects.toThrow();
  expect(status().check).toBeNull();
  await issue();
  traffic.length=0;
  await expect(createWebsiteWriter(binding,empty,phrase,send)).rejects.toThrow();
  await expect(createWebsiteWriter(binding,status(),'incorrect fixture phrase',send)).rejects.toThrow(/口令/);
  await expect(createWebsiteWriter({...binding,brainId:crypto.randomUUID()},status(),phrase,send)).rejects.toThrow(/口令/);
  expect(traffic.every(op=>op.action==='status')).toBe(true);
});

it('fails closed across changed accounts, origins, vault resets and cloned grants',async()=>{
  const {binding,send,status,traffic,issue}=await fixture();
  const writer=await issue();
  const changed={...status(),check:null};
  traffic.length=0;
  for(const owner of [{...binding,accountId:crypto.randomUUID()},{...binding,brainId:crypto.randomUUID()}]){
    await expect(prepareWebsiteSave(writer,owner,origin,status(),login,send)).rejects.toThrow();
  }
  for(const site of ['http://login.example.test',origin+'/path',origin+'?a=b','https://name@login.example.test']){
    await expect(prepareWebsiteSave(writer,binding,site,status(),login,send)).rejects.toThrow();
  }
  await expect(prepareWebsiteSave(structuredClone(writer),binding,origin,status(),login,send)).rejects.toThrow();
  await expect(prepareWebsiteSave(writer,binding,origin,changed,login,send)).rejects.toThrow();
  expect(traffic).toHaveLength(0);
  const revoked=await prepareWebsiteSave(writer,binding,origin,status(),login,async op=>op.action==='status'?changed:send(op));
  await expect(revoked.commit()).rejects.toThrow();
  const pending=await prepareWebsiteSave(writer,binding,origin,status(),login,send);
  binding.accountId=crypto.randomUUID();
  await expect(pending.commit()).rejects.toThrow();
  expect(traffic.some(op=>op.action==='put')).toBe(false);
});
