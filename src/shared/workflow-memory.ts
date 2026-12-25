/** Host-owned workflow metadata. No past conversation, code or model instructions. */
export type WorkflowStep = 'scope'|'main'|'delegate'|'inspect'|'review'|'integrate'|'test'|'report'|'accept';
export interface WorkflowSource {jobId:string;revision:number;digest:string}
export interface WorkflowReuse {
 version:1;profileDigest:string;contractHash:string;steps:WorkflowStep[];
 source:WorkflowSource|null;
}
export interface WorkflowEntry {
 project?:boolean;
 id:string;label:string;digest:string;baseline:string;workerProvider:string;
 goal:string;writeFiles:string[];testFiles:string[];workerCount:number;steps:WorkflowStep[];
 history:{created:number;accepted:number;changesRequested:number;latest:WorkflowSource|null};
}
export const workflowStepLabels:Record<WorkflowStep,string>={scope:'核对合同',main:'Codex 实现',delegate:'委派 Worker',inspect:'读取发布物',review:'逐项评审',integrate:'集成结果',test:'最终测试',report:'提交报告',accept:'用户验收'};
export function workflowSteps(workerCount:number):WorkflowStep[]{
 return ['scope','main',...(workerCount?['delegate','inspect','review','integrate'] as const:[]),'test','report','accept'];
}
/** Lexical shortlist only, never a semantic suitability or quality score. */
export function rankWorkflows(entries:WorkflowEntry[],query:string){
 const terms=(s:string)=>{
  const normalized=s.toLocaleLowerCase().normalize('NFKC');
  const words:string[]=normalized.match(/[a-z0-9_.%-]{2,}/g)??[];
  for(const phrase of normalized.match(/[\p{Script=Han}]+/gu)??[])for(let i=0;i<phrase.length-1;i++)words.push(phrase.slice(i,i+2));
  return [...new Set(words)].slice(0,128);
 };
 const keys=terms(query);
 return entries.map(entry=>{
  const text=[entry.label,entry.goal,...entry.writeFiles,...entry.testFiles].join(' ').toLocaleLowerCase().normalize('NFKC');
  const matches=keys.filter(k=>text.includes(k));return {entry,matches};
 }).sort((a,b)=>b.matches.length-a.matches.length||a.entry.workerCount-b.entry.workerCount||a.entry.id.localeCompare(b.entry.id));
}
