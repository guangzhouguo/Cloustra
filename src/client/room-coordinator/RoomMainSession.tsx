import {uiText} from '../language';
import {useVisibleReply} from '../use-visible-reply';
import {SessionTitle} from '../SessionActivityTabs';
import {WorkspaceToolbarSection} from '../WorkspaceToolbar';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import type {RoomAction,RoomTask,RoomView} from '../../shared/room-coordinator';
import type {SessionHistoryPage,SessionItem} from '../../shared/types';
import {sessionItemKey} from '../../shared/session-sync';
import {apiGet,apiPost,errorText} from '../api';
import {ErrorNotice,Message} from '../components';
import {SetupDialog} from '../SetupCenter';
import {Icon} from '../icons';
import {useWorkspaceSessionDrafts} from '../workspace-session-drafts';
import {workspaceSessionCache} from '../workspace-session-cache';
import {useConversationScroll,useSessionScrollMemory} from '../useConversationScroll';
import {subscribeSyncEvents} from '../sync-events';
import {useOptionalToolWindows} from '../ToolWindows';
import {useRegisterToolWindowSource} from '../tool-window-sources';
import {computerBasePath} from '../computer-scope';
import {MagicSpace} from '../MagicSpace';
import {CompanionLauncher} from '../CompanionLauncher';

import {MessageContent} from '../message-content';
import {RoomExecutionSettings} from './RoomExecutionSettings';
import {roomConversationEntries} from './room-conversation';
import './room-main.css';

const workingStates=new Set<RoomTask['state']>(['queued','dispatching','running']);
type OlderHistory={snapshot:string;pages:number;items:SessionItem[];before:string|null};
type Props={session:AppWorkspaceSession;active:boolean;ready:boolean;onMenu?:()=>void;onOpenSession:(id:string)=>Promise<void>};

