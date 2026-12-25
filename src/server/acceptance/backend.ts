import {artifactCheckMessage} from '../../shared/dsh-planning-contract.js';
import {checkResultContract} from '../../shared/result-contract.js';
import type {AcceptanceBackend} from './service.js';
import {acceptanceError} from './service.js';
import type {TaskCenterServices} from '../orchestration/task-center.js';
import type {ExistingAcceptanceResult} from '../../shared/acceptance.js';
import {automaticReport} from './automatic.js';

function existing(summary:string|null,checks:ExistingAcceptanceResult['checks']=[],review:ExistingAcceptanceResult['review']=null){
 return summary||checks.length||review?{existingResult:{summary,checks,review}}:{};
}
function decision(value:{decision:string;reason:string}|null|undefined,current=true):ExistingAcceptanceResult['review']{
 return value&&(value.decision==='accept'||value.decision==='request_changes')?{decision:value.decision,reason:value.reason,current}:null;
}

export function acceptanceBackend(services:TaskCenterServices):AcceptanceBackend {
 const backend:AcceptanceBackend={automatic:(target,source,previous)=>automaticReport(services,target,source,previous),source(target){
  if(target.kind==='super'&&services.superagent){
   const d=services.superagent.detail(target.id),last=d.executions.at(-1);
   const checks=(d.collaboration?.checks??[]).map(c=>({label:c.label,status:c.status,source:c.source==='host'?'宿主检查':'独立核查',evidence:c.evidence,current:!!d.collaboration?.artifactDigest&&c.digest===d.collaboration.artifactDigest}));
   const accepted=d.state==='accepted'?decision({decision:'accept',reason:d.events.findLast(e=>e.type==='accepted')?.text??''}):null;
   return {title:d.title,version:`${last?.key??d.id}:${last?.digest??'pending'}`,canReview:d.canAccept||d.state==='accepted',canRepair:d.canContinue,...(['blocked','unknown','stopped'].includes(d.state)?{repairBlocked:true}:{}),...existing(d.result,checks,accepted)};
  }
  if(target.kind==='code'&&services.code){
   const d=services.code.detail(target.id);
   const checks:ExistingAcceptanceResult['checks']=d.stages.filter(s=>s.passed!==null).map(s=>({label:s.key,status:s.passed?'passed':'failed',source:'登记测试',evidence:s.state,current:!!d.final&&s.treeHash===d.final.treeHash}));
   checks.push(...(d.artifactChecks??[]).map(c=>({label:c.path+' 登记规范',status:c.status,source:'声明的产物规则',evidence:artifactCheckMessage(c),current:!!d.final?.verified&&c.treeHash===d.final.treeHash})));
   if(d.final)checks.unshift({label:'最终代码与登记记录一致',status:d.final.verified?'passed':'unknown',source:'宿主检查',evidence:d.final.verified?'宿主已核对最终代码及登记的测试记录。':'最终代码与登记记录尚未核对一致。',current:true});
   return {title:d.preview.objective,version:d.final?.digest??d.preview.contractHash,canReview:!!d.final?.verified&&!d.artifactChecks?.some(c=>c.status!=='passed')&&!d.active&&!d.commands.some(c=>c.unresolvedFailure)&&(!d.leader||d.leader.status==='completed'),canRepair:false,...existing(d.leader?.answer??d.report,checks,decision(d.acceptance,!!d.final&&d.acceptance?.digest===d.final.digest))};
  }
  if(target.kind==='text'&&services.orchestration?.smart){
   const d=services.orchestration.smart.detail(target.id),review=d.leader?d.acceptance:d.codex?d.codex.run.acceptance:d.acceptance;
   const digest=d.leader?d.resultDigest:d.codex?d.codex.reportDigest:d.resultDigest;
   const current=!!digest&&!!review&&('digest' in review?review.digest:review.reportDigest)===digest;
   const result=d.leader?.answer??d.answer??d.codex?.run.finalReport??null;
   const resultChecks=d.outputContract&&result&&d.leader?.status!=='needs_input'?checkResultContract(result,d.outputContract):[];
   const checks=resultChecks.map(c=>({label:c.label,status:c.status,source:'声明的交付规则',evidence:c.message,current:true}));
   return {title:d.objective,version:d.resultDigest??d.codex?.reportDigest??String(d.createdAt),canReview:!resultChecks.some(c=>c.status==='failed')&&(d.leader?d.leader.status==='completed':d.codex?d.codex.run.control.canAccept:d.status==='completed'),canRepair:false,...existing(result,checks,decision(review,current))};
  }
  if(target.kind==='plan'&&services.plans){
   const d=services.plans.detail(target.id),v=d.revisions.at(-1)!,result=d.result;
   const checks:ExistingAcceptanceResult['checks']=(result?.tests??[]).map(t=>({label:t.name,status:t.passed===null?'unknown':t.passed?'passed':'failed',source:'任务检查记录',evidence:'原任务保存的测试结果；未单独绑定最终代码版本。',current:false}));
   return {title:v.plan.title,version:v.revision+':'+(result?.digest??'pending'),canReview:!d.cancelled&&result?.status==='completed'&&!result?.active,canRepair:false,...existing(result?.answer??null,checks,decision(result?.acceptance))};
  }
  if(target.kind==='legacy'&&services.orchestration){
   const d=services.orchestration.detail(target.id);
   return {title:d.run.objective,version:d.reportDigest??String(d.run.createdAt),canReview:d.run.control.canAccept,canRepair:false,...existing(d.run.finalReport,[],decision(d.run.acceptance,!!d.reportDigest&&d.run.acceptance?.reportDigest===d.reportDigest))};
  }
  throw acceptanceError('ACCEPTANCE_TASK_NOT_FOUND',404);
 },async finish(target,requestId,version){
  const source=backend.source(target);if(source.version!==version)throw acceptanceError('ACCEPTANCE_SOURCE_CHANGED');
  if(source.existingResult?.review?.current&&source.existingResult.review.decision==='accept')return;
  const reason='用户已在逐项验收中确认本版本全部检查项。';
  if(target.kind==='super'&&services.superagent){const d=services.superagent.detail(target.id);return services.superagent.action(target.id,{requestId,action:'accept',digest:d.executions.at(-1)?.digest,reason});}
  if(target.kind==='code'&&services.code){const d=services.code.detail(target.id);return services.code.action(target.id,{requestId,action:'acceptance',expectedRevision:d.acceptance?.revision??0,digest:d.final?.digest,decision:'accept',reason});}
  if(target.kind==='text'&&services.orchestration?.smart){const d=services.orchestration.smart.detail(target.id);return services.orchestration.smart.action(target.id,{requestId,action:'acceptance',expectedRevision:d.acceptance?.revision??d.codex?.run.acceptance?.revision??0,digest:d.resultDigest??d.codex?.reportDigest,decision:'accept',reason});}
  if(target.kind==='legacy'&&services.orchestration){const d=services.orchestration.detail(target.id);return services.orchestration.accept(target.id,{requestId,expectedRevision:d.run.acceptance?.revision??0,reportDigest:d.reportDigest!,decision:'accept',reason});}
  if(target.kind==='plan'&&services.plans){const v=services.plans.detail(target.id).revisions.at(-1)!;if(!v.taskId)throw acceptanceError('ACCEPTANCE_RESULT_CHANGED');const child={kind:v.plan.target.kind,id:v.taskId};return backend.finish!(child,requestId,backend.source(child).version);}
  throw acceptanceError('ACCEPTANCE_TASK_NOT_FOUND',404);
 },async repair(target,requestId,text){
  if(target.kind!=='super'||!services.superagent)throw acceptanceError('ACCEPTANCE_REPAIR_UNAVAILABLE');
  return services.superagent.action(target.id,{requestId,action:'message',text});
 }};return backend;
}
