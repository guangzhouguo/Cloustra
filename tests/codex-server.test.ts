import {afterEach,describe,it,expect,vi} from 'vitest';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CodexServerConnection,type ServerRpc, type RpcEvent} from '../src/server/agent-workbench/connection.js';
import {CodexServerStore} from '../src/server/agent-workbench/store.js';
import {CodexServerBusyError,CodexServerService} from '../src/server/agent-workbench/service.js';
const roots:string[]=[];const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const f of cleanup.splice(0))f();for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
function folder(){const p=mkdtempSync(join(tmpdir(),'codex-server-test-'));roots.push(p);return p;}
const model={id:'test',model:'test',displayName:'Test',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}]};
class FakeRpc implements ServerRpc {
 listeners=new Set<(e:RpcEvent)=>void>(); calls:{method:string;params:Record<string,unknown>}[]=[]; replies:unknown[]=[];
 turn=0;native='native-thread';history:unknown[]=[];
 onEvent(fn:(e:RpcEvent)=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 emit(method:string,params:Record<string,unknown>){for(const fn of this.listeners)fn({method,params});}
 handler:((method:string)=>Promise<unknown>)|null=null;
 async request<T>(method:string,params:Record<string,unknown>={}):Promise<T>{
  this.calls.push({method,params});if(this.handler)return await this.handler(method) as T;
  if(method==='model/list')return {data:[model]} as T;
  if(method==='account/read')return {account:{type:'chatgpt',email:'private@example.com',accessToken:'secret'}} as T;
  if(method==='thread/start'||method==='thread/resume'||method==='thread/read')return {thread:{id:this.native,turns:this.history}} as T;
  if(method==='thread/turns/list')return {data:[...this.history].reverse()} as T;
  if(method==='turn/start')return {turn:{id:'turn-'+(++this.turn),status:'inProgress',items:[]}} as T;
  return {} as T;
 }
 respond(id:string|number,result:unknown){this.replies.push({id,result});}
 reject(id:string|number,message:string){this.replies.push({id,error:message});}
 close(){}
}
async function setup(extra:Partial<ConstructorParameters<typeof CodexServerService>[0]>={}){const root=folder(),rpc=new FakeRpc(),store=new CodexServerStore(join(root,'server.sqlite'));
 const service=new CodexServerService({rpc,store,directory:root,projects:()=>[],...extra});cleanup.push(()=>service.close());await service.connect();return {root,rpc,store,service};}
async function idle(service:CodexServerService,id:string){await vi.waitFor(()=>expect(service.session(id).state).not.toBe('sending'));}
it.each(['owner-brain','group-pool'] as const)('preserves a managed session model effort and permissions while %s catalog is optional',async source=>{
 let loading=false;const head=new FakeRpc();
 const {service}=await setup({inferenceCatalog:async()=>({connected:true,account:'chatgpt',source,catalogState:loading?'loading':'ready',models:loading?[]:[{id:'test',name:'Test',efforts:['high'],defaultEffort:'high',isDefault:true}],error:''}),
  inference:{begin:async()=>head,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Pending catalog',projectId:null});
 service.settings(s.id,{model:'test',effort:'high',permissionMode:'read-only'});loading=true;
 await service.sendDocument(s.id,{requestId:randomUUID(),text:'unchanged selection'});await idle(service,s.id);
 expect(head.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({model:'test',effort:'high',approvalPolicy:'on-request',sandboxPolicy:{type:'readOnly'}});
 expect(service.session(s.id)).toMatchObject({model:'test',effort:'high',permissionMode:'read-only'});
});
it('reports a managed native thread only after the original app-server session has a valid binding',async()=>{
 const {service,rpc}=await setup(),managed=service.create({requestId:randomUUID(),title:'Managed',projectId:null});
 expect(service.inferenceInventory().sessions).toEqual([{id:managed.id,agent:'codex'}]);
 rpc.native=randomUUID();service.send(managed.id,{requestId:randomUUID(),text:'start',model:'test',effort:'medium'});await idle(service,managed.id);
 expect(service.inferenceInventory().sessions).toEqual([{id:managed.id,agent:'codex',nativeThreadId:rpc.native}]);
});
it('captures personal defaults at creation, honors a later effort choice, and keeps team tasks scoped',async()=>{
 const {service,rpc,store}=await setup({sessionDefaults:()=>({model:'test',effort:'high',permissionMode:'full-access'})});
 const input={requestId:randomUUID(),title:'New conversation',projectId:null};
 const s=service.create(input);
 expect(store.all().find(row=>row.id===s.id)).toMatchObject({model:'test',effort:'high',permissionMode:'full-access'});
 expect(service.create(input).id).toBe(s.id);
 const team=service.create({...input,requestId:randomUUID()},undefined,'team');
 expect(team.permissionMode).toBeUndefined();
 expect(team.model).toBe('');
 service.send(s.id,{requestId:randomUUID(),text:'fixture',model:'test',effort:'medium'});
 await idle(service,s.id);
 expect(rpc.calls.find(c=>c.method==='thread/start')?.params).toMatchObject({model:'test',config:{model_reasoning_effort:'medium'},sandbox:'danger-full-access',approvalPolicy:'never'});
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({model:'test',effort:'medium',approvalPolicy:'never'});
});
it('saves the host permission choice at creation and respects later per-session changes',async()=>{
 const {service,rpc,store}=await setup({newSessionPermissionMode:'full-access'});
 const input={requestId:randomUUID(),title:'新会话',projectId:null};
 const s=service.create(input);
 expect(s.permissionMode).toBe('full-access');
 expect(store.all().find(row=>row.id===s.id)?.permissionMode).toBe('full-access');
 service.send(s.id,{requestId:randomUUID(),text:'fixture',model:'test',effort:'medium'});await idle(service,s.id);
 expect(rpc.calls.find(c=>c.method==='thread/start')?.params).toMatchObject({sandbox:'danger-full-access',approvalPolicy:'never'});
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
 service.settings(s.id,{model:'test',effort:'medium',permissionMode:'read-only'});
 expect(service.create(input).permissionMode).toBe('read-only');
});
it('creates a bound room session with its source catalog and persists the explicit settings once',async()=>{
 const {service,store}=await setup({newSessionPermissionMode:'full-access',inferenceCatalog:async source=>({
  connected:true,account:'chatgpt',source,models:[{id:'room-model',name:'Room model',defaultEffort:'low',efforts:['low','high'],isDefault:true}],error:'',
 })});
 const options=await service.sessionOptions('owner-brain');
 expect(options.models.map(m=>m.model)).toEqual(['room-model']);expect(options.defaults).toMatchObject({model:'room-model',effort:'low',permissionMode:'full-access'});
 const input={requestId:randomUUID(),projectId:null,title:'房间讨论'},settings={model:'room-model',effort:'high',permissionMode:'read-only' as const};
 const binding={id:randomUUID(),inferenceSource:'owner-brain' as const,settings};
 service.create(input,binding);expect(store.all()).toEqual([expect.objectContaining({...settings,id:binding.id})]);
 service.settings(binding.id,{model:'room-model',effort:'low'});
 expect(service.create(input,binding).effort).toBe('low');
 expect(()=>service.create(input,{...binding,settings:{...settings,effort:'low'}})).toThrow(/编号/);
});
it('uses catalog defaults for a first document turn with only permissions configured',async()=>{
 const {service,rpc}=await setup({newSessionPermissionMode:'read-only'});
 const s=service.create({requestId:randomUUID(),title:'Document',projectId:null});
 await service.sendDocument(s.id,{requestId:randomUUID(),text:'First instruction'});await idle(service,s.id);
 expect(rpc.calls.find(call=>call.method==='thread/start')?.params).toMatchObject({model:'test',config:{model_reasoning_effort:'medium'},sandbox:'read-only'});
 expect(rpc.calls.find(call=>call.method==='turn/start')?.params).toMatchObject({model:'test',effort:'medium'});
});
it('keeps a manual selection saved while Word was initializing an empty session',async()=>{
 const {service}=await setup(),s=service.create({requestId:randomUUID(),title:'Document',projectId:null});
 service.settings(s.id,{model:'test',effort:'high'});
 const result=service.settings(s.id,{model:'test',effort:'medium',ifCurrent:{model:s.model,effort:s.effort}});
 expect(result).toMatchObject({model:'test',effort:'high'});
});
it('observes complete public replies for each worker turn beyond its recent page and keeps streamed IDs stable',async()=>{
 const onChange=vi.fn();
 const {service,rpc}=await setup({onChange}),s=service.create({requestId:randomUUID(),title:'Room replies',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:' delegate\n',model:'test',effort:'medium'});await idle(service,s.id);
 const notify=(method:string,value:Record<string,unknown>)=>rpc.emit(method,{threadId:rpc.native,turnId:'turn-1',...value});
 notify('item/agentMessage/delta',{itemId:'part',delta:'先'});
 notify('item/agentMessage/delta',{itemId:'part',delta:'做'});
 expect(service.turnReplies(s.id,'turn-1')).toEqual([{id:'part',text:'先做'}]);
 const long='  '+ '文'.repeat(40000)+'\n';
 const items=[{id:'part',type:'agentMessage',phase:'commentary',text:'先做'},
  {id:'final',type:'agentMessage',phase:'final_answer',text:long},
  {id:'hidden',type:'agentMessage',moderation:{moderated:true},text:'private'},
  {id:'internal',type:'agentMessage',phase:'analysis',text:'private'},
  {id:'img',type:'imageGeneration',status:'inProgress'},...Array.from({length:160},(_,i)=>({id:'tool'+i,type:'reasoning',summary:['private']}))];
 notify('turn/completed',{turn:{id:'turn-1',status:'completed',items}});
 notify('item/completed',{turnId:'other-turn',item:{type:'agentMessage',id:'final',text:'new'}});
 expect(service.turnReplies(s.id,'turn-1')).toEqual([{id:'part',text:'先做',phase:'commentary'},{id:'final',text:long,phase:'final'}]);
 expect(service.turnReplies(s.id,'other-turn')).toEqual([{id:'final',text:'new'}]);
 expect(onChange.mock.calls.length).toBeGreaterThan(1);
 expect(onChange.mock.calls.every(([id])=>id===s.id)).toBe(true);
});
it('distinguishes an empty full terminal worker snapshot from an unloaded completion',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Empty response',projectId:null});
 await service.sendDocument(s.id,{requestId:randomUUID(),text:'  原文\n'});await idle(service,s.id);
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params.input).toEqual([{type:'text',text:'  原文\n',text_elements:[]}]);
 const finish=(itemsView:string)=>rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',itemsView,items:[]}});
 rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'temporary',delta:'live draft'});
 rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'last',delta:'la'});
 finish('notLoaded');expect(service.session(s.id).replyBoundaryTurnId).toBeNull();
 rpc.handler=async(method)=>{
  expect(method).toBe('thread/turns/list');
  return {data:[{id:'turn-1',status:'completed',itemsView:'full',items:[
   {type:'agentMessage',id:'first',phase:'final_answer',text:'first '},
   {type:'agentMessage',id:'last',phase:'final_answer',text:'last\n'},
  ]}]};
 };
 await service.refreshWorkerReplies(s.id,'turn-1');
 expect(service.turnReplies(s.id,'turn-1')).toEqual([{id:'first',phase:'final',text:'first '},{id:'last',phase:'final',text:'last\n'}]);
 expect(service.session(s.id).replyBoundaryTurnId).toBe('turn-1');
 const other=(await setup()),empty=other.service.create({requestId:randomUUID(),title:'empty',projectId:null});
 await other.service.sendDocument(empty.id,{requestId:randomUUID(),text:'empty'});await idle(other.service,empty.id);
 other.rpc.emit('turn/completed',{threadId:other.rpc.native,turn:{id:'turn-1',status:'completed',itemsView:'full',items:[]}});
 expect(other.service.session(empty.id).replyBoundaryTurnId).toBe('turn-1');
});
it('persists full access for only the selected session and retains it when old clients save model settings',async()=>{
 const {service,rpc,root}=await setup(),s=service.create({requestId:randomUUID(),title:'Full',projectId:null}),other=service.create({requestId:randomUUID(),title:'Default',projectId:null});
 service.settings(s.id,{model:'test',effort:'medium',permissionMode:'full-access'});
 service.settings(s.id,{model:'test',effort:'high'});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'high'});await idle(service,s.id);
 expect(rpc.calls.find(c=>c.method==='thread/start')?.params).toMatchObject({approvalPolicy:'never',sandbox:'danger-full-access'});
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
 expect(service.session(other.id).permissionMode).not.toBe('full-access');
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 service.close();const restored=new CodexServerService({rpc:new FakeRpc(),store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 expect(restored.session(s.id)).toMatchObject({permissionMode:'full-access',nativeThreadId:rpc.native});
 expect(restored.session(other.id).permissionMode).not.toBe('full-access');
});
it('saves next-turn settings without changing an active turn or answering its approval',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Next turn',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'first',model:'test',effort:'medium'});await idle(service,s.id);
 for(const fn of rpc.listeners)fn({id:7,method:'item/commandExecution/requestApproval',params:{threadId:rpc.native,turnId:'turn-1',command:'pwd'}});
 const before=service.session(s.id),calls=rpc.calls.length;
 service.settings(s.id,{model:'test',effort:'medium',permissionMode:'full-access'});
 expect(service.session(s.id)).toMatchObject({state:before.state,turnId:before.turnId,pending:before.pending});expect(rpc.calls).toHaveLength(calls);expect(rpc.replies).toEqual([]);
 const alternatives={...service.catalog(),models:[...service.catalog().models,{id:'next',name:'Next',defaultEffort:'high',isDefault:false,efforts:['high']}]};
 service.settings(s.id,{model:'next',effort:'high',permissionMode:'full-access'},alternatives);
 expect(rpc.calls).toHaveLength(calls);expect(rpc.replies).toEqual([]);
 expect(service.session(s.id)).toMatchObject({state:before.state,turnId:before.turnId,pending:before.pending,model:'next',effort:'high'});
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({model:'test',effort:'medium'});
 rpc.emit('serverRequest/resolved',{threadId:rpc.native,requestId:7});rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 rpc.handler=async method=>method==='model/list'?{data:[model,{...model,id:'next',model:'next',isDefault:false}]}:method==='account/read'?{account:{type:'chatgpt'}}:{turn:{id:'turn-2',status:'inProgress'}};
 await service.connect();
 const saved=service.session(s.id);service.send(s.id,{requestId:randomUUID(),text:'second',model:saved.model,effort:saved.effort});await idle(service,s.id);
 expect(rpc.calls.filter(c=>c.method==='thread/start')).toHaveLength(1);
 expect(rpc.calls.filter(c=>c.method==='turn/start').at(-1)?.params).toMatchObject({threadId:rpc.native,model:'next',effort:'high',approvalPolicy:'never',sandboxPolicy:{type:'dangerFullAccess'}});
});
it('freezes the selected permissions before an asynchronous Mini admission completes',async()=>{
 let admit!:(rpc:ServerRpc)=>void;const headRpc=new FakeRpc(),{service}=await setup({inference:{begin:()=>new Promise(resolve=>{admit=resolve;}),finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'In admission',projectId:null});service.settings(s.id,{model:'test',effort:'medium',permissionMode:'workspace'});
 service.send(s.id,{requestId:randomUUID(),text:'first',model:'test',effort:'medium'});await vi.waitFor(()=>expect(admit).toBeTypeOf('function'));
 service.settings(s.id,{model:'test',effort:'medium',permissionMode:'full-access'});admit(headRpc);await idle(service,s.id);
 expect(headRpc.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({approvalPolicy:'on-request',sandboxPolicy:{type:'workspaceWrite',networkAccess:false}});
 expect(()=>service.settings(s.id,{model:'test',effort:'medium',permissionMode:'invalid' as never})).toThrow();expect(service.session(s.id).permissionMode).toBe('full-access');
});
it.each([
 ['full-access','never',{type:'dangerFullAccess'}],
 ['read-only','on-request',{type:'readOnly',networkAccess:false}],
] as const)('keeps %s on a Mini-routed already loaded thread even with document result directories',async(permissionMode,approvalPolicy,sandboxPolicy)=>{
 const headRpc=new FakeRpc(),{service,store}=await setup({inference:{begin:async()=>headRpc,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true,documentInputs:async()=>({images:[],writableRoots:['/tmp/results']})});
 const s=service.create({requestId:randomUUID(),title:'Mini policy',projectId:null});
 service.settings(s.id,{model:'test',effort:'medium',permissionMode});
 service.send(s.id,{requestId:randomUUID(),text:'initial',model:'test',effort:'medium'});await idle(service,s.id);
 headRpc.emit('turn/completed',{threadId:headRpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 await vi.waitFor(()=>expect(service.inferenceInventory().inFlight).toBe(0));
 await service.sendDocument(s.id,{requestId:randomUUID(),text:'continue',attachmentIds:[randomUUID()]});await idle(service,s.id);
 expect(headRpc.calls.filter(c=>c.method==='turn/start').at(-1)?.params).toMatchObject({threadId:headRpc.native,approvalPolicy,sandboxPolicy});
 expect(store.all().find(x=>x.id===s.id)?.permissionMode).toBe(permissionMode);
});
it('persists only approval recovery metadata and requires a fresh callback after restart',async()=>{
 const {service,rpc,store,root}=await setup(),s=service.create({requestId:randomUUID(),title:'Approval recovery',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium'});await idle(service,s.id);
 for(const fn of rpc.listeners)fn({id:'wire-private',method:'item/tool/requestUserInput',params:{threadId:rpc.native,turnId:'turn-1',questions:[{id:'secret',question:'private prompt',isSecret:true}]}});
 const prompt=service.session(s.id).pending[0],saved=store.all().find(v=>v.id===s.id)!;
 expect(saved.pending).toEqual([]);expect(saved.approvalState?.pending[0]).toMatchObject({id:prompt.id,kind:'question',turnId:'turn-1',connectionGeneration:expect.any(String)});expect(JSON.stringify(saved)).not.toMatch(/wire-private|private prompt/);
 service.close();const rpc2=new FakeRpc(),restored=new CodexServerService({rpc:rpc2,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 expect(restored.session(s.id).approvalState).toMatchObject({pending:[],expired:1});expect(()=>restored.answer(s.id,{promptId:prompt.id,answers:{secret:'never sent'}})).toThrow();expect(rpc2.replies).toEqual([]);
 for(const fn of rpc2.listeners)fn({id:'new-wire',method:'item/tool/requestUserInput',params:{threadId:rpc.native,turnId:'turn-1',questions:[{id:'secret',question:'private prompt',isSecret:true}]}});
 const fresh=restored.session(s.id).pending[0];expect(fresh.id).not.toBe(prompt.id);restored.answer(s.id,{promptId:fresh.id,answers:{secret:'new answer'}});expect(rpc2.replies).toEqual([{id:'new-wire',result:{answers:{secret:{answers:['new answer']}}}}]);
});
it('probes inventories only on the active execution connection and never falls back for a head-bound session',async()=>{
 const headRpc=new FakeRpc(),{service,rpc}=await setup({inference:{begin:async()=>headRpc,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Head capabilities',projectId:null},{id:randomUUID(),inferenceSource:'owner-brain'});
 const before=rpc.calls.length;expect((await service.capabilities(s.id)).skills.state).toBe('unavailable');expect(rpc.calls).toHaveLength(before);
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium',inferenceSource:'owner-brain'});await idle(service,s.id);
 await service.capabilities(s.id);expect(headRpc.calls.some(c=>c.method==='skills/list')).toBe(true);expect(rpc.calls.some(c=>c.method==='skills/list')).toBe(false);
});
it.each(['approval','turn'])('retains the native process when %s arrives during source preparation',async event=>{
 const {service,rpc}=await setup({inference:{begin:async()=>null,finish:async()=>{},remember:()=>{},ready:()=>true}});
 const reset=vi.fn(async()=>{});Object.assign(rpc,{reset});
 const s=service.create({requestId:randomUUID(),title:'Existing thread',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'previous',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 await vi.waitFor(()=>expect(service.inferenceInventory().inFlight).toBe(0));
 rpc.handler=async method=>{
  expect(method).toBe('thread/resume');
  if(event==='approval'){
   for(const fn of rpc.listeners)fn({id:7,method:'item/commandExecution/requestApproval',params:{threadId:rpc.native,turnId:'turn-1',command:'pwd'}});
  }else rpc.emit('turn/started',{threadId:rpc.native,turn:{id:'turn-2',status:'inProgress'}});
  return {thread:{id:rpc.native}};
 };
 await expect(service.prepareInferenceSource()).rejects.toBeInstanceOf(CodexServerBusyError);
 expect(reset).not.toHaveBeenCalled();
 expect(rpc.replies).toEqual([]);
 if(event==='approval'){
  service.answer(s.id,{promptId:service.session(s.id).pending[0].id,decision:'accept'});
  expect(rpc.replies).toEqual([{id:7,result:{decision:'accept'}}]);
 }else expect(service.session(s.id)).toMatchObject({state:'running',turnId:'turn-2'});
});
it('deduplicates approval callbacks and expires only the resolved request',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Approvals',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium'});await idle(service,s.id);
 const request=(id:number)=>{for(const fn of rpc.listeners)fn({id,method:'item/commandExecution/requestApproval',params:{threadId:rpc.native,turnId:'turn-1',command:'pwd',kind:'humanCommand'}});};
 request(7);request(7);request(8);expect(service.session(s.id).pending).toHaveLength(2);
 const expired=service.session(s.id).pending[0];rpc.emit('serverRequest/resolved',{threadId:rpc.native,requestId:7});
 expect(service.session(s.id).pending).toHaveLength(1);expect(()=>service.answer(s.id,{promptId:expired.id,decision:'accept'})).toThrow();
 const remaining=service.session(s.id).pending[0];rpc.emit('$disconnected',{});expect(service.session(s.id).pending).toHaveLength(0);expect(()=>service.answer(s.id,{promptId:remaining.id,decision:'accept'})).toThrow();
});
it('never lets the retired personal connection answer or resolve the routed head approval',async()=>{
 const headRpc=new FakeRpc(),{service,rpc}=await setup({inference:{begin:async()=>headRpc,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Head approval',projectId:null});service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium',inferenceSource:'owner-brain'});await idle(service,s.id);
 const packet={id:7,method:'item/commandExecution/requestApproval',params:{threadId:headRpc.native,turnId:'turn-1',command:'pwd'}};
 for(const fn of headRpc.listeners)fn(packet);const prompt=service.session(s.id).pending[0];
 for(const fn of rpc.listeners)fn(packet);rpc.emit('serverRequest/resolved',{threadId:rpc.native,requestId:7});
 expect(service.session(s.id).pending.map(p=>p.id)).toEqual([prompt.id]);expect(rpc.replies).toContainEqual(expect.objectContaining({id:7,error:expect.any(String)}));
 headRpc.emit('$disconnected',{});expect(service.session(s.id).pending).toHaveLength(0);expect(()=>service.answer(s.id,{promptId:prompt.id,decision:'accept'})).toThrow();
});
it('keeps plans without recording token counts after history refresh and service restart',async()=>{
 const {service,rpc,root,store}=await setup(),s=service.create({requestId:randomUUID(),title:'Usage',projectId:null}),requestId=randomUUID();
 service.send(s.id,{requestId,text:'test',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.emit('thread/tokenUsage/updated',{threadId:rpc.native,turnId:'turn-1',tokenUsage:{total:{totalTokens:20},last:{totalTokens:20,inputTokens:15,outputTokens:5},modelContextWindow:100}});
 rpc.emit('turn/plan/updated',{threadId:rpc.native,turnId:'turn-1',plan:[{step:'Verify',status:'completed'}]});
 rpc.history=[{id:'turn-1',status:'completed',items:[{id:'user',clientId:requestId,type:'userMessage',content:[{type:'text',text:'test'}]}]}];
 await service.sync(s.id);expect(service.fileDetail(s.id).usage.cumulativeTokens).toBeNull();
 const saved=store.all().find(row=>row.id===s.id)!;
 expect(saved).not.toHaveProperty('usage');
 const legacy={...saved,usage:{...service.fileDetail(s.id).usage,cumulativeTokens:40,contextUsed:20}};
 store.save(legacy);service.close();
 const restored=new CodexServerService({rpc:new FakeRpc(),store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 expect(restored.session(s.id)).not.toHaveProperty('usage');
 expect(restored.fileDetail(s.id).usage.contextUsed).toBeNull();expect(restored.fileDetail(s.id).items.some(i=>i.kind==='plan'&&i.text.includes('Verify'))).toBe(true);
});
it('projects live tool results and native history through the same contract without duplicates',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Tools',projectId:null}),requestId=randomUUID();
 service.send(s.id,{requestId,text:'read',model:'test',effort:'medium'});await idle(service,s.id);
 const item={id:'live-tool',type:'mcpToolCall',server:'docs',tool:'read',status:'completed',arguments:{private:'omit'},result:{content:[{type:'text',text:'Document result'}],structuredContent:{secret:'omit'}}};
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item});
 expect(service.fileDetail(s.id).items.at(-1)).toMatchObject({kind:'mcpToolCall',activityStatus:'completed',text:expect.stringContaining('Document result')});
 rpc.history=[{id:'turn-1',status:'completed',items:[{id:'user',type:'userMessage',clientId:requestId,content:[{type:'text',text:'read'}]},{...item,id:'history-tool'}]}];
 await service.sync(s.id);await service.sync(s.id);
 const messages=service.session(s.id).messages;expect(messages).toHaveLength(2);expect(messages[0].id).toBe(requestId);expect(messages[1].id).toBe('history-tool');expect(JSON.stringify(messages)).not.toContain('omit');
});
it('does not restore restricted text through a late delta and tolerates malformed native content',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Safe projection',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'read',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:{id:'hidden',type:'agentMessage',text:'hidden payload',moderation:{moderated:true,display:{mode:'hide'}}}});
 rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'hidden',delta:'hidden late delta'});
 expect(JSON.stringify(service.session(s.id))).not.toContain('hidden late delta');
 expect(()=>rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:{id:'user',type:'userMessage',content:{bad:'shape'}}})).not.toThrow();
 expect(()=>rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:42})).not.toThrow();
 rpc.history=[{id:'turn-1',status:'completed',items:[null,{id:'readable',type:'agentMessage',text:'still readable'}]}];
 await service.sync(s.id);expect(service.session(s.id).messages.at(-1)?.text).toBe('still readable');
});
it('automatically restores a disconnected original turn from history without resending tools or requiring a review button',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Recovery',projectId:null}),requestId=randomUUID();
 service.send(s.id,{requestId,text:'only once',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.history=[{id:'turn-1',status:'failed',error:{message:'Model connection timed out'},items:[{id:'native-user',clientId:requestId,type:'userMessage',content:[{type:'text',text:'only once'}]}]}];
 rpc.emit('$disconnected',{});
 await vi.waitFor(()=>expect(service.session(s.id).state).toBe('failed'),{timeout:7000});
 expect(service.session(s.id).error).toBe('Model connection timed out');expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
 service.send(s.id,{requestId:randomUUID(),text:'next task',model:'test',effort:'medium'});await idle(service,s.id);expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(2);
});
it('resolves simultaneous catalog requests against each session’s requested source',async()=>{
 let release!:()=>void;
 const ownerCatalog={connected:true,account:'chatgpt' as const,source:'owner-brain' as const,error:'',models:[{id:'owner',name:'Owner',isDefault:true,defaultEffort:'high',efforts:['low','high']}]};
 const {service}=await setup({inferenceCatalog:async required=>{
  if(!required)return null;
  await new Promise<void>(resolve=>{release=resolve;});return ownerCatalog;
 }});
 const owner=service.connect('owner-brain'),other=service.connect();
 expect(release).toBeTypeOf('function');release();
 expect((await owner).models.map(m=>m.id)).toEqual(['owner']);
 expect((await other).models.map(m=>m.id)).toEqual(['test']);
});
it('keeps the verified head catalog and routed turn when the idle personal process exits',async()=>{
 const headRpc=new FakeRpc();
 const catalog={connected:true,account:'chatgpt' as const,source:'owner-brain' as const,error:'',models:[{id:'test',name:'Test',isDefault:true,defaultEffort:'medium',efforts:['medium']}]};
 const {service,rpc}=await setup({inferenceCatalog:async()=>catalog,inference:{begin:async()=>headRpc,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Head session',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'head task',model:'test',effort:'medium',inferenceSource:'owner-brain'});await idle(service,s.id);
 rpc.emit('$disconnected',{message:'Idle personal process retired'});
 expect(service.catalog()).toMatchObject({connected:true,source:'owner-brain',error:''});
 expect(service.session(s.id).state).toBe('running');
 headRpc.emit('$disconnected',{});
 expect(service.session(s.id).state).toBe('unknown');
});
it('automatically releases ended head invocations using their exact original submission IDs',async()=>{
 let recoveries=0;const headRpc=new FakeRpc(),reconcileFinished=vi.fn(async()=>{if(++recoveries===1)throw Error('temporary network failure during retirement');});
 const {service,rpc}=await setup({inference:{begin:async()=>headRpc,finish:async()=>{throw Error('original upstream outcome unknown');},reconcileFinished,ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Original',projectId:null}),requestId=randomUUID();service.send(s.id,{requestId,text:'once',model:'test',effort:'medium',inferenceSource:'owner-brain'});await idle(service,s.id);
 const turn={id:'turn-1',status:'failed',error:{message:'Model connection timed out'},items:[{id:'native-user',clientId:requestId,type:'userMessage',content:[{type:'text',text:'once'}]}]};rpc.history=[turn];
 headRpc.emit('turn/completed',{threadId:headRpc.native,turn});
 await vi.waitFor(()=>expect(reconcileFinished).toHaveBeenCalledTimes(2),{timeout:8000});expect(reconcileFinished).toHaveBeenLastCalledWith(s.id,[requestId]);
 expect(service.session(s.id).state).toBe('failed');expect(headRpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(0);
},10000);
it('retries the exact saved submission after a failed native turn omits its user item across restarts',async()=>{
 const {root,service,store}=await setup();
 const session=service.create({requestId:randomUUID(),title:'Original',projectId:null});
 const requestId=randomUUID(),unconfirmedId=randomUUID(),now=new Date().toISOString();
 const delivery={status:'failed' as const,createdAt:now,updatedAt:now,error:'connection lost'};
 store.save({...session,state:'failed',inferenceSource:'owner-brain',nativeThreadId:'original-thread',messages:[
  {role:'user',id:requestId,turnId:'original-turn',text:'original message',delivery},
  {role:'user',id:unconfirmedId,turnId:'missing-turn',text:'unconfirmed message',delivery},
 ]});
 service.close();
 vi.useFakeTimers();cleanup.push(()=>vi.useRealTimers());
 const rpc=new FakeRpc();rpc.native='original-thread';
 rpc.history=[{id:'other-turn',status:'completed',items:[{type:'userMessage',id:'native-other',clientId:unconfirmedId}]},
  {id:'original-turn',status:'inProgress',items:[]}];
 let providerAvailable=false;
 const reconcileFinished=vi.fn(async(_sessionId:string,ids:string[])=>{
  if(ids.includes(requestId)&&!providerAvailable){providerAvailable=true;throw Object.assign(Error('provider offline'),{status:503});}
 });
 const reopen=()=>new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[],
  inference:{begin:async()=>null,finish:async()=>{},ready:()=>true,remember:()=>{},reconcileFinished},
  inferenceCatalog:async()=>{throw Error('source draining');}});
 const recovering=reopen();cleanup.push(()=>recovering.close());
 await vi.advanceTimersByTimeAsync(2500);
 expect(reconcileFinished.mock.calls).toEqual([[session.id,[]]]);
 rpc.history=[{id:'original-turn',status:'failed',items:[]}];
 await vi.advanceTimersByTimeAsync(2500);
 expect(reconcileFinished).toHaveBeenLastCalledWith(session.id,[requestId]);
 await vi.advanceTimersByTimeAsync(2500);
 expect(reconcileFinished.mock.calls.slice(1)).toEqual([[session.id,[requestId]],[session.id,[requestId]]]);
 recovering.close();
 reconcileFinished.mockClear();
 const restarted=reopen();cleanup.push(()=>restarted.close());
 await vi.advanceTimersByTimeAsync(2500);
 expect(reconcileFinished.mock.calls).toEqual([[session.id,[requestId]]]);
 expect(restarted.deliveries(session.id).map(r=>[r.requestId,r.turnId,r.text])).toEqual([
  [requestId,'original-turn','original message'],[unconfirmedId,'missing-turn','unconfirmed message'],
 ]);
 expect(rpc.calls.every(c=>c.method==='thread/read'&&c.params.threadId==='original-thread')).toBe(true);
});
it('keeps a pre-dispatch failure terminal while automatic lease cleanup reconnects on an existing thread',async()=>{
 let fail=false;const reconcileFinished=vi.fn(async()=>{}),{service,rpc}=await setup({inference:{begin:async()=>{if(fail)throw Error('admission unavailable');return null;},finish:async()=>{if(fail)throw Error('cleanup unavailable');},reconcileFinished,ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const original=service.create({requestId:randomUUID(),title:'Existing thread',projectId:null});
 service.send(original.id,{requestId:randomUUID(),text:'first',model:'test',effort:'medium'});await idle(service,original.id);
 const first={id:'turn-1',status:'completed',items:[]};rpc.history=[first];rpc.emit('turn/completed',{threadId:rpc.native,turn:first});await new Promise(r=>setTimeout(r,10));fail=true;
 const requestId=randomUUID();service.send(original.id,{requestId,text:'not submitted',model:'test',effort:'medium'});await idle(service,original.id);
 await vi.waitFor(()=>expect(reconcileFinished).toHaveBeenCalledWith(original.id,expect.arrayContaining([requestId])),{timeout:4000});expect(service.session(original.id).state).not.toBe('unknown');expect(service.deliveries(original.id).find(d=>d.requestId===requestId)?.status).toBe('failed');expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
it('recovers a crash before persisting a native thread as unsubmitted without replaying the message',async()=>{
 const {service,store,root}=await setup(),s=service.create({requestId:randomUUID(),title:'Never submitted',projectId:null}),requestId=randomUUID();
 store.save({...s,state:'sending',messages:[{id:requestId,role:'user',text:'once',delivery:{status:'submitting',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),error:null}}]});service.close();
 const rpc=new FakeRpc(),restored=new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 await vi.waitFor(()=>expect(restored.session(s.id).state).toBe('failed'),{timeout:4000});expect(restored.deliveries(s.id)[0].status).toBe('failed');expect(rpc.calls.some(c=>['turn/start','thread/start'].includes(c.method))).toBe(false);
});
it.each(['missing','disabled','personal'] as const)('refuses a head-only task when the original receiver source is %s',async(mode)=>{
 const begin=vi.fn(async()=>null),finish=vi.fn(async()=>{});
 const {service,rpc}=await setup(mode==='missing'?{}:{inference:{begin,finish,ready:()=>true,remember:()=>{}},inferenceEnabled:()=>mode!=='disabled'});
 const s=service.create({requestId:randomUUID(),title:'Only head quota',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'Use only head subscription',model:'test',effort:'medium',inferenceSource:'owner-brain'});
 await idle(service,s.id);
 expect(service.session(s.id)).toMatchObject({state:'failed',error:expect.stringMatching(/主机额度/)});
 expect(rpc.calls.filter(c=>c.method==='turn/start'||c.method==='thread/start')).toHaveLength(0);
});
it('uses the bound head connection and does not let a receipt change its quota requirement',async()=>{
 const headRpc=new FakeRpc(),begin=vi.fn(async()=>headRpc);
 const {service,rpc}=await setup({inference:{begin,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const s=service.create({requestId:randomUUID(),title:'Head source',projectId:null});
 const input={requestId:randomUUID(),text:'Use head only',model:'test',effort:'medium',inferenceSource:'owner-brain' as const};
 service.send(s.id,input);await idle(service,s.id);
 expect(headRpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(0);
 const {inferenceSource,...changed}=input;expect(()=>service.send(s.id,changed)).toThrow(/编号/);
 service.send(s.id,input);expect(headRpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});
describe('independent Codex Server sessions',()=>{
 it('creates locally once, sends to one native thread and streams without importing desktop history',async()=>{
  const {service,rpc}=await setup(),requestId=randomUUID();const s=service.create({requestId,title:'New',projectId:null});
  expect(service.create({requestId,title:'New',projectId:null}).id).toBe(s.id);
  expect(rpc.calls.some(x=>x.method==='thread/list')).toBe(false);
  const body={requestId:randomUUID(),text:'hello',model:'test',effort:'medium'};
  service.send(s.id,body);service.send(s.id,body);await idle(service,s.id);
  expect(rpc.calls.filter(x=>x.method==='turn/start')).toHaveLength(1);
  rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'answer-1',delta:'Hi'});
  expect(service.session(s.id).messages.at(-1)?.text).toBe('Hi');
  rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
  service.send(s.id,{...body,requestId:randomUUID(),text:'again'});await idle(service,s.id);
  expect(rpc.calls.filter(x=>x.method==='thread/start')).toHaveLength(1);
  expect(rpc.calls.filter(x=>x.method==='turn/start')[1].params).toMatchObject({threadId:rpc.native,input:[{type:'text',text:'again'}]});
  expect(JSON.stringify(service.catalog())).not.toMatch(/private@example|secret/);
 });
 it('guards request reuse, model/effort and busy state before issuing another turn',async()=>{
  const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
  expect(()=>service.send(s.id,{requestId:randomUUID(),text:'a',model:'bad',effort:'medium'})).toThrow();
  const b={requestId:randomUUID(),text:'a',model:'test',effort:'high'};service.send(s.id,b);await idle(service,s.id);
  expect(()=>service.send(s.id,{...b,text:'b'})).toThrow();
  expect(()=>service.send(s.id,{...b,requestId:randomUUID()})).toThrow();
  expect(rpc.calls.filter(x=>x.method==='turn/start')).toHaveLength(1);
 });
 it('persists unknown delivery and does not retry a mutation after restart',async()=>{
  const {service,rpc,root}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
  rpc.handler=async method=>{if(method==='thread/start')return {thread:{id:rpc.native,turns:[]}};throw Error('transport closed');};
  const b={requestId:randomUUID(),text:'once',model:'test',effort:'medium'};service.send(s.id,b);await idle(service,s.id);
  expect(service.session(s.id).state).toBe('unknown');service.close();
  const rpc2=new FakeRpc(),next=new CodexServerService({rpc:rpc2,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>next.close());
  expect(next.session(s.id).messages.filter(m=>m.role==='user')).toHaveLength(1);
  next.send(s.id,b);expect(rpc2.calls).toHaveLength(0);
  expect(()=>next.send(s.id,{...b,requestId:randomUUID()})).toThrow();
 });
 it('only resolves approvals belonging to this session and interrupts its active turn',async()=>{
  const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
  service.send(s.id,{requestId:randomUUID(),text:'hello',model:'test',effort:'medium'});await idle(service,s.id);
  for(const fn of rpc.listeners)fn({id:7,method:'item/commandExecution/requestApproval',params:{threadId:rpc.native,turnId:'turn-1',itemId:'cmd',command:'pwd'}});
  const prompt=service.session(s.id).pending[0];expect(prompt.kind).toBe('approval');
  const other=service.create({requestId:randomUUID(),title:'Other',projectId:null});
  expect(()=>service.answer(other.id,{promptId:prompt.id,decision:'accept'})).toThrow();
  service.answer(s.id,{promptId:prompt.id,decision:'decline'});expect(rpc.replies).toContainEqual({id:7,result:{decision:'decline'}});
  await service.stop(s.id);expect(rpc.calls.at(-1)).toMatchObject({method:'turn/interrupt',params:{threadId:rpc.native,turnId:'turn-1'}});
 });
});
describe('stdio process boundary',()=>{
 it('initializes once, carries streaming events, rejects pending calls after exit and owns only its child',async()=>{
  const root=folder(),fixture=join(root,'server.mjs');writeFileSync(fixture,`import readline from 'node:readline';let initialized=false;readline.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.method==='initialized'){initialized=true;return;}if(m.method==='exit'){process.exit(0);}if(m.method==='hang')return;process.stdout.write(JSON.stringify({id:m.id,result:m.method==='initialize'?{}:{initialized}})+'\\n');if(m.method==='check')process.stdout.write(JSON.stringify({method:'tick',params:{ok:true}})+'\\n');});`);
  const rpc=new CodexServerConnection({executable:()=>process.execPath,args:[fixture],timeoutMs:process.platform==='win32'?3000:200});cleanup.push(()=>rpc.close());
  const events:RpcEvent[]=[];rpc.onEvent(e=>events.push(e));expect(await rpc.request('check')).toEqual({initialized:true});
  await vi.waitFor(()=>expect(events.some(e=>e.method==='tick')).toBe(true));
  const pending=rpc.request('hang').catch(e=>e.message);await rpc.request('exit').catch(()=>{});
  expect(await pending).toMatch(/连接|退出/);expect(events.some(e=>e.method==='$disconnected')).toBe(true);
 });
});
it('does not confuse an earlier identical message with a delivery whose client ID is unconfirmed',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
 const b={requestId:randomUUID(),text:'same',model:'test',effort:'medium'};
 rpc.handler=async method=>{if(method==='thread/start')return {thread:{id:rpc.native}};throw Error('lost reply');};
 service.send(s.id,b);await idle(service,s.id);
 rpc.handler=null;rpc.history=[{id:'old-turn',status:'completed',items:[{id:'old-user',clientId:randomUUID(),type:'userMessage',content:[{type:'text',text:'same'}]}]}];
 expect((await service.sync(s.id)).state).toBe('unknown');
 rpc.history=[{id:'new-turn',status:'completed',items:[{id:'new-user',clientId:b.requestId,type:'userMessage',content:[{type:'text',text:'same'}]},{id:'reply',type:'agentMessage',text:'done'}]}];
 expect((await service.sync(s.id)).state).toBe('completed');
 expect(service.session(s.id).messages.find(m=>m.id===b.requestId)?.turnId).toBe('new-turn');
});
it('reconciles completed native history whose item IDs differ from streaming IDs without duplicate replies',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
 const input={requestId:randomUUID(),text:'hello',model:'test',effort:'medium'};service.send(s.id,input);await idle(service,s.id);
 rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'stream-msg',delta:'answer'});
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 rpc.history=[{id:'turn-1',status:'completed',items:[{id:'item-1',clientId:input.requestId,type:'userMessage',content:[{type:'text',text:'hello'}]},{id:'item-2',type:'agentMessage',text:'answer'}]}];
 await service.sync(s.id);await service.sync(s.id);
 expect(service.session(s.id).messages.map(m=>[m.role,m.text])).toEqual([['user','hello'],['assistant','answer']]);
});
it('passes the configured host proxy to its own CLI child without changing the parent environment',async()=>{
 const root=folder(),fixture=join(root,'proxy.mjs');writeFileSync(fixture,`import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(m.id)process.stdout.write(JSON.stringify({id:m.id,result:m.method==='initialize'?{}:{proxy:process.env.HTTPS_PROXY}})+'\\n');});`);
 const before=process.env.HTTPS_PROXY;
 const rpc=new CodexServerConnection({executable:()=>process.execPath,args:[fixture],env:{PATH:process.env.PATH},systemProxy:()=> 'http://127.0.0.1:17897'});cleanup.push(()=>rpc.close());
 expect(await rpc.request('check')).toEqual({proxy:'http://127.0.0.1:17897'});expect(process.env.HTTPS_PROXY).toBe(before);
});
it('does not let a late turn-start receipt change the next turn or interrupt the previous turn',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'New',projectId:null});
 let resolveFirst!:(v:unknown)=>void,resolveSecond!:(v:unknown)=>void,starts=0;
 rpc.handler=async method=>{if(method==='thread/start')return {thread:{id:rpc.native}};if(method==='turn/start')return new Promise(resolve=>{if(++starts===1)resolveFirst=resolve;else resolveSecond=resolve;});return {};};
 const b={requestId:randomUUID(),text:'one',model:'test',effort:'medium'};service.send(s.id,b);
 await vi.waitFor(()=>expect(starts).toBe(1));
 rpc.emit('turn/started',{threadId:rpc.native,turn:{id:'turn-1',status:'inProgress'}});
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 service.send(s.id,{...b,requestId:randomUUID(),text:'two'});await vi.waitFor(()=>expect(starts).toBe(2));
 resolveFirst({turn:{id:'turn-1',status:'inProgress'}});await new Promise(r=>setTimeout(r,0));
 resolveSecond({turn:{id:'turn-2',status:'inProgress'}});await idle(service,s.id);
 expect(service.session(s.id).turnId).toBe('turn-2');await service.stop(s.id);
 expect(rpc.calls.at(-1)).toMatchObject({method:'turn/interrupt',params:{turnId:'turn-2'}});
});
it('keeps the configured Windows executable when a Linux daemon package is present',async()=>{
 const {personalCodexServerExecutable}=await import('../src/server/agent-workbench/runtime.js');
 const env={CODEX_HOME:folder()},directory=join(env.CODEX_HOME,'packages','app-server-daemon','current','bin');
 mkdirSync(directory,{recursive:true});
 writeFileSync(join(directory,'codex'),'fixture',{mode:0o700});
 const executable=join(env.CODEX_HOME,'codex.exe');
 expect(personalCodexServerExecutable(executable,env,'win32')).toBe(executable);
 expect(personalCodexServerExecutable(null,env,'win32')).toBeNull();
});
it.skipIf(process.platform==='win32')('uses the active Linux daemon package for the personal catalog and respects explicit or standalone CLIs',async()=>{
 const {personalCodexServerExecutable}=await import('../src/server/agent-workbench/runtime.js');
 const {chmodSync,mkdirSync,realpathSync,symlinkSync}=await import('node:fs');
 const env={CODEX_HOME:folder()};
 const packages=join(env.CODEX_HOME,'packages','app-server-daemon');
 const release=join(packages,'releases','active'),binary=join(release,'bin','codex');
 const fallback='/standalone/codex';
 expect(personalCodexServerExecutable(fallback,env,'linux')).toBe(fallback);
 mkdirSync(join(release,'bin'),{recursive:true});
 writeFileSync(binary,'fixture',{mode:0o600});
 symlinkSync(release,join(packages,'current'));
 expect(personalCodexServerExecutable(fallback,env,'linux')).toBe(fallback);
 chmodSync(binary,0o700);
 expect(personalCodexServerExecutable(fallback,env,'linux')).toBe(realpathSync(binary));
 for(const key of ['MAC_BUTLER_CODEX_BIN','MAC_BUTLER_CODEX_CLI']){
  expect(personalCodexServerExecutable(fallback,{...env,[key]:fallback},'linux')).toBe(fallback);
 }
 expect(personalCodexServerExecutable(fallback,env,'darwin')).toBe(fallback);
});
it('isolates native history while reusing only the existing host auth file by reference',async()=>{
 const {prepareCodexServerHome}=await import('../src/server/agent-workbench/runtime.js');
 const {lstatSync,readlinkSync,existsSync}=await import('node:fs');
 const root=folder(),source=join(root,'host'),runtime=join(root,'runtime');
 const {secureDirectory}=await import('../src/shared/private-files.mjs');
 secureDirectory(source);
 const auth=join(source,'auth.json');
 writeFileSync(auth,'fixture',{mode:0o600});writeFileSync(join(source,'state.sqlite'),'PRIVATE_HISTORY');
 const home=prepareCodexServerHome(runtime,source);
 const ref=join(home,'auth.json');
 if(process.platform==='win32'){
  const original=lstatSync(auth,{bigint:true});
  expect(lstatSync(ref,{bigint:true})).toMatchObject({dev:original.dev,ino:original.ino,nlink:2n});
 }else{
  expect(home).toBe(runtime);expect(lstatSync(ref).isSymbolicLink()).toBe(true);expect(readlinkSync(ref)).toBe(auth);
 }
 expect(existsSync(join(home,'state.sqlite'))).toBe(false);
 expect(()=>prepareCodexServerHome(source,source)).toThrow();
});

it('routes Magic Space dispatches to its Server thread, preserves receipts and isolates result directories',async()=>{
 const root=folder(),rpc=new FakeRpc(),store=new CodexServerStore(join(root,'server.sqlite'));
 const service=new CodexServerService({rpc,store,directory:root,projects:()=>[],documentInputs:async(id,request)=>({images:[join(root,'annotation.png')],writableRoots:[join(root,'results',id,request.requestId)]})});cleanup.push(()=>service.close());await service.connect();
 const s=service.create({requestId:randomUUID(),title:'Files',projectId:null}),other=service.create({requestId:randomUUID(),title:'Other',projectId:null});
 service.settings(s.id,{model:'test',effort:'high'});
 const request={requestId:randomUUID(),text:'Modify the original file.',attachmentIds:[randomUUID()]};
 const first=await service.sendDocument(s.id,request);await idle(service,s.id);await service.sendDocument(s.id,request);
 expect(first.threadId).toBe(s.id);expect(first.requestId).toBe(request.requestId);
 const calls=rpc.calls.filter(c=>c.method==='turn/start');expect(calls).toHaveLength(1);
 expect(calls[0].params).toMatchObject({threadId:rpc.native,effort:'high',input:[{type:'text',text:request.text},{type:'localImage',path:join(root,'annotation.png')}],sandboxPolicy:{type:'workspaceWrite',writableRoots:[join(root,'results',s.id,request.requestId)]}});
 expect(service.deliveries(other.id,[request.requestId])).toEqual([]);
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 expect(service.deliveries(s.id,[request.requestId])[0]).toMatchObject({status:'completed',turnId:'turn-1'});
 service.close();const restored=new CodexServerService({rpc:new FakeRpc(),store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 expect(restored.deliveries(s.id,[request.requestId])[0]).toMatchObject({status:'completed',text:request.text});
 expect(restored.fileDetail(s.id).session).toMatchObject({id:s.id,cwd:s.cwd,archived:false});
 expect(restored.hasSession('not-a-session')).toBe(false);
});
it('keeps a rejected document receipt failed when a later turn completes',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Receipts',projectId:null});
 const first={requestId:randomUUID(),text:'rejected',model:'test',effort:'medium'};
 rpc.handler=async method=>{if(method==='thread/start')return {thread:{id:rpc.native,turns:[]}};if(method==='turn/start')throw Object.assign(Error('rejected'),{rpcRejected:true});return {};};
 service.send(s.id,first);await idle(service,s.id);expect(service.deliveries(s.id,[first.requestId])[0]).toMatchObject({status:'failed',turnId:null});
 rpc.handler=null;const second={...first,requestId:randomUUID(),text:'accepted'};service.send(s.id,second);await idle(service,s.id);
 rpc.emit('turn/started',{threadId:rpc.native,turn:{id:'turn-1',status:'inProgress'}});
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 expect(service.deliveries(s.id,[first.requestId])[0]).toMatchObject({status:'failed',turnId:null});
 expect(service.deliveries(s.id,[second.requestId])[0]).toMatchObject({status:'completed',turnId:'turn-1'});
 rpc.emit('turn/started',{threadId:rpc.native,turn:{id:'turn-1',status:'inProgress'}});rpc.emit('$disconnected',{});
 rpc.history=[{id:'turn-1',status:'completed',items:[{id:'native-user',clientId:second.requestId,type:'userMessage',content:[{type:'text',text:'accepted'}]}]}];
 expect((await service.sync(s.id)).state).toBe('completed');expect(service.deliveries(s.id,[first.requestId])[0]).toMatchObject({status:'failed',turnId:null});
});

it('projects generated images from live events and history without duplicating bytes or losing them on restart',async()=>{
 const {service,rpc,root,store}=await setup(),s=service.create({requestId:randomUUID(),title:'Images',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'Draw a cat',model:'test',effort:'medium'});await idle(service,s.id);
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=',savedPath=join(root,'native-generated.png');writeFileSync(savedPath,Buffer.from(png,'base64'));
 const item={type:'imageGeneration',id:'image-1',status:'completed',revisedPrompt:'a cat',transparentBackground:false,failure:null,savedPath,result:png};
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item});
 const {SessionImages}=await import('../src/server/session-images.js'),images=new SessionImages();
 const {createCodexServerHandlers}=await import('../src/server/remote/agent-workbench.js');
 const handlers=createCodexServerHandlers(service,images);
 const read=async()=>{const result=await handlers['codexServer.session']({params:{id:s.id}} as any,{assertAuthorized:()=>{}} as any);return (result as any).body;};
 const detail=await read(),message=detail.messages.find((m:any)=>m.id==='image-1');
 expect(message?.images).toHaveLength(1);expect(message.images[0].url).toMatch(/^\/api\/session-images\//);
 expect(JSON.stringify(detail)).not.toContain(savedPath);expect(JSON.stringify(detail)).not.toContain(png);
 const token=message.images[0].url.split('/').at(-1);expect((await images.read(token))?.bytes).toEqual(Buffer.from(png,'base64'));
 expect(JSON.stringify(store.all())).not.toContain(png);
 rpc.history=[{id:'turn-1',status:'completed',items:[item]}];await service.sync(s.id);await service.sync(s.id);
 expect((await read()).messages.filter((m:any)=>m.images?.length)).toHaveLength(1);
 service.close();const restored=new CodexServerService({rpc:new FakeRpc(),store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});cleanup.push(()=>restored.close());
 const projected=await images.project(restored.fileDetail(s.id),'codex');expect(projected.items.find(m=>m.id==='image-1')?.images?.[0].url).toBeTruthy();
});
it('retains a bounded image result when older native items have no saved path and reports unavailable output',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Legacy images',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'Draw',model:'test',effort:'medium'});await idle(service,s.id);
 const result='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=';
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:{id:'older-image',type:'imageGeneration',status:'completed',failure:null,result}});
 const {SessionImages}=await import('../src/server/session-images.js'),images=new SessionImages();
 let detail=await images.project(service.fileDetail(s.id),'codex');const url=detail.items.find(m=>m.id==='older-image')?.images?.[0].url;
 expect(url).toBeTruthy();expect((await images.read(url!.split('/').at(-1)!))?.bytes).toEqual(Buffer.from(result,'base64'));
 for(const [id,output] of [['bad-image','not-a-base64-image'],['remote-image','https://outside.invalid/image.png']])rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:{id,type:'imageGeneration',status:'completed',result:output}});
 detail=await images.project(service.fileDetail(s.id),'codex');for(const id of ['bad-image','remote-image'])expect(detail.items.find(m=>m.id===id)?.images?.[0].unavailable).toBe(true);
 rpc.emit('item/completed',{threadId:'another-thread',turnId:'turn-1',item:{id:'foreign',type:'imageGeneration',status:'completed',result}});expect(service.session(s.id).messages.some(m=>m.id==='foreign')).toBe(false);
});

it('accepts image notifications and history larger than 16 MiB without silently timing out',async()=>{
 const root=folder(),fixture=join(root,'large-image.mjs');writeFileSync(fixture,`import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!m.id)return;const item={id:'image',type:'imageGeneration',status:'completed',savedPath:'/native/image.png',result:'A'.repeat(17*1024*1024)};if(m.method==='read')process.stdout.write(JSON.stringify({method:'item/completed',params:{threadId:'native',turnId:'turn',item}})+'\\n');process.stdout.write(JSON.stringify({id:m.id,result:m.method==='initialize'?{}:{thread:{turns:[{items:[item]}]}}})+'\\n');});`);
 const rpc=new CodexServerConnection({executable:()=>process.execPath,args:[fixture],timeoutMs:2000});cleanup.push(()=>rpc.close());
 const events:RpcEvent[]=[];rpc.onEvent(e=>events.push(e));const result=await rpc.request<any>('read');
 expect(result.thread.turns[0].items[0].savedPath).toBe('/native/image.png');expect((events.find(e=>e.method==='item/completed')?.params.item as any)?.savedPath).toBe('/native/image.png');
},10000);
it('rejects oversized protocol frames explicitly and releases pending calls before their timeout',async()=>{
 const root=folder(),fixture=join(root,'oversize.mjs');writeFileSync(fixture,`import readline from 'node:readline';readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(!m.id)return;if(m.method==='initialize')process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');else process.stdout.write('A'.repeat(4096));});`);
 const rpc=new CodexServerConnection({executable:()=>process.execPath,args:[fixture],timeoutMs:5000,maxFrameBytes:1024});cleanup.push(()=>rpc.close());
 const outcome=rpc.request('read').then(()=>'',e=>e.message);expect(await outcome).toMatch(/消息.*上限/);
},3000);

it('sends registered image inputs exactly once and exposes the same picture immediately in history',async()=>{
 const root=folder(),rpc=new FakeRpc(),store=new CodexServerStore(join(root,'images.sqlite')),prepare=vi.fn(async()=>({images:[join(root,'picture.png')],writableRoots:[]}));
 const service=new CodexServerService({rpc,store,directory:root,projects:()=>[],documentInputs:prepare});cleanup.push(()=>service.close());await service.connect();
 const s=service.create({requestId:randomUUID(),title:'attachments',projectId:null}),request={requestId:randomUUID(),text:'look',model:'test',effort:'medium',attachmentIds:[randomUUID()]};
 await service.sendRequest(s.id,request);await idle(service,s.id);await service.sendRequest(s.id,request);
 expect(prepare).toHaveBeenCalledTimes(1);expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
 expect(rpc.calls.find(c=>c.method==='turn/start')?.params.input).toContainEqual({type:'localImage',path:join(root,'picture.png')});
 expect(service.session(s.id).messages[0].imageSources?.[0].path).toBe(join(root,'picture.png'));expect(service.deliveries(s.id)[0].attachmentIds).toEqual(request.attachmentIds);
});

it('runs UW discussion and delegates to Server while the desktop bridge is unavailable',async()=>{
 const {service,rpc,root}=await setup();const {UwStore}=await import('../src/server/uw/store');const {UwService}=await import('../src/server/uw/service');const {createServerUwPorts}=await import('../src/server/agent-workbench/uw-ports');
 const s=service.create({requestId:randomUUID(),title:'Server UW',projectId:null}),store=new UwStore(join(root,'uw.sqlite'));
 const unavailable=vi.fn(async()=>{throw Error('Desktop bridge is offline');});
 const ports=createServerUwPorts(service,{read:unavailable,readTurn:unavailable},{status:unavailable,list:unavailable,send:unavailable,reconcile:unavailable});
 const uw=new UwService({store,...ports,projectRoot:root,dataDir:root,driverFactory:async()=>({decide:async()=>({kind:'send',message:'Read current project'}),close:async()=>{}})});
 try{
  expect((await uw.get(s.id)).session?.title).toBe('Server UW');const task=await uw.send(s.id,{requestId:randomUUID(),text:'帮我读取项目'});
  await vi.waitFor(()=>expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1));
  expect(store.get(task.id)?.threadId).toBe(s.id);expect(service.session(s.id).messages[0].text).toContain('Read current project');expect(unavailable).not.toHaveBeenCalled();
 }finally{await uw.close();store.close();}
});
it.each(['thread/turns/list','thread/read'])('collects a routed terminal snapshot via %s before releasing its original connection',async(methodWithItems)=>{
 const head=new FakeRpc(),finished=vi.fn(async()=>{});
 const {service,rpc}=await setup({inference:{begin:async()=>head,finish:finished,ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 const session=service.create({requestId:randomUUID(),title:'原连接',projectId:null},{id:randomUUID(),inferenceSource:'owner-brain'});
 service.send(session.id,{requestId:randomUUID(),text:'你好',model:'test',effort:'medium',inferenceSource:'owner-brain'});await idle(service,session.id);
 head.handler=async method=>{
  expect(finished).not.toHaveBeenCalled();
  if(method==='thread/turns/list'&&methodWithItems==='thread/read')return {data:[]};
  expect(method).toBe(methodWithItems);
  const turn={id:'turn-1',status:'completed',items:[{type:'agentMessage',id:'answer',phase:'final_answer',text:'原会话回复'}]};
  return method==='thread/read'?{thread:{id:head.native,turns:[turn]}}:{data:[{...turn,itemsView:'full'}]};
 };
 head.emit('turn/completed',{threadId:head.native,turn:{id:'turn-1',status:'completed',itemsView:'notLoaded',items:[]}});
 await vi.waitFor(()=>expect(finished).toHaveBeenCalled());
 expect(service.session(session.id).replyBoundaryTurnId).toBe('turn-1');
 expect(service.turnReplies(session.id,'turn-1').map(r=>r.text)).toEqual(['原会话回复']);
 expect(rpc.calls.some(c=>c.method==='thread/turns/list')).toBe(false);
});

it.each([false,true])('uses the current device choice for normal workspace Server sends and preserves an explicit delegated source (delegated=%s)',async delegated=>{
 const id=randomUUID(),head=new FakeRpc(),begin=vi.fn(async(_input:unknown)=>head);
 const catalog={connected:true,account:'chatgpt' as const,source:'group-pool' as const,error:'',models:[{id:'test',name:'Test',efforts:['medium'],defaultEffort:'medium',isDefault:true}]};
 const server=await setup({inferenceCatalog:async required=>required==='owner-brain'?null:catalog,followsDeviceSource:sessionId=>sessionId===id,inferenceEnabled:()=>true,inference:{begin,finish:async()=>{},ready:()=>true,remember:()=>{}}});
 Object.assign(server.rpc,{reset:async()=>{}});
 const s=server.service.create({requestId:randomUUID(),title:'Ordinary workspace session',projectId:null},{id,inferenceSource:'owner-brain'});
 await server.service.sendRequest(s.id,{requestId:randomUUID(),text:'use current device choice',model:'test',effort:'medium',...delegated?{inferenceSource:'group-pool' as const}:{}});
 await idle(server.service,s.id);
 expect(begin).toHaveBeenCalledOnce();
 if(delegated)expect(begin.mock.calls[0][0]).toMatchObject({requiredSource:'group-pool'});
 else expect(begin.mock.calls[0][0]).not.toHaveProperty('requiredSource');
 expect(head.calls.some(c=>c.method==='turn/start')).toBe(true);
});

it.each(['message','document'] as const)('routes an existing collaboration project %s through its owner when opened from the office',async entry=>{
 const projectId=randomUUID(),id=randomUUID(),head=new FakeRpc(),begin=vi.fn(async(_input:unknown)=>head);
 const models=[{id:'test',name:'Test',efforts:['medium'],defaultEffort:'medium',isDefault:true}];
 const f=await setup({projects:()=>[{id:projectId,name:'协作项目',roots:[folder()]}],
  collaborationSession:(_id,project)=>project===projectId,explicitLocal:()=>true,followsDeviceSource:()=>true,
  inferenceCatalog:async source=>source?{connected:true,account:'chatgpt',source,error:'',models}:null,
  inference:{ready:()=>true,remember:()=>{},begin,finish:async()=>{}}});
 Object.assign(f.rpc,{reset:async()=>{}});
 f.service.create({projectId,requestId:randomUUID(),title:'旧会话'},{id,inferenceSource:'group-pool'});
 const request={requestId:randomUUID(),text:'继续',model:'test',effort:'medium'};
 if(entry==='message')await f.service.sendRequest(id,request);else await f.service.sendDocument(id,request);
 await idle(f.service,id);
 expect(begin.mock.calls[0]?.[0]).toMatchObject({sessionId:id,requiredSource:'owner-brain'});
 expect(f.rpc.calls.filter(call=>call.method==='turn/start')).toHaveLength(0);
 expect(head.calls.filter(call=>call.method==='turn/start')).toHaveLength(1);
});

it('rejects a conflicting delegated pool constraint on a collaboration project before accepting its turn',async()=>{
 const begin=vi.fn(),f=await setup({collaborationSession:()=>true,explicitLocal:()=>true,
  followsDeviceSource:()=>true,inference:{ready:()=>true,remember:()=>{},begin,finish:async()=>{}}});
 const session=f.service.create({projectId:null,requestId:randomUUID(),title:'房间'}),request={requestId:randomUUID(),text:'委派',model:'test',effort:'medium'};
 await expect(f.service.sendRequest(session.id,{...request,inferenceSource:'group-pool'})).rejects.toThrow();
 await expect(f.service.sendDocument(session.id,request,undefined,undefined,'group-pool')).rejects.toThrow();
 expect(f.service.deliveries(session.id)).toHaveLength(0);expect(begin).not.toHaveBeenCalled();
});

it('returns a room message receipt accepted before owner routing without delivering it twice',async()=>{
 let collaborative=false;
 const f=await setup({collaborationSession:()=>collaborative,followsDeviceSource:()=>true});
 const session=f.service.create({projectId:null,title:'房间',requestId:randomUUID()});
 const input={requestId:randomUUID(),text:'已接受的消息',model:'test',effort:'medium'};
 await f.service.sendRequest(session.id,input);await idle(f.service,session.id);
 collaborative=true;
 expect((await f.service.sendRequest(session.id,input)).id).toBe(session.id);
 await expect(f.service.sendRequest(session.id,{...input,text:'不同内容'})).rejects.toThrow();
 expect(f.rpc.calls.filter(call=>call.method==='turn/start')).toHaveLength(1);
});

it('steers the running collaboration turn exactly once on its original owner connection',async()=>{
 const head=new FakeRpc(),begin=vi.fn(async()=>head),allowSteer=vi.fn(()=>()=>{});
 const {service,rpc}=await setup({collaborationSession:()=>true,inference:{begin,allowSteer,ready:()=>true,remember:()=>{},finish:async()=>{}},documentInputs:async()=>({images:['/registered/image.png'],writableRoots:[]})});
 const s=service.create({requestId:randomUUID(),title:'Room',projectId:null}),first=randomUUID();
 service.send(s.id,{requestId:first,text:'原任务',model:'test',effort:'medium'});await idle(service,s.id);
 head.handler=async method=>method==='turn/steer'?{turnId:'turn-1'}:{};
 const follow={requestId:randomUUID(),text:'补充',attachmentIds:[randomUUID()],expectedTurnId:'turn-1',model:'test',effort:'medium'};
 await Promise.all([service.sendRequest(s.id,follow),service.sendRequest(s.id,follow)]);
 expect(service.directory().capabilities?.steer).toBe(1);expect(service.session(s.id).canSteer).toBe(true);
 expect(head.calls.filter(c=>c.method==='turn/steer').map(c=>c.params)).toEqual([{threadId:head.native,expectedTurnId:'turn-1',clientUserMessageId:follow.requestId,input:[{type:'text',text:'补充',text_elements:[]},{type:'localImage',path:'/registered/image.png'}]}]);
 expect(begin).toHaveBeenCalledOnce();expect(allowSteer).toHaveBeenCalledOnce();expect(rpc.calls.some(c=>c.method==='turn/steer')).toBe(false);
 expect(service.deliveries(s.id).map(m=>[m.id,m.turnId,m.status])).toEqual([[first,'turn-1','running'],[follow.requestId,'turn-1','running']]);
 head.emit('turn/completed',{threadId:head.native,turn:{id:'turn-1',status:'completed',items:[]}});
 expect((await service.sendRequest(s.id,follow)).messages.filter(m=>m.id===follow.requestId)).toHaveLength(1);
 await expect(service.sendRequest(s.id,{...follow,expectedTurnId:'other-turn'})).rejects.toThrow();
 await expect(service.sendRequest(s.id,{...follow,requestId:randomUUID()})).rejects.toThrow();
 expect(head.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});

async function setupRoomSteering(){
 const owner=new FakeRpc(),f=await setup({collaborationSession:()=>true,
  inference:{begin:async()=>owner,allowSteer:()=>()=>{},ready:()=>true,remember:()=>{},finish:async()=>{}},
  documentInputs:async(_id,request)=>({images:(request.attachmentIds??[]).map(id=>'/registered/'+id),writableRoots:[]})});
 return {...f,rpc:owner};
}

it('keeps ordinary local workbench turns on the existing send path',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'local',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium'});await idle(service,s.id);
 expect(service.session(s.id).canSteer).toBe(false);
 await expect(service.sendRequest(s.id,{requestId:randomUUID(),expectedTurnId:'turn-1',text:'extra',model:'test',effort:'medium'})).rejects.toThrow();
 expect(rpc.calls.some(call=>call.method==='turn/steer')).toBe(false);
});

it.each(['unique','different image','two native matches','two local matches','different turn','other client','wire client ID'] as const)(
 'reconciles a missing room steering acknowledgement only with same-turn identity: %s',async scenario=>{
 const {service,rpc}=await setupRoomSteering(),s=service.create({requestId:randomUUID(),title:'Room history',projectId:null});
 const first=randomUUID(),attachment=randomUUID(),follow={requestId:randomUUID(),expectedTurnId:'turn-1',text:'inspect',attachmentIds:[attachment],model:'test',effort:'medium'};
 service.send(s.id,{requestId:first,text:'initial',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.handler=async()=>{throw Error('lost reply');};
 await service.sendRequest(s.id,follow);
 if(scenario==='two local matches')await service.sendRequest(s.id,{...follow,requestId:randomUUID()});
 expect(service.deliveries(s.id,[follow.requestId])[0].status).toBe('delivery_unknown');
 const initial={id:'first-native',type:'userMessage',clientId:first,content:[{type:'text',text:'initial'}]};
 const row={id:'follow-native',type:'userMessage',content:[{type:'text',text:'inspect'},
  {type:'localImage',path:'/registered/'+(scenario==='different image'?randomUUID():attachment)}],
  ...scenario==='wire client ID'?{clientUserMessageId:follow.requestId}:scenario==='other client'?{clientId:randomUUID()}:{}};
 const rows=scenario==='two native matches'?[row,{...row,id:'another-native'}]:[row];
 rpc.handler=null;
 rpc.history=[{id:'turn-1',status:'completed',items:[initial,{id:'progress',type:'agentMessage',text:'working'},...scenario==='different turn'?[]:rows]}];
 if(scenario==='different turn')rpc.history.push({id:'turn-2',status:'completed',items:rows});
 for(let n=0;n<2;n++){
  const updated=await service.sync(s.id);
  if(scenario==='unique'||scenario==='wire client ID'){
   expect(updated.messages.map(m=>m.id)).toEqual([first,'progress',follow.requestId]);
   expect(service.deliveries(s.id,[follow.requestId])[0]).toMatchObject({turnId:'turn-1',status:'completed'});
  }else {
   expect(service.deliveries(s.id,[follow.requestId])[0]).toMatchObject({turnId:null,status:'delivery_unknown'});
   expect(updated.messages.some(m=>m.id===row.id)).toBe(true);
  }
 }
});

it('fences steering during an approval and remembers a lost native acknowledgement without altering the task',async()=>{
 const {service,rpc}=await setupRoomSteering(),s=service.create({requestId:randomUUID(),title:'running',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium'});await idle(service,s.id);
 const follow={requestId:randomUUID(),text:'extra',model:'test',effort:'medium',expectedTurnId:'turn-1'};
 for(const notify of rpc.listeners)notify({id:7,method:'item/tool/requestUserInput',params:{threadId:rpc.native,turnId:'turn-1',questions:[{id:'q',question:'Approve?'}]}});
 await expect(service.sendRequest(s.id,follow)).rejects.toThrow();expect(service.session(s.id).pending).toHaveLength(1);
 rpc.emit('serverRequest/resolved',{threadId:rpc.native,requestId:7});
 rpc.handler=async()=>{throw Error('lost reply');};
 await service.sendRequest(s.id,follow);
 expect(service.deliveries(s.id,[follow.requestId])[0]).toMatchObject({status:'delivery_unknown'});
 expect(service.session(s.id).state).toBe('running');
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 await service.sendRequest(s.id,follow);
 expect(service.deliveries(s.id,[follow.requestId])[0].status).toBe('delivery_unknown');
 expect(rpc.calls.filter(c=>c.method==='turn/steer')).toHaveLength(1);
});

it('keeps each locally acknowledged steer once and in native order when history uses new user item IDs',async()=>{
 const {service,rpc}=await setupRoomSteering(),s=service.create({requestId:randomUUID(),title:'History',projectId:null});
 const first=randomUUID(),follow=randomUUID();
 service.send(s.id,{requestId:first,text:'initial',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.handler=async()=>({turnId:'turn-1'});
 await service.sendRequest(s.id,{requestId:follow,text:'extra',model:'test',effort:'medium',expectedTurnId:'turn-1'});
 rpc.handler=null;rpc.history=[{id:'turn-1',status:'completed',items:[
  {id:'new-first',type:'userMessage',content:[{type:'text',text:'initial'}]},
  {id:'intermediate',type:'agentMessage',text:'progress'},
  {id:'new-steer',type:'userMessage',content:[{type:'text',text:'extra'}]}]}];
 await service.sync(s.id);await service.sync(s.id);
 expect(service.session(s.id).messages.map(m=>m.id)).toEqual([first,'intermediate',follow]);
});

it('hides steering for a managed worker whose active source has no confirmed stop support',async()=>{
 const head=new FakeRpc(),{service}=await setup({collaborationSession:()=>true,inference:{begin:async()=>head,canSteer:()=>false,ready:()=>true,remember:()=>{},finish:async()=>{}}});
 const s=service.create({requestId:randomUUID(),title:'team',projectId:null});
 service.send(s.id,{requestId:randomUUID(),text:'work',model:'test',effort:'medium'});await idle(service,s.id);
 expect(service.session(s.id).canSteer).toBe(false);
 await expect(service.sendRequest(s.id,{requestId:randomUUID(),text:'extra',model:'test',effort:'medium',expectedTurnId:'turn-1'})).rejects.toThrow();
 expect(head.calls.some(c=>c.method==='turn/steer')).toBe(false);
});

it('reopens a pending steering receipt as unknown after its original completed and never sends it again',async()=>{
 const original=await setupRoomSteering(),s=original.service.create({requestId:randomUUID(),title:'Recovered',projectId:null});
 const follow={requestId:randomUUID(),text:'extra',model:'test',effort:'medium',expectedTurnId:'turn-1'};
 original.service.send(s.id,{requestId:randomUUID(),text:'original',model:'test',effort:'medium'});await idle(original.service,s.id);
 let settle!:(v:unknown)=>void;
 original.rpc.handler=async method=>method==='turn/steer'?new Promise(resolve=>{settle=resolve;}):{};
 const pending=original.service.sendRequest(s.id,follow);
 await vi.waitFor(()=>expect(settle).toBeDefined());
 original.rpc.emit('turn/completed',{threadId:original.rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 original.service.close();
 const rpc=new FakeRpc(),next=new CodexServerService({rpc,directory:original.root,projects:()=>[],store:new CodexServerStore(join(original.root,'server.sqlite'))});cleanup.push(()=>next.close());
 settle({turnId:'turn-1'});await pending;
 await next.sendRequest(s.id,follow);
 expect(next.deliveries(s.id,[follow.requestId])[0]).toMatchObject({turnId:null,status:'delivery_unknown'});
 expect(rpc.calls.some(c=>c.method==='turn/steer')).toBe(false);
});

it('includes only the last finished assistant turn in the directory during the following turn',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'目录摘要',projectId:null});
 expect(service.catalogSession(s.id).summary.lastCompletedTurn).toBeNull();
 const send=async()=>{service.send(s.id,{requestId:randomUUID(),text:'fixture',model:'test',effort:'medium'});await idle(service,s.id);};
 await send();
 const final={type:'agentMessage',id:'final',phase:'final_answer',text:'fixture-only message'};
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-1',item:final});
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[final]}});
 await send();
 rpc.emit('item/completed',{threadId:rpc.native,turnId:'turn-2',item:{type:'agentMessage',id:'progress',phase:'commentary',text:'still working'}});
 const priorCalls=rpc.calls.length,summary=service.catalogSession(s.id).summary;
 const ordinal=service.history(s.id).messages.find(item=>item.id==='final')!.ordinal;
 expect(summary.latestTurn).toMatchObject({id:'turn-2',status:'inProgress'});
 expect(summary.lastCompletedTurn).toMatchObject({id:'turn-1',status:'completed',ordinal});
 expect(JSON.stringify(summary)).not.toContain('fixture-only message');
 expect(rpc.calls).toHaveLength(priorCalls);
});

it('keeps a newer turn running when earlier completion or stop arrives late',async()=>{
 const {service,rpc}=await setup(),s=service.create({requestId:randomUUID(),title:'Two turns',projectId:null});
 const send=async()=>{service.send(s.id,{requestId:randomUUID(),text:'run',model:'test',effort:'medium'});await idle(service,s.id);};
 const finish=()=>rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[]}});
 await send();finish();await send();
 expect(service.catalogSession(s.id).summary.state).toBe('running');
 finish();
 rpc.emit('turn/started',{threadId:rpc.native,turn:{id:'turn-1',status:'inProgress'}});
 expect(service.session(s.id)).toMatchObject({turnId:'turn-2',state:'running'});
 await expect(service.stop(s.id,'turn-1')).rejects.toThrow('已结束或更换');
 expect(rpc.calls.some(call=>call.method==='turn/interrupt')).toBe(false);
 await service.stop(s.id,'turn-2');
 expect(rpc.calls.at(-1)).toMatchObject({method:'turn/interrupt',params:{turnId:'turn-2'}});
});

it('binds a new Server voice chat once to its own native thread without creating a text turn',async()=>{
 const {service,rpc}=await setup(),session=service.create({requestId:randomUUID(),title:'Voice',projectId:null});
 const [a,b]=await Promise.all([service.voiceBinding(session.id),service.voiceBinding(session.id)]);
 expect(a.rpc).toBe(rpc);expect(a.threadId).toBe(rpc.native);expect(b.threadId).toBe(rpc.native);
 expect(rpc.calls.filter(c=>c.method==='thread/start')).toHaveLength(1);
 expect(rpc.calls.some(c=>c.method==='turn/start')).toBe(false);
 expect(service.session(session.id).messages).toEqual([]);
});

it('denies voice for managed sources and bound collaboration sessions before opening native threads',async()=>{
 for(const policy of [{inferenceEnabled:()=>true},{collaborationSession:()=>true}]){
  const {service,rpc}=await setup(policy);
  const session=service.create({requestId:randomUUID(),title:'Managed voice',projectId:null});
  await expect(service.voiceBinding(session.id)).rejects.toThrow('额度来源');
  expect(rpc.calls.some(c=>c.method==='thread/start'||c.method==='thread/realtime/start')).toBe(false);
 }
});
it('requires reselection before a document turn if saved personal model settings are unavailable',async()=>{
 const {service,rpc}=await setup({sessionDefaults:()=>({model:'removed',effort:'high',permissionMode:'read-only'})});
 const s=service.create({requestId:randomUUID(),title:'Document',projectId:null});
 await expect(service.sendDocument(s.id,{requestId:randomUUID(),text:'document'})).rejects.toThrow('重新选择');
 expect(rpc.calls.some(c=>c.method==='thread/start')).toBe(false);
});

it('routes a team request through the active managed source, without inheriting document roots or full access',async()=>{
 const head=new FakeRpc(),documentInputs=vi.fn(async()=>({images:[],writableRoots:['/other/documents']}));
 const {service,rpc}=await setup({documentInputs,newSessionPermissionMode:'full-access',
  inferenceCatalog:async()=>({connected:true,account:'chatgpt',source:'owner-brain',models:[{id:'test',name:'Test',isDefault:true,defaultEffort:'medium',efforts:['medium']}],error:''}),
  inferenceEnabled:()=>true,inference:{begin:async()=>head,remember:()=>{},finish:async()=>{},ready:()=>true}});
 const team=service.create({requestId:randomUUID(),projectId:null,title:'Isolated worker'},undefined,'team');
 const request={requestId:randomUUID(),text:'summary',model:'test',effort:'medium'};
 await service.sendRequest(team.id,request,undefined,{summaryOnly:true});
 await idle(service,team.id);
 expect(documentInputs).not.toHaveBeenCalled();
 expect(rpc.calls.some(c=>c.method==='thread/start'||c.method==='turn/start')).toBe(false);
 expect(head.calls.find(c=>c.method==='thread/start')?.params).toMatchObject({sandbox:'workspace-write',approvalPolicy:'on-request'});
 expect(head.calls.find(c=>c.method==='turn/start')?.params).toMatchObject({environments:[],clientUserMessageId:request.requestId});
});
it('makes the glossary available to a new personal Server thread without changing turn text or team settings',async()=>{
 const {service,rpc}=await setup({guideEntry:join(folder(),'guide-stdio.js')});
 for(const origin of ['user','team'] as const){
  const s=service.create({requestId:randomUUID(),title:'Guide',projectId:null},undefined,origin);
  rpc.native=randomUUID();
  service.send(s.id,{requestId:randomUUID(),text:'解释一下 M 空间',model:'test',effort:'medium'});
  await idle(service,s.id);
  const start=rpc.calls.filter(c=>c.method==='thread/start').at(-1)!.params;
  expect(JSON.stringify(start.config).includes('cloustra_guide')).toBe(origin==='user');
  const turn=rpc.calls.filter(c=>c.method==='turn/start').at(-1)!.params;
  expect(turn.input).toMatchObject([{type:'text',text:'解释一下 M 空间'}]);
  expect(JSON.stringify(turn.input)).not.toContain('Magic Space');
  if(origin==='user'){
   expect(turn.additionalContext).toMatchObject({'cloustra.product':{kind:'application',value:expect.stringContaining('previews, annotations and versions')}});
   expect(JSON.stringify(turn.additionalContext)).not.toContain('解释一下');
  }else expect(turn.additionalContext).toBeUndefined();
 }
});

it('can extend a pre-glossary personal workspace session with read-only help but excludes rooms and unclassified sessions',async()=>{
 for(const eligible of ['personal','room','unknown']){
  const old=await setup();
  const s=old.service.create({requestId:randomUUID(),title:'Earlier',projectId:null});
  old.store.save({...s,nativeThreadId:'native-thread'});
  old.service.close();
  const rpc=new FakeRpc(),service=new CodexServerService({store:new CodexServerStore(join(old.root,'server.sqlite')),directory:old.root,projects:()=>[],rpc,
   guideEntry:'/example/guide-stdio.js',personalWorkspace:id=>id===s.id&&eligible!=='unknown',collaborationSession:()=>eligible==='room'});
  cleanup.push(()=>service.close());
  await service.connect();
  service.send(s.id,{requestId:randomUUID(),text:'hello',model:'test',effort:'medium'});
  await idle(service,s.id);
  const resume=rpc.calls.find(c=>c.method==='thread/resume');
  if(eligible!=='room')expect(resume?.params.threadId).toBe('native-thread');
  expect(JSON.stringify(resume?.params??{}).includes('cloustra_guide')).toBe(eligible==='personal');
 }
});

it('resumes interrupted Server turns repeatedly without new user messages, including after a restart',async()=>{
 let archived=false;
 const {service,rpc,root}=await setup({isArchived:()=>archived,newSessionPermissionMode:'read-only'});
 const {id}=service.create({requestId:randomUUID(),title:'Paused',projectId:null});
 await service.sendRequest(id,{requestId:randomUUID(),model:'test',effort:'high',text:'original'});
 await vi.waitFor(()=>expect(service.session(id).state).toBe('running'));
 await service.stop(id,'turn-1');
 expect(service.session(id).pausedTurnId).toBeUndefined();
 function interrupt(turnId:string){
  const turn={id:turnId,status:'interrupted',items:[{id:'partial-'+turnId,type:'agentMessage',text:'partial'}]};
  rpc.history.push(turn);rpc.emit('turn/completed',{threadId:rpc.native,turn});
 }
 interrupt('turn-1');
 expect(service.history(id,undefined,1).pausedTurnId).toBe('turn-1');
 expect(service.directory().sessions[0].pausedTurnId).toBe('turn-1');
 expect(service.directory().capabilities).toMatchObject({resumeInterruptedTurn:1});
 expect(service.directory().capabilities?.continueTurn).toBeUndefined();
 const requestId=randomUUID();
 const resume=(turnId='turn-1')=>service.continueTurn(id,turnId,{requestId},()=>{});
 await expect(resume('other')).rejects.toThrow('已结束或更换');
 archived=true;
 await expect(resume()).rejects.toThrow('已归档');
 expect(service.session(id).archived).toBe(true);
 expect(()=>service.settings(id,{model:'test',effort:'medium'})).toThrow('已归档');
 archived=false;
 await Promise.all([resume(),resume()]);
 await vi.waitFor(()=>expect(service.session(id).turnId).toBe('turn-2'));
 expect(service.session(id).pausedTurnId).toBeUndefined();
 const calls=rpc.calls.filter(c=>c.method==='turn/start');
 expect(calls).toHaveLength(2);
 expect(calls[1].params).toMatchObject({threadId:rpc.native,model:'test',effort:'high',input:[],turnTrigger:'resume_interrupted_task',sandboxPolicy:{type:'readOnly'}});
 expect(calls[1].params).not.toHaveProperty('clientUserMessageId');
 expect(calls[1].params).not.toHaveProperty('additionalContext');
 expect(service.session(id).messages.filter(m=>m.role==='user').map(m=>m.text)).toEqual(['original']);
 expect(service.deliveries(id)).toHaveLength(1);
 expect(service.session(id)).not.toHaveProperty('resumes');
 await service.stop(id,'turn-2');
 interrupt('turn-2');
 expect(service.catalogSession(id)).toMatchObject({pausedTurnId:'turn-2',summary:{latestTurn:{id:'turn-2',status:'interrupted'}}});
 expect(service.directory().sessions[0].pausedTurnId).toBe('turn-2');
 service.close();
 const restored=new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[]});
 cleanup.push(()=>restored.close());
 await restored.connect();
 await restored.sync(id);
 expect(await restored.continueTurn(id,'turn-1',{requestId},()=>{})).toMatchObject({requestId,status:'interrupted'});
 expect(restored.session(id).pausedTurnId).toBe('turn-2');
 const next=await restored.continueTurn(id,'turn-2',{requestId:randomUUID()},()=>{});
 expect(next.status).toBe('running');
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(3);
 expect(restored.session(id).messages.filter(m=>m.role==='user').map(m=>m.text)).toEqual(['original']);
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-3',status:'failed',items:[]}});
 expect(restored.session(id).pausedTurnId).toBeUndefined();
 expect(restored.continuationReceipt(id,next.requestId)).toMatchObject({status:'failed'});
});

async function pausedServer(){
 const {service,rpc}=await setup();
 const {id}=service.create({requestId:randomUUID(),title:'Interrupted',projectId:null});
 await service.sendRequest(id,{requestId:randomUUID(),model:'test',effort:'medium',text:'original'});
 await idle(service,id);
 const turn={id:'turn-1',status:'interrupted',items:[]};
 rpc.history.push(turn);rpc.emit('turn/completed',{threadId:rpc.native,turn});
 const requestId=randomUUID(),resume=(authorize=()=>{})=>service.continueTurn(id,turn.id,{requestId},authorize);
 return {service,rpc,id,turn,resume};
}

it('rechecks access before an empty Server turn and allows an explicit retry after a definite refusal',async()=>{
 const {service,rpc,id,turn,resume}=await pausedServer();
 let authorized=true;
 rpc.handler=async(method)=>{
  if(method==='thread/turns/list'){authorized=false;return {data:[turn]};}
  throw Error('unexpected request');
 };
 await expect(resume(()=>{if(!authorized)throw Error('revoked');})).rejects.toThrow('revoked');
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
 expect(service.session(id).pausedTurnId).toBe(turn.id);
 rpc.handler=null;
 expect(await resume()).toMatchObject({status:'running'});
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(2);
 expect(service.session(id).messages.filter(m=>m.role==='user')).toHaveLength(1);
});

it('will not resume a stale Server turn after native history advances',async()=>{
 const {service,rpc,id,resume}=await pausedServer();
 rpc.history.push({id:'turn-2',status:'completed',items:[]});
 expect(await resume()).toMatchObject({status:'failed'});
 expect(service.session(id).pausedTurnId).toBeUndefined();
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(1);
});

it('recovers a lost empty Server turn acknowledgement from native history without replaying it',async()=>{
 const {service,rpc,id,turn,resume}=await pausedServer();
 rpc.handler=async(method)=>{
  if(method==='thread/turns/list')return {data:[turn]};
  throw Error('lost reply');
 };
 expect(await resume()).toMatchObject({status:'delivery_unknown'});
 expect(await resume()).toMatchObject({status:'delivery_unknown'});
 rpc.handler=null;
 rpc.history.push({id:'turn-2',status:'interrupted',items:[]});
 await service.sync(id);
 expect(await resume()).toMatchObject({status:'interrupted'});
 expect(service.session(id).pausedTurnId).toBe('turn-2');
 expect(rpc.calls.filter(c=>c.method==='turn/start')).toHaveLength(2);
});

it('keeps the original routed inference source and model settings on an empty Server turn',async()=>{
 const head=new FakeRpc(),begin=vi.fn(async()=>head);
 const {service,rpc}=await setup({inferenceCatalog:async()=>({connected:true,account:'chatgpt',source:'owner-brain',models:[{id:'test',name:'Test',efforts:['high','medium'],defaultEffort:'high',isDefault:true}],error:''}),
  inference:{begin,finish:async()=>{},ready:()=>true,remember:()=>{}},inferenceEnabled:()=>true});
 Object.assign(rpc,{reset:async()=>{}});
 const {id}=service.create({requestId:randomUUID(),title:'Paused',projectId:null});
 await service.sendRequest(id,{requestId:randomUUID(),model:'test',effort:'high',text:'original',inferenceSource:'owner-brain'});
 await idle(service,id);
 service.settings(id,{model:'test',effort:'medium'});
 const turn={id:'turn-1',status:'interrupted',items:[]};
 head.history.push(turn);head.emit('turn/completed',{threadId:head.native,turn});
 const requestId=randomUUID();
 expect(await service.continueTurn(id,turn.id,{requestId},()=>{})).toMatchObject({status:'running'});
 expect(begin).toHaveBeenLastCalledWith(expect.objectContaining({invocationId:requestId,requiredSource:'owner-brain'}));
 expect(rpc.calls.some(c=>c.method==='turn/start')).toBe(false);
 expect(head.calls.filter(c=>c.method==='turn/start').at(-1)?.params).toMatchObject({model:'test',effort:'high',input:[]});
 expect(service.session(id).effort).toBe('medium');
});
