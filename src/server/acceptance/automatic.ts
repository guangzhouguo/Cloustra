import {artifactCheckMessage} from '../../shared/dsh-planning-contract.js';
import {createHash} from 'node:crypto';
import type {AcceptanceCheck,AcceptanceSource,AcceptanceRecord} from '../../shared/acceptance.js';
import type {AgentTaskTarget,AgentTaskOverview} from '../../shared/agent-task-center.js';
import type {TaskCenterServices} from '../orchestration/task-center.js';
import type {AcceptanceService,roundSchema} from './service.js';
import type {z} from 'zod';

export interface AutomaticReport {checks:AcceptanceCheck[];round:Omit<z.infer<typeof roundSchema>,'requestId'|'expectedRevision'>;criteria?:NonNullable<AcceptanceRecord['automatic']>['criteria']}
export function acceptanceRequest(value:string){const h=createHash('sha256').update(value).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
const short=(s:string,n:number)=>s.slice(0,n);
const evidence=(name:string,description:string,value:unknown,inspected=true)=>({name,mime:'application/json' as const,description,inspected,base64:Buffer.from(JSON.stringify(value,null,2)).toString('base64')});

/** Only immutable host receipts and the exact delivered artifact are evidence. No extra model call. */
export function automaticReport(services:TaskCenterServices,target:AgentTaskTarget,source:AcceptanceSource,previous?:AcceptanceRecord):AutomaticReport|null {
 const checks:AcceptanceCheck[]=[],cases:AutomaticReport['round']['cases']=[];
 let criteria:AutomaticReport['criteria'];
 const add=(id:string,title:string,method:string,expected:string,status:'pass'|'fail'|'blocked',observation:string,files:AutomaticReport['round']['cases'][number]['evidence'])=>{
  checks.push({id,title:short(title,300),method:short(method,2000),expected:short(expected,2000),requiredEvidence:['text']});
  cases.push({id,status,observation:short(observation,4000),surface:'cli',evidence:files});
 };
 let codeId:string|undefined,superDetail:ReturnType<NonNullable<TaskCenterServices['superagent']>['detail']>|undefined;
 let result=source.existingResult?.summary??'';
 if(target.kind==='super'&&services.superagent){
  const d=superDetail=services.superagent.detail(target.id),last=d.executions.at(-1);
  if(!['review','blocked'].includes(d.state)||!last?.digest)return null;
  const participants=d.collaboration?.participants??[];
  if(d.kind==='code')codeId=participants.find(p=>p.kind==='code'&&p.nativeId&&services.code?.detail(p.nativeId).final?.digest===d.collaboration?.artifactDigest)?.nativeId??last.nativeId??undefined;
 }else if(target.kind==='code')codeId=target.id;
 else if(target.kind==='plan'&&services.plans){
  const d=services.plans.detail(target.id),last=d.revisions.at(-1)!;
  if(d.result?.status!=='completed'||d.result.active)return null;
  if(last.plan.target.kind==='code')codeId=last.taskId??undefined;
  // Free-form requirements are displayed, but cannot become a claimed machine test.
  for(const [i,criterion] of last.plan.acceptance.entries())add('plan-'+i,criterion,'核对原计划要求与交付文本','交付内容满足此要求','blocked','尚无与此要求绑定的实测记录；请 Agent 补充验证。',[evidence('delivered-result.json','原计划和交付文本，尚未实测',{criterion,result},false)]);
 }else if(!source.canReview&&!source.existingResult?.checks.some(c=>c.source==='声明的交付规则'))return null;
 const declared=source.existingResult?.checks.filter(c=>c.source==='声明的交付规则')??[];
 if(declared.length)add('declared-result-contract','声明的 JSON 字段与计算规则','检查完整原始交付，按创建时冻结的字段、数值和算式逐项验证；不判断未声明的事实。','所有已声明的规则满足',declared.every(c=>c.status==='passed')?'pass':'fail',declared.filter(c=>c.status!=='passed').map(c=>c.label+'：'+c.evidence).join('；')||'全部声明规则通过；仍需人工核对业务含义与未声明事实。',[evidence('result-contract-checks.json','宿主对当前结果执行的声明规则检查',{sourceVersion:source.version,checks:declared,result})]);
 if(codeId&&services.code){
  const {detail:d,tests}=services.code.acceptanceEvidence(codeId);
  if(!d.final||d.active)return null;
  if(superDetail&&d.final.digest!==(superDetail.collaboration?.artifactDigest??superDetail.executions.at(-1)?.digest))return null;
  const current=d.final.verified;
  if(d.artifactChecks?.length)add('declared-code-artifacts','登记的产物结构与来源身份','核对当前完整最终文件与冻结的文件声明','登记字段与主体身份满足要求',current&&d.artifactChecks.every(c=>c.status==='passed')?'pass':'fail',d.artifactChecks.map(c=>c.path+'：'+artifactCheckMessage(c)).join('；'),[evidence('artifact-checks.json','宿主对完整最终文件的声明检查',{sourceVersion:source.version,checks:d.artifactChecks})]);
  add('host-final','交付代码与验证版本一致','宿主核对最终代码树、交付摘要和登记测试','最终代码与实测记录指向同一版本',current?'pass':'blocked',current?'已核对最终代码和测试记录的版本。':'最终代码与测试记录尚未核对一致。',[evidence('final-code.json','宿主核对的交付记录',{final:d.final,files:d.diffs.filter(v=>v.state==='final-verified').flatMap(v=>v.files.map(f=>({path:f.path,beforeHash:f.before===null?null:createHash('sha256').update(f.before).digest('hex'),afterHash:f.after===null?null:createHash('sha256').update(f.after).digest('hex')}))),report:short(d.report??'',16000)})]);
  for(const check of ['typecheck','unit']){
   const matches=tests.filter(t=>(t.selection as {check?:string}|null)?.check===check),last=matches.at(-1);
   if(d.preview.contract.project||last)add('test-'+check,check==='typecheck'?'类型检查通过':'相关功能测试通过','读取执行器实际运行的 '+check+' 回执','最终代码上的检查退出码为 0',last?(last.passed&&last.exitCode===0&&current?'pass':'fail'):'blocked',last?`实际执行 ${check}，退出码 ${last.exitCode}。${last.passed?'检查通过。':'检查未通过。'}`:'没有找到最终代码版本上的实测回执。',last?[evidence(check+'.json','实际测试输出、退出码与代码版本',last)]:[]);
  }
  if(!d.preview.contract.project)add('test-registered','登记测试通过','核对最终版本上登记的测试命令回执','实际命令执行成功',tests.length&&tests.every(t=>t.passed&&t.exitCode===0)&&current?'pass':'blocked','自动收集最终代码版本上的登记测试输出。',tests.slice(-8).map((t,i)=>evidence('test-'+i+'.json','实际登记测试输出',t)));
  const plan=d.leader?.developmentPlan,review=d.leader?.developmentReview;criteria=plan?.evaluation;
  for(const c of plan?.evaluation??[]){
   const r=review?.checks.find(x=>x.id===c.id),matched=tests.filter(t=>r?.evidenceRefs.includes(t.ref));
   const staticCheck=/diff|差异|变更清单|源码|代码审查/i.test(c.method);
   const changes=staticCheck?d.diffs.filter(v=>v.state==='final-verified').flatMap(v=>v.files).filter(f=>r?.evidenceRefs.includes('diff:'+f.path)||r?.evidenceRefs.includes('final:'+d.final!.digest)).map(f=>({path:f.path,before:f.before?.slice(0,32000)??null,after:f.after?.slice(0,32000)??null,truncated:(f.before?.length??0)>32000||(f.after?.length??0)>32000})):[];
   const proven=current&&review?.expertDigest===d.final.digest&&(!!matched.length&&matched.every(t=>t.passed&&t.exitCode===0)||staticCheck&&!!changes.length);
   // An executor may rename a local plan ID. Only identical frozen requirements may reuse a check.
   const frozen=previous?.automatic?.criteria?.find(p=>p.criterion===c.criterion&&p.method===c.method)??c;
   add('goal-'+createHash('sha256').update(frozen.id+'\n'+c.criterion).digest('hex').slice(0,20),c.criterion,c.method,c.criterion,r?.status==='failed'?'fail':r?.status==='passed'&&proven?'pass':'blocked',r?.explanation??'Agent 尚未提交与实际测试对应的核查依据。',[evidence('criterion.json','Agent 验收标准、核查意见及对应的宿主证据',{criterion:c,review:r??null,tests:matched,...(staticCheck?{changes}:{})},proven)]);
   if(/录屏|screen.?record|video/i.test(c.method+' '+c.criterion))checks.at(-1)!.requiredEvidence.push('video');
   else if(/截图|浏览器|桌面|手机|screenshot|browser|desktop/i.test(c.method))checks.at(-1)!.requiredEvidence.push('screenshot');
  }
 }
 if(superDetail){
  const d=superDetail;
  for(const c of d.collaboration?.checks??[]){
   if(codeId&&(c.id==='host-result'||c.source!=='host'))continue;
   // Text review is evidence for a human decision, not a claimed machine test.
   // Keep its identity separate from the host check of the same frozen criterion.
   const reviewer=d.kind==='text'&&c.source==='reviewer';
   const bound=(c.source==='host'||reviewer)&&!!d.collaboration?.artifactDigest&&c.digest===d.collaboration.artifactDigest;
   add((reviewer?'reviewer-':'criterion-')+c.id,reviewer?'独立核查：'+c.label:c.label,reviewer?'独立 Agent 对照原始目标与实际文本给出判断；这不是宿主实测，需人工复核':'宿主按任务启动时冻结的标准检查最终交付文本',c.label,bound&&c.status==='passed'?'pass':bound&&c.status==='failed'?'fail':'blocked',c.evidence,[evidence(c.id+'.json',reviewer?'独立 Agent 判断与绑定的实际交付文本；非实测回执':'宿主实测结果与实际交付文本',{check:c,result,artifactDigest:d.collaboration?.artifactDigest},bound&&c.status!=='unknown')]);
  }
 }
 if(!checks.length)add('delivered-result','交付结果已保存','读取当前任务的实际交付记录','任务交回非空结果',result.trim()?'pass':'blocked','已保存交付文本；此项仅验证结果可读取，内容正确性仍由你核对。',[evidence('result.json','实际交付文本',{sourceVersion:source.version,result})]);
 return {checks,...(criteria?{criteria}:{}),round:{sourceVersion:source.version,provenance:{entry:'Mac Butler · 自动收集任务执行回执',environment:`${process.platform}/${process.arch} · 宿主验证；非人工验收`,capturedAt:new Date().toISOString()},cases}};
}

/** Starts independently of an open panel. Unchanged tasks never re-read evidence or call an LLM. */
export function startAutomaticAcceptance(service:AcceptanceService,read:()=>AgentTaskOverview){
 let closed=false,timer:ReturnType<typeof setTimeout>|undefined;
 const scan=()=>{if(closed)return;let active=false;try{const overview=read();service.observe(overview);void service.resumeDeliveries().catch(()=>{});active=overview.tasks.some(t=>t.state==='running');}catch{/* Source errors are retried; existing reports stay intact. */}return active;};
 const tick=()=>{const active=scan();if(!closed){timer=setTimeout(tick,active?5000:30000);timer.unref();}};
 tick();return {scan,async close(){closed=true;if(timer)clearTimeout(timer);await service.waitForDelivery();}};
}
