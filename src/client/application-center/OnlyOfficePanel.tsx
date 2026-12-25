import {uiText} from '../language';
import {isLibraryWorkspace} from '../../shared/office-workspace';
import {LIBRARY_ORIGINAL_SAVED} from '../library-original-client';
import {MAGIC_SPACE_CHANGED} from '../magic-space-client';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {apiGet,apiPost,ApiResponseError,errorText,getAccessSignal} from '../api';
import {computerBasePath} from '../computer-scope';
import {RemoteDownload} from '../RemoteDownload';
import {ToolWindowFrame} from '../ToolWindowFrame';
import {useToolWindows} from '../ToolWindows';
import type {ToolWindowEntry} from '../tool-window-state';
import {documentBase,validateDocument} from '../uw-document-client';
import type {UwDocument} from '../../shared/uw-documents';
import {openRegisteredDocument} from './catalog';
import {openEditorSession,type OnlyOfficeReceipt,type OnlyOfficeSession} from './onlyoffice-frame';
import {OnlyOfficeCompatView,hostViewPrefix,type HostViewState} from './OnlyOfficeCompatView';
import type {ChromeRenderSession} from '../chrome-browser/render-session';
import './onlyoffice-panel.css';

interface EditorService {configured:boolean;available?:boolean;message?:string;editorOrigin?:string|null;hostView?:number}
interface EditorSession extends OnlyOfficeSession {frameUrl:string;origin:string;hostView:boolean}
const sessionsUrl='/api/onlyoffice/sessions';

