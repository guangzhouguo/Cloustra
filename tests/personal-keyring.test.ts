import {it, expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {openWebsitePasswords, type PasswordTransport} from '../src/shared/web-password-crypto';
import {openPersonalKeyring,agentTarget} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';

const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
const phrase='fixture phrase for personal vault',origin='https://personal.example.test';
const ssh={kind:'ssh' as const,name:'Fixture lab',target:'lab.example.test',port:2200,username:'fixture-user',password:'fixture-private-value'};
it('isolates the Tencent slot and rejects conflicting saves across devices',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'tencent-test-')),db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const send:PasswordTransport=async op=>db.dispatch(op);
  const open=async()=>openPersonalKeyring(binding,await send({action:'status'}) as WebPasswordStatus,phrase,send);
  try{
    const first=await open(),second=await open();
    await first.save({...ssh,name:'腾讯云 SSH'});
    const input={target:'example.invalid',username:'user',port:22,password:'fixture-one'};
    await first.addTencentSsh(input);
    await expect(second.addTencentSsh({...input,password:'other-fixture'})).rejects.toThrow();
    const rows=await second.list(),row=rows.find(item=>item.id===second.tencentSshId)!;
    expect(rows).toHaveLength(2);
    expect(row).toMatchObject({name:'腾讯云 SSH',target:input.target,username:input.username,port:22});
    expect(await second.reveal(row)).toBe(input.password);
    await first.save({...input,kind:'ssh',name:row.name,password:'fixture-two'},row);
    await expect(second.reveal(row)).rejects.toThrow();
    expect((await second.list()).filter(item=>item.id===first.tencentSshId)).toHaveLength(1);
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
it('keeps the personal directory private, bound to owner and brain, with revision checks across devices',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'keyring-')),db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const wire:string[]=[];
  const send:PasswordTransport=async op=>{const result=db.dispatch(op);wire.push(JSON.stringify([op,result]));return result;};
  const open=async(owner=binding,key=phrase)=>openPersonalKeyring(owner,await send({action:'status'}) as WebPasswordStatus,key,send);
  try{
    const first=await open();
    await first.save(ssh);
    const second=await open(),[row]=await second.list();
    expect(row).toMatchObject({name:ssh.name,target:ssh.target,username:ssh.username});
    expect(JSON.stringify(row)).not.toContain(ssh.password);
    expect(await second.reveal(row)).toBe(ssh.password);
    expect(agentTarget(row)).toMatchObject({kind:'ssh',host:ssh.target,account:ssh.username,port:2200,agentEnabled:true});
    expect(JSON.stringify(agentTarget(row))).not.toContain(ssh.password);
    await expect(second.reveal({...row,target:'elsewhere.test'})).rejects.toThrow();
    await expect(second.reveal({...row,revision:crypto.randomUUID()})).rejects.toThrow();
    await first.rename(row,'Lab renamed');
    const renamed=(await first.list())[0];
    expect(renamed.name).toBe('Lab renamed');
    expect(await first.reveal(renamed)).toBe(ssh.password);
    await expect(second.rename(row,'stale name')).rejects.toThrow();
    await first.save({...ssh,password:'updated-secret'},renamed);
    await expect(second.save(ssh,row)).rejects.toThrow();
    await expect(second.remove(row)).rejects.toThrow();
    await expect(second.reveal(row)).rejects.toThrow();
    await second.remove((await second.list())[0]);
    expect(await first.list()).toEqual([]);
    await expect(open({...binding,accountId:crypto.randomUUID()})).rejects.toThrow();
    await expect(open({...binding,brainId:crypto.randomUUID()})).rejects.toThrow();
    await expect(open(binding,'wrong phrase')).rejects.toThrow();
    for(const term of [phrase,ssh.name,ssh.target,ssh.username,ssh.password,'updated-secret'])expect(wire.join('')).not.toContain(term);
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
it('uses the original exact-origin web accounts without duplicating passwords or exposing other kinds to a website',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'keyring-')),db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const send:PasswordTransport=async op=>db.dispatch(op);
  const status=async()=>await send({action:'status'}) as WebPasswordStatus;
  try{
    const web=await openWebsitePasswords(binding,origin,await status(),phrase,send);
    await web.save({username:ssh.username,password:ssh.password},[]);
    const ring=await openPersonalKeyring(binding,await status(),phrase,send);
    const [bookmark]=await ring.list();
    expect(bookmark).toMatchObject({kind:'website',target:origin});
    expect(agentTarget(bookmark)).toBeNull();
    const site=await ring.website(origin);
    const rows=await site.list();
    expect(rows[0].username).toBe(ssh.username);
    await site.save({username:ssh.username,password:'updated-secret'},rows);
    expect((await web.read((await web.list())[0])).password).toBe('updated-secret');
    expect(await (await ring.website(origin+':4430')).list()).toEqual([]);
    await expect(ring.website('http://personal.example.test')).rejects.toThrow();
    await expect(ring.website('https://someone@personal.example.test')).rejects.toThrow();
    await ring.save({...ssh,kind:'database'});
    expect((await site.list()).length).toBe(1);
    await site.remove((await site.list())[0]);
    expect(await web.list()).toEqual([]);
    await ring.remove(bookmark);
    expect((await ring.list()).map(r=>r.kind)).toEqual(['database']);
    expect(agentTarget((await ring.list())[0])).toBeNull();
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});

