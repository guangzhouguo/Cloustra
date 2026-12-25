import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,symlinkSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {AcceptanceService} from '../src/server/acceptance/service.js';
import {acceptanceRoutes,acceptanceGate} from '../src/server/acceptance/routes.js';
import {readAcceptanceReport,importAcceptanceReport} from '../scripts/acceptance-import.js';
import type {AcceptanceSource,AcceptanceView} from '../src/shared/acceptance.js';
import type {AgentTaskTarget} from '../src/shared/agent-task-center.js';

const clean:(()=>unknown|Promise<unknown>)[]=[];afterEach(async()=>{for(const fn of clean.splice(0).reverse())await fn();});
const target:AgentTaskTarget={kind:'super',id:'a'.repeat(32)};
const criteria=[{id:'C1',title:'用户能读到完整结果',method:'打开结果并检查内容',expected:'结果完整且可见',requiredEvidence:['text'] as const},{id:'C2',title:'错误提示清楚',method:'触发错误并读取提示',expected:'显示可操作的错误提示',requiredEvidence:['text'] as const}];
function setup(){const dir=mkdtempSync(join(tmpdir(),'acceptance-'));clean.push(()=>rmSync(dir,{recursive:true,force:true}));let source:AcceptanceSource={title:'Existing task',version:'artifact-1',canReview:true,canRepair:true};const repairs:any[]=[];const backend={source:()=>source,repair:async(_t:AgentTaskTarget,requestId:string,text:string)=>{if(!repairs.some(v=>v.requestId===requestId))repairs.push({requestId,text});}};const service=new AcceptanceService(join(dir,'data'),backend);return {dir,service,backend,repairs,source:(v:Partial<AcceptanceSource>)=>{source={...source,...v};}};}
const text=(inspected=true)=>({name:'result.txt',mime:'text/plain',base64:Buffer.from('Observed product result').toString('base64'),description:'实际操作后的结果输出',inspected});
function round(service:AcceptanceService,ids=['C1'],extra:Record<string,unknown>={}){const v=service.detail(target);return {requestId:randomUUID(),expectedRevision:v.revision,sourceVersion:v.source.version,provenance:{entry:'http://127.0.0.1/result',environment:'test',capturedAt:'2026-11-01T10:00:00Z'},cases:ids.map(id=>({id,status:'pass',surface:'web',observation:'显示了实际结果',evidence:[text()]})),...extra};}
function review(service:AcceptanceService,id='C1',decision='accept'){const v=service.detail(target);return {requestId:randomUUID(),expectedRevision:v.revision,checkId:id,roundId:v.items.find(i=>i.check.id===id)!.roundId,decision,reason:decision==='accept'?'已查看并核对证据':'文本被截断，请修复'};}

it('keeps per-check rounds and decisions durable, preserves accepted siblings, and binds them to the artifact',()=>{
 const f=setup();writeFileSync(join(f.dir,'existing-task-data'),'keep');
 f.service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:criteria});
 const payload=round(f.service,['C1','C2']);f.service.round(target,payload);f.service.round(target,payload);
 expect(f.service.detail(target).rounds).toHaveLength(1);
 const accepted=review(f.service);f.service.review(target,accepted,'用户 A');f.service.review(target,accepted,'用户 A');
 f.service.review(target,review(f.service,'C2','request_changes'),'用户 B');
 expect(f.service.detail(target).items.map(i=>i.state)).toEqual(['accepted','changes']);
 expect(()=>f.service.assertAccepted(target)).toThrow('ACCEPTANCE_CHECKS_PENDING');
 f.service.round(target,round(f.service,['C2']));expect(f.service.detail(target).items[0].state).toBe('accepted');
 f.service.review(target,review(f.service,'C2'),'用户 B');expect(f.service.detail(target).complete).toBe(true);
 const restarted=new AcceptanceService(join(f.dir,'data'),f.backend);expect(restarted.detail(target).reviews).toHaveLength(3);expect(restarted.detail(target).complete).toBe(true);
 f.source({version:'artifact-2'});expect(restarted.detail(target).items.map(i=>i.state)).toEqual(['stale','stale']);
 expect(()=>restarted.review(target,review(restarted),'用户 A')).toThrow('ACCEPTANCE_RESULT_CHANGED');
 expect(readFileSync(join(f.dir,'existing-task-data'),'utf8')).toBe('keep');
});

it('never promotes missing/uninspected evidence or a blocked task to an accepted check',()=>{
 const f=setup();f.service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:criteria.slice(0,1)});
 for(const evidence of [[],[text(false)]]){const p=round(f.service);p.cases[0].evidence=evidence;const v=f.service.round(target,p);expect(v.items[0].state).toBe('uncertain');expect(()=>f.service.review(target,review(f.service),'user')).toThrow('ACCEPTANCE_EVIDENCE_REQUIRED');}
 f.service.round(target,round(f.service));f.source({canReview:false});expect(()=>f.service.review(target,review(f.service),'user')).toThrow('ACCEPTANCE_EVIDENCE_REQUIRED');
});