export function OnlyOfficePanel({entry,ready}:{entry:ToolWindowEntry;ready:boolean}){
  const store=useToolWindows(),request=entry.request,owner=request.owner;
  const docId=request.kind==='application'?request.documentId:undefined;
  const revision=request.kind==='application'?request.documentRevision:undefined;
  const notifiedRevision=useRef<number|null>(null);
  const [attempt,setAttempt]=useState(()=>({requestId:crypto.randomUUID(),preferHostView:false}));
  const [channel]=useState(()=>crypto.randomUUID());
  const frame=useRef<HTMLIFrameElement>(null);
  const [service,setService]=useState<EditorService>(),[session,setSession]=useState<EditorSession>();
  const [startupError,setStartupError]=useState(''),[editorError,setEditorError]=useState('');
  const [refresh,setRefresh]=useState(0),[check,setCheck]=useState(0),[slowLoad,setSlowLoad]=useState(false);
  const [connected,setConnected]=useState(false),[haveChanges,setHaveChanges]=useState(false);
  const [awaitingReceipt,setAwaitingReceipt]=useState(false),[receipt,setReceipt]=useState<OnlyOfficeReceipt>();
  const [readError,setReadError]=useState(''),[delayed,setDelayed]=useState(false);
  const closeRequest=useRef<string|undefined>(undefined),closing=useRef(false);
  const [hostClosing,setHostClosing]=useState(false);
  const transport=useRef<ChromeRenderSession|undefined>(undefined);
  const onTransport=useCallback((value:ChromeRenderSession|undefined)=>{transport.current=value;},[]);
  const title=session?.name??'ONLYOFFICE';
  const final=receipt?.state==='closed'&&receipt.finalized;
  const dirty=haveChanges&&(!final||!awaitingReceipt||receipt.revision===session?.revision);
  useLayoutEffect(()=>store.setDocumentTab(entry.id,title,dirty),[store,entry.id,title,dirty]);

  useEffect(()=>{
    const access=getAccessSignal(),revoke=()=>store.remove(entry.id);
    if(access.aborted)revoke();else access.addEventListener('abort',revoke,{once:true});
    return ()=>access.removeEventListener('abort',revoke);
  },[store,entry.id]);

  useEffect(()=>{
    if(!ready||session)return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    async function start(){
      setStartupError('');setService(undefined);
      if(owner.computerBase!==computerBasePath())throw Error('文件所属主机已改变，请从原主机重新打开。');
      const status=await apiGet<EditorService>('/api/onlyoffice/status',signal);
      if(signal.aborted)return;
      setService(status);
      if(!docId||!status.configured||status.available===false)return;
      if(!status.editorOrigin)throw Error('主机尚未提供编辑服务地址，请重新检测。');
      const {session:value,frame:url,hostView}=await openEditorSession(status.editorOrigin,window.location.origin,channel,window.cloustraOfficeRelay,
        relayOrigin=>{
          signal.throwIfAborted();
          return apiPost<OnlyOfficeSession>(sessionsUrl,{threadId:owner.threadId,documentId:docId,revision,requestId:attempt.requestId,relayOrigin},30000,signal);
        },{hostView:status.hostView,restrictedConsole:!!window.cloustraConsoleRoute,preferHostView:attempt.preferHostView});
      if(signal.aborted)return;
      if(typeof value.config?.token!=='string'||!value.config.token||!value.sessionId||!Number.isSafeInteger(value.revision))throw Error('编辑服务会话无效。');
      setEditorError('');
      setSession({...value,frameUrl:url.href,origin:url.origin,hostView});
    }
    void start().catch(error=>{if(!signal.aborted)setStartupError(errorText(error));});
    return ()=>controller.abort();
  },[ready,session,docId,revision,owner,attempt,channel,refresh]);

  useLayoutEffect(()=>{
    if(!session||session.hostView||awaitingReceipt)return;
    let booted=false;
    const timer=window.setTimeout(()=>setSlowLoad(true),20000);
    function receive(event:MessageEvent){
      if(event.source!==frame.current?.contentWindow||event.origin!==session!.origin||event.data?.channel!==channel)return;
      switch(event.data.type){
        case 'boot':{
          // A loaded host document can be reloaded before the editor is ready.
          booted=true;
          frame.current?.contentWindow?.postMessage({channel,type:'init',data:session!.config},session!.origin);
          break;
        }
        case 'ready':
          if(!booted)return;
          clearTimeout(timer);setSlowLoad(false);setConnected(true);setEditorError('');break;
        case 'change':
          if(booted&&event.data.data===true)setHaveChanges(true);
          break;
        case 'ended':
          if(booted)setAwaitingReceipt(true);
          break;
        case 'failure':
          if(booted){
            clearTimeout(timer);setSlowLoad(false);
            setEditorError(typeof event.data.data==='string'?event.data.data.slice(0,300):'编辑服务暂不可用。');
          }
          break;
      }
    }
    window.addEventListener('message',receive);
    return ()=>{clearTimeout(timer);window.removeEventListener('message',receive);};
  },[session,channel,awaitingReceipt]);

  // A Docs "clean" event confirms delivery to its editing service. Only the host
  // callback receipt proves the original DOCX/XLSX revision was committed.
  useEffect(()=>{
    if(!session||!ready||(!awaitingReceipt&&!haveChanges))return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function poll(){
      let done=false;
      try{
        const value=await apiGet<OnlyOfficeReceipt>(sessionsUrl+'/'+encodeURIComponent(session!.sessionId),signal);
        if(signal.aborted)return;
        if(value.sessionId!==session!.sessionId||!Number.isSafeInteger(value.revision)||value.revision<session!.revision)throw Error('主机返回了不匹配的保存回执。');
        if(value.revision>(notifiedRevision.current??session!.revision)){
          notifiedRevision.current=value.revision;
          if(isLibraryWorkspace(owner.threadId)&&value.state!=='conflict'&&value.state!=='error')window.dispatchEvent(new Event(LIBRARY_ORIGINAL_SAVED));
          window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:owner.threadId,documentId:docId}}));
        }
        setReceipt(value);setReadError('');
        done=value.state==='conflict'||value.state==='closed'&&value.finalized;
        if(awaitingReceipt&&value.state==='closed'&&value.finalized&&(!haveChanges||value.revision>session!.revision)){
          store.remove(entry.id);return;
        }
      }catch(error){if(!signal.aborted)setReadError(errorText(error));}
      if(!done&&!signal.aborted)timer=setTimeout(poll,awaitingReceipt?2000:5000);
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[session,awaitingReceipt,haveChanges,ready,check,entry.id,owner.threadId,docId,store]);

  useEffect(()=>{
    if(!awaitingReceipt)return;
    const timeout=setTimeout(()=>setDelayed(true),30000);
    return ()=>clearTimeout(timeout);
  },[awaitingReceipt]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  const hostStateChanged=useCallback((state:HostViewState)=>{
    if(state.ready)setConnected(true);
    if(state.dirty)setHaveChanges(true);
    if(state.ended)setAwaitingReceipt(true);
  },[]);
  async function requestClose(){
    if(awaitingReceipt){setCheck(value=>value+1);return;}
    if(session?.hostView){
      if(closing.current)return;
      const state=transport.current?.getSnapshot();
      if(state?.pending||state?.composing){setEditorError('请等当前输入完成后再结束编辑。');return;}
      closing.current=true;setHostClosing(true);setEditorError('');
      const signal=getAccessSignal();
      try{
        const result=await apiPost<Pick<HostViewState,'ended'|'dirty'>>(hostViewPrefix(session.sessionId)+'close',{requestId:closeRequest.current??=crypto.randomUUID()},30000,signal);
        if(signal.aborted)return;
        if(typeof result.ended!=='boolean'||typeof result.dirty!=='boolean')throw Error('主机返回的关闭结果无效。');
        if(result.dirty)setHaveChanges(true);
        if(result.ended)setAwaitingReceipt(true);
        else {closeRequest.current=undefined;setEditorError('请在主机编辑画面中确认结束编辑。');}
      }catch(error){
        if(signal.aborted)return;
        if(error instanceof ApiResponseError&&error.status===410){
          // Startup can fail before a page exists. A previously opened page
          // may instead have expired; its final revision still needs a receipt.
          if(!connected&&!haveChanges)store.remove(entry.id);else setAwaitingReceipt(true);
        }else setEditorError(errorText(error));
      }
      finally{closing.current=false;setHostClosing(false);}
      return;
    }
    if(!session||!connected&&!haveChanges){store.remove(entry.id);return;}
    frame.current?.contentWindow?.postMessage({channel,type:'close'},session.origin);
  }
  async function openBuiltIn(){
    if(!docId||session)return;
    try{
      const doc=validateDocument(await apiGet<UwDocument>(documentBase(owner.threadId,docId),getAccessSignal()),owner.threadId,docId);
      const opener=doc.originalKind==='xlsx'?'excel/document':'word/document';
      if(!openRegisteredDocument({store,owner,document:doc,openerId:opener}))throw Error('请在应用中心启用对应的内置编辑器。');
      store.remove(entry.id);
    }catch(error){setStartupError(errorText(error));}
  }
  const unavailable=!session&&(!service?.configured||service.available===false);
  const canRetry=!!session&&!session.hostView&&!connected&&!haveChanges&&!awaitingReceipt&&(slowLoad||!!editorError);
  function retryLoading(preferHostView:boolean){
    if(!canRetry||!ready)return;
    // Leaving a Docs frame can finalize its document key. Reopen the selected
    // revision with a fresh key, only before the editor is ready or modified.
    setAttempt({requestId:crypto.randomUUID(),preferHostView});
    setSlowLoad(false);setEditorError('');setSession(undefined);
  }
  return <ToolWindowFrame entry={entry} title={title} ariaLabel={uiText('ONLYOFFICE 文档编辑')} canDetach={false} onRequestClose={requestClose}>
    <main className="onlyoffice-panel" aria-label={uiText('ONLYOFFICE 文档编辑区')}>
      {!session&&<section className="onlyoffice-start">
        <h1>{uiText('ONLYOFFICE 高级编辑')}</h1>
        <p role="status">{!ready?uiText('主机暂不可达，连接后可打开文档。'):!service&&!startupError?uiText('正在检查编辑服务…'):startupError?startupError:unavailable?(service?.message||uiText('请在主机配置 ONLYOFFICE Docs 编辑服务。')):docId?uiText('正在打开文件…'):uiText('编辑服务已就绪。从 Word 或 Excel 的最近文档、会话文件的「打开方式」中选择 ONLYOFFICE。')}</p>
        <button type="button" disabled={!ready} onClick={()=>setRefresh(value=>value+1)}>{uiText('重新检测')}</button>
        {docId&&(startupError||service&&unavailable)&&<button type="button" disabled={!ready} onClick={()=>void openBuiltIn()}>{uiText('使用内置编辑器打开')}</button>}
      </section>}
      {session&&<>
        <header><strong>{session.name}</strong>{isLibraryWorkspace(owner.threadId)&&<span>{uiText('原件保存在 ')}{owner.sessionTitle}</span>}
          <span role="status">{awaitingReceipt?uiText('正在核对最终保存回执…'):!connected?(slowLoad?uiText('ONLYOFFICE 仍在加载，请保留此标签。'):uiText('正在加载 ONLYOFFICE…')):receipt?.state==='saved'?uiText('主机已收到版本 ')+receipt.revision:haveChanges?uiText('已编辑，等待主机保存'):uiText('正在编辑版本 ')+session.revision}</span>
          {canRetry&&service?.hostView===1&&session.origin!==service.editorOrigin&&<button type="button" disabled={!ready} onClick={()=>retryLoading(true)}>{uiText('在主机上打开')}</button>}
          {canRetry&&<button type="button" disabled={!ready} onClick={()=>retryLoading(false)}>{uiText('重新加载编辑器')}</button>}
          {!awaitingReceipt&&<button type="button" disabled={hostClosing} onClick={requestClose}>{uiText('结束编辑')}</button>}
        </header>
        {editorError&&<p role="alert">{uiText(editorError)}</p>}
        {readError&&<p role="alert">{uiText('暂时无法核对主机保存结果。')}{uiText(readError)}</p>}
        {(receipt?.state==='conflict'||receipt?.state==='error')&&<p role="alert">{receipt.message||uiText('主机未能保存此版本，请保留编辑结果。')}</p>}
        {receipt?.canRecover&&<RemoteDownload path={sessionsUrl+'/'+encodeURIComponent(session.sessionId)+'/recovery'} download={session.name}>{uiText('下载编辑后的副本')}</RemoteDownload>}
        {!awaitingReceipt&&(session.hostView
          ?<OnlyOfficeCompatView sessionId={session.sessionId} active={entry.documentTab?.active!==false} online={ready} closing={hostClosing} onState={hostStateChanged} onTransport={onTransport}/>
          :<iframe ref={frame} title={uiText('ONLYOFFICE 高级编辑器')} src={session.frameUrl} referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals"/>)}
        {awaitingReceipt&&<section className="onlyoffice-start">
          {!ready&&<p role="status">{uiText('主机暂不可达，连接恢复后将核对保存结果。')}</p>}
          {final&&haveChanges&&receipt.revision===session.revision&&<p role="alert">{uiText('编辑器已结束，主机没有记录新的文件版本。')}</p>}
          {delayed&&!final&&<p>{uiText('主机尚未确认最终保存。可以保留此标签继续核对。')}</p>}
          <button type="button" onClick={()=>setCheck(value=>value+1)}>{uiText('重新核对保存')}</button>
          {(delayed||final||receipt?.state==='conflict'||receipt?.state==='error')&&<button type="button" onClick={()=>store.remove(entry.id)}>{final?uiText('关闭状态页'):uiText('关闭状态页（保存未确认）')}</button>}
        </section>}
      </>}
    </main>
  </ToolWindowFrame>;
}
