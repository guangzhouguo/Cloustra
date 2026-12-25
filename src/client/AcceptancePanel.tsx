import {uiText,interfaceLanguage} from './language';
import {useEffect,useRef,useState} from 'react';
import {acceptanceLabels,type AcceptanceView,type AcceptanceEvidence,type AcceptanceReview,type EvidenceKind,type ExistingAcceptanceResult} from '../shared/acceptance';
import type {AgentTaskTarget} from '../shared/agent-task-center';
import {apiGet,apiPost,errorText,ApiResponseError} from './api';
import './acceptance.css';
import {useAgentDraft} from './agent-task-drafts';

type Region=NonNullable<AcceptanceReview['region']>;
type Mutate=(action:string,body:Record<string,unknown>)=>Promise<boolean>;
type Intent={action:string;body:Record<string,unknown>};
type AcceptancePanelProps={blockAcceptance?:boolean;target:AgentTaskTarget;active:boolean;readOnly?:boolean;refreshKey?:unknown;onChanged?:()=>void;onUnsupported?:()=>void;eager?:boolean;prominent?:boolean;completed?:boolean;compact?:boolean;onView?:(view:AcceptanceView|null)=>void;onWritingChange?:(writing:boolean)=>void};
const evidenceNames={screenshot:'截图',video:'录屏',text:'日志 / 文本'};
function download(name:string,body:string){const url=URL.createObjectURL(new Blob([body],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

export function AcceptancePanel(props:AcceptancePanelProps){
 return <AcceptancePanelContent key={props.target.kind+':'+props.target.id} {...props}/>;
}

function batchReady(view:AcceptanceView){
 return !!view.automatic&&view.source.canReview&&view.generation!=='waiting'&&view.generation!=='failed'&&view.delivery!=='pending'&&view.delivery!=='repairing'&&view.items.length>0&&view.items.length===view.checks.length&&view.items.every(item=>(item.state==='pass'||item.state==='accepted')&&item.result?.status==='pass'&&item.result.missing.length===0&&!!item.roundId);
}

function AcceptancePanelContent({target,active,blockAcceptance=false,readOnly=false,refreshKey,onChanged,onUnsupported,eager=false,prominent=false,completed=false,compact=false,onView,onWritingChange}:AcceptancePanelProps){
 const [open,setOpen]=useState(false),[view,setView]=useState<AcceptanceView|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[unsupported,setUnsupported]=useState(false);
 const [reload,setReload]=useState(0),[pending,setPending]=useState<Intent|null>(null);
 const [batchProgress,setBatchProgress]=useState('');
 const [title,setTitle]=useState(''),[method,setMethod]=useState(''),[expected,setExpected]=useState(''),[required,setRequired]=useState<EvidenceKind>('screenshot');
 const base=`/api/orchestration/acceptance/${target.kind}/${target.id}`;
 const scope=useRef({mounted:true,active,readOnly,epoch:0}),writing=useRef(false),pendingRef=useRef<Intent|null>(null),latest=useRef<AcceptanceView|null>(null);
 const writingCallback=useRef(onWritingChange);writingCallback.current=onWritingChange;
 if(scope.current.active!==active||scope.current.readOnly!==readOnly)scope.current.epoch++;
 scope.current.active=active;scope.current.readOnly=readOnly;
 useEffect(()=>{scope.current.mounted=true;return()=>{scope.current.mounted=false;scope.current.epoch++;writingCallback.current?.(false);};},[]);
 useEffect(()=>{onView?.(view);},[view,onView]);
 const retain=(next:AcceptanceView)=>{latest.current=next;setView(next);};
 const observedDelivery=useRef<AcceptanceView['delivery']>(undefined);
 useEffect(()=>{
  const delivery=view?.delivery;
  if(delivery===observedDelivery.current)return;
  observedDelivery.current=delivery;
  if(delivery==='accepted'||delivery==='repairing'||delivery==='recorded')onChanged?.();
 },[view?.delivery,onChanged]);
 useEffect(()=>{
  if(!active||!open&&!eager&&!compact)return;const abort=new AbortController();
  void apiGet<AcceptanceView>(base,abort.signal).then(v=>{if(abort.signal.aborted||writing.current)return;if(v.version!==1||!Array.isArray(v.items)){setUnsupported(true);latest.current=null;setView(null);onUnsupported?.();return;}if(latest.current&&v.revision<latest.current.revision)return;retain(v);if(!pendingRef.current)setError('');setUnsupported(false);}).catch(e=>{if(!abort.signal.aborted){if(e instanceof ApiResponseError&&e.status===404){setUnsupported(true);latest.current=null;setView(null);onUnsupported?.();}else setError(errorText(e));}});
  return()=>abort.abort();
 },[base,open,active,reload,refreshKey,eager,compact,onUnsupported]);
 useEffect(()=>{
  if(!open&&!compact||!active||busy||pending||view?.source.canReview&&view?.generation!=='waiting'&&view?.delivery!=='pending'||view?.delivery==='accepted')return;
  const timer=setTimeout(()=>{if(document.visibilityState==='visible')setReload(v=>v+1);},5000);return()=>clearTimeout(timer);
 },[open,compact,active,view,reload,busy,pending]);
 const mayWrite=(epoch:number)=>scope.current.mounted&&scope.current.active&&!scope.current.readOnly&&scope.current.epoch===epoch;
 const send=async(intent:Intent):Promise<AcceptanceView|null>=>{
  setError('');pendingRef.current=intent;setPending(intent);
  try{
   const next=await apiPost<AcceptanceView>(base+'/'+intent.action,intent.body);
   if(!scope.current.mounted)return null;
   if(next.version!==1||!Array.isArray(next.items)||next.target.kind!==target.kind||next.target.id!==target.id)throw Error('验收回执无法确认，请核对原操作。');
   retain(next);pendingRef.current=null;setPending(null);return next;
  }catch(e){if(scope.current.mounted){setError(errorText(e));if(e instanceof ApiResponseError&&e.status<500&&e.status!==408){pendingRef.current=null;setPending(null);}}return null;}
 };
 const runSingle=async(intent:Intent,retry=false)=>{
  if(writing.current||!mayWrite(scope.current.epoch)||pendingRef.current&&!retry)return false;
  writing.current=true;writingCallback.current?.(true);setBusy(true);
  try{const next=await send(intent);if(next&&retry)setBatchProgress(next.complete||next.delivery==='accepted'?'':'原操作已核对；剩余项需再次点击确认。');return !!next;}finally{writing.current=false;if(scope.current.mounted){setBusy(false);writingCallback.current?.(!!pendingRef.current);}}
 };
 const mutate:Mutate=async(action,body)=>runSingle({action,body:{requestId:crypto.randomUUID(),expectedRevision:latest.current?.revision??0,...body}});
 const confirmAll=async()=>{
  const initial=latest.current,epoch=scope.current.epoch;
  if(blockAcceptance||writing.current||pendingRef.current||!mayWrite(epoch)||!initial||!batchReady(initial))return;
  const planned=initial.items.filter(item=>item.state==='pass').map(item=>({checkId:item.check.id,roundId:item.roundId}));
  if(!planned.length)return;
  const version=initial.source.version,rounds=new Map(initial.items.map(item=>[item.check.id,item.roundId]));
  const unchanged=(next:AcceptanceView)=>next.source.version===version&&next.items.length===rounds.size&&next.items.every(item=>rounds.get(item.check.id)===item.roundId);
  writing.current=true;writingCallback.current?.(true);setBusy(true);setError('');let next=initial,confirmed=0;
  try{
   for(const item of planned){
    if(!mayWrite(epoch))break;
    if(!unchanged(next)||!batchReady(next)){setError('检查结果或版本已变化，已停止确认。请刷新后重新核对。');break;}
    const current=next.items.find(value=>value.check.id===item.checkId);
    if(current?.state==='accepted'){confirmed++;continue;}
    if(current?.state!=='pass'||current.roundId!==item.roundId)break;
    setBatchProgress(`正在确认 ${confirmed+1}/${planned.length} 项…`);
    const response=await send({action:'reviews',body:{requestId:crypto.randomUUID(),expectedRevision:next.revision,checkId:item.checkId,roundId:item.roundId,decision:'accept',reason:'已核对当前交付结果与全部通过项的实测证据，符合预期。'}});
    if(!response)break;
    next=response;
    if(!unchanged(next)||next.items.find(value=>value.check.id===item.checkId)?.state!=='accepted'){setError('检查结果或版本已变化，已停止确认。请刷新后重新核对。');break;}
    confirmed++;
    // The final human decision may finish the task and remove canReview. It is
    // still successful; readiness is required only before another write.
    if(confirmed===planned.length||!mayWrite(epoch))break;
   }
  }finally{
   writing.current=false;
   if(scope.current.mounted){setBusy(false);writingCallback.current?.(!!pendingRef.current);setBatchProgress(confirmed===planned.length?'':`本次已确认 ${confirmed}/${planned.length} 项；已保存的决定会保留，剩余项需重新确认。`);}
  }
 };
 const locked=busy||readOnly||!active||!!pending;
 const notices=<>
  {error&&<p role="alert">{uiText(error)}</p>}{pending&&busy&&<p role="status">{uiText('正在保存验收决定，请等待回执。')}</p>}{pending&&!busy&&<p role="status">{uiText('操作回执尚未确认。')}<button className="button" disabled={busy||readOnly||!active} onClick={()=>void runSingle(pending,true)}>{uiText('核对并重试原操作')}</button></p>}
  {batchProgress&&<p role="status">{batchProgress}</p>}
  {view&&<>
   {view.generation==='waiting'&&(!view.automatic||compact)&&<p role="status">{compact?uiText('正在整理当前版本的检查结果，暂不能确认。'):uiText('任务完成后将自动整理检查项与实测证据。')}</p>}
   {view.generation==='failed'&&<p role="alert">{uiText('自动整理尚未完成，已有记录已保留。点击“刷新验收”重试。')}</p>}
   {view.delivery==='pending'&&<p role="status">{uiText('已保存你的决定，正在核对任务处理结果。')}</p>}
   {view.delivery==='repairing'&&<p role="status">{view.source.repairBlocked?uiText('退回意见已保存；续修已暂停或停止，请查看上方任务状态。'):uiText('已退回 Agent，将在原任务范围内修复并自动补充复验证据。')}</p>}
   {view.delivery==='recorded'&&<p role="status">{uiText('退回意见已保存；当前任务不具备自动续修条件，请查看任务状态。')}</p>}
   {(view.complete||view.delivery==='accepted')&&<p className="acceptance-success" role="status">{view.delivery==='accepted'?uiText('本版本的检查项已全部接受，任务验收已完成。'):uiText('本版本的检查项已全部接受，可以完成任务的最终验收。')}</p>}
   {!view.source.canReview&&view.checks.length>0&&view.delivery!=='accepted'&&<p role="status">{uiText('任务尚未具备最终验收条件；可以先保存检查标准和证据。')}</p>}
  </>}
 </>;
 const records=<>
  {view&&<>
   {view.source.existingResult&&(view.automatic||compact?<details><summary>{uiText('交付摘要')}</summary><ExistingResult result={view.source.existingResult}/></details>:<ExistingResult result={view.source.existingResult}/>)}
   <div className="acceptance-checks">{view.items.map(item=><CheckCard key={item.check.id} item={item} view={view} base={base} locked={locked} blockAcceptance={blockAcceptance} mutate={mutate} compact={compact}/>)}</div>
   <details className="acceptance-editor" open={!compact&&!view.checks.length&&!view.source.existingResult&&!view.generation}><summary>{view.checks.length||view.source.existingResult?uiText('添加检查项'):uiText('先写下可观察的完成标准')}</summary>
    <label>{uiText('检查项')}<input aria-label={uiText('验收检查项')} maxLength={300} value={title} onChange={e=>setTitle(e.target.value)} placeholder={uiText('例如：手机上可以完整查看任务结果')}/></label>
    <label>{uiText('验证方法')}<textarea aria-label={uiText('验收验证方法')} rows={2} maxLength={2000} value={method} onChange={e=>setMethod(e.target.value)} placeholder={uiText('例如：在 390px 宽度打开结果页并滚动到底部')}/></label>
    <label>{uiText('预期结果')}<textarea aria-label={uiText('验收预期结果')} rows={2} maxLength={2000} value={expected} onChange={e=>setExpected(e.target.value)} placeholder={uiText('描述用户能看到或操作的结果')}/></label>
    <label>{uiText('必需证据')}<select aria-label={uiText('验收必需证据')} value={required} onChange={e=>setRequired(e.target.value as EvidenceKind)}>{Object.entries(evidenceNames).map(([value,label])=><option key={value} value={value}>{uiText(label)}</option>)}</select></label>
    <button className="button" disabled={locked||!title.trim()||!method.trim()||!expected.trim()} onClick={()=>void mutate('plan',{checks:[...view.checks,{id:'C-'+crypto.randomUUID().slice(0,8),title,method,expected,requiredEvidence:[required]}]}).then(ok=>{if(ok){setTitle('');setMethod('');setExpected('');}})}>{uiText('保存检查项')}</button>
   </details>
   {!!view.rounds.length&&<details><summary>{uiText('复验历史 · ')}{view.rounds.length}{uiText(' 轮')}</summary>{view.rounds.map((round,index)=><article key={round.id}><strong>{uiText('第 ')}{index+1}{uiText(' 轮 · ')}{new Date(round.at).toLocaleString(interfaceLanguage())}</strong><p>{round.provenance.entry} · {round.provenance.environment}</p>{round.cases.map(c=><div key={c.id}><p>{view.checks.find(p=>p.id===c.id)?.title}：{acceptanceLabels[c.status]} · {c.observation}</p>{c.evidence.map(e=><Evidence key={e.id} file={e} base={base}/>)}{view.reviews.filter(r=>r.roundId===round.id&&r.checkId===c.id).map(r=><p key={r.id}>{r.decision==='accept'?uiText('接受'):uiText('退回')}：{r.reason} · {r.actor}</p>)}</div>)}</article>)}</details>}
   {view.feedback&&<details><summary>{uiText('待修改清单')}</summary><pre>{view.feedback}</pre>{view.source.canRepair&&<><p>{uiText('发送后，Super Agent 会在原任务范围和预算内继续修复。')}</p><button className="button" disabled={locked} onClick={()=>void mutate('repair',{})}>{uiText('发送返修意见')}</button></>}</details>}
   <div className="acceptance-footer"><button className="button" disabled={!view.checks.length&&!view.source.existingResult} onClick={()=>download('acceptance-report.json',JSON.stringify(view,null,2))}>{uiText('导出验收记录')}</button></div>
  </>}
 </>;
 if(compact){
  const problems=view?.items.filter(item=>item.state!=='pass'&&item.state!=='accepted')??[],remaining=view?.items.filter(item=>item.state==='pass').length??0;
  return <section className="acceptance-panel acceptance-compact" aria-label={uiText('确认结果')}><div className="acceptance-content">
   <div className="acceptance-toolbar"><strong>{uiText('确认结果')}</strong><button className="button" disabled={busy} onClick={()=>setReload(v=>v+1)}>{uiText('刷新验收')}</button></div>
   {unsupported?<p>{uiText('当前主机尚不支持逐项验收，请更新主机后使用。')}</p>:<>
    {view?<p className="acceptance-compact-status">{view.items.length?uiText('{0}/{1} 项检查通过 · {2} 项已人工确认', view.items.length-problems.length, view.items.length, view.accepted):view.generation==='waiting'?uiText('正在整理检查结果…'):uiText('暂无检查记录')}{readOnly?uiText(' · 只读'):''}</p>:!error&&<p role="status">{uiText('正在读取检查结果…')}</p>}
    {notices}
    {view?.automatic&&<div className="acceptance-coverage" aria-label={uiText('自动检查覆盖范围')}><strong>{uiText('自动检查覆盖范围')}</strong>{view.items.map(item=><p key={item.check.id}>{item.check.title}：{item.check.method}</p>)}<p>{uiText('保存或可读取检查不代表内容、金额或事实已经核实；人工确认仍针对当前结果版本。')}</p></div>}
    {blockAcceptance&&<p role="status">{uiText('交付内容规则尚未通过，不能确认通过；仍可记录修改意见。')}</p>}
    {!!problems.length&&<ul className="acceptance-problems" aria-label={uiText('仍需处理的检查')}>{problems.map(item=><li key={item.check.id}><strong>{item.check.title}</strong><span className={'acceptance-state '+item.state}>{acceptanceLabels[item.state]}</span><p>{item.state==='stale'?uiText('结果版本已更新，需要当前版本的复验证据。'):item.result?.missing.length?uiText('缺少已核对的{0}，不能接受。', item.result.missing.map(kind=>evidenceNames[kind]).join('、')):item.review?.decision==='request_changes'?item.review.reason:item.result?.observation||uiText('尚未验证，请补充检查结果与证据。')}</p></li>)}</ul>}
    {view?.automatic&&!view.complete&&view.delivery!=='accepted'&&<div className="acceptance-compact-decision"><button className="button primary" disabled={locked||blockAcceptance||!batchReady(view)||!remaining} onClick={()=>void confirmAll()}>{uiText('确认验收通过')}</button><p className="acceptance-muted">{problems.length?uiText('仍有检查需要处理，全部通过后可确认。'):uiText('确认表示你已核对交付结果及当前全部检查；{0} 项通过仍需人工确认。', remaining||view.items.length)}</p></div>}
    {view&&!view.automatic&&view.items.length>0&&!view.complete&&<p>{uiText('请在检查明细中逐项确认，再完成任务的最终验收。')}</p>}
    {view&&<details className="acceptance-compact-details"><summary>{uiText('检查明细与补充证据')}</summary>{records}</details>}
   </>}
  </div></section>;
 }
 return <details className={'acceptance-panel'+(prominent&&!unsupported?' is-prominent':'')} onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>{uiText('逐项验收')}{view?.checks.length?uiText(' · {0}/{1} 已接受', view.accepted, view.checks.length):completed?uiText(' · 已完成'):view?.source.existingResult?uiText(' · 已有任务结果'):uiText(' · 用证据核对结果')}</summary>
  {open&&<div className="acceptance-content">
   <div className="acceptance-toolbar"><p>{uiText('核对结果与依据，再逐项确认。')}</p><button className="button" disabled={busy} onClick={()=>setReload(v=>v+1)}>{uiText('刷新验收')}</button></div>
   {unsupported?<p>{uiText('当前主机尚不支持逐项验收，请更新主机后使用。')}</p>:<>
    {notices}{records}
   </>}
  </div>}
 </details>;
}

function ExistingResult({result}:{result:ExistingAcceptanceResult}){
 const review=result.review,label=!review?'尚未人工验收':!review.current?'历史验收意见':review.decision==='accept'?'原任务已验收':'原任务待修改';
 return <section className="acceptance-existing acceptance-check" aria-label={uiText('已有任务验收结果')}>
  <header><strong>{uiText('已有任务结果')}</strong><span className={'acceptance-state '+(!review?'pending':!review.current?'stale':review.decision==='accept'?'accepted':'changes')}>{uiText(label)}</span></header>
  {result.summary&&<div className="acceptance-existing-text">{result.summary}</div>}
  {review?.reason&&<details><summary>{uiText('原验收意见')}</summary><div className="acceptance-existing-text">{review.reason}</div></details>}
  {review&&!review.current&&<p className="acceptance-muted">{uiText('这条意见对应此前的结果，当前结果仍需核对。')}</p>}
  {!!result.checks.length&&<details><summary>{uiText('核查依据 · ')}{result.checks.length}{uiText(' 项')}</summary>{result.checks.map((c,i)=><article key={i}><strong>{c.status==='passed'?uiText('通过'):c.status==='failed'?uiText('未通过'):uiText('待核对')} · {uiText(c.label)}</strong><p className="acceptance-muted">{c.source}{!c.current?uiText(' · 历史或未绑定版本的记录'):''}</p><div className="acceptance-existing-text">{c.evidence}</div></article>)}</details>}
  <p className="acceptance-muted">{uiText('以上来自原任务保存的记录。需要补充证据或复验时，可在下方添加检查项。')}</p>
 </section>;
}

function CheckCard({item,view,base,locked,blockAcceptance=false,mutate,compact=false}:{item:AcceptanceView['items'][number];view:AcceptanceView;base:string;locked:boolean;blockAcceptance?:boolean;mutate:Mutate;compact?:boolean}){
 const draft=useAgentDraft('check-review:'+base+':'+view.source.version+':'+item.check.id+':'+(item.roundId??'pending'),'');
 const reason=draft.value,setReason=draft.set,[region,setRegion]=useState<Region|undefined>();
 useEffect(()=>{setRegion(undefined);},[item.roundId]);
 return <article className="acceptance-check" aria-label={item.check.title}>
  <details className="acceptance-item" open={!compact&&item.state!=='accepted'}><summary><strong>{item.check.title}</strong><span className={'acceptance-state '+item.state}>{acceptanceLabels[item.state]}</span></summary>
  <details className="acceptance-method"><summary>{uiText('标准与检查方法')}</summary><p>{uiText('预期：')}{item.check.expected}</p><p className="acceptance-muted">{item.check.method}{uiText(' · 证据：')}{item.check.requiredEvidence.map(k=>evidenceNames[k]).join('、')}</p></details>
  {!view.rounds.length&&<EditCheck check={item.check} view={view} locked={locked} mutate={mutate}/>}
  {item.result&&<><p>{item.result.observation}</p>{item.result.missing.length>0&&<p role="status">{uiText('缺少已核对的')}{item.result.missing.map(k=>evidenceNames[k]).join('、')}{uiText('，不能接受。')}</p>}{item.result.evidence.map(file=><Evidence key={file.id} file={file} base={base} savedRegion={item.review?.region} onRegion={setRegion}/>)}
   {item.review&&<p>{item.review.decision==='accept'?uiText('已接受'):uiText('退回意见')}：{item.review.reason}</p>}
   {item.state!=='stale'&&<details className="acceptance-review" open={item.state!=='accepted'}><summary>{item.state==='accepted'?uiText('补充验收意见'):uiText('核对并决定')}</summary><details className="acceptance-reason" open={!view.automatic}><summary>{uiText('验收意见（退回时必填）')}</summary>{draft.updatedAt&&<p role="status">{uiText('当前版本的本机意见草稿 ')}<button type="button" className="button" disabled={locked} onClick={()=>draft.discard()}>{uiText('丢弃此项草稿')}</button></p>}<label>{uiText('验收意见')}<textarea aria-label={uiText('验收意见 ')+item.check.title} rows={2} maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)} disabled={locked}/></label></details>{region&&<p>{uiText('已标记截图区域 ')}<button type="button" className="button" onClick={()=>setRegion(undefined)}>{uiText('清除标记')}</button></p>}<div className="acceptance-actions"><button className="button primary" disabled={locked||blockAcceptance||!view.source.canReview||item.result.status!=='pass'||item.state==='accepted'||!view.automatic&&!reason.trim()} onClick={()=>void mutate('reviews',{checkId:item.check.id,roundId:item.roundId,decision:'accept',reason:reason.trim()||(view.automatic?'已核对交付结果与实测证据，符合预期。':''),...(region?{region}:{})}).then(ok=>{if(ok)draft.discard();})}>{uiText('接受此项')}</button><button className="button" disabled={locked||!reason.trim()} onClick={()=>void mutate('reviews',{checkId:item.check.id,roundId:item.roundId,decision:'request_changes',reason,...(region?{region}:{})}).then(ok=>{if(ok)draft.discard();})}>{uiText('退回此项')}</button></div></details>}
  </>}
  <details className="acceptance-editor"><summary>{item.result?uiText('补充复验证据'):uiText('记录验证结果')}</summary><Observation checkId={item.check.id} title={item.check.title} sourceVersion={view.source.version} locked={locked} mutate={mutate}/></details>
 </details></article>;
}

function EditCheck({check,view,locked,mutate}:{check:AcceptanceView['checks'][number];view:AcceptanceView;locked:boolean;mutate:Mutate}){
 const [title,setTitle]=useState(check.title),[method,setMethod]=useState(check.method),[expected,setExpected]=useState(check.expected),[required,setRequired]=useState(check.requiredEvidence);
 return <details className="acceptance-editor"><summary>{uiText('修改标准')}</summary><label>{uiText('检查项')}<input aria-label={uiText('修改检查项 ')+check.id} value={title} maxLength={300} onChange={e=>setTitle(e.target.value)}/></label><label>{uiText('验证方法')}<textarea aria-label={uiText('修改验证方法 ')+check.id} rows={2} value={method} maxLength={2000} onChange={e=>setMethod(e.target.value)}/></label><label>{uiText('预期结果')}<textarea aria-label={uiText('修改预期结果 ')+check.id} rows={2} value={expected} maxLength={2000} onChange={e=>setExpected(e.target.value)}/></label><div className="acceptance-fields">{Object.entries(evidenceNames).map(([kind,label])=><label className="acceptance-checkbox" key={kind}><input type="checkbox" checked={required.includes(kind as EvidenceKind)} onChange={e=>setRequired(old=>e.target.checked?[...old,kind as EvidenceKind]:old.filter(v=>v!==kind))}/>{uiText(label)}</label>)}</div><button className="button" disabled={locked||!title.trim()||!method.trim()||!expected.trim()||!required.length} onClick={()=>void mutate('plan',{checks:view.checks.map(c=>c.id===check.id?{...c,title,method,expected,requiredEvidence:required}:c)})}>{uiText('保存修改')}</button><p className="acceptance-muted">{uiText('首轮验证后标准会锁定，避免更改已经评审的依据。')}</p></details>;
}

function Evidence({file,base,onRegion,savedRegion}:{file:AcceptanceEvidence;base:string;onRegion?:(r:Region)=>void;savedRegion?:Region}){
 const [videoUrl,setVideoUrl]=useState('');
 const [data,setData]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(false),[mark,setMark]=useState(false),[start,setStart]=useState<{x:number;y:number}|null>(null),[box,setBox]=useState<Region|null>(null);
 useEffect(()=>{if(!data||file.kind!=='video')return;const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:file.mime}));setVideoUrl(url);return()=>URL.revokeObjectURL(url);},[data,file.kind,file.mime]);
 useEffect(()=>{setBox(savedRegion?.evidenceId===file.id?savedRegion:null);},[savedRegion,file.id]);
 const point=(e:React.PointerEvent<HTMLDivElement>)=>{const b=e.currentTarget.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-b.x)/b.width)),y:Math.max(0,Math.min(1,(e.clientY-b.y)/b.height))};};
 const load=async()=>{setLoading(true);try{const v=await apiGet<AcceptanceEvidence&{base64:string}>(base+'/evidence/'+file.id);setData(v.base64);setError('');}catch(e){setError(errorText(e));}finally{setLoading(false);}};
 return <figure className="acceptance-evidence"><figcaption>{file.description} <span className="acceptance-muted">{file.name} · {Math.ceil(file.bytes/1024)} KB</span></figcaption>
  {!data?<button className="button" disabled={loading} onClick={()=>void load()}>{loading?uiText('读取证据…'):uiText('查看证据')}</button>:file.kind==='screenshot'?<><div className={'acceptance-image '+(mark?'marking':'')} onPointerDown={e=>{if(!mark)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);setStart(point(e));setBox(null);}} onPointerUp={e=>{if(!mark||!start)return;const p=point(e),r={evidenceId:file.id,x:Math.min(p.x,start.x),y:Math.min(p.y,start.y),width:Math.abs(p.x-start.x),height:Math.abs(p.y-start.y)};if(r.width>.005&&r.height>.005){setBox(r);onRegion?.(r);}setStart(null);setMark(false);}}><img src={`data:${file.mime};base64,${data}`} alt={file.description} draggable={false}/>{box&&<span className="acceptance-region" style={{left:box.x*100+'%',top:box.y*100+'%',width:box.width*100+'%',height:box.height*100+'%'}}/>}</div>{onRegion&&<button className="button" onClick={()=>setMark(!mark)}>{mark?uiText('在截图上拖出问题区域'):uiText('标记问题区域')}</button>}</>:file.kind==='video'?<video controls preload="metadata" src={videoUrl||undefined}/>:<pre>{new TextDecoder().decode(Uint8Array.from(atob(data),c=>c.charCodeAt(0)))}</pre>}
  {error&&<p role="alert">{uiText(error)}</p>}
 </figure>;
}

