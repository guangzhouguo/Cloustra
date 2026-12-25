import {randomBytes,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {macModelKeys} from '../src/server/model-service-storage.js';
import {MacMailSecretVault} from '../src/server/mail/secrets.js';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect,afterEach,vi} from 'vitest';
import {DEFAULT_MODEL_BASE_URL} from '../src/shared/model-service.js';
import {createUwHandlers} from '../src/server/uw/routes.js';
import {executableHandlers} from '../src/server/remote/domain.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {matchRemoteCall} from '../src/shared/remote/registry.js';
import {UwService} from '../src/server/uw/service.js';
import {UwStore} from '../src/server/uw/store.js';
import type {SessionDetail} from '../src/shared/types.js';
import {fixtureKeys,openTestModel,fixtureModelFile} from './model-service-fixture.js';

const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();vi.unstubAllGlobals();});
const legacy={version:1,model:'deepseek-flash',baseUrl:DEFAULT_MODEL_BASE_URL,apiKey:'synthetic-old',connectionRevision:'legacy'};
const custom={action:'save',connectionId:null,name:'科研账号',model:'other-model',baseUrl:'https://synthetic.invalid/anthropic',apiKey:'synthetic-work'};
async function setup(v1=false){
 const dataDir=await mkdtemp(join(tmpdir(),'models-v2-'));
 cleanup.push(()=>rm(dataDir,{recursive:true,force:true}));
 const file=fixtureModelFile(dataDir),keyStore=fixtureKeys();
 if(v1)await writeFile(join(dataDir,'model-service.json'),JSON.stringify(legacy),{mode:0o600});
 const external=vi.fn(async()=>'synthetic-external');
 const reopen=async()=>{
  const service=await openTestModel({dataDir,legacyModel:'deepseek-flash',readLegacyKey:v1?async()=>legacy.apiKey:external,keyStore});
  cleanup.push(async()=>service.close());
  service.configureWorkspace({
   targets:()=>({projects:[{id:'project',name:'科研'}],sessions:[{id:'session',name:'论文',projectId:'project'}]}),
   session:thread=>thread==='thread'?{id:'session',projectId:'project'}:null,
  });
  return service;
 };
 const service=await reopen();
 return {service,dataDir,file,keyStore,external,reopen};
}

it('requires a new API key before all probes or saves to another address, including changed paths',async()=>{
 const {service}=await setup();
 const fetch=vi.fn(async()=>Response.json({type:'message',content:[]}));
 vi.stubGlobal('fetch',fetch);
 const {activeId,generation}=service.catalog();
 for(const baseUrl of ['https://another.invalid/anthropic',DEFAULT_MODEL_BASE_URL+'/other']){
  const edited={baseUrl,model:'deepseek-flash',apiKey:' '};
  await expect(service.test(edited)).rejects.toMatchObject({status:400});
  await expect(service.save(edited)).rejects.toMatchObject({status:400});
  await expect(service.test({...edited,generation,connectionId:activeId})).rejects.toMatchObject({status:400});
  await expect(service.change({...edited,generation,connectionId:activeId,name:'x',action:'save'})).rejects.toMatchObject({status:400});
 }
 expect(fetch).not.toHaveBeenCalled();
 expect((await service.authorizedSnapshot()).baseUrl).toBe(DEFAULT_MODEL_BASE_URL);
});

