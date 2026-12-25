import {uiText,interfaceLanguage} from './language';
import {TokenBreakdown} from './TokenBreakdown';
import {useCallback,useEffect,useRef,useState} from 'react';
import {AcceptancePanel} from './AcceptancePanel';
import {apiGet,apiPost,ApiResponseError,errorText,getAccessMode} from './api';
import {computerStorageKey} from './computer-scope';
import type {SuperCapabilities,SuperPreview,SuperWork} from '../shared/superagent';
import {collaborationModes,type CollaborationMode,type SuperCriterion} from '../shared/superagent';
import type {AgentTaskPresentation} from './agent-task-presentation';
import {DshDevelopmentPlan} from './DshDevelopmentPlan';
import './superagent.css';
import {SuperMemorySource,SuperMemoryPanel} from './SuperMemoryPanel';

const base='/api/orchestration/superagent';
type Intent={path:string;body:Record<string,unknown>};
const storage=()=>computerStorageKey('butler:superagent:pending');
function saved():Intent|null{try{const p=JSON.parse(localStorage.getItem(storage())??'null');return p&&typeof p.path==='string'&&p.path.startsWith(base+'/')&&typeof p.body?.requestId==='string'?p:null;}catch{return null;}}
const labels={queued:'排队中',working:'正在处理',review:'待验收',waiting:'等待补充',blocked:'需要处理',unknown:'待核对',accepted:'已验收',stopped:'已停止'};
const hints:Record<string,string>={SUPER_CYCLE_LIMIT:'已到本次约定的轮次上限。现有结果保留，可查看原任务。',SUPER_TIME_LIMIT:'已到运行时限，已暂停后续派发。',SUPER_CONTEXT_LIMIT:'完整修改内容超过交接上限，已暂停，避免遗漏代码。',SUPER_CONTRACT_CHANGED:'项目合同已变化；原任务保留，需要重新预览范围。',SUPER_NATIVE_RESUME_REQUIRED:'原执行器需要继续操作，请打开执行详情处理。',SUPER_RESTART_RECONCILE:'主机曾重启，请在主机上核对原执行回执。',SUPER_NATIVE_RESULT_UNKNOWN:'模型请求结果待确认，不会自动重复执行。'};
Object.assign(hints,{SUPER_TOKEN_LIMIT:'剩余 token 额度不足以启动下一步；已保留现有结果。',SUPER_REQUEST_LIMIT:'已达到整项任务的调用额度，后续步骤已暂停。',SUPER_PARALLEL_SCOPE_REQUIRED:'该项目需要至少两个文件互不重叠的登记分工，才能使用代码并行模式。',SUPER_HANDOFF_NOT_SETTLED:'前一执行者尚未确认结束，暂不能升级接管。',SUPER_CONSULTATION_REQUIRED:'请填写需要专家回答的局部问题。',SUPER_BRANCHES_REQUIRED:'请填写两个不同且能独立完成的分工。'});
Object.assign(hints,{SUPER_MEMORY_SOURCE_UNVERIFIED:'已知约束的来源尚未完整核验，已暂停后续派发，避免遗漏。',SUPER_MEMORY_SOURCE_CHANGED:'参考会话的归属已变化，已暂停后续派发。请重新选择来源创建任务。',SUPER_MEMORY_SOURCE_UNAVAILABLE:'选定的参考会话不可用，已保留任务和原始记录。',SUPER_MEMORY_CONSTRAINT_BUDGET:'有效约束超过本角色上下文额度，已暂停，避免静默遗漏。'});
const participantLabels:Record<string,string>={prepared:'等待开始',dispatching:'正在启动',active:'处理中',review:'已交付',blocked:'需要处理',unknown:'待核对',cancelled:'已停止'};
const developmentStages={ready:'等待 DeepSeek 规划',planning:'DeepSeek 正在规划',expert:'Codex 正在执行与集成',reviewing:'DeepSeek 正在统一验收',needs_input:'待你补充信息',paused:'开发流程已暂停',completed:'DeepSeek 验收已完成',blocked:'开发流程需要处理',unknown:'原执行回执待核对',cancelled:'开发流程已停止'};

