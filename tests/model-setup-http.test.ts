import {existsSync} from 'node:fs';
import {readFile,rm,writeFile} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {createApp,type AppOptions} from '../src/server/app.js';
import {brainKeeper} from '../src/server/credential-vault/brain-keeper.js';
import {CredentialVaultService} from '../src/server/credential-vault/service.js';
import {HostScreenService} from '../src/server/host-screen/service.js';
import {accessChallenge} from '../src/shared/keyring-access.js';
import {ModelService} from '../src/server/model-service.js';
import {initialCollection,modelFile,ModelStorage} from '../src/server/model-service-storage.js';
import {PAIRED_ROOM_SESSION_COOKIE,PublicAccess,publicSessionCookie} from '../src/server/public-access.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {Store} from '../src/server/store.js';
import {DEFAULT_MODEL_BASE_URL} from '../src/shared/model-service.js';
import {sealModelEdit,sealModelSetup,type ModelEdit} from '../src/shared/model-setup.js';
import {managementOffer,sealModelCommand,type ModelCommand} from '../src/shared/model-management.js';
import {sealFormBytes} from '../src/shared/website-fill.js';
import {BrainWebPasswords} from '../src/server/brain-messages/web-passwords.js';
import {openPersonalKeyring,type PersonalKeyring} from '../src/shared/personal-keyring.js';
import type {WebPasswordStatus} from '../src/shared/web-passwords.js';
import {classifyRemoteRoute,matchRemoteCall} from '../src/shared/remote/registry.js';
import {closeTestApp} from './helpers/close-app.js';
import {privateTemp} from './helpers/private-temp.js';
import {fixtureKeys} from './model-service-fixture.js';

const path='/api/credentials/model-setup',origin='https://setup.example.test';
const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()};
const user={accountId:binding.accountId,sessionId:crypto.randomUUID(),deviceName:'fixture'};
const keeper=JSON.stringify([binding.accountId,binding.brainId]);
const apiKey='fixture-only-model-setup-key';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{
 for(const close of cleanup.splice(0).reverse())await close();
 vi.restoreAllMocks();
});

async function fixture(){
 const dataDir=privateTemp(join(tmpdir(),'model-setup-')),store=new Store(join(dataDir,'state.sqlite'));
 const connector={origin,basePath:'/computers/'+binding.brainId,secret:'s'.repeat(43)};
 await writeFile(join(dataDir,'cloud-inbox.json'),JSON.stringify(connector),{mode:0o600});
 const access=new PublicAccess({...connector,dataDir,monotonicNow:()=>0}),grant=access.accountGrant(user);
 const identity=()=>({...binding,hostId:binding.brainId});
 const directory={identity,isManaged:async()=>false,registeredBrain:vi.fn(async()=>identity())};
 const keyStore=fixtureKeys(),service=await ModelService.open({
  dataDir,keyStore,legacyModel:'deepseek-v4-flash',...brainKeeper(()=>directory,()=>connector),
 });
 const fetchSpy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('unexpected external request'));
 const unexpected=()=>{throw Error('unexpected native call');};
 const vault=new CredentialVaultService({dataDir,requireKeeper:async()=>keeper,
  native:{list:unexpected,put:unexpected,remove:unexpected,setEnabled:unexpected,ssh:unexpected},
  hostScreen:new HostScreenService({native:{inspect:unexpected,run:unexpected}}),
 });
 const onChange=vi.fn();
 const app=createApp({credentialVault:vault,onChange,
  dataDir,store,adapter:new CodexAdapter({codexHome:join(dataDir,'empty')}),projectRoot:dataDir,
  token:'fixture-local',credentialConfigured:false,modelService:service,publicAccess:access,
  roomInferenceDevice:directory as unknown as AppOptions['roomInferenceDevice'],
  runtime:{send:async()=>{throw Error('unexpected call');},stop:async()=>{},close:async()=>{}},
 });
 const server=createPublicServer(app);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanup.push(async()=>{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await app.locals.closeRoomCoordinator();await app.locals.closeBrainMessages();await app.locals.directManager.close();
  await app.locals.closeWebSpaces();await app.locals.closeSessionImages();await app.locals.officeDocuments?.close();
  await closeTestApp(app);vault.close();service.close();store.close();await rm(dataDir,{recursive:true,force:true,maxRetries:5});
 });
 const request=(body?:unknown,owner:Pick<typeof grant,'session'|'token'>=grant,extra:Record<string,string>={})=>new Promise<Response>((resolve,reject)=>{
  const req=httpRequest({host:'127.0.0.1',port:(server.address() as {port:number}).port,path,method:body===undefined?'GET':'POST',
   headers:{Host:new URL(origin).host,Origin:origin,Cookie:publicSessionCookie(owner.token).split(';')[0],
    'Content-Type':'application/json','X-Butler-Token':owner.session.csrfToken,...extra}},
   res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve(new Response(text,{
    status:res.statusCode,headers:{'cache-control':res.headers['cache-control']??''},
   })));});
  req.on('error',reject);req.end(typeof body==='string'?body:JSON.stringify(body));
 });
 const proof={...binding,sessionId:user.sessionId,csrfToken:grant.session.csrfToken};
 async function prepare(model:'deepseek-flash'|'deepseek-v4-pro'='deepseek-flash'){
  const response=await request();
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');
  const result=await response.json();
  expect(result).toEqual({...proof,setup:{configured:false,offer:{ticket:expect.any(String),publicKey:expect.any(String)}}});
  const input=await sealModelSetup(binding,result.setup.offer,model,apiKey);
  expect(JSON.stringify(input)).not.toContain(apiKey);
  return {binding,sessionId:user.sessionId,input};
 }
 async function offer():Promise<ModelEdit>{
  const response=await request(undefined,undefined,editHeader);
  expect(response.status).toBe(200);
  const {setup}=await response.json();
  expect(setup.configured).toBe(true);
  return setup.edit;
 }
 async function edit(ring:PersonalKeyring,model='deepseek-v4-pro'){
  const input=await sealModelEdit(binding,await offer(),model,replacement,ring);
  return {binding,sessionId:user.sessionId,input};
 }
 async function manage(ring:PersonalKeyring,command:ModelCommand){
  const response=await request(undefined,grant,manageHeader);
  expect(response.status).toBe(200);
  const result=await response.json();
  const management=managementOffer.parse(result.setup.management);
  expect(result).toEqual({...proof,setup:{configured:true,management}});
  const input=await sealModelCommand(binding,management,command,ring);
  return {binding,sessionId:user.sessionId,input};
 }
 return {access,dataDir,directory,fetchSpy,grant,keyStore,prepare,proof,request,service,offer,edit,vault,manage,onChange};
}

