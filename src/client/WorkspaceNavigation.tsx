import {uiText} from './language';
import {createContext,useContext,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Icon, type IconName} from './icons';
import {SetupDialog} from './SetupCenter';
import {computerStorageKey} from './computer-scope';
import type {WorkspaceWebTab} from './WorkspaceWebTabs';
import type {InterfaceTheme,Theme,TownScenery} from './theme';
import {readDesktopPreferences,subscribeDesktopView,writeDesktopPreferences,type DesktopPin} from './desktop-workspace-view';

type Destination = 'workflow'|'codex'|'multi-agent'|'files'|'applications'|'town'|'settings'|'codex-server'|'butler'|'zcode'|'paint'|'mail';
const moreLinks = [
  {id:'workflow',label:'总览',icon:'compass',accessible:'打开总览'},
  {id:'applications',label:'应用',icon:'apps',accessible:'打开应用中心'},
] as const;
export const shortcuts: {id:DesktopPin; label:string; icon:IconName}[] = [
  {id:'codex-server',label:'Codex Server',icon:'terminal'},
  {id:'butler',label:'云舱助手',icon:'chat'},
  {id:'zcode',label:'ZCode',icon:'sessions'},
  {id:'paint',label:'图片编辑',icon:'image'},
];
export const futureShortcuts=shortcuts.filter((item):item is typeof item & {id:'butler'|'paint'}=>item.id==='butler'||item.id==='paint');

const pinKey=()=>computerStorageKey('cloustra:sidebar-pins');
export function useWorkspacePins(){
  const [localPins,setPins]=useState<DesktopPin[]>(()=>{
    try {const value:unknown=JSON.parse(localStorage.getItem(pinKey())||'[]');return shortcuts.filter(item=>Array.isArray(value)&&value.includes(item.id)).map(item=>item.id);}
    catch{return [];}
  });
  const shared=useSyncExternalStore(subscribeDesktopView,readDesktopPreferences,readDesktopPreferences);
  const pins=shared.pins??localPins;
  function toggle(id:DesktopPin){
    const next=pins.includes(id)?pins.filter(item=>item!==id):[...pins,id];
    setPins(next);
    writeDesktopPreferences({pins:next});
    try{localStorage.setItem(pinKey(),JSON.stringify(next));}catch{/* Preferences are optional. */}
  }
  return {pins,toggle};
}

export type Navigate=(id:Destination)=>void;
export function WorkspaceAppLinks({navigate,pins,query,empty}:{navigate:Navigate;pins:ReturnType<typeof useWorkspacePins>;query:string;empty:React.ReactNode}){
  // The image editor already has a catalog card with both pin locations.
  const matching=shortcuts.filter(item=>item.id!=='paint'&&(item.label+' '+uiText(item.label)).toLowerCase().includes(query.toLowerCase().trim()));
  if(!matching.length)return empty;
  return <details className="market-work-tools" open={query.trim()?true:undefined}><summary>{uiText('工作工具')}</summary><section className="workspace-launchers" aria-label={uiText('工作工具')}>{matching.map(item=><div key={item.id}>
    <button onClick={()=>navigate(item.id)}><Icon name={item.icon}/>{uiText(item.label)}</button>
    <button aria-label={(pins.pins.includes(item.id)?uiText('从工作区菜单取消固定'):uiText('固定到工作区菜单'))+' '+uiText(item.label)} title={pins.pins.includes(item.id)?uiText('从工作区菜单取消固定'):uiText('固定到工作区菜单')} aria-pressed={pins.pins.includes(item.id)} onClick={()=>pins.toggle(item.id)}><Icon name="pin" size={15}/></button>
  </div>)}</section></details>;
}