export function SuperagentWorkspace({active,onOpenNative,presentation,taskId,refreshKey,readOnly=false,onCreated,onChanged,initialKind='text',initialObjective='',onStarted}:{active:boolean;onOpenNative:(kind:'text'|'code',id:string)=>void;initialKind?:'text'|'code';initialObjective?:string;onStarted?:(id:string)=>void}&AgentTaskPresentation){
  const [caps,setCaps]=useState<SuperCapabilities|null>(null),[tasks,setTasks]=useState<SuperWork[]>([]),[selected,setSelected]=useState<string|null>(null);
  const [objective,setObjective]=useState(initialObjective),[kind,setKind]=useState<'text'|'code'>(initialKind),[profile,setProfile]=useState('');
  const [collaborationMode,setCollaborationMode]=useState<CollaborationMode>('direct'),[consultation,setConsultation]=useState(''),[branches,setBranches]=useState(['','']);
  const [modeChosen,setModeChosen]=useState(false);
  const [validation,setValidation]=useState('none'),[validationValue,setValidationValue]=useState(''),[tokenLimit,setTokenLimit]=useState(2000000),[maxRequests,setMaxRequests]=useState(48);
  const [preview,setPreview]=useState<SuperPreview|null>(null),[message,setMessage]=useState(''),[shareTarget,setShareTarget]=useState('');
  const [memoryEnabled,setMemoryEnabled]=useState(true),[memorySessionId,setMemorySessionId]=useState('');
  const [syncError,setSyncError]=useState(''),[capabilityError,setCapabilityError]=useState('');
  const [acceptanceUnavailable,setAcceptanceUnavailable]=useState(false);
  const unavailable=useCallback(()=>setAcceptanceUnavailable(true),[]);
  const refreshTask=useCallback(()=>{setRefresh(n=>n+1);onChanged?.();},[onChanged]);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[intent,setIntent]=useState<Intent|null>(saved),[refresh,setRefresh]=useState(0);
  const [online,setOnline]=useState(navigator.onLine!==false),lock=useRef(false),mounted=useRef(true);
  useEffect(()=>{if(!modeChosen&&kind==='code'&&caps?.collaborationModes?.includes('dsh-development'))setCollaborationMode('dsh-development');},[kind,caps,modeChosen]);
  useEffect(()=>{mounted.current=true;const change=()=>setOnline(navigator.onLine!==false);window.addEventListener('online',change);window.addEventListener('offline',change);return()=>{mounted.current=false;window.removeEventListener('online',change);window.removeEventListener('offline',change);};},[]);
  const selectedId=taskId??selected;
  const choose=(id:string)=>{setSelected(id);onCreated?.(id);};
  useEffect(()=>{
    if(!active||!online)return;
    let disposed=false,reading=false,loaded=false;const controller=new AbortController();
    const read=async()=>{
      if(document.hidden||reading||loaded)return;reading=true;
      try{const value=await apiGet<SuperCapabilities>(base+'/capabilities',controller.signal);if(disposed)return;
        setCaps(value);setCapabilityError('');loaded=true;
        const project=value.profiles.find(p=>p.project);if(project)setProfile(current=>current||project.id);
      }catch(e){if(!disposed)setCapabilityError(errorText(e)||'请稍后刷新。');}finally{reading=false;}
    };
    document.addEventListener('visibilitychange',read);void read();
    return()=>{disposed=true;controller.abort();document.removeEventListener('visibilitychange',read);};
  },[active,online,refresh,refreshKey]);
  useEffect(()=>{
    if(!active||!online||!selectedId&&presentation)return;let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;const controller=new AbortController();
    let reading=false;
    const read=async()=>{
      if(document.hidden||reading)return;reading=true;let delay=15000;
      try{
          if(selectedId){
            const value=await apiGet<SuperWork>(base+'/tasks/'+selectedId,controller.signal);if(disposed)return;
            if(value.id!==selectedId)throw Error('任务回执不匹配，请刷新核对。');
            setTasks(list=>[value,...list.filter(t=>t.id!==value.id)]);
            if(['working','queued'].includes(value.state)||value.cancelPending)delay=4000;
          }else if(!presentation){
            const value=await apiGet<{tasks:SuperWork[];health:{error:string|null}}>(base+'/tasks',controller.signal);if(disposed)return;
            setTasks(value.tasks);if(value.health.error)throw Error('主机调度暂时异常；原任务保留，请查看执行详情。');
            if(value.tasks.some(t=>['working','queued'].includes(t.state)||t.cancelPending))delay=4000;
          }
        setSyncError('');
      }catch(e){if(!disposed)setSyncError(e instanceof ApiResponseError&&e.status===404?'任务或主机能力暂不可读取，请返回列表核对；不会创建替代任务。':errorText(e)||'任务状态暂未同步。');}
      finally{reading=false;if(!disposed&&(selectedId||!presentation))timer=setTimeout(()=>void read(),delay);}
    };
    const visible=()=>{clearTimeout(timer);if(!document.hidden)void read();};document.addEventListener('visibilitychange',visible);void read();
    return()=>{disposed=true;controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[active,online,refresh,refreshKey,selectedId,presentation]);
  const loadShareTargets=async()=>{try{const value=await apiGet<{tasks:SuperWork[]}>(base+'/tasks');if(mounted.current)setTasks(value.tasks);}catch(e){if(mounted.current)setError(errorText(e));}};
  const persist=(value:Intent|null)=>{if(value)localStorage.setItem(storage(),JSON.stringify(value));else localStorage.removeItem(storage());setIntent(value);};
  const send=async(op:Intent)=>{
    if(lock.current||!active||!online||readOnly)return;lock.current=true;setBusy(true);setError('');
    try{
      persist(op);const result=await apiPost<SuperPreview|SuperWork>(op.path,op.body,15000);
      if(!result?.id)throw Error('操作回执待核对。');persist(null);if(!mounted.current)return;
      if(op.path.endsWith('/preview'))setPreview(result as SuperPreview);
      else{const t=result as SuperWork;setTasks(list=>[t,...list.filter(v=>v.id!==t.id)]);choose(t.id);onChanged?.();setMessage('');if(op.path===base+'/tasks'){if(preview&&preview.id===op.body.previewId&&preview.seed.objective===initialObjective&&preview.seed.kind===initialKind)onStarted?.(t.id);setPreview(null);setObjective('');}}
      setRefresh(n=>n+1);
    }catch(e){if(e instanceof ApiResponseError&&e.status>=400&&e.status<500&&e.status!==408)persist(null);if(mounted.current){const message=errorText(e);setError(Object.entries(hints).find(([code])=>message.includes(code))?.[1]??message);}}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  };
  const task=tasks.find(t=>t.id===selectedId),last=task?.executions.at(-1),disabled=busy||!!intent||!online||!caps?.enabled||readOnly||!!syncError||!!capabilityError;
  useEffect(()=>{if(task?.state==='accepted')setError('');},[task?.state]);
  const action=(name:string,extra:Record<string,unknown>={})=>{if(task)void send({path:base+'/tasks/'+task.id+'/actions',body:{requestId:crypto.randomUUID(),action:name,...extra}});};
  const contract=(preview?.contract as {contract?:{main?:{writeFiles:string[]};workers?:Record<string,{writeFiles:string[]}>};label?:string}|undefined);
  const mode=collaborationModes.find(m=>m.id===collaborationMode)!;
  const development=task?.collaboration?.development,developmentReview=development?.developmentReview?.expertDigest===task?.collaboration?.artifactDigest?development?.developmentReview:undefined;
  const modeAvailable=collaborationMode==='dsh-development'?caps?.collaborationModes?.includes(collaborationMode):!caps?.collaborationModes||caps.collaborationModes.includes(collaborationMode);
  const criteria=():SuperCriterion[]=>validation==='contains'?[{id:'required-text',label:'包含指定内容',type:'contains',text:validationValue}]:validation==='length'?[{id:'max-length',label:'结果长度',type:'length',min:1,max:Number(validationValue)}]:validation==='json'?[{id:'json-fields',label:'JSON 格式及必需字段',type:'json',keys:validationValue.split(',').map(v=>v.trim()).filter(Boolean)}]:[];
  const validCriterion=validation==='none'||validation==='json'||validation==='contains'&&!!validationValue.trim()||validation==='length'&&Number.isInteger(Number(validationValue))&&Number(validationValue)>0&&Number(validationValue)<=64000;
  const progressFirst=!!task&&['working','queued','unknown','blocked'].includes(task.state);
  const taskProgress=task?.collaboration&&<details className="super-progress" open={task.state==='working'||task.state==='queued'||task.state==='unknown'||task.state==='blocked'}><summary>{uiText('协作进度 ')}<span>{task.collaboration.participants.filter(p=>p.state==='review').length}/{task.collaboration.participants.length}{uiText(' 已交付')}</span></summary><section aria-label={uiText('协作进度')}><ol>{task.collaboration.participants.map(p=><li key={p.key} data-state={p.state}><span className="super-participant-dot" aria-hidden="true"/><div><strong>{p.label}</strong><small>{p.provider} · {participantLabels[p.state]??p.state}</small></div>{p.nativeId&&<button className="button" aria-label={uiText('查看')+p.label} onClick={()=>onOpenNative(p.kind,p.nativeId!)}>{uiText('详情 ')}<span aria-hidden="true">›</span></button>}</li>)}</ol></section>
      {task.collaboration.mode==='dsh-development'&&<section className="super-development" aria-label={uiText('DeepSeek 开发流程')}><p role="status">{development?.developmentReview&&!developmentReview?uiText('验收回执与当前产物不一致，等待核对。'):development?developmentStages[development.status]:uiText('等待原执行器的开发进度。')}</p>{development&&<DshDevelopmentPlan lead={{developmentPlan:development.developmentPlan,developmentReview}}/>}<p className="orchestration-muted">{uiText('技术核查完成后，仍需你确认交付。')}</p></section>}</details>;
  return <section className="super-workspace" aria-label={uiText('持续任务')}>
    {!caps?.enabled&&<p role="status">{caps?uiText('这台主机尚未启用 DSH 多 Agent。'):uiText('正在读取主机能力…')}</p>}
    {!online&&<p role="status">{uiText('离线不代表任务停止。恢复连接后只同步状态。')}</p>}
    {syncError&&<p role="status">{uiText(syncError)}</p>}
    {capabilityError&&<p role="status">{uiText('主机能力暂不可读取，已有结果仍可查看。')}{uiText(capabilityError)}</p>}
    {error&&<p role="alert" className="orchestration-error">{uiText(error)}</p>}
    {intent&&<div className="agent-center-notice"><p>{uiText('上次操作回执待核对；保留同一个请求，不自动重发。')}</p><button className="button" disabled={busy||!online||readOnly} onClick={()=>void send(intent)}>{uiText('核对上次操作')}</button></div>}
    {selectedId&&!task?<p role="status">{syncError?uiText('无法读取该任务，已有记录不会被替换。'):uiText('正在读取任务记录…')}</p>:!task?<>
      <form hidden={!!preview} className="orchestration-create super-create" onSubmit={e=>{e.preventDefault();void send({path:base+'/preview',body:{requestId:crypto.randomUUID(),objective,kind,mode:'auto',collaborationMode,...(caps?.sourcedMemory&&memoryEnabled?{memoryMode:'sourced-v1',...(memorySessionId?{memorySessionId}:{})}:{}),...(collaborationMode==='consult'?{consultation}:{}),...(collaborationMode==='parallel'&&kind==='text'?{branches}:{}),criteria:criteria(),budget:{tokenLimit,maxRequests},...(kind==='code'?{profileId:profile}:{}),maxCycles:3,elapsedMsLimit:1800000}});}}>
        <label>{uiText('你想完成什么？')}<textarea aria-label={uiText('持续任务目标')} value={objective} rows={3} maxLength={6000} disabled={disabled} onChange={e=>{setObjective(e.target.value);setPreview(null);}} placeholder={kind==='code'?uiText('描述希望改进的行为或需要修复的问题…'):uiText('描述目标，粘贴需要处理的文字…')}/></label>
        <div className="super-options super-choices"><label>{uiText('任务范围')}<select aria-label={uiText('持续任务范围')} value={kind} disabled={disabled} onChange={e=>{setKind(e.target.value as typeof kind);setModeChosen(false);setCollaborationMode('direct');setPreview(null);}}><option value="text">{uiText('处理文字')}</option><option value="code" disabled={!caps?.code}>{uiText('修改代码')}</option></select></label>

        <label className="super-mode-picker">{uiText('协作方式')}<select aria-label={uiText('协作模式')} value={collaborationMode} disabled={disabled} onChange={e=>{setCollaborationMode(e.target.value as CollaborationMode);setModeChosen(true);setPreview(null);}}>{collaborationModes.filter(m=>m.id!=='dsh-development'||kind==='code').map(m=><option key={m.id} value={m.id} disabled={m.id==='dsh-development'?!caps?.collaborationModes?.includes(m.id):!!caps?.collaborationModes&&!caps.collaborationModes.includes(m.id)}>{m.id==='review'?uiText('独立核查'):m.label}</option>)}</select></label>
        {kind==='code'&&<label className="super-project">{uiText('项目与合同')}<select aria-label={uiText('持续任务项目')} disabled={disabled} value={profile} onChange={e=>{setProfile(e.target.value);setPreview(null);}}><option value="">{uiText('请选择已登记范围')}</option>{caps?.profiles.map(p=><option key={p.id} value={p.id}>{p.label}{p.project?uiText(' · 本地项目'):''}</option>)}</select></label>}
        </div><p className="super-mode-description">{mode.description}</p>
        {kind==='code'&&!caps?.collaborationModes?.includes('dsh-development')&&<p role="status">{uiText('这台主机尚未支持 DeepSeek 开发模式；可使用已支持的模式。')}</p>}
        {collaborationMode==='dsh-development'&&<p className="orchestration-muted">{uiText('规划：DeepSeek 制订计划与验收标准。执行：Codex 实现、集成并运行登记测试，按计划复用已有分工。验收：DeepSeek 逐项核对真实证据，通过后由你确认交付。')}</p>}
        {collaborationMode==='consult'&&<label>{uiText('需要咨询的局部问题')}<textarea aria-label={uiText('局部咨询问题')} value={consultation} maxLength={2000} rows={2} disabled={disabled} onChange={e=>{setConsultation(e.target.value);setPreview(null);}} placeholder={uiText('只填写专家回答所需的问题和材料；不会转发整段任务历史。')}/></label>}
        {collaborationMode==='parallel'&&(kind==='text'?<div className="super-options">{branches.map((value,i)=><label key={i}>{uiText('独立分工 ')}{i+1}<textarea aria-label={uiText('独立分工 {0}', i+1)} value={value} maxLength={1500} rows={2} disabled={disabled} onChange={e=>{setBranches(v=>v.map((old,j)=>j===i?e.target.value:old));setPreview(null);}}/></label>)}</div>:<p>{uiText('使用项目中已登记、文件互不重叠的 Worker 分工；最多两项同时执行，主执行者集成并验证。')}</p>)}
        {collaborationMode==='handoff'&&<p className="orchestration-muted">{uiText('仅在明确失败且前一执行者已结束时接管；回执未知时暂停。文字任务切换执行模型，代码任务升级为 DSH 协调 Codex。')}</p>}
        <details className="super-advanced"><summary>{uiText('更多设置')}</summary>
        {caps?.sourcedMemory&&<SuperMemorySource enabled={memoryEnabled} sessionId={memorySessionId} disabled={disabled} onChange={(enabled,id)=>{setMemoryEnabled(enabled);setMemorySessionId(id);setPreview(null);}}/>}
        <details className="super-settings"><summary>{uiText('验收与预算')}</summary><div className="super-options"><label>{uiText('附加自动检查')}<select aria-label={uiText('附加自动检查')} disabled={disabled} value={validation} onChange={e=>{setValidation(e.target.value);setValidationValue('');setPreview(null);}}><option value="none">{uiText('使用基础检查')}</option><option value="contains">{uiText('包含指定内容')}</option><option value="length">{uiText('最大字符数')}</option><option value="json">{uiText('JSON 对象与字段')}</option></select></label>{validation!=='none'&&<label>{validation==='json'?uiText('必需顶层字段（逗号分隔，可留空）'):validation==='length'?uiText('最大字符数（含空白）'):uiText('必须包含的文本')}<input aria-label={uiText('检查要求')} value={validationValue} maxLength={1000} disabled={disabled} onChange={e=>{setValidationValue(e.target.value);setPreview(null);}}/></label>}</div><div className="super-options"><label>{uiText('任务 token 额度')}<input aria-label={uiText('任务 token 额度')} type="number" min={24000} max={10000000} step={1} value={tokenLimit} disabled={disabled} onChange={e=>{setTokenLimit(Number(e.target.value));setPreview(null);}}/></label><label>{uiText('任务调用额度')}<input aria-label={uiText('任务调用额度')} type="number" min={1} max={128} value={maxRequests} disabled={disabled} onChange={e=>{setMaxRequests(Number(e.target.value));setPreview(null);}}/></label></div><p className="orchestration-muted">{uiText('额度覆盖全部协作步骤和后续修复；调用前保留估算额度，实际用量可能超出估算。代码自动检查以最终代码树的登记测试证据为准；附加文字检查作用于交付报告。')}</p></details>
        <p className="super-limit-note">{uiText('最多 3 轮 · 30 分钟')}{kind==='code'?uiText(' · 在登记范围内执行'):''}</p></details>
        <button className="button primary super-preview-action" disabled={disabled||!modeAvailable||!objective.trim()||!validCriterion||kind==='code'&&!profile||collaborationMode==='consult'&&!consultation.trim()||collaborationMode==='parallel'&&kind==='text'&&(!branches.every(v=>v.trim())||branches[0].trim()===branches[1].trim())}>{uiText('预览任务范围')}</button>
      </form>
      {preview&&<section className="super-preview" aria-label={uiText('持续任务范围预览')}><div className="super-preview-heading"><span>{uiText('确认任务')}</span><button type="button" className="button" onClick={()=>setPreview(null)}>{uiText('返回编辑')}</button></div><h3>{kind==='code'?contract?.label??uiText('代码任务'):uiText('文字任务')} · {mode.label}</h3><p>{preview.seed.objective}</p><p>{mode.description}{uiText(' 最多 ')}{preview.seed.budget?.tokenLimit.toLocaleString(interfaceLanguage())??tokenLimit.toLocaleString(interfaceLanguage())} token、{preview.seed.budget?.maxRequests??maxRequests}{uiText(' 次调用；最多 ')}{preview.seed.maxCycles}{uiText(' 轮、')}{Math.round(preview.seed.elapsedMsLimit/60000)}{uiText(' 分钟。')}</p>
        {preview.seed.memoryMode&&<p>{uiText('按角色读取来源：')}{preview.memorySource?.title??uiText('本任务内容')}{uiText('。分工建议仅观察，不自动切换模式。')}</p>}
        {preview.seed.criteria&&<ul>{preview.seed.criteria.map(c=><li key={c.id}>{c.label}</li>)}</ul>}
        {kind==='code'?<p>{uiText('允许修改：')}{[...(contract?.contract?.main?.writeFiles??[]),...Object.values(contract?.contract?.workers??{}).flatMap(w=>w.writeFiles)].join('、')||uiText('以登记合同为准')}</p>:<p>{uiText('只处理你提供的文字和明确选择的会话参考；不读文件、不访问网页。')}</p>}
        {preview.similar.length>0&&<p>{uiText('已有同目标任务：')}{preview.similar.map(t=><button className="button" key={t.id} onClick={()=>choose(t.id)}>{t.title}</button>)}{uiText('。也可以明确创建独立任务。')}</p>}
        <button className="button primary" disabled={disabled||!modeAvailable} onClick={()=>void send({path:base+'/tasks',body:{requestId:crypto.randomUUID(),previewId:preview.id,hash:preview.hash}})}>{uiText('确认范围并开始')}</button>
        <details><summary>{uiText('完整合同')}</summary><pre>{JSON.stringify(preview.contract,null,2)}</pre></details>
      </section>}
      {!presentation&&<div className="super-task-list">{tasks.map(t=><button key={t.id} className="agent-center-card" onClick={()=>choose(t.id)}><span>{uiText(labels[t.state])} · {collaborationModes.find(m=>m.id===t.collaboration?.mode)?.label??(t.kind==='code'?uiText('代码'):uiText('文字'))}</span><h3>{t.title}</h3><p>{t.stage}</p><small>{t.executions.length}/{t.maxCycles}{uiText(' 轮 · ')}{t.pending}{uiText(' 条待处理消息')}</small></button>)}</div>}
    </>:<article className="super-detail">
      {!presentation&&<button className="button" onClick={()=>setSelected(null)}>{uiText('返回持续任务')}</button>}
      <header className="super-task-heading"><div className="super-task-meta"><span className={'agent-center-state state-'+task.state}>{uiText(labels[task.state])}</span><span>{collaborationModes.find(m=>m.id===task.collaboration?.mode)?.label??(task.kind==='code'?uiText('代码任务'):uiText('文字任务'))}</span></div><h2>{task.title}</h2><p role="status">{task.stage}</p></header>
      {(task.notice||last?.error)&&<p className="agent-center-notice" role="status">{hints[task.notice??last?.error??'']??(task.notice==='SUPER_NO_PROGRESS'?uiText('连续修复没有带来新进展，已暂停，保留每轮结果。'):task.notice??uiText('原执行器需要处理，请打开详情查看回执。'))}</p>}
      {progressFirst&&taskProgress}
      {task.result&&<section className="agent-detail-result"><h3>{uiText('本轮结果')}</h3><p className="agent-result-text">{task.result}</p></section>}

      {(task.result||task.canAccept)&&<AcceptancePanel key={task.id} target={{kind:'super',id:task.id}} active={active} readOnly={disabled} refreshKey={task.updatedAt} onChanged={refreshTask} onUnsupported={unavailable} eager={task.canAccept} prominent={task.canAccept} completed={task.state==='accepted'}/>}
      {(task.canContinue||acceptanceUnavailable&&task.canAccept||task.canStop)&&<details className="super-followup" open={task.state==='waiting'}><summary>{task.canAccept?uiText('提出修改'):uiText('补充要求')}</summary><label>{uiText('告诉 Agent 需要调整什么')}<textarea aria-label={uiText('持续任务补充')} value={message} rows={3} maxLength={3000} disabled={disabled} onChange={e=>setMessage(e.target.value)} placeholder={uiText('补充要求会保留在当前任务中。')}/></label><div className="super-followup-actions">
        {task.canContinue&&<button className="button primary" disabled={disabled||!message.trim()} onClick={()=>action('message',{text:message.trim()})}>{uiText('发送补充并继续')}</button>}
        {acceptanceUnavailable&&task.canAccept&&last?.digest&&<button className="button primary" disabled={disabled||!message.trim()||message.length>2000} onClick={()=>action('accept',{reason:message.trim(),digest:last.digest})}>{task.collaboration?.mode==='dsh-development'?uiText('确认交付'):uiText('验收本轮结果')}</button>}
      </div></details>}
      {getAccessMode()==='local'&&['unknown','blocked'].includes(task.state)&&<button className="button" disabled={disabled} onClick={()=>action('reconcile')}>{uiText('核对并恢复原执行')}</button>}
      {!progressFirst&&taskProgress}
      {!!task.collaboration?.checks.length&&<details className="super-checks"><summary>{uiText('验证摘要 ')}<span>{task.collaboration.validation==='passed'?uiText('检查通过'):task.collaboration.validation==='failed'?uiText('需修改'):uiText('证据不足')}</span></summary><section aria-label={uiText('产物验收检查')}><ul>{task.collaboration.checks.map((c,i)=><li key={c.id+':'+i}><strong>{c.status==='passed'?uiText('通过'):c.status==='failed'?uiText('未通过'):uiText('待核对')} · {c.label}</strong><small>{c.source==='host'?uiText('宿主自动检查'):uiText('独立 Agent 判断')}</small><p>{c.evidence}</p></li>)}</ul></section></details>}
      <details className="super-records"><summary>{uiText('任务详情与记录')}</summary>
        <details><summary>{uiText('完整任务目标')}</summary><p className="agent-result-text">{task.executions[0]?.objective??task.title}</p></details>
        <details><summary>{uiText('用量与预算')}</summary><div className="agent-cost-summary"><div><span>{uiText('执行轮次')}</span><strong>{task.executions.length} / {task.maxCycles}</strong></div><div><span>{uiText('已记录用量')}{!task.usage.complete?uiText('（不完整）'):''}</span><strong>{task.usage.observedTokens.toLocaleString(interfaceLanguage())} token</strong></div><div><span>{uiText('任务运行时间')}</span><strong>{Math.round((task.usage.wallMs??0)/1000)}{uiText(' 秒')}</strong></div></div><TokenBreakdown value={task.usage.tokenBreakdown}/>
        {task.collaboration&&<div className="super-budget"><label>{uiText('任务额度占用')}<progress max={task.collaboration.budget.tokenLimit} value={Math.min(task.collaboration.budget.chargedTokens,task.collaboration.budget.tokenLimit)}/></label><small>{task.collaboration.budget.chargedTokens.toLocaleString(interfaceLanguage())} / {task.collaboration.budget.tokenLimit.toLocaleString(interfaceLanguage())}{uiText(' token · 已含 ')}{task.collaboration.budget.heldTokens.toLocaleString(interfaceLanguage())}{uiText(' 待结算预留 · 调用占用 ')}{task.collaboration.budget.requests} / {task.collaboration.budget.maxRequests}</small></div>}<p className="orchestration-muted">{uiText('token 不是账单费用；缺失用量不记作零费用。')}</p>{getAccessMode()==='local'&&!task.usage.complete&&['review','accepted'].includes(task.state)&&<button className="button" disabled={disabled} onClick={()=>action('reconcile')}>{uiText('核对用量')}</button>}</details>
        {task.memory&&<SuperMemoryPanel key={task.id} taskId={task.id} receipts={task.memory}/>}
        <details><summary>{uiText('各轮执行记录（')}{task.executions.length}）</summary>{task.executions.map(e=><div className="super-execution" key={e.key}><span>{uiText('第 ')}{e.cycle}{uiText(' 轮 · ')}{participantLabels[e.state]??e.state}</span>{e.nativeId&&!e.collaboration&&<button className="button" onClick={()=>onOpenNative(e.kind,e.nativeId!)}>{e.kind==='code'?uiText('查看进度、修改与验收证据'):uiText('查看 Agent 进度和结果')}</button>}{e.collaboration?.participants.filter(p=>p.nativeId).map(p=><button className="button" key={p.key} onClick={()=>onOpenNative(p.kind,p.nativeId!)}>{p.label}</button>)}</div>)}</details>
        {task.messages.length>0&&<details><summary>{uiText('已收到的补充与参考（')}{task.messages.length}）</summary><ol>{task.messages.map(m=><li key={m.id}><small>{m.contextOnly?uiText('参考材料'):uiText('用户补充')}</small><p>{m.text}</p></li>)}</ol></details>}
        {task.canStop&&<details onToggle={e=>{if(e.currentTarget.open)void loadShareTargets();}}><summary>{uiText('把参考发给另一个任务')}</summary><p>{uiText('只传参考，不扩大对方权限，也不会单独唤醒模型。')}</p><label>{uiText('参考内容')}<textarea aria-label={uiText('任务间参考内容')} value={message} maxLength={2000} disabled={disabled} onChange={e=>setMessage(e.target.value)}/></label><select aria-label={uiText('参考接收任务')} value={shareTarget} onChange={e=>setShareTarget(e.target.value)}><option value="">{uiText('选择进行中的任务')}</option>{tasks.filter(t=>t.id!==task.id&&t.canStop).map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select><button className="button" disabled={disabled||!shareTarget||!message.trim()||message.length>2000} onClick={()=>action('share',{targetId:shareTarget,text:message.trim()})}>{uiText('发送参考')}</button></details>}
        <details><summary>{uiText('任务记录')}</summary><ol>{task.events.map((e,i)=><li key={i}>{new Date(e.at).toLocaleTimeString(interfaceLanguage())} · {e.type==='execution'||e.type==='started'||e.type==='message'||e.type==='recovery'||e.type==='accepted'||e.type==='reconciled'||e.type==='shared'?e.text:e.type}</li>)}</ol></details>
        {task.canStop&&<div className="super-stop"><p>{uiText('停止后保留已有结果与记录。')}</p><button className="button" disabled={disabled} onClick={()=>action('stop',{reason:message.trim().slice(0,2000)||'用户停止持续任务'})}>{task.cancelPending?uiText('正在停止…'):uiText('停止任务')}</button></div>}
      </details>
    </article>}
  </section>;
}
