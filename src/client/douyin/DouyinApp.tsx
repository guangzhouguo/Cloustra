import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ChromeBrowser,type ChromeSession} from '../chrome-browser/ChromeBrowser';
import {computerStorageKey} from '../computer-scope';
import {Icon} from '../icons';
import {douyinHome,douyinTab,isDouyinPage} from './page';
import {collectionHome,collectionWork} from '../../shared/collections';
import './douyin.css';

const tabKey=()=>computerStorageKey('douyin:tab');
function rememberedTab(){try{return sessionStorage.getItem(tabKey());}catch{return null;}}

type PageProps={ready:boolean;active:boolean;onBack:()=>void;target?:string;backLabel?:string};
function PageControls({session,ready,active,onBack,target,backLabel='返回集市'}:PageProps&{session:ChromeSession}){
  const state=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
  const tab=state.tabs.find(item=>item.tabId===state.selected);
  const started=useRef(false),request=useRef<string>(undefined);
  const [openingError,setOpeningError]=useState('');
  const enter=useCallback(async()=>{
    started.current=true;
    setOpeningError('');
    try{
      const tabs=session.getSnapshot().tabs;
      const candidates=target?tabs.filter(t=>t.url===target||collectionWork(t.url)?.url===target):tabs;
      const current=douyinTab(candidates,rememberedTab());
      if(current)await session.selectTab(current.tabId);
      else {
        request.current??=crypto.randomUUID();
        await session.open(target??douyinHome,undefined,request.current);
      }
      const view=session.getSnapshot();
      if(view.tabs.some(row=>row.tabId===view.selected&&isDouyinPage(row.url)))request.current=undefined;
    }catch(reason){setOpeningError(reason instanceof Error?reason.message:'暂时无法打开抖音。');}
  },[session,target]);
  useEffect(()=>{
    if(!active||!ready||state.setupMessage||state.busy||state.status!=='ready'||started.current)return;
    void enter();
  },[active,ready,state.setupMessage,state.busy,state.status,enter]);
  useEffect(()=>{
    if(tab?.leaseId&&isDouyinPage(tab.url)){
      try{sessionStorage.setItem(tabKey(),tab.tabId);}catch{}
    }
  },[tab?.tabId,tab?.leaseId,tab?.url]);
  const [empty,setEmpty]=useState(false);
  const root=state.snapshot?.nodes[0];
  const waitingForContent=!root?.children?.length&&!state.deltas.length;
  useEffect(()=>{
    setEmpty(false);
    if(!active||!ready||!tab||!waitingForContent)return;
    const timer=setTimeout(()=>setEmpty(true),10000);
    return ()=>clearTimeout(timer);
  },[active,ready,tab?.documentId,waitingForContent]);
  const verification=!!tab&&/验证码|安全验证|访问验证/.test(tab.title+' '+(state.snapshot?.title??''));
  const outside=!!tab&&!tab.loading&&tab.url!=='about:blank'&&!isDouyinPage(tab.url);
  const error=!ready?'所选主机已离线。':state.setupMessage||openingError||state.error||tab?.error||
    (outside?'此网页已离开抖音。':'');
  function refresh(){
    if(tab&&isDouyinPage(tab.url)&&state.snapshot?.documentId===tab.documentId&&!error){session.reload();return;}
    if(outside||state.errorStatus===410)request.current=undefined;
    started.current=false;
    setOpeningError('');
    session.reconnect();
  }
  return <>
    <header className="douyin-bar">
      <button type="button" className="douyin-back" onClick={onBack}><Icon name="chevron" size={16}/>{backLabel}</button>
      <h1>{uiText('抖音')}</h1>
      <button type="button" className="douyin-refresh" disabled={!ready||state.busy} onClick={refresh}><Icon name="refresh" size={16}/>{uiText('刷新')}</button>
    </header>
    {error?<div className="douyin-notice" role="alert">{uiText(error)} <a href={target??douyinHome} target="_blank" rel="noopener noreferrer">{uiText('单独打开抖音官网')}</a></div>:
      (verification||empty)?<div className="douyin-notice" role="status">
        {verification?uiText('抖音要求本人完成网页验证。'):uiText('抖音网页尚未显示内容。')}
        {verification?uiText('如果下方没有显示验证控件，请在所选主机的云舱浏览器打开抖音，完成验证后回到这里点刷新。'):uiText('可刷新重试，或在本设备打开官网。')}
        {' '}<a href={target??douyinHome} target="_blank" rel="noopener noreferrer">{uiText('在本设备打开抖音官网')}</a>
      </div>:
      (!tab||!state.snapshot)&&<p className="douyin-notice" role="status">{uiText('正在打开抖音网页…')}</p>}
  </>;
}

export default function DouyinApp({ready,active,onBack,target,backLabel}:PageProps){
  const [session,setSession]=useState<ChromeSession>();
  return <main className="douyin-app" aria-label={uiText('抖音网页版')}>
    {session&&<PageControls target={target===collectionHome?target:collectionWork(target??'')?.url} backLabel={backLabel} session={session} ready={ready} active={active} onBack={onBack}/>}
    <ChromeBrowser homepage website={isDouyinPage} active={active} online={ready} onSession={setSession}/>
  </main>;
}
