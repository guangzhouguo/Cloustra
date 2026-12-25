import type {OrchestrationDetail} from './orchestration.js';

export type SmartMode='auto'|'deepseek'|'codex';
export interface SmartRoute {
  version:1|2; provider:'deepseek'|'codex'; reason:string; mode:SmartMode;
  method:'local-rules'|'dsh-leader'; modelCalls:0;
}
export interface SmartCapabilities {dispatchReviewVersion?:1;version:1;deepseek:boolean;codex:boolean;model:string;maxInputChars:number;maxOutputTokens:number;mainAgent?:'dsh-deepseek';decisionPolicy?:'dsh-v1';chatgpt?:import('./chatgpt-collaboration.js').ChatGptCapabilities}
export interface SmartUsage {inputTokens:number;cachedInputTokens:number|null;outputTokens:number;totalTokens:number}
export interface SmartTask {
 fileBundle?:string;sharedFiles?:import('./agent-task.js').AgentFileInfo[];
 dispatchReviewVersion?:1;
  outputContract?:import('./result-contract.js').ResultContract;
  executionContract?:import('./text-execution-contract.js').TextExecutionContract;
  startState?:import('./text-execution-contract.js').TextStartState;
  continuationSource?:import('./text-execution-contract.js').TextContinuationSource;
  continuationTaskId?:string;
  /** Read projection from native settled state and the current result version. */
  canContinue?:boolean;
  decisionPolicy?:'dsh-v1';
  decisionCapabilities?:{codex:boolean};
  requiresVerification?:boolean;
  leadMode?:import("./agent-task.js").LeadMode;
  expertPolicy?:import("./agent-task.js").ExpertPolicy;
  executionMode?:'direct';
  supersededBy?:string;
  mainAgent?:'dsh-deepseek';leader?:import('./dsh-lead.js').DshLeadSummary;
  collaboration?:import('./chatgpt-collaboration.js').ChatGptChoice;chatgpt?:import('./chatgpt-collaboration.js').ChatGptJob;
  id:string;objective:string;route:SmartRoute;model:string;
  status:'ready'|'waiting'|'running'|'completed'|'failed'|'unknown'|'cancelled'|'handoff';
  createdAt:number;updatedAt:number;startedAt:number|null;finishedAt:number|null;
  answer:string|null;errorCode:string|null;usage:SmartUsage|null;responseId:string|null;
  resultDigest:string|null;codexRunId:string|null;
  acceptance:{revision:number;decision:'accept'|'request_changes';reason:string;digest:string;at:number}|null;
  events:{at:number;type:string;message:string}[];
  codex?:OrchestrationDetail;
}

/** A conservative first policy, not a learned RouteLLM model or a quality guarantee. */
export function chooseSmartRoute(objective:string,mode:SmartMode):SmartRoute {
  const common={version:1 as const,mode,method:'local-rules' as const,modelCalls:0 as const};
  if(mode!=='auto')return {...common,provider:mode,reason:mode==='deepseek'?'按你的选择，由 DeepSeek 处理提供的文字。':'按你的选择，由 Codex 分析并完成任务。'};
  const complex=/(架构|根因|诊断|调试|安全审计|跨文件|兼容性|证明|复杂|权衡|投资|法律|医疗|diagnos|debug|architect|security|trade.?off|proof|root cause)/i.test(objective);
  const simple=/(总结|摘要|概括|提取|分类|翻译|润色|改写|整理|格式|summary|summari[sz]e|extract|classify|translat|rewrite|format)/i.test(objective);
  if(simple&&!complex&&objective.length<=6000&&!/https?:\/\//i.test(objective))return {...common,provider:'deepseek',reason:'属于提供材料的整理、提取或改写，先由 DeepSeek 独立处理，不启动 Codex。'};
  return {...common,provider:'codex',reason:complex?'涉及分析、兼容性或复杂判断，交由 Codex。':'任务不属于已确认的简单文字类型，保守选择 Codex。'};
}
