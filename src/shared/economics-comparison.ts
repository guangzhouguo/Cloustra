import type {CodeProductDetail} from './code-product.js';
/** Descriptive matched pair; no statistical or causal benefit claim. */
export function compareEconomics(current:CodeProductDetail,baseline:CodeProductDetail){
 const canonical=(x:unknown)=>JSON.stringify(x);const scope=(d:CodeProductDetail)=>[...new Set([...d.preview.contract.main.writeFiles,...Object.values(d.preview.contract.workers).flatMap(w=>w.writeFiles)])].sort();
 const reasons:string[]=[];const a=current.economics,b=baseline.economics;
 if(current.id===baseline.id)reasons.push('请选择另一项任务');
 if(!a||!b)reasons.push('任务缺少 P23 计量');
 if(b?.routing.actual!=='direct')reasons.push('基线必须由单 Agent 直接执行');
 if(current.preview.objective!==baseline.preview.objective||current.preview.contract.baseline!==baseline.preview.contract.baseline||JSON.stringify([...current.preview.contract.testFiles].sort())!==JSON.stringify([...baseline.preview.contract.testFiles].sort())||JSON.stringify(current.preview.contract.assessmentPolicy??null)!==JSON.stringify(baseline.preview.contract.assessmentPolicy??null))reasons.push('任务目标、源码基线、测试或评审标准不一致');
 if(canonical([...current.preview.contract.main.testFiles].sort())!==canonical([...baseline.preview.contract.main.testFiles].sort())||canonical(scope(current))!==canonical(scope(baseline))||canonical([...current.preview.contract.main.requiredOutputFields].sort())!==canonical([...baseline.preview.contract.main.requiredOutputFields].sort()))reasons.push('最终测试或授权实现范围不一致');
 if(a?.policy.receiptMode!==b?.policy.receiptMode)reasons.push('工具回执策略不同');
 if(a?.policy.workflowMode!==b?.policy.workflowMode)reasons.push('工作流复用策略不同');
 if(a?.policy.planningMode!==b?.policy.planningMode)reasons.push('合同规划策略不同');
 if(a?.policy.contextMode!==b?.policy.contextMode)reasons.push('上下文策略不同');
 if(current.preview.model!==baseline.preview.model)reasons.push('主 Agent 模型不同');
 if(![current,baseline].every(d=>d.status==='completed'&&d.final?.verified&&d.acceptance?.decision==='accept'&&d.economics?.quality.accepted))reasons.push('两项任务须通过当前证据检查和最终验收');
 const comparable=reasons.length===0;
 const ratio=(x:number|undefined|null,y:number|undefined|null)=>comparable&&x!==null&&x!==undefined&&y!==null&&y!==undefined&&y>0?x/y:null;
 const complete=!!a&&!!b&&a.totals.unknownRequests===0&&b.totals.unknownRequests===0&&[a,b].every(e=>e.calls.filter(c=>c.state!=='denied').every(c=>c.state==='observed'&&c.tokens!==null));
 const pricesEqual=JSON.stringify(a?.policy.rates??[])===JSON.stringify(b?.policy.rates??[]);
 return {comparable,reasons,tokensRatio:complete?ratio(a?.totals.observedTokens,b?.totals.observedTokens):null,wallRatio:ratio(a?.totals.wallMs,b?.totals.wallMs),costRatio:pricesEqual?ratio(a?.totals.estimatedCostUsd,b?.totals.estimatedCostUsd):null};
}
