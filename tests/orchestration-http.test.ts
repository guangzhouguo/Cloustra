import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {MobileAccess} from '../src/server/mobile-access.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
import {classifyRemoteRoute,matchRemoteCall} from '../src/shared/remote/registry.js';
import {randomUUID} from 'node:crypto';

const cleanup:(()=>Promise<void>)[]=[];
it('mounts acceptance on the real authenticated host without starting or rewriting its task',async()=>{
 const f=await fixture(),created=await f.request('/runs',{requestId:'acceptance-existing',objective:'Existing task',parallelWorkers:2});
 const id=created.data.run.id,path=`/acceptance/legacy/${id}`;
 expect((await f.request(path,undefined,f.remote)).status).toBe(401);
 const initial=await f.request(path,undefined,f.paired);expect(initial.status).toBe(200);expect(initial.data.checks).toEqual([]);
 const input={requestId:randomUUID(),expectedRevision:0,checks:[{id:'C1',title:'结果可查看',method:'打开结果',expected:'完整显示',requiredEvidence:['text']}]};
 expect((await f.request(path+'/plan',input,{'x-butler-token':''})).status).toBe(403);
 const plan=await f.request(path+'/plan',input,f.paired);expect(plan.status).toBe(200);expect(plan.data.checks).toHaveLength(1);
 const result=await f.request(path+'/rounds',{requestId:randomUUID(),expectedRevision:1,sourceVersion:plan.data.source.version,provenance:{entry:'actual product',environment:'paired test',capturedAt:'2026-11-02T00:00:00Z'},cases:[{id:'C1',status:'pass',surface:'web',observation:'结果完整',evidence:[{name:'result.txt',mime:'text/plain',description:'产品结果文本',base64:Buffer.from('Product output').toString('base64'),inspected:true}]}]},f.paired);
 expect(result.status).toBe(200);const evidenceId=result.data.rounds[0].cases[0].evidence[0].id;
 expect((await f.request(path+'/evidence/'+evidenceId,undefined,f.paired)).data.base64).toBe(Buffer.from('Product output').toString('base64'));
 const decision=await f.request(path+'/reviews',{requestId:randomUUID(),expectedRevision:2,checkId:'C1',roundId:result.data.rounds[0].id,decision:'accept',reason:'checked'},f.paired);expect(decision.status).toBe(409);
 expect(f.starts).toBe(0);expect((await f.request(`/runs/${id}`)).data.run.status).toBe(created.data.run.status);
 expect(isAllowedPublicRequest('GET','/api/orchestration'+path)).toBe(true);
 for(const action of ['plan','rounds','reviews','repair']){expect(isAllowedPublicRequest('POST','/api/orchestration'+path+'/'+action)).toBe(true);expect(classifyRemoteRoute('POST','/api/orchestration'+path+'/'+action)).toBe('cloud-only');}
 expect(isAllowedPublicRequest('POST','/api/orchestration'+path+'/execute')).toBe(false);
});
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(enabled=true){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-http-')),state=new Store(join(directory,'state.sqlite')),mobile=new MobileAccess({dataDir:directory});
  mobile.configure({host:'orchestration.example.ts.net',ownerLogin:'owner@example.test'});
  let starts=0;
  const service=enabled?new OrchestrationService({dataDir:join(directory,'orchestration'),adapterFactory:()=>({
    start:async()=>{starts++;throw new Error('/private/provider/secret must never reach HTTP');},
    createThread:async()=>{throw Error('Unexpected');},resumeThread:async()=>{},runTurn:async()=>{throw Error('Unexpected');},
    reconcile:async()=>({kind:'not_found'}),interrupt:async()=>{},close:async()=>{},
  })}):undefined;
  const app=createApp({orchestration:service,store:state,adapter:new CodexAdapter({codexHome:join(directory,'empty-codex')}),
    runtime:{send:async input=>state.createTask(input).task,stop:async()=>{},close:async()=>{}},
    projectRoot:directory,dataDir:directory,token:'test-csrf',credentialConfigured:false,mobileAccess:mobile});
  const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const port=(server.address() as {port:number}).port;
  cleanup.push(async()=>{
    server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));
    await service?.close();state.close();rmSync(directory,{recursive:true,force:true});
  });
  function request(path:string,body?:unknown,headers:Record<string,string>={},raw=false){
    return new Promise<{status:number;data:any;headers:Record<string,unknown>}>((resolve,reject)=>{
      const request=httpRequest(`http://127.0.0.1:${port}/api/orchestration${path}`,{method:body===undefined?'GET':'POST',
        headers:{'content-type':'application/json','x-butler-token':'test-csrf',...headers}},response=>{
        const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(chunk));
        response.on('end',()=>resolve({status:response.statusCode!,data:JSON.parse(Buffer.concat(chunks).toString()),headers:response.headers}));
      });
      request.on('error',reject);request.end(body===undefined?undefined:raw?String(body):JSON.stringify(body));
    });
  }
  const remote={host:'orchestration.example.ts.net',origin:'https://orchestration.example.ts.net','tailscale-user-login':'owner@example.test'};
  const paired=mobile.pair(mobile.createCode().code,'test phone');
  return {request,service,dbPath:join(directory,'orchestration','orchestration.sqlite'),remote,paired:{...remote,cookie:`__Host-butler-session=${paired.token}`},get starts(){return starts;}};
}

