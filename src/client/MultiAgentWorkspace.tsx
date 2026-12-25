import {interfaceLanguage, uiText} from './language';
import {createPortal} from 'react-dom';
import {useDirectoryHost} from './WorkspaceNavigation';
import {AgentFilePicker,type AgentFileChoice} from './AgentFilePicker';
import {lazy,Suspense,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {AgentTask,AgentTaskCapabilities,LeadMode,ExpertPolicy,AgentTaskAction,AgentTaskEvidence,AgentTaskListItem} from '../shared/agent-task';
import {agentTaskId} from '../shared/agent-task';
import type {AgentTaskTarget} from '../shared/agent-task-center';
import type {CodeProductPreview} from '../shared/code-product';
import type {AcceptanceView} from '../shared/acceptance';
import {apiGet,apiPost,ApiResponseError,errorText,getAccessMode} from './api';
import {computerStorageKey} from './computer-scope';
import {useAgentDraft,readAgentDraft,writeAgentDraft,discardAgentDraft,otherAgentDrafts} from './agent-task-drafts';
import {resolveTextExecutionContract,type TextExecutionContract} from '../shared/text-execution-contract';
import {resultContractSchema,type ResultContract} from '../shared/result-contract';
import {planFieldPath} from '../shared/gpt-plan-schema';
import {AgentFileChanges} from './AgentFileChanges';
import {AgentSessionsPanel} from './AgentSessionsPanel';
import {AgentTaskDecisionPanel} from './AgentTaskDecisionPanel';
import {AgentEvidenceTrace} from './AgentEvidenceTrace';
import {AgentEvidenceSummary} from './AgentEvidenceSummary';
import {AgentTaskArtifacts} from './AgentTaskArtifacts';
import {AgentTaskFeed} from './AgentTaskFeed';
import {BackButton} from './BackButton';
import {AcceptancePanel} from './AcceptancePanel';
import {MultiAgentTutorial,MultiAgentTutorialScene,multiAgentTutorialSteps} from './MultiAgentTutorial';
const GptPlanWorkspace=lazy(()=>import('./GptPlanWorkspace').then(m=>({default:m.GptPlanWorkspace})));
import {AgentTaskCenter} from './AgentTaskCenter';
const CodeProductWorkspace=lazy(()=>import('./CodeProductWorkspace').then(m=>({default:m.CodeProductWorkspace})));
const SmartTaskWorkspace=lazy(()=>import('./SmartTaskWorkspace').then(m=>({default:m.SmartTaskWorkspace})));
const OrchestrationWorkspace=lazy(()=>import('./OrchestrationWorkspace').then(m=>({default:m.OrchestrationWorkspace})));
import {SuperagentWorkspace} from './SuperagentWorkspace';
import './agent-task-center.css';
import './multi-agent-workspace.css';

const base='/api/agent-tasks',labels={created:'等待开始',running:'正在处理',awaiting:'等待处理',submitted:'待你验收',accepted:'已验收',failed:'未完成',cancelled:'已停止',unknown:'结果待核对'};
const revisionErrors:Record<string,string>={CODE_REVISION_STALE:'任务结果或验收版本已变化，请刷新后核对修改意见。',CODE_REVISION_PROFILE_CHANGED:'项目登记范围已变化，未启动修改。请先核对当前项目范围。',CODE_REVISION_BASELINE_CONFLICT:'当前项目中有与上次产物冲突的改动，未启动修改。需要先处理文件冲突。',CODE_REVISION_BASELINE_CHANGED:'项目基线刚刚变化，未启动修改。请刷新后重新提交。',CODE_REVISION_CONTEXT_LIMIT:'上一轮产物超过本轮可携带的范围，未启动修改。请先整理任务范围。',CODE_REVISION_NOT_READY:'原任务还有未核对的执行或证据，暂不能开始修改。',CODE_REVISION_EXECUTION_UNCONFIRMED:'后续任务的执行回执待核对，请核对原操作。',DSH_DECISION_UNAVAILABLE:'DeepSeek 安排暂不可用，未启动新的修改。'};
type Intent={path:string;body:Record<string,unknown>};
type ComposerDraft={files?:AgentFileChoice[];objective:string;mode:LeadMode;expert:ExpertPolicy;profile:string;verify:boolean;format:'text'|'json';rules:string};
const blankComposer:ComposerDraft={objective:'',mode:'auto',expert:'none',profile:'',verify:false,format:'text',rules:''};
const key=(name:string)=>computerStorageKey('butler:unified-agent:'+name);
const taskLeadLabel=(task:AgentTask)=>task.decisionPolicy==='dsh-v1'?(task.kind==='code'?'DeepSeek 安排 · Codex 执行':'DeepSeek 安排'):task.historical?(task.leadAgent==='codex'?'历史执行 · Codex':'历史执行 · DeepSeek'):(task.leadAgent==='codex'?'Deep · Codex Lead':'Fast · DeepSeek Lead');
function loadIntent():Intent|null{try{const value=JSON.parse(localStorage.getItem(key('pending'))??'null');return value&&typeof value.path==='string'&&/^\/api\/agent-tasks(?:\/(?:text|code|plan|super|legacy):[A-Za-z0-9_.:-]+\/(?:actions|followups))?$/.test(value.path)&&typeof value.body?.requestId==='string'?value:null;}catch{return null;}}
function initialId(initial?:AgentTaskTarget){if(initial)return agentTaskId(initial);const p=new URLSearchParams(typeof window==='undefined'?'':window.location.search);return p.has('agentTaskKind')&&p.has('agentTaskId')?p.get('agentTaskKind')+':'+p.get('agentTaskId'):null;}
function availableCodeScopes(caps:AgentTaskCapabilities|null){
 const profiles=caps?.profiles??[],projects=profiles.filter(p=>p.project===true);
 return caps?.dispatchReviewVersion===1?[...projects,...profiles.filter(p=>!p.project&&p.workerCount>0)]:projects;
}

export function MultiAgentWorkspace({active,initialTask}:{active:boolean;initialTask?:AgentTaskTarget}){
 const directoryHost=useDirectoryHost(active);
 const [evidence,setEvidence]=useState<AgentTaskEvidence|null>(null);
 const [events,setEvents]=useState<{id:string;at:number;message:string}[]>([]),[recovery,setRecovery]=useState(false),[nativeRun,setNativeRun]=useState<string|null>(null);
 const [stale,setStale]=useState(true);
 const [acceptance,setAcceptance]=useState<AcceptanceView|null>(null),[acceptanceUnsupported,setAcceptanceUnsupported]=useState(false),[editingChanges,setEditingChanges]=useState(false),[executionOpen,setExecutionOpen]=useState<boolean|null>(null);
 const [acceptanceWriting,setAcceptanceWriting]=useState(false),[planWriting,setPlanWriting]=useState(false);
 const acceptanceUnavailable=useCallback(()=>setAcceptanceUnsupported(true),[]);
 const acceptanceLoaded=useCallback((view:AcceptanceView|null)=>{setAcceptance(view);if(view)setAcceptanceUnsupported(false);},[]);
 const [caps,setCaps]=useState<AgentTaskCapabilities|null>(null),[tasks,setTasks]=useState<(AgentTask|AgentTaskListItem)[]>([]),[task,setTask]=useState<AgentTask|null>(null),[contract,setContract]=useState<CodeProductPreview|null>(null);
 const [selected,setSelected]=useState<string|null>(()=>initialId(initialTask)),[screen,setScreen]=useState<'list'|'new'|'detail'>(()=>initialId(initialTask)?'detail':new URLSearchParams(typeof window==='undefined'?'':window.location.search).has('planConnect')?'new':'list');
 const [kind,setKind]=useState<'text'|'code'|'plan'>(new URLSearchParams(typeof window==='undefined'?'':window.location.search).has('planConnect')?'plan':'text');
 useState(()=>{try{const legacy=localStorage.getItem(key('draft'));if(!localStorage.getItem(key('draft-migrated'))){if(legacy&&!readAgentDraft('composer:text'))writeAgentDraft('composer:text',{...blankComposer,objective:legacy});localStorage.setItem(key('draft-migrated'),'1');}}catch{}return true;});
 const composer=useAgentDraft<ComposerDraft>('composer:'+(kind==='plan'?'text':kind),blankComposer);
 const {mode,expert,profile,objective,verify}=composer.value;
 const setObjective=(objective:string)=>composer.set(v=>({...v,objective}));
 const setMode=(mode:LeadMode)=>composer.set(v=>({...v,mode,expert:mode==='fast'&&v.verify?'codex':'none',verify:mode==='deep'?false:v.verify}));
 const setExpert=(expert:ExpertPolicy)=>composer.set(v=>({...v,expert}));
 const setProfile=(value:string|((previous:string)=>string))=>composer.set(v=>({...v,profile:typeof value==='function'?value(v.profile):value}));
 const setVerify=(verify:boolean)=>composer.set(v=>({...v,verify,expert:v.mode==='fast'&&verify?'codex':v.expert}));
 const reviewScope='review:'+(task?.id??selected??'none')+':'+(task?.digest??'pending');
 const reviewDraft=useAgentDraft(reviewScope,''),reason=reviewDraft.value,setReason=reviewDraft.set;
 const previousReviews=task?otherAgentDrafts('review:'+task.id+':',reviewScope):[];
 const continuationDraft=useAgentDraft('continuation:'+(task?.id??selected??'none')+':'+(task?.digest??'pending'),'');
 const [continuationPreview,setContinuationPreview]=useState<{taskId:string;digest:string;revision:number;supplement:string}|null>(null);
 const [filter,setFilter]=useState<'attention'|'running'|'done'>('attention'),[error,setError]=useState(''),[warnings,setWarnings]=useState<string[]>([]),[busy,setBusy]=useState(false),[online,setOnline]=useState(typeof navigator==='undefined'||navigator.onLine!==false),[reload,setReload]=useState(0),[unsupported,setUnsupported]=useState(false),[pending,setPending]=useState<Intent|null>(loadIntent);
 const workspace=useRef<HTMLElement>(null),[tutorialStep,setTutorialStep]=useState<number|null>(null);
 const scrollBeforeTutorial=useRef<{element:HTMLElement;top:number;left:number}[]>([]);
 const tutorial=tutorialStep!==null,moment=tutorial?multiAgentTutorialSteps[tutorialStep]:null;
 const tutorialLocal=caps?.local??getAccessMode()==='local';
 const managed=caps?.dispatchReviewVersion===1;
 const projects=availableCodeScopes(caps);
 const projectSelected=projects.some(p=>p.id===profile);
 const decisionKinds=caps?.decisionPolicy==='dsh-v1'?caps.decisionKinds??[]:[];
 const dshAvailable=kind!=='plan'&&decisionKinds.includes(kind);
 const dshDecision=dshAvailable&&(managed||!caps?.local||mode==='auto');
 const dshUnavailable=caps?.decisionPolicy==='dsh-v1'&&!dshAvailable&&(managed||!caps.local||mode==='auto');
 const arrangement=managed?'DSH 根据任务选择执行者，交付前复核结果。最终由你验收。':decisionKinds.length?(decisionKinds.includes('text')&&decisionKinds.includes('code')?'文字和代码任务默认由 DeepSeek 安排，最终由你验收。':`${decisionKinds.includes('text')?'文字':'代码'}任务默认由 DeepSeek 安排，最终由你验收。`):caps?.decisionPolicy==='dsh-v1'?'DeepSeek 安排暂不可用；可在主机上明确选择执行方式。':'一个任务只有一位负责人。简单文字使用 Fast，代码与复杂任务使用 Deep；最终由你验收。';
 const displayScreen=moment?.screen??screen;
 const closeTutorial=useCallback(()=>setTutorialStep(null),[]);
 const startTutorial=()=>{scrollBeforeTutorial.current=[];for(let node=workspace.current;node;node=node.parentElement)scrollBeforeTutorial.current.push({element:node,top:node.scrollTop,left:node.scrollLeft});setTutorialStep(0);};
 useLayoutEffect(()=>{if(tutorialStep===null){for(const p of scrollBeforeTutorial.current)if(p.element.isConnected){p.element.scrollTop=p.top;p.element.scrollLeft=p.left;}scrollBeforeTutorial.current=[];}},[tutorialStep]);
 useEffect(()=>{if(!active)closeTutorial();},[active,closeTutorial]);
 const lock=useRef(false),refresh=useCallback(()=>setReload(v=>v+1),[]);
 const select=useCallback((id:string|null)=>{setSelected(id);setScreen(id?'detail':'list');setTask(null);setContract(null);setEvidence(null);setEvents([]);setRecovery(false);setNativeRun(null);setContinuationPreview(null);setAcceptance(null);setAcceptanceUnsupported(false);setEditingChanges(false);setExecutionOpen(null);const url=new URL(location.href);url.searchParams.delete('agentTaskKind');url.searchParams.delete('agentTaskId');if(id){const at=id.indexOf(':');url.searchParams.set('agentTaskKind',id.slice(0,at));url.searchParams.set('agentTaskId',id.slice(at+1));}history.replaceState(history.state,'',url);refresh();},[refresh]);
 useEffect(()=>{if(initialTask)select(agentTaskId(initialTask));},[initialTask,select]);

 useEffect(()=>{const change=()=>{setOnline(navigator.onLine!==false);refresh();};const pop=()=>select(initialId());window.addEventListener('online',change);window.addEventListener('offline',change);window.addEventListener('popstate',pop);return()=>{window.removeEventListener('online',change);window.removeEventListener('offline',change);window.removeEventListener('popstate',pop);};},[refresh,select]);
 useEffect(()=>{
  if(!active||!online)return;let disposed=false,reading=false,timer:ReturnType<typeof setTimeout>|undefined;const abort=new AbortController();
  let capabilities:AgentTaskCapabilities|null=null;
  const read=async()=>{
   if(document.hidden||reading)return;reading=true;let running=false;
   const readCapabilities=async()=>{
    if(capabilities)return capabilities;
    try{const c=await apiGet<AgentTaskCapabilities>(base+'/capabilities',abort.signal);if(disposed)return null;
     if(c.version!==1){setUnsupported(true);return null;}
     capabilities=c;setCaps(c);setUnsupported(false);const projects=availableCodeScopes(c);setProfile(old=>projects.some(p=>p.id===old)?old:projects[0]?.id??'');return c;
    }catch(e){if(!disposed&&e instanceof ApiResponseError&&e.status===404)setUnsupported(true);throw e;}
   };
   const capabilityRead=readCapabilities();
   const contentRead=(async()=>{
    if(selected){const d=await apiGet<{task:AgentTask;contract:CodeProductPreview|null;evidence:AgentTaskEvidence;events?:typeof events}>(base+'/'+selected,abort.signal);if(disposed)return;
     setTask(d.task);setContract(d.contract);setEvidence(d.evidence);setEvents(d.events??[]);running=d.task.status==='running';
    }else{const c=await capabilityRead;if(!c||disposed)return;
     const list=await apiGet<{tasks:(AgentTask|AgentTaskListItem)[];warnings:string[]}>(base+(c.listProjection==='summary-v1'?'?summary=true':''),abort.signal);if(disposed)return;
     setTasks(list.tasks);setWarnings(list.warnings);running=list.tasks.some(t=>t.status==='running');
    }
   })();
   const results=await Promise.allSettled([capabilityRead,contentRead]);
   if(!disposed){const failed=results.find(r=>r.status==='rejected');setStale(!!failed);setError(failed?.status==='rejected'?errorText(failed.reason):'');timer=setTimeout(()=>void read(),running?5000:15000);}
   reading=false;
  };
  const visible=()=>{clearTimeout(timer);if(!document.hidden)refresh();};document.addEventListener('visibilitychange',visible);void read();return()=>{disposed=true;abort.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
 },[active,online,selected,reload,refresh]);
 const remember=(value:Intent|null)=>{setPending(value);try{if(value)localStorage.setItem(key('pending'),JSON.stringify(value));else localStorage.removeItem(key('pending'));}catch{}};
 const send=async(intent:Intent)=>{
  if(tutorial||lock.current||!online)return;lock.current=true;setBusy(true);setError('');remember(intent);
  try{const next=await apiPost<AgentTask>(intent.path,intent.body,30000);remember(null);
   if(intent.path===base){const createdKind=String(intent.body.kind);writeAgentDraft('last-composer:'+createdKind,{...blankComposer,...(Array.isArray(intent.body.fileIds)?{files:intent.body.fileIds.map((id:string,i:number)=>({id,name:next.sharedFiles?.[i]?.name??id}))}:{}),objective:String(intent.body.objective),mode:intent.body.leadMode,expert:intent.body.expertPolicy??'none',verify:!!intent.body.requiresVerification,profile:intent.body.profileId??'',...('outputContract' in intent.body?{format:'json',rules:JSON.stringify(intent.body.outputContract,null,2)}:{})});discardAgentDraft('composer:'+createdKind);if(createdKind===kind)composer.discard();}
   if(['request_changes','revise'].includes(String(intent.body.action))){const id=intent.path.slice(base.length+1).replace(/\/actions$/,'');discardAgentDraft('review:'+id+':'+intent.body.digest);if(reviewScope==='review:'+id+':'+intent.body.digest)reviewDraft.discard();}
   if(intent.path.endsWith('/followups')){const id=intent.path.slice(base.length+1).replace(/\/followups$/,'');discardAgentDraft('continuation:'+id+':'+intent.body.digest);continuationDraft.discard();}
   select(next.id);setTask(next);}
  catch(e){if(e instanceof ApiResponseError&&e.status>=400&&e.status<500&&e.status!==408)remember(null);setError(intent.body.action==='revise'&&e instanceof ApiResponseError&&e.code&&revisionErrors[e.code]||errorText(e));}
  finally{lock.current=false;setBusy(false);}
 };
 let contractPreview:TextExecutionContract|null=null,contractError='';
 if(kind==='text'&&caps?.textExecutionContractVersion===1&&caps.textExecutors){try{contractPreview=resolveTextExecutionContract({leadMode:!managed&&caps.local?mode:'auto',expertPolicy:!managed&&caps.local?expert:'none',requiresVerification:verify},caps.textExecutors);}catch(e){contractError=errorText(e);}}
 const verificationUnsupported=kind==='text'&&verify&&caps?.textExecutionContractVersion!==1;
 const disabled=busy||!!pending||!online||!caps||stale;
 const nativeActionsDisabled=disabled||acceptanceWriting||planWriting;
 const act=(action:AgentTaskAction,feedbackRevision?:number)=>task&&!nativeActionsDisabled&&void send({path:base+'/'+task.id+'/actions',body:{requestId:crypto.randomUUID(),action,...(action==='accept'?{reason:'已核对当前交付结果，符合预期。'}:action==='revise'&&feedbackRevision!==undefined?{feedbackRevision}:['request_changes','revise'].includes(action)&&reason.trim()?{reason:reason.trim()}:{}),...(['accept','request_changes','revise'].includes(action)?{digest:task.digest,expectedRevision:task.acceptance?.revision??0}:{})}});
 const finalAccept=!!task?.actions.includes('accept')&&(acceptanceUnsupported||!!acceptance&&!acceptance.automatic);
 const finalAcceptReady=acceptanceUnsupported||!!acceptance&&(acceptance.checks.length===0||acceptance.complete);
 const showExecution=executionOpen??task?.status==='running';
 const changesCurrent=task?.acceptance?.decision==='request_changes'&&!!task.digest&&task.acceptance.digest===task.digest;
 const canRevise=caps?.revisionPolicy==='code-project-v1'&&!!task?.actions.includes('revise');
 const savedFeedback=task?.acceptanceFeedback?.at(-1)??(task?.acceptance?.decision==='request_changes'?{revision:task.acceptance.revision,reason:task.acceptance.reason,digest:task.acceptance.digest,revisionTaskId:undefined}:null);
 const changeAction=canRevise||!!task?.actions.includes('request_changes');
 const createTask=()=>{
  if(composer.value.files?.length&&(!managed||!caps?.taskFilesVersion)){setError('当前主机不支持该草稿的共享文件。');return;}
  if(disabled||dshUnavailable||contractError||verificationUnsupported||!objective.trim()||kind==='code'&&!projectSelected)return;
  let outputContract:ResultContract|undefined;
  if(kind==='text'&&composer.value.format==='json'){
   if(caps?.textExecutionContractVersion!==1){setError('当前主机尚不支持交付格式合同，请更新主机。');return;}
   let raw:unknown={version:1,format:'json'};
   if(composer.value.rules.trim()){try{raw=JSON.parse(composer.value.rules);}catch{setError('字段与计算检查 JSON 语法错误；原草稿已保留。');return;}}
   const checked=resultContractSchema.safeParse(raw);if(!checked.success){setError(checked.error.issues.map(issue=>`${planFieldPath(issue.path)}：${issue.message}`).join('\n'));return;}outputContract=checked.data;
  }
  void send({path:base,body:{requestId:crypto.randomUUID(),kind,objective:objective.trim(),...(composer.value.files?.length?{fileIds:composer.value.files.map(f=>f.id)}:{}),leadMode:!managed&&caps?.local?mode:'auto',...(dshDecision?{decisionPolicy:'dsh-v1',...(managed?{dispatchReviewVersion:1}:{})}:{expertPolicy:caps?.local?expert:'none'}),requiresVerification:kind==='text'&&verify,...(kind==='code'?{profileId:profile}:{}),...(outputContract?{outputContract}:{})}});
 };
 const group=(task:AgentTask|AgentTaskListItem)=>task.archived?'done':task.status==='running'?'running':['accepted','cancelled'].includes(task.status)?'done':'attention';
 const tutorialEntry=<button type="button" className="button agent-tutorial-entry" aria-label={uiText('打开 Multi Agent 教程')} onClick={startTutorial}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v14" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/></svg>{uiText('教程')}</button>;
 const tutorialOverlay=tutorial&&<MultiAgentTutorial step={tutorialStep} workspace={workspace} local={tutorialLocal} managed={managed} legacy={unsupported} decisionPolicy={caps?.decisionPolicy} decisionKinds={decisionKinds} onStep={setTutorialStep} onClose={closeTutorial}/>;
 if(unsupported)return <section ref={workspace} className="agent-tutorial-legacy"><header className="agent-tutorial-legacy-heading"><p role="status">{uiText('这台电脑尚未提供统一任务 API，显示原有任务记录。')}</p>{tutorialEntry}</header><AgentTaskCenter active={active} initialTask={initialTask}/>{tutorialOverlay}</section>;
 return <section ref={workspace} className={`agent-task-center unified-agent-workspace${displayScreen==='list'?' is-feed':''}`} aria-label={uiText('统一 Multi Agent 任务')}>
  {directoryHost&&!tutorial&&createPortal(<div className="desk-items" aria-label={uiText('任务目录')}>
   <button type="button" className="button task-create" disabled={disabled} onClick={()=>{select(null);setScreen('new');}}>{uiText('＋ 新建任务')}</button>
   <label className="desk-filter">{uiText('任务状态')}<select value={filter} onChange={event=>setFilter(event.target.value as typeof filter)}><option value="attention">{uiText('待我处理')}</option><option value="running">{uiText('进行中')}</option><option value="done">{uiText('已结束')}</option></select></label>
   {tasks.filter(t=>group(t)===filter).map(t=><button type="button" key={t.id} aria-current={selected===t.id?'true':undefined} onClick={()=>select(t.id)}>{t.objective}<small>{uiText(labels[t.status])}</small></button>)}
  </div>,directoryHost)}
  <header className="agent-center-heading"><div className="page-heading-leading">{displayScreen!=='list'&&<BackButton onClick={()=>select(null)}>{uiText('返回任务列表')}</BackButton>}<h2>{displayScreen==='list'?uiText('任务工作台'):displayScreen==='new'?uiText('新建任务'):displayScreen==='example'?uiText('教程示例'):uiText('任务详情')}</h2><p role="status">{!online?uiText('设备已离线，显示已读取的记录'):caps&&stale?uiText('暂未连通主机，显示上次读取的记录'):caps?uiText('主机已连接'):uiText('正在连接主机')}</p></div><div className="agent-center-heading-actions">{tutorialEntry}{displayScreen==='list'&&<button data-agent-tour="new" className="button primary" disabled={disabled} onClick={()=>setScreen('new')}>{uiText('新任务')}</button>}<button className="button" disabled={busy||!online} onClick={refresh}>{uiText('刷新')}</button></div></header>
  {/* Keep nested editors mounted so their unsaved plans and acceptance notes survive the tour. */}
  <div className="unified-agent-live" hidden={tutorial}>
  {error&&<p role="alert">{uiText(error)}</p>}{warnings.map(w=><p role="status" key={w}>{w}</p>)}
  {pending&&<div className="agent-center-notice"><p>{busy?uiText('正在提交操作，请等待回执。'):uiText('上次操作的回执待核对，系统不会自动重复提交。')}</p>{!busy&&caps?.local?<button className="button" disabled={busy||!online} onClick={()=>void send(pending)}>{uiText('核对原操作')}</button>:!busy&&<p>{uiText('请在主机上核对；手机仍可查看已有任务。')}</p>}</div>}
  {screen==='list'&&<><p className="agent-feed-intro">{arrangement}</p><div className="agent-center-filters" role="group" aria-label={uiText('筛选协作任务')}>{([['attention','待我处理'],['running','进行中'],['done','已结束']] as const).map(([id,label])=><button className="button" key={id} aria-pressed={filter===id} onClick={()=>setFilter(id)}>{uiText(label)}<span>{tasks.filter(t=>group(t)===id).length}</span></button>)}</div><AgentTaskFeed tasks={tasks.filter(t=>group(t)===filter)} onOpen={select} active={active&&!tutorial} readPreviews={online&&!stale&&caps?.cardPreview==='saved-v1'}/></>}
  <Suspense fallback={<p role="status">{uiText('正在打开任务…')}</p>}>
  {screen==='new'&&<><div className="agent-center-types" role="group" aria-label={uiText('新建任务方式')}>{([['text','文字任务'],['code','代码任务'],['plan','GPT 计划']] as const).map(([value,label])=><button className="button" key={value} aria-pressed={kind===value} disabled={busy} onClick={()=>{if(value==='code'&&!readAgentDraft<ComposerDraft>('composer:code'))writeAgentDraft('composer:code',{...blankComposer,profile:projects[0]?.id??''});setKind(value);}}>{uiText(label)}</button>)}</div>
   {kind==='plan'?<GptPlanWorkspace active={active} presentation="create" readOnly={disabled} onCreated={id=>select('plan:'+id)} onChanged={refresh}/>:<form className="unified-agent-composer" onSubmit={e=>{e.preventDefault();createTask();}}>
    <div className="unified-agent-draft-actions"><button type="button" className="button" disabled={disabled} onClick={()=>{composer.discard();if(kind==='code')composer.set({...blankComposer,profile:projects[0]?.id??''});}}>{uiText('新建空白任务')}</button><button type="button" className="button" disabled={disabled||!readAgentDraft<ComposerDraft>('last-composer:'+kind)} onClick={()=>{const saved=readAgentDraft<ComposerDraft>('last-composer:'+kind);if(saved)composer.set(saved.value);}}>{uiText('复用上次任务')}</button></div>
    {composer.updatedAt&&<p role="status">{uiText('已恢复本机')}{kind==='code'?uiText('代码'):uiText('文字')}{uiText('草稿 · ')}{new Date(composer.updatedAt).toLocaleString(interfaceLanguage())}</p>}
    <p className="unified-agent-draft-note">{uiText('复用继承目标、')}{managed?uiText('核查选项'):uiText('负责人、专家与核查选项')}{kind==='code'?uiText('及已登记项目'):''}{uiText('；创建后仍需明确开始。')}</p>
    {caps&&(!managed||!caps.taskFilesVersion)&&!!composer.value.files?.length&&<p>{uiText('当前主机不支持草稿中的共享文件。')}<button type="button" disabled={disabled} onClick={()=>composer.set(v=>({...v,files:[]}))}>{uiText('移除草稿中的共享文件')}</button></p>}
    {managed&&caps?.taskFilesVersion===1&&<AgentFilePicker selected={composer.value.files??[]} onChange={files=>composer.set(v=>({...v,files}))} disabled={disabled}/>}
    <label>{uiText('你想完成什么？')}<textarea aria-label={uiText('任务目标')} rows={5} value={objective} maxLength={12000} onChange={e=>setObjective(e.target.value)} disabled={disabled}/></label>
    {kind==='code'&&<label>{managed?uiText('执行范围'):uiText('已登记项目')}<select aria-label={managed?uiText('执行范围'):uiText('已登记项目')} value={profile} onChange={e=>{setProfile(e.target.value);setExpert('none');}} disabled={disabled||!projects.length}>{managed?['已登记项目','已登记分工合同'].map((label,index)=>{
      const scopes=projects.filter(p=>Boolean(p.project)===(index===0));
      return scopes.length>0&&<optgroup key={label} label={uiText(label)}>{scopes.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>;
     }):projects.map(p=><option value={p.id} key={p.id}>{p.label}</option>)}</select></label>}
    {kind==='code'&&caps&&!projects.length&&<p role="status">{uiText('尚未登记开发项目，请先在这台电脑登记项目。')}</p>}
    {!managed&&caps?.local&&<div className="unified-agent-options"><label>{uiText('负责人模式')}<select aria-label={uiText('Lead 模式')} value={mode} onChange={e=>setMode(e.target.value as LeadMode)} disabled={disabled}><option value="auto">{dshAvailable?uiText('DeepSeek 安排'):caps.decisionPolicy==='dsh-v1'?uiText('DeepSeek 安排（暂不可用）'):uiText('自动选择')}</option>{kind==='text'&&caps.leadModes.includes('fast')&&<option value="fast">Fast · DeepSeek</option>}{caps.leadModes.includes('deep')&&<option value="deep">Deep · Codex</option>}</select></label>{!dshDecision&&!dshUnavailable&&<label>{uiText('专家协作')}<select aria-label={uiText('专家协作')} value={expert} onChange={e=>setExpert(e.target.value as ExpertPolicy)} disabled={disabled||kind==='text'&&verify}><option value="none">{uiText('无专家')}</option>{kind==='code'?(caps.profiles.find(p=>p.id===profile)?.workerCount??0)>0?<option value={caps.profiles.find(p=>p.id===profile)?.workerProvider==='deepseek-code'?'deepseek':'codex'}>{uiText('使用合同登记的专家')}</option>:null:mode==='fast'?<option value="codex">{uiText('最多一位 Codex 专家')}</option>:null}</select></label>}</div>}
    {kind==='text'&&<><label><input type="checkbox" checked={verify} onChange={e=>setVerify(e.target.checked)} disabled={disabled||!managed&&mode==='deep'||caps?.textExecutionContractVersion!==1}/>{uiText('需要独立核查')}</label>
     {!managed&&mode==='deep'&&<p>{uiText('Deep 由单个 Codex 负责，当前未提供第二位独立审查者。')}</p>}
     {!managed&&mode==='fast'&&verify&&<p role="status">{uiText('已同步为 DeepSeek 负责、Codex 专家独立核查；创建后核查要求会保留。')}</p>}
     {caps&&caps.textExecutionContractVersion!==1&&<p role="status">{uiText('当前主机尚不支持持久化文字核查合同；请更新主机后使用独立核查。')}</p>}
     {!managed&&contractPreview&&<p aria-label={uiText('文字执行安排')}>{uiText('负责人：')}{contractPreview.leadAgent==='codex'?'Codex':'DeepSeek'} · {contractPreview.requiresVerification?uiText('独立核查：Codex'):contractPreview.expertPolicy==='codex'?uiText('可按需请 Codex 协助，未要求独立核查'):uiText('未安排独立专家核查')}</p>}
     {contractError&&<p role="alert">{uiText(contractError)}</p>}
    </>}
    {kind==='text'&&<><label>{uiText('交付格式')}<select aria-label={uiText('交付格式')} value={composer.value.format} disabled={disabled||caps?.textExecutionContractVersion!==1} onChange={e=>composer.set(v=>({...v,format:e.target.value as 'text'|'json'}))}><option value="text">{uiText('普通文本')}</option><option value="json">{uiText('仅 JSON')}</option></select></label>
     {composer.value.format==='json'&&<><p>{uiText('创建时冻结完整 JSON 格式要求；格式通过只表示可解析，其他内容仍需核对。')}</p><details><summary>{uiText('字段与计算检查（可选）')}</summary><p>{uiText('只检查明确填写的字段、类型、数值和有限算式；留空仅检查 JSON。金额计算使用已声明的小数位和四舍五入规则。金额字符串可显式声明 type 为 decimal-string，并用 decimalPlaces 指定小数位。')}</p><textarea aria-label={uiText('字段与计算检查 JSON')} rows={8} maxLength={12000} value={composer.value.rules} disabled={disabled} onChange={e=>composer.set(v=>({...v,rules:e.target.value}))}/><details><summary>{uiText('字段与计算检查示例')}</summary><pre>{JSON.stringify({version:1,format:'json',fields:{amount:{type:'number',decimalPlaces:2},fee:{type:'number',decimalPlaces:2},total:{type:'number',decimalPlaces:2}},allowExtraFields:false,equations:[{field:'total',operator:'sum',operands:['amount','fee'],decimalPlaces:2}]},null,2)}</pre></details></details></>}
    </>}
    {caps?.decisionPolicy==='dsh-v1'&&!dshAvailable&&<p role="status">{uiText('当前任务类型的 DeepSeek 安排暂不可用。')}{caps.local&&!managed?uiText('请明确选择执行方式，或在 DeepSeek 恢复后创建任务。'):uiText('请在主机上检查 DeepSeek，恢复后再创建任务。')}</p>}
    <p>{managed?(kind==='code'?uiText('DSH 根据目标和已登记的项目范围决定由一人执行还是分工协作。执行完成后，DSH 根据改动和测试复核交付。'):uiText('DSH 可自行作答或交给可用的执行者，所有答复都经过交付复核。勾选独立核查会另请 Codex 核查。')):kind==='code'?(dshDecision?uiText('DeepSeek 制定计划与验收要求，Codex 在已登记范围内执行。创建后先核对合同，再开始执行。'):uiText('代码由 Codex Lead 负责，范围与测试沿用已登记合同。创建后先核对合同，再开始执行。')):(dshDecision?uiText('DeepSeek 安排处理你提供的文字与材料，按需请 Codex 协助；独立核查要求会保留。创建后再开始执行。'):uiText('处理你提供的文字与材料，不自动读取本机文件或网页。创建后再开始执行。'))}</p><button className="button primary" disabled={disabled||dshUnavailable||!!contractError||verificationUnsupported||!objective.trim()||kind==='code'&&!projectSelected}>{uiText('创建任务')}</button>
   </form>}
  </>}
  {screen==='detail'&&task&&<><div className="unified-agent-summary"><span>{task.questions?.length?uiText('待你补充'):changesCurrent?uiText('待修改'):labels[task.status]}</span><strong>{taskLeadLabel(task)}</strong><p>{task.leadReason}</p></div><h3>{task.objective}</h3>{!!task.sharedFiles?.length&&<ul aria-label={uiText('本次任务共享的文件')}>{task.sharedFiles.map(f=><li key={f.id} title={f.sha256}>{f.id} · {f.name}（{f.size}{uiText(' 字节）')}</li>)}</ul>}
   {task.executionContract&&<p aria-label={uiText('已保存文字执行安排')}>{uiText('负责人：')}{task.executionContract.leadAgent==='codex'?'Codex':'DeepSeek'} · {task.executionContract.requiresVerification?uiText('独立核查：Codex'):uiText('未要求独立核查')}</p>}
   {task.execution?.message&&<p role="status">{task.execution.message}</p>}
   {task.execution?.pausePending&&<p role="status">{uiText('等待当前批次结束后暂停；执行槽仍被当前任务占用。')}</p>}
   {task.execution?.cancelPending&&<p role="status">{uiText('停止请求已提交，正在等待执行器确认。')}</p>}
   {task.revisionOf&&<p className="unified-agent-revision-context">{task.native.kind==='text'?uiText('这是基于原任务结果与补充信息创建的新一轮文字任务。'):uiText('这是按已保存修改意见发起的新一轮任务。')}<button className="button" onClick={()=>select(task.revisionOf!.taskId)}>{uiText('查看原任务与意见')}</button></p>}
   {task.continuation?.supplement&&<section aria-label={uiText('本轮补充来源')}><h4>{uiText('创建本轮时提交的补充')}</h4><p className="agent-result-text">{task.continuation.supplement}</p><p>{uiText('原任务的结果版本及意见记录保持可查。')}</p></section>}
   {task.revisionOf&&task.status==='created'&&<p role="status">{uiText('修改任务已建立，但尚未开始执行。可在下方开始执行；系统不会自动重复派发。')}</p>}
   {task.result&&<section aria-label={uiText('任务结果')}><h4>{uiText('结果')}</h4><div className="agent-result-text">{task.result}</div></section>}
   {task.native.kind==='plan'&&!task.archived&&caps?.local&&!['unknown','failed'].includes(task.status)&&<GptPlanWorkspace key={'plan-revision:'+task.id} active={active&&!tutorial} presentation="detail" revisionOnly taskId={task.native.id} refreshKey={reload} readOnly={disabled||acceptanceWriting} onWritingChange={setPlanWriting} onCreated={id=>select('plan:'+id)} onChanged={refresh}/>}
   {task.resultSource==='expert'&&<p>{uiText('已按复核决定原样交付专家正文。')}</p>}
   {task.expertDelivery&&<details><summary>{uiText('对照专家原始交付')}</summary><div className="agent-result-text">{task.expertDelivery.text}</div>{task.expertDelivery.truncated&&<p>{uiText('仅显示复核上下文内的前 12000 字符。')}</p>}</details>}
   {!!task.resultChecks?.length&&<section aria-label={uiText('交付内容检查')}><h4>{uiText('交付内容检查')}</h4><p>{task.resultChecks.some(c=>c.id.startsWith('expert-number:'))?uiText('专家与汇总存在数值分歧，请核对原材料。'):uiText('以下只检查你已明确指定的格式、字段和计算规则；不代表其他内容已核实。')}</p>{task.resultChecks.map(check=><p key={check.id}><strong>{check.status==='passed'?uiText('通过'):uiText('未通过')} · {check.label}</strong>：{check.message}</p>)}</section>}
   {!!task.questions?.length&&<section aria-label={uiText('等待补充的信息')}><h4>{uiText('待你补充')}</h4><ol>{task.questions.map(question=><li key={question.id}>{question.question}</li>)}</ol></section>}
   {task.native.kind==='text'&&task.digest&&task.result&&!task.archived&&<section className="unified-agent-continuation" aria-label={uiText('补充信息与下一轮')}>
    <h4>{uiText('补充信息与下一轮')}</h4>
    {task.continuation?.latestStatus==='accepted'&&task.continuation.latestTaskId&&<div role="status"><p>{uiText('最新后续版本已验收；本页原结果与原验收记录保持不变。')}</p><button className="button" onClick={()=>select(task.continuation!.latestTaskId!)}>{uiText('查看已验收的最新版本')}</button></div>}
    {task.continuation?.followupTaskId?<button className="button" onClick={()=>select(task.continuation!.followupTaskId!)}>{uiText('查看后续任务')}</button>:caps?.textContinuation&&task.continuation?.canContinue?<>
     <label>{uiText('补充信息')}<textarea aria-label={uiText('下一轮补充信息')} rows={4} maxLength={6000} value={continuationDraft.value} disabled={nativeActionsDisabled} onChange={e=>{continuationDraft.set(e.target.value);setContinuationPreview(null);}}/></label>
     {savedFeedback&&<button className="button" disabled={nativeActionsDisabled} onClick={()=>{continuationDraft.set(savedFeedback.reason);setContinuationPreview(null);}}>{uiText('使用已保存的修改意见')}</button>}
     <p>{uiText('沿用原目标、结果与执行合同；先创建下一轮，再明确开始。原结果和验收记录保持可查。')}</p>
     {continuationDraft.updatedAt&&<p role="status">{uiText('本机补充草稿 · ')}{new Date(continuationDraft.updatedAt).toLocaleString(interfaceLanguage())} <button className="button" disabled={nativeActionsDisabled} onClick={()=>{continuationDraft.discard();setContinuationPreview(null);}}>{uiText('丢弃补充草稿')}</button></p>}
     <button className="button" disabled={nativeActionsDisabled||!continuationDraft.value.trim()} onClick={()=>setContinuationPreview({taskId:task.id,digest:task.digest!,revision:task.acceptance?.revision??0,supplement:continuationDraft.value.trim()})}>{uiText('预览下一轮')}</button>
     {continuationPreview&&<div data-ui="next-round" aria-label={uiText('下一轮预览')}><p>{uiText('原任务：')}{task.objective}</p><p className="agent-result-text">{continuationPreview.supplement}</p><p>{taskLeadLabel(task)}{uiText(' · 原结果及已保存意见将关联到新任务。')}</p>{(continuationPreview.digest!==task.digest||continuationPreview.revision!==(task.acceptance?.revision??0))&&<p role="alert">{uiText('结果或意见版本已更新，请重新预览；补充草稿仍保留。')}</p>}<button className="button primary" disabled={nativeActionsDisabled||continuationPreview.taskId!==task.id||continuationPreview.digest!==task.digest||continuationPreview.revision!==(task.acceptance?.revision??0)} onClick={()=>void send({path:base+'/'+task.id+'/followups',body:{requestId:crypto.randomUUID(),digest:continuationPreview.digest,expectedRevision:continuationPreview.revision,supplement:continuationPreview.supplement}})}>{uiText('确认创建下一轮')}</button></div>}
    </>:<p role="status">{caps?.textContinuation?task.continuation?.blockedReason??uiText('当前结果暂不能创建下一轮，请先核对执行状态。'):uiText('当前主机尚不支持文字续改，可保存修改意见；更新主机后才能在原任务上创建下一轮。')}</p>}
   </section>}
   {savedFeedback&&<section className="unified-agent-feedback" aria-label={uiText('已提出的修改意见')}><h4>{changesCurrent?uiText('你已要求修改'):uiText('已记录的修改意见')}</h4><p>{savedFeedback.reason}</p>
    {savedFeedback.revisionTaskId?<p>{uiText('修改意见已有后续任务。')}<button className="button" onClick={()=>select(savedFeedback.revisionTaskId!)}>{uiText('查看修改任务')}</button></p>:<><p role="status">{uiText('修改意见已保存，尚未开始后续修改。')}</p>{canRevise&&savedFeedback.revision!==undefined&&savedFeedback.digest===task.digest&&<button className="button primary" disabled={nativeActionsDisabled} onClick={()=>act('revise',savedFeedback.revision)}>{uiText('按此意见开始修改')}</button>}</>}
   </section>}
   {evidence&&<AgentTaskArtifacts key={task.id} evidence={evidence}/>}
   {(evidence?.treeHash||evidence?.trace)&&<AgentEvidenceSummary evidence={evidence}/>}
   {!task.archived&&<section className="unified-agent-acceptance" aria-label={uiText('结果验收')}>
    <AcceptancePanel key={task.id} target={task.native} blockAcceptance={task.resultChecks?.some(check=>check.status==='failed')} compact eager active={active&&!tutorial} readOnly={disabled||planWriting} refreshKey={reload} onChanged={refresh} onView={acceptanceLoaded} onUnsupported={acceptanceUnavailable} onWritingChange={setAcceptanceWriting}/>
    {(finalAccept||changeAction)&&<div className="agent-primary-actions">
     {finalAccept&&<button className="button primary" disabled={nativeActionsDisabled||!finalAcceptReady||!!task.resultChecks?.some(check=>check.status==='failed')} onClick={()=>act('accept')}>{uiText('验收通过')}</button>}
     {changeAction&&<button className="button" aria-expanded={editingChanges} disabled={nativeActionsDisabled} onClick={()=>setEditingChanges(v=>!v)}>{uiText('需要修改')}</button>}
    </div>}
    {finalAccept&&!finalAcceptReady&&<p role="status">{uiText('请先核对并接受全部检查项，再完成最终验收。')}</p>}
    {editingChanges&&changeAction&&<div className="unified-agent-change-form">
     {reviewDraft.updatedAt&&<p role="status">{uiText('已恢复当前结果版本的本机意见草稿 · ')}{new Date(reviewDraft.updatedAt).toLocaleString(interfaceLanguage())} <button className="button" disabled={nativeActionsDisabled} onClick={()=>reviewDraft.discard()}>{uiText('丢弃意见草稿')}</button></p>}
     {!!previousReviews.length&&<details><summary>{uiText('其他结果版本的本机草稿')}</summary><p>{uiText('旧草稿不用于当前结果提交，请核对版本后重新填写。')}</p>{previousReviews.map(previous=><div key={previous.scope}><p>{new Date(previous.updatedAt).toLocaleString(interfaceLanguage())}</p><pre>{readAgentDraft<string>(previous.scope)?.value}</pre></div>)}</details>}
     <label>{uiText('哪里需要调整？')}<textarea aria-label={uiText('验收意见')} value={reason} onChange={e=>setReason(e.target.value)} maxLength={2000} rows={3} disabled={nativeActionsDisabled}/></label><p>{canRevise?uiText('提交后按原项目范围启动新一轮修改，并重新验证结果。'):caps?.textContinuation&&task.native.kind==='text'?uiText('记录只保存正式意见；可在上方补充信息区预览并创建下一轮。'):uiText('当前任务仅支持保存修改意见，提交不会启动返修。')}</p><button className="button" disabled={nativeActionsDisabled||!reason.trim()} onClick={()=>act(canRevise?'revise':'request_changes')}>{canRevise?uiText('提交并开始修改'):uiText('记录修改意见')}</button></div>}
   </section>}
   {evidence&&!!evidence.files.length&&<AgentFileChanges files={evidence.files}/>}
   {(evidence?.treeHash||evidence?.trace)&&<details className="unified-agent-fold"><summary>{uiText('查看验收依据')}</summary><section aria-label={uiText('代码验收证据')}><h4>{evidence.trace?uiText('系统验证与产物'):uiText('宿主验证与产物')}</h4>{evidence.treeHash&&!evidence.trace&&<><p>{evidence.verified?uiText('最终树已验证'):uiText('最终树尚未验证')} · <code>{evidence.treeHash}</code></p>{evidence.tests.map((t,i)=><p key={i}>{t.passed===true?uiText('通过'):t.passed===false?uiText('失败'):uiText('未知')} · {t.name}</p>)}</>}<AgentEvidenceTrace trace={evidence.trace}/>{evidence.truncated&&<p>{uiText('页面只显示部分修改，完整证据保留在原代码任务中。')}</p>}</section></details>}
   {contract&&<details className="unified-agent-fold" open={task.actions.includes('start')}><summary>{uiText('修改范围')}</summary><section aria-label={uiText('确认修改范围')}><h4>{contract.label}</h4><p>{uiText('基线 ')}{contract.contract.baseline.slice(0,12)}{uiText(' · 独立工作区')}</p><ul>{[...new Set([contract.contract.main,...Object.values(contract.contract.workers)].flatMap(s=>s.writeFiles))].map(path=><li key={path}><code>{path}</code></li>)}</ul><details><summary>{uiText('宿主测试与合同')}</summary><pre>{JSON.stringify(contract.contract,null,2)}</pre></details></section></details>}
   <div className="agent-primary-actions">{task.actions.filter(a=>a!=='accept'&&a!=='request_changes'&&a!=='revise'&&(caps?.local||a!=='pause')).map(action=><button className={'button '+(action==='start'?'primary':'')} key={action} disabled={nativeActionsDisabled} onClick={()=>act(action)}>{{start:contract?uiText('确认范围并开始'):uiText('开始执行'),pause:uiText('暂停'),cancel:uiText('停止任务'),accept:uiText('验收通过'),request_changes:uiText('记录修改意见'),revise:uiText('开始修改')}[action]}</button>)}</div>
   {task.status==='unknown'&&<p role="status">{uiText('执行结果未知。手机不能恢复或重试；请在主机核对原始回执。')}</p>}
   {task.decision?.planned.reason&&<p className="unified-agent-decision-brief" aria-label={uiText('分工理由')}>{task.decision.planned.reason}</p>}
   {task.decision?.nextStep&&<p role="status" className="unified-agent-next">{task.decision.nextStep}</p>}
   <details className="unified-agent-fold" open={showExecution} onToggle={e=>{if(e.currentTarget.open!==showExecution)setExecutionOpen(e.currentTarget.open);}}><summary>{uiText('分工与执行记录')}</summary>
    <AgentTaskDecisionPanel decision={task.decision}/>
    <AgentSessionsPanel key={task.id} taskId={task.id} active={active&&!tutorial&&showExecution} supported={caps?.sessionObservation==='public-v1'} readOnly={!!task.archived||busy}/>
    {!!events.length&&<details><summary>{uiText('任务进度与记录')}</summary><ol>{events.map(e=><li key={e.id}>{new Date(e.at).toLocaleString(interfaceLanguage())} · {e.message}</li>)}</ol></details>}
   </details>
   <details className="unified-agent-fold"><summary>{uiText('用量与成本')}</summary><section aria-label={uiText('统一成本账本')}><p>{uiText('已知用量 ')}{task.cost.totalKnownTokens.toLocaleString(interfaceLanguage())}{uiText(' token · 估算费用 ')}{task.cost.totalEstimatedUsd===null?uiText('未知'):'$'+task.cost.totalEstimatedUsd.toFixed(4)}</p>{task.cost.unknown&&<p>{uiText('存在未知用量或报价，以上不是完整账单。')}</p>}<div className="unified-agent-usage">{(['dsh','codex','deepseek'] as const).flatMap(provider=>task.cost[provider]?[<p key={provider}>{provider.toUpperCase()}{uiText('：输入 ')}{task.cost[provider]!.inputTokens??uiText('未知')}{uiText('（缓存 ')}{task.cost[provider]!.cachedInputTokens??uiText('未知')}{uiText('）· 输出 ')}{task.cost[provider]!.outputTokens??uiText('未知')}</p>]:[])}{task.cost.chatgpt&&<p>{uiText('ChatGPT：用量与费用未知')}</p>}</div><p>{task.cost.budget.kind==='admission'?uiText('预算用于调用准入，不是 Provider 账单硬上限。'):uiText('尚无 Provider 费用硬上限。')}{uiText('缓存输入属于输入子集，推理用量包含在输出中。')}</p></section></details>
   {caps?.local&&!task.archived&&['unknown','failed'].includes(task.status)&&<details onToggle={e=>setRecovery(e.currentTarget.open)}><summary>{uiText('本机执行记录与恢复')}</summary><p>{uiText('沿用原执行器核对回执；不会因打开记录而重发未知任务。')}</p>{recovery&&(nativeRun?<OrchestrationWorkspace active={active} focusedRunId={nativeRun}/>:task.native.kind==='code'?<CodeProductWorkspace embedded managed active={active} presentation="detail" taskId={task.native.id} readOnly={disabled} onChanged={refresh}/>:task.native.kind==='text'?<SmartTaskWorkspace managed active={active} presentation="detail" taskId={task.native.id} readOnly={disabled} onChanged={refresh} onOpenCodex={setNativeRun}/>:task.native.kind==='plan'?<GptPlanWorkspace managed active={active} presentation="detail" taskId={task.native.id} readOnly={disabled||acceptanceWriting} onWritingChange={setPlanWriting} onCreated={id=>select('plan:'+id)} onChanged={refresh}/>:task.native.kind==='legacy'?<OrchestrationWorkspace active={active} focusedRunId={task.native.id}/>:<SuperagentWorkspace active={active} presentation="detail" taskId={task.native.id} readOnly={disabled} onChanged={refresh} onOpenNative={(kind,id)=>select(kind+':'+id)}/>)}</details>}
  </>}
 </Suspense>
 </div>
 {moment&&<div className="agent-tutorial-stage"><MultiAgentTutorialScene step={moment} local={tutorialLocal} managed={managed} decisionPolicy={caps?.decisionPolicy} decisionKinds={decisionKinds}/></div>}
 {tutorialOverlay}
 </section>;
}
