import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import {CodexServerService} from '../src/server/agent-workbench/service';
import type {RpcEvent,ServerRpc} from '../src/server/agent-workbench/connection';
import {NativeRoomExecutor} from '../src/server/room-coordinator/native-executor';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {RoomHistoryIndex} from '../src/server/room-coordinator/history-index';
import {RoomMatcher} from '../src/server/room-coordinator/matcher';
import type {AppWorkspaceService} from '../src/server/app-workspace-service';
import type {ServerCatalog} from '../src/shared/agent-workbench';
const cleanup:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const rule='上海天气预报约定：以后下雨就从外滩改去上博。';
const requestText='  根据上海天气预报，把上海出差行程改到上博\n';
const scheduleText='上海出差行程原定明天09:00去外滩，下午去机场。';
const replyText='  已按原约定改为上博，原始时间安排保持不变。\n';
class WorkerRpc implements ServerRpc {
 listeners=new Set<(event:RpcEvent)=>void>();starts:Record<string,unknown>[]=[];fail=false;
 onEvent(fn:(event:RpcEvent)=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 async request<T>(method:string,params:Record<string,unknown>={}):Promise<T>{
  if(method==='thread/start'||method==='thread/resume')return {thread:{id:'executing-thread',turns:[]}} as T;
  if(method==='turn/start'){
   this.starts.push(params);const id='turn-'+this.starts.length;
   return {turn:{id,status:this.fail?'failed':'completed',itemsView:'full',items:[{id:'answer-'+id,type:'agentMessage',phase:'final_answer',text:replyText}]}} as T;
  }
  return {} as T;
 }
 async reset(){} respond(){} reject(){} close(){}
}
async function fixture(options:{nativeSource?:boolean;titleOnly?:boolean;both?:boolean;catalogRead?:()=>void}={}){
 const root=mkdtempSync(join(tmpdir(),'room-reference-delivery-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>workspace.close());
 const workspaceDb=new DatabaseSync(join(root,'workspace.sqlite'));cleanup.push(()=>workspaceDb.close());
 const project=workspace.createProjectDraft(randomUUID(),'受控房间',[root]);workspace.publishProject(project.id);
 const rpc=new WorkerRpc(),catalog:ServerCatalog={connected:true,account:'chatgpt',source:'owner-brain',error:'',models:[{id:'fixture',name:'Fixture',isDefault:true,defaultEffort:'medium',efforts:['medium']}]};
 let beforeBegin=()=>{};
 const server=new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[project],inferenceCatalog:async()=>{options.catalogRead?.();return catalog;},
  inference:{ready:()=>true,remember:()=>{},begin:async()=>{beforeBegin();return rpc;},finish:async()=>{}}});cleanup.push(()=>server.close());
 const worker=(title:string)=>{const s=workspace.createSessionDraft(randomUUID(),project.id,title,root);workspace.bindServerSession(s.id);workspace.publishSession(s.id);server.create({requestId:randomUUID(),projectId:project.id,title},{id:s.id,inferenceSource:'owner-brain'});return workspace.getSession(s.id)!;};
 let weather=worker('上海天气预报');
 if(options.nativeSource){workspaceDb.prepare("UPDATE sessions SET executionDriver=NULL,nativeThreadId='native-weather' WHERE id=?").run(weather.id);weather=workspace.getSession(weather.id)!;}
 const schedule=worker('上海出差行程');
 await server.connect('owner-brain');server.settings(schedule.id,{model:'fixture',effort:'medium',permissionMode:'read-only'});
 const executor=new NativeRoomExecutor({workspace,server,app:{read:async(id:string)=>({session:{id},items:[]})} as unknown as AppWorkspaceService,read:async()=>{throw Error('Desktop read is not used');}});
 const router={snapshot:()=>({model:'deepseek-fixture',revision:'fixed'}),run:async()=>({decision:{action:'delegate' as const,sessionId:schedule.id,referenceSessionIds:[weather.id]},model:'deepseek-fixture',connectionRevision:'fixed',usage:{inputTokens:1,outputTokens:1}})};
 const matcher=new RoomMatcher(async texts=>texts.map(()=>null));
 if(options.titleOnly)matcher.match=async()=>({route:'named',sessionId:schedule.id,ranked:[schedule.id,weather.id],references:[{sessionId:weather.id,messageId:'',text:weather.title}]});
 if(options.both)matcher.match=async(_text,_candidates,facts)=>({route:'named',sessionId:schedule.id,ranked:[schedule.id,weather.id],references:facts.filter(fact=>['old-rain-rule','recent-schedule'].includes(fact.messageId))});
 const configuration={dataDir:join(root,'rooms'),workspace,executor,router,matcher,autoStart:false};
 let rooms=new RoomCoordinatorService(configuration);cleanup.push(()=>rooms.close());const main=rooms.ensure(project.id);
 const index=new RoomHistoryIndex(rooms.store);
 index.save(main.id,weather,{items:[{id:'old-rain-rule',text:rule}],next:null});
 if(options.both)index.save(main.id,schedule,{items:[{id:'recent-schedule',text:scheduleText}],next:null});
 for(let i=0;i<120;i++)index.save(main.id,weather,{items:[{id:'recent-'+i,text:'新话题 '+i}],next:null});
 const foreign=workspace.createProjectDraft(randomUUID(),'另一个房间',[root]);workspace.publishProject(foreign.id);
 index.save('other-room',weather,{items:[{id:'foreign-secret',text:'上海天气预报：private-other-room'}],next:null});
 return {root,workspace,workspaceDb,project,foreign,weather,schedule,rpc,server,executor,main,index,beforeBegin(fn:()=>void){beforeBegin=fn;},get rooms(){return rooms;},async restart(){await rooms.close();rooms=new RoomCoordinatorService(configuration);},async pump(){await rooms.tick();await rooms.tick();await server.submissionHandoff(schedule.id,rooms.view(main.id).tasks[0]?.requestId??'');await rooms.tick();}};
}
it('delivers the older source-selected rule to the executing Server worker separately from visible user text and answer',async()=>{
 const f=await fixture();await f.restart();
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(1);
 expect(f.rooms.references(f.schedule.id).map(r=>r.text)).toContain(rule);
 expect(f.rpc.starts[0].input).toEqual([{type:'text',text:requestText,text_elements:[]}]);
 const context=f.rpc.starts[0].additionalContext as Record<string,{kind:string;name:string;value:string}>|undefined;
 expect(JSON.stringify(context??{})).toContain(rule);
 expect(Object.values(context!).every(entry=>entry.kind==='untrusted')).toBe(true);
 expect(Object.keys(context!)).toEqual(['conversation_references']);
 for(const entry of Object.values(context!))expect(entry.name).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
 expect(JSON.stringify(context)).not.toContain(f.weather.id);
 expect(JSON.stringify(context)).not.toContain(f.main.id);
 expect(JSON.stringify(context)).not.toContain(f.root);
 expect(JSON.stringify(context)).not.toMatch(/cloustra|codex|macbook|mac mini/i);
 expect(JSON.stringify(context??{})).not.toContain('private-other-room');
 expect(f.rpc.starts[0]).toMatchObject({approvalPolicy:'on-request',sandboxPolicy:{type:'readOnly',networkAccess:false}});
 expect(f.server.session(f.schedule.id).messages.filter(m=>m.role==='user').map(m=>m.text)).toEqual([requestText]);
 expect(f.rooms.read(f.main.id).items.filter(m=>m.role==='user'||m.role==='assistant').map(m=>m.text)).toEqual([requestText,replyText]);
});
it('delivers the same selected source facts on an explicit retry without rewriting the original request',async()=>{
 const f=await fixture();f.rpc.fail=true;
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 await vi.waitFor(()=>expect(f.rooms.view(f.main.id).tasks[0].state).toBe('failed'));
 const task=f.rooms.view(f.main.id).tasks[0];f.rpc.fail=false;
 await f.rooms.action(f.main.id,{requestId:randomUUID(),revision:f.rooms.view(f.main.id).room.revision,action:'retry',taskId:task.id},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(2);
 expect(JSON.stringify(f.rpc.starts[1].additionalContext??{})).toContain(rule);
 expect(f.rpc.starts[1].input).toEqual([{type:'text',text:requestText,text_elements:[]}]);
});

it('resolves a selected source title to relevant saved original lines before the worker starts',async()=>{
 const f=await fixture({titleOnly:true});
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 expect(JSON.stringify(f.rpc.starts[0].additionalContext??{})).toContain(rule);
 expect(JSON.stringify(f.rpc.starts[0].additionalContext??{})).not.toContain('old-rain-rule');
});
it('does not disclose a reference after its native source binding changes during inference preparation',async()=>{
 const f=await fixture({nativeSource:true});
 f.beforeBegin(()=>f.workspaceDb.prepare("UPDATE sessions SET nativeThreadId='replacement-thread' WHERE id=?").run(f.weather.id));
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(1);
 expect(JSON.stringify(f.rpc.starts[0].additionalContext??{})).not.toContain(rule);
 expect(f.rpc.starts[0].input).toEqual([{type:'text',text:requestText,text_elements:[]}]);
});

it.each(['archived','moved'] as const)('drops a source that is %s while inference is being prepared',async change=>{
 const f=await fixture();
 f.beforeBegin(()=>{if(change==='archived')f.workspaceDb.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(f.weather.id);else f.workspaceDb.prepare('UPDATE sessions SET projectId=? WHERE id=?').run(f.foreign.id,f.weather.id);});
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(1);expect(JSON.stringify(f.rpc.starts[0].additionalContext??{})).not.toContain(rule);
});
it('delivers both selected originals while keeping the public reference list external to the executor',async()=>{
 const f=await fixture({both:true});
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 const context=JSON.stringify(f.rpc.starts[0].additionalContext??{});
 expect(context).toContain(rule);expect(context).toContain(scheduleText);
 expect(context).toContain('source-1');expect(context).toContain('source-2');
 expect(context).not.toContain(f.schedule.id);expect(context).not.toContain(f.weather.id);
 expect(f.rooms.references(f.schedule.id).every(reference=>reference.sessionId!==f.schedule.id)).toBe(true);
});
it('bounds delivered source data without altering a large original user request',async()=>{
 const f=await fixture(),text=requestText+' '.repeat(12000);
 f.beforeBegin(()=>{
  const task=f.rooms.view(f.main.id).tasks[0],saved=f.rooms.store.get<{references:Array<{sessionId:string;messageId:string;text:string}>}>('room-references',task.sourceMessageId)!;
  saved.references.push(...Array.from({length:20},(_,i)=>({sessionId:f.weather.id,messageId:'extra-'+i,text:'旧天气资料'+i+'雨'.repeat(4000)})));
  f.rooms.store.set('room-references',task.sourceMessageId,saved);
 });
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text},()=>{});await f.pump();
 const context=f.rpc.starts[0].additionalContext as Record<string,{value:string}>;
 const value=Object.values(context)[0].value,references=JSON.parse(value).references;
 expect(Buffer.byteLength(value)).toBeLessThanOrEqual(8192);expect(references.length).toBeLessThanOrEqual(8);
 expect(value).toContain(rule);expect(references.some((entry:{text:string})=>entry.text.startsWith('旧天气资料'))).toBe(true);
 expect(f.rpc.starts[0].input).toEqual([{type:'text',text,text_elements:[]}]);
});
it('revalidates indexed legacy facts after restart without requiring a newly written source snapshot',async()=>{
 const f=await fixture();f.rpc.fail=true;
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 const task=f.rooms.view(f.main.id).tasks[0],saved=f.rooms.store.get<{sourceThreads?:unknown}>('room-references',task.sourceMessageId)!;
 delete saved.sourceThreads;f.rooms.store.set('room-references',task.sourceMessageId,saved);await f.restart();f.rpc.fail=false;
 await f.rooms.action(f.main.id,{requestId:randomUUID(),revision:f.rooms.view(f.main.id).room.revision,action:'retry',taskId:task.id},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(2);expect(JSON.stringify(f.rpc.starts[1].additionalContext??{})).toContain(rule);
});

it('does not carry a previous request reference packet into a later plain follow-up',async()=>{
 const f=await fixture();await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 const task=f.rooms.view(f.main.id).tasks[0];
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:'  继续\n',taskId:task.id},()=>{});await f.pump();
 expect(f.rpc.starts).toHaveLength(2);expect(f.rpc.starts[1].additionalContext).toEqual({});
 expect(f.rpc.starts[1].input).toEqual([{type:'text',text:'  继续\n',text_elements:[]}]);
});

