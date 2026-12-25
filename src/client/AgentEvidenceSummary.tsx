import {uiText} from './language';
import type {AgentTaskEvidence} from '../shared/agent-task';

/** Keep limitations visible while the complete, saved evidence stays expandable. */
export function AgentEvidenceSummary({evidence}:{evidence:AgentTaskEvidence}){
 const trace=evidence.trace,notices:string[]=[];
 if(!trace)return <section className="unified-evidence-summary" aria-label={uiText('验收依据概览')}>
  <p>{evidence.verified?uiText('最终产物已核验'):uiText('最终产物尚未核验')} · {evidence.tests.length}{uiText(' 条检查记录')}</p>
  {!evidence.verified&&<p role="status">{uiText('当前产物仍需核对，检查详情见下方。')}</p>}
  {evidence.tests.some(t=>t.passed===false)&&<p role="status">{uiText('检查记录中有失败，请展开核对对应版本。')}</p>}
  {evidence.tests.some(t=>t.passed===null)&&<p role="status">{uiText('部分检查结果待核对。')}</p>}
  {evidence.truncated&&<p role="status">{uiText('部分文件变更未在页面显示。')}</p>}
 </section>;
 const current=trace.tests.filter(t=>t.finalMain&&t.finalTreeMatch);
 const referenced=trace.criteria.flatMap(c=>c.testRefs),linked=referenced.map(ref=>trace.tests.find(t=>t.ref===ref));
 if(!trace.artifact.verified)notices.push('最终产物尚未核验');
 if(!trace.reviewCurrent)notices.push('DeepSeek 判断尚未与当前最终产物对应');
 if(trace.reviewCurrent&&trace.criteria.some(c=>c.reviewStatus==='failed'))notices.push('DeepSeek 有未通过的要求');
 if(trace.criteria.some(c=>c.coverageSource==='unreviewed'||!c.reviewStatus||c.reviewStatus==='unknown'))notices.push('部分要求尚待核查');
 if(current.some(t=>t.state==='completed'&&t.passed===false))notices.push('当前版本的系统检查有失败');
 if(linked.some(t=>!t||t.state!=='completed'||t.passed===null||!t.finalMain||!t.finalTreeMatch))notices.push('部分检查尚未完成或未绑定当前最终版本');
 if(trace.criteria.some(c=>c.missingRefs.length))notices.push('部分证据引用缺失');
 if(trace.criteria.some(c=>!c.testRefs.length))notices.push('部分要求没有关联系统实测');
 if(linked.some(t=>t&&(!t.sourceRefs.length||t.sourceRefs.some(ref=>{const s=trace.sources.find(s=>s.ref===ref);return !s||!s.available||s.startLine<1||s.endLine<s.startLine||s.truncated;}))))notices.push('部分评审测试来源缺失或不完整');
 if(trace.limits.testsOmitted||trace.limits.sourcesOmitted||evidence.truncated)notices.push('证据或文件列表有省略');
 return <section className="unified-evidence-summary" aria-label={uiText('验收依据概览')}>
  <p>{trace.criteria.length}{uiText(' 项要求 · ')}{current.length}{uiText(' 条当前版本的主执行检查 · ')}{trace.artifact.verified?uiText('最终产物已核验'):uiText('产物待核验')}</p>
  {!!notices.length&&<p className="unified-evidence-notice" role="status">{notices.join('；')}{uiText('。展开可查看具体依据。')}</p>}
 </section>;
}
