import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CodexSessionSettingsService} from '../src/server/codex-settings';
import {CodexRpcBridge,type CodexNotification} from '../src/server/codex-bridge';
import {WindowsCodexRpcBridge} from '../src/server/windows-codex-bridge';

const threadId='11111111-1111-4111-8111-111111111111';
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
function fixture({unavailable=false,forbidden=false,noApply=false,lost=false}={}) {
  const codexHome=mkdtempSync(join(tmpdir(),'uw-permission-test-'));homes.push(codexHome);
  const state={thread:{id:threadId,model:'native-model',reasoningEffort:'high',cwd:'/project'},cwd:'/project',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite',networkAccess:false,writableRoots:['/project']},activePermissionProfile:{id:':workspace',extends:null}};
  const writes:Record<string,unknown>[]=[];const resumes:unknown[]=[];const listeners=new Set<(event:CodexNotification)=>void>();
  let duringProfiles:(()=>void)|undefined,duringAssert:(()=>void)|undefined;
  const bridge={status:async()=>({canSend:true,state:'ready' as const,reason:'connected'}),subscribeThread:async(_threadId:string,_onFreshResume?:(result:unknown)=>void)=>{},onEvent:(fn:(event:CodexNotification)=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},request:async<T>(method:string,params:unknown):Promise<T>=>{
    if(method==='thread/read')return structuredClone({thread:state.thread}) as T;
    if(method==='model/list')return {data:[{id:'native',model:'native-model',displayName:'Native',description:'',hidden:false,defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''},{reasoningEffort:'low',description:''}]}],nextCursor:null} as T;
    if(method==='thread/resume'){resumes.push(params);return structuredClone(state) as T;}
    if(method==='permissionProfile/list'){
      duringProfiles?.();
      if(unavailable)throw Object.assign(Error('unsupported'),{code:-32601});
      expect(params).toMatchObject({cwd:'/project'});
      return {data:[{id:':read-only',description:null,allowed:true},{id:':workspace',description:null,allowed:true},{id:':danger-full-access',description:null,allowed:!forbidden}],nextCursor:null} as T;
    }
    if(method==='thread/settings/update'){
      const p=params as Record<string,string>;writes.push(p);expect(p.threadId).toBe(threadId);
      if(!noApply){if(p.permissions)state.activePermissionProfile.id=p.permissions;if(p.approvalPolicy)state.approvalPolicy=p.approvalPolicy;if(p.approvalsReviewer)state.approvalsReviewer=p.approvalsReviewer;if(p.effort)state.thread.reasoningEffort=p.effort;}
      if(lost)throw Object.assign(Error('ack lost'),{delivery:'unknown'});
      return {} as T;
    }
    throw Error(`Unexpected native method: ${method}`);
  }};
  return {service:new CodexSessionSettingsService({bridge,codexHome,assertThread:async()=>{duringAssert?.();}}),bridge,state,writes,resumes,codexHome,
    onProfiles(fn:()=>void){duringProfiles=fn;},onAssert(fn:()=>void){duringAssert=fn;},emit(event:CodexNotification){for(const fn of listeners)fn(event);}};
}

