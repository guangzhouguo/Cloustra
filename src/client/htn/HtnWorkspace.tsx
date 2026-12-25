import {uiText} from '../language';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {families,type Family} from '../../shared/htn-catalog';
import {briefSchema, defaultExecutors, outcomes, planHtn, receiptSchema, stepObjective, type Brief, type Receipt} from './planner';
import {planStorageKey,readPlans,recordStep,savePlan,type SavedPlan} from './storage';
import {apiGet} from '../api';
import type {SuperWork} from '../../shared/superagent';
import supplierExample from './supplier-example.json';
import './htn.css';

const split = (s:string) => s.split('\n').map(line=>line.trim()).filter(Boolean);
const titles = {planned:'可以办理',accepted:'已验收',blocked:'需要补充能力或材料',needs_method:'需要新的拆解方法',needs_revision:'需要修改成果',needs_reconciliation:'等待核对实际结果'};
const criteria:Record<Family,string> = {collect:'每条结论注明来源和缺失项',compare:'使用同一口径比较，说明推荐依据',produce:'覆盖要求的内容，提交可检查的成果',repair:'复测原问题并提供相关回归结果',transform:'核对字段、行数和数据完整性'};

function Composer({disabled,onSave}:{disabled:boolean;onSave:(b:Brief,r:Receipt[])=>Promise<void>}) {
  const [kind,setKind]=useState<Family>('compare'),[goal,setGoal]=useState(''),[accept,setAccept]=useState('');
  const [materials,setMaterials]=useState(''),[constraints,setConstraints]=useState(''),[initialFacts,setFacts]=useState('{}');
  const [caps,setCaps]=useState(JSON.stringify(defaultExecutors('compare'),null,2)),[problem,setProblem]=useState('');
  function submit(raw:unknown,history:unknown=[]) {
    const brief=briefSchema.safeParse(raw), receipts=receiptSchema.array().max(128).safeParse(history);
    if (!brief.success || !receipts.success) {setProblem('请检查目标、验收条件、能力配置和事实证据的格式。');return;}
    try {planHtn(brief.data,receipts.data);} catch(e) {setProblem(String(e));return;}
    setProblem(''); void onSave(brief.data,receipts.data);
  }
  return <form className="orchestration-create htn-form" onSubmit={e=>{
    e.preventDefault();try {submit({kind,goal,acceptance:split(accept),materials:split(materials),constraints:split(constraints),facts:JSON.parse(initialFacts),executors:JSON.parse(caps)});}
    catch {setProblem('执行器与已知事实需要有效的 JSON。');}
  }}>
    <button type="button" className="button" disabled={disabled||!!goal||!!accept||!!materials||!!constraints} onClick={()=>{
      const b=supplierExample;setKind('compare');setGoal(b.goal);setAccept(b.acceptance.join('\n'));setMaterials(b.materials.join('\n'));setConstraints(b.constraints.join('\n'));
      setCaps(JSON.stringify(b.executors,null,2));setFacts(JSON.stringify(b.facts,null,2));
    }}>{uiText('填入报价比较示例')}</button>
    <label>{uiText('任务类型')}<select aria-label={uiText('任务类型')} value={kind} onChange={e=>{const k=e.target.value as Family;setKind(k);setCaps(JSON.stringify(defaultExecutors(k),null,2));setFacts('{}');}}>
      {Object.entries(families).map(([k,label])=><option value={k} key={k}>{uiText(label)}</option>)}</select></label>
    <label>{uiText('任务目标')}<textarea required maxLength={6000} value={goal} onChange={e=>setGoal(e.target.value)} placeholder={uiText('例如，比较三份报价并给出采购建议')}/></label>
    <label>{uiText('验收条件（每行一项）')}<textarea required maxLength={6000} value={accept} onChange={e=>setAccept(e.target.value)} placeholder={criteria[kind]}/></label>
    <label>{uiText('已有材料')}<textarea value={materials} maxLength={6000} onChange={e=>setMaterials(e.target.value)} placeholder={uiText('每行一项，可以粘贴内容或注明出处')}/></label>
    <details><summary>{uiText('约束、已知事实与执行能力')}</summary>
      <label>{uiText('任务约束')}<textarea value={constraints} maxLength={6000} onChange={e=>setConstraints(e.target.value)}/></label>
      <label>{uiText('已知事实与证据（JSON）')}<textarea value={initialFacts} maxLength={16000} onChange={e=>setFacts(e.target.value)}/></label>
      <label>{uiText('执行器与可用能力（JSON）')}<textarea value={caps} maxLength={12000} onChange={e=>setCaps(e.target.value)}/></label>
      <p>{uiText('配置决定可选的拆法。默认由你办理和核验，计划中的执行器名称只用于分工。')}</p>
    </details>
    {problem&&<p role="alert">{uiText(problem)}</p>}
    <button className="button primary" disabled={disabled||!goal.trim()||!accept.trim()}>{uiText('生成拆解计划')}</button>
    <details><summary>{uiText('导入已有 HTN 任务')}</summary><label>{uiText('选择任务或计划备份（JSON）')}<input type="file" accept=".json,application/json" disabled={disabled} onChange={async e=>{
        const file=e.target.files?.[0];e.target.value='';if(!file)return;
        if(file.size>256*1024){setProblem('请选择 256 KB 以内的任务文件。');return;}
        try {const data=JSON.parse(await file.text());submit(data.brief??data,data.receipts??[]);} catch {setProblem('任务文件无法读取。');}
      }}/></label></details>
  </form>;
}

