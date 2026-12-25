import {isAllowedPublicRequest} from '../src/server/public-policy';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,it,expect} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAsyncQuestions} from '../src/server/codex-async-questions';
import {CodexQuestionDismissals} from '../src/server/codex-question-dismissals';
import {withCodexControlSubmissions} from '../src/server/codex-control-submissions';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {CodexInteraction,CodexInteractionSource} from '../src/shared/codex-interactions';
import type {SessionDetail} from '../src/shared/types';
import * as legacy from './fixtures/codex-controls-legacy';
import {CodexAdapter} from '../src/server/adapters/codex';
const thread='11111111-1111-4111-8111-111111111111';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0))await close();});
it('recovers one rejected question through its durable submission route without reading all controls',async()=>{
  const root=mkdtempSync(join(tmpdir(),'butler-control-recovery-')),store=new Store(join(root,'state.sqlite')),dismissals=new CodexQuestionDismissals(':memory:');
  let attempts=0,views=0;
  const controls=withCodexControlSubmissions({
    list:async()=>{views++;return {threadId:thread,items:[]};},
    answer:async()=>{attempts++;throw Object.assign(Error('question closed'),{status:409,questionState:'unavailable'});},
    queue:async()=>({threadId:thread,activeTurnId:null,canSteer:false,items:[]}),actOnQueue:async()=>{throw Error('unused');},
  },dismissals.submissions);
  const server=createServer(createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',codexControls:controls,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('port');
  cleanups.push(async()=>{await new Promise<void>(r=>server.close(()=>r()));dismissals.close();store.close();rmSync(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${address.port}/api/apps/codex/sessions/${thread}/interactions`,clientRequestId='22222222-2222-4222-8222-222222222222';
  expect(await(await fetch(base)).json()).toMatchObject({submissionReceipts:'question-uuid-v1'});
  const post=()=>fetch(base+'/answer',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify({clientRequestId,requestId:'closed',decision:'allow'})});
  expect((await post()).status).toBe(409);
  expect(await(await fetch(base+`/submissions/${clientRequestId}?questionId=closed`)).json()).toMatchObject({threadId:thread,clientRequestId,questionId:'closed',status:'failed',questionState:'unavailable'});
  expect((await post()).status).toBe(409);expect(attempts).toBe(1);
  for(const suffix of [`${clientRequestId}`,`${clientRequestId}?questionId=closed&questionId=other`,'invalid?questionId=closed'])expect((await fetch(base+'/submissions/'+suffix)).status).toBe(400);
  expect(await(await fetch(base+`/submissions/${clientRequestId}?questionId=other`)).json()).toMatchObject({status:'unknown'});
  expect(await(await fetch(base.replace(thread,'33333333-3333-4333-8333-333333333333')+`/submissions/${clientRequestId}?questionId=closed`)).json()).toMatchObject({status:'unknown'});
  expect(views).toBe(1);
});
it('serves scoped controls and rejects unauthenticated or arbitrary control payloads',async()=>{
  const root=mkdtempSync(join(tmpdir(),'butler-controls-')),store=new Store(join(root,'state.sqlite'));
  const effects:unknown[]=[];
  const reads:Array<CodexInteractionSource|undefined>=[];
  const autoState={enabled:false,idleSeconds:30 as const,observedAt:new Date().toISOString(),nextAt:null};
  const controls={dismiss:async(threadId:string,body:any)=>{effects.push({threadId,body});return {threadId,nativePanel:'unsupported' as const,items:body.requestIds.map((requestId:string)=>({requestId,status:'ignored' as const}))};},setAutoApproval:async(threadId:string,enabled:boolean)=>{effects.push({threadId,enabled});return {...autoState,enabled};},approvalActivity:(threadId:string)=>{effects.push({threadId,activity:true});return autoState;},list:async(threadId:string,source?:CodexInteractionSource)=>{reads.push(source);return {threadId,source,items:[]};},answer:async(threadId:string,body:any)=>{effects.push({threadId,body});return {threadId,requestId:body.requestId,status:'resolved' as const};},queue:async(threadId:string)=>({threadId,activeTurnId:null,canSteer:false,items:[]}),actOnQueue:async(threadId:string,body:any)=>{effects.push({threadId,body});return {threadId,queueId:body.queueId,status:'deleted' as const};}};
  const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',codexControls:controls,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
  const server=createServer(app);
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('port');
  cleanups.push(async()=>{await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(root,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${address.port}/api/apps/codex/sessions/${thread}`;
  expect((await fetch(url+'/interactions')).status).toBe(200);
  const context={accessMode:'local' as const,csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){}};
  for(const source of ['live','history'] as const){
    const path=`/api/apps/codex/sessions/${thread}/interactions?source=${source}&capabilities=question-ignore-v1`;
    expect(await(await fetch(`http://127.0.0.1:${address.port}`+path)).json()).toMatchObject({threadId:thread,source,items:[]});
    expect(await app.locals.executeRemote(matchRemoteCall('GET',path),context)).toMatchObject({status:200,body:{threadId:thread,source,items:[]}});
  }
  expect(reads).toEqual([undefined,'live','live','history','history']);
  for(const query of ['source=unknown','source=live&source=history'])expect((await fetch(url+'/interactions?'+query)).status).toBe(400);
  expect(reads).toHaveLength(5);
  expect(await (await fetch(url+'/queue')).json()).toMatchObject({threadId:thread,items:[]});
  const body={requestId:'opaque',answers:{q:['A']}};
  const post=(path:string,value:unknown,auth=true)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{'X-Butler-Token':'fixture-token'}:{})},body:JSON.stringify(value)});
  expect((await post('/interactions/answer',body,false)).status).toBe(403);
  expect((await post('/interactions/answer',{...body,method:'arbitrary'})).status).toBe(400);
  expect((await post('/interactions/answer',{requestId:'opaque',answers:{q:[]}})).status).toBe(400);
  expect((await post('/queue/action',{queueId:'id',action:'arbitrary',revision:'a'.repeat(64),expectedTurnId:null})).status).toBe(400);
  expect(effects).toEqual([]);
  expect((await post('/interactions/answer',body)).status).toBe(200);
  const action={queueId:'native-queue',action:'delete',revision:'a'.repeat(64),expectedTurnId:null};
  expect((await post('/queue/action',action)).status).toBe(200);
  expect(effects).toEqual([{threadId:thread,body},{threadId:thread,body:action}]);
  const edit={queueId:'native-queue',action:'edit',revision:'b'.repeat(64),expectedTurnId:'active-turn',text:'edited prompt'};
  expect((await post('/queue/action',edit,false)).status).toBe(403);
  expect((await post('/queue/action',{...edit,text:undefined})).status).toBe(400);
  expect((await post('/queue/action',{...edit,text:'x'.repeat(50001)})).status).toBe(400);
  expect((await post('/queue/action',{...edit,attachmentIds:[]})).status).toBe(400);
  expect((await post('/queue/action',{...action,text:'not an edit'})).status).toBe(400);
  expect((await post('/queue/action',edit)).status).toBe(200);
  expect(effects.at(-1)).toEqual({threadId:thread,body:edit});

  const before=effects.length;
  expect((await post('/interactions/auto-approval',{enabled:true},false)).status).toBe(403);
  expect((await post('/interactions/activity',{},false)).status).toBe(403);
  expect((await post('/interactions/auto-approval',{enabled:true,scope:'all'})).status).toBe(400);
  expect((await post('/interactions/auto-approval',{enabled:'true'})).status).toBe(400);
  expect((await post('/interactions/activity',{threadId:'another'})).status).toBe(400);
  expect(effects).toHaveLength(before);
  expect(await (await post('/interactions/auto-approval',{enabled:true})).json()).toMatchObject({enabled:true,idleSeconds:30});
  expect((await post('/interactions/activity',{})).status).toBe(200);
  expect(effects.slice(before)).toEqual([{threadId:thread,enabled:true},{threadId:thread,activity:true}]);

  effects.length=0;
  const dismiss={requestIds:['async:one','async:two'],restore:true};
  expect((await post('/interactions/dismiss',dismiss,false)).status).toBe(403);
  for(const invalid of [{requestIds:[]},{requestIds:['same','same']},{requestIds:Array.from({length:101},(_,i)=>String(i))},{...dismiss,all:true},{...dismiss,restore:'yes'},{requestIds:['bad\u0000id']}])expect((await post('/interactions/dismiss',invalid)).status).toBe(400);
  expect(effects).toEqual([]);
  expect(await (await post('/interactions/dismiss',dismiss)).json()).toEqual({threadId:thread,nativePanel:'unsupported',items:[{requestId:'async:one',status:'ignored'},{requestId:'async:two',status:'ignored'}]});
  expect(effects).toEqual([{threadId:thread,body:dismiss}]);
  delete (controls as Partial<typeof controls>).dismiss;
  expect((await post('/interactions/dismiss',dismiss)).status).toBe(503);
  expect((await fetch(url.replace(thread,'bad')+'/interactions')).status).toBe(400);
});