it('reports a disabled host honestly without enabling or creating a control service',async()=>{
  const f=await fixture(false),capabilities=await f.request('/capabilities');
  expect(capabilities.status).toBe(200);
  expect(capabilities.data).toMatchObject({supported:true,enabled:false,available:false,localOnly:true});
  expect((await f.request('/runs')).status).toBe(503);
  expect((await f.request('/runs',{requestId:'create',objective:'Bounded task',parallelWorkers:2})).data.code).toBe('ORCHESTRATION_DISABLED');
  expect(f.starts).toBe(0);
});

it('requires host CSRF and accepts the existing paired remote grant',async()=>{
  const f=await fixture(),input={requestId:'create',objective:'Bounded task',parallelWorkers:2};
  expect((await f.request('/runs',input,{'x-butler-token':''})).status).toBe(403);
  expect((await f.request('/capabilities',undefined,f.remote)).status).toBe(401);
  expect((await f.request('/capabilities',undefined,f.paired)).data.pairedRemote).toBe(true);
  expect((await f.request('/runs',input,f.paired)).status).toBe(201);
  expect(f.service!.list()).toHaveLength(1);expect(f.starts).toBe(0);
});

it('creates idle runs, returns bounded projections, and never executes from GET or duplicate creation',async()=>{
  const f=await fixture(),input={requestId:'create',objective:'Bounded task',parallelWorkers:2};
  const created=await f.request('/runs',input),id=created.data.run.id;
  expect(created.status).toBe(201);expect(created.data.run.control.phase).toBe('idle');
  expect((await f.request('/runs',input)).data.run.id).toBe(id);
  expect((await f.request(`/runs/${id}`)).data.run.id).toBe(id);
  const list=await f.request('/runs');
  expect(list.data.runs).toHaveLength(1);expect(list.data.runs[0]).not.toHaveProperty('finalReport');
  expect(list.headers['cache-control']).toBe('no-store');
  expect((await f.request('/runs',{...input,objective:'Different'})).data.code).toBe('REQUEST_CONFLICT');
  expect(f.starts).toBe(0);
});

it('rejects provider settings, controller scopes, arbitrary dispatch and unsupported actions',async()=>{
  const f=await fixture(),input={requestId:'create',objective:'Bounded task',parallelWorkers:2};
  for(const extra of [{owner:'forged',epoch:1},{codexBin:'/tmp/attacker'},{threadId:'foreign'},{adapterFactory:'unsafe'},{leadPolicy:{id:'forged'}},{strategy:{mode:'direct'}},{coordinationPolicy:'legacy'},{gatewayContract:{workerProvider:'deepseek-chat'}},{provider:'deepseek-chat'},{credentialSource:{kind:'dsh-reference',path:'/private/key'}},{baseUrl:'https://other.invalid'}]){
    expect((await f.request('/runs',{...input,...extra})).data.code).toBe('INVALID_INPUT');
  }
  const created=await f.request('/runs',input),id=created.data.run.id;
  expect((await f.request(`/runs/${id}/resume`,{requestId:'resume',mode:'continuous',scope:{owner:'forged'}})).status).toBe(400);
  for(const action of ['plan','delegate','review','complete','dispatch','consult_peer','review_peer']){
    expect((await f.request(`/runs/${id}/${action}`,{})).status).toBe(404);
  }
  expect(f.starts).toBe(0);
});

