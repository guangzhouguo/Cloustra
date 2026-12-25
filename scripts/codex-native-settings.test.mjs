import {it,expect} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {NativeThreadRouting} from './codex-native-routing.mjs';
import {NativeDesktopInference} from '../src/server/brain-inference/native-desktop.ts';
import {CodexSessionSettingsService} from '../src/server/codex-settings.ts';

it('reads Mini choices and persists an explicit full-access choice only for the original native thread',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'native-uw-settings-'));
 const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const state={thread:{id,model:'mini-current',reasoningEffort:'xhigh',cwd:'/receiver/work'},model:'mini-current',modelProvider:'openai',cwd:'/receiver/work',approvalPolicy:'on-request',approvalsReviewer:'user',activePermissionProfile:{id:':workspace'},sandbox:{type:'workspaceWrite',writableRoots:['/receiver/work'],networkAccess:false}};
 const writes=[],loads=[],loaded=new Set();
 const native=async(method,params)=>{
  if(method==='thread/loaded/list')return {data:[...loaded],nextCursor:null};
  if(method==='thread/start'){loaded.add(id);return structuredClone(state);}
  if(method==='thread/read'){expect(params.threadId).toBe(id);return {thread:structuredClone(state.thread)};}
  if(method==='thread/resume'){
   expect(params.threadId).toBe(id);loads.push(structuredClone(params));
   if(!loaded.has(id)&&params.permissions){state.activePermissionProfile.id=params.permissions;state.approvalPolicy=params.approvalPolicy;state.approvalsReviewer=params.approvalsReviewer;}
   loaded.add(id);return structuredClone(state);
  }
  if(method==='permissionProfile/list'){expect(params.cwd).toBe('/receiver/work');return {data:[{id:':read-only',allowed:true},{id:':workspace',allowed:true},{id:':danger-full-access',allowed:true}]};}
  if(method==='thread/settings/update'){
   expect(params.threadId).toBe(id);writes.push(structuredClone(params));
   if(params.model)state.thread.model=state.model=params.model;
   if(params.effort)state.thread.reasoningEffort=params.effort;
   if(params.permissions)state.activePermissionProfile.id=params.permissions;
   if(params.approvalPolicy)state.approvalPolicy=params.approvalPolicy;
   if(params.approvalsReviewer)state.approvalsReviewer=params.approvalsReviewer;
   return {};
  }
  throw Error('Unexpected native RPC '+method);
 };
 let routing=new NativeThreadRouting({directory}),runtime='first';
 const catalog={connected:true,account:'chatgpt',source:'owner-brain',error:'',models:[
  {id:'mini-current',name:'Mini current',efforts:['high','xhigh'],defaultEffort:'high',isDefault:true},
  {id:'mini-next',name:'Mini next',efforts:['low','high','ultra'],defaultEffort:'high',isDefault:false},
 ]};
 let adapter;
 const request=(method,params,options)=>adapter.route(method,params,options,(next,base)=>{options?.beforeSend?.();return routing.request(method,next,native,base);});
 const bridge={request,status:async()=>({canSend:true,state:'ready',reason:''}),subscribeThread:threadId=>request('thread/resume',{threadId,excludeTurns:true}),onEvent:()=>()=>{}};
 adapter=new NativeDesktopInference({directory:join(directory,'inference'),device:{isManaged:async()=>true,policy:()=>({mode:'personal'}),assertPersonal:()=>{},catalog:async()=>catalog,reconcileFinished:async()=>{}},rpc:{request,runtimeIdentity:()=>runtime,coordinated:()=>true,registerRoute:(threadId,base)=>routing.register(threadId,base),routeProof:(threadId,base)=>routing.proof(threadId,base)}});
 const settings=new CodexSessionSettingsService({bridge,codexHome:directory,inferenceCatalog:threadId=>adapter.settingsCatalog(threadId),assertThread:async threadId=>{expect(threadId).toBe(id);}});
 try{
  await request('thread/start',{cwd:'/receiver/work',permissions:':workspace',approvalPolicy:'on-request',approvalsReviewer:'user'},{inferenceSource:'owner-brain'});
  const before=await settings.list(id);
  expect(before.models.map(model=>model.model)).toEqual(['mini-current','mini-next']);
  const model=await settings.update(id,{revision:before.revision,model:'mini-next',effort:'ultra'});
  expect(model).toMatchObject({status:'updated',settings:{threadId:id,model:'mini-next',reasoningEffort:'ultra',permissions:{mode:'workspace'}}});
  const permissions=await settings.update(id,{revision:model.settings.revision,permissionMode:'full-access'});
  expect(permissions).toMatchObject({status:'updated',settings:{permissions:{mode:'full-access'}}});
  expect(writes).toEqual([{threadId:id,model:'mini-next',effort:'ultra'},{threadId:id,permissions:':danger-full-access',approvalPolicy:'never',approvalsReviewer:'user'}]);
  const base=await routing.read(id);
  loaded.clear();loads.length=0;runtime='restarted';routing=new NativeThreadRouting({directory});state.activePermissionProfile.id=':workspace';state.approvalPolicy='on-request';
  const restored=await settings.list(id);
  expect(restored.permissions).toMatchObject({mode:'full-access',approvalPolicy:'never'});
  expect(loads[0]).toMatchObject({threadId:id,permissions:':danger-full-access',approvalPolicy:'never',config:{openai_base_url:base}});
  expect(await routing.read(other)).toBeNull();
 }finally{settings.close();await adapter.close();await rm(directory,{recursive:true,force:true});}
});

