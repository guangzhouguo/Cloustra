import {randomUUID} from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexSessionSettingsService } from '../src/server/codex-settings';
import type {ServerCatalog} from '../src/shared/agent-workbench';

const threadId='11111111-1111-4111-8111-111111111111';
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
const model=(name:string,efforts=['low','high'],defaultEffort='low')=>({id:`id-${name}`,model:name,displayName:`Native ${name}`,description:'Native model',hidden:false,isDefault:name==='original',defaultReasoningEffort:defaultEffort,supportedReasoningEfforts:efforts.map(reasoningEffort=>({reasoningEffort,description:`Native ${reasoningEffort}`}))});
function fixture(options:{wrongThread?:boolean;lost?:boolean;readbackWrong?:boolean;noApply?:boolean;catalog?:unknown[];archived?:boolean;inferenceCatalog?:(id:string)=>Promise<ServerCatalog|null>}={}) {
  const codexHome=mkdtempSync(join(tmpdir(),'butler-settings-'));homes.push(codexHome);
  const state={id:threadId,model:'original',reasoningEffort:'high',approvalPolicy:'on-request',permissions:'workspace-write',serviceTier:'priority',collaborationMode:{mode:'plan'},status:{type:'active'},turns:[]};
  const calls:Array<{method:string;params:unknown}>=[];const subscriptions:string[]=[];let wrote=false,subscribed=false;
  const bridge={status:async()=>({state:'ready' as const,canSend:true,reason:'ready'}),subscribeThread:async(id:string)=>{subscriptions.push(id);if(id!==threadId)throw Error('wrong subscription');subscribed=true;},onEvent:()=>()=>{},request:async<T>(method:string,params:unknown):Promise<T>=>{
    calls.push({method,params});
    if(method==='model/list')return {data:options.catalog??[model('original'),model('next',['low','medium'],'medium')],nextCursor:null} as T;
    if(method==='thread/read')return {thread:{...state,id:options.wrongThread||wrote&&options.readbackWrong?'wrong-thread':threadId}} as T;
    if(method==='thread/settings/update'){
      if(!subscribed)throw Error('must subscribe original thread first');
      const p=params as {threadId:string;model?:string;effort?:string};
      if(p.threadId!==threadId)throw Error('wrong update');
      wrote=true;if(!options.noApply){if(p.model)state.model=p.model;if(p.effort)state.reasoningEffort=p.effort;}
      if(options.lost)throw Object.assign(Error('response lost'),{outcome:'unknown'});
      return {} as T;
    }
    throw Error(`unexpected ${method}`);
  }};
  const service=new CodexSessionSettingsService({bridge,codexHome,inferenceCatalog:options.inferenceCatalog,assertThread:async()=>{if(options.archived)throw Object.assign(Error('archived'),{status:409});}});
  return {service,state,calls,bridge,codexHome,subscriptions};
}

