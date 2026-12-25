import {uiText} from './language';
import {useCallback,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {SessionDetail} from '../shared/types';
import type {ToolWindowCloseState,ToolWindowOwner} from './tool-window-state';
import {useToolWindowEnvironment} from './tool-window-environment';
import {useToolWindowReady} from './ToolWindows';
import {ToolWindowSourcesContext,useToolWindowInlineQueue,useToolWindowSeed,useToolWindowSource} from './tool-window-sources';
import {useUwApprovalActivity} from './UwAutoApproval';
import {UwDocumentScope} from './uw-document-client';
import {UwSupervision} from './UwWorkspace';
import {computerBasePath} from './computer-scope';
import {CodexInteractions,CodexQueueDrafts,type CodexControlStatus} from './CodexInteractions';
import {directSelected,getAccessMode} from './api';
import {useDirectConnection} from './DirectConnection';
import {subscribeWorkspaceOwner} from './workspace-read-runtime';
import {workspaceSessionCache} from './workspace-session-cache';
import {SessionSettingsPane} from './SessionSettingsPane';
import './uw.css';

type ServerView={detail:SessionDetail;pendingCount:number;settings:ReactNode;supervision:ReactNode;closeState:ToolWindowCloseState};
type UwProps={owner:ToolWindowOwner;settingsOnly?:boolean;server?:ServerView;
  onRequestClose:()=>void;onRegisterClose?:(handler:()=>void)=>void};

export function UwWindowContent({owner,settingsOnly=false,onRequestClose,onRegisterClose,server}:UwProps) {
  const environment=useToolWindowEnvironment(),[confirmClose,setConfirmClose]=useState(false);
  const sources=useContext(ToolWindowSourcesContext);
  const inlineQueue=useToolWindowInlineQueue(owner),seed=useToolWindowSeed(owner),source=useToolWindowSource(owner),rootReady=useToolWindowReady();
  const [loaded,setLoaded]=useState<SessionDetail|null>(null);
  const detail=server?.detail??loaded??seed?.detail??null,appSession=seed?.appSession;
  const ready=rootReady&&!source.archived&&!source.unavailable;
  const sourceNotice=source.archived?'来源会话已归档，草稿保留。':source.unavailable?'来源电脑或会话暂不可用，草稿保留。':'';
  const onQueueObserved=seed?.onQueueObserved,onQueueAccepted=seed?.onQueueAccepted;
  const deliveries=seed?.deliveries;
  const direct=useDirectConnection(),manualDirect=directSelected(),directReady=manualDirect&&direct.state==='ready';
  useEffect(()=>{
    if(server||!ready||!detail||(manualDirect&&!directReady))return;
    const id=detail.session.id;
    return subscribeWorkspaceOwner(()=>{
      const controller=new AbortController(),cache=workspaceSessionCache();
      let timer:ReturnType<typeof setTimeout>|undefined;
      const receive=(next:SessionDetail)=>{if(!controller.signal.aborted&&next.session.id===id)setLoaded(next);};
      const read=async()=>{
        clearTimeout(timer);
        try{if(!cache.live(id))receive(await cache.read(id,controller.signal));}
        catch{/* Keep the captured source while offline. */}
        if(settingsOnly&&!controller.signal.aborted&&!cache.live(id))timer=setTimeout(read,10000);
      };
      const stop=cache.watch(id,receive,read);
      // Session interactions share the current snapshot. Only standalone settings need a fallback poll.
      if(settingsOnly)void read();
      return()=>{controller.abort();clearTimeout(timer);stop();};
    },()=>{});
  },[ready,detail?.session.id,!!server,settingsOnly,manualDirect,directReady]);
  const threadId=detail?.session.id??'';
  const controlThreadId=threadId||seed?.nativeThreadId||appSession?.nativeThreadId||'';
  const [controlStatus,setControlStatus]=useState<CodexControlStatus|null>(null);
  const fallbackQueueDrafts=useRef(new CodexQueueDrafts()),queueDrafts=seed?.queueDrafts??fallbackQueueDrafts.current;
  const currentControls=controlStatus?.threadId===controlThreadId?controlStatus:null;
  const pendingCount=server?.pendingCount??currentControls?.total??0;
  const approvalActivity=useUwApprovalActivity(server||settingsOnly?'':controlThreadId,ready&&!server&&!settingsOnly&&!!currentControls?.autoApproval?.enabled);
  const computer=computerBasePath()?`电脑 ${computerBasePath().split('/')[2].slice(0,8)}`:getAccessMode()==='local'?'本机':'主电脑';
  const [queueClose,setQueueClose]=useState<ToolWindowCloseState>({dirty:false,busy:false});
  const reportQueue=useCallback((value:ToolWindowCloseState)=>setQueueClose(previous=>previous.dirty===value.dirty&&previous.busy===value.busy&&previous.discard===value.discard?previous:value),[]);
  const dirty=queueClose.dirty||server?.closeState.dirty,busy=queueClose.busy||server?.closeState.busy;
  useLayoutEffect(()=>{onRegisterClose?.(()=>{if(!settingsOnly&&(dirty||busy))setConfirmClose(true);else onRequestClose();});},[onRegisterClose,onRequestClose,settingsOnly,dirty,busy]);
  useEffect(()=>{if(!settingsOnly)sources?.setRuntime(owner,{pendingCount,working:false});},[sources,owner,pendingCount,settingsOnly]);
  const showingInteractions=!settingsOnly&&!!controlThreadId;
  useLayoutEffect(()=>{
    if(!sources||!showingInteractions)return;
    const scope={computerBase:owner.computerBase,threadId:owner.threadId,sessionTitle:''};
    sources.setRuntime(scope,{showingInteractions:true});
    return ()=>sources.setRuntime(scope,{showingInteractions:false});
  },[sources,owner.computerBase,owner.threadId,showingInteractions]);

  if(settingsOnly)return detail?<SessionSettingsPane owner={owner} detail={detail} ready={ready} serverSettings={server?.settings}/>:<p role="status">{sourceNotice||uiText('正在加载会话…')}</p>;
  return <UwDocumentScope.Provider value={controlThreadId||null}>
    {confirmClose&&createPortal(<div role="dialog" aria-modal="false" aria-label={uiText('关闭会话交互前确认')} data-tool-window-local-dialog className="uw-close-confirm">
      <p>{uiText('此窗口还有未发送的草稿。关闭前请选择是否保留编辑。')}</p>
      <button type="button" onClick={()=>setConfirmClose(false)}>{uiText('继续编辑')}</button>
      <button type="button" disabled={busy} onClick={()=>{queueClose.discard?.();server?.closeState.discard?.();onRequestClose();}}>{uiText('放弃草稿并关闭')}</button>
    </div>,environment.overlayRoot)}
    <div className="uw-companion is-open">
      <section className="uw-panel" onPointerDownCapture={approvalActivity} onKeyDownCapture={approvalActivity} onInputCapture={approvalActivity} onScrollCapture={approvalActivity} aria-label={uiText('会话交互 · {0}', detail?.session.title??owner.sessionTitle)}>
        {sourceNotice&&<p className="tool-window-notice" role="status">{uiText(sourceNotice)}</p>}
        {!controlThreadId&&!sourceNotice&&<p className="uw-panel-welcome" role="status">{uiText('请先选择一个 Codex 会话。')}</p>}
        {!!controlThreadId&&<div className="uw-supervision-pane">
          {server?server.supervision:<UwSupervision threadId={controlThreadId} sessionTitle={detail?.session.title??owner.sessionTitle} computer={computer} ready={ready} status={currentControls}>
            <CodexInteractions includeQueue={!inlineQueue} onDraftStateChange={reportQueue} onQueueObserved={onQueueObserved} onQueueAccepted={onQueueAccepted} deliveries={deliveries} historyItems={detail?.items} key={controlThreadId} threadId={controlThreadId} active ready={ready} onStatusChange={setControlStatus} queueDrafts={queueDrafts}/>
          </UwSupervision>}
        </div>}
      </section>
    </div>
  </UwDocumentScope.Provider>;
}