it('keeps unclaimed v1 files isolated, preserves history for a rename, and seals a long replacement key',async()=>{
 const {service,file,external,reopen,dataDir}=await setup(true);
 expect(service.catalog().legacyPending).toBe(true);
 expect(JSON.parse(await readFile(join(dataDir,'model-service.json'),'utf8'))).toEqual(legacy);
 service.bind('agent','old');
 const {generation,activeId}=service.catalog();
 const edit={action:'save',name:'科研',baseUrl:legacy.baseUrl,model:legacy.model,connectionId:activeId,apiKey:'',generation};
 const migrated=await service.change(edit);
 expect((await service.authorizedSnapshot()).apiKey).toBe(legacy.apiKey);
 expect(service.isCurrent('agent','old')).toBe(true);
 expect(JSON.parse(await readFile(file,'utf8')).version).toBe(2);
 const long='generated'.repeat(910);
 const changed=await service.change({...edit,generation:migrated.generation,apiKey:long});
 expect(service.isCurrent('agent','old')).toBe(false);
 expect(JSON.stringify(changed)+await readFile(file,'utf8')).not.toMatch(/generated|synthetic-old/);
 await expect(service.change({...edit,generation:changed.generation,apiKey:'x'.repeat(8193)})).rejects.toMatchObject({status:400});
 service.close();
 expect((await readFile(join(dataDir,'model-service-bindings.sqlite'))).includes(Buffer.from(long))).toBe(false);
 const restarted=await reopen();
 expect((await restarted.authorizedSnapshot()).apiKey).toBe(long);
 expect(restarted.catalog().connections[0].name).toBe('科研');
 expect(external).not.toHaveBeenCalled();
});

it('leaves the old file intact when the keyring is locked or a wrapping key changes, supports retry and refuses damaged ciphertext',async()=>{
 const {service,file,keyStore,external,reopen}=await setup(true);
 const input={baseUrl:legacy.baseUrl,model:legacy.model};
 const read=vi.spyOn(keyStore,'read').mockRejectedValueOnce(Error('sensitive-system-detail'));
 const before=await readFile(file,'utf8');
 await expect(service.save(input)).rejects.toMatchObject({status:503});
 expect(await readFile(file,'utf8')).toBe(before);
 expect((await service.authorizedSnapshot()).apiKey).toBe(legacy.apiKey);
 await service.save(input);
 const sealed=await readFile(file,'utf8');
 read.mockResolvedValueOnce(Buffer.alloc(32).toString('base64'));
 await expect(service.save(input)).rejects.toMatchObject({status:503});
 expect(await readFile(file,'utf8')).toBe(sealed);
 service.close();
 read.mockRejectedValueOnce(Error('sensitive-system-detail'));
 const locked=await reopen();
 expect(locked.configured()).toBe(false);
 expect(()=>locked.catalog()).toThrow(/安全存储|密钥库/);
 await expect(locked.save({...input,apiKey:'do-not-replace'})).rejects.toMatchObject({status:503});
 expect(await readFile(file,'utf8')).toBe(sealed);
 await locked.retryStorage();
 expect((await locked.authorizedSnapshot()).apiKey).toBe(legacy.apiKey);
 locked.close();
 const parsed=JSON.parse(sealed);
 parsed.tag=Buffer.alloc(16).toString('base64');
 await writeFile(file,JSON.stringify(parsed));
 const damaged=await reopen();
 expect(damaged.configured()).toBe(false);
 await expect(damaged.retryStorage()).rejects.toMatchObject({status:503});
 expect(external).not.toHaveBeenCalled();
});

it('persists multiple accounts with optimistic concurrency and never falls back to an external account on removal',async()=>{
 const {service,external,reopen}=await setup();
 const initial=service.catalog();
 const created=await service.change({...custom,generation:initial.generation});
 const id=created.connections[1].id;
 expect(service.defaultModel()).toBe(legacy.model);
 await expect(service.change({action:'activate',generation:initial.generation,connectionId:id})).rejects.toThrow(/刷新/);
 await service.change({action:'activate',generation:created.generation,connectionId:id});
 service.close();
 const restarted=await reopen();
 expect(restarted.defaultModel()).toBe(custom.model);
 expect((await restarted.authorizedSnapshot()).apiKey).toBe(custom.apiKey);
 expect(JSON.stringify(restarted.publicSettings(false))).not.toMatch(/科研账号|synthetic-work|connections/);
 const {generation}=restarted.catalog();
 await expect(restarted.change({action:'remove',generation,connectionId:id})).rejects.toThrow(/另一个默认连接/);
 const only=await restarted.change({action:'remove',generation,connectionId:initial.activeId});
 await restarted.change({action:'remove',generation:only.generation,connectionId:id});
 restarted.close();
 const empty=await reopen();
 expect(empty.configured()).toBe(false);
 expect(external).toHaveBeenCalledOnce();
});

