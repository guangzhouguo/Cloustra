import {uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {HistorySearchTarget} from '../shared/history-search';
import type {SessionHistoryPage} from '../shared/types';
import {apiGet,errorText,getAccessSignal} from './api';
import {readHistorySearchContext} from './history-search-context';
import {UwDocumentScope} from './uw-document-client';
import {SessionConversation} from './SessionConversation';
import {sessionItemKey} from '../shared/session-sync';
import {SearchHighlight} from './town/OfficeHistorySearch';
/** A separate, bounded original-history window. Never inserts disjoint pages into the live cache. */
export function HistorySearchView({target,active,onClose}:{target:HistorySearchTarget;active:boolean;onClose:()=>void}){
 const [page,setPage]=useState<SessionHistoryPage|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0),[positioned,setPositioned]=useState(false);const root=useRef<HTMLDivElement>(null),earlier=useRef<AbortController|null>(null);
 useEffect(()=>{if(!active)return;if(page){setBusy(false);return;}const controller=new AbortController(),access=getAccessSignal(),signal=AbortSignal.any([controller.signal,access]);access.addEventListener('abort',onClose,{once:true});setBusy(true);setError('');
  void readHistorySearchContext(target,apiGet,signal).then(value=>{if(!signal.aborted){setPage(value);setPositioned(false);}}).catch(cause=>{if(!signal.aborted)setError(errorText(cause));}).finally(()=>{if(!signal.aborted)setBusy(false);});return()=>{controller.abort();access.removeEventListener('abort',onClose);};
 },[target.requestId,retry,active]);
 useEffect(()=>()=>earlier.current?.abort(),[target.requestId,active]);
 useLayoutEffect(()=>{if(!page||positioned||!active||!root.current)return;const key=sessionItemKey({id:target.itemId,turnId:target.turnId});const node=Array.from(root.current.querySelectorAll<HTMLElement>('[data-session-item-key]')).find(node=>node.dataset.sessionItemKey===key);if(!node){setError('原记录暂未呈现，请重新搜索。');return;}
  node.classList.add('session-search-target');
  for(let p=node.parentElement;p&&p!==root.current;p=p.parentElement)if(p instanceof HTMLDetailsElement)p.open=true;
  const id=requestAnimationFrame(()=>{for(let p=node.parentElement;p&&p!==root.current;p=p.parentElement)if(p.hasAttribute('data-conversation-scroll'))p.scrollTop+=node.getBoundingClientRect().top-p.getBoundingClientRect().top-12;const viewport=root.current?.closest('.main-body');if(viewport)viewport.scrollTop+=node.getBoundingClientRect().top-viewport.getBoundingClientRect().top-(root.current?.querySelector('.session-search-navigation')?.getBoundingClientRect().height??44)-12;setPositioned(true);});return()=>cancelAnimationFrame(id);
 },[page,active,positioned,target]);
 const older=async()=>{if(!page?.nextCursor||busy||!active)return;earlier.current?.abort();const controller=new AbortController();earlier.current=controller;const signal=AbortSignal.any([controller.signal,getAccessSignal()]),viewport=root.current?.closest('.main-body'),height=viewport?.scrollHeight??0,top=viewport?.scrollTop??0;setBusy(true);setError('');try{const next=await apiGet<SessionHistoryPage>(`/api/workspace/sessions/${encodeURIComponent(target.sessionId)}/history?${new URLSearchParams({before:page.nextCursor,limit:'200'})}`,signal);signal.throwIfAborted();if(next.threadId!==target.nativeThreadId||!Array.isArray(next.items)||next.nextCursor===page.nextCursor)throw Error('历史记录来源或位置已变化。');const keys=new Set(page.items.map(sessionItemKey));setPage({...next,items:[...next.items.filter(item=>!keys.has(sessionItemKey(item))),...page.items]});requestAnimationFrame(()=>{if(viewport&&!signal.aborted)viewport.scrollTop=top+viewport.scrollHeight-height;});}catch(cause){if(!signal.aborted)setError(errorText(cause));}finally{if(!signal.aborted)setBusy(false);}};
 return <div ref={root} className="session-search-view" aria-label={uiText('搜索定位的原会话历史')}><div className="session-search-navigation"><strong>{uiText('历史位置')}</strong><button type="button" className="button" onClick={onClose}>{uiText('返回最新消息')}</button></div><div className="session-search-toolbar"><p>{uiText('正在查看主机保存的原会话记录。')}</p><div className="session-search-preview">{uiText('命中片段：')}<SearchHighlight text={target.snippet} query={target.query}/></div>{busy&&<p role="status">{uiText('正在读取原消息…')}</p>}{error&&<p role="alert">{uiText(error)}<button type="button" onClick={()=>{setPage(null);setRetry(n=>n+1);}}>{uiText('重试定位')}</button></p>}{page?.hasMore&&<button type="button" className="button" disabled={busy} onClick={()=>void older()}>{uiText('加载这个位置之前的消息')}</button>}</div>{page&&<UwDocumentScope.Provider value={target.nativeThreadId}><SessionConversation items={page.items} application="codex"/></UwDocumentScope.Provider>}</div>;
}
