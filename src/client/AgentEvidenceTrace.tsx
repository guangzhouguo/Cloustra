import {uiText} from './language';
import type {DshDevelopmentTrace} from '../shared/dsh-development';
import './agent-evidence-trace.css';

type TraceTest=DshDevelopmentTrace['tests'][number];
type TraceSource=DshDevelopmentTrace['sources'][number];
const digestLabel=(value:string|null)=>value&&/^[a-f0-9]{64}$/i.test(value)?value:'未记录';
function sourceLabel(path:string){
 const parts=path.split('/');
 return path.length<=240&&parts.every(p=>p!=='.'&&p!=='..'&&/^[\p{L}\p{N}_. -]+$/u.test(p))?path:'已登记测试文件';
}
function SourceEvidence({source}:{source:TraceSource}){
 const supplied=source.available&&source.startLine>0&&source.endLine>=source.startLine;
 return <li className="agent-evidence-source">
  <p><code>{sourceLabel(source.path)}</code>{supplied?uiText(' · 评审片段第 {0}–{1} 行', source.startLine, source.endLine):''}</p>
  <p>{!source.available?uiText('评审时来源缺失或不可读取'):supplied?uiText('评审时已提供此行段'):uiText('评审时来源可读取，未提供源码片段')} · {source.protected?uiText('受保护测试'):uiText('可修改的测试')} · {source.unchanged===true?uiText('评审时与基线一致'):source.unchanged===false?uiText('评审时较基线有修改'):uiText('评审时基线一致性待核对')}</p>
  {source.truncated&&<p className="agent-evidence-gap">{uiText('评审源码片段已截断，不能据此核对完整测试覆盖。')}</p>}
  <details><summary>{uiText('来源版本细节')}</summary><p>{uiText('评审时来源摘要：')}<code>{digestLabel(source.sha256)}</code>{uiText(' · 基线摘要：')}<code>{digestLabel(source.baselineHash)}</code></p><p>{uiText('文件共 ')}{source.totalLines}{uiText(' 行；所列行号是评审输入片段，不是运行覆盖率。')}</p></details>
 </li>;
}
function TestEvidence({test,index,sources}:{test:TraceTest;index:number;sources:DshDevelopmentTrace['sources']}){
 const completed=test.state==='completed',linked=test.sourceRefs.map(ref=>sources.find(s=>s.ref===ref));
 const result=completed?(test.passed===true?'通过':test.passed===false?'失败':'待核对'):'尚未完成或结果待核对';
 return <li className="agent-evidence-test" aria-label={uiText('系统检查 {0}', index+1)}>
  <strong>{uiText('系统实测 · 检查 ')}{index+1}：{result}</strong>
  <p>{test.finalMain?uiText('最终主执行检查'):uiText('非最终主执行检查（协作或历史检查）')} · {test.finalTreeMatch?uiText('对应当前最终文件树'):test.treeHash?uiText('与当前最终文件树不匹配'):uiText('未记录对应文件树')}</p>
  {!test.finalMain&&<p className="agent-evidence-gap">{uiText('此记录不能替代最终主执行检查。')}</p>}
  {!test.finalTreeMatch&&<p className="agent-evidence-gap">{uiText('此检查不能证明当前最终产物通过。')}</p>}
  {!linked.length&&<p className="agent-evidence-gap">{uiText('未记录评审当时的测试来源，覆盖范围待核对。')}</p>}
  {linked.some(s=>!s)&&<p className="agent-evidence-gap">{uiText('有关联的测试来源记录缺失。')}</p>}
  {!!linked.length&&<ul className="agent-evidence-sources" aria-label={uiText('测试来源')}>{linked.map((source,i)=>source?<SourceEvidence key={source.ref} source={source}/>:<li key={'missing-'+i}>{uiText('来源记录不可用')}</li>)}</ul>}
  <details><summary>{uiText('检查版本细节')}</summary><p>{uiText('文件树摘要：')}<code>{digestLabel(test.treeHash)}</code>{uiText(' · 退出码：')}{test.exitCode??uiText('未知')}</p></details>
 </li>;
}