describe('original Codex session model settings',()=>{
  it('checks each caller and keeps in-flight settings scoped to the thread',async()=>{
    const {bridge,codexHome}=fixture();
    let checks=0;
    const service=new CodexSessionSettingsService({bridge,codexHome,assertThread:async()=>{
      if(++checks===2)throw Error('archived');
    }});
    const results=await Promise.allSettled([service.list(threadId),service.list(threadId),service.list(randomUUID())]);
    expect(results[0]).toMatchObject({status:'fulfilled',value:{threadId}});
    expect(results[1]).toMatchObject({status:'rejected',reason:{message:'archived'}});
    expect(results[2]).toMatchObject({status:'rejected',reason:{message:'wrong subscription'}});
  });
  it('uses the bound Mini catalog and its efforts while changing the same original native thread',async()=>{
    const {service,state,calls}=fixture({inferenceCatalog:async id=>{
      expect(id).toBe(threadId);
      return {connected:true,account:'chatgpt',source:'owner-brain',error:'',models:[{id:'mini-next',name:'Mini next',efforts:['low','max','ultra'],defaultEffort:'ultra',isDefault:true}]};
    }});
    const before=await service.list(threadId);
    expect(before.model).toBe('original');
    expect(before.models.map(m=>[m.model,m.supportedReasoningEfforts.map(e=>e.reasoningEffort)])).toEqual([['mini-next',['low','max','ultra']]]);
    expect(calls.some(c=>c.method==='model/list')).toBe(false);
    const result=await service.update(threadId,{model:'mini-next',revision:before.revision});
    expect(result).toMatchObject({status:'updated',settings:{threadId,model:'mini-next',reasoningEffort:'ultra'}});
    expect(state).toMatchObject({id:threadId,approvalPolicy:'on-request',permissions:'workspace-write',status:{type:'active'}});
    expect(calls.filter(c=>c.method==='thread/settings/update')).toEqual([{method:'thread/settings/update',params:{threadId,model:'mini-next',effort:'ultra'}}]);
  });
  it('uses the admitted group pool catalog for an ordinary thread without owner-subscription provenance',async()=>{
    const {service,calls}=fixture({inferenceCatalog:async()=>({source:'group-pool',connected:true,account:'chatgpt',error:'',models:[{id:'original',name:'Pool model',efforts:['low','high'],defaultEffort:'low',isDefault:true}]})});
    const view=await service.list(threadId);
    expect(view).toMatchObject({threadId,model:'original',reasoningEffort:'high',canEdit:true,models:[{model:'original',displayName:'Pool model',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]}]});
    await expect(service.update(threadId,{effort:'ultra',revision:view.revision})).rejects.toThrow('不支持');
    expect(calls.some(c=>['model/list','thread/settings/update'].includes(c.method))).toBe(false);
  });
  it('keeps personal catalogs local and never falls back to them when the bound Mini is unavailable',async()=>{
    const personal=fixture({inferenceCatalog:async()=>null});
    expect((await personal.service.list(threadId)).models.map(m=>m.model)).toEqual(['original','next']);
    const managed=fixture({inferenceCatalog:async()=>{throw Error('Mini unavailable');}});
    expect(await managed.service.list(threadId)).toMatchObject({threadId,model:'original',reasoningEffort:'high',models:[],canEdit:false,reason:expect.stringContaining('目录')});
    expect(managed.calls.some(c=>c.method==='model/list'||c.method==='thread/settings/update')).toBe(false);
  });
  it('does not infer the desktop product selection from thread analytics or appearance',async()=>{
    for(const source of [null,'user','aeon','agent_forked_thread','future-source',undefined]){
      const {service,bridge,calls,codexHome}=fixture();const native=bridge.request;
      bridge.request=async<T>(method:string,params:unknown)=>{
        const result=await native<T>(method,params);
        return method==='thread/read'?{thread:{...(result as {thread:object}).thread,...source===undefined?{}:{threadSource:source}}} as T:result;
      };
      writeFileSync(join(codexHome,'.codex-global-state.json'),JSON.stringify({'electron-persisted-atom-state':{['aeon-appearance-v2:'+threadId]:{color:'pink',avatar:'sunglasses'}}}));
      const view=await service.list(threadId);
      expect(view.gptMode).toBeNull();
      expect(view).toMatchObject({model:'original',reasoningEffort:'high',canEdit:true});
      expect(calls.some(call=>call.method==='thread/settings/update')).toBe(false);
    }
  });
  it('subscribes to the original host settings when opening the settings panel',async()=>{
    const {service,subscriptions}=fixture();await service.list(threadId);
    expect(subscriptions).toEqual([threadId]);
  });
  it('matches desktop default effort visibility while preserving the current configured thread value',async()=>{
    const {service,state}=fixture({catalog:[model('original',['low','medium','high','xhigh','max','ultra'])]});
    state.reasoningEffort='xhigh';
    const settings=await service.list(threadId);
    expect(settings.reasoningEffort).toBe('xhigh');
    expect(settings.models[0].supportedReasoningEfforts.map(option=>option.reasoningEffort)).toEqual(['low','medium','high','xhigh','ultra']);
  });
  it('follows desktop effort toggles on each read and rejects disabled choices before a native write',async()=>{
    const {service,state,calls,codexHome}=fixture({catalog:[model('original',['low','medium','high','xhigh','max','ultra'])]});
    const preferenceFile=join(codexHome,'.codex-global-state.json');
    const setEfforts=(efforts:string[])=>writeFileSync(preferenceFile,JSON.stringify({'electron-persisted-atom-state':{'enabled-reasoning-efforts':efforts}}));
    setEfforts(['low','medium','high','xhigh','max']);
    const enabled=await service.list(threadId);
    expect(enabled.models[0].supportedReasoningEfforts.map(option=>option.reasoningEffort)).toEqual(['low','medium','high','xhigh','max']);
    expect((await service.update(threadId,{effort:'max',revision:enabled.revision})).status).toBe('updated');
    setEfforts(['low','medium','high','xhigh','ultra']);
    const disabled=await service.list(threadId);
    expect(disabled.reasoningEffort).toBe('max');
    expect(state.reasoningEffort).toBe('max');
    await expect(service.update(threadId,{effort:'max',revision:disabled.revision})).rejects.toThrow();
    expect(calls.filter(call=>call.method==='thread/settings/update')).toHaveLength(1);
    expect(disabled.models[0].supportedReasoningEfforts.map(option=>option.reasoningEffort)).toEqual(['low','medium','high','xhigh','ultra']);
  });
  it('refuses editable settings when the desktop preference file cannot be verified',async()=>{
    const {service,codexHome,calls}=fixture();
    writeFileSync(join(codexHome,'.codex-global-state.json'),'{truncated');
    await expect(service.list(threadId)).rejects.toThrow('桌面');
    expect(calls.some(call=>call.method==='thread/settings/update')).toBe(false);
  });
  it('reads exact configured settings and native model names without treating an active turn as a settings target',async()=>{
    const {service,calls}=fixture();const view=await service.list(threadId);
    expect(view).toMatchObject({threadId,model:'original',reasoningEffort:'high',canEdit:true,models:[{model:'original',displayName:'Native original'},{model:'next'}]});
    expect(calls.find(call=>call.method==='thread/read')?.params).toEqual({threadId,includeTurns:false});
    expect(calls.find(call=>call.method==='model/list')?.params).toEqual({includeHidden:false,limit:100});
  });
  it('changes only model/effort defaults for the original thread and falls back to the new native default',async()=>{
    const {service,state,calls}=fixture();const before=await service.list(threadId);
    const result=await service.update(threadId,{model:'next',revision:before.revision});
    expect(result.status).toBe('updated');expect(result.settings).toMatchObject({threadId,model:'next',reasoningEffort:'medium'});
    expect(calls.filter(call=>call.method.includes('update'))).toEqual([{method:'thread/settings/update',params:{threadId,model:'next',effort:'medium'}}]);
    expect(state).toMatchObject({approvalPolicy:'on-request',permissions:'workspace-write',serviceTier:'priority',collaborationMode:{mode:'plan'},status:{type:'active'}});
  });
  it('preserves a compatible configured effort during a model change',async()=>{
    const {service,calls}=fixture({catalog:[model('original'),model('next',['high','medium'],'medium')]});
    const before=await service.list(threadId);await service.update(threadId,{model:'next',revision:before.revision});
    expect(calls.find(call=>call.method==='thread/settings/update')?.params).toEqual({threadId,model:'next',effort:'high'});
  });
  it('rejects unsupported model/effort, stale revision, and archived threads before writing',async()=>{
    const {service,state,calls}=fixture();const before=await service.list(threadId);
    await expect(service.update(threadId,{model:'fake',revision:before.revision})).rejects.toThrow();
    await expect(service.update(threadId,{effort:'ultra',revision:before.revision})).rejects.toThrow();
    state.reasoningEffort='low';await expect(service.update(threadId,{effort:'high',revision:before.revision})).rejects.toThrow();
    expect(calls.some(call=>call.method==='thread/settings/update')).toBe(false);
    const archived=fixture({archived:true});await expect(archived.service.list(threadId)).rejects.toThrow('archived');expect(archived.calls).toEqual([]);
  });
  it('does not fabricate defaults for an unknown or unavailable current model',async()=>{
    const {service,state,calls}=fixture();state.model='retired';const before=await service.list(threadId);
    expect(before.model).toBe('retired');expect(before.models.some(item=>item.model==='retired')).toBe(false);
    await expect(service.update(threadId,{effort:'low',revision:before.revision})).rejects.toThrow();
    expect(calls.some(call=>call.method==='thread/settings/update')).toBe(false);
  });
  it('rejects a cross-thread read and refuses to report a cross-thread readback as success',async()=>{
    await expect(fixture({wrongThread:true}).service.list(threadId)).rejects.toThrow();
    const {service}=fixture({readbackWrong:true});const before=await service.list(threadId);
    expect(await service.update(threadId,{effort:'low',revision:before.revision})).toMatchObject({threadId,status:'unknown'});
  });
  it('does not claim success after an empty acknowledgement without matching readback or a lost response',async()=>{
    for(const options of [{noApply:true},{lost:true}]){
      const {service,calls}=fixture(options);const before=await service.list(threadId);
      expect(await service.update(threadId,{effort:'low',revision:before.revision})).toMatchObject({threadId,status:'unknown'});
      expect(calls.filter(call=>call.method==='thread/settings/update')).toHaveLength(1);
    }
  });
  it('follows native catalog pagination and rejects looping cursors',async()=>{
    const {service,bridge:original}=fixture();let page=0;
    const native=original.request;
    original.request=async<T>(method:string,params:unknown)=>method==='model/list'?({data:[model(page++===0?'original':'next')],nextCursor:page===1?'cursor':null} as T):native<T>(method,params);
    expect((await service.list(threadId)).models.map(item=>item.model)).toEqual(['original','next']);
    original.request=async<T>(method:string,params:unknown)=>method==='model/list'?({data:[model('original')],nextCursor:'loop'} as T):native<T>(method,params);
    await expect(service.list(threadId)).rejects.toThrow();
  });
  it('does not mask an archive transition or a provably unsent native write as an uncertain success',async()=>{
    const {service,bridge,calls}=fixture();const before=await service.list(threadId);
    const native=bridge.request;
    bridge.request=async<T>(method:string,params:unknown)=>{
      if(method==='thread/settings/update')throw Object.assign(Error('disconnected before write'),{delivery:'not-sent'});
      return native<T>(method,params);
    };
    await expect(service.update(threadId,{effort:'low',revision:before.revision})).rejects.toThrow('disconnected before write');
    expect(calls.filter(call=>call.method==='thread/settings/update')).toEqual([]);
    let checks=0;const other=fixture();
    const archivedService=new CodexSessionSettingsService({bridge:other.bridge,codexHome:other.codexHome,assertThread:async()=>{if(++checks===3)throw Object.assign(Error('archived during save'),{status:409});}});
    const settings=await archivedService.list(threadId);
    await expect(archivedService.update(threadId,{effort:'low',revision:settings.revision})).rejects.toThrow('archived during save');
    expect(other.calls.some(call=>call.method==='thread/settings/update')).toBe(false);
  });
  it('rejects overlapping writes and serves concurrent reads after the saved settings are visible',async()=>{
    const {service,bridge,calls,subscriptions}=fixture();const before=await service.list(threadId);
    let release!:()=>void;let started!:()=>void;const reached=new Promise<void>(resolve=>{started=resolve;});
    const native=bridge.request;
    bridge.request=async<T>(method:string,params:unknown)=>{
      if(method==='thread/settings/update'){started();await new Promise<void>(resolve=>{release=resolve;});}
      return native<T>(method,params);
    };
    const first=service.update(threadId,{effort:'low',revision:before.revision});await reached;
    await expect(service.update(threadId,{model:'next',revision:before.revision})).rejects.toThrow();
    const count=subscriptions.length,refresh=service.list(threadId);
    await new Promise<void>(resolve=>setImmediate(resolve));
    release();expect(subscriptions).toHaveLength(count);
    expect((await first).status).toBe('updated');expect(calls.filter(call=>call.method==='thread/settings/update')).toHaveLength(1);
    expect((await refresh).reasoningEffort).toBe('low');
  });
  it('drains submitted setting changes before the shared bridge is shut down',async()=>{
    const {service,bridge}=fixture();const before=await service.list(threadId);
    let release!:()=>void;let started!:()=>void;const reached=new Promise<void>(resolve=>{started=resolve;});
    const native=bridge.request;
    bridge.request=async<T>(method:string,params:unknown)=>{
      if(method==='thread/settings/update'){started();await new Promise<void>(resolve=>{release=resolve;});}
      return native<T>(method,params);
    };
    const pending=service.update(threadId,{effort:'low',revision:before.revision});await reached;
    let drained=false;const shutdown=service.drain().then(()=>{drained=true;});
    await Promise.resolve();expect(drained).toBe(false);release();await shutdown;
    expect(drained).toBe(true);expect((await pending).status).toBe('updated');
  });
});