it('returns safe bounded errors for invalid bodies, limits and model startup failures',async()=>{
  const f=await fixture();
  expect((await f.request('/runs','{broken',{},true)).data.code).toBe('INVALID_INPUT');
  expect((await f.request('/runs',{requestId:'huge',objective:'x'.repeat(140000),parallelWorkers:1})).status).toBe(413);
  expect((await f.request('/runs',{requestId:'limit',objective:'Task',parallelWorkers:5})).status).toBe(400);
  expect((await f.request('/runs?scope=forged')).status).toBe(400);
  const created=await f.request('/runs',{requestId:'create',objective:'Task',parallelWorkers:1}),id=created.data.run.id;
  const input={requestId:'resume',mode:'continuous'};
  expect((await f.request(`/runs/${id}/resume`,input)).status).toBe(202);
  await f.service!.waitForIdle();
  const detail=await f.request(`/runs/${id}`);
  expect(detail.data.run.control).toMatchObject({phase:'blocked',lastError:'ORCHESTRATION_ERROR'});
  expect(JSON.stringify(detail.data)).not.toContain('/private/provider');
  expect((await f.request(`/runs/${id}/resume`,input)).status).toBe(202);
  expect(f.starts).toBe(1);
});

it('exposes only the requested remote task surface',()=>{
 for(const path of ['/api/orchestration/capabilities','/api/orchestration/runs','/api/orchestration/runs/run'])expect(isAllowedPublicRequest('GET',path)).toBe(true);
 for(const action of ['resume','pause','acceptance','cancel'])expect(isAllowedPublicRequest('POST','/api/orchestration/runs/run/'+action)).toBe(true);
 for(const action of ['retry','inputs','catalog','credentials'])expect(isAllowedPublicRequest('POST','/api/orchestration/runs/run/'+action)).toBe(false);
 expect(isAllowedPublicRequest('POST','/api/orchestration/capabilities')).toBe(false);expect(isAllowedPublicRequest('DELETE','/api/orchestration/runs/run')).toBe(false);
});

it('keeps paired orchestration on HTTP without advertising direct execution or exposing local recovery',()=>{
 const id='12345678-1234-4234-8234-123456789abc';
 for(const [method,path] of [
  ['GET','/api/orchestration/smart/capabilities'],
  ['POST',`/api/orchestration/code/jobs/${id}/actions`],
  ['POST',`/api/orchestration/plans/plans/${id}/revise`],
  ['GET','/api/orchestration/plans/intake/status'],
  ['POST',`/api/orchestration/plans/intake/tasks/${id}/cancel`],
 ]){
  expect(isAllowedPublicRequest(method,path),path).toBe(true);
  expect(classifyRemoteRoute(method,path)).toBe('cloud-only');
  expect(matchRemoteCall(method,path,{})).toBeNull();
 }
 for(const path of [`/api/orchestration/runs/${id}/retry`,`/api/orchestration/runs/${id}/inputs`,'/api/gpt-plan-local/mcp','/api/chatgpt-bridge/mcp']){
  expect(classifyRemoteRoute('POST',path)).toBe('local-only');
  expect(isAllowedPublicRequest('POST',path)).toBe(false);
 }
 expect(isAllowedPublicRequest('POST',`/api/orchestration/plans/plans/${id}/execute-arbitrary`)).toBe(false);
});