it('rejects stale writers, changed request bodies, frozen criteria, wrong media and cross-task evidence reads',()=>{
 const f=setup(),plan={requestId:randomUUID(),expectedRevision:0,checks:criteria};f.service.plan(target,plan);
 expect(()=>f.service.plan(target,{...plan,checks:criteria.slice(0,1)})).toThrow('ACCEPTANCE_REQUEST_CONFLICT');
 expect(()=>f.service.plan(target,{...plan,requestId:randomUUID()})).toThrow('ACCEPTANCE_REVISION_CHANGED');
 const p=round(f.service);p.cases[0].evidence=[{...text(),mime:'image/png'}];expect(()=>f.service.round(target,p)).toThrow('ACCEPTANCE_EVIDENCE_FORMAT');expect(f.service.detail(target).rounds).toHaveLength(0);
 const valid=f.service.round(target,round(f.service));const e=valid.items[0].result!.evidence[0];expect(f.service.evidence(target,e.id).base64).toBe(text().base64);
 expect(()=>f.service.evidence({...target,id:'b'.repeat(32)},e.id)).toThrow('ACCEPTANCE_EVIDENCE_NOT_FOUND');
 expect(()=>f.service.plan(target,{requestId:randomUUID(),expectedRevision:valid.revision,checks:[{...criteria[0],expected:'looser'},criteria[1]]})).toThrow('ACCEPTANCE_PLAN_FROZEN');
 expect(()=>f.service.round(target,{...round(f.service),sourceVersion:'older'})).toThrow('ACCEPTANCE_SOURCE_CHANGED');
});

it('sends exact rejected-check feedback once and keeps previous criteria and evidence',async()=>{
 const f=setup();f.service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:criteria});f.service.round(target,round(f.service,['C1','C2']));
 f.service.review(target,review(f.service),'user');f.service.review(target,review(f.service,'C2','request_changes'),'user');
 const request={requestId:randomUUID(),expectedRevision:f.service.detail(target).revision};await f.service.repair(target,request);await f.service.repair(target,request);
 expect(f.repairs).toHaveLength(1);expect(f.repairs[0].text).toContain('C2');expect(f.repairs[0].text).not.toContain('C1');expect(f.service.detail(target).rounds).toHaveLength(1);
});

async function http(service:AcceptanceService){
 const app=express();app.use((req,res,next)=>{const mode=req.header('X-Test-Access')??'local';res.locals.accessMode=mode;if(mode==='public')res.locals.publicSession={id:'paired'};if(req.method==='POST'&&req.header('X-Butler-Token')!=='csrf')return res.sendStatus(403);next();});
 app.get('/api/bootstrap',(_req,res)=>res.json({csrfToken:'csrf'}));app.use('/api/orchestration/acceptance',acceptanceRoutes(service));
 app.use('/api/orchestration',express.json(),acceptanceGate(service));app.post('/api/orchestration/superagent/tasks/:id/actions',(_req,res)=>res.json({accepted:true}));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));clean.push(()=>new Promise<void>(r=>server.close(()=>r())));return 'http://127.0.0.1:'+(server.address() as {port:number}).port;
}
it('requires paired HTTP authority and prevents native final acceptance while a checklist is incomplete',async()=>{
 const f=setup(),url=await http(f.service),path=`/api/orchestration/acceptance/super/${target.id}`;
 expect((await fetch(url+path,{headers:{'X-Test-Access':'remote'}})).status).toBe(403);
 expect((await fetch(url+path,{headers:{'X-Test-Access':'public'}})).status).toBe(200);
 expect((await fetch(url+path+'/plan',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status).toBe(403);
 const action=()=>fetch(url+`/api/orchestration/superagent/tasks/${target.id}/actions`,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'csrf'},body:JSON.stringify({action:'accept'})});
 expect((await action()).status).toBe(200);f.service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:criteria.slice(0,1)});expect((await action()).status).toBe(409);
 f.service.round(target,round(f.service));f.service.review(target,review(f.service),'user');expect((await action()).status).toBe(200);
});

it('imports real report assets idempotently, keeps provenance, and rejects path escapes or unsupported formats',async()=>{
 const f=setup(),url=await http(f.service),dir=join(f.dir,'report');mkdirSync(dir);writeFileSync(join(dir,'result.txt'),'Original CLI evidence');
 const report={createdAt:'2026-11-01T10:00:00Z',entry:'actual-product --inspect',surfaces:['cli'],plan:criteria.slice(0,1),cases:[{id:'C1',name:'Result',status:'pass',surface:'cli',observation:'Full result returned',evidence:[{path:'result.txt',description:'Actual command output'}]}]};
 const save=()=>writeFileSync(join(dir,'result.json'),JSON.stringify(report));save();
 const options={directory:dir,url,target,sourceVersion:'artifact-1',inspected:true,stateDirectory:join(f.dir,'receipts')};
 const first=await importAcceptanceReport(options),second=await importAcceptanceReport(options);expect(first.rounds).toHaveLength(1);expect(second.rounds).toHaveLength(1);expect(second.rounds[0].provenance.capturedAt).toBe(report.createdAt);expect(second.accepted).toBe(0);
 f.source({version:'artifact-2'});await expect(importAcceptanceReport({...options,inspected:false})).rejects.toThrow('changed since verification');
 writeFileSync(join(f.dir,'outside.txt'),'private');symlinkSync(join(f.dir,'outside.txt'),join(dir,'escape.txt'));report.cases[0].evidence[0].path='escape.txt';save();await expect(readAcceptanceReport(dir)).rejects.toThrow('outside');
 report.cases[0].evidence[0].path='../outside.txt';save();await expect(readAcceptanceReport(dir)).rejects.toThrow('outside');
});
