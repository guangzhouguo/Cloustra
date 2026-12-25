import type {AgentTaskTarget} from './agent-task-center.js';

export type EvidenceKind='screenshot'|'video'|'text';
export interface AcceptanceCheck {id:string;title:string;method:string;expected:string;requiredEvidence:EvidenceKind[]}
export interface AcceptanceEvidence {id:string;name:string;mime:string;kind:EvidenceKind;bytes:number;sha256:string;description:string;inspected:boolean}
export interface AcceptanceCase {id:string;status:'pass'|'fail'|'blocked'|'uncertain';observation:string;surface:'web'|'desktop'|'cli'|'mobile'|'bot';evidence:AcceptanceEvidence[];missing:EvidenceKind[]}
export interface AcceptanceRound {id:string;at:number;sourceVersion:string;provenance:{entry:string;environment:string;commit?:string;capturedAt:string};cases:AcceptanceCase[]}
export interface AcceptanceReview {id:string;checkId:string;roundId:string;decision:'accept'|'request_changes';reason:string;at:number;actor:string;region?:{evidenceId:string;x:number;y:number;width:number;height:number}}
export interface AcceptanceRecord {version:1;target:AgentTaskTarget;revision:number;checks:AcceptanceCheck[];rounds:AcceptanceRound[];reviews:AcceptanceReview[];automatic?:{version:1;criteria?:{id:string;criterion:string;method:string}[]};delivery?:'accepted'|'repairing'|'recorded'|'pending'}
/** Read-only projection of the original task ledger, never a newly accepted checklist. */
export interface ExistingAcceptanceResult {
 summary:string|null;
 checks:{label:string;status:'passed'|'failed'|'unknown';source:string;evidence:string;current:boolean}[];
 review:{decision:'accept'|'request_changes';reason:string;current:boolean}|null;
}
export interface AcceptanceSource {title:string;version:string;canReview:boolean;canRepair:boolean;repairBlocked?:boolean;existingResult?:ExistingAcceptanceResult}
export interface AcceptanceView extends AcceptanceRecord {source:AcceptanceSource;generation?:'waiting'|'failed'|'ready';items:{check:AcceptanceCheck;roundId:string|null;result:AcceptanceCase|null;review:AcceptanceReview|null;state:'pending'|'pass'|'fail'|'blocked'|'uncertain'|'stale'|'accepted'|'changes'}[];accepted:number;complete:boolean;feedback:string}
export const acceptanceLabels={pending:'未验证',pass:'待验收',fail:'未通过',blocked:'未完成',uncertain:'证据不足',stale:'版本已更新',accepted:'已接受',changes:'待修改'};

export function acceptanceView(record:AcceptanceRecord,source:AcceptanceSource):AcceptanceView {
 const items=record.checks.map(check=>{
  const round=record.rounds.findLast(r=>r.cases.some(c=>c.id===check.id));
  const result=round?.cases.find(c=>c.id===check.id)??null;
  const review=record.reviews.findLast(r=>r.checkId===check.id&&r.roundId===round?.id)??null;
  const state=!round?'pending':round.sourceVersion!==source.version?'stale':review?.decision==='request_changes'?'changes':result?.status!=='pass'?result!.status:review?.decision==='accept'?'accepted':'pass';
  return {check,roundId:round?.id??null,result,review,state} as AcceptanceView['items'][number];
 });
 const accepted=items.filter(i=>i.state==='accepted').length;
 const feedback=items.filter(i=>['changes','fail','blocked','uncertain'].includes(i.state)).map(i=>`${i.check.id} ${i.check.title}\n预期：${i.check.expected}\n观察：${i.result?.observation??'未验证'}\n反馈：${i.review?.reason??acceptanceLabels[i.state]}${i.review?.region?'\n截图标记：'+JSON.stringify(i.review.region):''}`).join('\n\n');
 return {...record,source,items,accepted,complete:source.canReview&&items.length>0&&accepted===items.length,feedback};
}