function download(row:SavedPlan) {
  const url=URL.createObjectURL(new Blob([JSON.stringify({brief:row.brief,receipts:row.receipts},null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='htn-plan-'+row.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

interface Props {
  id:string|null; select:(id:string|null)=>void; canUseSuper:boolean; canUseCode:boolean;
  prepare:(objective:string,kind:'text'|'code',step:string)=>void; openTask:(id:string)=>void;
}
export function HtnWorkspace({id,select,prepare,openTask,canUseSuper,canUseCode}:Props) {
  const key=planStorageKey(),[rows,setRows]=useState<SavedPlan[]>([]),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),lock=useRef(false),[evidence,setEvidence]=useState(''),[outcome,setOutcome]=useState<Receipt['outcome']>('pass');
  const refresh=useCallback(async()=>{const data=await readPlans(key);setRows(data);setLoaded(true);},[key]);
  useEffect(()=>{let live=true;const read=()=>{readPlans(key).then(data=>{if(live){setRows(data);setLoaded(true);}}).catch(()=>{if(live)setError('当前浏览器无法读取已保存的计划。');});};read();window.addEventListener('focus',read);return()=>{live=false;window.removeEventListener('focus',read);};},[key]);
  const row=rows.find(item=>item.id===id);
  const plan=useMemo(()=>row?planHtn(row.brief,row.receipts):undefined,[row]),step=plan?.steps[0];
  useEffect(()=>{setOutcome('pass');setEvidence('');},[id,plan?.next]);
  async function change(fn:()=>Promise<void>) {
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await fn();await refresh();}catch(e){setError(e instanceof Error?e.message:'保存失败，请重试。');await refresh().catch(()=>{});}
    finally{lock.current=false;setBusy(false);}
  }
  const liveStep=useRef(plan?.next);liveStep.current=plan?.next;
  async function readResult(taskId:string) {
    const expected=plan?.next;
    try{
      const task=await apiGet<SuperWork>('/api/orchestration/superagent/tasks/'+taskId);
      if(liveStep.current!==expected)return;
      if(task.id!==taskId || !task.result || !['accepted','review'].includes(task.state))throw Error('任务尚无可核对的交付结果。');
      const ref='执行任务 '+task.id+' · '+(task.state==='accepted'?'已验收':'待验收');
      setEvidence(ref.length+task.result.length+1<=6000?ref+'\n'+task.result:ref+' · 完整结果见执行详情');
    }catch(e){setError(e instanceof Error?e.message:'执行记录暂时无法读取。');}
  }
  const brief=row?.brief;
  const scope=brief?.kind==='repair'?'code':'text';
  const nativeAvailable=canUseSuper&&(scope==='text'||canUseCode)&&step?.capability!=='source.search'&&step?.capability!=='criteria.resolve';
  const objective=brief&&plan&&step?stepObjective(brief,plan):'';
  return <section className="htn-workspace" aria-label={uiText('HTN 任务拆解')}>
    <p className="agent-center-description">{uiText('按目标与可用能力拆分任务，填写每步的实际结果后继续。计划和回执保存在当前浏览器。')}</p>
    {error&&<p role="alert" className="agent-center-notice">{uiText(error)}</p>}
    {!id?<>{rows.length>0&&<section><h3>{uiText('已保存的计划')}</h3><ul>{rows.map(r=><li key={r.id}><button className="button" onClick={()=>select(r.id)}>{r.brief.goal}</button> · {r.receipts.length}{uiText(' 条回执')}</li>)}</ul></section>}
      <Composer disabled={!loaded||busy} onSave={(b,r)=>change(async()=>{const next=await savePlan(key,b,r);select(next);})}/></>:
      !row||!plan?<p role="status">{loaded?uiText('当前浏览器中找不到这份计划。'):uiText('正在读取计划…')}</p>:<>
      <div className="htn-title"><h3>{row.brief.goal}</h3><span className="pill">{titles[plan.status]}</span></div>
      <p>{uiText('验收要求 · ')}{row.brief.acceptance.join(' / ')}</p>
      <details><summary>{uiText('材料、约束与事实证据')}</summary>
        <p>{uiText('材料 · ')}{row.brief.materials.join(' / ')||uiText('未提供')}</p><p>{uiText('约束 · ')}{row.brief.constraints.join(' / ')||uiText('未填写')}</p>
        {Object.entries(plan.facts).map(([k,v])=><p key={k}>{k} · {v.value?uiText('已确认'):uiText('不满足')} · {v.evidence}</p>)}</details>
      {plan.reason&&<p role="status">{plan.reason}</p>}
      {step&&<><h4>{uiText('当前计划段')}</h4><ol className="htn-steps">{plan.steps.map(s=><li key={s.action}><strong>{s.label}</strong>
        <p>{s.executor} · {s.evidence}</p><small>{s.path.join(' → ')}</small></li>)}</ol>
        {plan.deferred.length>0&&<p>{uiText('观察通过后的候选步骤 · ')}{plan.deferred.map(s=>s.label).join(' → ')}</p>}
        <fieldset disabled={busy}><legend>{uiText('登记「')}{step.label}{uiText('」的结果')}</legend>
        <label>{uiText('实际结果')}<select aria-label={uiText('实际结果')} value={outcome} onChange={e=>setOutcome(e.target.value as Receipt['outcome'])}>{Object.entries(outcomes).filter(([k])=>k!=='negative'||step.observe).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
        <label>{uiText('结果证据')}<textarea value={evidence} maxLength={6000} onChange={e=>setEvidence(e.target.value)} placeholder={step.evidence}/></label>
        <button className="button primary" disabled={!evidence.trim()} onClick={()=>void change(()=>recordStep(key,row.id,{step:plan.next!,outcome,evidence:evidence.trim()}))}>{uiText('保存回执并继续')}</button>
        </fieldset>
        {nativeAvailable&&<p><button className="button" disabled={busy||objective.length>6000} onClick={()=>prepare(objective,scope,plan.next!)}>{uiText('用 Super Agent 办理当前步骤')}</button>
        <small>{objective.length>6000?uiText('本步交接超过任务输入上限。'):uiText('进入任务表单后预览执行范围，完成后回到此计划核对结果。')}</small></p>}
      </>}
      {!!row.tasks?.length&&<section><h4>{uiText('关联的执行任务')}</h4>{row.tasks.map(t=><p key={t.id}>
        {t.step===plan.next?step?.label:plan.history.find(h=>h.receipt.step===t.step)?.step.label}
        <button className="button" onClick={()=>openTask(t.id)}>{uiText('查看执行详情')}</button>
        {t.step===plan.next&&canUseSuper&&<button className="button" disabled={busy} onClick={()=>void readResult(t.id)}>{uiText('填入交付结果')}</button>}
      </p>)}</section>}
      {plan.history.length>0&&<details open><summary>{uiText('步骤回执（')}{plan.history.length}）</summary><ol>{plan.history.map(({step:s,receipt:r})=><li key={r.step}>{s.label} · {outcomes[r.outcome]}<p>{r.evidence}</p></li>)}</ol></details>}
      <button className="button" onClick={()=>download(row)}>{uiText('导出计划与回执')}</button></>}
      {id&&<button className="button" disabled={busy} onClick={()=>select(null)}>{uiText('返回拆解计划列表')}</button>}
  </section>;
}