it('exposes bounded local-only retry preparation without automatically restarting the executor',async()=>{
  const f=await fixture(),created=await f.request('/runs',{requestId:'create',objective:'Recover a startup failure.',parallelWorkers:1}),id=created.data.run.id;
  expect((await f.request('/capabilities')).data.recovery).toEqual({retry:true});
  await f.request(`/runs/${id}/resume`,{requestId:'start',mode:'continuous'});await f.service!.waitForIdle();
  const detail=(await f.request(`/runs/${id}`)).data,source=detail.commands[0];
  expect(source.recovery.retryable).toBe(true);
  const body={requestId:'retry',commandId:source.id,reason:'Retry after repairing local configuration.'};
  expect((await f.request(`/runs/${id}/retry`,body,{'x-butler-token':''})).status).toBe(403);
  expect((await f.request(`/runs/${id}/retry`,body,f.paired)).data.code).toBe('LOCAL_ONLY');
  expect((await f.request(`/runs/${id}/retry`,{...body,scope:{owner:'forged'}})).status).toBe(400);
  expect((await f.request(`/runs/${id}/retry`,{...body,reason:'x'.repeat(8001)})).status).toBe(400);
  const prepared=await f.request(`/runs/${id}/retry`,body);
  expect(prepared.status).toBe(200);expect(prepared.data.run.control.phase).toBe('paused');
  expect(prepared.data.commands).toHaveLength(2);expect(f.starts).toBe(1);
  expect((await f.request(`/runs/${id}/retry`,body)).data).toEqual(prepared.data);
  expect((await f.request(`/runs/${id}/retry`,{...body,reason:'different'})).data.code).toBe('REQUEST_CONFLICT');
  expect(JSON.stringify(prepared.data)).not.toContain('/private/provider');expect(f.starts).toBe(1);
  expect(isAllowedPublicRequest('POST',`/api/orchestration/runs/${id}/retry`)).toBe(false);
});

it('advertises the controlled skill descriptor and persists it for UI runs without accepting client strategies',async()=>{
  const f=await fixture(),cap=(await f.request('/capabilities')).data;
  expect(cap.coordination).toMatchObject({strategy:true,skill:{id:'multi-agent-lead',version:4}});
  expect(cap.coordination.skill.sha256).toMatch(/^[a-f0-9]{64}$/);expect(cap.coordination.skill).not.toHaveProperty('content');
  expect(cap.clarifications).toEqual({supported:true,maxQuestionsPerTask:2});
  const created=await f.request('/runs',{requestId:'adaptive-create',objective:'Choose an appropriate strategy.',parallelWorkers:2});
  expect(created.data.run.leadPolicy).toEqual(cap.coordination.skill);expect(created.data.run.strategy).toBeUndefined();
  expect(created.data.run.interaction).toEqual({version:1,maxQuestionsPerTask:2});expect(created.data.clarifications).toEqual([]);
  expect((await f.request(`/runs/${created.data.run.id}/plan`,{requestId:'forged-plan',mode:'direct'})).status).toBe(404);
  expect((await f.request(`/runs/${created.data.run.id}/answer_question`,{requestId:'forged-reply',questionId:'fake',decision:'answer',text:'Invented fact',evidenceResultIds:[]})).status).toBe(404);
  expect((await f.request('/runs',{requestId:'forged-interaction',objective:'Cannot inject policy.',parallelWorkers:2,interaction:{version:1,maxQuestionsPerTask:99}})).status).toBe(400);
  expect(f.starts).toBe(0);
});

