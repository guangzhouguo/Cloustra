import {interfaceLanguage, uiText} from './language';
import {BackButton} from './BackButton';
import {createPortal} from 'react-dom';
import {useDirectoryHost} from './WorkspaceNavigation';
import {SetupDialog} from './SetupCenter';
import type {WorkbenchTaskDraft} from './workbench-actions';
import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {agentTaskGroup,agentTaskLabels,validAgentTaskTarget,type AgentTaskOverview,type AgentTaskTarget} from '../shared/agent-task-center';
import {apiGet,ApiResponseError,errorText,getAccessMode} from './api';
import {computerStorageKey} from './computer-scope';
const SmartTaskWorkspace=lazy(()=>import('./SmartTaskWorkspace').then(m=>({default:m.SmartTaskWorkspace})));
const CodeProductWorkspace=lazy(()=>import('./CodeProductWorkspace').then(m=>({default:m.CodeProductWorkspace})));
const GptPlanWorkspace=lazy(()=>import('./GptPlanWorkspace').then(m=>({default:m.GptPlanWorkspace})));
const OrchestrationWorkspace=lazy(()=>import('./OrchestrationWorkspace').then(m=>({default:m.OrchestrationWorkspace})));
import {SuperagentWorkspace} from './SuperagentWorkspace';
const CodexTeamWorkspace=lazy(()=>import('./CodexTeamWorkspace').then(m=>({default:m.CodexTeamWorkspace})));
const HtnWorkspace=lazy(()=>import('./htn/HtnWorkspace').then(m=>({default:m.HtnWorkspace})));
import {AcceptancePanel} from './AcceptancePanel';
import './agent-task-center.css';