it('recovers existing logins and personal items without giving the sync service a code or changing the old phrase',async()=>{
  const {prepareRecovery}=await import('../src/shared/web-password-crypto');
  const dir=await mkdtemp(join(tmpdir(),'recovery-')),db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  const wire:string[]=[];
  const send:PasswordTransport=async op=>{const value=db.dispatch(op);wire.push(JSON.stringify([op,value]));return value;};
  const status=async()=>await send({action:'status'}) as WebPasswordStatus;
  const restore=async(recoveryCode:string,owner=binding)=>openPersonalKeyring(owner,await status(),{recoveryCode},send);
  try{
    const original=await openPersonalKeyring(binding,await status(),phrase,send);
    await original.save(ssh);
    await (await original.website(origin)).save({username:ssh.username,password:ssh.password},[]);
    const state=await status(),make=()=>prepareRecovery(binding,state,phrase,send);
    await expect(prepareRecovery(binding,state,'wrong',send)).rejects.toThrow();
    const first=await make(),concurrent=await make();
    await expect(restore(first.code)).rejects.toThrow();
    await first.activate();
    await expect(concurrent.activate()).rejects.toThrow();
    const recovered=await restore(first.code);
    const item=(await recovered.list()).find(r=>r.kind==='ssh')!;
    expect(await recovered.reveal(item)).toBe(ssh.password);
    const site=await recovered.website(origin);
    expect((await site.read((await site.list())[0])).password).toBe(ssh.password);
    await expect(restore(first.code,{...binding,brainId:crypto.randomUUID()})).rejects.toThrow();
    const replacement=await make();
    expect(replacement.enabled).toBe(true);
    await replacement.activate();
    await expect(restore(first.code)).rejects.toThrow();
    await expect(recovered.remove(item)).rejects.toThrow();
    await expect(recovered.reveal(item)).rejects.toThrow();
    expect(await (await restore(replacement.code)).reveal(item)).toBe(ssh.password);
    await (await make()).revoke();
    await expect(restore(replacement.code)).rejects.toThrow();
    const normal=await openPersonalKeyring(binding,await status(),phrase,send);
    expect(await normal.reveal(item)).toBe(ssh.password);
    for(const secret of [first.code,replacement.code,phrase,ssh.password,ssh.username,origin])expect(wire.join('')).not.toContain(secret);
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
},15000);