it('allows only the HTTP control path and keeps local editing and tests private',()=>{
 for(const method of ['GET','POST']){
  expect(isAllowedPublicRequest(method,path)).toBe(true);
  expect(classifyRemoteRoute(method,path)).toBe('control');
  expect(matchRemoteCall(method,path,{})).toBeNull();
  for(const other of [path+'/test','/api/model-service','/api/model-service/test','/api/model-service/connections'])
   expect(isAllowedPublicRequest(method,other)).toBe(false);
 }
 expect(isAllowedPublicRequest('PUT',path)).toBe(false);
});

it('writes one encrypted default profile, without probing the provider or exposing settings',async()=>{
 const {request,prepare,proof,service,dataDir,keyStore,fetchSpy}=await fixture();
 const probe=vi.spyOn(service,'test'),body=await prepare('deepseek-v4-pro'),other=await prepare();
 const result=await request(body);
 expect(result.status).toBe(200);expect(result.headers.get('cache-control')).toBe('no-store');
 expect(await result.json()).toEqual({configured:true});
 expect((await request(body)).status).toBe(409);
 expect((await request(other)).status).toBe(409);
 expect(await (await request()).json()).toEqual({...proof,setup:{configured:true}});
 const saved=await new ModelStorage(dataDir,keyStore,keeper).read();
 expect(saved?.connections).toEqual([expect.objectContaining({baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-v4-pro',apiKey})]);
 expect(await readFile(modelFile(dataDir,keeper),'utf8')).not.toContain(apiKey);
 expect(probe).not.toHaveBeenCalled();expect(fetchSpy).not.toHaveBeenCalled();
});

it('requires a live account grant on this host, exact session and CSRF, excluding pairs and rooms',async()=>{
 const {request,grant,prepare,directory,access,service}=await fixture();
 const pair=access.pair(access.createInvite().token),foreign=access.accountGrant({...user,accountId:crypto.randomUUID()});
 const sessionId=crypto.randomUUID(),peer=access.accountGrant({...user,sessionId});
 const room=access.pairedRoomGrant({ownerAccountId:user.accountId,sourceHostId:crypto.randomUUID(),
  targetHostId:binding.brainId,sourcePairingHash:'a'.repeat(64),deviceName:'test room'});
 const roomCookie=publicSessionCookie(grant.token).split(';')[0]+'; '+PAIRED_ROOM_SESSION_COOKIE+'='+room.token;
 for(const body of [undefined,{}]){
  expect((await request(body,grant,{Cookie:''})).status).toBe(401);
  expect((await request(body,pair)).status).toBe(403);
  expect((await request(body,foreign)).status).toBe(403);
  expect((await request(body,grant,{Cookie:roomCookie})).status).toBe(403);
 }
 const body=await prepare();
 expect((await request(body,grant,{'X-Butler-Token':'invalid'})).status).toBe(403);
 expect((await request({...body,sessionId})).status).toBe(403);
 expect((await request({...body,sessionId},peer)).status).toBe(403);
 expect((await request({...body,binding:{...binding,brainId:crypto.randomUUID()}})).status).toBe(403);
 directory.registeredBrain.mockResolvedValueOnce({...binding,hostId:crypto.randomUUID()});
 expect((await request(body)).status).toBe(403);
 expect(service.configured()).toBe(false);
 access.revokeAccountGrant(user);
 expect((await request(body)).status).toBe(401);
});

it('rejects plaintext, extra fields, malformed JSON and tampered boxes without reflection or ticket replay',async()=>{
 const {request,prepare,service}=await fixture(),body=await prepare();
 for(const payload of ['{"apiKey":'+apiKey,{...body,apiKey},{...body,input:{...body.input,apiKey}},
  {...body,input:{...body.input,baseUrl:'https://unexpected.invalid'}},{...body,input:{...body.input,model:'custom'}}]){
  const denied=await request(payload);
  expect(denied.status).toBe(400);expect(await denied.text()).not.toContain(apiKey);
 }
 const oversized=await request({apiKey:apiKey.repeat(1024)});
 expect(oversized.status).toBe(413);expect(await oversized.text()).not.toContain(apiKey);
 expect((await request({...body,input:{...body.input,model:'deepseek-v4-pro'}})).status).toBe(400);
 expect((await request(body)).status).toBe(409);
 expect(service.configured()).toBe(false);
});

it('expires outstanding tickets and admits at most one concurrent setup',async()=>{
 const {request,prepare,keyStore}=await fixture(),body=await prepare();
 const clock=vi.spyOn(performance,'now').mockReturnValue(performance.now()+180_000);
 expect((await request(body)).status).toBe(409);
 clock.mockRestore();
 const create=vi.spyOn(keyStore,'create'),a=await prepare(),b=await prepare('deepseek-v4-pro');
 const results=await Promise.all([request(a),request(b)]);
 expect(results.map(result=>result.status).sort()).toEqual([200,409]);
 expect(create).toHaveBeenCalledOnce();
});

it('rolls back the pending write and temporary key if the account is revoked during storage',async()=>{
 const {access,dataDir,keyStore,request,prepare,service}=await fixture(),body=await prepare();
 const create=keyStore.create,remove=vi.spyOn(keyStore,'remove');
 vi.spyOn(keyStore,'create').mockImplementationOnce(async value=>{
  const id=await create(value);access.revokeAccountGrant(user);return id;
 });
 expect((await request(body)).status).toBe(403);
 expect(remove).toHaveBeenCalledOnce();
 expect(existsSync(modelFile(dataDir,keeper))).toBe(false);
 expect(service.configured()).toBe(false);
});

it('invalidates a stale offer after losing and re-establishing custody of an empty profile',async()=>{
 const {directory,service,request,prepare}=await fixture(),body=await prepare();
 directory.registeredBrain.mockResolvedValueOnce({...binding,hostId:crypto.randomUUID()});
 await expect(service.ensureKeeper()).rejects.toMatchObject({status:403});
 await service.ensureKeeper();
 expect((await request(body)).status).toBe(409);
 expect(service.configured()).toBe(false);
});

it('preserves a configuration that appeared while the system key store was busy',async()=>{
 const {dataDir,keyStore,request,prepare}=await fixture(),body=await prepare();
 const file=modelFile(dataDir,keeper),create=keyStore.create,remove=vi.spyOn(keyStore,'remove');
 vi.spyOn(keyStore,'create').mockImplementationOnce(async value=>{
  const id=await create(value);await writeFile(file,'other local settings',{mode:0o600});return id;
 });
 expect((await request(body)).status).toBe(409);
 expect(remove).toHaveBeenCalledOnce();
 expect(await readFile(file,'utf8')).toBe('other local settings');
});

it('never treats an unreadable profile as a blank host',async()=>{
 const {dataDir,keyStore,request}=await fixture();
 const file=modelFile(dataDir,keeper),create=vi.spyOn(keyStore,'create');
 await writeFile(file,'malformed-private-fixture',{mode:0o600});
 const result=await request();
 expect(result.status).toBe(503);expect(await result.text()).not.toContain('malformed-private-fixture');
 expect(create).not.toHaveBeenCalled();
 expect(await readFile(file,'utf8')).toBe('malformed-private-fixture');
});

it('does not replace a newer local connection, a disabled one or a previously cleared profile',async()=>{
 const {service,request,prepare}=await fixture(),body=await prepare();
 await service.save({baseUrl:'https://fixture.invalid/anthropic',model:'custom',apiKey:'fixture-existing'});
 expect((await request(body)).status).toBe(409);
 expect(await service.authorizedSnapshot()).toMatchObject({model:'custom',apiKey:'fixture-existing'});
 const {generation,activeId:connectionId}=service.catalog();
 const disabled=await service.change({action:'availability',generation,connectionId,disabled:true});
 expect((await request()).status).toBe(409);
 await service.change({action:'remove',generation:disabled.generation,connectionId});
 expect((await request()).status).toBe(409);
});

it('refuses legacy or managed sources, including a source change after issuing an offer',async()=>{
 const {service,request,prepare,dataDir}=await fixture(),body=await prepare();
 const legacy=modelFile(dataDir);
 await writeFile(legacy,'unclaimed fixture',{mode:0o600});
 expect((await request()).status).toBe(409);
 expect((await request(body)).status).toBe(409);
 expect(await readFile(legacy,'utf8')).toBe('unclaimed fixture');
 await rm(legacy);
 const pending=await prepare();
 service.configureManagedInference({view:()=>({model:'managed',models:[],revision:'fixture'}),check(){},begin:async()=>{throw Error('unexpected call');}});
 expect((await request()).status).toBe(409);
 expect((await request(pending)).status).toBe(409);
 expect(existsSync(modelFile(dataDir,keeper))).toBe(false);
});

const editHeader={'X-Cloustra-Model-Edit':'1'};
const manageHeader={'X-Cloustra-Model-Manage':'1'};

it('discloses only an opt-in active connection offer to the owner, retaining the initial connection id',async()=>{
 const {request,proof,prepare,service}=await fixture();
 const first=await (await request(undefined,undefined,editHeader)).json();
 const {activeId}=service.catalog();
 expect(first.setup).toMatchObject({configured:false,activeId});
 expect((await request(await prepare())).status).toBe(200);
 const {generation}=service.catalog();
 const response=await request(undefined,undefined,editHeader);
 expect(response.headers.get('cache-control')).toBe('no-store');
 expect(await response.json()).toEqual({...proof,setup:{configured:true,edit:{
  activeId,generation,baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',
  offer:{ticket:expect.any(String),publicKey:expect.any(String)},
 }}});
 expect(await (await request()).json()).toEqual({...proof,setup:{configured:true}});
});

const replacement='fixture-updated-model-secret';
function vaultFixture(){
 const dir=privateTemp(join(tmpdir(),'model-edit-vault-'));
 const db=new BrainWebPasswords(dir,binding.accountId,binding.brainId);
 cleanup.push(async()=>{db.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
 return ()=>openPersonalKeyring(binding,db.dispatch({action:'status'}) as WebPasswordStatus,
  'fixture model vault phrase',async op=>db.dispatch(op));
}

it('uses signed management on a host with unclaimed settings and protects an existing disabled or cleared slot',async()=>{
 const {dataDir,request,service,manage,onChange,fetchSpy}=await fixture(),owner=await vaultFixture()();
 const legacy=modelFile(dataDir);
 await writeFile(legacy,'unclaimed fixture',{mode:0o600});
 expect((await request()).status).toBe(409);
 const targets={projects:[{id:'project',name:'Project'}],sessions:[]};
 service.configureWorkspace({targets:()=>targets,session:()=>null});
 const read=async(command:ModelCommand)=>{
  const payload=await manage(owner,command);
  expect(JSON.stringify(payload)).not.toContain(apiKey);
  const response=await request(payload);
  expect(response.status).toBe(200);
  const reply=await response.json();
  expect(JSON.stringify(reply)).not.toContain(apiKey);
  return reply.managed;
 };
 onChange.mockClear();
 const initial=await read({kind:'catalog'});
 expect(initial).toEqual({kind:'catalog',catalog:service.catalog()});
 expect(initial.catalog.legacyPending).toBe(true);
 expect(await read({kind:'targets'})).toEqual({kind:'targets',targets});
 expect(onChange).not.toHaveBeenCalled();
 const {generation,activeId:connectionId}=service.catalog();
 const saved=await read({kind:'change',change:{action:'save',generation,connectionId,
  baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',name:'Primary',apiKey}});
 expect(saved).toEqual({kind:'catalog',catalog:service.catalog(),changed:true});
 expect(onChange).toHaveBeenCalledOnce();
 const disabled=await read({kind:'change',change:{action:'availability',generation:saved.catalog.generation,connectionId,disabled:true}});
 expect(disabled.catalog.connections[0].disabled).toBe(true);
 expect((await request()).status).toBe(409);
 expect((await read({kind:'catalog'})).catalog).toEqual(disabled.catalog);
 const removed=await read({kind:'change',change:{action:'remove',generation:disabled.catalog.generation,connectionId}});
 expect(removed.catalog.activeId).not.toBe(connectionId);
 expect(removed.catalog.connections[0].configured).toBe(false);
 expect((await read({kind:'catalog'})).catalog).toEqual(removed.catalog);
 expect((await request()).status).toBe(409);
 expect(await readFile(legacy,'utf8')).toBe('unclaimed fixture');
 expect(fetchSpy).not.toHaveBeenCalled();
 expect(onChange).toHaveBeenCalledTimes(3);
});

it('lets an edit-capable client claim an empty default without adopting raw legacy data or downgrading unsigned setup',async()=>{
 const {dataDir,request,service,edit}=await fixture(),owner=await vaultFixture()();
 const legacy=modelFile(dataDir);
 await writeFile(legacy,'unclaimed fixture',{mode:0o600});
 expect((await request()).status).toBe(409);
 expect((await request(await edit(owner))).status).toBe(200);
 const {generation,activeId:connectionId}=service.catalog();
 await service.change({generation,connectionId,action:'remove'});
 expect((await request()).status).toBe(409);
 expect((await request(await edit(owner))).status).toBe(200);
 expect((await service.authorizedSnapshot()).apiKey).toBe(replacement);
 expect(await readFile(legacy,'utf8')).toBe('unclaimed fixture');
});

it('requires valid signed single-use management, rejects stale state, and pins only after a successful change',async()=>{
 const {request,manage,service,grant,access,prepare}=await fixture();
 const owner=await vaultFixture()(),another=await vaultFixture()();
 const read=await manage(owner,{kind:'catalog'});
 const peer={...user,sessionId:crypto.randomUUID()};
 expect((await request({...read,sessionId:peer.sessionId},access.accountGrant(peer))).status).toBe(403);
 expect((await request(read)).status).toBe(200);
 expect((await request(read)).status).toBe(409);
 const forged=await manage(owner,{kind:'catalog'});
 expect((await request({...forged,input:{...forged.input,owner:read.input.owner}})).status).toBe(403);
 expect((await request(forged)).status).toBe(409);
 const unsigned=await prepare(),signed=await manage(owner,{kind:'targets'});
 expect((await request({...unsigned,input:{...unsigned.input,ticket:signed.input.ticket}})).status).toBe(409);
 expect((await request({...signed,input:{...signed.input,ticket:unsigned.input.ticket}})).status).toBe(409);
 const {generation,activeId:connectionId}=service.catalog();
 const change:ModelCommand={kind:'change',change:{action:'save',generation,connectionId,
  baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',name:'Primary',apiKey}};
 const stale=await manage(owner,{kind:'catalog'});
 service.configureLifecycle({busy:()=>true,invalidate:async()=>{}});
 const busy=await request(await manage(owner,change));
 expect(busy.status).toBe(409);expect(await busy.json()).toEqual({code:'MODEL_BUSY'});
 service.configureLifecycle({busy:()=>false,invalidate:async()=>{}});
 expect((await request(await manage(another,change))).status).toBe(200);
 expect((await request(stale)).status).toBe(409);
 expect((await request(await manage(owner,{kind:'catalog'}))).status).toBe(403);
 expect((await request(await manage(another,{kind:'catalog'}))).status).toBe(200);
 service.configureManagedInference({view:()=>({model:'managed',models:[],revision:'fixture'}),check(){},begin:async()=>{throw Error();}});
 const managed=await request(undefined,grant,manageHeader);
 expect(managed.status).toBe(409);expect(await managed.json()).toEqual({code:'MODEL_MANAGED'});
});

it('preserves new on-disk settings during first managed save and does not pin a failed writer',async()=>{
 const {dataDir,keyStore,service,request,manage,onChange}=await fixture();
 await service.ensureKeeper();
 const {generation,activeId:connectionId}=service.catalog(),file=modelFile(dataDir,keeper);
 const command:ModelCommand={kind:'change',change:{action:'save',generation,connectionId,
  name:'Primary',baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',apiKey}};
 const create=keyStore.create,remove=vi.spyOn(keyStore,'remove');
 vi.spyOn(keyStore,'create').mockImplementationOnce(async value=>{
  const id=await create(value);await writeFile(file,'other local settings',{mode:0o600});return id;
 });
 const failed=await request(await manage(await vaultFixture()(),command));
 expect(failed.status).toBe(409);expect(await failed.json()).toEqual({code:'MODEL_CHANGED'});
 expect(onChange).not.toHaveBeenCalled();
 expect(remove).toHaveBeenCalledOnce();
 expect(await readFile(file,'utf8')).toBe('other local settings');
 await rm(file);
 expect((await request(await manage(await vaultFixture()(),command))).status).toBe(200);
 expect(onChange).toHaveBeenCalledOnce();
});

it('checks account revocation during a managed save before committing or notifying listeners',async()=>{
 const {access,dataDir,keyStore,request,service,manage,onChange}=await fixture();
 await service.ensureKeeper();
 await service.save({baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',apiKey});
 const {generation,activeId:connectionId}=service.catalog(),file=modelFile(dataDir,keeper);
 const previous=await readFile(file),read=keyStore.read;
 const body=await manage(await vaultFixture()(),{kind:'change',change:{action:'availability',generation,connectionId,disabled:true}});
 vi.spyOn(keyStore,'read').mockImplementationOnce(async id=>{
  const key=await read(id);access.revokeAccountGrant(user);return key;
 });
 expect((await request(body)).status).toBe(403);
 expect(await readFile(file)).toEqual(previous);
 expect(service.configured()).toBe(true);
 expect(onChange).not.toHaveBeenCalled();
});

it('handles full-sized sealed commands and rejects a key pasted in catalog metadata',async()=>{
 const {service,request,manage,onChange}=await fixture(),owner=await vaultFixture()();
 await service.ensureKeeper();
 const {generation,activeId:connectionId}=service.catalog();
 const change={action:'save' as const,generation,connectionId,name:'Primary',baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',apiKey};
 for(const patch of [{name:apiKey},{baseUrl:change.baseUrl+'/'+apiKey},{model:apiKey}]){
  const failed=await request(await manage(owner,{kind:'change',change:{...change,...patch}}));
  expect(failed.status).toBe(400);
  expect(await failed.text()).not.toContain(apiKey);
 }
 expect(onChange).not.toHaveBeenCalled();
 const large=await manage(owner,{kind:'change',change:{...change,apiKey:'密'.repeat(3970)}});
 expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(16384);
 expect((await request(large)).status).toBe(200);
 expect(onChange).toHaveBeenCalledOnce();
});

it('tests only HTTPS services, never reuses a stored key at a new destination, and never probes loopback',async()=>{
 const {service,request,manage,fetchSpy,onChange}=await fixture(),owner=await vaultFixture()();
 await service.ensureKeeper();
 const baseUrl=DEFAULT_MODEL_BASE_URL,model='deepseek-flash';
 await service.save({baseUrl,model,apiKey});
 const {generation,activeId:connectionId}=service.catalog(),probe={baseUrl,model,generation,connectionId};
 onChange.mockClear();
 const other={...probe,baseUrl:'https://models.example.test/new'};
 expect((await request(await manage(owner,{kind:'test',probe:other}))).status).toBe(400);
 expect((await request(await manage(owner,{kind:'change',change:{action:'save',...other,name:'New'}}))).status).toBe(400);
 expect(fetchSpy).not.toHaveBeenCalled();
 fetchSpy.mockResolvedValueOnce(Response.json({type:'message',content:[]}));
 const result=await request(await manage(owner,{kind:'test',probe}));
 expect(await result.json()).toMatchObject({configured:true,managed:{kind:'test',result:{ok:true}}});
 expect(onChange).not.toHaveBeenCalled();
 expect(fetchSpy).toHaveBeenCalledOnce();
 expect(fetchSpy).toHaveBeenCalledWith(baseUrl+'/v1/messages',expect.objectContaining({redirect:'error'}));
 await service.save({baseUrl:'http://127.0.0.1:8900',model,apiKey});
 const local=service.catalog();
 expect((await request(await manage(owner,{kind:'catalog'}))).status).toBe(200);
 const denied=await request(await manage(owner,{kind:'test',probe:{...probe,generation:local.generation,baseUrl:local.connections[0].baseUrl}}));
 expect(denied.status).toBe(400);expect(await denied.json()).toEqual({code:'MODEL_ENDPOINT'});
 expect(fetchSpy).toHaveBeenCalledOnce();
});

it('rotates only the active HTTPS connection and preserves other connections, assignments and metadata',async()=>{
 const {service,request,edit,keyStore,dataDir,fetchSpy,vault}=await fixture();
 await service.ensureKeeper();
 service.configureWorkspace({targets:()=>({projects:[{id:'fixture',name:'Fixture'}],sessions:[]}),session:()=>null});
 const baseUrl='https://models.example.test/provider';
 const first=service.catalog(),connectionId=first.activeId;
 const active=await service.change({action:'save',generation:first.generation,connectionId,baseUrl,model:'previous',apiKey,
  name:'Test Profile',monthlyReminder:900});
 const more=await service.change({action:'save',generation:active.generation,connectionId:null,
  baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',apiKey:'fixture-unrelated',name:'Other Profile'});
 const before=await service.change({action:'assign',generation:more.generation,connectionId,scope:'project',targetId:'fixture'});
 const original=await service.authorizedSnapshot();
 const open=vaultFixture(),owner=await open(),body=await edit(owner,'custom-model-2');
 expect(JSON.stringify(body)).not.toContain(replacement);
 expect(JSON.stringify(body)).not.toContain('custom-model-2');
 const result=await request(body);
 expect(result.status).toBe(200);expect(await result.json()).toEqual({configured:true});
 expect((await request(body)).status).toBe(409);
 const after=service.catalog(),updated=await service.authorizedSnapshot();
 expect(after.activeId).toBe(before.activeId);
 expect(after.connections[0]).toEqual({...before.connections[0],model:'custom-model-2'});
 expect(after.connections[1]).toEqual(before.connections[1]);
 expect(after.assignments).toEqual(before.assignments);
 expect(updated).toMatchObject({baseUrl,model:'custom-model-2',apiKey:replacement});
 expect(updated.revision).not.toBe(original.revision);
 expect((await new ModelStorage(dataDir,keyStore,keeper).read())?.connections[1].apiKey).toBe('fixture-unrelated');
 expect(await readFile(modelFile(dataDir,keeper),'utf8')).not.toContain(replacement);
 expect((await request(await edit(await vaultFixture()()))).status).toBe(403);
 expect((await request(await edit(await open(),'custom-model-3'))).status).toBe(200);
 expect(vault.control.access.ownerSigner).toBeUndefined();
 expect(fetchSpy).not.toHaveBeenCalled();
});

it('binds signed intent to the original ticket, session, active id, generation, destination and encrypted payload',async()=>{
 const {request,prepare,offer,service,access,edit}=await fixture();
 const owner=await vaultFixture()();
 const initial=await prepare();
 expect((await request(initial)).status).toBe(200);
 const body=(input:unknown)=>({binding,sessionId:user.sessionId,input});
 const wrong=await sealModelSetup(binding,(await offer()).offer,'deepseek-v4-pro',replacement);
 expect((await request(body(wrong))).status).toBe(409);
 const sessionId=crypto.randomUUID(),peer=access.accountGrant({...user,sessionId});
 const aliased=await edit(owner),proof=aliased.input.owner;
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
 // A non-canonical spelling of the same DER key must not poison a first pin.
 proof.publicKey=proof.publicKey.slice(0,-3)+alphabet[alphabet.indexOf(proof.publicKey.at(-3)!)+1]+'==';
 expect((await request(aliased)).status).toBe(403);
 const valid=await edit(owner),{owner:signature,...sealed}=valid.input;
 expect((await request({...valid,sessionId},peer)).status).toBe(403);
 for(const payload of [sealed,{...valid.input,apiKey:replacement},{...valid.input,baseUrl:'https://other.example.test/'}]){
  const response=await request(body(payload));
  expect(response.status).toBe(400);expect(await response.text()).not.toContain(replacement);
 }
 const changed={...sealed,owner:signature,box:{...sealed.box,iv:'A'.repeat(16)}};
 expect((await request(body(changed))).status).toBe(403);
 expect((await request(valid)).status).toBe(409);
 const wrongBrain={...binding,brainId:crypto.randomUUID()};
 const switched=await sealModelEdit(wrongBrain,await offer(),'deepseek-flash',replacement,owner);
 expect((await request(body(switched))).status).toBe(400);
 for(const patch of [{baseUrl:'https://other.example.test/'},{activeId:crypto.randomUUID()},{generation:crypto.randomUUID()},{model:'different'}]){
  const forged=await sealModelEdit(binding,{...await offer(),...patch},'deepseek-flash',replacement,owner);
  expect((await request(body(forged))).status).toBe(403);
 }
 expect((await service.authorizedSnapshot()).apiKey).toBe(apiKey);
});

it('rejects a signed replacement missing a new key and never sends the old one to another endpoint',async()=>{
 const {request,prepare,offer,service}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 const owner=await vaultFixture()();
 for(const value of [{model:'custom'},{model:'custom',apiKey:' '},{model:'custom',apiKey:replacement,baseUrl:'https://other.example.test'}]){
  const target=await offer(),{offer:ticket,activeId,generation,baseUrl,model}=target;
  const aad=new TextEncoder().encode(JSON.stringify(['cloustra-model-edit-v1',binding.accountId,binding.brainId,
   activeId,generation,baseUrl,model,ticket.ticket,ticket.publicKey]));
  const sealed={intent:'edit' as const,...await sealFormBytes(ticket,new TextEncoder().encode(JSON.stringify(value)),aad)};
  const input={...sealed,owner:await owner.signModelEdit(target,sealed)};
  expect((await request({binding,sessionId:user.sessionId,input})).status).toBe(400);
 }
 expect(await service.authorizedSnapshot()).toMatchObject({apiKey,baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash'});
});

it('does not issue remote edits for loopback, LAN or IP endpoints',async()=>{
 const {request,service}=await fixture();
 await service.ensureKeeper();
 for(const baseUrl of ['http://127.0.0.1:8900','https://[::1]','https://router.local','https://127.0.0.1','https://private.lan']){
  await service.save({apiKey,baseUrl,model:'custom'});
  expect((await (await request(undefined,undefined,editHeader)).json()).setup).toEqual({configured:true});
 }
});

it('rejects stale edits after another window updates or switches to a managed source',async()=>{
 const {request,prepare,service,edit}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 const owner=await vaultFixture()(),stale=await edit(owner);
 await service.save({apiKey:'fixture-local-change',baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash'});
 expect((await request(stale)).status).toBe(409);
 const pending=await edit(owner);
 service.configureManagedInference({view:()=>({model:'managed',models:[],revision:'fixture'}),check(){},begin:async()=>{throw Error();}});
 expect((await request(undefined,undefined,editHeader)).status).toBe(409);
 expect((await request(pending)).status).toBe(409);
});

it('preserves an external replacement and does not pin a failed edit signer',async()=>{
 const {request,prepare,edit,dataDir,keyStore}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 const body=await edit(await vaultFixture()());
 const path=modelFile(dataDir,keeper),previous=await readFile(path);
 const read=keyStore.read;
 vi.spyOn(keyStore,'read').mockImplementationOnce(async id=>{
  const key=await read(id);await writeFile(path,'different configuration');return key;
 });
 expect((await request(body)).status).toBe(409);
 expect(await readFile(path,'utf8')).toBe('different configuration');
 await writeFile(path,previous);
 expect((await request(await edit(await vaultFixture()()))).status).toBe(200);
});

it('requires the existing owner signer without changing Agent grants, including after a failed attempt',async()=>{
 const {request,prepare,edit,vault,service}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 vault.control.claimKeeper(service.catalog().keeperDigest);
 const owner=await vaultFixture()(),change={kind:'host',enabled:false};
 const call=(value:unknown)=>vault.agentAccess(binding,user.sessionId,value,()=>{});
 const challenge=accessChallenge.parse(await call({action:'challenge',change}));
 const proof=await owner.signAccess(challenge,change,'');
 await call({action:'apply',id:challenge.id,ciphertext:'',...proof});
 const original=await call({action:'status'});
 expect((await request(await edit(await vaultFixture()()))).status).toBe(403);
 expect((await service.authorizedSnapshot()).apiKey).toBe(apiKey);
 expect((await request(await edit(owner))).status).toBe(200);
 expect(vault.control.access.ownerSigner).toBe(proof.publicKey);
 expect(await call({action:'status'})).toEqual(original);
});

it('updates an authenticated migrated binding without adopting or touching its separate legacy file',async()=>{
 const {dataDir,request,edit,keyStore,service}=await fixture();
 const old=modelFile(dataDir);
 await writeFile(old,'old unclaimed fixture',{mode:0o600});
 const settings=new ModelStorage(dataDir,keyStore,keeper);
 await settings.write(initialCollection({baseUrl:DEFAULT_MODEL_BASE_URL,model:'deepseek-flash',apiKey,connectionRevision:'legacy'}));
 expect((await request(await edit(await vaultFixture()()))).status).toBe(200);
 expect((await service.authorizedSnapshot()).apiKey).toBe(replacement);
 expect(await readFile(old,'utf8')).toBe('old unclaimed fixture');
});

it('rechecks the active grant after waiting for storage and never applies an expired or revoked edit',async()=>{
 const {request,prepare,edit,service,keyStore,access}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 const owner=await vaultFixture()(),expired=await edit(owner);
 const clock=vi.spyOn(performance,'now').mockReturnValue(performance.now()+180_000);
 expect((await request(expired)).status).toBe(409);
 clock.mockRestore();
 const pending=await edit(owner),read=keyStore.read;
 vi.spyOn(keyStore,'read').mockImplementationOnce(async id=>{
  const key=await read(id);access.revokeAccountGrant(user);return key;
 });
 expect((await request(pending)).status).toBe(403);
 expect((await service.authorizedSnapshot()).apiKey).toBe(apiKey);
});

it('admits one concurrent signed edit for the same generation',async()=>{
 const {request,prepare,edit,service}=await fixture();
 expect((await request(await prepare())).status).toBe(200);
 const ring=await vaultFixture()();
 const first=await edit(ring,'deepseek-flash'),second=await edit(ring,'deepseek-v4-pro');
 const replies=await Promise.all([request(first),request(second)]);
 expect(replies.map(reply=>reply.status).sort()).toEqual([200,409]);
 const model=replies[0].ok?'deepseek-flash':'deepseek-v4-pro';
 expect(await service.authorizedSnapshot()).toMatchObject({apiKey:replacement,model});
});