it('negotiates ignored state while a base client can still refresh and answer unrelated live controls',async()=>{
  const root=mkdtempSync(join(tmpdir(),'butler-controls-legacy-')),store=new Store(join(root,'state.sqlite')),dismissals=new CodexQuestionDismissals(':memory:');
  const asyncQuestions=new CodexAsyncQuestions({dismissals,adapter:{read:async()=>({session:{id:thread,archived:false},items:[{id:'historical',turnId:'old-turn',turnStatus:'completed',kind:'agentMessage',role:'assistant',text:'',timestamp:null,asyncQuestions:[{title:'Historical?',options:['A']}]}],latestTurn:{id:'new-turn',status:'inProgress'}} as SessionDetail)},receipts:{get:()=>null,questionReplies:()=>[]},delivery:{send:async()=>{throw Error('must not send native answers');},queue:async()=>({threadId:thread,activeTurnId:null,canSteer:false,items:[]}),actOnQueue:async()=>{throw Error('must not mutate queue');}}});
  const live:CodexInteraction[]=[{id:'approval-live',threadId:thread,turnId:'new-turn',kind:'approval',title:'Approval',blocking:true,decisions:[{id:'once',label:'Allow once'}]},{id:'question-live',threadId:thread,turnId:'new-turn',kind:'question',title:'Live question',blocking:true,questions:[{id:'live-q',header:'',question:'Live?',isOther:true,isSecret:false,options:null}]}];
  const effects:unknown[]=[];
  const controls={dismiss:(id:string,body:any)=>asyncQuestions.dismiss(id,body),list:async(id:string)=>({...await asyncQuestions.list(id),items:live}),answer:async(id:string,body:any)=>{effects.push(body);return {threadId:id,requestId:body.requestId,status:'resolved' as const};},queue:async()=>({threadId:thread,activeTurnId:null,canSteer:false,items:[]}),actOnQueue:async()=>{throw Error('unused');}};
  const server=createServer(createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',codexControls:controls,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('port');
  cleanups.push(async()=>{await new Promise<void>(r=>server.close(()=>r()));dismissals.close();store.close();rmSync(root,{recursive:true,force:true});});
  const url=`http://127.0.0.1:${address.port}/api/apps/codex/sessions/${thread}/interactions`;
  const post=(path:string,body:unknown)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},body:JSON.stringify(body)});
  const before=legacy.validateInteractionView(thread,await (await fetch(url)).json());
  const requestId=before.questionHistory![0].id;
  expect((await post('/dismiss',{requestIds:[requestId]})).status).toBe(200);
  for(const query of ['', '?capabilities=unknown']){
    const view=legacy.validateInteractionView(thread,await (await fetch(url+query)).json());
    expect(view.questionHistory![0]).toMatchObject({id:requestId,state:'unavailable',detail:expect.stringContaining('忽略')});
    expect(view.questionHistory![0].canIgnore).toBeUndefined();expect(view.questionHistory![0].answers).toEqual({});
    expect(legacy.interactionCandidates(view,new Set()).map(item=>item.id)).toEqual(['approval-live','question-live']);
  }
  expect((await fetch(url+'?capabilities=question-ignore-v1&capabilities=unknown')).status).toBe(400);
  const compatible=legacy.validateInteractionView(thread,await (await fetch(url)).json());
  expect((await post('/answer',{requestId:'approval-live',decision:'once'})).status).toBe(200);
  const question=legacy.interactionCandidates(compatible,new Set()).find(item=>item.id==='question-live')!;
  const answer=legacy.buildCodexAnswer(question,{'live-q':{choice:null,text:'Current answer'}});
  expect((await post('/answer',answer)).status).toBe(200);
  expect(effects).toEqual([{requestId:'approval-live',decision:'once'},{requestId:'question-live',answers:{'live-q':['Current answer']}}]);
  const negotiated=await (await fetch(url+'?capabilities=question-ignore-v1')).json();
  expect(negotiated.questionHistory[0]).toMatchObject({id:requestId,state:'ignored',canIgnore:true});
  expect((await post('/dismiss',{requestIds:[requestId],restore:true})).status).toBe(200);
  expect((await (await fetch(url+'?capabilities=question-ignore-v1')).json()).questionHistory[0].state).toBe('unanswered');
});

it('allows only the scoped POST auto-approval routes through the public host policy',()=>{
  for(const action of ['auto-approval','activity']){
    const path=`/api/apps/codex/sessions/${thread}/interactions/${action}`;
    expect(isAllowedPublicRequest('POST',path)).toBe(true);expect(isAllowedPublicRequest('GET',path)).toBe(false);
  }
  expect(isAllowedPublicRequest('POST','/api/apps/codex/interactions/auto-approval')).toBe(false);
});