function Observation({checkId,title,sourceVersion,locked,mutate}:{checkId:string;title:string;sourceVersion:string;locked:boolean;mutate:Mutate}){
 const [observation,setObservation]=useState(''),[entry,setEntry]=useState(''),[status,setStatus]=useState('pass'),[surface,setSurface]=useState('web'),[inspected,setInspected]=useState(false),[files,setFiles]=useState<{file:File;description:string}[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const submit=async()=>{setLoading(true);setError('');try{
  if(files.length>12||files.some(f=>f.file.size>8*1024*1024)||files.reduce((n,f)=>n+f.file.size,0)>16*1024*1024)throw Error('每个文件最多 8 MB，本次合计最多 16 MB。');
  const evidence=await Promise.all(files.map(async({file,description})=>({name:file.name,mime:file.type||(/\.json$/i.test(file.name)?'application/json':'text/plain'),base64:await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('无法读取证据'));reader.readAsDataURL(file);}),description,inspected})));
  const ok=await mutate('rounds',{sourceVersion,provenance:{entry,environment:navigator.platform,capturedAt:new Date().toISOString()},cases:[{id:checkId,status,observation,surface,evidence}]});if(ok){setObservation('');setFiles([]);setInspected(false);}
 }catch(e){setError(errorText(e));}finally{setLoading(false);}};
 return <div><label>{uiText('实测入口')}<input aria-label={uiText('实测入口 ')+title} value={entry} onChange={e=>setEntry(e.target.value)} maxLength={2000} placeholder={uiText('实际访问的页面或运行的命令')}/></label><label>{uiText('观察结果')}<textarea aria-label={uiText('观察结果 ')+title} value={observation} onChange={e=>setObservation(e.target.value)} rows={2} maxLength={4000}/></label>
  <div className="acceptance-fields"><label>{uiText('结果')}<select value={status} onChange={e=>setStatus(e.target.value)}><option value="pass">{uiText('通过')}</option><option value="fail">{uiText('未通过')}</option><option value="blocked">{uiText('未能执行')}</option></select></label><label>{uiText('验证界面')}<select value={surface} onChange={e=>setSurface(e.target.value)}><option value="web">{uiText('网页')}</option><option value="desktop">{uiText('桌面')}</option><option value="cli">{uiText('命令行')}</option><option value="mobile">{uiText('移动端')}</option><option value="bot">{uiText('机器人')}</option></select></label></div>
  <label>{uiText('截图、录屏或日志')}<input aria-label={uiText('证据文件 ')+title} type="file" multiple accept="image/png,image/jpeg,image/webp,video/webm,video/mp4,text/plain,text/markdown,application/json,.log,.txt,.md" onChange={e=>{setFiles(Array.from(e.target.files??[]).map(file=>({file,description:''})));setInspected(false);}}/></label>
  {files.map((f,index)=><label key={index}>{f.file.name}<input aria-label={uiText('证据说明 ')+f.file.name} placeholder={uiText('这份证据说明了什么')} maxLength={2000} value={f.description} onChange={e=>setFiles(old=>old.map((v,i)=>i===index?{...v,description:e.target.value}:v))}/></label>)}
  {!!files.length&&<label className="acceptance-checkbox"><input type="checkbox" checked={inspected} onChange={e=>setInspected(e.target.checked)}/>{uiText('我已查看这些证据，并核对它们与观察结果相符')}</label>}
  <p className="acceptance-muted">{uiText('缺少必需证据或尚未核对证据时，将保存为“证据不足”。')}</p>{error&&<p role="alert">{uiText(error)}</p>}
  <button className="button" disabled={locked||loading||!entry.trim()||!observation.trim()||files.some(f=>!f.description.trim())} onClick={()=>void submit()}>{uiText('保存本轮验证')}</button>
 </div>;
}
