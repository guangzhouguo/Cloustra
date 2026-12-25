import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,existsSync,statSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import type {AgentTask} from '../src/shared/agent-task.js';
import {acceptanceView,type AcceptanceRecord} from '../src/shared/acceptance.js';
import {JevShadow,jevShadowConfig,type JevShadowPort} from '../src/server/orchestration/jev/shadow.js';
import {TypeSafeJevProvider,JevError,JEV_ENDPOINT,type JevProvider,type JevResponse} from '../src/server/orchestration/jev/provider.js';
import {evidenceObservation,routingObservation} from '../src/server/orchestration/jev/input.js';
import {AcceptanceService} from '../src/server/acceptance/service.js';
import type {AutomaticReport} from '../src/server/acceptance/automatic.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import {agentTaskRoutes} from '../src/server/orchestration/agent-task-routes.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';

const cleanups:(()=>void|Promise<unknown>)[]=[];
afterEach(async()=>{for(const fn of cleanups.splice(0).reverse())await fn();});
const directory=()=>{const dir=mkdtempSync(join(tmpdir(),'jev-shadow-'));cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const routeAnswer=():JevResponse=>({model:'jev-test',answers:{route:{type:'choice',choice:'deep',confidence:.8,probabilities:{fast:.1,deep:.85,insufficient_context:.05}}},usage:{input_tokens:80,output_tokens:20}});
const evidenceAnswer=():JevResponse=>({model:'jev-test',answers:{review:{type:'choice',choice:'review_normally',confidence:.9,probabilities:{review_normally:.95,inspect_gaps:.03,insufficient_context:.02}},objective_addressed:{type:'noul',noul:.99},evidence_gaps:{type:'noul',noul:.01}},usage:{input_tokens:90,output_tokens:30}});
function task(id=randomUUID()):AgentTask{return {id:'text:'+id,native:{kind:'text',id},kind:'text',objective:'总结所给材料',leadMode:'auto',leadAgent:'dsh-deepseek',expertPolicy:'none',leadReason:'local rules',status:'created',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:null,digest:null,updatedAt:1,actions:['start','cancel'],historical:false};}
function shadow(options:Partial<ConstructorParameters<typeof JevShadow>[1]>={},provider:JevProvider={evaluate:vi.fn(async stage=>stage==='routing'?routeAnswer():evidenceAnswer())}){
 const dir=directory(),path=join(dir,'audit'),service=new JevShadow(path,{enabled:true,...options},provider);cleanups.push(()=>service.close());return {dir,path,service,provider};
}
function evidence(){
 const record:AcceptanceRecord={version:1,target:{kind:'text',id:randomUUID()},revision:2,checks:[{id:'C1',title:'结果有依据',method:'核对',expected:'覆盖目标',requiredEvidence:['text']}],reviews:[],rounds:[{id:randomUUID(),at:1,sourceVersion:'v1',provenance:{entry:'host',environment:'test',capturedAt:new Date().toISOString()},cases:[{id:'C1',status:'fail',observation:'缺少证据',surface:'cli',missing:['text'],evidence:[]}]}]};
 return acceptanceView(record,{title:'总结材料',version:'v1',canReview:true,canRepair:true,existingResult:{summary:'完成总结',checks:[],review:null}});
}

it('uses the documented fixed TypeSafe API and validates choice/noul answers independently',async()=>{
 const request=vi.fn<typeof fetch>(async()=>Response.json(routeAnswer()));
 const provider=new TypeSafeJevProvider('test-secret','jev-latest',request);
 const actual=await provider.evaluate('routing',{objective:'classify'},new AbortController().signal);
 expect(actual).toEqual(routeAnswer());
 const [url,options]=request.mock.calls[0];expect(url).toBe(JEV_ENDPOINT);expect(options).toMatchObject({method:'POST',redirect:'error',headers:{Authorization:'Bearer test-secret'}});
 const sent=JSON.parse(String(options!.body));expect(sent).toMatchObject({model:'jev-latest',questions:{route:{type:'choice',criteria:{fast:expect.any(String),deep:expect.any(String)}}}});
 request.mockResolvedValueOnce(Response.json(evidenceAnswer()));expect(await provider.evaluate('evidence',{},new AbortController().signal)).toEqual(evidenceAnswer());
 const invalid=routeAnswer() as any;invalid.answers.route.probabilities.deep=1.1;
 request.mockResolvedValueOnce(Response.json(invalid));await expect(provider.evaluate('routing',{},new AbortController().signal)).rejects.toThrow('INVALID_RESPONSE');
 request.mockResolvedValueOnce(Response.json(evidenceAnswer()));await expect(provider.evaluate('routing',{},new AbortController().signal)).rejects.toThrow('INVALID_RESPONSE');
});
it('does not retry or expose HTTP error bodies and limits streamed responses',async()=>{
 const request=vi.fn<typeof fetch>(async()=>new Response('private provider diagnostic test-secret',{status:429})),p=new TypeSafeJevProvider('test-secret',undefined,request);
 await expect(p.evaluate('routing',{},new AbortController().signal)).rejects.toThrow('HTTP_429');expect(request).toHaveBeenCalledTimes(1);
 request.mockResolvedValueOnce(new Response('x'.repeat(32769)));await expect(p.evaluate('routing',{},new AbortController().signal)).rejects.toThrow('RESPONSE_LIMIT');
 request.mockResolvedValueOnce(new Response('not json'));await expect(p.evaluate('routing',{},new AbortController().signal)).rejects.toThrow('INVALID_RESPONSE');
 await expect(p.evaluate('routing','x'.repeat(65537),new AbortController().signal)).rejects.toThrow('INPUT_LIMIT');expect(request).toHaveBeenCalledTimes(3);
});
it('is off by default and missing credentials/invalid configuration never create storage or call a provider',async()=>{
 const dir=directory(),provider={evaluate:vi.fn(async()=>routeAnswer())};
 const off=new JevShadow(join(dir,'off'),{enabled:false,apiKey:'test'},provider),missing=new JevShadow(join(dir,'missing'),{enabled:true});
 const invalid=new JevShadow(join(dir,'invalid'),{enabled:true,dailyLimit:NaN},provider);
 for(const service of [off,missing,invalid]){service.observeRouting(task());expect(service.enabled).toBe(false);await service.close();}
 expect(provider.evaluate).not.toHaveBeenCalled();expect(existsSync(join(dir,'off'))).toBe(false);expect(existsSync(join(dir,'missing'))).toBe(false);expect(existsSync(join(dir,'invalid'))).toBe(false);
 expect(jevShadowConfig({})).toMatchObject({enabled:false,model:'jev-latest',dailyLimit:50});
 expect(jevShadowConfig({MAC_BUTLER_JEV_SHADOW_ENABLED:'true'}).enabled).toBe(false);
});
it('minimizes outbound excerpts, omits raw evidence and retains host failure facts separately from advice',()=>{
 const t=task();t.objective='总结 api_key=secret-value\nBearer test-access-token\nhttps://example.com/?token=secret\n/Users/alice/private/file\n'+'x'.repeat(5000);
 const route=routingObservation(t,true);expect(JSON.stringify(route.state)).not.toMatch(/secret-value|test-access-token|example\.com|\/Users\/alice/);expect(route.state).toMatchObject({requiresVerification:true,objective:{redacted:true,truncated:true}});
 const v=evidence();v.rounds[0].cases[0].evidence.push({id:'secret-file-id',name:'private.png',mime:'image/png',kind:'screenshot',bytes:123,sha256:'private-hash',description:'private image contents',inspected:false});
 const o=evidenceObservation(v)!;expect(o.facts).toMatchObject({failed:1,incomplete:1});expect(JSON.stringify(o.state)).not.toMatch(/private\.png|private-hash|private image contents|secret-file-id/);
 expect(o.state).toMatchObject({basis:'excerpts-and-metadata-only',checks:[{status:'fail',evidence:[{kind:'screenshot',inspected:false}]}]});
});
it('durably deduplicates both stages across retries and restarts and stores only metadata/hashes',async()=>{
 const f=shadow(),t=task(),v=evidence();f.service.observeRouting(t);f.service.observeRouting(t);f.service.observeEvidence(v);await f.service.idle();
 f.service.observeRouting(t);f.service.observeEvidence(v);await f.service.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(2);
 expect(f.service.report().records.map(r=>r.status)).toEqual(['recorded','recorded']);
 expect(statSync(f.path).mode&0o777).toBe(0o700);expect(statSync(join(f.path,'shadow.sqlite')).mode&0o777).toBe(0o600);
 expect(readFileSync(join(f.path,'shadow.sqlite')).toString()).not.toContain(t.objective);
 await f.service.close();const reopened=new JevShadow(f.path,{enabled:true},f.provider);cleanups.push(()=>reopened.close());
 reopened.observeRouting(t);reopened.observeEvidence(v);await reopened.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(2);
 v.rounds.push({...v.rounds[0],id:randomUUID()});reopened.observeEvidence(v);await reopened.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(3);
});
it('drains an observation arriving while the previous asynchronous drain is settling',async()=>{
 let release!:(value:JevResponse)=>void;
 const provider={evaluate:vi.fn().mockImplementationOnce(()=>new Promise<JevResponse>(resolve=>{release=resolve;})).mockResolvedValue(routeAnswer())};
 const f=shadow({},provider);f.service.observeRouting(task());await new Promise(resolve=>setImmediate(resolve));
 release(routeAnswer());queueMicrotask(()=>queueMicrotask(()=>f.service.observeRouting(task())));
 await f.service.idle();expect(provider.evaluate).toHaveBeenCalledTimes(2);expect(f.service.report().records).toHaveLength(2);
});
it('bounds timeout and daily attempts without delaying task creation or automatically retrying failures',async()=>{
 let signal:AbortSignal|undefined;const provider={evaluate:vi.fn((_stage,_state,s:AbortSignal)=>{signal=s;return new Promise<JevResponse>(()=>{});})};
 const f=shadow({timeoutMs:15,dailyLimit:1},provider),t=task();
 f.service.observeRouting(t);expect(provider.evaluate).not.toHaveBeenCalled();await f.service.idle();expect(signal!.aborted).toBe(true);
 expect(f.service.report().records[0]).toMatchObject({status:'failed',reason:'TIMEOUT'});
 f.service.observeRouting(t);f.service.observeRouting(task());await f.service.idle();expect(provider.evaluate).toHaveBeenCalledTimes(1);expect(f.service.report().records[0]).toMatchObject({status:'skipped',reason:'DAILY_LIMIT'});
 await f.service.close();const reopened=new JevShadow(f.path,{enabled:true,dailyLimit:1},provider);cleanups.push(()=>reopened.close());
 reopened.observeRouting(task());await reopened.idle();expect(provider.evaluate).toHaveBeenCalledTimes(1);expect(reopened.report().records[0].reason).toBe('DAILY_LIMIT');
});
it('sanitizes unexpected provider exceptions and aborts outstanding requests on shutdown',async()=>{
 const f=shadow({}, {evaluate:vi.fn(async()=>{throw Error('Bearer sensitive-key');})});f.service.observeRouting(task());await f.service.idle();expect(JSON.stringify(f.service.report())).not.toContain('sensitive-key');expect(f.service.report().records[0].reason).toBe('PROVIDER_FAILED');
 const g=shadow({}, {evaluate:vi.fn(async(_stage,_state,signal)=>new Promise<JevResponse>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new JevError('ABORTED')))))});
 g.service.observeRouting(task());await new Promise(resolve=>setImmediate(resolve));await g.service.close();expect(g.service.report().reason).toBe('CLOSED');
});
it('refuses unsafe storage without affecting the host and caps the in-memory queue',async()=>{
 const dir=directory(),outside=join(dir,'outside');writeFileSync(outside,'preserve');symlinkSync(outside,join(dir,'shadow.sqlite'));
 const unsafe=new JevShadow(dir,{enabled:true},{evaluate:vi.fn()});expect(unsafe.report().reason).toBe('STORAGE_UNAVAILABLE');expect(readFileSync(outside,'utf8')).toBe('preserve');await unsafe.close();
 const f=shadow();for(let i=0;i<40;i++)f.service.observeRouting(task());expect(f.service.report().dropped).toBe(8);await f.service.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(32);
});