function locationTarget(){const p=new URLSearchParams(window.location.search);return validAgentTaskTarget(p.get('agentTaskKind'),p.get('agentTaskId'));}
const locationTeam=()=>new URLSearchParams(window.location.search).get('teamRun');
function locationPlan(){return new URLSearchParams(window.location.search).get('htnPlan');}
function targetLocation(target:AgentTaskTarget|null,plan:string|null=null){
 const url=new URL(window.location.href);url.searchParams.delete('agentTaskKind');url.searchParams.delete('agentTaskId');url.searchParams.delete('htnPlan');url.searchParams.delete('teamRun');
 if(plan)url.searchParams.set('htnPlan',plan);
 if(target){url.searchParams.set('agentTaskKind',target.kind);url.searchParams.set('agentTaskId',target.id);}
 window.history.replaceState(window.history.state,'',url);
}
function pendingTasks():{kind:'super'|'text'|'code'|'plan';id?:string}[]{
 return (['super','text','code','plan'] as const).flatMap(kind=>{try{
  const key={super:'butler:superagent:pending',text:'butler:smart-task:pending',code:'butler:code-product:pending',plan:'butler:gpt-plan:pending'}[kind],raw=localStorage.getItem(computerStorageKey(key));
  if(!raw)return [];const value=JSON.parse(raw);if(typeof value.path!=='string'||typeof value.body?.requestId!=='string')return [];
  const id=value.path.match(kind==='super'?/\/tasks\/([a-f0-9]{32})(?:\/|$)/:/\/(?:tasks|jobs|plans)\/([a-f0-9-]{36})(?:\/|$)/)?.[1];
  return [{kind,...(id?{id}:{})}];
 }catch{return [];}});
}
export function AgentTaskCenter({active,initialTask,initialDraft,attentionRequest}:{active:boolean;attentionRequest?:number;initialTask?:AgentTaskTarget;initialDraft?:WorkbenchTaskDraft}){
 const directoryHost=useDirectoryHost(active);
 const [preparing,setPreparing]=useState(false),[objective,setObjective]=useState(''),[draftKind,setDraftKind]=useState<'text'|'code'>('text');
 const [overview,setOverview]=useState<AgentTaskOverview|null>(null),[error,setError]=useState(''),[unsupported,setUnsupported]=useState(false);
 const [online,setOnline]=useState(navigator.onLine!==false),[reading,setReading]=useState(false),[reload,setReload]=useState(0);
 const [filter,setFilter]=useState<'attention'|'running'|'done'>('attention');
 const [target,setTarget]=useState<AgentTaskTarget|null>(()=>initialTask??locationTarget());
 const [screen,setScreen]=useState<'list'|'new'|'detail'|'compatibility'|'htn'|'team'>(()=>initialTask||locationTarget()?'detail':locationTeam()?'team':locationPlan()?'htn':new URLSearchParams(window.location.search).has('planConnect')?'new':'list');
 const [kind,setKind]=useState<'super'|'text'|'code'|'plan'>(()=>new URLSearchParams(window.location.search).has('planConnect')?'plan':'text');
 const [superKind,setSuperKind]=useState<'text'|'code'>('text');
 const [quickDraft,setQuickDraft]=useState<WorkbenchTaskDraft>();const appliedDraft=useRef('');
 const [teamId,setTeamId]=useState<string|null>(()=>locationTeam()==='list'?null:locationTeam());
 const showTeam=useCallback((id:string|null)=>{setTarget(null);setStepDraft(null);setTeamId(id);setScreen('team');targetLocation(null);const url=new URL(location.href);url.searchParams.set('teamRun',id??'list');window.history.replaceState(window.history.state,'',url);},[]);
 const [planId,setPlanId]=useState<string|null>(()=>locationPlan()==='list'?null:locationPlan());
 const [stepDraft,setStepDraft]=useState<{id:string;step:string;objective:string;storageKey:string}|null>(null);
 const showPlan=(id:string|null)=>{setTarget(null);setPlanId(id);setScreen('htn');targetLocation(null,id??'list');};
 const prepareStep=(objective:string,scope:'text'|'code',step:string)=>{if(!planId)return;setStepDraft({id:planId,step,objective,storageKey:computerStorageKey('htn:plans')});setSuperKind(scope);setKind('super');setTarget(null);targetLocation(null);setScreen('new');};
 const [linkNotice,setLinkNotice]=useState('');
 const attachTask=async(taskId:string)=>{
   if(!stepDraft)return;
   try{const {linkStepTask}=await import('./htn/storage');await linkStepTask(stepDraft.storageKey,stepDraft.id,stepDraft.step,taskId);}
   catch{setLinkNotice('执行任务已创建，步骤关联未保存。可从任务列表查看本次结果。');}
 };
 const superScreen=screen==='new'&&kind==='super'||screen==='detail'&&target?.kind==='super';
 const refresh=useCallback(()=>setReload(v=>v+1),[]);
 const open=useCallback((value:AgentTaskTarget)=>{setTarget(value);setScreen('detail');targetLocation(value);},[]);
 useEffect(()=>{
   if(!attentionRequest)return;
   setFilter('attention');setScreen('list');setTarget(null);targetLocation(null);
 },[attentionRequest]);
 useEffect(()=>{if(initialTask)open(initialTask);},[initialTask,open]);
 useEffect(()=>{if(!initialDraft||appliedDraft.current===initialDraft.id||!overview&&!unsupported)return;appliedDraft.current=initialDraft.id;setQuickDraft(initialDraft);setStepDraft(null);setSuperKind(initialDraft.kind);setKind(overview?.available.superagent?'super':initialDraft.kind);setTarget(null);targetLocation(null);setScreen('new');},[initialDraft,overview,unsupported]);
 useEffect(()=>{const change=()=>{setOnline(navigator.onLine!==false);refresh();};const pop=()=>{const next=locationTarget();setTarget(next);setScreen(next?'detail':locationTeam()?'team':locationPlan()?'htn':'list');setPlanId(locationPlan()==='list'?null:locationPlan());setTeamId(locationTeam()==='list'?null:locationTeam());};window.addEventListener('online',change);window.addEventListener('offline',change);window.addEventListener('popstate',pop);return()=>{window.removeEventListener('online',change);window.removeEventListener('offline',change);window.removeEventListener('popstate',pop);};},[refresh]);
 useEffect(()=>{
  if(!active||!online||superScreen)return;
  let disposed=false,timer:ReturnType<typeof setTimeout>|undefined;const controller=new AbortController();
  const read=async()=>{
   if(document.hidden)return;
   setReading(true);let delay=15000;
   try{const result=await apiGet<AgentTaskOverview>('/api/orchestration/overview',controller.signal);if(disposed)return;
    if(result.version!==1||!Array.isArray(result.tasks)){setUnsupported(true);return;}
    setOverview(previous=>result.warnings.length&&previous?{...result,tasks:[...result.tasks,...previous.tasks.filter(old=>!result.tasks.some(t=>t.kind===old.kind&&t.id===old.id)&&!result.ownedTasks?.some(t=>t.kind===old.kind&&t.id===old.id))]}:result);setUnsupported(false);setError('');
    if(result.tasks.some(t=>agentTaskGroup(t.state)==='running'))delay=5000;
   }catch(e){if(disposed)return;if(e instanceof ApiResponseError&&e.status===404)setUnsupported(true);else setError(errorText(e)||'任务列表暂时无法同步。');}
   finally{if(!disposed){setReading(false);if(!superScreen)timer=setTimeout(()=>void read(),delay);}}
  };
  const visible=()=>{clearTimeout(timer);if(!document.hidden)refresh();};
  document.addEventListener('visibilitychange',visible);void read();
  return()=>{disposed=true;clearTimeout(timer);controller.abort();setReading(false);document.removeEventListener('visibilitychange',visible);};
 },[active,online,reload,refresh,superScreen]);
 const back=()=>{setStepDraft(null);setScreen('list');setTarget(null);targetLocation(null);refresh();};
 const created=(id:string)=>{open({kind:screen==='detail'&&target?target.kind:kind,id});refresh();};
 const stale=!online||!!error||!!overview?.warnings.length,local=getAccessMode()==='local';
 const owner=overview?.ownedTasks?.find(t=>t.kind===target?.kind&&t.id===target.id);
 const task=overview?.tasks.find(t=>t.kind===target?.kind&&t.id===target.id);
 const newTask=(scope:'text'|'code'='text')=>{setQuickDraft(undefined);setStepDraft(null);setKind(overview?.available.superagent?'super':scope);setSuperKind(scope);setTarget(null);targetLocation(null);setScreen('new');};
 const originalTask=(value:'text'|'code'|'plan')=>{setKind(value);setTarget(null);targetLocation(null);setScreen('new');};
 const props={presentation:screen==='new'?'create' as const:'detail' as const,taskId:target?.id,refreshKey:overview?.observedAt,readOnly:stale||!overview,managed:!!owner,onCreated:created,onChanged:refresh};
 const counts={attention:0,running:0,done:0};for(const t of overview?.tasks??[])counts[agentTaskGroup(t.state)]++;
 return <section className="agent-task-center" aria-label={uiText('协作任务中心')}>
  {directoryHost&&createPortal(<div className="desk-items" aria-label={uiText('任务目录')}>
   <button type="button" className="button task-create" aria-label={uiText('新建任务')} onClick={()=>setPreparing(true)}>{uiText('＋ 新建任务')}</button>
   <label className="desk-filter">{uiText('任务状态')}<select value={filter} onChange={event=>setFilter(event.target.value as typeof filter)}><option value="attention">{uiText('待我处理')}</option><option value="running">{uiText('进行中')}</option><option value="done">{uiText('已结束')}</option></select></label>
   {(overview?.tasks??[]).filter(t=>agentTaskGroup(t.state)===filter).map(t=><button type="button" key={t.kind+t.id} aria-current={t.id===target?.id&&t.kind===target.kind?'true':undefined} onClick={()=>open(t)}>{t.title}<small>{uiText(agentTaskLabels[t.state])}</small></button>)}
   {overview&&!counts[filter]&&<p>{uiText('暂无此状态的任务')}</p>}
  </div>,directoryHost)}
  {active&&preparing&&<SetupDialog title={uiText('新建任务')} onClose={()=>setPreparing(false)}><form className="simple-task-form" onSubmit={event=>{
   event.preventDefault();if(!objective.trim()||!overview)return;
   newTask(draftKind);setQuickDraft({id:crypto.randomUUID(),objective:objective.trim(),kind:draftKind});setPreparing(false);setObjective('');setDraftKind('text');
  }}><label>{uiText('任务要求')}<textarea value={objective} autoFocus maxLength={12000} onChange={event=>setObjective(event.target.value)} placeholder={uiText('例如，整理本周的会议纪要')}/></label>
   <details><summary>{uiText('任务选项')}</summary><label>{uiText('任务类型')}<select value={draftKind} onChange={event=>setDraftKind(event.target.value as typeof draftKind)}><option value="text">{uiText('文字与资料')}</option><option value="code">{uiText('代码与应用')}</option></select></label></details>
   {!overview&&<p role="status">{uiText('正在等待主机任务能力。')}</p>}<button type="submit" className="button primary" disabled={!overview||!objective.trim()}>{uiText('准备任务')}</button>
  </form></SetupDialog>}
  <header className={'agent-center-heading'+(screen==='detail'?' is-detail':'')}><div className="page-heading-leading">{screen!=='list'&&<div className="page-back-row"><BackButton onClick={back}>{uiText('返回任务列表')}</BackButton>{owner&&<BackButton onClick={()=>open({kind:'super',id:owner.parentId})}>{uiText('返回所属任务')}</BackButton>}</div>}<h1>{screen==='team'?uiText('Codex 分层协作'):screen==='htn'?uiText('HTN 任务拆解'):screen==='new'?uiText('新任务'):screen==='detail'?uiText('任务详情'):uiText('协作')}</h1>
   {screen==='list'&&<p className={'agent-center-connection'+(stale?' is-stale':'')} role="status">{!online?uiText('设备已离线'):error?uiText('等待连接主机'):overview?uiText('主机已连接'):uiText('正在连接主机')}</p>}</div>
   <div className="agent-center-heading-actions">{screen==='list'&&<button className="button" onClick={()=>showTeam(null)}>{uiText('Codex 分层协作')}</button>}{screen==='list'&&<button className="button" onClick={()=>showPlan(null)}>{uiText('HTN 任务拆解')}</button>}{stepDraft&&screen!=='list'&&screen!=='htn'&&<button className="button" onClick={()=>showPlan(stepDraft.id)}>{uiText('返回 HTN 计划')}</button>}{screen==='list'&&!directoryHost&&<button className="button primary" aria-label={uiText('新任务')} disabled={!overview||stale} onClick={()=>newTask()}>{uiText('新任务')}<span aria-hidden="true"> ＋</span></button>}<button className="button agent-refresh" aria-label={uiText('刷新')} title={uiText('刷新状态')} disabled={reading||!online} onClick={refresh}><svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 6.1A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.9 5.9"/></svg></button></div>
  </header>
  {linkNotice&&<p role="status">{uiText(linkNotice)}</p>}
  {initialDraft&&appliedDraft.current!==initialDraft.id&&!overview&&<p className="agent-center-notice" role="status">{uiText('任务要求已保留：')}{initialDraft.objective}{uiText('。正在等待主机任务能力，连接恢复后可继续准备。')}</p>}
  <Suspense fallback={<p role="status">{uiText('正在打开任务…')}</p>}>
  {stale&&!superScreen&&<p className="agent-center-notice" role="status">{uiText('连接中断不代表任务停止。恢复连接后只同步状态，不会自动重发操作。')}{error&&<span> {uiText(error)}</span>}</p>}
  {overview?.warnings.map(message=><p role="status" className="agent-center-notice" key={message}>{uiText(message)}</p>)}
  {unsupported&&screen!=='compatibility'&&<p className="agent-center-notice">{uiText('当前主机尚不支持统一任务列表。')}<button className="button" onClick={()=>setScreen('compatibility')}>{uiText('打开兼容工作区')}</button></p>}
  {screen==='list'&&<>
   {pendingTasks().map(p=><div className="agent-center-notice" key={p.kind}><span>{uiText('有一项')}{p.kind==='super'?uiText('持续任务'):p.kind==='text'?uiText('文字'):p.kind==='code'?uiText('代码'):uiText('计划')}{uiText('操作的回执待核对。')}</span><button className="button" onClick={()=>{setKind(p.kind);if(p.id)open({kind:p.kind,id:p.id});else setScreen('new');}}>{uiText('查看原操作')}</button></div>)}
   {!directoryHost&&<><div className="agent-center-filters" role="group" aria-label={uiText('筛选协作任务')}>{([['attention','待我处理'],['running','进行中'],['done','已结束']] as const).map(([value,label])=><button className="button" key={value} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{uiText(label)}<span>{counts[value]}</span></button>)}</div>
   <div className="agent-center-list" aria-label={uiText('统一任务列表')}>
    {overview?.tasks.filter(t=>agentTaskGroup(t.state)===filter).map(t=><button type="button" className="agent-center-card" key={t.kind+':'+t.id} onClick={()=>open(t)}>
     <div className="agent-center-card-top"><span className={'agent-center-state state-'+t.state}>{uiText(agentTaskLabels[t.state])}</span><time dateTime={new Date(t.updatedAt).toISOString()}>{t.updatedAt?new Date(t.updatedAt).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):uiText('待同步')}</time></div>
     <h3>{t.title}</h3><p>{t.stage}</p><div className="agent-center-card-bottom"><span>{t.workType==='code'?uiText('代码任务'):uiText('文字任务')}{t.source==='chatgpt'?' · ChatGPT':''}</span><span>{t.state==='review'?uiText('查看结果'):t.state==='accepted'?uiText('查看结果'):t.localActionRequired&&!local?uiText('在主机上处理'):uiText('查看进度')} <span aria-hidden="true">›</span></span></div>
    </button>)}
    {overview&&!counts[filter]&&<p className="agent-center-empty">{filter==='attention'?uiText('目前没有需要你处理的任务。'):filter==='running'?uiText('目前没有正在执行的任务。'):uiText('已验收和已停止的任务会保存在这里。')}</p>}
   </div>
   </>}{directoryHost&&<p>{uiText('选择左侧任务查看详情，或新建任务。')}</p>}
   <p className="agent-center-footnote">{uiText('关闭页面后，任务继续在主机上运行。')}</p>
   <details className="agent-center-sources"><summary>{uiText('更多任务入口')}</summary><div>{overview?.available.code&&<button className="button" disabled={stale} onClick={()=>newTask('code')}>{uiText('修改项目')}</button>}{overview?.available.plan&&<button className="button" onClick={()=>originalTask('plan')}>{uiText('请 ChatGPT 规划')}</button>}{overview?.available.text&&<button className="button" onClick={()=>originalTask('text')}>{uiText('原有文字任务')}</button>}{overview?.available.code&&<button className="button" onClick={()=>originalTask('code')}>{uiText('原有 DSH 开发')}</button>}</div></details>
  </>}
  {screen==='team'&&<Suspense fallback={<p>{uiText('正在打开分层协作…')}</p>}><CodexTeamWorkspace active={active&&online} id={teamId} select={showTeam}/></Suspense>}
  {screen==='htn'&&<Suspense fallback={<p>{uiText('正在打开拆解计划…')}</p>}><HtnWorkspace key={computerStorageKey('htn-workspace')} id={planId} select={showPlan} canUseSuper={!!overview?.available.superagent&&!stale} canUseCode={!!overview?.available.code} prepare={prepareStep} openTask={id=>open({kind:'super',id})}/></Suspense>}
  {screen==='new'&&quickDraft&&<p className="agent-center-notice" role="status">{uiText('已带入工作台任务要求。请核对处理方式和材料，再开始执行。')}</p>}
  {screen==='new'&&kind==='super'&&<SuperagentWorkspace key={'new-super-'+superKind+'-'+(quickDraft?.id??'default')} active={active} presentation="create" initialKind={superKind} initialObjective={stepDraft?.objective??quickDraft?.objective} onStarted={stepDraft?attachTask:undefined} refreshKey={reload} readOnly={!online} onCreated={id=>open({kind:'super',id})} onChanged={refresh} onOpenNative={(kind,id)=>open({kind,id})}/>}
  {screen==='new'&&kind!=='super'&&<>
   <div className="agent-center-types" role="group" aria-label={uiText('新建任务方式')}>{([['text','处理文字'],['code','修改代码'],['plan','请 ChatGPT 规划']] as const).map(([value,label])=><button className="button" key={value} aria-pressed={kind===value} onClick={()=>{setKind(value);setTarget(null);}}>{uiText(label)}</button>)}</div>
   {overview&&!(kind==='text'?overview.available.text:kind==='code'?overview.available.code:overview.available.plan)?<p role="status">{uiText('这台主机尚未开启此能力，请先在本机配置。')}</p>:kind==='text'?<SmartTaskWorkspace key={quickDraft?.id??'new-text'} initialObjective={quickDraft?.objective} active={active} onOpenCodex={id=>open({kind:'legacy',id})} {...props}/>:kind==='code'?<CodeProductWorkspace key={quickDraft?.id??'new-code'} initialObjective={quickDraft?.objective} active={active} embedded {...props}/>:<GptPlanWorkspace active={active} {...props}/>}
  </>}
  {screen==='detail'&&target&&<>
   {owner&&<div className="agent-center-notice"><span>{uiText('这是 Super Agent 的执行记录。整体补充、验收和停止请回到所属任务；这里保留修改内容和原执行器的恢复操作。')}</span></div>}
   {task?.localActionRequired&&!local&&<p className="agent-center-notice">{uiText('此任务需要在主机上核对、恢复或补充资料。手机仍可查看已有结果和允许的操作。')}</p>}
   {target.kind==='super'?<SuperagentWorkspace key={target.id} active={active} presentation="detail" taskId={target.id} refreshKey={reload} readOnly={!online} onCreated={id=>open({kind:'super',id})} onChanged={refresh} onOpenNative={(kind,id)=>open({kind,id})}/>:target.kind==='text'?<SmartTaskWorkspace key={target.id} active={active} onOpenCodex={id=>open({kind:'legacy',id})} {...props}/>:target.kind==='code'?<CodeProductWorkspace key={target.id} embedded active={active} {...props}/>:target.kind==='plan'?<GptPlanWorkspace key={target.id} active={active} {...props}/>:<OrchestrationWorkspace active={active} focusedRunId={target.id}/>}
  </>}
  {screen==='detail'&&target&&target.kind!=='super'&&!owner&&<AcceptancePanel key={target.kind+target.id} target={target} active={active} readOnly={!online} refreshKey={reload} onChanged={refresh}/>}
  {screen==='compatibility'&&<OrchestrationWorkspace active={active}/>}
  </Suspense>
 </section>;
}
