import {it,expect} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,publicEncrypt} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords';
import {KeyringAccess} from '../src/server/credential-vault/keyring-access';
import {accessChallenge,accessStatus,type AccessChange} from '../src/shared/keyring-access';
import {agentTarget,openPersonalKeyring} from '../src/shared/personal-keyring';
import type {WebPasswordStatus} from '../src/shared/web-passwords';

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'standing-keyring-'));
  const binding={accountId:randomUUID(),brainId:randomUUID()},owner=JSON.stringify([binding.accountId,binding.brainId]);
  const db=new BrainWebPasswords(root,binding.accountId,binding.brainId);
  const ring=await openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,
    'synthetic test phrase',async op=>db.dispatch(op));
  const dbPath=join(root,'control.sqlite');
  let policy=new DatabaseSync(dbPath);
  policy.exec('CREATE TABLE objects(kind TEXT,id TEXT,data TEXT,PRIMARY KEY(kind,id))');
  const session=randomUUID(),keys=new Map<string,string>();
  let now=Date.now(),locked=false;
  const create=()=>new KeyringAccess(policy,root,()=>now,undefined,{
    create:async value=>{const id=randomUUID();keys.set(id,value);return id;},
    read:async id=>locked?null:keys.get(id)??null,
    remove:async id=>{keys.delete(id);},
  });
  let access=create();
  const call=(input:unknown,paused=false)=>access.manage(binding,session,input,paused,false);
  const change=async(change:AccessChange,password?:string)=>{
    const challenge=accessChallenge.parse(await call({action:'challenge',change}));
    const ciphertext=password?publicEncrypt({key:challenge.publicKey,oaepHash:'sha256'},Buffer.from(password)).toString('base64'):'';
    return accessStatus.parse(await call({action:'apply',continuous:true,id:challenge.id,ciphertext,...await ring.signAccess(challenge,change,ciphertext)}));
  };
  return {ring,owner,call,change,keys,dbPath,get access(){return access;},
    advance:()=>{now+=366*86400000;},restart:(unavailable=false)=>{
      locked=unavailable;access.clear();policy.close();policy=new DatabaseSync(dbPath);access=create();
    },close:()=>{access.clear();policy.close();db.close();rmSync(root,{recursive:true,force:true});}};
}

it('keeps a standing decision across time and restarts, fails closed when locked, and remembers a manual withdrawal',async()=>{
  const f=await fixture();
  try{
    const sample={kind:'ssh' as const,target:'synthetic-host.invalid',username:'test-user',name:'Test',port:22,password:'fixture-only'};
    await f.ring.save(sample);
    const [row]=await f.ring.list(),reference={id:row.id,revision:row.revision};
    const decision={kind:'grant' as const,reference,metadata:agentTarget(row)!,mode:'default' as const};
    const granted=await f.change(decision,sample.password);
    const [{grantId,expiresAt}]=granted.grants;
    expect(expiresAt).toBeNull();
    expect(f.keys.size).toBe(1);
    for(const raw of [sample.target,sample.password,...f.keys.values()])expect(readFileSync(f.dbPath).includes(Buffer.from(raw))).toBe(false);
    f.advance();f.restart(true);
    await expect(f.call({action:'status',continuous:true})).rejects.toThrow();
    expect(f.keys.size).toBe(1);
    f.restart();
    await expect(f.call({action:'status',continuous:true})).resolves.toMatchObject({grants:[{grantId,expiresAt:null}]});
    expect(f.access.open(f.owner,grantId).password).toBe(sample.password);
    await f.change({kind:'withdraw',reference,grantId});
    f.restart();
    await expect(f.call({action:'status',continuous:true})).resolves.toMatchObject({grants:[],disabled:[reference.id]});
    await expect(f.change(decision,sample.password)).rejects.toThrow();
    expect(()=>f.access.open(f.owner,grantId)).toThrow();
    await f.change({...decision,mode:'always'},sample.password);
    await f.ring.remove(row);f.restart();
    await expect(f.call({action:'status',continuous:true})).resolves.toMatchObject({grants:[]});
  }finally{f.close();}
});

it('uses signed, exact-origin website decisions without sending passwords to the agent directory',async()=>{
  const f=await fixture();
  try{
    const origin='https://login.example.test',site=await f.ring.website(origin);
    await site.save({username:'fixture',password:'synthetic-only'},[]);
    const [row]=await site.list(),reference={id:row.id,revision:row.revision};
    const change={kind:'website' as const,origin,reference,mode:'default' as const};
    const [{grantId}]=(await f.change(change)).grants;
    expect(f.access.list(f.owner)).toEqual([]);
    expect(f.keys.size).toBe(0);
    f.advance();f.restart();
    const check={action:'website',origin,reference};
    expect(await f.call(check)).toEqual({allowed:true});
    expect(await f.call(check,true)).toEqual({allowed:false});
    for(const other of [origin+':8443','https://other.example.test']){
      expect(await f.call({...check,origin:other})).toEqual({allowed:false});
    }
    await expect(f.call({...check,origin:'http://login.example.test'})).rejects.toThrow();
    expect(await f.call({action:'websites',origin,references:[reference,{...reference,revision:randomUUID()}]})).toEqual({allowed:[true,false]});
    await f.change({kind:'withdraw',reference,grantId});
    expect(await f.call(check)).toEqual({allowed:false});
    await expect(f.change(change)).rejects.toThrow();
    await f.change({...change,mode:'always'});
    await site.remove(row);
    expect(await f.call(check)).toEqual({allowed:false});
  }finally{f.close();}
});
