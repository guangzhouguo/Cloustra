import {uiText} from './language';
import {createContext,lazy,Suspense,useCallback,useContext,useEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from './icons';
import {SetupDialog} from './SetupCenter';
import {homepageTarget} from './chrome-browser/homepage-address';
import type {ChromeSession} from './chrome-browser/ChromeBrowser';
import '../../native/desktop/workspace-toolbar.css';

const ChromeBrowser=lazy(()=>import('./chrome-browser/ChromeBrowser').then(module=>({default:module.ChromeBrowser})));
export interface WorkspaceWebTab {id:string;title:string;closing?:boolean;conference?:boolean}
export const WorkspaceBrowserHost=createContext<{element:HTMLElement|null;online:boolean}>({element:null,online:false});

function BrowserPage({id,active,online,register,titleChanged}:{id:string;active:boolean;online:boolean;register:(id:string,session:ChromeSession|null)=>void;titleChanged:(id:string,title:string)=>void}){
 const [session,setSession]=useState<ChromeSession>();
 useEffect(()=>{
  if(!session)return;
  register(id,session);
  const update=()=>{
   const state=session.getSnapshot(),page=state.tabs.find(tab=>tab.tabId===state.selected);
   titleChanged(id,page?.title||'新标签页');
  };
  update();const unsubscribe=session.subscribe(update);
  return ()=>{unsubscribe();register(id,null);};
 },[id,session,register,titleChanged]);
 return <div className="work-browser-page" hidden={!active}>
  <Suspense fallback={<p role="status">{uiText('正在打开网页…')}</p>}>
   <ChromeBrowser windowId={id} interaction homepage active={active} online={online} onSession={setSession}/>
  </Suspense>
 </div>;
}

export function WorkspaceWebTabs({selected,setSelected,returnLabel}:{selected:string|null;setSelected:Dispatch<SetStateAction<string|null>>;returnLabel:string}){
 const host=useContext(WorkspaceBrowserHost),bridge=typeof window==='undefined'?undefined:window.cloustraWorkspaceBar;
 const [nativeTabs,setNativeTabs]=useState<WorkspaceWebTab[]>([]),[pages,setPages]=useState<WorkspaceWebTab[]>([]);
 const [notice,setNotice]=useState('');
 useEffect(()=>{if(notice){const timer=setTimeout(()=>setNotice(''),5000);return ()=>clearTimeout(timer);}},[notice]);
 const [address,setAddress]=useState<string|null>(null);
 const sessions=useRef(new Map<string,ChromeSession>());
 useEffect(()=>bridge?.onWebTabs?.(rows=>setNativeTabs(rows)),[bridge]);
 const register=useCallback((id:string,session:ChromeSession|null)=>{
  if(session)sessions.current.set(id,session);else sessions.current.delete(id);
 },[]);
 const titleChanged=useCallback((id:string,title:string)=>setPages(list=>
  list.some(tab=>tab.id===id&&tab.title!==title)?list.map(tab=>tab.id===id?{...tab,title}:tab):list
 ),[]);
 async function newTab(){
  if(bridge?.openWebTab&&await bridge.openWebTab().catch(()=>false))return;
  if(bridge||!host.element){setAddress('');return;}
  const id=crypto.randomUUID();
  setPages(list=>[...list,{id,title:'新标签页'}]);setSelected(id);
 }
 async function closePage(id:string){
  const session=sessions.current.get(id),pageId=session?.getSnapshot().selected;
  if(session&&pageId){
   setPages(list=>list.map(tab=>tab.id===id?{...tab,closing:true}:tab));
   session.setVisible(true);
   await session.closeTab(pageId);
   if(session.getSnapshot().tabs.some(tab=>tab.tabId===pageId)){
    setPages(list=>list.map(tab=>tab.id===id?{...tab,closing:false}:tab));
    setSelected(id);return;
   }
  }
  setPages(list=>list.filter(tab=>tab.id!==id));setSelected(value=>value===id?null:value);
 }
 function tabAction(action:'select'|'close',id:string){
  if(bridge){
   setNotice('');
   const stale=()=>setNotice('网页状态已变化，请在工作区的后台网页查看。');
   if(!bridge.webTabAction){stale();return;}
   void bridge.webTabAction(action,id).then(ok=>{if(!ok)stale();},stale);
   return;
  }
  if(action==='select')setSelected(id);else void closePage(id);
 }
 const tabs=bridge?nativeTabs:pages;
 return <>{selected&&<button type="button" className="work-browser-return" onClick={()=>setSelected(null)}><span aria-hidden="true">‹ </span>{uiText(returnLabel)}</button>}
  <div className="work-web-strip" role="group" aria-label={uiText('网页标签')}>
   {tabs.length>0&&<div className="work-web-list">
    {tabs.map(tab=><div className="work-web-tab" key={tab.id}>
    <button type="button" title={tab.conference&&tab.title==='返回会议'?uiText('返回会议'):tab.title} aria-current={selected===tab.id?'page':undefined} disabled={tab.closing} onClick={()=>tabAction('select',tab.id)}>
     {tab.conference&&tab.title==='返回会议'?uiText('返回会议'):tab.title}
    </button>
    {!tab.conference&&<button type="button" className="work-web-close" aria-label={uiText('关闭网页标签 ')+tab.title} disabled={tab.closing} onClick={()=>tabAction('close',tab.id)}><Icon name="close" size={13}/></button>}
   </div>)}</div>}
   <button type="button" className="work-new-web-tab" aria-label={uiText('新建网页标签')} title={uiText('新建网页标签')} onClick={newTab}><Icon name="plus" size={16}/></button>
  </div>
  {host.element&&pages.length>0&&createPortal(pages.map(page=><BrowserPage key={page.id} id={page.id} active={selected===page.id} online={host.online} register={register} titleChanged={titleChanged}/>),host.element)}
  {notice&&<span className="work-takeover-notice" role="status">{uiText(notice)}</span>}
  {address!==null&&<SetupDialog title={uiText('打开网页')} onClose={()=>setAddress(null)}>
   <form className="work-web-address" onSubmit={event=>{
    event.preventDefault();const target=homepageTarget(address);if(!target)return;
    window.open(target,'_blank','noopener,noreferrer');setAddress(null);
   }}><input autoFocus type="text" value={address} aria-label={uiText('网址或搜索')} placeholder={uiText('输入网址或搜索内容')} onChange={e=>setAddress(e.target.value)}/><button className="button primary" type="submit" disabled={!address.trim()}>{uiText('打开')}</button></form>
  </SetupDialog>}
 </>;
}