it('routes real UW jobs by trusted workspace, keeps prior-connection history out of context, and enforces pause without fallback',async()=>{
 const {service,dataDir}=await setup();
 const store=new UwStore(join(dataDir,'uw.sqlite'));
 const uses:Array<{key:string|undefined;model:string;history:string}>=[];
 const uw=new UwService({
  store,dataDir,projectRoot:dataDir,modelService:service,isConfigured:thread=>service.configured(thread),
  adapter:{read:async id=>({session:{id,archived:false,cwd:dataDir},items:[],coverageNote:''} as unknown as SessionDetail),readTurn:async()=>({status:'completed',items:[]})},
  codexSync:{status:async()=>({state:'ready',canSend:true,reason:''}),list:()=>[],send:async()=>{throw Error('unused');},reconcile:async()=>{}},
  driverFactory:async options=>({close:async()=>{},decide:async input=>{
   uses.push({key:options.connection?.apiKey,model:options.model,history:JSON.stringify(input.history)});
   return {kind:'finish',message:'ok'};
  }}),
 });
 cleanup.push(async()=>{await uw.close();store.close();});
 const run=async(text:string)=>{
  const id=await uw.send('thread',{requestId:randomUUID(),text});
  await uw.reconcile();
  await expect.poll(()=>store.get(id.id)?.status).toBe('completed');
 };
 await run('personal-only history');
 const created=await service.change({...custom,generation:service.catalog().generation,monthlyReminder:1});
 const id=created.connections[1].id;
 const project={action:'assign',generation:created.generation,scope:'project',targetId:'project',connectionId:id};
 await expect(service.change({...project,targetId:'spoofed'})).rejects.toThrow(/不可用/);
 const assigned=await service.change({...project,model:'work-variant'});
 await expect(uw.send('thread',{requestId:randomUUID(),text:'invalid',projectId:'other'} as any)).rejects.toMatchObject({status:400});
 await run('work-only history');
 expect(uses[1]).toMatchObject({key:custom.apiKey,model:'work-variant'});
 expect(uses[1].history).not.toContain('personal-only history');
 const source=(await uw.get('thread')).modelSource;
 expect(source).toEqual({scope:'project',name:'科研账号',model:'work-variant',reminder:true});
 expect(service.catalog().connections[1].turns).toBe(1);
 expect(service.defaultModel('unrelated')).toBe(legacy.model);
 await expect(service.change({action:'remove',generation:assigned.generation,connectionId:id})).rejects.toThrow(/绑定/);
 const paused=await service.change({action:'availability',generation:assigned.generation,connectionId:id,disabled:true});
 expect((await uw.display('thread')).canSend).toBe(false);
 await expect(run('blocked')).rejects.toThrow(/停用/);
 expect(uses).toHaveLength(2);
 expect(service.configured()).toBe(true);
 const session={action:'assign',scope:'session',targetId:'session',connectionId:created.activeId,generation:paused.generation};
 await service.change(session);
 expect((await uw.get('thread')).modelSource?.scope).toBe('session');
 await run('personal again');
 expect(uses[2].key).toBe('synthetic-external');
 expect(uses[2].history).not.toContain('work-only history');
});

it('prefers managed inference and never uses personal usage counters for managed turns',async()=>{
 const {service}=await setup();
 const created=await service.change({...custom,generation:service.catalog().generation});
 await service.change({action:'assign',scope:'project',targetId:'project',connectionId:created.connections[1].id,generation:created.generation});
 let managed=true;
 service.configureManagedInference({
  view:()=>managed?{model:'managed',revision:'owner-3',models:[]}:null,check(){},
  async begin(){return {connection:{model:'managed',baseUrl:'http://127.0.0.1:1000',apiKey:'ephemeral',revision:'owner-3'},finish:async()=>{}};},
 });
 expect(service.defaultModel('thread')).toBe('managed');
 expect(()=>service.catalog()).toThrow(/主机/);
 service.bindManaged('uw','task','thread');
 const turn=await service.beginManagedTurn('uw','task','managed','invocation','thread');
 expect(turn.connection.apiKey).toBe('ephemeral');
 await turn.finish('completed');
 managed=false;
 expect(service.catalog().connections.map(c=>c.turns)).toEqual([0,0]);
 expect(service.isCurrent('uw','task','thread')).toBe(false);
});

