import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,onTestFinished,vi} from 'vitest';
import type {CodexServerConnection,RpcEvent,ServerRpc} from '../src/server/agent-workbench/connection';
import {createAstraPlanner} from '../src/server/travel/astra-planner';

const model='gpt-6.3-astra',threadId='isolated',turnId='first',payload='{"question":"北京到上海"}';
async function fixture(platform:NodeJS.Platform='linux',timeoutMs=3000){
  const root=await mkdtemp(join(tmpdir(),'astra-planner-'));
  onTestFinished(()=>rm(root,{recursive:true,force:true}));
  const signal=new AbortController(),guard=vi.fn(()=>{});
  const calls:{method:string;params:Record<string,unknown>;isolated:boolean}[]=[];
  const replies:Record<string,unknown>={
    'account/read':{account:{type:'chatgpt'}},
    'thread/start':{thread:{id:threadId,ephemeral:true},model,modelProvider:'openai',reasoningEffort:'low',
      sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never',instructionSources:[],runtimeWorkspaceRoots:[]},
    'turn/start':{turn:{id:turnId}},
  };
  let emit:(event:RpcEvent)=>void=()=>{},notify!:()=>void;
  const ready=new Promise<void>(resolve=>{notify=resolve;});
  const reject=vi.fn(),close=vi.fn(),unsubscribe=vi.fn();
  const connect=vi.fn((options:ConstructorParameters<typeof CodexServerConnection>[0]):ServerRpc=>({
    async request<T>(method:string,params:Record<string,unknown>={}){
      calls.push({method,params,isolated:!!options.home});
      if(method==='turn/start')setImmediate(notify);
      if(replies[method] instanceof Error)throw replies[method];
      return replies[method] as T;
    },
    onEvent(callback){emit=callback;return unsubscribe;},reject,respond:vi.fn(),close,
  }));
  const catalog=vi.fn(async()=>({models:[{slug:model,supported_reasoning_levels:[{effort:'low'}]}]}));
  const environment={CODEX_HOME:join(root,'host'),HTTPS_PROXY:'http://127.0.0.1:1',OPENAI_API_KEY:'test',PRIVATE_TOKEN:'test'};
  const plan=createAstraPlanner(root,()=>'test-codex',{platform,environment,connect,catalog,timeoutMs});
  const start=()=>plan('只输出行程。',payload,signal.signal,guard);
  const event=(method:string,params:Record<string,unknown>={},id?:number)=>emit({id,method,params:{threadId,turnId,...params}});
  const finish=()=>{
    event('item/completed',{item:{type:'agentMessage',text:'{"options":[]}'},turnId});
    event('turn/completed',{turn:{id:turnId,status:'completed'}});
  };
  return {root,signal,guard,connect,catalog,replies,start,ready,calls,event,finish,reject,close,unsubscribe};
}

it('starts a dedicated text-only Astra low worker, binds one turn and removes its private state',async()=>{
  const f=await fixture(),result=f.start();
  await f.ready;
  const options=f.connect.mock.calls[0][0];
  expect(options.home).not.toBe(options.env?.CODEX_HOME);
  expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
  expect(options.env).not.toHaveProperty('PRIVATE_TOKEN');
  expect(f.calls.map(call=>call.method)).toEqual(['account/read','thread/start','turn/start']);
  const thread=f.calls[1].params;
  expect(thread).toMatchObject({
    model,modelProvider:'openai',allowProviderModelFallback:false,baseInstructions:'只输出行程。',
    approvalPolicy:'never',sandbox:'read-only',ephemeral:true,dynamicTools:[],environments:[],selectedCapabilityRoots:[],runtimeWorkspaceRoots:[],
    config:{model_reasoning_effort:'low',web_search:'disabled',project_doc_max_bytes:0,history:{persistence:'none'},
      features:{shell_tool:false,unified_exec:false,apps:false,plugins:false,memories:false,hooks:false,goals:false,
        multi_agent:false,view_image:false,code_mode:false,image_generation:false,skip_host_skill_discovery:true}},
  });
  expect(await readdir(thread.cwd as string)).toEqual([]);
  const path=(thread.config as {model_catalog_json:string}).model_catalog_json;
  expect(JSON.parse(await readFile(path,'utf8')).models).toEqual([expect.objectContaining({
    slug:model,shell_type:'disabled',node_repl_disabled:true,apply_patch_tool_type:null,supports_search_tool:false,
    experimental_supported_tools:[],input_modalities:['text'],
  })]);
  expect(f.calls[2].params).toEqual({threadId,model,effort:'low',environments:[],input:[{type:'text',text:payload}]});
  f.event('item/completed',{item:{type:'reasoning'}});
  f.event('item/completed',{item:{type:'agentMessage',phase:'commentary',text:'progress'}});
  f.event('turn/completed',{threadId:'other',turn:{id:'other',status:'failed'}});
  f.finish();
  await expect(result).resolves.toBe('{"options":[]}');
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(await readdir(f.root)).toEqual([]);
});

it('refreshes Windows login before acquiring its isolated reference, with no itinerary on the account client',async()=>{
  const f=await fixture('win32'),result=f.start();
  await f.ready;f.finish();await result;
  expect(f.calls.filter(c=>!c.isolated)).toEqual([false,true].map(refreshToken=>({
    method:'account/read',params:{refreshToken},isolated:false,
  })));
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(f.connect.mock.calls[1][0].home).toBe(join(f.root,'codex-home'));
});

it('refuses unavailable low effort before connecting',async()=>{
  const f=await fixture();
  f.catalog.mockResolvedValue({models:[{slug:model,supported_reasoning_levels:[{effort:'high'}]}]});
  await expect(f.start()).rejects.toMatchObject({status:503,message:expect.stringContaining('低档')});
  expect(f.connect).not.toHaveBeenCalled();
});

it.each([
  {model:'gpt-6.2-astra'},{modelProvider:'other'},{reasoningEffort:'medium'},{reasoningEffort:null},
  {thread:{id:threadId,ephemeral:false}},{instructionSources:['private/AGENTS.md']},{runtimeWorkspaceRoots:['private']},
  {sandbox:{type:'readOnly',networkAccess:true}},{sandbox:{type:'workspaceWrite',networkAccess:false}},{approvalPolicy:'on-request'},
])('withholds the question when the thread acknowledges %j',async(change)=>{
  const f=await fixture();
  Object.assign(f.replies['thread/start'] as object,change);
  await expect(f.start()).rejects.toMatchObject({status:503});
  expect(f.calls.map(c=>c.method)).toEqual(['account/read','thread/start']);
  expect(f.close).toHaveBeenCalledOnce();
});

it('rejects a non-ChatGPT login and never exposes native errors',async()=>{
  const f=await fixture();
  f.replies['account/read']={account:{type:'apiKey'}};
  await expect(f.start()).rejects.toThrow('登录');
  f.replies['account/read']=Error('401 with sensitive credential');
  await expect(f.start()).rejects.toMatchObject({status:503,message:expect.not.stringContaining('sensitive')});
  expect(f.calls.map(c=>c.method)).toEqual(['account/read','account/read']);
});

it('rechecks authorization before sending and propagates revocation',async()=>{
  const f=await fixture(),denied=Object.assign(Error('revoked'),{status:403});
  f.guard.mockImplementation(()=>{if(f.calls.some(c=>c.method==='thread/start'))throw denied;});
  await expect(f.start()).rejects.toBe(denied);
  expect(f.calls.some(c=>c.method==='turn/start')).toBe(false);
});

it.each(['item/tool/call','item/started','model/rerouted','error','$disconnected','turn/started'])('stops on %s without retrying or returning partial output',async method=>{
  const f=await fixture(),result=f.start();
  await f.ready;
  f.event('item/completed',{item:{type:'agentMessage',text:'partial'}});
  f.event(method,{error:{message:'sensitive data'},willRetry:true,item:{type:'commandExecution'},turn:{id:turnId,effort:'high'}},
    method==='item/tool/call'?5:undefined);
  await expect(result).rejects.toMatchObject({status:503,message:expect.not.stringContaining('sensitive')});
  if(method==='item/tool/call')expect(f.reject).toHaveBeenCalledOnce();
  expect(f.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
  expect(f.close).toHaveBeenCalledOnce();
});

it('does not accept completion before the matching turn acknowledgement',async()=>{
  const f=await fixture();
  let ack!:(a:unknown)=>void;
  f.replies['turn/start']=new Promise(resolve=>{ack=resolve;});
  const result=f.start();
  await f.ready;f.finish();
  ack({turn:{id:turnId,model:'different'}});
  await expect(result).rejects.toThrow('低档');
});

it('interrupts only its own turn on cancellation and refuses a concurrent request',async()=>{
  const f=await fixture(),result=f.start();
  await f.ready;await expect(f.start()).rejects.toMatchObject({status:409});
  f.replies['turn/interrupt']=Error('native failure');
  f.signal.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  expect(f.calls.at(-1)).toMatchObject({method:'turn/interrupt',params:{threadId,turnId}});
  await expect(f.start()).rejects.toMatchObject({name:'AbortError'});
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledOnce();
  expect(await readdir(f.root)).toEqual([]);
});

it('cancels a stalled turn acknowledgement without inventing a turn ID',async()=>{
  const f=await fixture();
  f.replies['turn/start']=new Promise(()=>{});
  const result=f.start();
  await f.ready;f.signal.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  expect(f.calls.at(-1)?.method).toBe('turn/start');
  expect(f.close).toHaveBeenCalledOnce();
});

it('discards the answer if access was revoked during inference',async()=>{
  const f=await fixture(),result=f.start();
  await f.ready;
  f.guard.mockImplementation(()=>{throw Object.assign(Error('revoked'),{status:403});});
  f.finish();
  await expect(result).rejects.toMatchObject({status:403});
  expect(f.close).toHaveBeenCalledOnce();
});

it('bounds a stalled startup, closes the client and releases the busy flag',async()=>{
  const f=await fixture('linux',250);
  f.replies['account/read']=new Promise(()=>{});
  await expect(f.start()).rejects.toMatchObject({status:504});
  expect(f.close).toHaveBeenCalledOnce();
  f.replies['account/read']={account:null};
  await expect(f.start()).rejects.toThrow('登录');
});