it('shares one live model and permission read for concurrent views, then reads fresh after completion or failure',async()=>{
  const f=fixture(),native=f.bridge.request,calls:string[]=[];
  let broken=false;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    calls.push(method);
    if(broken&&method==='thread/read')throw Error('unavailable');
    return native<T>(method,params);
  };
  const views=await Promise.all(Array.from({length:8},()=>f.service.list(threadId)));
  expect(views.every(v=>v.permissions?.mode==='workspace'&&v.model==='native-model')).toBe(true);
  expect(calls).toEqual(['model/list','thread/read','thread/resume','permissionProfile/list']);
  broken=true;
  await expect(f.service.list(threadId)).rejects.toThrow('unavailable');
  broken=false;
  f.state.activePermissionProfile.id=':read-only';
  expect((await f.service.list(threadId)).permissions?.mode).toBe('read-only');
  expect(f.writes).toHaveLength(0);
});
it.each(['thread/settings/updated','butler/connectionClosed','account/updated','write'])('does not reuse a pending permission read after %s',async change=>{
  const f=fixture(),native=f.bridge.request,before=await f.service.list(threadId);
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;}),blocked=new Promise<void>(resolve=>{release=resolve;});
  let first=true;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    if(first&&method==='permissionProfile/list'){first=false;enter();await blocked;}
    return native<T>(method,params);
  };
  const pending=f.service.list(threadId);
  await entered;
  try {
    if(change==='write')await f.service.update(threadId,{revision:before.revision,permissionMode:'read-only'});
    else {
      f.state.activePermissionProfile.id=':read-only';
      f.emit({method:change,params:change==='thread/settings/updated'?{threadId}:{}});
    }
    expect((await f.service.list(threadId)).permissions?.mode).toBe('read-only');
  } finally {release();await pending;}
});
it('reads effective permissions from native resume without sending overrides',async()=>{
  const f=fixture(),view=await f.service.list(threadId);
  expect(view.permissions).toMatchObject({mode:'workspace',profileId:':workspace',approvalPolicy:'on-request',canEdit:true});
  expect(view.permissions?.options.map(o=>o.id)).toEqual(['read-only','workspace','full-access']);
  expect(f.resumes).toEqual([{threadId,excludeTurns:true}]);expect(f.writes).toEqual([]);
});
it('keeps the original Air thread permissions available when its selected pool has no available models',async()=>{
  const f=fixture({forbidden:true});
  const service=new CodexSessionSettingsService({bridge:f.bridge,codexHome:f.codexHome,assertThread:async id=>expect(id).toBe(threadId),
    inferenceCatalog:async()=>({source:'group-pool',connected:true,account:'chatgpt',error:'',models:[]})});
  const before=await service.list(threadId);
  expect(before).toMatchObject({models:[],canEdit:false,model:'native-model',reasoningEffort:'high',permissions:{mode:'workspace',canEdit:true}});
  expect(before.permissions?.options.map(o=>o.id)).toEqual(['read-only','workspace']);
  expect(f.writes).toEqual([]);expect(f.resumes).toEqual([{threadId,excludeTurns:true}]);
  await expect(service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).rejects.toThrow('不允许');
  await expect(service.update(threadId,{revision:before.revision,effort:'low'})).rejects.toThrow('不可选择');
  expect(f.writes).toEqual([]);
  const saved=await service.update(threadId,{revision:before.revision,permissionMode:'read-only'});
  expect(saved).toMatchObject({status:'updated',settings:{model:'native-model',reasoningEffort:'high',permissions:{mode:'read-only'}}});
  expect(f.writes).toEqual([{threadId,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'}]);
});

it('accepts allowed native profiles when their optional descriptions are omitted',async()=>{
  const f=fixture(),request=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>method==='permissionProfile/list'?{data:[{id:':workspace',allowed:true},{id:':danger-full-access',allowed:true}]} as T:request<T>(method,params);
  const before=await f.service.list(threadId);
  expect(before.permissions).toMatchObject({mode:'workspace',canEdit:true,options:[{id:'workspace'},{id:'full-access'}]});
  expect(await f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).toMatchObject({status:'updated',settings:{permissions:{mode:'full-access'}}});
  expect(f.writes).toEqual([{threadId,permissions:':danger-full-access',approvalPolicy:'never',approvalsReviewer:'user'}]);
});
it('offers host-allowed explicit choices even when the native response has no named active profile',async()=>{
  const f=fixture(),request=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    const result=await request<T>(method,params);
    if(method!=='thread/resume')return result;
    const {activePermissionProfile:_,...runtime}=result as Record<string,unknown>;
    return runtime as T;
  };
  const view=await f.service.list(threadId);
  expect(view.permissions).toMatchObject({profileId:null,canEdit:true});
  expect(view.permissions?.options.map(p=>p.id)).toEqual(['read-only','workspace','full-access']);
  expect(f.writes).toEqual([]);
});
it('recognizes the native effective full-access policy without inventing a named profile',async()=>{
  const f=fixture(),request=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    const result=await request<T>(method,params);
    return method==='thread/resume'?{...result,activePermissionProfile:null,approvalPolicy:'never',approvalsReviewer:'user',sandbox:{type:'dangerFullAccess'}} as T:result;
  };
  const view=await f.service.list(threadId);
  expect(view.permissions).toMatchObject({profileId:null,mode:'full-access',approvalPolicy:'never',canEdit:true});
  expect(f.writes).toEqual([]);
});
it('confirms an explicit full-access selection from effective policy when native readback omits the profile',async()=>{
  const f=fixture(),request=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    const result=await request<T>(method,params);
    if(method!=='thread/resume')return result;
    const {activePermissionProfile:_,...runtime}=result as Record<string,unknown>;
    return {...runtime,...f.state.activePermissionProfile.id===':danger-full-access'?{sandbox:{type:'dangerFullAccess'}}:{}} as T;
  };
  const before=await f.service.list(threadId);
  expect(before.permissions).toMatchObject({mode:null,canEdit:true});
  const result=await f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'});
  expect(result).toMatchObject({status:'updated',settings:{model:'native-model',reasoningEffort:'high',permissions:{mode:'full-access',profileId:null,approvalPolicy:'never'}}});
});
it('does not label an auto-reviewed or partially confirmed sandbox as full access',async()=>{
  const f=fixture(),request=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    const result=await request<T>(method,params);
    return method==='thread/resume'?{...result,activePermissionProfile:null,approvalPolicy:'never',approvalsReviewer:'auto_review',sandbox:{type:'dangerFullAccess'}} as T:result;
  };
  expect((await f.service.list(threadId)).permissions).toMatchObject({mode:null,profileId:null});
  expect(f.writes).toEqual([]);
});
it('changes only this thread permission preset and verifies the native readback',async()=>{
  const f=fixture(),before=await f.service.list(threadId);
  const result=await f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'});
  expect(result).toMatchObject({status:'updated',settings:{model:'native-model',reasoningEffort:'high',permissions:{mode:'full-access',approvalPolicy:'never'}}});
  expect(f.writes).toEqual([{threadId,permissions:':danger-full-access',approvalPolicy:'never',approvalsReviewer:'user'}]);
  const reduced=await f.service.update(threadId,{revision:result.settings!.revision,permissionMode:'read-only'});
  expect(reduced).toMatchObject({status:'updated',settings:{permissions:{mode:'read-only',approvalPolicy:'on-request'}}});
  expect(f.writes[1]).toEqual({threadId,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'});
});
it('does not offer or submit a profile blocked by the native host',async()=>{
  const f=fixture({forbidden:true}),before=await f.service.list(threadId);
  expect(before.permissions?.options.some(o=>o.id==='full-access')).toBe(false);
  await expect(f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).rejects.toThrow();expect(f.writes).toEqual([]);
});
it('rejects stale permission revisions after the desktop changes approval routing',async()=>{
  const f=fixture(),before=await f.service.list(threadId);f.state.approvalsReviewer='auto_review';
  await expect(f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).rejects.toThrow();expect(f.writes).toEqual([]);
});
it.each(['profiles','final-assert'])('rejects a desktop settings change during permission preflight at %s',async stage=>{
  const f=fixture(),before=await f.service.list(threadId);
  const change=()=>{f.state.activePermissionProfile.id=':read-only';f.emit({method:'thread/settings/updated',params:{threadId}});};
  if(stage==='profiles')f.onProfiles(change);
  else {let checks=0;f.onAssert(()=>{if(++checks===2)change();});}
  await expect(f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).rejects.toMatchObject({status:409});
  expect(f.writes).toEqual([]);expect(f.state.activePermissionProfile.id).toBe(':read-only');
});
it.each([['Mac',CodexRpcBridge],['Windows',WindowsCodexRpcBridge]] as const)('rejects a desktop change during the bridge status check in %s',async(_platform,Bridge)=>{
  const f=fixture(),before=await f.service.list(threadId),native=f.bridge.request;
  f.bridge.request=async<T>(method:string,params:unknown,...options:unknown[]):Promise<T>=>{
    if(method!=='thread/settings/update')return native<T>(method,params);
    const transport=Object.assign(Object.create(Bridge.prototype),{status:async()=>{await Promise.resolve();f.state.activePermissionProfile.id=':read-only';f.emit({method:'thread/settings/updated',params:{threadId}});return {canSend:true};},rpc:()=>native<T>(method,params)});
    return Reflect.apply(Bridge.prototype.request,transport,[method,params,...options]);
  };
  await expect(f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).rejects.toMatchObject({status:409,delivery:'not-sent'});
  expect(f.writes).toEqual([]);expect(f.state.activePermissionProfile.id).toBe(':read-only');
});
it.each([{noApply:true},{lost:true}])('does not claim success from an unconfirmed permission write: %j',async options=>{
  const f=fixture(options),before=await f.service.list(threadId);
  expect(await f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'})).toMatchObject({status:'unknown'});expect(f.writes).toHaveLength(1);
});
it('keeps model settings usable when native permission capability is unavailable',async()=>{
  const f=fixture({unavailable:true}),before=await f.service.list(threadId);
  expect(before.permissions).toMatchObject({canEdit:false,options:[]});
  expect(await f.service.update(threadId,{revision:before.revision,effort:'low'})).toMatchObject({status:'updated'});
  expect(f.writes).toEqual([{threadId,effort:'low'}]);
});
it('shows custom permissions honestly and preserves them during a model-only change',async()=>{
  const f=fixture();f.state.activePermissionProfile.id='company-profile';f.state.approvalPolicy='never';
  const before=await f.service.list(threadId);expect(before.permissions).toMatchObject({mode:null,profileId:'company-profile',approvalPolicy:'never'});
  expect(await f.service.update(threadId,{revision:before.revision,effort:'low'})).toMatchObject({status:'updated',settings:{permissions:{profileId:'company-profile'}}});
  expect(f.writes).toEqual([{threadId,effort:'low'}]);
});

it('keeps the group catalog visible and restores the original thread through its selected pool',async()=>{
  const f=fixture(),request=f.bridge.request;
  const missing=Object.assign(Error('原会话的权限设置需要确认。'),{reason:'native-permissions-required',delivery:'not-sent'});
  let needsConfirmation=true;
  const recoveries:unknown[]=[],personalReads:string[]=[];
  f.bridge.subscribeThread=async()=>{if(needsConfirmation)throw missing;};
  f.bridge.request=async<T>(method:string,params:unknown,options?:{inferenceSource?:string;requireManagedRoute?:true})=>{
    const args=params as Record<string,unknown>;
    if(method==='model/list')personalReads.push(method);
    if(method==='thread/read')return {thread:{...f.state.thread,status:{type:'idle'}}} as T;
    if(method==='thread/resume'&&args.permissions){
      recoveries.push({args,options});
      if(options?.inferenceSource==='owner-brain')throw Object.assign(Error('A shared pool is selected'),{delivery:'not-sent'});
      needsConfirmation=false;f.state.activePermissionProfile.id=String(args.permissions);f.state.approvalPolicy=String(args.approvalPolicy);
    }
    if(method==='thread/resume')return {...await request<object>(method,params),modelProvider:'openai'} as T;
    return request<T>(method,params);
  };
  const service=new CodexSessionSettingsService({codexHome:f.codexHome,bridge:f.bridge,assertThread:async()=>{},
    inferenceCatalog:async()=>({source:'group-pool',connected:true,account:'chatgpt',error:'',models:[{id:'native-model',name:'Pool model',isDefault:true,defaultEffort:'high',efforts:['low','high']}]})});
  try{
    const before=await service.list(threadId);
    expect(before).toMatchObject({model:'native-model',reasoningEffort:'high',models:[{displayName:'Pool model',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}],canEdit:false,permissions:{mode:null,canEdit:true}});
    expect(recoveries).toEqual([]);
    await expect(service.update(threadId,{revision:before.revision,effort:'low'})).rejects.toThrow('单独确认');
    expect(recoveries).toEqual([]);
    const result=await service.update(threadId,{revision:before.revision,permissionMode:'read-only'});
    expect(result).toMatchObject({status:'updated',settings:{canEdit:true,model:'native-model',reasoningEffort:'high',permissions:{mode:'read-only'}}});
    expect(recoveries).toEqual([{args:{threadId,excludeTurns:true,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'},options:expect.objectContaining({requireManagedRoute:true})}]);
    expect(personalReads).toEqual([]);expect(f.writes).toEqual([]);
  }finally{service.close();}
});

it.each([true,false])('allows an owner to restore an unloaded Mini thread with named profile %s even when the model catalog is offline',async namedProfile=>{
  const f=fixture(),rpc=f.bridge.request;
  const missing=Object.assign(Error('原会话的权限设置尚未恢复，请从原生界面打开这条会话一次；未使用默认权限或个人额度。'),{delivery:'not-sent'});
  let cold=true;
  const choices:unknown[]=[];
  f.bridge.subscribeThread=async()=>{if(cold)throw missing;};
  f.bridge.request=async<T>(method:string,params:unknown)=>{
    const p=params as Record<string,unknown>;
    if(method==='model/list'&&cold)throw Error('offline');
    if(method==='thread/read')return {thread:{...f.state.thread,status:{type:cold?'notLoaded':'idle'}}} as T;
    if(method==='thread/resume'&&cold){
      if(!p.permissions)throw missing;
      choices.push(params);cold=false;f.state.activePermissionProfile.id=String(p.permissions);f.state.approvalPolicy=String(p.approvalPolicy);
    }
    if(method==='thread/resume')return {...await rpc<object>(method,params),modelProvider:'openai',...namedProfile?{}:{activePermissionProfile:null,sandbox:{type:'dangerFullAccess'}}} as T;
    return rpc<T>(method,params);
  };
  const before=await f.service.list(threadId);
  expect(before).toMatchObject({canEdit:false,permissions:{canEdit:true,mode:null}});
  expect(choices).toEqual([]);
  await expect(f.service.update(threadId,{revision:before.revision,model:'native-model'})).rejects.toThrow();
  expect(choices).toEqual([]);
  const result=await f.service.update(threadId,{revision:before.revision,permissionMode:'full-access'});
  expect(result).toMatchObject({status:'updated',threadId,settings:{permissions:{mode:'full-access'}}});
  expect(choices).toEqual([{threadId,excludeTurns:true,permissions:':danger-full-access',approvalPolicy:'never',approvalsReviewer:'user'}]);
  expect(f.writes).toEqual([]);
});

it('keeps recovery closed for uncertain deliveries and unrelated native failures',async()=>{
  const f=fixture();
  for(const [message,delivery] of [
    ['原会话的权限设置尚未恢复，请从原生界面打开这条会话一次；未使用默认权限或个人额度。','unknown'],
    ['连接尚未恢复','not-sent'],
  ]){
    f.bridge.subscribeThread=async()=>{throw Object.assign(Error(message),{delivery});};
    await expect(f.service.list(threadId)).rejects.toThrow(message);
    expect(f.resumes).toEqual([]);expect(f.writes).toEqual([]);
  }
});

it.each([['macOS',CodexRpcBridge],['Windows',WindowsCodexRpcBridge]] as const)('uses one fresh native resume for the first permission GET on %s and rereads later changes',async(_platform,Bridge)=>{
  const f=fixture(),request=f.bridge.request;
  const options={dataDir:f.codexHome,expectedCodexHome:f.codexHome};
  const transport=Object.assign(new Bridge(options),{status:f.bridge.status,notify:()=>{},rpc:request,requestOnVerifiedConnection:request});
  f.bridge.subscribeThread=Bridge.prototype.subscribeThread.bind(transport);
  expect((await f.service.list(threadId)).permissions?.mode).toBe('workspace');
  expect(f.resumes).toHaveLength(1);
  f.state.activePermissionProfile.id=':read-only';
  expect((await f.service.list(threadId)).permissions?.mode).toBe('read-only');
  expect(f.resumes).toHaveLength(2);expect(f.writes).toEqual([]);
});

it.each(['active','systemError'])('keeps recovery closed when the original thread reports %s',async status=>{
  const f=fixture(),native=f.bridge.request;
  const missing=Object.assign(Error('需要确认权限'),{delivery:'not-sent',reason:'native-permissions-required'});
  f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
    if(method==='thread/resume')throw missing;
    if(method==='thread/read')return {thread:{...f.state.thread,status:{type:status}}} as T;
    return native<T>(method,params);
  };
  await expect(f.service.list(threadId)).rejects.toBe(missing);
  expect(f.writes).toEqual([]);
});
