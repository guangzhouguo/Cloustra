import {uiText} from './language';
import {type HTMLAttributes,createContext,useContext,useLayoutEffect,useRef,useState} from 'react';
import {workspaceAgentName,type AppWorkspaceDirectory,type AppWorkspaceSession} from '../shared/agent-workspace';
import {Icon} from './icons';
import {SessionStatus,sessionStatusLabel} from './SessionStatus';
import {SetupDialog} from './SetupCenter';
import {useSessionAttention} from './use-session-attention';
import {workspaceSessionActivity,workspaceSessionSummary} from './workspace-session-summary';

type ActivityHost={
 directory:AppWorkspaceDirectory|null;open:(session:AppWorkspaceSession)=>void;phone:boolean;
 detailSessionId?:string;showActivityTabs:boolean;
};
export const SessionActivityContext=createContext<ActivityHost|null>(null);

export const SessionTitleMenu=createContext<{id:string;name:string;actions:HTMLAttributes<HTMLElement>}|null>(null);

export function SessionTitle({id,title,compact=false}:{id?:string|null;title:string;compact?:boolean}){
 const host=useContext(SessionActivityContext);
 const menu=useContext(SessionTitleMenu);
 const target=menu&&menu.id===id?menu:null;
 const actions=target?{...target.actions,tabIndex:0}:undefined;
 const name=target?.name??title;
 if(!host?.phone||!id)return <h1 {...actions}>{name}</h1>;
 if(!compact&&host.detailSessionId===id)return null;
 return <ActivityTabs showActivityTabs={host.showActivityTabs} directory={host.directory} open={host.open} id={id} title={name} actions={actions} compact={compact}/>;
}

function ActivityTabs({id,title,directory,open,actions,compact:heading,showActivityTabs}:Pick<ActivityHost,'directory'|'open'|'showActivityTabs'>&{id:string;title:string;actions?:HTMLAttributes<HTMLElement>;compact:boolean}){
 const attention=useSessionAttention(),row=useRef<HTMLDivElement>(null);
 const [width,setWidth]=useState(0),[expanded,setExpanded]=useState(false);
 useLayoutEffect(()=>{
  const el=row.current;if(!showActivityTabs||!el)return;
  const observer=new ResizeObserver(()=>setWidth(el.clientWidth));observer.observe(el);setWidth(el.clientWidth);
  return ()=>observer.disconnect();
 },[showActivityTabs]);
 const all=(directory?.sessions??[]).map(session=>{
  const summary=workspaceSessionSummary(session);
  return {session,activity:workspaceSessionActivity(session,attention),unread:attention.hasUnread(summary)};
 });
 const current=all.find(item=>item.session.id===id||item.session.nativeThreadId===id);
 const others=!showActivityTabs?[]:all.filter(item=>item!==current&&!item.session.archived&&(item.unread||item.activity==='running'))
  .sort((a,b)=>Number(b.unread)-Number(a.unread)||b.session.updatedAt.localeCompare(a.session.updatedAt)||a.session.id.localeCompare(b.session.id));
 const currentActive=current&&(current.unread||current.activity==='running');
 const total=others.length+Number(!!currentActive);
 const capacity=Math.max(0,Math.floor((width-Math.min(150,width*.45))/150));
 const count=others.length<=capacity?capacity:Math.max(0,Math.floor((width-Math.min(150,width*.45)-84)/150));
 const hiddenRunning=others.slice(count).filter(item=>item.activity==='running').length;
 const names=new Map<string,number>();
 for(const {session} of [...(current?[current]:[]),...others])names.set(session.title,(names.get(session.title)??0)+1);
 const currentProject=current&&directory?.projects.find(project=>project.id===current.session.projectId)?.name;
 const currentLabel=current&&currentProject&&(names.get(current.session.title)??0)>1?currentProject+' / '+title:title;
 const description=(item:typeof others[number])=>[item.unread?uiText('新回复'):'',sessionStatusLabel(item.activity)].filter(Boolean).join(' · ');
 function status(item:typeof others[number]){
  if(item.activity)return <small className="activity-mobile-status"><SessionStatus state={item.activity}/>{item.unread&&<span className="activity-new-reply">{uiText('新回复')}</span>}</small>;
  return item.unread&&<small>{description(item)}</small>;
 }
 function tab(item:typeof others[number]){
  const {session}=item;
  const project=(names.get(session.title)??0)>1?directory?.projects.find(p=>p.id===session.projectId)?.name:'';
  const label=(project?project+' / ':'')+session.title,accessibleLabel=label+' · '+description(item);
  return <button key={session.id} type="button" className="session-activity-tab" data-unread={item.unread} title={accessibleLabel} aria-label={accessibleLabel} onClick={()=>{setExpanded(false);open(session);}}><span>{label}</span>{status(item)}</button>;
 }
 return <div className="session-activity" ref={row} role="group" aria-label={uiText('会话动态')}>
  {heading?<div className="session-detail-heading">
   <h1 {...actions} title={title} aria-description={[currentProject,current&&description(current)].filter(Boolean).join(' · ')||undefined} aria-current="page">{title}</h1>
   {current&&<div className="session-detail-meta">
    <span title={currentProject}>{[currentProject,workspaceAgentName(current.session.agent)].filter(Boolean).join(' · ')}</span>
    {status(current)}
   </div>}
  </div>:<h1 {...actions} title={currentLabel} aria-label={currentLabel} aria-description={current?description(current):undefined} aria-current="page">
   <span className="activity-title-text">{currentLabel}</span>{current&&status(current)}
   {current&&currentProject&&<span className="session-heading-project"><Icon name="folder" size={15}/><span>{currentProject} · {uiText(workspaceAgentName(current.session.agent))}</span></span>}
  </h1>}{others.slice(0,count).map(tab)}
  {others.length>count&&<button type="button" className="activity-overflow" aria-label={uiText('全部会话动态（')+total+'）'} aria-description={hiddenRunning?uiText('另有 {0} 个会话运行中', hiddenRunning):undefined} aria-expanded={expanded} aria-haspopup="dialog" onClick={()=>setExpanded(true)}>
   {uiText('全部 ')}<b>{total}</b>{hiddenRunning>0&&<small className="activity-overflow-running">{hiddenRunning}{uiText(' 个运行中')}</small>}
  </button>}
  {showActivityTabs&&expanded&&<SetupDialog title={uiText('全部会话动态')} onClose={()=>setExpanded(false)}><div className="session-activity-list">
   {currentActive&&<span aria-current="page">{currentLabel}{uiText(' · 当前会话')}{status(current)}</span>}{others.map(tab)}{!total&&<p>{uiText('其他会话暂无动态')}</p>}
  </div></SetupDialog>}
 </div>;
}
