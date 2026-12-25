import {expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';

it('wires both shadow stages through the actual app without changing creation, execution or the acceptance gate',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'jev-app-')),store=new Store(join(dir,'state.sqlite')),network=globalThis.fetch;
 const requests:unknown[]=[];
 vi.stubGlobal('fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)!=='https://api.typesafe.ai/v1/systemone')return network(input,init);
  const request=JSON.parse(String(init!.body));requests.push(request);
  return Response.json({model:'jev-synthetic',usage:{input_tokens:80,output_tokens:20},answers:request.questions.route?
   {route:{type:'choice',choice:'deep',confidence:1,probabilities:{deep:1,fast:0,insufficient_context:0}}}:
   {review:{type:'choice',choice:'review_normally',confidence:1,probabilities:{review_normally:1,inspect_gaps:0,insufficient_context:0}},objective_addressed:{type:'noul',noul:1},evidence_gaps:{type:'noul',noul:0}}});
 });
 const host={capabilities:()=>({available:true}),create:vi.fn(),list:()=>[]};
 const driver=vi.fn(async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify({action:'finish',message:'已根据材料完成总结。'}),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});});
 const smart=new SmartTaskService({dataDir:join(dir,'tasks'),model:'synthetic',host:host as any,credential:async()=> 'synthetic',leader:{driver}});
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(dir,'empty-codex')}),projectRoot:dir,dataDir:dir,token:'synthetic-local-token',credentialConfigured:true,
  orchestration:{...host,smart} as any,jevShadow:{enabled:true,apiKey:'synthetic-jev-key'},runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const headers={'Content-Type':'application/json','X-Butler-Token':'synthetic-local-token'};
 try{
  const capabilities=await network(base+'/api/agent-tasks/capabilities');
  expect(await capabilities.json()).toMatchObject({taskFilesVersion:1,dispatchReviewVersion:1});
  const contents=Buffer.from('Synthetic file content for the registered library.');
  const name='private-fixture.txt';
  await app.locals.hostLibrary.ingest('local',randomUUID(),{name},{name,mime:'text/plain',bytes:contents,size:contents.length});
  const listing=await network(base+'/api/agent-tasks/files?q=private-fixture');
  expect(listing.status).toBe(200);
  const library=await listing.json();
  expect(library).toMatchObject({items:[{name,available:true}]});
  expect(requests).toHaveLength(0);
  const created=await network(base+'/api/agent-tasks',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),kind:'text',objective:'总结这段材料'})});expect(created.status).toBe(201);
  const t=await created.json();expect(t).toMatchObject({leadAgent:'dsh-deepseek',status:'created'});expect(driver).not.toHaveBeenCalled();
  const audit=async()=>await(await network(base+'/api/agent-tasks/jev-shadow')).json();
  await expect.poll(async()=>(await audit()).records.filter((r:any)=>r.status==='recorded').length).toBe(1);
  expect((await audit()).records[0]).toMatchObject({stage:'routing',facts:{actualLead:'dsh-deepseek'},response:{answers:{route:{choice:'deep'}}}});
  const started=await network(base+'/api/agent-tasks/'+t.id+'/actions',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),action:'start'})});expect(started.status).toBe(200);await smart.waitForIdle();
  const snapshot=await(await network(base+'/api/agent-tasks/'+t.id)).json();expect(snapshot.task.status).toBe('submitted');expect(driver.mock.calls.map(([call])=>call.phase)).toEqual(['plan','review']);expect(host.create).not.toHaveBeenCalled();
  const acceptance=app.locals.acceptance,current=acceptance.detail(t.native);
  acceptance.publishAutomatic(t.native,{checks:[{id:'C1',title:'结果已保存',method:'读取宿主结果',expected:'非空',requiredEvidence:['text']}],round:{sourceVersion:current.source.version,provenance:{entry:'test host',environment:'synthetic',capturedAt:new Date().toISOString()},cases:[{id:'C1',status:'pass',observation:'非空',surface:'cli',evidence:[{name:'result.json',mime:'application/json',description:'合成结果',inspected:true,base64:Buffer.from('{"result":"ok"}').toString('base64')}]}]}});
  await expect.poll(async()=>(await audit()).records.filter((r:any)=>r.status==='recorded').length).toBe(2);
  expect((await audit()).records[0]).toMatchObject({stage:'evidence',response:{answers:{review:{choice:'review_normally'}}}});
  const accepted=await network(base+'/api/agent-tasks/'+t.id+'/actions',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),action:'accept',digest:snapshot.task.digest,expectedRevision:snapshot.task.revisions,reason:'尚未逐项人工审查'})});expect(accepted.status).toBe(409);expect(await accepted.json()).toMatchObject({code:'ACCEPTANCE_CHECKS_PENDING'});
  expect(acceptance.detail(t.native).reviews).toEqual([]);expect(smart.detail(t.native.id).acceptance).toBeFalsy();expect(requests).toHaveLength(2);expect(existsSync(join(dir,'jev-shadow','shadow.sqlite'))).toBe(true);
  // A task may share a registered file with its executor. The routing observer
  // still receives only its normal objective and policy fields, even before start.
  const attached=await network(base+'/api/agent-tasks',{method:'POST',headers,body:JSON.stringify({
   requestId:randomUUID(),kind:'text',objective:'整理共享材料',fileIds:[library.items[0].id],
  })});
  expect(attached.status).toBe(201);
  const next=await attached.json();
  expect(next.status).toBe('created');
  await expect.poll(async()=>(await audit()).records.find((r:any)=>r.taskId===next.id&&r.stage==='routing')?.status).toBe('recorded');
  expect(requests).toHaveLength(3);
  expect(JSON.stringify(requests)).not.toContain(name);
  expect(JSON.stringify(requests)).not.toContain(contents.toString());
  expect(driver.mock.calls.map(([call])=>call.phase)).toEqual(['plan','review']);
 }finally{
  await app.locals.closeJevShadow();await app.locals.hostLibrary.close();await smart.close();await app.locals.directManager.close();app.locals.closeUploadTransfers();app.locals.closeMspaceShares();app.locals.closeCredentialVault();
  await new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());});store.close();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});
 }
});