/** The server supplies bounded public metadata; raw prompts, source text and logs stay out. */
export function AgentEvidenceTrace({trace}:{trace?:DshDevelopmentTrace}){
 if(!trace||trace.version!==1)return null;
 const {artifact}=trace;
 return <section className="agent-evidence-trace" aria-label={uiText('验收项与证据对应')}>
  <h5>{uiText('验收项与证据对应')}</h5>
  <p>{uiText('DeepSeek 判断需求覆盖关系，系统记录实际测试结果。整文件测试通过不等于全部需求已验证。')}</p>
  <p>{artifact.verified?uiText('最终产物已核验'):uiText('最终产物尚未核验')}</p>
  {!trace.reviewCurrent&&<p className="agent-evidence-gap" role="status">{uiText('DeepSeek 判断尚未与当前最终产物对应，不能作为当前通过结论。')}</p>}
  <details><summary>{uiText('最终产物版本细节')}</summary><p>{uiText('产物摘要：')}<code>{digestLabel(artifact.digest)}</code>{uiText(' · 文件树摘要：')}<code>{digestLabel(artifact.treeHash)}</code></p></details>
  {(trace.limits.testsOmitted>0||trace.limits.sourcesOmitted>0)&&<p className="agent-evidence-gap">{uiText('另有 ')}{trace.limits.testsOmitted}{uiText(' 条检查、')}{trace.limits.sourcesOmitted}{uiText(' 个测试来源未显示；当前证据列表不完整。')}</p>}
  {!!trace.revisionFiles?.length&&<section aria-label={uiText('返修文件对比')}><h5>{uiText('与上一版交付对比')}</h5>
   <ul>{trace.revisionFiles.map(file=><li key={file.path}><code>{file.path}</code> · {file.status==='identical'?(file.currentSha256===null?uiText('两版均已删除'):uiText('完整文件内容相同')):file.status==='changed'?uiText('完整文件内容有变化'):uiText('当前内容无法核对')}</li>)}</ul>
  </section>}
  {!trace.criteria.length&&<p>{uiText('尚未记录可对应的验收项。')}</p>}
  <ol className="agent-evidence-criteria">{trace.criteria.map((criterion,index)=>{
   const linked=criterion.testRefs.map(ref=>trace.tests.find(test=>test.ref===ref));
   const finalRefs=criterion.artifactRefs.filter(ref=>ref.startsWith('final:'));
   const review=criterion.coverageSource==='unreviewed'||criterion.reviewStatus===null?'尚未核查':!trace.reviewCurrent?(criterion.reviewStatus==='passed'?'历史判断通过，当前待核实':criterion.reviewStatus==='failed'?'历史判断未通过，当前待核实':'历史判断待核实'):{passed:'通过',failed:'未通过',unknown:'待核实'}[criterion.reviewStatus];
   const requiredPath=criterion.requiredProof?.startsWith('revision-file:')?criterion.requiredProof.slice('revision-file:'.length):null;
   const revisionFile=requiredPath?trace.revisionFiles?.find(file=>file.path===requiredPath):undefined;
   const finalBound=linked.some(test=>test?.state==='completed'&&test.finalMain&&test.finalTreeMatch)&&artifact.verified;
   return <li className="agent-evidence-criterion" key={criterion.id} aria-label={uiText('验收项 {0}', index+1)}>
    <h6>{criterion.criterion}</h6><p>{criterion.reviewStatus==='failed'||criterion.reviewStatus==='unknown'?uiText('待补验证'):uiText('验证方式')}：{criterion.method}</p>
    <p className="agent-evidence-review"><strong>{criterion.coverageSource==='host-review'?uiText('宿主核验与 DSH 复核'):uiText('DeepSeek 覆盖判断')}：{review}</strong></p>
    {criterion.requiredProof==='browser-interaction'&&<p className="agent-evidence-gap">{uiText('此项需要在最终版本上实际操作浏览器。可核对对应视口、操作和结果。')}</p>}
    {requiredPath&&<p>{uiText('宿主文件核对 · ')}<code>{requiredPath}</code> · {revisionFile?.status==='identical'?uiText('与上一版一致'):revisionFile?.status==='changed'?uiText('与上一版不同'):uiText('缺少可核对的最终文件')}</p>}
    {criterion.explanation&&<p>{criterion.explanation}</p>}
    {!criterion.evidenceRefs.length&&<p className="agent-evidence-gap">{uiText('没有关联证据，不能据此确认此项要求已满足。')}</p>}
    {!!criterion.missingRefs.length&&<p className="agent-evidence-gap">{uiText('有 ')}{criterion.missingRefs.length}{uiText(' 条引用缺少可核对的证据。')}</p>}
    {!criterion.testRefs.length&&<p className="agent-evidence-gap">{uiText('没有关联系统测试；模型判断不等于行为实测。')}</p>}
    {linked.some(test=>!test)&&<p className="agent-evidence-gap">{uiText('有关联的检查记录缺失。')}</p>}
    {!!linked.length&&<ol className="agent-evidence-tests">{linked.map((test,i)=>test?<TestEvidence key={test.ref} test={test} index={trace.tests.indexOf(test)} sources={trace.sources}/>:<li key={'missing-'+i}>{uiText('检查记录不可用')}</li>)}</ol>}
    <p className="agent-evidence-binding">{uiText('最终产物对应：')}{finalBound?uiText('关联检查已绑定当前最终文件树。'):uiText('关联检查尚未绑定可确认的最终文件树。')}</p>
    {!!finalRefs.length&&!finalRefs.includes('final:'+artifact.digest)&&<p className="agent-evidence-gap">{uiText('引用的产物版本与当前最终产物未能对应。')}</p>}
    {!finalRefs.length&&<p className="agent-evidence-note">{criterion.artifactRefs.some(ref=>ref.startsWith('diff:'))?uiText('引用了最终文件差异，未直接引用产物摘要。'):uiText('此项没有直接引用最终产物；检查对应版本见上方记录。')}</p>}
   </li>;
  })}</ol>
 </section>;
}
