import {uiText} from '../language';
import {useTownBack} from './useTownBack';
import {TownFunctionContext} from './TownFunctionContext';
import {Icon} from '../icons';
import {useContext,useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {needsNativeRunState,workspaceAgentName,type AppWorkspaceDirectory,type AppWorkspaceSession} from '../../shared/agent-workspace';
import {taskState} from './town-state';

const activityLabels={running:'运行中会话',waiting:'待回复会话'} as const;
type Activity=keyof typeof activityLabels;

export function TownOverview({directory,onSession,onOffice,tools}:{tools?:ReactNode;onOffice?:()=>void;directory:AppWorkspaceDirectory|null;onSession:(session:AppWorkspaceSession)=>void}){
 const [selected,setSelected]=useState<Activity|null>(null);
 const stats=useRef<HTMLDivElement>(null),panel=useRef<HTMLElement>(null);
 useTownBack(stats,!!selected,()=>setSelected(null));
 useLayoutEffect(()=>{
  if(!selected)return;
  const group=stats.current!,list=panel.current!;
  const trigger=group.querySelector<HTMLButtonElement>('button[aria-expanded=true]')!;
  const header=group.parentElement!;
  function position(){
   const box=header.getBoundingClientRect(),button=trigger.getBoundingClientRect();
   list.style.left=Math.max(0,Math.min(box.width-list.offsetWidth,button.right-box.left-list.offsetWidth))+'px';
   list.style.top=button.bottom-box.top+6+'px';
   list.style.maxHeight=Math.max(100,Math.min(420,innerHeight*.52,Math.min(innerHeight,header.closest('main')!.getBoundingClientRect().bottom)-button.bottom-18))+'px';
  }
  function outside(e:Event){
   if(!group.contains(e.target as Node)&&!list.contains(e.target as Node))setSelected(null);
  }
  function escape(e:KeyboardEvent){
   if(e.key==='Escape'&&!e.isComposing){setSelected(null);trigger.focus({preventScroll:true});}
  }
  position();
  const observer=new ResizeObserver(position);observer.observe(header);observer.observe(group);
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('focusin',outside);
  document.addEventListener('keydown',escape);
  window.addEventListener('resize',position);
  return ()=>{
   observer.disconnect();
   document.removeEventListener('pointerdown',outside,true);
   document.removeEventListener('focusin',outside);
   document.removeEventListener('keydown',escape);
   window.removeEventListener('resize',position);
  };
 },[selected]);
 const access=useContext(TownFunctionContext);
 const panelId=useId();
 const sessions:Record<Activity,AppWorkspaceSession[]>={running:[],waiting:[]};
 let unconfirmed=0;
 for(const session of directory?.sessions??[]){
  if(session.archived)continue;
  const {key}=taskState(session);
  if(key==='unknown'&&needsNativeRunState(session)&&(!session.nativeRunState||session.nativeRunState==='unknown'))unconfirmed++;
  if(key==='running'||key==='waiting')sessions[key].push(session);
 }
 const latest=onOffice?access?.recent??directory?.sessions.reduce<AppWorkspaceSession|undefined>((previous,s)=>
  !s.archived&&(!previous||s.updatedAt>previous.updatedAt)?s:previous,undefined):undefined;
 const rooms=new Map(directory?.projects.map(project=>[project.id,project.name]));
 return <>
  <div className="town-welcome">
   {onOffice?<h1>{uiText('我的城镇')}</h1>:<div><span className="town-eyebrow">YOUR LITTLE WORLD</span><h1>{uiText('让工作，有自己的位置。')}</h1><p>{uiText('走进一栋建筑，打开一个主题房间。')}</p></div>}
   {tools&&<div className="town-overview-tools">{tools}</div>}
   <div ref={stats} className="town-day-stats">
    {(['waiting','running'] as const).map(key=><button key={key} type="button" data-state={key} disabled={!directory}
     aria-label={directory?uiText('{0}，{1} 条', uiText(activityLabels[key]), sessions[key].length):uiText(activityLabels[key])}
     aria-expanded={selected===key} aria-controls={panelId}
     onClick={()=>setSelected(selected===key?null:key)}>
     <strong>{directory?sessions[key].length:'—'}</strong>{uiText(activityLabels[key])}<i aria-hidden="true"/>
    </button>)}
    {(!onOffice||!access)&&<span><strong>{directory?.projects.filter(project=>!project.systemGroup).length??'—'}</strong>{uiText('个项目房间')}</span>}
   </div>
   <section ref={panel} id={panelId} hidden={!selected} className="town-activity-list" aria-labelledby={panelId+'-title'}>
    {selected&&<>
     <h2 id={panelId+'-title'}>{uiText(activityLabels[selected])}</h2>
     {sessions[selected].length?<ul>{sessions[selected].map(session=><li key={session.id}>
      <button type="button" onClick={()=>{setSelected(null);onSession(session);}}>
       <span><strong>{session.title}</strong><small>{[rooms.get(session.projectId),workspaceAgentName(session.agent)].filter(Boolean).join(' · ')}</small></span>
       <span aria-hidden="true">›</span>
      </button>
     </li>)}</ul>:selected==='running'&&unconfirmed?null:<p>{selected==='running'?uiText('目前没有运行中的会话。'):uiText('目前没有待回复的会话。')}</p>}
     {selected==='running'&&unconfirmed>0&&<p>{unconfirmed}{uiText(' 个会话的运行状态待确认。')}</p>}
    </>}
   </section>
  </div>
  {onOffice&&<section className="town-quick" aria-label={uiText('城镇快捷入口')}>
   <section className="town-resume-section">
    <h2 className="town-action-label"><Icon name="chat" size={16}/>{access?.recent?uiText('继续上次会话'):uiText('最近会话')}</h2>
    <button className="town-resume" disabled={!latest} onClick={()=>latest&&onSession(latest)}>
     <span className="resume-copy"><strong>{latest?.title||uiText('尚无最近会话')}</strong>
      {latest&&<small>{rooms.get(latest.projectId)} · {uiText(workspaceAgentName(latest.agent))}</small>}</span>
     {latest&&<span className="town-continue"><span>{uiText('继续会话')}</span><Icon name="arrow" size={16}/></span>}
    </button>
   </section>
   <button type="button" className="town-office-shortcut" onClick={onOffice}>
    <Icon name="town" size={20}/>{uiText('我的办公室')}<Icon name="chevron" size={15}/>
   </button>
  </section>}
 </>;
}
