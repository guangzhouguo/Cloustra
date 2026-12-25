import type {DshDevelopmentPlan,DshDevelopmentReview} from '../../shared/dsh-development.js';
import type {ExpertEvidence} from './dsh-lead.js';
import {sharedFileCriterionId} from './dsh-development.js';

type Check=DshDevelopmentReview['checks'][number];
type FileIdentity={id:string;sha256:string};

export function boundSharedFileReview(plan:DshDevelopmentPlan,files:FileIdentity[],evidence:ExpertEvidence):Check {
 const proof=evidence.fileReadReview;
 const missing=(explanation:string):Check=>({id:sharedFileCriterionId,status:'unknown',evidenceRefs:[],explanation});
 if(!proof||!files.length||!evidence.digest||!evidence.attemptId||proof.version!==1||proof.runId!==evidence.attemptId||proof.digest!==evidence.digest)
  return missing('缺少与当前执行轮次及最终产物绑定的文件读取核验。');
 const slots=plan.workers.map(w=>w.slot).sort();
 if(proof.slots.length!==slots.length||slots.some((s,i)=>s!==proof.slots[i])||files.length!==proof.files.length||
    files.some(f=>!proof.files.some(p=>p.id===f.id&&p.sha256===f.sha256)))
  return missing('文件标识、快照哈希或执行者与冻结计划不一致。');
 const refs=[...new Set(proof.evidenceRefs)];
 if(refs.length>16||refs.some(ref=>!evidence.evidenceRefs?.includes(ref)))
  return missing('文件核验引用未绑定到当前复核的宿主证据。');
 if(proof.passed&&(!refs.includes('final:'+evidence.digest)||
    refs.filter(r=>r.startsWith('worker-execution:')).length!==slots.length||
    (!slots.length&&!refs.some(r=>r.startsWith('main-file-read:')))||
    (plan.strategy==='parallel-workers'&&!refs.some(r=>r.startsWith('worker-overlap:')))))
  return missing('缺少当前执行者、并行区间或最终产物的必要回执。');
 const facts=[proof.reason];
 if(proof.passed){
  facts.push(...files.map(file=>file.id+' SHA-256 '+file.sha256));
  const time=(at:number)=>new Date(at).toISOString();
  for(const window of proof.windows){
   facts.push(window.slots.join('、')+' 重叠 '+time(window.startAt)+' 至 '+time(window.endAt));
   for(const read of window.reads)facts.push(read.slot+' '+read.fileId+' '+time(read.firstAt)+' 至 '+time(read.lastAt));
  }
  if(!proof.windows.length)for(const read of proof.readers)facts.push(read.slot+' '+read.fileId+' '+time(read.firstAt)+' 至 '+time(read.lastAt));
 }
 return {id:sharedFileCriterionId,status:proof.passed?'passed':'failed',evidenceRefs:refs,explanation:facts.join('\n').slice(0,2000)};
}

/** A model must explicitly confirm the host receipts it saw. Its assertion cannot upgrade missing evidence. */
export function adjudicateSharedFileCheck(host:Check,submitted:Check|undefined,allowedRefs:string[]):Check {
 const confirmed=host.evidenceRefs.filter(ref=>submitted?.evidenceRefs.includes(ref));
 if(host.status!=='passed')return {...host,evidenceRefs:confirmed};
 if(submitted?.status==='passed'&&host.evidenceRefs.every(ref=>submitted.evidenceRefs.includes(ref))&&
    submitted.evidenceRefs.every(ref=>allowedRefs.includes(ref)))return host;
 return {...host,status:'unknown',evidenceRefs:confirmed,explanation:'DSH 尚未用该验收项确认全部宿主回执。'+host.explanation.slice(0,1900)};
}

export function uncheckedReview(plan:DshDevelopmentPlan,digest:string):DshDevelopmentReview {
 return {expertDigest:digest,checks:plan.evaluation.map(e=>({id:e.id,status:'unknown',evidenceRefs:[],explanation:'当前回执未提供可核验的逐项结论。'}))};
}

const unsignedExplanation='DSH 要求暂停交付，却将所有检查项列为通过，无法确认该业务验收项的最终判断。';
export function reconcileUnsignedReview(plan:DshDevelopmentPlan,review:DshDevelopmentReview) {
 if(!review.checks.every(check=>check.status==='passed'))return false;
 for(const check of review.checks){
  if(plan.sharedFileRead==='each-executor'&&check.id===sharedFileCriterionId)continue;
  check.status='unknown';check.explanation=unsignedExplanation;
 }
 return true;
}

/** All public delivery and correction summaries use the same frozen criteria and adjudicated rows. */
export function developmentReviewMessage(plan:DshDevelopmentPlan,review:DshDevelopmentReview,action:'finish'|'blocked'|'return'):string {
 const labels={passed:'通过',failed:'未通过',unknown:'待核实'};
 const counts={passed:0,failed:0,unknown:0};
 for(const check of review.checks)counts[check.status]++;
 const outcome={finish:'DSH 复核通过。',blocked:'DSH 暂停交付。',return:'DSH 已退回原执行者修正。'}[action];
 const lines=plan.evaluation.map(item=>{
  const check=review.checks.find(c=>c.id===item.id)!;
  const detail=item.id===sharedFileCriterionId||check.explanation===unsignedExplanation?check.explanation:'';
  // Criterion and method are the frozen plan, independent of free-form final prose.
  const refs=item.id===sharedFileCriterionId?check.evidenceRefs:check.evidenceRefs.slice(0,2);
  return [labels[check.status]+' · '+item.criterion.slice(0,280),detail|| (check.status==='passed'?'':item.method.slice(0,320)),refs.join('、')].filter(Boolean).join('　');
 });
 const summary=outcome+' 通过 '+counts.passed+' 项，未通过 '+counts.failed+' 项，待核实 '+counts.unknown+' 项。';
 return [summary,...lines].join('\n');
}
