import {uiText} from './language';
import { ComputerPicker } from './Computers';
import { ClipboardButton } from './Clipboard';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApplicationId, ApplicationInfo } from '../shared/types';
import { ApplicationMark,Icon } from './icons';
import { MultiAgentMark } from './MultiAgentMark';
import { HostCapabilitiesButton } from './HostCapabilities';
import { ThemeToggle } from './ThemeToggle';
import { DevelopmentGuideLink } from './DevelopmentGuideLink';

export const ApplicationSwitchContext = createContext<{
  desktopMenu?:boolean;
  files?:()=>void;filesActive?:boolean;
  applications: ApplicationInfo[];
  selected: ApplicationId|null;
  home?:()=>void;
  town?:()=>void;
  townActive?:boolean;
  center?:()=>void;
  mail?:()=>void;
  mailActive?:boolean;
  server?:()=>void;
  serverActive?:boolean;
  multiAgent?:()=>void;
  multiAgentActive?:boolean;
  screen?:()=>void;
  credentials?:()=>void;
  model?:()=>void;
  copilot?:()=>void;
  centerActive?:boolean;
  choose: (id: ApplicationId) => void;
} | null>(null);

const mobileNavigationQuery='(max-width:799px), (any-pointer:coarse)';

/** The phone's existing navigation drawer owns app switching, leaving the
 * conversation header as the only permanent row above the messages. */
export function MobileApplicationSwitcher({onChoose,compact=false,fromTown=false,children}:{onChoose?:()=>void;compact?:boolean;fromTown?:boolean;children?:ReactNode}) {
  const value = useContext(ApplicationSwitchContext);
  const tools = useRef<HTMLDetailsElement>(null);
  const [toolsOpen,setToolsOpen]=useState(false);
  const [mobile,setMobile]=useState(()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia(mobileNavigationQuery).matches);
  useEffect(()=>{
    if(typeof window.matchMedia!=='function')return;
    const media=window.matchMedia(mobileNavigationQuery),update=()=>setMobile(media.matches);
    update();media.addEventListener('change',update);
    return()=>media.removeEventListener('change',update);
  },[]);
  useEffect(()=>{
    if(!toolsOpen)return;
    const inDialog=(target:EventTarget|null)=>target instanceof Element&&!!target.closest('dialog[open]');
    const outside=(event:PointerEvent)=>{if(!inDialog(event.target)&&!tools.current?.contains(event.target as Node))tools.current?.removeAttribute('open');};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.stopPropagation();if(inDialog(event.target))return;tools.current?.removeAttribute('open');tools.current?.querySelector('summary')?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[toolsOpen]);
  if (!value) return null;
  function chooseTool(action:()=>void){
    tools.current?.removeAttribute('open');
    onChoose?.();
    action();
  }
  return <div className="mobile-workspace-navigation"><div className="mobile-device-toolbar"><ComputerPicker/><ClipboardButton onOpen={onChoose}/>
    <details className="mobile-tools" ref={tools} onToggle={event=>setToolsOpen(event.currentTarget.open)}><summary aria-label={uiText('更多工具')}><Icon name="menu" size={18}/><span>{uiText('更多')}</span></summary><div className="mobile-connection-status">{mobile&&value.copilot&&<button type="button" aria-label={uiText('打开小舱')} aria-haspopup="dialog" onClick={()=>{tools.current?.removeAttribute('open');onChoose?.();value.copilot?.();}}>{uiText('小舱')}</button>}<ThemeToggle/>{value.screen&&<button type="button" onClick={()=>{tools.current?.removeAttribute('open');onChoose?.();value.screen?.();}}>{uiText('主机锁屏')}</button>}{value.model&&<button type="button" onClick={()=>{tools.current?.removeAttribute('open');onChoose?.();value.model?.();}}>{uiText('云舱模型')}</button>}{value.credentials&&<button type="button" onClick={()=>{tools.current?.removeAttribute('open');onChoose?.();value.credentials?.();}}>{uiText('账号与密钥')}</button>}<HostCapabilitiesButton/><DevelopmentGuideLink onOpen={()=>{tools.current?.removeAttribute('open');onChoose?.();}}/>
      {compact&&toolsOpen&&mobile&&value.mail&&<button type="button" onClick={()=>chooseTool(value.mail!)}>{uiText('邮箱')}</button>}
      {compact&&toolsOpen&&value.server&&<button type="button" onClick={()=>chooseTool(value.server!)}>Codex Server</button>}
    </div></details>
  </div><nav className={`mobile-application-switcher${compact?' is-compact':''}${value.multiAgent?' has-multi-agent':''}`} aria-label={uiText('切换应用')}>
    {!fromTown&&value.town&&<button type="button" data-ui="town" aria-label={uiText('切换到云舱城镇')} aria-current={value.townActive?'page':undefined} onClick={()=>{onChoose?.();value.town?.();}}><Icon name="town" size={22}/><span>{uiText('城镇')}</span></button>}
    {value.home&&<button type="button" data-ui="workflow" aria-label={uiText('切换到工作流')} aria-current={value.selected===null&&!value.centerActive&&!value.serverActive&&!value.multiAgentActive&&!value.townActive&&!value.mailActive?'page':undefined} onClick={()=>{onChoose?.();value.home?.();}}><Icon name="compass" size={22}/><span>{compact?uiText('总览'):uiText('工作总览')}</span></button>}
    {(!mobile||!compact)&&value.mail&&<button type="button" aria-label={uiText('切换到邮箱')} aria-current={value.mailActive?'page':undefined} onClick={()=>{onChoose?.();value.mail?.();}}><Icon name="chat" size={22}/><span>{uiText('邮箱')}</span></button>}
    {!fromTown&&value.center&&<button type="button" data-ui="apps" aria-label={uiText('切换到应用中心')} aria-current={value.centerActive?'page':undefined} onClick={()=>{onChoose?.();value.center?.();}}><Icon name="apps" size={22}/><span>{compact||mobile?uiText('应用'):uiText('应用中心')}</span></button>}
    {children}
    {!compact&&value.server&&<button type="button" aria-label={uiText('切换到 Codex Server')} aria-current={value.serverActive?'page':undefined} onClick={()=>{onChoose?.();value.server?.();}}><Icon name="terminal" size={22}/><span>Codex Server</span></button>}
    {value.multiAgent&&<button type="button" data-ui="multi-agent" aria-label={uiText('切换到 Multi Agent')} aria-current={value.multiAgentActive?'page':undefined} onClick={()=>{onChoose?.();value.multiAgent?.();}}><MultiAgentMark size={24}/><span>{uiText('任务')}</span></button>}
    {value.applications.filter(app=>!mobile||app.id!=='paint'||!value.center).map(app => <button key={app.id} type="button"
      data-app={app.id} aria-label={uiText('切换到{0}', app.id==='butler'?uiText('云舱'):uiText(app.name))} aria-current={value.selected === app.id ? 'page' : undefined}
      onClick={() => {onChoose?.();value.choose(app.id);}}>
      {app.id==='codex'&&app.name==='项目'?<Icon name="folder" size={22}/>:<ApplicationMark app={app.id} small/>}<span>{app.id==='butler'?uiText('云舱'):app.id==='zcode'?'ZCode':uiText(app.name)}</span>
    </button>)}
  </nav></div>;
}