it('projects the selected model and scope but keeps personal connection labels local',async()=>{
 const {service}=await setup();
 const {generation,activeId}=service.catalog();
 await service.change({...custom,generation,connectionId:activeId});
 const store=new UwStore(':memory:'),threadId=randomUUID();
 const adapter={read:async(id:string)=>({session:{id,archived:false},items:[],totalItems:0}),readTurn:async()=>({status:'completed',items:[]})} as any;
 const uw=new UwService({store,adapter,codexSync:{} as any,driverFactory:async()=>{throw Error('unused');},projectRoot:'/synthetic',dataDir:'/synthetic',modelService:service});
 cleanup.push(async()=>{await uw.close();store.close();});
 const handlers=createUwHandlers({uw,adapter,store:{getAttachment:()=>null},images:{project:async(detail:unknown)=>detail} as any});
 const dispatch=createRemoteDispatcher(executableHandlers(handlers));
 const view=(accessMode:'local'|'public')=>dispatch(matchRemoteCall('GET','/api/uw/codex/sessions/'+threadId+'?pages=true')!,{accessMode,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});
 const local=await view('local');
 expect(local).toMatchObject({status:200,body:{modelSource:{scope:'personal',name:custom.name}}});
 expect(JSON.stringify(local)).not.toContain(custom.apiKey);
 const remote=await view('public');
 expect(remote).toMatchObject({status:200,body:{modelSource:{scope:'personal',model:custom.model}}});
 expect(JSON.stringify(remote)).not.toContain(custom.name);
});

it('keeps a paused default paused on restart and rejects probes and turns until explicitly enabled',async()=>{
 const {service,reopen}=await setup();
 const {generation,activeId}=service.catalog();
 await service.change({action:'availability',generation,connectionId:activeId,disabled:true});
 service.close();
 const paused=await reopen();
 expect(paused.configured()).toBe(false);
 await expect(paused.authorizedSnapshot()).rejects.toThrow(/停用/);
 const {generation:current}=paused.catalog();
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 await expect(paused.test({baseUrl:legacy.baseUrl,model:legacy.model,apiKey:''})).rejects.toThrow(/请先启用/);
 expect(fetch).not.toHaveBeenCalled();
 paused.bindManaged('agent','session');
 await expect(paused.beginManagedTurn('agent','session',legacy.model,'invocation')).rejects.toThrow(/停用/);
 await paused.change({action:'availability',generation:current,connectionId:activeId,disabled:false});
 expect((await paused.authorizedSnapshot()).apiKey).toBe('synthetic-external');
});

it.skipIf(process.platform!=='darwin')('isolates model encryption keys from mail accounts in the compile-only Swift fixture',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'models-swift-'));
 cleanup.push(()=>rm(dataDir,{recursive:true,force:true}));
 const helper=join(dataDir,'ButlerMailVault');
 const built=spawnSync('/usr/bin/xcrun',['swiftc','-D','MAIL_VAULT_TEST','native/mail-vault/main.swift','-o',helper],{encoding:'utf8'});
 expect(built.status,built.stderr).toBe(0);
 const wrapper=join(dataDir,'isolated-vault');
 await writeFile(wrapper,`#!/bin/sh\nexec '${helper}' "$1" '${dataDir}'\n`,{mode:0o700});
 const models=macModelKeys(wrapper),mail=new MacMailSecretVault({executable:wrapper});
 const key=randomBytes(32).toString('base64');
 const id=await models.create(key);
 await mail.put(id,{password:'synthetic-mail'});
 expect(await models.read(id)).toBe(key);
 expect(await mail.get(id)).toEqual({password:'synthetic-mail'});
 await models.remove(id);
 await expect(models.read(id)).rejects.toThrow();
 expect(await mail.get(id)).toEqual({password:'synthetic-mail'});
},60000);
