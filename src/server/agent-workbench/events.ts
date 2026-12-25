import type {ServerSession} from '../../shared/agent-workbench.js';
import type {TurnPlanStep} from '../../shared/codex-protocol/v2/TurnPlanStep.js';
import {object} from './items.js';
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const deltas:Record<string,{kind:string;label:string}>={
 'item/commandExecution/outputDelta':{kind:'commandExecution',label:'命令执行'},
 'item/fileChange/outputDelta':{kind:'fileChange',label:'文件修改'},
 'item/plan/delta':{kind:'plan',label:'执行计划'},
 'item/reasoning/summaryTextDelta':{kind:'reasoning',label:'思考摘要'},
};
/** Only public, thread-scoped notifications. No raw payload or private reasoning fallback. */
export function applyNativeNotification(s:ServerSession,method:string,p:Record<string,unknown>):boolean{
 if(p.threadId!==s.nativeThreadId||typeof p.turnId!=='string'||!p.turnId||s.turnId&&p.turnId!==s.turnId)return false;
 if(method==='turn/plan/updated'){
  if(!Array.isArray(p.plan)||!p.plan.every(value=>{const step=object(value);return typeof step.step==='string'&&['pending','inProgress','completed'].includes(String(step.status));}))return false;
  s.executionPlan={turnId:p.turnId,explanation:typeof p.explanation==='string'?p.explanation:'',steps:p.plan.map(v=>({step:v.step,status:v.status})) as TurnPlanStep[]};return true;
 }
 const delta=Object.hasOwn(deltas,method)?deltas[method]:undefined,progress=method==='item/mcpToolCall/progress';
 if(!delta&&!progress||typeof p.itemId!=='string'||!p.itemId)return false;
 const value=progress?p.message:p.delta;if(typeof value!=='string'||!value)return false;
 if(method==='item/reasoning/summaryTextDelta'&&!count(p.summaryIndex))return false;
 let message=s.messages.find(m=>m.id===p.itemId&&m.turnId===p.turnId);
 if(message?.displayRestricted||message?.activityStatus&&message.activityStatus!=='inProgress')return false;
 if(!message){message={id:p.itemId,turnId:p.turnId,role:'tool',kind:delta?.kind??'mcpToolCall',activityLabel:delta?.label??'工具调用',activityStatus:'inProgress',text:''};s.messages.push(message);}
 if(progress){if(message.progressText===value)return false;message.progressText=value;message.text=[message.text,value].filter(Boolean).join('\n');}
 else if(method==='item/reasoning/summaryTextDelta'){
  const index=p.summaryIndex as number,parts:Record<string,string>=message.summaryParts??{};parts[index]=(parts[index]??'')+value;message.summaryParts=parts;
  message.text=Object.keys(parts).sort((a,b)=>Number(a)-Number(b)).map(k=>parts[k]).join('\n');
 }else message.text+=value;
 return true;
}