it('keeps an unproved hot original intact, then loads that same cold thread once on the selected owner pool',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'native-private-fuel-'));
 const id='11111111-1111-4111-8111-111111111111';
 let loaded=true,runtime='prior-process',mode='group-pool',router=new NativeThreadRouting({directory});
 const policy={thread:{id,model:'mini',cwd:directory},model:'mini',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',activePermissionProfile:{id:':read-only'}};
 const calls=[];
 const native=async(method,params)=>{
  calls.push({method,params});
  if(method==='thread/loaded/list')return {data:loaded?[id]:[],nextCursor:null};
  if(method==='thread/read'||method==='thread/resume'){if(method==='thread/resume')loaded=true;return policy;}
  if(method==='thread/queue/add')return {queued:true};
  if(method==='thread/turns/list')return {data:[],nextCursor:null};
  throw Error('Unexpected RPC '+method);
 };
 const device={isManaged:async()=>true,policy:()=>({mode,poolId:'pool',brainId:mode==='personal'?null:'mini',revision:2,state:'active'}),identity:()=>({accountId:'owner',hostId:'air',brainId:'mini'}),catalog:async()=>mode==='personal'?null:({source:'group-pool',ownerSubscription:true,models:[{id:'mini'}]}),assertPersonal:()=>{throw Error('wrong source');}};
 let adapter;const request=(method,params,options)=>adapter.route(method,params,options,(next,base)=>router.request(method,next,native,base));
 const rpc={request,runtimeIdentity:()=>runtime,coordinated:()=>true,routeProof:(id,base)=>router.proof(id,base),registerRoute:(id,base)=>router.register(id,base)};
 const create=()=>new NativeDesktopInference({directory:join(directory,'inference'),device,rpc});adapter=create();
 try{
  const send=()=>request('thread/queue/add',{threadId:id,text:'next'});
  await expect(send()).rejects.toThrow();expect(calls.filter(c=>c.method==='thread/queue/add'||c.method==='thread/resume')).toEqual([]);
  loaded=false;runtime='next-process';router=new NativeThreadRouting({directory});
  await expect(send()).rejects.toThrow(/权限/);
  await request('thread/resume',{threadId:id,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user',excludeTurns:true});
  expect(calls.filter(c=>c.method==='thread/resume')).toHaveLength(1);
  const base=await router.read(id);expect(calls.find(c=>c.method==='thread/resume').params).toMatchObject({threadId:id,permissions:':read-only',config:{openai_base_url:base}});
  await adapter.close();adapter=create();await expect(send()).resolves.toEqual({queued:true});expect(calls.filter(c=>c.method==='thread/queue/add')).toHaveLength(1);
  mode='personal';await expect(send()).rejects.toThrow();expect(calls.filter(c=>c.method==='thread/queue/add')).toHaveLength(1);
 }finally{await adapter.close();await rm(directory,{recursive:true,force:true});}
});

it.each([true,false])('exposes idle legacy recovery through UW GET and confirms an explicit native read-only choice (cached subscription %s)',async cached=>{
 const {mkdir,writeFile}=await import('node:fs/promises');
 const {default:express}=await import('express');
 const {codexSettingsRoutes}=await import('../src/server/codex-settings.ts');
 const directory=await mkdtemp(join(tmpdir(),'uw-settings-recovery-')),id='11111111-1111-4111-8111-111111111111';
 const path=join(directory,'sessions','rollout-test-'+id+'.jsonl'),base='http://127.0.0.1:43210/'+'b'.repeat(43)+'/v1';
 const router=new NativeThreadRouting({directory,codexHome:directory});
 const applied={cwd:directory,model:'fixture',permission_profile:{type:'disabled'},approval_policy:'never',approvals_reviewer:'user'};
 await mkdir(join(directory,'sessions'));await writeFile(path,[{type:'session_meta',payload:{id}},{type:'event_msg',payload:{type:'thread_settings_applied',thread_id:id,thread_settings:applied}}].map(x=>JSON.stringify(x)+'\n').join(''),{mode:0o600});
 let loaded=false,selected=':workspace';
 const writes=[],native=async(method,params)=>{
  const thread={id,cwd:directory,path,model:'fixture',reasoningEffort:'low',status:{type:loaded?'idle':'notLoaded'}};
  if(method==='thread/loaded/list')return {data:loaded?[id]:[],nextCursor:null};
  if(method==='thread/read')return {thread};
  if(method==='thread/resume'){loaded=true;return {thread,cwd:directory,modelProvider:'openai',activePermissionProfile:{id:selected},sandbox:{type:selected===':read-only'?'readOnly':'workspaceWrite',networkAccess:false},approvalPolicy:'on-request',approvalsReviewer:'user'};}
  if(method==='thread/settings/update'){writes.push(params);selected=params.permissions;return {};}
  if(method==='permissionProfile/list')return {data:[{id:':read-only',allowed:true},{id:':danger-full-access',allowed:false}]};
  if(method==='model/list')return {data:[]};
  throw Error('Unexpected native method '+method);
 };
 const request=(method,params,options)=>{options?.beforeSend?.();return router.request(method,params,native,method==='thread/resume'?base:undefined);};
 const bridge={status:async()=>({canSend:true}),request,onEvent:()=>()=>{},subscribeThread:async()=>{if(!cached)await request('thread/resume',{threadId:id,excludeTurns:true});}};
 const service=new CodexSessionSettingsService({bridge,codexHome:directory,assertThread:async requested=>{expect(requested).toBe(id);}});
 const app=express();app.use(express.json());app.use('/api/apps/codex/sessions',codexSettingsRoutes(service));
 const http=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
 try{
  await expect(request('thread/resume',{threadId:id,excludeTurns:true})).rejects.toMatchObject({reason:'native-permissions-required'});expect(loaded).toBe(true);expect(writes).toEqual([]);
  const url='http://127.0.0.1:'+http.address().port+'/api/apps/codex/sessions/'+id+'/settings',get=await fetch(url);
  expect(get.status).toBe(200);
  const before=await get.json();expect(before.permissions).toMatchObject({mode:null,canEdit:true,options:[{id:'read-only'}]});expect(writes).toEqual([]);
  const post=body=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:before.revision,...body})});
  expect((await post({permissionMode:'full-access'})).status).toBe(400);expect(writes).toEqual([]);
  const save=await post({permissionMode:'read-only'});expect(save.status).toBe(200);
  expect(await save.json()).toMatchObject({status:'updated',settings:{threadId:id,permissions:{mode:'read-only',approvalPolicy:'on-request'}}});
  expect(writes).toEqual([{threadId:id,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'}]);
 }finally{await new Promise(resolve=>http.close(resolve));service.close();await rm(directory,{recursive:true,force:true});}
});
