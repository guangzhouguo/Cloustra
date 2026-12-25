import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords.js';
import {openPersonalKeyring} from '../src/shared/personal-keyring.js';
import {
  authorizeWebsiteDevice,createWebsiteWriter,decryptBox,encryptBox,fromBase64,openDeviceWebsite,openPasswordStore,
  openWebsitePasswords,openWebsiteSuggestions,prepareRecovery,prepareWebsiteSave,toBase64,type PasswordTransport,
} from '../src/shared/web-password-crypto.js';
import type {WebPasswordOperation,WebPasswordStatus} from '../src/shared/web-passwords.js';

const origin='https://device.example.test',phrase='synthetic website device fixture';
const login={username:'sample@example.test',password:'synthetic website password'},alias='Fixture label';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const dispose of cleanup.splice(0))await dispose();});
async function fixture(){
  const dir=await mkdtemp(join(tmpdir(),'website-device-'));
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
  const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
  cleanup.push(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const traffic:WebPasswordOperation[]=[];
  const send:PasswordTransport=async op=>{traffic.push(op);return db.dispatch(op);};
  const status=()=>db.dispatch({action:'status'}) as WebPasswordStatus;
  const trust=()=>authorizeWebsiteDevice(binding,status(),phrase,send);
  const device=(token:string,site=origin)=>openDeviceWebsite(binding,site,status(),token,send);
  const full=()=>openWebsitePasswords(binding,origin,status(),phrase,send);
  const aad=(...parts:string[])=>new TextEncoder().encode(JSON.stringify([
    'cloustra-website-passwords-v1',binding.accountId,binding.brainId,...parts,
  ]));
  return {binding,traffic,send,status,trust,device,full,aad};
}

it('checks the vault and site together on every suggestion read and refuses a replaced revision',async()=>{
  const {binding,traffic,send,status,trust,full}=await fixture();
  const owner=await full(),grant=await trust();
  await owner.save(login,[]);
  const read=()=>openWebsiteSuggestions(binding,origin,status(),grant.token,send);
  traffic.length=0;
  const menu=await read();
  expect(menu.rows.map(row=>row.username)).toEqual([login.username]);
  expect(JSON.stringify(menu.rows)).not.toContain(login.password);
  expect(await menu.readCurrent(menu.rows[0])).toEqual(login);
  expect(traffic.map(op=>op.action)).toEqual(['list','list']);
  expect(JSON.stringify(traffic)).not.toContain(origin);
  expect(menu).not.toHaveProperty('save');
  await owner.save({...login,password:'rotated test value'},await owner.list());
  expect(await menu.readCurrent(menu.rows[0])).toBeNull();
  const other=await openWebsiteSuggestions(binding,origin+':8443',status(),grant.token,send);
  expect(other.rows).toEqual([]);
  traffic.length=0;
  await expect(openWebsiteSuggestions({...binding,brainId:crypto.randomUUID()},origin,status(),grant.token,send)).rejects.toThrow();
  expect(traffic).toEqual([]);
});

it('requires a live matching verifier before showing or filling, including with older brains',async()=>{
  const {binding,send,status,traffic,trust,full}=await fixture();
  const owner=await full(),grant=await trust();
  await owner.save(login,[]);
  let mode:'current'|'old'|'changed'|'invalid'|'offline'='old';
  const read=()=>openWebsiteSuggestions(binding,origin,grant.status,grant.token,async op=>{
    if(mode==='offline')throw Error('offline');
    const response=await send(op);
    if(op.action!=='list'||mode==='current')return response;
    const {records}=response as {records:unknown[]};
    if(mode==='old')return {records};
    return {records,status:mode==='changed'?{...status(),salt:'new vault'}:null};
  });
  traffic.length=0;
  const legacy=await read();
  expect(await legacy.readCurrent(legacy.rows[0])).toEqual(login);
  expect(traffic.map(op=>op.action)).toEqual(['list','status','list','status']);
  mode='current';
  const menu=await read();
  for(mode of ['changed','invalid','offline'] as const){
    traffic.length=0;
    await expect(menu.readCurrent(menu.rows[0])).rejects.toThrow();
    await expect(read()).rejects.toThrow();
    expect(traffic.some(op=>op.action!=='list')).toBe(false);
  }
});

it('accepts only an active workbench and a verified website grant for this vault, exposing only trust status',async()=>{
  // @ts-expect-error The desktop entry point is native JavaScript.
  const {workbenchKeyring}=await import('../native/desktop/web-passwords.mjs');
  const profile=await mkdtemp(join(tmpdir(),'website-trusted-profile-'));
  cleanup.push(async()=>rm(profile,{recursive:true,force:true}));
  const {binding,trust,send}=await fixture(),grant=await trust();
  const entries=new Map<string,string>();
  let focused=true;
  const event={sender:{isFocused:()=>focused}};
  const accounts={origin,generation:1,data:{account:{id:binding.accountId,brainId:binding.brainId},
    session:{id:crypto.randomUUID(),expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]},
    request:async(_path:string,{body}:{body:{operation:WebPasswordOperation}})=>({value:await send(body.operation)}),
    safeStorage:{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',
      encryptString(value:string){const id=crypto.randomUUID();entries.set(id,value);return Buffer.from(id);},
      decryptString(value:Buffer){return entries.get(value.toString());}}};
  const bridge=workbenchKeyring(accounts,()=>{},profile);
  const {handle}=await bridge(event,null);
  const use=(action:string,extra:object={})=>bridge(event,handle,{action,...extra});
  await expect(use('website-trust',grant)).rejects.toThrow();
  await use('status');
  expect(await use('website-trusted')).toBe(false);
  focused=false;
  await expect(use('website-trust',grant)).rejects.toThrow();
  focused=true;
  await expect(use('website-trust',{...grant,token:'x'.repeat(128)})).rejects.toThrow();
  await expect(use('website-trust',{...grant,status:{...grant.status,salt:'other'}})).rejects.toThrow();
  expect(entries.size).toBe(0);
  expect(await use('website-trust',grant)).toBe(true);
  expect(await use('website-trusted')).toBe(true);
  accounts.generation++;
  await expect(use('website-trusted')).rejects.toThrow();
});

it('initializes only the verifier and permits fresh devices, full unlock and recovery to read website records',async()=>{
  const {binding,traffic,send,status,trust,device,full}=await fixture();
  const first=await trust();
  expect(first.status).toEqual(status());
  expect(fromBase64(first.token)).toHaveLength(96);
  expect(traffic.filter(op=>op.action!=='status').map(op=>op.action)).toEqual(['initialize']);
  const desktop=await device(first.token);
  expect(await desktop.match(login.username)).toBeUndefined();
  expect(traffic.some(op=>op.action==='put')).toBe(false);
  await desktop.save(login,[],alias);
  const phone=await device((await trust()).token);
  const selected=await phone.match(login.username);
  expect(selected?.alias).toBe(alias);
  expect(await phone.readCurrent(selected!)).toEqual(login);
  expect(await phone.match(login.username.toUpperCase())).toBeUndefined();
  const elsewhere=await device(first.token,origin+':8443');
  expect(await elsewhere.list()).toEqual([]);
  await expect(elsewhere.read(selected!)).rejects.toThrow();
  const owner=await full();
  expect(await owner.read((await owner.list())[0])).toEqual(login);
  const recovery=await prepareRecovery(binding,status(),phrase,send);
  await recovery.activate();
  const recovered=await openPersonalKeyring(binding,status(),{recoveryCode:recovery.code},send);
  expect(await recovered.list()).toMatchObject([{kind:'website',target:origin}]);
  const site=await recovered.website(origin);
  expect(await site.readCurrent(selected!)).toEqual(login);
  const changed={...login,password:'synthetic changed value'};
  await site.save(changed,[selected!]);
  expect(await desktop.readCurrent((await desktop.list())[0])).toEqual(changed);
  for(const secret of [first.token,phrase,origin,login.username,login.password,alias,recovery.code,changed.password]){
    expect(JSON.stringify(traffic)).not.toContain(secret);
  }
});

it('never grants access to the verifier, master AES or non-website records',async()=>{
  const {binding,send,status,trust,device,aad}=await fixture();
  const {token}=await trust(),desktop=await device(token);
  expect(Object.keys(desktop)).not.toContain('personal');
  expect(Object.keys(desktop)).not.toContain('origins');
  const owner=await openPasswordStore(binding,status(),phrase,send);
  const id=await owner.personal.key('test-item'),value={password:'synthetic API key'};
  await owner.personal.put(id,value);
  const [row]=await owner.personal.list();
  const key=await crypto.subtle.importKey('raw',fromBase64(token).subarray(0,32),'AES-GCM',false,['decrypt']);
  await expect(decryptBox(key,status().check!,aad('verifier'))).rejects.toThrow();
  await expect(decryptBox(key,row.box,aad('personal-keyring-v1','personal',id,row.revision))).rejects.toThrow();
  await expect(desktop.read(row)).rejects.toThrow();
  const reread=await openPasswordStore(binding,status(),phrase,send);
  expect(await reread.personal.read(row)).toEqual(value);
});

it('rejects malformed or modified grants and mismatched owner, brain, origin, salt or verifier before lookup',async()=>{
  const {binding,send,status,trust,device,traffic}=await fixture();
  const {token}=await trust(),initial=status();
  traffic.length=0;
  for(const bad of ['',token+' ',token.slice(0,127),'_'.repeat(128),'A'.repeat(128)]){
    await expect(device(bad)).rejects.toThrow();
  }
  for(const index of [0,32,64,95]){
    const copy=fromBase64(token);copy[index]^=1;
    await expect(device(toBase64(copy))).rejects.toThrow();
  }
  for(const site of ['http://device.example.test',origin+'/path','https://user@device.example.test']){
    await expect(device(token,site)).rejects.toThrow();
  }
  for(const owner of [{...binding,accountId:crypto.randomUUID()},{...binding,brainId:crypto.randomUUID()}]){
    await expect(openDeviceWebsite(owner,origin,initial,token,send)).rejects.toThrow();
  }
  const check=initial.check!;
  for(const changed of [{...initial,check:null},{...initial,salt:toBase64(new Uint8Array(16))},
    {...initial,check:{...check,iv:toBase64(new Uint8Array(12))}},{...initial,check:{...check,data:'AAAA'}}]){
    await expect(openDeviceWebsite(binding,origin,changed,token,send)).rejects.toThrow();
  }
  expect(traffic).toEqual([]);
  await expect(openDeviceWebsite(binding,origin,initial,token,async()=>({...initial,check:null}))).rejects.toThrow();
});

it('fails closed on wrong phrases and stale initialization or grants before committing a write',async()=>{
  const {binding,send,status,trust,traffic}=await fixture();
  const empty=status();
  await expect(authorizeWebsiteDevice(binding,empty,'short',send)).rejects.toThrow();
  expect(traffic).toEqual([]);
  const {token}=await trust();
  await expect(authorizeWebsiteDevice(binding,empty,phrase,send)).rejects.toThrow();
  await expect(authorizeWebsiteDevice(binding,status(),'synthetic wrong phrase',send)).rejects.toThrow(/口令/);
  let switched=false;
  const guarded:PasswordTransport=op=>switched&&op.action==='status'?Promise.resolve(empty):send(op);
  const site=await openDeviceWebsite(binding,origin,status(),token,guarded);
  switched=true;
  await expect(site.save(login,[])).rejects.toThrow();
  switched=false;binding.accountId=crypto.randomUUID();
  await expect(site.save(login,[])).rejects.toThrow();
  expect(traffic.filter(op=>op.action!=='status'&&op.action!=='list').map(op=>op.action)).toEqual(['initialize']);
});

it('preserves legacy aliases without automatic migration or replacement and isolates unrelated logins',async()=>{
  const {binding,send,status,trust,device,full,traffic,aad}=await fixture();
  const writer=await createWebsiteWriter(binding,status(),phrase,send);
  await (await prepareWebsiteSave(writer,binding,origin,status(),login,send)).commit();
  const legacy=traffic.filter(op=>op.action==='put').at(-1)!;
  // A legacy full-vault edit added an alias inside its authenticated box.
  const next=crypto.randomUUID(),bytes=new TextEncoder().encode(JSON.stringify({...login,alias}));
  const box=await encryptBox(writer.aes,bytes,aad(origin,'login',legacy.id,next));
  await send({...legacy,box,next,revision:legacy.next});
  const {token}=await trust(),desktop=await device(token),owner=await full();
  const old=(await owner.match(login.username))!;
  expect(old.alias).toBe(alias);
  const ring=await openPersonalKeyring(binding,status(),phrase,send);
  expect(await ring.list()).toMatchObject([{kind:'website',target:origin}]);
  traffic.length=0;
  await expect(desktop.match(login.username)).rejects.toMatchObject({code:'legacy'});
  await expect(desktop.list()).rejects.toMatchObject({code:'legacy'});
  await expect(desktop.save(login,[old])).rejects.toMatchObject({code:'legacy'});
  await expect(desktop.remove(old)).rejects.toMatchObject({code:'legacy'});
  await expect(desktop.upgrade(old)).rejects.toMatchObject({code:'legacy'});
  expect(traffic.every(op=>op.action==='list'||op.action==='status')).toBe(true);
  const other={...login,username:'other@example.test'};
  await desktop.save(other,[]);
  const decrypt=vi.spyOn(crypto.subtle,'decrypt');
  expect(await desktop.match(other.username)).toMatchObject({username:other.username});
  expect(decrypt).toHaveBeenCalledTimes(1);
  expect(await desktop.list({skipLegacy:true})).toMatchObject([{username:other.username}]);
  await owner.upgrade(old);
  const upgraded=(await desktop.match(login.username))!;
  expect(upgraded.alias).toBe(alias);
  expect(await desktop.readCurrent(upgraded)).toEqual(login);
  expect(await desktop.list()).toHaveLength(2);
  expect(await owner.readCurrent(old)).toBeNull();
  await expect(owner.upgrade(old)).rejects.toThrow();
  const before=traffic.length;
  await owner.upgrade(upgraded);
  expect(traffic.slice(before).some(op=>op.action==='put')).toBe(false);
});

it('preserves the alias on device edits and rejects concurrent insert, edit and removal',async()=>{
  const {trust,device,full}=await fixture();
  const {token}=await trust(),one=await device(token),two=await device(token);
  await one.save(login,[],alias);
  await expect(two.save(login,[])).rejects.toMatchObject({status:409});
  const row=(await two.match(login.username))!;
  const updated={...login,password:'another synthetic password'};
  await one.save(updated,[row]);
  await expect(two.save(login,[row])).rejects.toMatchObject({status:409});
  await expect(two.remove(row)).rejects.toMatchObject({status:409});
  expect(await two.readCurrent(row)).toBeNull();
  const owner=await full(),record=(await owner.match(login.username))!;
  expect(record.alias).toBe(alias);
  expect(await owner.readCurrent(record)).toEqual(updated);
});
