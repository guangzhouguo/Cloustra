import {uiText} from './language';
import {createContext,useContext,useEffect,useLayoutEffect,useState,type ReactNode} from 'react';
import {readAndroidTab, rememberAndroidTab, type AndroidTab} from './android-workspace-view';
import {showWebList,webWorkspaceList,type WebWorkspaceList} from './web-workspace';
import {mobileWorkspaceBase} from './computer-scope';
import {Icon} from './icons';
import {isAndroidWorkspace} from './mobile-backup';
import './android-workspace.css';

export const BrowserWorkspace=createContext(false);
// Desktop browsers and tablets show Town separately. Phones keep its route for saved links.
export const WideWebTabs=createContext(false);

const tabs = [
  {id:'chats', name:'会话', icon:'chat'}, {id:'projects', name:'项目', icon:'folder'},
  {id:'town', name:'我的城镇', icon:'town'},
  {id:'discover', name:'枢纽', icon:'apps'}, {id:'me', name:'我', icon:'person'},
] as const;

const phoneTabs=tabs.filter(item=>item.id!=='town');

export function androidTabName(tab: AndroidTab) { return uiText(tabs.find(item => item.id === tab)!.name); }

export function useAppList(townRoot=false) {
  const web=useContext(BrowserWorkspace);
  const [list,setList]=useState<WebWorkspaceList>(()=>
    web && (history.state?.cloustraWebDetail || webWorkspaceList(location.search)) || {tab:readAndroidTab(),projectId:null});
  // The overview can also be opened by a launch preference or a direct link.
  useLayoutEffect(()=>{
    if(townRoot)setList(current=>current.tab==='town'?current:{tab:'town',projectId:null});
  },[townRoot]);
  useLayoutEffect(()=>rememberAndroidTab(list.tab),[list.tab]);
  function select(tab:AndroidTab,projectId:string|null=null) {
    rememberAndroidTab(tab);
    if(web)showWebList(tab,projectId);
    setList({tab,projectId});
  }
  useEffect(()=>{
    if(!web)return;
    const restore=()=>{const next=webWorkspaceList(location.search);if(next&&!history.state?.cloustraWebDetail){rememberAndroidTab(next.tab);setList(next);}};
    window.addEventListener('popstate',restore);
    return ()=>window.removeEventListener('popstate',restore);
  },[web]);
  return {...list,select};
}

export function AndroidTabBar({tab, select, unread = false}: {
  tab: AndroidTab; select: (tab: AndroidTab) => void; unread?: boolean;
}) {
  const wide=useContext(WideWebTabs);
  const current=!wide&&tab==='town'?'discover':tab;
  return <nav className="android-tabs" aria-label={uiText('主导航')}>{(wide?tabs:phoneTabs).map(item =>
    <button type="button" data-tab={item.id} aria-current={current === item.id ? 'page' : undefined}
      key={item.id} onClick={() => select(item.id)}>
      <span className="android-tab-icon"><Icon name={item.icon} size={24}/>
        {item.id === 'chats' && unread && <i aria-label={uiText('有未读会话')}/>}</span><span>{uiText(item.name)}</span>
    </button>
  )}</nav>;
}

function nativeDevicePicker(){
  return document.querySelector('meta[name="cloustra-android-device"]')?'/_cloustra/android/switch-device':undefined;
}

/** Keep the phone navigation available while the selected computer is connecting or needs a retry. */
export function AndroidConnectionFrame({children}: {children: ReactNode}) {
  const web=useContext(BrowserWorkspace);
  const wide=useContext(WideWebTabs);
  const {tab,select}=useAppList();
  const fixed = web || isAndroidWorkspace() && !!mobileWorkspaceBase();
  useEffect(() => {
    if (!fixed || tab === 'chats') return;
    const back = (event: Event) => { event.preventDefault(); select('chats'); };
    window.addEventListener('cloustra-android-back', back);
    return () => window.removeEventListener('cloustra-android-back', back);
  }, [fixed, tab, select]);
  if (!fixed) return <>{children}</>;
  const picker=tab==='me'&&nativeDevicePicker();
  return <div data-wide-tabs={wide||undefined} className={'workspace-shell cloustra-workspace android-workspace'+(web?' web-workspace':'')}>
    <section className="android-landing" aria-label={uiText('手机云舱')}>
      <header className="android-mast"><h1>{androidTabName(tab)}</h1></header>
      {picker&&<a className="android-menu-row" href={picker}>{uiText('切换设备')}</a>}
      <div className="android-connection-content">{children}</div>
      <AndroidTabBar tab={tab} select={select}/>
    </section>
  </div>;
}