async function httpFixture(observer:JevShadowPort){
 const dir=directory(),host={capabilities:()=>({available:true}),create:vi.fn(),list:()=>[]};
 const driver=vi.fn(async()=>{throw Error('No task should start during observation');});
 const smart=new SmartTaskService({dataDir:join(dir,'tasks'),model:'test',host:host as any,credential:async()=> 'test-only',leader:{driver}});cleanups.push(()=>smart.close());
 const facade=new TaskFacade({orchestration:{...host,smart} as any}),app=express();
 app.use((req,res,next)=>{res.locals.accessMode=req.headers['test-local']==='yes'?'local':'public';res.locals.publicSession={id:'paired'};next();});app.use('/api/agent-tasks',agentTaskRoutes(facade,observer));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));cleanups.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));
 return {base:'http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/agent-tasks',facade,driver};
}
const headers={'test-local':'yes','content-type':'application/json'};
it('keeps actual local routing despite opposite advice; GETs never schedule calls and remote audit reads are denied',async()=>{
 const f=shadow(),http=await httpFixture(f.service),body={requestId:randomUUID(),kind:'text',objective:'总结提供的材料'};
 const response=await fetch(http.base,{method:'POST',headers,body:JSON.stringify(body)}),t=await response.json();expect(response.status).toBe(201);expect(t.leadAgent).toBe('dsh-deepseek');await f.service.idle();
 expect(f.service.report().records[0].response).toMatchObject({answers:{route:{choice:'deep'}}});expect(http.facade.get(t.id).leadAgent).toBe('dsh-deepseek');expect(http.driver).not.toHaveBeenCalled();
 for(const path of ['/jev-shadow','/'+t.id,'?summary=true','/jev-shadow'])expect((await fetch(http.base+path,{headers})).status).toBe(200);
 await f.service.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(1);expect((await fetch(http.base+'/jev-shadow')).status).toBe(403);expect(isAllowedPublicRequest('GET','/api/agent-tasks/jev-shadow')).toBe(false);
 await fetch(http.base,{method:'POST',headers,body:JSON.stringify(body)});await f.service.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(1);
});
it('isolates a throwing/mutating observer from the committed task and response',async()=>{
 const http=await httpFixture({enabled:true,observeRouting:t=>{t.leadAgent='codex';throw Error('observer unavailable');},observeEvidence:()=>{},report:()=>({}),close:async()=>{}});
 const response=await fetch(http.base,{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),kind:'text',objective:'总结材料'})});expect(response.status).toBe(201);const t=await response.json();expect(t.leadAgent).toBe('dsh-deepseek');expect(http.facade.get(t.id).leadAgent).toBe('dsh-deepseek');expect(http.driver).not.toHaveBeenCalled();
});
function report():AutomaticReport{return {checks:[{id:'C1',title:'交付核对',method:'检查实测回执',expected:'证据完整',requiredEvidence:['text']}],round:{sourceVersion:'v1',provenance:{entry:'host',environment:'synthetic',capturedAt:new Date().toISOString()},cases:[{id:'C1',status:'pass',observation:'检查通过',surface:'cli',evidence:[{name:'test.json',mime:'application/json',description:'实测回执',inspected:true,base64:Buffer.from('{"passed":true}').toString('base64')}]}]}};}
it('pre-screens committed evidence independently and leaves acceptance pending until the existing human decision',async()=>{
 const f=shadow(),dir=directory(),target={kind:'text' as const,id:randomUUID()},finish=vi.fn(async()=>{}),repair=vi.fn(async()=>{});
 const backend={source:()=>({title:'总结材料',version:'v1',canReview:true,canRepair:true}),finish,repair};
 const service=new AcceptanceService(dir,backend,view=>f.service.observeEvidence(view));service.publishAutomatic(target,report());await f.service.idle();
 expect(f.service.report().records[0].response).toMatchObject({answers:{review:{choice:'review_normally'}}});
 expect(()=>service.assertAccepted(target)).toThrow('ACCEPTANCE_CHECKS_PENDING');const v=service.detail(target);expect(v.reviews).toEqual([]);expect(v.complete).toBe(false);expect(finish).not.toHaveBeenCalled();expect(repair).not.toHaveBeenCalled();
 service.detail(target);await f.service.idle();expect(f.provider.evaluate).toHaveBeenCalledTimes(1);
 await service.decide(target,{requestId:randomUUID(),expectedRevision:v.revision,checkId:'C1',roundId:v.items[0].roundId,decision:'accept',reason:'用户核对'},'user');expect(finish).toHaveBeenCalledTimes(1);expect(service.detail(target).reviews).toHaveLength(1);expect(f.provider.evaluate).toHaveBeenCalledTimes(1);
});
it('does not publish advice for rejected evidence and isolates failing/mutating observers from saved evidence',()=>{
 const dir=directory(),target={kind:'text' as const,id:randomUUID()},observe=vi.fn(view=>{view.reviews.push({decision:'accept'});view.items[0].result.status='fail';throw Error('observer failed');});
 const service=new AcceptanceService(dir,{source:()=>({title:'task',version:'v1',canReview:true,canRepair:true})},observe);
 const invalid=report();invalid.round.sourceVersion='stale';expect(()=>service.publishAutomatic(target,invalid)).toThrow('ACCEPTANCE_SOURCE_CHANGED');expect(observe).not.toHaveBeenCalled();
 const v=service.publishAutomatic(target,report());expect(v.reviews).toEqual([]);expect(v.items[0].result?.status).toBe('pass');expect(service.detail(target).reviews).toEqual([]);expect(()=>service.assertAccepted(target)).toThrow('ACCEPTANCE_CHECKS_PENDING');
});
it('observes manual evidence only after it is saved, without treating a plan or a read as a delivery',async()=>{
 const f=shadow(),target={kind:'text' as const,id:randomUUID()},service=new AcceptanceService(directory(),{source:()=>({title:'manual task',version:'v1',canReview:true,canRepair:true})},v=>f.service.observeEvidence(v));
 service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:report().checks});service.detail(target);await f.service.idle();expect(f.provider.evaluate).not.toHaveBeenCalled();
 const round={requestId:randomUUID(),expectedRevision:1,...report().round};service.round(target,round);await f.service.idle();service.round(target,round);await f.service.idle();
 expect(f.provider.evaluate).toHaveBeenCalledTimes(1);expect(service.detail(target).rounds).toHaveLength(1);expect(service.detail(target).complete).toBe(false);
});
