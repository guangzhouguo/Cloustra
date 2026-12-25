import {uiText} from './language';
import type {ToolWindowCloseState} from './tool-window-state';
import {useCallback,useLayoutEffect} from 'react';
import {useToolWindowEnvironment} from './tool-window-environment';
import {nativeDiscussionRows} from './uw-native-history';
import {useEffect,useRef,useState} from 'react';
import type {UwChatGptView} from '../shared/uw-chatgpt';
import {ApiResponseError,apiGet,apiPost,errorText} from './api';
import {MessageContent} from './message-content';
import {Icon} from './icons';
import {ChatGptDrafts,chatGptPath,dispatchChatGpt,validateChatGptView} from './uw-chatgpt-client';
import {subscribeSyncEvents} from './sync-events';
import './uw-chatgpt.css';
import {openChatGptBrowser} from './chatgpt-browser-navigation';

/** State is keyed by App Session UUID, including drafts and in-flight receipts. */
export function UwChatGpt({sessionId,nativeThreadId,active,ready,onDraftStateChange}:{sessionId?:string;nativeThreadId?:string;active:boolean;ready:boolean;onDraftStateChange?:(state:ToolWindowCloseState)=>void}){
  const {document,window}=useToolWindowEnvironment();
 const [resolved,setResolved]=useState<{nativeId:string;sessionId:string}|null>(null),[resolveError,setResolveError]=useState('');
 const [selecting,setSelecting]=useState(false),[view,setView]=useState<UwChatGptView|null>(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[,render]=useState(0);
 const drafts=useRef(new ChatGptDrafts());
 const scroll=useRef<HTMLDivElement>(null),following=useRef(true);
 const id=sessionId||(resolved&&resolved.nativeId===nativeThreadId?resolved.sessionId:'');
 useEffect(()=>{
  if(!active||!ready||sessionId||!nativeThreadId)return;
  const controller=new AbortController();setResolveError('');
  void apiGet<{sessionId:string}>(`/api/workspace/codex/sessions/${encodeURIComponent(nativeThreadId)}/settings`,controller.signal).then(result=>{if(!controller.signal.aborted)setResolved({nativeId:nativeThreadId,sessionId:result.sessionId});}).catch(e=>{if(!controller.signal.aborted)setResolveError(errorText(e));});
  return()=>controller.abort();
 },[sessionId,nativeThreadId,active,ready,refresh]);
 useEffect(()=>{
  if(!id||!active||!ready)return;
  let disposed=false,inFlight=false,again=false,controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  const visible=()=>!disposed&&!document.hidden&&navigator.onLine!==false;
  const poll=async()=>{
   if(!visible())return;if(inFlight){again=true;return;}
   clearTimeout(timer);inFlight=true;again=false;const read=new AbortController();controller=read;
   try{const next=validateChatGptView(id,await apiGet<UwChatGptView>(chatGptPath(id),read.signal));if(!disposed&&!read.signal.aborted){drafts.current.reconcile(next);setView(next);setError('');render(x=>x+1);}}
   catch(e){if(!disposed&&!read.signal.aborted){
     // An unavailable feature is actionable even when transient local polls are quiet.
     const disabled=e instanceof ApiResponseError&&e.status===503&&e.message.startsWith('当前主机尚未启用 UW ChatGPT');
     setError(disabled?e.message:errorText(e));
   }}
   finally{inFlight=false;if(visible())timer=setTimeout(()=>void poll(),again?0:1200);}
  };
  const wake=()=>{if(!visible()){clearTimeout(timer);controller?.abort();return;}void poll();};
  const unsubscribe=subscribeSyncEvents('session',nativeThreadId??'*',wake);
  window.addEventListener('online',wake);window.addEventListener('offline',wake);window.addEventListener('pageshow',wake);document.addEventListener('visibilitychange',wake);
  void poll();return()=>{disposed=true;controller?.abort();clearTimeout(timer);unsubscribe();window.removeEventListener('online',wake);window.removeEventListener('offline',wake);window.removeEventListener('pageshow',wake);document.removeEventListener('visibilitychange',wake);};
 },[id,nativeThreadId,active,ready,refresh,document,window]);
 const current=view?.sessionId===id?view:null,draft=drafts.current.get(id),working=current?.requests.find(r=>r.status==='queued'||r.status==='running');
 useEffect(()=>{following.current=true;},[id]);
 useEffect(()=>{if(following.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[current]);
 const discard=useCallback(()=>{drafts.current.discard(id);render(v=>v+1);},[id]);
 useLayoutEffect(()=>{onDraftStateChange?.({dirty:!!draft.text.trim()||!!draft.attempt,busy:draft.pending||selecting,discard});},[onDraftStateChange,draft.text,draft.attempt,draft.pending,selecting,discard]);
 const changed=()=>setRefresh(v=>v+1);
 const send=async()=>{
  if(!id||!ready||current?.connection.source!=='native-desktop'||!current.connection.configured||selecting||working||draft.pending)return;
  const attempt=drafts.current.begin(id,crypto.randomUUID());render(v=>v+1);
  try{drafts.current.accept(attempt,await dispatchChatGpt(attempt));changed();}catch(e){drafts.current.fail(attempt,errorText(e));}finally{render(v=>v+1);}
 };
 return <section className="uw-gpt" aria-label={uiText('ChatGPT 独立讨论')}>
  <div className="uw-gpt-scroll" ref={scroll} onScroll={e=>{const el=e.currentTarget;following.current=el.scrollHeight-el.scrollTop-el.clientHeight<80;}}>
   <p className="uw-gpt-note">{uiText('当前 Session 的独立 GPT 讨论。参考主会话与这里的聊天记录；讨论和摘要保存在主机，不自动发送给 Codex 或 ZCode。')}</p>
   <button type="button" className="button" disabled={!id||!ready} onClick={()=>openChatGptBrowser(id)}>{uiText('在云舱浏览器连接 ChatGPT')}</button>
   {current?.native?<div className="uw-gpt-connection">
    <p>{uiText('使用主机已登录的 ChatGPT。')}</p>
    <label>{uiText('原生会话')}<select aria-label={uiText('原生会话')} disabled={!ready||!current.native.available||selecting||(!current.native.canRecover&&current.requests.some(r=>r.source==='native-desktop'&&r.nativeDelivery!=='not-sent'))} value={current.native.threadId??(current.native.mode==='work'?'new-work':current.native.mode==='chat'?'new-chat':'')} onChange={e=>{
     const value=e.target.value;if(!value)return;setSelecting(true);setError('');
     void apiPost(chatGptPath(id)+'/native',value==='new-work'?{kind:'new-work'}:value==='new-chat'?{kind:'new-chat'}:{kind:'existing',threadId:value}).then(changed).catch(e=>setError(errorText(e))).finally(()=>setSelecting(false));
    }}><option value="">{uiText('选择已有会话…')}</option>
     {current.native.threadId&&!current.native.choices.some(c=>c.id===current.native!.threadId)&&<option value={current.native.threadId}>{current.native.title}</option>}
     {current.native.choices.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
     <option value="new-chat" disabled={!current.native.canCreateChat||!!current.native.canRecover}>{current.native.canCreateChat?uiText('新建普通 Chat（首次发送时创建）'):uiText('新建普通 Chat（需先验证连接）')}</option>
     {current.native.canCreateWork&&!current.native.canRecover&&<option value="new-work">{uiText('新建云端 ChatGPT Work（首次发送时创建）')}</option>}
    </select></label>
    <small>{current.native.mode==='work'?uiText('此讨论使用云端 ChatGPT Work，独立于本地主会话的桌面模式。'):current.native.mode==='chat'?uiText('此讨论使用普通 Chat；后续消息会进入同一会话。'):uiText('选择后将续聊同一个原生会话；列表包含主机最近的 ChatGPT 会话。')}</small>
    {!current.native.mode&&<small>{uiText('普通 Chat 新建需先验证连接；也可直接选择已有会话续聊。')}</small>}

    {current.native.reason&&<p role="status">{current.native.reason}</p>}
    {current.native.busy&&<p role="status">{uiText('原生会话正在回复，完成后可继续发送。')}</p>}
    {current.native.hasMore&&<small>{uiText('正在同步更早的原生聊天记录，当前显示部分历史。')}</small>}
   </div>:current&&<p role="status">{uiText('此主机版本尚未接通原生 ChatGPT 发送，请等待主机更新。草稿会保留。')}</p>}
   {current?.context&&<p className="uw-gpt-note" role="status">{uiText('主机已同步 ')}{current.context.messageCount}{uiText(' 条主会话消息 · ')}{current.context.complete?uiText('完整可见对话'):current.context.note}</p>}
   {current?.context?.memory&&<p className="uw-gpt-note">{current.context.memory.mainSummarized+current.context.memory.chatSummarized>0?uiText('本次使用历史摘要（主会话 {0} 条、ChatGPT 讨论 {1} 条）及近期原文。完整记录仍保存在主机。', current.context.memory.mainSummarized, current.context.memory.chatSummarized):uiText('当前历史在容量内，使用可读取的原文。')}</p>}
   {!ready&&<p role="status">{uiText('主机暂时不可连接；草稿仍在此页，尚未发送。')}</p>}
   {(!current&&!error&&!resolveError)&&<p role="status">{uiText('正在读取主机上的讨论…')}</p>}
   {(error||resolveError)&&<p className="uw-inline-error" role="alert">{uiText(error||resolveError)}<button type="button" onClick={changed}>{uiText('重新读取')}</button></p>}
   {!current?.requests.length&&current&&<p>{uiText('选好原生会话后即可发送。主会话仅作为讨论资料；这里的回复单独保存在主机。')}</p>}
   {current&&nativeDiscussionRows(current).map(request=><div className="uw-gpt-turn" key={request.id}>
    <article className="uw-gpt-user"><strong>{request.source==='local-mcp'?uiText('讨论问题'):uiText('你')}</strong><MessageContent text={request.text}/></article>
    <article className="uw-gpt-assistant"><strong>{request.source==='local-mcp'?uiText('本地 Agent'):'ChatGPT'}</strong>{request.reply&&<MessageContent text={request.reply}/>}
     {request.source==='local-mcp'&&<small>{uiText('通过本地主机工具写回；未同步到主会话。')}</small>}
     {request.context&&<small>{request.context.includedMessageCount!==undefined?request.context.includedMessageCount===0?uiText('主会话没有新增或修改，本次未重复附带历史。'):(request.context.changedMessageCount??0)>request.context.includedMessageCount?uiText('主会话有 {0} 条新增或修改；本次摘录其中 {1} 条，其余未附带。', request.context.changedMessageCount, request.context.includedMessageCount):uiText('本次补充 {0} 条主会话内容（原文、摘要或摘录）。', request.context.includedMessageCount):uiText('本次参考 {0} 条主会话消息', request.context.messageCount)}{request.context.includedMessageCount!==0&&<> · {request.context.complete?uiText('可读取的对话'):uiText('部分历史')}{!request.context.complete&&`：${request.context.note}`}</>}</small>}
     {request.contextMode&&<small>{request.contextMode==='incremental'?request.context?.includedMessageCount===0?uiText('继续同一个原生会话，仅发送当前问题。'):uiText('已接续上轮，本次仅发送新增消息。'):request.source==='native-desktop'?uiText('首次附带可读取的主会话资料，后续只同步变化。'):uiText('已使用主机记忆建立本轮上下文。')}</small>}
     {request.status==='completed'&&request.error&&<small>{uiText(request.error)}</small>}
     {request.status!=='completed'&&<p role="status">{request.status==='queued'?uiText('已由主机接收，准备回复'):request.status==='running'?request.error||uiText('原生 ChatGPT 正在回复…'):request.status==='stopped'?uiText('已停止；此段未完成回复不参与下次讨论。'):request.error||uiText('回复未完成。')}</p>}
    </article>
   </div>)}
  </div>
  <form className="uw-gpt-composer" onSubmit={e=>{e.preventDefault();void send();}}>
   {draft.error&&<p className="uw-inline-error" role="alert">{uiText(draft.error)}</p>}
   <textarea rows={2} aria-label={uiText('向 ChatGPT 提问')} placeholder={uiText('与 ChatGPT 讨论当前会话…')} value={draft.text} onChange={e=>{drafts.current.edit(id,e.target.value);render(v=>v+1);}} disabled={!id}/>
   {working&&current?.native?<p role="status">{uiText('等待回复…')}</p>:working?<button type="button" title={uiText('停止回复')} aria-label={uiText('停止回复')} disabled={!ready} onClick={()=>void apiPost(chatGptPath(id)+`/requests/${working.id}/stop`,{}).then(changed).catch(e=>setError(errorText(e)))}><Icon name="stop" size={20}/><span>{uiText('停止回复')}</span></button>:<button type="submit" title={uiText('发送')} aria-label={draft.pending?uiText('发送中'):uiText('发送')} disabled={!id||!ready||current?.connection.source!=='native-desktop'||!current.connection.configured||selecting||draft.pending||!draft.text.trim()}><Icon name={draft.pending?'refresh':'arrow'} size={20}/><span>{draft.pending?uiText('发送中'):uiText('发送')}</span></button>}
  </form>
 </section>;
}
