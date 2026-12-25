import {resolveTextExecutionContract} from '../../shared/text-execution-contract.js';
import type {LeadMode,LeadAgent,ExpertPolicy} from '../../shared/agent-task.js';
export interface LeadDecision {requested:LeadMode;mode:'fast'|'deep';agent:LeadAgent;expertPolicy:ExpertPolicy;reason:string}
export function resolveLeadPolicy(input:{kind:'text'|'code';objective:string;leadMode?:LeadMode;expertPolicy?:ExpertPolicy;requiresVerification?:boolean}):LeadDecision {
 const requested=input.leadMode??'auto';
 if(input.kind==='code'&&requested==='fast')throw Object.assign(Error('代码任务必须由 Codex Lead 负责。'),{code:'CODE_LEAD_REQUIRED',status:400});
 if(input.kind==='text'){
  const contract=resolveTextExecutionContract(input,{deepseek:true,codex:true});
  return {requested,mode:contract.leadAgent==='codex'?'deep':'fast',agent:contract.leadAgent,expertPolicy:contract.expertPolicy,
   reason:contract.requiresVerification?'DeepSeek 负责安排，Codex 独立核查，最终由用户验收。':requested==='auto'?'DeepSeek 负责安排，按需要请 Codex 专家参与。':requested==='deep'?'Codex 负责处理，当前没有第二位独立核查者。':'采用你选择的负责人和专家。'};
 }
 const mode='deep';
 const expertPolicy=input.expertPolicy??'none';
 return {requested,mode,agent:'codex',expertPolicy,reason:'代码合同由 Codex 实现、核查和集成；最终由用户验收。'};
}