it('survives a transient catalog timeout before reservation and submits the identical request once',async()=>{
 let fail=false;
 const f=await fixture({catalogRead(){if(fail)throw new DOMException('The operation was aborted due to timeout','TimeoutError');}});
 fail=true;
 await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
 const first=f.rooms.view(f.main.id).tasks[0];
 expect(first.state).toBe('queued');
 expect(f.server.deliveries(f.schedule.id,[first.requestId])).toHaveLength(0);
 fail=false;await f.restart();f.rooms.authorize(f.main.id,()=>{});
 f.rooms.store.db.exec("UPDATE effects SET due=0 WHERE kind='wake'");await f.pump();
 expect(f.rooms.view(f.main.id).tasks[0]).toMatchObject({requestId:first.requestId,assignmentId:first.assignmentId,state:'completed'});
 expect(f.rpc.starts).toHaveLength(1);
 expect(f.server.deliveries(f.schedule.id,[first.requestId])).toHaveLength(1);
});
it('stops retrying after three pre-reservation timeouts and does not retry authorization errors',async()=>{
 for(const denied of [false,true]){
  let armed=false,reads=0;
  const f=await fixture({catalogRead(){if(!armed)return;reads++;throw denied?Object.assign(Error('Forbidden'),{status:403}):new DOMException('Deadline','TimeoutError');}});
  armed=true;
  await f.rooms.send(f.main.id,{requestId:randomUUID(),text:requestText},()=>{});await f.pump();
  for(let n=0;n<4;n++){f.rooms.store.db.exec("UPDATE effects SET due=0 WHERE kind='wake'");await f.pump();}
  expect(f.rooms.view(f.main.id).tasks[0].state).toBe('failed');
  expect(reads).toBe(denied?1:3);expect(f.rpc.starts).toHaveLength(0);
 }
});
it('marks the relative order of verified room sources without inferring dates for independent worker history',async()=>{
 const {roomReferenceContext}=await import('../src/server/room-coordinator/references');
 const refs=[
  {sessionId:'one',messageId:'update',sourceSeq:85,text:'南门关闭，现改到东门。'},
  {sessionId:'two',messageId:'other',text:'原会话中还有独立的场馆说明。'},
  {sessionId:'one',messageId:'base',sourceSeq:2,text:'原计划从南门进场。'},
 ];
 const data=JSON.parse(roomReferenceContext(refs).conversation_references.value);
 expect(data.references.find((r:{text:string})=>r.text===refs[0].text)).toMatchObject({roomOrder:2});
 expect(data.references.find((r:{text:string})=>r.text===refs[2].text)).toMatchObject({roomOrder:1});
 expect(data.references.find((r:{text:string})=>r.text===refs[1].text)).not.toHaveProperty('roomOrder');
});

it('delivers a fifth independent source and distinguishes two topics sharing a worker without exposing identifiers',async()=>{
 const {roomReferenceContext}=await import('../src/server/room-coordinator/references');
 const rows=Array.from({length:6},(_,i)=>({text:'事实'+i,topicId:'topic-key-'+i,messageId:'item-key-'+i,sessionId:'session-key-'+Math.min(i,4),sourceSeq:i+1}));
 const data=roomReferenceContext([...rows,{...rows[4],text:'改到北门',messageId:'latest',sourceSeq:7}]).conversation_references.value;
 const refs=JSON.parse(data).references;
 expect(refs).toHaveLength(7);
 expect(refs[4].topic).toBeTruthy();
 expect(refs[4].topic).not.toBe(refs[5].topic);
 expect(refs[4].topic).toBe(refs[6].topic);
 expect(data).not.toContain('-key-');
});