/** One managed App Session, shared by project, room and office entry points. */
export function RoomMainSession({session,active,ready,onMenu,onOpenSession}:Props){
 const [cache]=useState(workspaceSessionCache),[view,setView]=useState<RoomView|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[settingsOpen,setSettingsOpen]=useState(false);
 const [workersOpen,setWorkersOpen]=useState(false),[history,setHistory]=useState<OlderHistory|null>(null),[requestedPages,setRequestedPages]=useState(0);
 const scrollMemory=useSessionScrollMemory();
 const drafts=useWorkspaceSessionDrafts(),draft=drafts.current.get(session.id),scroll=useConversationScroll('room:'+session.id,active,scrollMemory);
 const refresh=useRef<()=>void>(()=>{}),mounted=useRef(true),latestRevision=useRef(-1);
 const windows=useOptionalToolWindows(),owner={computerBase:computerBasePath(),threadId:session.id,sessionTitle:session.title};
 useRegisterToolWindowSource(session.id,session.title,'room');
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const acceptView=useCallback((next:RoomView)=>{
  const {detail}=next;
  if(detail.session.id!==session.id||detail.session.provider!=='deepseek')throw Error('房间主会话身份不匹配。');
  if(next.room.revision<latestRevision.current)return;
  latestRevision.current=next.room.revision;
  // This snapshot is authoritative: the host can remove obsolete routing notices.
  cache.remember(detail);setView(next);
  const attempt=drafts.current.get(session.id).attempt;
  if(attempt&&detail.items.some(i=>i.role==='user'&&i.id===attempt.requestId&&i.text===attempt.text)){
   drafts.current.acceptStored(attempt,{requestId:attempt.requestId,received:true});drafts.update(n=>n+1);
  }
 },[cache,drafts,session.id]);
 useEffect(()=>{
  if(!active||!ready)return;
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined,flight=false,again=false;
  const load=async()=>{if(abort.signal.aborted)return;if(flight){again=true;return;}clearTimeout(timer);flight=true;
   try{
    const next=await apiGet<RoomView>(`/api/workspace/sessions/${session.id}/coordination`,abort.signal);
    if(!abort.signal.aborted){acceptView(next);setError('');}
   }catch(cause){if(!abort.signal.aborted)setError(errorText(cause));}
   finally{flight=false;if(!abort.signal.aborted){timer=setTimeout(()=>void load(),again?100:2500);again=false;}}
  };
  refresh.current=()=>void load();void load();const unsubscribe=subscribeSyncEvents('session','*',()=>void load());
  return()=>{abort.abort();clearTimeout(timer);unsubscribe();refresh.current=()=>{};};
 },[session.id,active,ready,acceptView]);

 const detail=view?.detail,firstCursor=detail?.historyPage?.hasMore?detail.historyPage.before:null;
 useVisibleReply(detail??null,scroll.viewport,active);
 const snapshot=firstCursor?`${firstCursor}/${detail?.totalItems}/${view?.room.revision}`:'';
 const older=history?.snapshot===snapshot?history:null;
 const cursor=older?older.before:firstCursor,loadedPages=older?.pages??0;
 const loadingOlder=!!cursor&&requestedPages>loadedPages;
 const {preparePrepend}=scroll;
 useEffect(()=>{
  if(!active||!ready||!loadingOlder||!cursor)return;
  const abort=new AbortController();
  void apiGet<SessionHistoryPage>(`/api/workspace/sessions/${session.id}/history?before=${encodeURIComponent(cursor)}&limit=100`,abort.signal).then(page=>{
   if(abort.signal.aborted)return;
   if(page.threadId!==session.id||page.hasMore&&(!page.nextCursor||page.nextCursor===cursor))throw Error('历史来源或位置不匹配。');
   preparePrepend();
   setHistory({snapshot,pages:loadedPages+1,items:[...page.items,...older?.items??[]],before:page.hasMore?page.nextCursor:null});
  }).catch(cause=>{if(!abort.signal.aborted){setError(errorText(cause));setRequestedPages(loadedPages);}});
  return()=>abort.abort();
 },[active,ready,session.id,cursor,loadingOlder,loadedPages,older,snapshot,preparePrepend]);

 const send=async()=>{if(!ready||draft.pending||!draft.text.trim())return;let attempt;
  try{attempt=drafts.current.begin(session.id,crypto.randomUUID());drafts.update(n=>n+1);const receipt=await apiPost<{requestId:string;received:boolean}>(`/api/workspace/sessions/${session.id}/coordination/messages`,{requestId:attempt.requestId,text:attempt.text});drafts.current.acceptStored(attempt,receipt);}
  catch(cause){if(attempt)drafts.current.fail(attempt,errorText(cause),true);else setError(errorText(cause));}
  finally{drafts.update(n=>n+1);refresh.current();}
 };
 const action=async(action:RoomAction['action'],taskId?:string,choice?:Pick<RoomAction,'messageId'|'sessionId'>)=>{
  if(!view||busy||!ready)return;setBusy(true);setError('');
  try{const next=await apiPost<RoomView>(`/api/workspace/sessions/${session.id}/coordination/actions`,{requestId:crypto.randomUUID(),revision:view.room.revision,action,...choice,...(taskId?{taskId}:{})});if(mounted.current)acceptView(next);}
  catch(cause){if(mounted.current)setError(errorText(cause));}finally{if(mounted.current)setBusy(false);refresh.current();}
 };
 const open=async(id:string)=>{setWorkersOpen(false);try{await onOpenSession(id);}catch(cause){setError(errorText(cause));}};
 const items=[...new Map([...older?.items??[],...detail?.items??[]].map(item=>[item.id,item])).values()];
 const tasks=view?.tasks??[],working=tasks.filter(t=>workingStates.has(t.state));
 const attention=tasks.filter(t=>t.state==='waiting'||t.state==='failed'||t.state==='unknown');
 const renderMessage=(item:SessionItem)=><div key={item.id} data-session-item-key={sessionItemKey(item)} data-conversation-key={item.id}><Message message={item} application="butler" assistantName={item.roomReplyContext?'执行会话 · '+item.roomReplyContext.executorTitle:item.id.startsWith('worker:')||(item.id.startsWith('result:')&&item.assistantPhase)?'执行会话':'房间主会话'}/></div>;
 return <section className="room-main" aria-label={uiText('房间主会话')}>
  <WorkspaceToolbarSection active={active}><header className="topbar">{onMenu&&<button className="icon-button mobile-menu" aria-label={uiText('打开会话目录')} onClick={onMenu}><Icon name="menu"/></button>}<div className="topbar-title"><SessionTitle id={session.id} title={session.title}/></div>
   {!!tasks.length&&<button className="button room-workers-toggle" aria-haspopup="dialog" onClick={()=>setWorkersOpen(true)}>{uiText('执行会话')}</button>}
   {windows&&<button className="icon-button" aria-label={uiText('会话设置')} title={uiText('会话设置')} onClick={()=>windows.open({kind:'session-settings',owner})}><Icon name="sessions"/></button>}
   <button className="icon-button" aria-label={uiText('房间设置')} onClick={()=>setSettingsOpen(true)}><Icon name="settings"/></button>
   <button className="icon-button" aria-label={uiText('刷新主会话')} onClick={()=>refresh.current()}><Icon name="refresh"/></button>
  </header></WorkspaceToolbarSection>
  <div className="room-main-history" ref={scroll.viewportRef}><div className="room-main-content" ref={scroll.contentRef}>
   {(error||view?.room.error)&&<ErrorNotice>{error||view?.room.error}</ErrorNotice>}
   {!ready&&<p role="status">{uiText('连接恢复后可以继续发送，当前草稿已保留。')}</p>}
   {view&&!view.configured&&<p role="status">{view.detail.session.capabilities.reason||uiText('房间连接尚未就绪。')}</p>}
   {!!view?.failedRequests&&<p role="status">{view.failedRequests}{uiText(' 条请求未能处理，原文已保存。')}</p>}
   {(!!view?.room.error||!!view?.failedRequests)&&<div className="button-row"><button className="button" disabled={busy||!ready} onClick={()=>void action('retry')}>{uiText('重试')}</button>{view.room.error.includes('模型连接已改变')&&<button className="button" disabled={busy||!ready} onClick={()=>void action('bind-model')}>{uiText('使用新连接继续此房间')}</button>}</div>}
   {cursor&&<button className="button" disabled={loadingOlder||!ready} onClick={()=>setRequestedPages(loadedPages+1)}>{loadingOlder?uiText('加载中…'):uiText('加载更早消息')}</button>}
   {view&&!items.length&&<p className="room-main-empty">{uiText('还没有对话。')}</p>}
   <div className="session-history synced-conversation">{roomConversationEntries(items).map(entry=>{
    if('item'in entry)return renderMessage(entry.item);
    const shown=new Set<string>();
    return <section className="room-exchange" data-room-question-id={entry.id} key={entry.id}>{renderMessage(entry.question)}{entry.replies.map(reply=>{
     const context=reply.roomReplyContext!,key=JSON.stringify([context.taskId,context.appSessionId]),show=!shown.has(key);shown.add(key);
     const texts=new Set([entry.question.text.trim(),...entry.replies.map(item=>item.text.trim())]);
     const excerpts=context.excerpts.filter(excerpt=>{const text=excerpt.text.trim();if(!text||texts.has(text))return false;texts.add(text);return true;});
     const preview=excerpts[0]?.text.trim().replace(/\s+/g,' ')??'',short=preview.length>180?preview.slice(0,180)+'…':preview;
     return <div key={reply.id}>{show&&<aside className="room-execution-context" aria-label={uiText('执行背景 · ')+context.executorTitle}>
      <div><strong>{context.executorTitle}</strong><span>{uiText('执行会话')}</span>{context.appSessionId&&<button className="button" onClick={()=>void open(context.appSessionId!)}>{uiText('打开原会话')}</button>}</div>
      {excerpts.length>0&&<details><summary><span>{uiText('相关原文摘录')}</span><span className="room-context-preview">{short}</span></summary>{excerpts.map((excerpt,index)=><blockquote key={excerpt.id+':'+index}><header><span>{excerpt.sourceTitle}</span><small>{excerpt.role==='user'?uiText('原提问'):excerpt.role==='assistant'?uiText('原回复'):uiText('参考资料')}</small></header><MessageContent text={excerpt.text}/></blockquote>)}</details>}
     </aside>}{renderMessage(reply)}</div>;
    })}</section>;
   })}</div>
   {view?.room.status==='routing'?<p className="room-routing" role="status"><span className="office-loading-spinner"/>{uiText('正在处理… ')}<button className="button" disabled={!ready||busy} onClick={()=>void action('stop')}>{uiText('停止')}</button></p>
    :!!view?.pendingRequests&&<p className="room-routing" role="status">{view.pendingRequests}{uiText(' 条消息等待处理。')}</p>}
   {!!working.length&&<p className="room-routing" role="status"><span className="office-loading-spinner"/>{working.length===1?uiText('执行中…'):uiText('{0} 项工作正在执行…', working.length)}</p>}
   {attention.map(task=><div className="room-attention" role="status" key={task.id}>
    <span>{task.executorTitle||task.title} · {task.state==='waiting'?uiText('等待回答或审批'):task.error||(task.state==='unknown'?uiText('投递结果待确认'):uiText('执行失败'))}</span>
    {task.appSessionId&&<button className="button" onClick={()=>void open(task.appSessionId!)}>{task.state==='waiting'?uiText('待回答 · 打开原会话'):uiText('打开执行会话')}</button>}
    {task.state==='failed'&&<button className="button" disabled={busy||!ready} onClick={()=>void action('retry',task.id)}>{uiText('重试')}</button>}
   </div>)}
  </div></div>
  {scroll.paused&&<div className="conversation-jump-row"><button onClick={scroll.jumpToLatest}>{uiText('↓ 回到最新')}</button></div>}
  <form className="room-main-composer" onSubmit={event=>{event.preventDefault();void send();}}>
   {draft.error&&<p role="status">{uiText(draft.error)}{uiText(' 再次发送会核对同一请求。')}</p>}
   <textarea aria-label={uiText('给房间主会话发送消息')} placeholder={uiText('发送消息…')} value={draft.text} onChange={event=>{drafts.current.edit(session.id,event.target.value);drafts.update(n=>n+1);}} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing&&matchMedia('(pointer:fine)').matches){event.preventDefault();void send();}}} rows={2}/>
   <button className="button primary" disabled={!ready||!view?.configured||draft.pending||!draft.text.trim()}>{draft.pending?uiText('提交中…'):uiText('发送')}</button>
  </form>
  {active&&workersOpen&&<SetupDialog title={uiText('执行会话')} onClose={()=>setWorkersOpen(false)}><ul className="room-workers">{tasks.map(task=><li key={task.id}>
   <strong>{task.title}</strong>{task.executorTitle&&task.executorTitle!==task.title&&<span>{task.executorTitle}</span>}
   {task.state==='queued'&&task.queueReason&&<small>{task.queueReason}</small>}
   <div className="button-row">
    {task.appSessionId&&<button className="button" onClick={()=>void open(task.appSessionId!)}>{uiText('打开执行会话')}</button>}
    {task.state==='manual'&&<button className="button" disabled={busy||!ready} onClick={()=>void action('resume',task.id)}>{uiText('交回管理')}</button>}
    {(workingStates.has(task.state)||task.state==='waiting'||task.state==='unknown')&&<button className="button" disabled={busy||!ready||task.stopRequested} onClick={()=>void action('stop',task.id)}>{task.stopRequested?uiText('正在停止…'):uiText('停止执行')}</button>}
   </div>
  </li>)}</ul></SetupDialog>}
  {active&&settingsOpen&&<SetupDialog title={uiText('房间设置')} onClose={()=>setSettingsOpen(false)}><RoomExecutionSettings sessionId={session.id} ready={ready}/></SetupDialog>}
  {windows&&<MagicSpace threadId={session.id} sessionTitle={session.title} active={active} ready={ready} open={false} onOpenChange={value=>{if(value)windows.open({kind:'magic-space',owner});}} onSelectSession={()=>onMenu?.()} launcherOnly renderLauncher={(dropHandlers,dragging)=><CompanionLauncher visible={active} dragging={dragging} dropHandlers={dropHandlers} onMagic={()=>windows.open({kind:'magic-space',owner})}/>}/>}
 </section>;
}
