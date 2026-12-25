import {LanguagePicker} from '../LanguagePicker';
import {uiText} from '../language';
import {Icon,type IconName} from '../icons';
import {useEffect,useRef,useState,type ReactNode} from 'react';

export type SocialPanel='messages'|'contacts'|'experts'|'fuel';
const primary=[
 {id:'messages',label:'消息',icon:'chat'},
 {id:'contacts',label:'通讯录',icon:'person'},
] as const;
const tools=[
 {id:'experts',label:'好友专家',icon:'spark'},
 {id:'fuel',label:'燃料室 LLM',icon:'gauge'},
] as const;

interface NavigationProps {
 panel:SocialPanel;
 accountName?:string;
 unread:number;
 requests:number;
 navigate:(panel:SocialPanel)=>void;
 children:ReactNode;
}
export function SocialNavigation({panel,accountName,unread,requests,navigate,children}:NavigationProps){
 const [toolsOpen,setToolsOpen]=useState(false);
 const nav=useRef<HTMLElement>(null),toggle=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(!toolsOpen)return;
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!nav.current?.contains(e.target))setToolsOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){setToolsOpen(false);toggle.current?.focus();}};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[toolsOpen]);
 function item({id,label,icon}:{id:SocialPanel;label:string;icon:IconName},count=0){
  return <button key={id} type="button" aria-label={uiText(label)} aria-pressed={panel===id} onClick={()=>{setToolsOpen(false);navigate(id);}}>
   <Icon name={icon} size={18}/><span>{uiText(label)}</span>{count>0&&<b className="social-count">{count>99?'99+':count}</b>}
  </button>;
 }
 return <aside className="social-sidebar">
  <header className="social-brand"><img src="/account/icon.png" alt=""/><div><h1>{uiText('云舱消息')}</h1><small>{accountName||uiText('邻里会馆')}</small></div></header>
  <nav className="social-nav" aria-label={uiText('消息导航')} ref={nav} onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setToolsOpen(false);}}>
   <div className="social-nav-group">{primary.map(link=>item(link,link.id==='messages'?unread:requests))}</div>
   <button className="social-tools-toggle" ref={toggle} onClick={()=>setToolsOpen(value=>!value)} aria-expanded={toolsOpen} aria-controls="social-tools"><Icon name="apps" size={16}/>{uiText('协作工具')}<Icon name="chevron" size={12}/></button>
   <div id="social-tools" className={'social-nav-group social-tools'+(toolsOpen?' open':'')}><h2>{uiText('协作工具')}</h2>
    <a href="/social/conferences/"><Icon name="waveform"/><span>{uiText('云舱会议')}</span></a>
    {tools.map(link=>item(link))}
    {!window.cloustraCommunity&&<LanguagePicker/>}
   </div>
  </nav>
  {children}
 </aside>;
}
