import {afterEach,expect,it,vi} from 'vitest';import {rmSync} from 'node:fs';import {privateTemp} from './helpers/private-temp';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {OwnedCodexInference} from '../src/server/brain-inference/owned-codex';
import type {ServerRpc} from '../src/server/agent-workbench/connection';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {inferenceDatabase} from '../src/server/brain-inference/database';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
function fixture(engine:ConstructorParameters<typeof OwnedCodexInference>[0]['executable']=()=>'/native/codex'){const directory=privateTemp(join(tmpdir(),'brain-owned-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));const calls:any[]=[],finish=vi.fn(async()=>{});let mode:'personal'|'owner-brain'|'group-pool'='owner-brain';
 const snapshot={thread:{id:'original-native'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite',writableRoots:[directory],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false}};
 const rpc:ServerRpc&{reset:()=>Promise<void>}={request:vi.fn(async(method,params)=>{calls.push({method,params});return snapshot as any;}),onEvent:()=>()=>{},respond:()=>{},reject:()=>{},close:vi.fn(),reset:vi.fn(async()=>{})};
 const create=vi.fn(()=>rpc);
 const owner=new OwnedCodexInference({directory,home:join(directory,'native-home'),executable:engine,device:{identity:()=>({accountId:'account',hostId:'host',brainId:null}),begin:async()=>({policy:{mode,poolId:'pool',brainId:randomUUID(),state:'active',revision:2},connection:mode!=='personal'?{baseUrl:'http://127.0.0.1:43561/v1',model:'fixture',apiKey:'local-capability',protocol:'responses',revision:'owner-2'}:undefined,assertActive:async()=>{},finish})},create});cleanup.push(()=>owner.close());
 return {owner,rpc,calls,create,finish,snapshot,personal:()=>mode='personal',group:()=>mode='group-pool',input:{sessionId:'original-app',nativeThreadId:'original-native',invocationId:randomUUID(),model:'fixture'}};
}
it('explains a missing collaboration runtime before requesting a host lease',async()=>{
 const directory=privateTemp(join(tmpdir(),'missing-receiver-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const begin=vi.fn(async()=>{throw Error('host lease requested');});
 const owner=new OwnedCodexInference({directory,home:directory,executable:()=>null,device:{begin}});
 cleanup.push(()=>owner.close());
 await expect(owner.begin({sessionId:'room',nativeThreadId:null,invocationId:randomUUID(),model:'fixture',requiredSource:'owner-brain',collaborationSession:true})).rejects.toThrow(/协作楼.*组件/);
 expect(begin).not.toHaveBeenCalled();
});
it('refuses an existing original thread without a trusted saved runtime policy before login or model execution',async()=>{
 const f=fixture();await expect(f.owner.begin(f.input)).rejects.toThrow(/原/);expect(f.calls).toHaveLength(0);expect(f.finish).toHaveBeenCalledWith('completed');
});
it('resumes the same native thread with the saved cwd and approval policy using a local capability',async()=>{
 const f=fixture();f.owner.remember('original-app',f.snapshot);const rpc=await f.owner.begin(f.input);expect(rpc).toBe(f.rpc);
 expect(f.calls.map(x=>x.method)).toEqual(['account/login/start','thread/resume']);expect(f.calls[0].params).toEqual({type:'apiKey',apiKey:'local-capability'});
 expect(f.calls[1].params).toMatchObject({threadId:'original-native',cwd:f.snapshot.cwd,approvalPolicy:'on-request',sandbox:'workspace-write'});
 await f.owner.finish('original-app','completed');expect(f.finish).toHaveBeenCalledWith('completed');expect(f.rpc.close).toHaveBeenCalled();
});
it('keeps a personal turn on its original runtime and prevents overlapping ownership',async()=>{
 const f=fixture();f.personal();expect(await f.owner.begin(f.input)).toBeNull();await expect(f.owner.begin({...f.input,invocationId:randomUUID()})).rejects.toThrow();
 await f.owner.finish('original-app','completed');expect(f.calls).toHaveLength(0);expect(f.finish).toHaveBeenCalledWith('completed');
});
it('binds the dedicated original body tool gate to the same local source capability',async()=>{
 const f=fixture();f.owner.remember('original-app',f.snapshot);await f.owner.begin(f.input);
 const options=(f.create.mock.calls as any)[0][0];
 expect(options.args[0]).toBe('--listen');
 expect(options.env.CLOUSTRA_SOURCE_AUTHORIZE_URL).toBeUndefined();expect(options.env.CLOUSTRA_SOURCE_CAPABILITY).toBeUndefined();
 expect(options.env.OPENAI_API_KEY).toBeUndefined();expect(options.env.CODEX_API_KEY).toBeUndefined();
});
it('reconciles the head receipt after the native client stops at response.completed, without another submission',async()=>{
 const dir=privateTemp(join(tmpdir(),'brain-final-receipt-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));let polls=0,submits=0;const jobId=randomUUID();
 const bridge=new OwnerInferenceBridge({directory:dir,pollMs:5,authorize:async()=>{},call:async(op,v)=>{if(op==='submit'){submits++;expect(v.requestId).not.toBe(jobId);return {id:jobId,state:'streaming',cursor:1,hasMore:false,events:[{cursor:1,data:Buffer.from('data: {"type":"response.completed"}\n\n').toString('base64')}]};}polls++;return {id:jobId,state:polls<3?'streaming':'completed',cursor:1,hasMore:false,events:[]};}});cleanup.push(()=>bridge.close());await bridge.listen();
 const invocationId=randomUUID(),c=bridge.bind({invocationId,sessionId:'same',agent:'codex',model:'fixture',sourceRevision:1});
 const response=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input:[]})});
 const reader=response.body!.getReader();await reader.read();await reader.cancel();
 expect(await bridge.settle(invocationId)).toBe(true);expect(submits).toBe(1);expect(polls).toBeGreaterThanOrEqual(3);
});
it('waits for a pending admission on close and releases it without opening a native process',async()=>{
 const directory=privateTemp(join(tmpdir(),'brain-owned-close-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let release!:(v:any)=>void;const admission=new Promise<any>(r=>release=r),create=vi.fn(),finish=vi.fn(async()=>{});
 const owner=new OwnedCodexInference({directory,home:join(directory,'home'),executable:()=>'/native/codex',device:{begin:()=>admission},create});
 const pending=owner.begin({sessionId:'s',nativeThreadId:null,invocationId:randomUUID(),model:'fixture'}).catch(e=>e);let closed=false;const closing=owner.close().then(()=>{closed=true;});
 await Promise.resolve();expect(closed).toBe(false);
 release({policy:{mode:'owner-brain'},connection:{baseUrl:'http://127.0.0.1:43561/v1',model:'fixture',apiKey:'local',protocol:'responses'},finish});
 expect(await pending).toBeInstanceOf(Error);await closing;expect(create.mock.calls.length).toBe(0);expect(finish).toHaveBeenCalledWith('completed');
});

it('follows the current account route on an existing Server thread across restarts',async()=>{
 const directory=privateTemp(join(tmpdir(),'group-owned-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let mode='group-pool',poolId='pool-a',accountId='account-a';
 const finish=vi.fn(async()=>{}),rpc:any={request:vi.fn(async()=>snapshot),onEvent:()=>()=>{},reset:async()=>{},close:()=>{}};
 const snapshot={thread:{id:'original'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'never',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 const create=vi.fn(()=>rpc),options:ConstructorParameters<typeof OwnedCodexInference>[0]={directory,home:join(directory,'home'),executable:()=>'/sealed/body',create,device:{identity:()=>({accountId,hostId:'host',brainId:null}),begin:async()=>({policy:{mode,poolId,brainId:null,state:'active',revision:2} as any,connection:{baseUrl:'http://127.0.0.1:1234/v1',model:'fixture',apiKey:'test-capability',protocol:'responses',revision:'group-2'},assertActive:async()=>{},finish})}};let owner=new OwnedCodexInference(options);cleanup.push(()=>owner.close());
 const input={sessionId:'s',nativeThreadId:null as string|null,invocationId:randomUUID(),model:'fixture'};
 await owner.begin(input);owner.remember('s',snapshot);await owner.finish('s','completed');await owner.close();owner=new OwnedCodexInference(options);input.nativeThreadId='original';
 await owner.begin({...input,invocationId:randomUUID()});await owner.finish('s','completed');expect(create).toHaveBeenCalledTimes(2);
 for(const change of [()=>{poolId='pool-b';},()=>{poolId='pool-a';accountId='account-b';},()=>{accountId='account-a';mode='personal';}]){change();await expect(owner.begin({...input,invocationId:randomUUID()})).resolves.toBe(rpc);await owner.finish('s','completed');}
 expect(create).toHaveBeenCalledTimes(5);
});
it('resumes an existing personal Server thread through the selected host with unchanged permissions',async()=>{
 const f=fixture();f.owner.remember('original-app',f.snapshot);
 f.group();
 await expect(f.owner.begin(f.input)).resolves.toBe(f.rpc);expect(f.create).toHaveBeenCalledOnce();
});

it('resumes an ordinary Server thread on the same owner subscription after restarting the local adapter',async()=>{
 const directory=privateTemp(join(tmpdir(),'private-owner-server-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const nativeThreadId='original-before-selection',snapshot={thread:{id:nativeThreadId},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 let brainId='mini',mode:'group-pool'|'personal'='group-pool';const finish=vi.fn(async()=>{}),request=vi.fn(async()=>snapshot),rpc:any={request,onEvent:()=>()=>{},reset:async()=>{},close:()=>{}};
 const options:ConstructorParameters<typeof OwnedCodexInference>[0]={directory,home:join(directory,'home'),executable:()=>'/sealed/body',create:()=>rpc,
  device:{identity:()=>({accountId:'owner',hostId:'air',brainId}),begin:async()=>({policy:{mode,state:'active',poolId:'selected',brainId:mode==='personal'?null:'mini',revision:3},connection:mode==='personal'?undefined:{baseUrl:'http://127.0.0.1:1234/v1',model:'fixture',apiKey:'cap',protocol:'responses',revision:'group-3'},assertActive:async()=>{},finish})}};
 let owner=new OwnedCodexInference(options);owner.remember('session',snapshot);await owner.close();owner=new OwnedCodexInference(options);cleanup.push(()=>owner.close());
 const input={sessionId:'session',nativeThreadId,invocationId:randomUUID(),model:'fixture',requiredSource:'owner-brain' as const};
 await expect(owner.begin(input)).resolves.toBe(rpc);expect(request).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:nativeThreadId,cwd:directory,approvalPolicy:'on-request',sandbox:'read-only'}));
 await owner.finish('session','completed');request.mockClear();brainId='replacement';
 await expect(owner.begin({...input,invocationId:randomUUID()})).resolves.toBe(rpc);await owner.finish('session','completed');request.mockClear();
 brainId='mini';mode='personal';
 await expect(owner.begin({...input,requiredSource:undefined,invocationId:randomUUID()})).resolves.toBeNull();expect(request).not.toHaveBeenCalled();
});

it('returns an ordinary team pool thread to its original runtime only after explicit selection on the same device',async()=>{
 const directory=privateTemp(join(tmpdir(),'server-native-choice-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let mode:'personal'|'group-pool'='group-pool',hostId='air';
 const snapshot={thread:{id:'same-native'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 const create=vi.fn(()=>({request:async()=>snapshot,reset:async()=>{},onEvent:()=>()=>{},close:()=>{}} as any));
 const owner=new OwnedCodexInference({directory,home:join(directory,'home'),executable:()=>'/fixture',create,device:{
  identity:()=>({accountId:'owner',hostId,brainId:null}),
  begin:async()=>({policy:{deviceId:hostId,mode,brainId:null,...mode==='group-pool'?{poolId:'pool'}:{},state:'active',revision:3},
   connection:mode==='group-pool'?{baseUrl:'http://127.0.0.1:1234/v1',apiKey:'fixture',model:'fixture',protocol:'responses',revision:'group-3'}:undefined,assertActive:async()=>{},finish:async()=>{}})
 }});cleanup.push(()=>owner.close());
 const input={sessionId:'original',nativeThreadId:null as string|null,invocationId:randomUUID(),model:'fixture'};
 await owner.begin(input);owner.remember('original',snapshot);await owner.finish('original','completed');
 mode='personal';input.nativeThreadId='same-native';hostId='other';
 await expect(owner.begin({...input,invocationId:randomUUID()})).resolves.toBeNull();await owner.finish('original','completed');
 hostId='air';await expect(owner.begin({...input,invocationId:randomUUID()})).resolves.toBeNull();
 expect(create).toHaveBeenCalledTimes(1);await owner.finish('original','completed');
});

it.each([false,true])('adopts an existing ordinary Server thread only on its receiver and follows negotiated instant choices (instant=%s)',async instant=>{
 const directory=privateTemp(join(tmpdir(),'server-chatpool-adopt-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const snapshot={thread:{id:'original'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'never',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 let deviceId='other',poolId='chat-pool',accountId='first';
 const rpc:any={request:vi.fn(async()=>snapshot),reset:async()=>{},close:()=>{}};
 const owner=new OwnedCodexInference({directory,home:directory,executable:()=>'/fixture',create:()=>rpc,device:{
  identity:()=>({accountId,hostId:'air',brainId:null}),begin:async()=>({...instant?{sourceDevice:{accountId,hostId:'air'}}:{},policy:{mode:'group-pool',state:'active',revision:3,deviceId,poolId,brainId:null},
   connection:{baseUrl:'http://127.0.0.1:1234/v1',model:'fixture',apiKey:'cap',protocol:'responses',revision:'group-3'},assertActive:async()=>{},finish:async()=>{}})
 }});cleanup.push(()=>owner.close());owner.remember('s',snapshot);const start=()=>owner.begin({sessionId:'s',nativeThreadId:'original',model:'fixture',invocationId:randomUUID()});
 await expect(start()).resolves.toBe(rpc);await owner.finish('s','completed');deviceId='air';await expect(start()).resolves.toBe(rpc);
 expect(rpc.request).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'original'}));
 await owner.finish('s','completed');poolId='other-pool';accountId='second';
 await expect(start()).resolves.toBe(rpc);
});

it('restores the original collaborative Server thread on its verified owner head after a legacy group turn',async()=>{
 const directory=privateTemp(join(tmpdir(),'room-owner-history-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const snapshot={thread:{id:'original'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 let head='mini',account='owner',scoped=false;
 const rpc={request:vi.fn(async()=>snapshot),onEvent:()=>()=>{},reset:async()=>{},close:()=>{}} as any;
 const options:ConstructorParameters<typeof OwnedCodexInference>[0]={directory,home:directory,executable:()=>'/fixture',create:()=>rpc,device:{
  identity:()=>({accountId:account,hostId:'air',brainId:head}),
  begin:async()=>({policy:scoped?{mode:'owner-brain',brainId:head,state:'active',revision:4}:{mode:'group-pool',deviceId:'air',brainId:null,poolId:'old-group',state:'active',revision:3},
   connection:{baseUrl:'http://127.0.0.1:1234/v1',model:'fixture',apiKey:'cap',protocol:'responses',revision:scoped?'owner-4':'group-3'},assertActive:async()=>{},finish:async()=>{}})}};
 let owner=new OwnedCodexInference(options);cleanup.push(()=>owner.close());
 const input={sessionId:'room-worker',model:'fixture'};
 await owner.begin({...input,nativeThreadId:null,invocationId:randomUUID()});owner.remember(input.sessionId,snapshot);
 await owner.finish(input.sessionId,'completed');await owner.close();owner=new OwnedCodexInference(options);scoped=true;
 const start=()=>owner.begin({...input,nativeThreadId:'original',invocationId:randomUUID(),requiredSource:'owner-brain',collaborationSession:true});
 account='owner';
 await expect(start()).resolves.toBe(rpc);
 expect(rpc.request).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'original',approvalPolicy:'on-request',sandbox:'read-only'}));
 await owner.finish(input.sessionId,'completed');await owner.close();owner=new OwnedCodexInference(options);
 head='replacement-host';await expect(start()).resolves.toBe(rpc);await owner.finish(input.sessionId,'completed');
});

it.each(['account','host','brain'] as const)('uses current admitted %s after reopening a legacy collaboration binding',async changed=>{
 const directory=privateTemp(join(tmpdir(),'room-current-source-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const legacy=inferenceDatabase(directory,'owned-codex-policy.sqlite');
 legacy.exec('CREATE TABLE collaboration_hosts(sessionId TEXT PRIMARY KEY,accountId TEXT NOT NULL,hostId TEXT NOT NULL,brainId TEXT NOT NULL)');
 legacy.prepare('INSERT INTO collaboration_hosts VALUES(?,?,?,?)').run('room','previous-account','previous-receiver','previous-head');legacy.close();
 const receiver={accountId:'previous-account',hostId:'previous-receiver',brainId:'previous-head'};
 receiver[changed==='account'?'accountId':changed==='host'?'hostId':'brainId']='current-'+changed;
 const snapshot={thread:{id:'original-room-thread'},model:'fixture',modelProvider:'openai',cwd:directory,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false}};
 const rpc:any={request:vi.fn(async()=>snapshot),reset:async()=>{},close:()=>{}};
 const finish=vi.fn(async()=>{}),begin=vi.fn(async()=>({sourceDevice:{accountId:receiver.accountId,hostId:receiver.hostId},policy:{mode:'owner-brain' as const,brainId:receiver.brainId,state:'active' as const,revision:9},connection:{baseUrl:'http://127.0.0.1:1234/v1',apiKey:'current-capability',model:'fixture',protocol:'responses' as const,revision:'owner-9'},assertActive:async()=>{},finish}));
 const owner=new OwnedCodexInference({directory,home:directory,executable:()=>'/fixture',create:()=>rpc,device:{sourceIdentity:()=>receiver,begin}});cleanup.push(()=>owner.close());
 owner.remember('room',snapshot);
 const input={sessionId:'room',nativeThreadId:'original-room-thread',invocationId:randomUUID(),model:'fixture',requiredSource:'owner-brain' as const,collaborationSession:true as const};
 await expect(owner.begin(input)).resolves.toBe(rpc);
 expect(begin).toHaveBeenCalledOnce();
 expect(rpc.request).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'original-room-thread',cwd:directory,approvalPolicy:'on-request',sandbox:'read-only'}));
 receiver.brainId='next-head';
 await expect(owner.begin({...input,invocationId:randomUUID()})).rejects.toThrow('原 Codex 轮次尚未释放');
 expect(begin).toHaveBeenCalledOnce();
 await owner.finish('room','completed');expect(finish).toHaveBeenCalledWith('completed');
 await expect(owner.begin({...input,invocationId:randomUUID()})).resolves.toBe(rpc);
});

it.each(['denied','missing-host','different-host','inactive','personal'] as const)('does not bypass current collaboration admission (%s)',async fault=>{
 const directory=privateTemp(join(tmpdir(),'room-current-denial-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const finish=vi.fn(async()=>{}),create=vi.fn(),begin=vi.fn(async()=>{
  if(fault==='denied')throw Object.assign(Error('current access denied'),{status:403});
  return {policy:{mode:fault==='personal'?'personal' as const:'owner-brain' as const,brainId:fault==='different-host'?'other-head':'current-head',state:fault==='inactive'?'draining' as const:'active' as const,revision:9},connection:{baseUrl:'http://127.0.0.1:1234/v1',apiKey:'cap',model:'fixture',protocol:'responses' as const,revision:'owner-9'},assertActive:async()=>{},finish};
 });
 const owner=new OwnedCodexInference({directory,home:directory,executable:()=>'/fixture',create,device:{sourceIdentity:()=>({accountId:'current-account',hostId:'current-receiver',brainId:fault==='missing-host'?null:'current-head'}),begin}});cleanup.push(()=>owner.close());
 await expect(owner.begin({sessionId:'room',nativeThreadId:null,invocationId:randomUUID(),model:'fixture',requiredSource:'owner-brain',collaborationSession:true})).rejects.toThrow(fault==='denied'?'current access denied':'协作会话尚未接通本人的主机额度');
 expect(create).not.toHaveBeenCalled();
 if(fault==='denied')expect(finish).not.toHaveBeenCalled();else expect(finish).toHaveBeenCalledWith('completed');
});
it('starts Lite as a dedicated app-server with only the admitted loopback model connection',async()=>{
 const engine=vi.fn(()=>({kind:'cli' as const,executable:'/installed/codex'}));
 const f=fixture(engine);
 f.owner.remember('original-app',f.snapshot);
 await f.owner.begin(f.input);
 const options=(f.create.mock.calls as any)[0][0];
 expect(engine).toHaveBeenCalledTimes(1);
 expect(options.executable()).toBe('/installed/codex');
 expect(options.args.slice(0,3)).toEqual(['app-server','--listen','stdio://']);
 expect(options.args).toContain('openai_base_url="http://127.0.0.1:43561/v1"');
 expect(options.args).toContain('cli_auth_credentials_store="ephemeral"');
 expect(options.env.OPENAI_API_KEY).toBeUndefined();
 expect(options.env.CODEX_API_KEY).toBeUndefined();
 expect(f.calls.map(c=>c.method)).toEqual(['account/login/start','thread/resume']);
});
