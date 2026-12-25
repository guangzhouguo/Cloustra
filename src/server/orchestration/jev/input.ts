import {createHash} from 'node:crypto';
import type {AgentTask} from '../../../shared/agent-task.js';
import type {AcceptanceView} from '../../../shared/acceptance.js';
import type {JevStage} from './provider.js';

export const jevHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface JevObservation {taskId:string;stage:JevStage;version:string;state:unknown;facts:Record<string,unknown>}
// Defense in depth for pasted text. This is not a general secret/PII detector.
function excerpt(value:string,limit:number){
 const clean=value.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[REDACTED PRIVATE KEY]')
  .replace(/\b(?:Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,'Bearer [REDACTED]')
  .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g,'[REDACTED TOKEN]')
  .replace(/((?:api[_-]?key|password|passwd|secret|access[_-]?token|authorization|cookie)\s*["']?\s*[:=]\s*)[^\n,;}]+/gi,'$1[REDACTED]')
  .replace(/https?:\/\/[^\s<>"']+/g,'[URL OMITTED]')
  .replace(/\/(?:Users|home|private|tmp|var)\/[^\s<>"']+/g,'[LOCAL PATH OMITTED]');
 return {text:clean.slice(0,limit),truncated:clean.length>limit,redacted:clean!==value};
}
export function routingObservation(task:AgentTask,requiresVerification=false):JevObservation {
 const kind=task.contractRef?'code':task.kind;
 const facts={kind,requestedLead:task.leadMode,actualLead:task.leadAgent,expertPolicy:task.expertPolicy,requiresVerification};
 return {taskId:task.id,stage:'routing',version:jevHash({task:task.id}),facts,state:{objective:excerpt(task.objective,4000),kind,requestedLead:task.leadMode,requiresVerification}};
}
export function evidenceObservation(view:AcceptanceView):JevObservation|null {
 const round=view.rounds.at(-1);if(!round)return null;
 const checks=view.items.slice(0,16).map(item=>({
  title:excerpt(item.check.title,200),expected:excerpt(item.check.expected,300),
  status:item.result?.status??'missing',current:view.rounds.find(r=>r.id===item.roundId)?.sourceVersion===view.source.version,
  observation:excerpt(item.result?.observation??'',400),required:[...item.check.requiredEvidence],
  missing:[...(item.result?.missing??item.check.requiredEvidence)],
  evidence:(item.result?.evidence??[]).map(e=>({kind:e.kind,inspected:e.inspected})),
 }));
 const facts={sourceVersionHash:jevHash(view.source.version),roundId:round.id,checkCount:view.items.length,
  stale:view.items.filter(i=>view.rounds.find(r=>r.id===i.roundId)?.sourceVersion!==view.source.version).length,
  failed:view.items.filter(i=>i.result?.status==='fail').length,
  incomplete:view.items.filter(i=>!i.result||i.result.status==='blocked'||i.result.status==='uncertain'||i.result.missing.length).length};
 return {taskId:view.target.kind+':'+view.target.id,stage:'evidence',version:jevHash({source:view.source.version,round:round.id}),facts,
  state:{basis:'excerpts-and-metadata-only',objective:excerpt(view.source.title,1000),delivery:excerpt(view.source.existingResult?.summary??'',2000),checks,checksTruncated:view.items.length>checks.length,counts:{total:facts.checkCount,stale:facts.stale,failed:facts.failed,incomplete:facts.incomplete},canReview:view.source.canReview}};
}