it('accepts only an idle exact local input append, with CSRF, bounded schema and durable replay',async()=>{
  const f=await fixture(),created=await f.request('/runs',{requestId:'create',objective:'Use the confirmed unit.',parallelWorkers:1}),id=created.data.run.id;
  const ledger=new OrchestrationStore(f.dbPath);
  try{
    const lease=ledger.acquireLease(id,'fixture-controller',10000);
    const main=(key:string)=>{const command=ledger.schedule(lease,[],[{dedupeKey:key,role:'main',input:'Review.'}])[0];ledger.claimCommand(lease,command.id);ledger.bindThread(lease,command.id,'main-thread');ledger.beginSubmission(lease,command.id);ledger.ackCommand(lease,command.id,key);return {runId:id,commandId:command.id,owner:lease.owner,epoch:lease.epoch};};
    const scope=main('main:1');ledger.planRun(scope,{requestId:'plan',mode:'delegated',reason:'Verify independently.',acceptance:'Use supplied facts.',ownWork:'Check arithmetic.'});
    const task=ledger.delegate(scope,{requestId:'task',taskKey:'task',capability:'analysis',instruction:'Compute.',acceptance:'Use confirmed unit.'});ledger.finishCommand(lease,scope.commandId,{status:'completed',text:'Delegated.'});
    const worker=ledger.schedule(lease,[],[{dedupeKey:'worker:1',role:'worker',taskId:task.id,input:'Compute or clarify.',expectedRevision:1,dependencyBindings:[],workerRound:0,clarificationBindings:[]}])[0];ledger.claimCommand(lease,worker.id);ledger.bindThread(lease,worker.id,'worker-thread');ledger.beginSubmission(lease,worker.id);ledger.ackCommand(lease,worker.id,'worker-turn');ledger.finishCommand(lease,worker.id,{status:'completed',text:JSON.stringify({kind:'question',taskId:task.id,attempt:1,answer:null,evidence:null,question:'Which unit?'})},{question:'Which unit?'});
    const q=ledger.snapshot(id).clarifications![0],reply=main('main:2');ledger.answerQuestion(reply,{requestId:'unable',questionId:q.id,decision:'unable',text:'The unit was not provided.',evidenceResultIds:[]});ledger.finishCommand(lease,reply.commandId,{status:'completed',text:'Waiting for unit.'});ledger.releaseLease(lease);
    const input={requestId:'input',questionId:q.id,expectedSubmissionCount:0,text:'CNY'};
    expect((await f.request(`/runs/${id}/inputs`,input,{'x-butler-token':''})).status).toBe(403);
    expect((await f.request(`/runs/${id}/inputs`,input,f.paired)).status).toBe(403);
    for(const invalid of [{...input,scope:reply},{...input,text:'x'.repeat(8001)},{...input,expectedSubmissionCount:2},{...input,decision:'answer'}])expect((await f.request(`/runs/${id}/inputs`,invalid)).status).toBe(400);
    const before=ledger.snapshot(id),saved=await f.request(`/runs/${id}/inputs`,input);
    expect(saved.status).toBe(200);expect(saved.data.userInputs).toHaveLength(1);expect(saved.data.run.control.phase).toBe('paused');
    expect((await f.request(`/runs/${id}/inputs`,input)).data.userInputs).toEqual(saved.data.userInputs);
    expect((await f.request(`/runs/${id}/inputs`,{...input,text:'USD'})).data.code).toBe('REQUEST_CONFLICT');
    expect((await f.request(`/runs/${id}/resolve_question`,{})).status).toBe(404);
    expect(ledger.snapshot(id).commands).toEqual(before.commands);expect(f.starts).toBe(0);
  }finally{ledger.close();}
});


it('accepts only an explicit paired or local bounded cancellation intent, with durable replay and no implicit execution',async()=>{
  const f=await fixture(),created=await f.request('/runs',{requestId:'cancel-create',objective:'Cancel before execution.',parallelWorkers:2}),id=created.data.run.id;
  expect((await f.request('/capabilities')).data.cancellation).toEqual({supported:true,interrupt:true});
  const body={requestId:'cancel',reason:'This objective is no longer needed.'},path=`/runs/${id}/cancel`;
  expect((await f.request(path,body,{'x-butler-token':''})).status).toBe(403);
  expect((await f.request(path,{...body,requestId:'mobile-invalid',force:true},f.paired)).status).toBe(400);
  for(const extra of [{threadId:'foreign'},{commandId:'foreign'},{scope:{epoch:99}},{force:true}])expect((await f.request(path,{...body,...extra})).status).toBe(400);
  for(const reason of ['', 'x'.repeat(8001)])expect((await f.request(path,{...body,reason})).status).toBe(400);
  const cancelled=await f.request(path,body);
  expect(cancelled.status).toBe(200);expect(cancelled.data.run).toMatchObject({status:'cancelled',cancellation:{reason:body.reason},control:{canCancel:false,canResume:false,canAccept:false}});
  expect((await f.request(path,body)).data).toEqual(cancelled.data);
  expect((await f.request(path,{...body,reason:'Changed'})).data.code).toBe('REQUEST_CONFLICT');
  expect((await f.request(path,{...body,requestId:'second'})).data.code).toBe('RUN_ALREADY_CANCELLED');
  expect((await f.request(`/runs/${id}/resume`,{requestId:'resume',mode:'continuous'})).data.code).toBe('RUN_NOT_RUNNING');
  expect(f.starts).toBe(0);expect(isAllowedPublicRequest('POST',`/api/orchestration${path}`)).toBe(true);
  expect(cancelled.data.run.cancellation).not.toHaveProperty('requestId');
});
