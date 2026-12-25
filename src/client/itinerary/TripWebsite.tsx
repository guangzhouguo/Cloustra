import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {ChromeBrowser,type ChromeSession} from '../chrome-browser/ChromeBrowser';
import {errorText} from '../api';
import type {TripSource} from '../../shared/itinerary';
import {ctripOrdersUrl,railwayOrders,railwayPageNotice,railwayTicketPage,tripPageCanImport,tripSourceTabs} from './web-pages';
import {ctripOrders,ctripPageRows,type CtripImport} from './ctrip-orders';

type SourceProps={source:TripSource;ready:boolean;active:boolean;readFirst:boolean;initialTabId?:string;browseOnly?:boolean;backLabel?:string;onImport:(text:string,title:string)=>void;onCtrip:(batch:CtripImport)=>void};
type PendingRead={tabId:string;afterDocument?:string;waitUntil?:number};

function SourceControls({session,source,active,ready,readFirst,initialTabId,browseOnly,onImport,onCtrip}:SourceProps&{session:ChromeSession}){
  const state=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
  const [chooser,setChooser]=useState(false),[message,setMessage]=useState('');
  const [pending,setPending]=useState<PendingRead|null>(null),started=useRef(false);
  const [requestId]=useState(()=>crypto.randomUUID());
  const current=state.tabs.find(tab=>tab.tabId===state.selected);
  const choices=tripSourceTabs(source,state.tabs,!readFirst);

  const enter=useCallback(async(tabId?:string)=>{
    setChooser(false);setMessage('');
    try{
      if(tabId)await session.selectTab(tabId);
      else {
        const url=source.id==='ctrip'?ctripOrdersUrl:readFirst&&source.id==='rail12306'?railwayOrders:source.url;
        await session.open(url,undefined,requestId);
      }
      const view=session.getSnapshot();
      if(tabId&&view.selected!==tabId){setMessage('原网页已关闭，请在云舱打开来源网站。');return;}
      if(readFirst&&view.selected&&!view.error)setPending({tabId:view.selected});
    }catch(reason){setMessage(errorText(reason));}
  },[session,source,readFirst,requestId]);

  useEffect(()=>{
    if(started.current||!active||!ready||state.busy||state.status!=='ready')return;
    started.current=true;
    const tabs=tripSourceTabs(source,state.tabs,!readFirst);
    const original=initialTabId&&state.tabs.find(t=>t.tabId===initialTabId&&t.leaseId&&(!t.interaction||t.interaction.isController)&&/^https:\/\/(?:[a-z0-9-]+\.)*ctrip\.com(?:\/|$)/i.test(t.url));
    if(original)void enter(original.tabId);
    else if(tabs.length>1)setChooser(true);
    else void enter(tabs[0]?.tabId);
  },[active,ready,state,source,readFirst,enter,initialTabId]);

  const read=useCallback((request?:PendingRead)=>{
    const view=session.getSnapshot(),tab=view.tabs.find(item=>item.tabId===view.selected);
    try{
      if(!tab||!tab.leaseId||tab.interaction&&!tab.interaction.isController||
        !tripPageCanImport(source,tab.url))throw Error('请先在此来源网站完成登录，再打开自己的行程。');
      if(view.busy||tab.loading||!view.snapshot||tab.documentId!==view.snapshot.documentId||
        !tripPageCanImport(source,view.snapshot.url))throw Error('请等行程页面加载完成后再提取。');
      if(source.id==='rail12306'&&!railwayTicketPage(tab.url)){
        setMessage('正在用当前的 12306 登录打开火车票订单…');
        setPending({tabId:tab.tabId,afterDocument:tab.documentId});
        session.dispatch({kind:'navigate',url:railwayOrders});
        return;
      }
      if(source.id==='ctrip'){
        const document=session.readDocument();
        if(document.documentId!==tab.documentId||!tripPageCanImport(source,document.url))throw Error('携程订单页已切换，请重新提取。');
        const rows=ctripPageRows(document.nodes);
        if(!rows.length){
          if(!request?.waitUntil)setPending({tabId:tab.tabId,waitUntil:Date.now()+8000});
          setMessage('正在等待携程显示订单…');
          return;
        }
        const batch=ctripOrders(rows);
        if(!batch.items.length)throw Error('这些携程订单缺少可识别的行程日期。请导入官方历史订单 Excel。');
        setPending(null);onCtrip(batch);return;
      }
      setPending(null);setMessage('');
      const result=session.readText({visibleOnly:true});
      if(result.truncated)throw Error('这一页的资料较长，请打开其中一条订单详情后再提取。');
      if(source.id==='rail12306'){
        const notice=railwayPageNotice(result.text);
        if(notice){setMessage(notice);return;}
      }
      if(!result.text.trim())throw Error('当前页没有可读取的行程文字。');
      onImport(result.text,tab.title);
    }catch(reason){setPending(null);setMessage(errorText(reason));}
  },[session,source,onImport,onCtrip]);

  useEffect(()=>{
    if(!pending?.waitUntil||!ready||!active)return;
    const timer=setTimeout(()=>{
      setPending(null);setMessage('当前页没有可读取的携程订单。可在「全部订单」查看其他分类，或下载历史订单 Excel 后导入。');
    },Math.max(0,pending.waitUntil-Date.now()));
    return ()=>clearTimeout(timer);
  },[pending,ready,active]);

  useEffect(()=>{
    if(!pending||!ready||!active)return;
    if(state.error){setPending(null);setMessage(state.error);return;}
    if(!current||current.tabId!==pending.tabId){setPending(null);return;}
    if(state.busy||state.status!=='ready'||current.loading||state.snapshot?.documentId!==current.documentId)return;
    if(pending.afterDocument&&current.documentId===pending.afterDocument&&!railwayTicketPage(current.url))return;
    read(pending);
  },[pending,ready,active,current,state,read]);

  return <>
    {!browseOnly&&<button className="button" disabled={!ready||!current||state.busy} onClick={()=>read()}>{uiText('从当前页提取行程')}</button>}
    {chooser&&<div className="trip-page-choices" role="group" aria-label={uiText('选择已打开的来源网页')}>
      <strong>{uiText('选择已打开的网页')}</strong>
      {choices.map((tab,i)=><button key={tab.tabId} className="button" onClick={()=>void enter(tab.tabId)}>{i+1}. {tab.title||new URL(tab.url).hostname}</button>)}
      <button className="trip-text" onClick={()=>void enter()}>{source.id==='ctrip'?uiText('打开全部订单'):uiText('打开来源首页')}</button>
    </div>}
    {message&&<p className="trip-page-status" role="status">{uiText(message)}</p>}
  </>;
}

export default function TripWebsite({onBack,...props}:SourceProps&{onBack:()=>void}){
  const [session,setSession]=useState<ChromeSession>();
  const connected=useCallback((value:ChromeSession)=>setSession(value),[]);
  return <main className="trip-website" aria-label={props.source.name+uiText('网页')}>
    <header className="trip-website-bar"><button className="button" onClick={onBack}>{props.backLabel??uiText('返回我的行程')}</button><strong>{props.source.name}</strong>
      <a href={props.source.url} target="_blank" rel="noopener noreferrer">{uiText('单独打开原站')}</a>
      {session&&<SourceControls session={session} {...props}/>}
    </header>
    <ChromeBrowser homepage preferDocumentSnapshots={props.source.id==='ctrip'} active={props.active} online={props.ready} onSession={connected}/>
  </main>;
}