export const DirectoryHost=createContext<HTMLElement|null>(null);
export function useDirectoryHost(active:boolean){
 const host=useContext(DirectoryHost);
 return active?host:null;
}
export function WorkspaceMore({navigate,pins,onBrowser,onClose,native=false}:{native?:boolean;navigate:Navigate;pins:Destination[];onBrowser:()=>void;onClose:()=>void}){
 return <SetupDialog title={uiText('更多')} onClose={onClose}><div className="work-options">{!native&&moreLinks.map(item=><button key={item.id} aria-label={uiText(item.accessible)} onClick={()=>navigate(item.id)}><Icon name={item.icon}/>{uiText(item.label)}</button>)}
   {shortcuts.filter(item=>native||pins.includes(item.id)).map(item=><button key={item.id} onClick={()=>navigate(item.id)}>{uiText(item.label)}</button>)}
   <button onClick={()=>navigate('mail')}>{uiText('邮箱')}</button>
   {!native&&<><button onClick={onBrowser}><Icon name="apps"/>{uiText('后台网页')}</button><button onClick={()=>navigate('settings')}><Icon name="settings"/>{uiText('设置')}</button></>}
 </div></SetupDialog>;
}
type ShellCommand='search'|'more'|'workflow'|'applications'|'settings'|'device'|'conference-return';
declare global {interface Window {cloustraWorkspaceBar?:{
 setInline:(enabled:boolean)=>Promise<boolean>;
 show:(panel:'devices'|'tools')=>Promise<boolean>;
 setEnabled:(enabled:boolean,inline?:boolean,townMessages?:boolean)=>Promise<boolean>;
 setAppearance?:(design:InterfaceTheme,color:Theme,scenery:TownScenery)=>Promise<boolean>;
 openMenu?:(menu:'device'|'account'|'more')=>Promise<boolean>;
 openMessages?:()=>Promise<boolean>;
 openKeyring?:(mode?:'model')=>Promise<boolean>;
 openWebTab?:()=>Promise<boolean>;
 onDeviceName?:(listener:(name:string|null)=>void)=>()=>void;
 onWebTabs?:(listener:(tabs:WorkspaceWebTab[])=>void)=>()=>void;
 webTabAction?:(action:'select'|'close',id:string)=>Promise<boolean>;
 onCommand:(listener:(command:ShellCommand|'town'|'workspace')=>void)=>()=>void;
 onReconnect?:(listener:()=>void)=>()=>void;
}}}
export function useNativeWorkspaceBar(desktop:boolean,command:(value:ShellCommand)=>void){
 const [mode,setMode]=useState<'web'|'legacy'|'inline'>('web'),handler=useRef(command);
 handler.current=command;
 useEffect(()=>{
  const bar=window.cloustraWorkspaceBar;
  if(!desktop||!bar?.setEnabled||!bar.onCommand){setMode('web');return;}
  let mounted=true,revision=0,frame:number|undefined;
  const unsubscribe=bar.onCommand(value=>{
   if(!mounted)return;
   if(value==='town')window.dispatchEvent(new Event('cloustra-open-town',{cancelable:true}));
   else if(value==='workspace'){
    if(window.dispatchEvent(new Event('cloustra-open-workspace',{cancelable:true})))handler.current('more');
   }else handler.current(value);
  });
  const inline=typeof bar.openMenu==='function';
  const enable=async()=>{
   frame=undefined;
   const current=++revision;
   const ok=await bar.setEnabled(true,inline,!!bar.openMessages).catch(()=>false);
   if(mounted&&current===revision&&frame===undefined)setMode(ok?(inline?'inline':'legacy'):'web');
  };
  // A surviving document can outlive the desktop shell's toolbar state.
  const restore=(event?:Event)=>{
   if(!mounted||frame!==undefined||(event&&event.target!==window))return;
   frame=window.requestAnimationFrame(enable);
  };
  const onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)restore(event);};
  const offReconnect=bar.onReconnect?.(restore);
  window.addEventListener('pageshow',onPageShow);
  window.addEventListener('focus',restore);
  void enable();
  return ()=>{
   mounted=false;
   unsubscribe();
   offReconnect?.();
   window.removeEventListener('pageshow',onPageShow);
   window.removeEventListener('focus',restore);
   if(frame!==undefined)window.cancelAnimationFrame(frame);
   void bar.setEnabled(false).catch(()=>{});
  };
 },[desktop]);
 return desktop?mode:'web';
}
export function openWorkspaceMenu(mode:'web'|'inline'|'legacy',kind:'device'|'more'|'account',fallback:()=>void){
 const native=window.cloustraWorkspaceBar;
 if(mode==='inline'&&native?.openMenu){void native.openMenu(kind).then(open=>{if(!open)fallback();}).catch(fallback);}
 else fallback();
}