import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {createReceiptResultReader} from '../src/server/remote/receipt-results.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {createCodexSettingsHandlers} from '../src/server/remote/codex.js';
it('recovers the exact unchanged settings-update wrapper and fences later settings changes without a second native update',async()=>{
 const {service,codexHome,calls}=fixture(),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 const receipts=new RemoteReceipts(join(codexHome,'receipt.sqlite'),{resultReader:createReceiptResultReader({dataDir:codexHome,projectRoot:codexHome,codexSettings:service})});
 try{
  const before=await service.list(threadId),call={operation:'codex.updateSettings',params:{id:threadId},query:{},requestId:randomUUID(),body:{revision:before.revision,effort:'low'}},context={accessMode:'public' as const,principal,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
  const execute=createRemoteDispatcher(createCodexSettingsHandlers(service),receipts),first=await execute(call,context);
  expect(first).toMatchObject({status:200,body:{threadId,status:'updated',settings:{reasoningEffort:'low'}}});
  expect(await receipts.lookup(principal,call.requestId)).toEqual(first);expect(await execute(call,context)).toEqual(first);
  expect(calls.filter(value=>value.method==='thread/settings/update')).toHaveLength(1);
  await service.update(threadId,{revision:(await service.list(threadId)).revision,model:'next'});
  expect(await receipts.lookup(principal,call.requestId)).toMatchObject({status:409,body:{state:'uncertain'}});
  expect(await execute(call,context)).toMatchObject({status:409,body:{state:'uncertain'}});expect(calls.filter(value=>value.method==='thread/settings/update')).toHaveLength(2);
 }finally{receipts.close();service.close();}
});
