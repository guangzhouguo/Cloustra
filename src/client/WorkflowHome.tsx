import {uiText} from './language';
import {agentTaskGroup,agentTaskLabels,type AgentTaskOverview,type AgentTaskTarget} from '../shared/agent-task-center';
import {useEffect,useState} from 'react';
import type {SessionSummary} from '../shared/types';
import {useSharedWorkspaceDirectory} from './workspace-directory-client';
import {readinessForReport,type HostCapabilitiesReport} from '../shared/host-capabilities';
import {apiGet,errorText} from './api';
import {useHostReadiness} from './host-readiness';
import {useMobileAccess,safeMobileUrl} from './MobileAccess';
import {SetupActionButton,setupStepDetail,codexStatusText} from './SetupCenter';
import {readRecentSessions,recentWorkspaceSessions} from './recent-sessions';
import {ComputerPicker} from './Computers';
import {documentToolsOnDemand} from './application-center/application-status';
import {ClipboardButton} from './Clipboard';
import './workflow-home.css';

interface Actions {onOpenTask?:(target:AgentTaskTarget)=>void;onFileCenter?:()=>void;onTown?:()=>void;onServer?:()=>void;onApplications?:()=>void;onContinue:(id?:string)=>void;onResearch:()=>void;onOrchestration:()=>void;onFiles:(id:string)=>void;onMobile:()=>void;onSetup:()=>void}
function OverviewTasks({onOpen}:{onOpen:(target:AgentTaskTarget)=>void}){
 const [overview,setOverview]=useState<AgentTaskOverview|null>(null),[error,setError]=useState('');
 useEffect(()=>{
   const controller=new AbortController();
   apiGet<AgentTaskOverview>('/api/orchestration/overview',controller.signal).then(data=>{
     if(!controller.signal.aborted&&Array.isArray(data.tasks))setOverview(data);
   }).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
   return ()=>controller.abort();
 },[]);
 return <section className="overview-tasks" aria-label={uiText('任务动态')}>{(['attention','running'] as const).map(group=>{
   const items=overview?.tasks.filter(task=>agentTaskGroup(task.state)===group);
   return <section key={group}><h2>{group==='attention'?uiText('需要我处理'):uiText('进行中')}</h2>{items?.slice(0,4).map(task=><button key={task.kind+task.id} onClick={()=>onOpen(task)}><strong>{task.title}</strong><small>{uiText(agentTaskLabels[task.state])}</small></button>)}{!items?.length&&<p>{error?uiText('任务状态暂时不可用'):!overview?uiText('正在读取…'):group==='attention'?uiText('暂无待处理任务'):uiText('暂无运行中的任务')}</p>}</section>;
 })}</section>;
}
export function WorkflowHomeView({report,recent,mobileAddress,mobileStatus,error,onOpenTask,onFileCenter,onTown,onServer,onApplications,onContinue,onResearch,onOrchestration,onFiles,onMobile,onSetup}:Actions&{report:HostCapabilitiesReport|null;recent:SessionSummary[];mobileAddress?:string;mobileStatus:string;error?:string}){
 const readiness=report?readinessForReport(report):null,step=(id:string)=>readiness?.steps.find(item=>item.id===id);
 const mac=report?.codexConnection?.mac;
 const codex=step('codex'),model=step('model'),documents=step('documents');
 return <main className="workflow-home" aria-label={uiText('工作流首页')}>
  <header className="workflow-heading"><div><span className="eyebrow">{uiText('CLOUSTRA · 云舱工作流')}</span><h1>{uiText('今天，从哪一步开始？')}</h1><p>{uiText('沿用原会话，把网页、文件和设备连成一条工作路径。')}</p></div><div className="workflow-controls">{onFileCenter&&<button className="button" type="button" onClick={onFileCenter}>{uiText('文件中心')}</button>}{onTown&&<button type="button" className="button primary" onClick={onTown}>{uiText('我的城镇')}</button>}{onServer&&<button type="button" className="button" onClick={onServer}>Codex Server</button>}{onApplications&&<button type="button" className="button" onClick={onApplications}>{uiText('应用中心')}</button>}<ComputerPicker/><div className="mobile-clipboard-entry"><ClipboardButton/></div><button className="button" onClick={onSetup}>{uiText('就绪中心')}</button></div></header>
  <div className="workflow-readiness" role="status"><span className={'status-dot '+(readiness?.state==='ready'?'':'offline')}/>{!readiness?uiText('正在检查这台主机…'):readiness.state==='ready'?uiText('核心功能已准备好'):readiness.state==='partial'?uiText('部分功能已准备好，可先开始工作'):uiText('先完成需要的准备，也可直接查看历史')}</div>
  {error&&<p role="alert" className="workflow-error">{uiText(error)}</p>}
  {onOpenTask&&<OverviewTasks onOpen={onOpenTask}/>}
  <div className="workflow-grid">
   <section className="workflow-card" aria-labelledby="workflow-codex"><div className="workflow-card-top"><span className="workflow-number">01</span><span className="pill muted">{mac?(mac.hostConnected?uiText('已就绪'):uiText('待连接')):codex?.state==='done'?uiText('已接通'):uiText('待连接')}</span></div><h2 id="workflow-codex">{uiText('继续 Codex 会话')}</h2><p>{mac?codexStatusText(mac):codex?uiText(setupStepDetail(codex)):uiText('选择一段原会话，继续电脑上的工作。')}</p>
    {recent.length?<ul className="workflow-recents">{recent.map(session=><li key={session.id}><button onClick={()=>onContinue(session.id)} title={session.title||uiText('未命名会话')}>{session.title||uiText('未命名会话')}<span aria-hidden="true">↗</span></button></li>)}</ul>:<p className="workflow-empty">{uiText('还没有最近会话。打开 Codex 后选择或创建会话。')}</p>}
    <div className="workflow-card-actions">{codex?.state==='done'?(recent.length?<button className="button primary" onClick={()=>onContinue(recent[0].id)}>{uiText('继续原会话')}</button>:null):codex?.action?<SetupActionButton action={codex.action}/>:null}<button className="button" onClick={()=>onContinue()}>{uiText('查看会话历史')}</button></div>
   </section>
   <section className="workflow-card" aria-labelledby="workflow-research"><div className="workflow-card-top"><span className="workflow-number">02</span><span className="pill muted">{model?.state==='done'?uiText('使用时验证'):uiText('待配置模型')}</span></div><h2 id="workflow-research">{uiText('研究一个网页主题')}</h2><p>{uiText('让网页助手搜索、阅读和整理资料，结果保留在云舱任务中。')}</p><p className="workflow-empty">{uiText(step('browser')?.detail??model?.detail??'需要本机模型与浏览器。')}</p><div className="workflow-card-actions">{model?.state!=='done'&&model?.action&&<SetupActionButton action={model.action}/>}<button className="button primary" disabled={model?.state!=='done'} onClick={onResearch}>{uiText('打开网页助手')}</button></div></section>
   <section className="workflow-card" aria-labelledby="workflow-documents"><div className="workflow-card-top"><span className="workflow-number">03</span><span className="pill muted">{documents?.state==='done'?uiText('文档环境已就绪'):documentToolsOnDemand(report)?uiText('使用时验证'):uiText('文档环境待检测')}</span></div><h2 id="workflow-documents">{uiText('处理或批注文件')}</h2><p>{uiText('进入原会话的 Magic Space，集中查看文件、批注和编辑结果。')}</p>{!recent.length&&<p className="workflow-empty">{uiText('文件跟随 Codex 会话，请先选择一个会话。')}</p>}<div className="workflow-card-actions">{documents?.action&&<SetupActionButton action={documents.action}/>}<button className="button primary" onClick={()=>recent[0]?onFiles(recent[0].id):onContinue()}>{recent.length?uiText('打开会话文件'):uiText('选择 Codex 会话')}</button></div></section>
   <section className="workflow-card" aria-labelledby="workflow-mobile"><div className="workflow-card-top"><span className="workflow-number">04</span><span className="pill muted">{uiText('可选')}</span></div><h2 id="workflow-mobile">{uiText('在手机 / iPad 继续')}</h2><p>{uiText(mobileStatus)}</p>{mobileAddress&&<a className="workflow-address" href={mobileAddress} target="_blank" rel="noreferrer">{mobileAddress}</a>}<div className="workflow-card-actions"><button className="button primary" onClick={onMobile}>{uiText('手机连接设置')}</button></div></section>
   <section className="workflow-card" aria-labelledby="workflow-orchestration"><div className="workflow-card-top"><span className="workflow-number">05</span><span className="pill muted">{uiText('主机执行 · 支持已配对设备')}</span></div><h2 id="workflow-orchestration">{uiText('多 Agent 协作')}</h2><p>{uiText('让管家安排合适的 Agent，查看进度、修改和结果，完成后由你验收。')}</p><div className="workflow-card-actions"><button className="button primary" onClick={onOrchestration}>{uiText('打开多 Agent 协作')}</button></div></section>
  </div><p className="workflow-footnote">{uiText('原来的应用入口仍在。工作流只组织已有能力，发送消息和保存文件仍由你操作。')}</p>
 </main>;
}
export function WorkflowHome(props:Actions){
 const state=useHostReadiness(),access=useMobileAccess(),shared=useSharedWorkspaceDirectory(true),[mobile,setMobile]=useState<{address?:string;count:number}|null>(null);
 const recent=recentWorkspaceSessions(shared.directory?.sessions??[],readRecentSessions()),error=shared.error?uiText('暂时无法读取最近会话：{0}',uiText(errorText(shared.error))):'';
 useEffect(()=>{
  const controller=new AbortController();let mounted=true;
  if(access.mode==='local')void apiGet<{url?:string;devices?:unknown[]}>('/api/mobile/admin',controller.signal).then(data=>{const address=safeMobileUrl(data.url);if(mounted)setMobile({address:address?new URL(address).origin+new URL(address).pathname:undefined,count:data.devices?.length??0});}).catch(()=>{});
  return()=>{mounted=false;controller.abort();};
 },[access.mode]);
 return <WorkflowHomeView {...props} report={state.report} recent={recent} mobileAddress={mobile?.address??(access.mode!=='local'?window.location.origin+window.location.pathname:undefined)} mobileStatus={access.mode!=='local'?uiText('此设备已连接主机，共用原会话和文件。'):mobile?.count?uiText('已配对 {0} 台设备，可继续相同的会话。',mobile.count):uiText('配对后在手机浏览器或主屏幕应用中继续；这一步可以稍后完成。')} error={state.error||error}/>;
}
