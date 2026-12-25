import {uiText} from '../language';
import './room-project-switcher.css';
import {createContext,useContext,useEffect,useId,useRef,useState} from 'react';
import type {StoredWorkspaceProject} from '../../shared/agent-workspace';
import {Icon} from '../icons';

type ProjectGroup={building:string;name:string;projects:StoredWorkspaceProject[]};
export const TownProjectNavigation=createContext<{id:string;groups:ProjectGroup[];choose:(id:string)=>void;buildingName:string;openBuilding:()=>void}|null>(null);

export function RoomProjectSwitcher({name,onCatalog}:{name:string;onCatalog?:()=>void}){
 const navigation=useContext(TownProjectNavigation);
 const [open,setOpen]=useState(false);
 const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const listId=useId();
 useEffect(()=>{
  if(!open)return;
  const outside=(event:PointerEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target))setOpen(false);};
  document.addEventListener('pointerdown',outside);
  return ()=>document.removeEventListener('pointerdown',outside);
 },[open]);
 if(!navigation&&onCatalog)return <button type="button" className="office-room-name" aria-haspopup="dialog" onClick={onCatalog}>{name}</button>;
 if(!navigation)return <strong className="office-room-name">{name}</strong>;
 const {id}=navigation;
 function close(){setOpen(false);trigger.current?.focus();}
 return <div className="room-project-switcher" ref={root}
  onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setOpen(false);}}
  onKeyDown={event=>{if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}}>
  <h2 className="office-project-title room-project-control" aria-label={name}>
   <button className="room-project-trigger" ref={trigger} type="button" title={uiText('切换项目 · {0}', name)} aria-label={uiText('切换项目 · {0}', name)} aria-expanded={open} aria-controls={open?listId:undefined} onClick={()=>setOpen(value=>!value)}>
    <span>{name}</span>
    <Icon name="chevron" size={16}/>
   </button>
  </h2>
  {open&&<div id={listId} className="room-project-options" role="group" aria-label={uiText('切换项目')}>
   {navigation.groups.map(group=><div key={group.building}>
    {navigation.groups.length>1&&<div className="room-project-building">{group.name}</div>}
    {group.projects.map(project=><button type="button" key={project.id} aria-current={project.id===id?'true':undefined} onClick={()=>{
     close();
     if(project.id!==id)navigation.choose(project.id);
    }}><span>{project.name}</span>{project.id===id&&<Icon name="check" size={15}/>}</button>)}
   </div>)}
   <div className="room-project-actions">
    <button type="button" onClick={()=>{close();navigation.openBuilding();}}>{uiText('返回')}{navigation.buildingName}</button>
   </div>
  </div>}
 </div>;
}
