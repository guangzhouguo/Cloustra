import {uiText} from './language';
import {CodexSessionRow} from './CodexSessionMenu';
import {readSidebarPages} from './codex-display-pages';
import { useEffect, useRef, useState } from 'react';
import type { CodexSidebar as SidebarData } from '../shared/codex-sidebar';
import type { SessionDetail, SessionSummary } from '../shared/types';
import type { ArchivedFilter } from './application-routing';
import { apiGet, errorText } from './api';
import { Icon } from './icons';
import {CodexCreate,type CodexCreationProps} from './CodexCreate';
import {readRecentSessions,rememberRecentSession,recentCodexSessions} from './recent-sessions';
import type {SessionIndicator} from './session-attention';
import {useSessionAttention} from './use-session-attention';
import {nativeSessionPaused} from './server-session-activity';
import {SessionStatus} from './SessionStatus';
import {createSyncScheduler,reuseSyncValue} from './session-sync';
import {subscribeDirectoryChanges,subscribeSyncEvents} from './sync-events';
import {offlineSession} from './cloud-session';
import './codex-sidebar.css';
import {SessionPendingBadge} from './SessionPendingBadge';

export function visibleProjectThreads(threads:SessionSummary[],expanded:boolean,selectedId:string|null,search:string) {
  return expanded||search.trim()?threads:threads.filter((thread,index)=>index<5||thread.id===selectedId);
}

type Indicators=Record<string,SessionIndicator|undefined>;

export function CodexProjectTree({data,search,selectedId,onSelect,indicators={},creation}:{data:SidebarData;search:string;selectedId:string|null;onSelect:(id:string)=>void;indicators?:Indicators;creation?:CodexCreationProps}) {
  const [closed,setClosed]=useState<Set<string>>(new Set());
  const [expanded,setExpanded]=useState<Set<string>>(new Set());
  const toggle=(id:string,setter:typeof setClosed)=>setter(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});
  const renderThread=(thread:SessionSummary)=> <CodexSessionRow key={thread.id} thread={thread} selected={selectedId===thread.id} onSelect={onSelect} title={`${thread.title}\n${thread.cwd}`}>
    <span>{thread.title||uiText('未命名会话')}</span><SessionPendingBadge count={thread.pendingInteractionCount} threadId={thread.archived?undefined:thread.id}/><SessionStatus state={indicators[thread.id]}/>{thread.archived&&<small>{uiText('归档')}</small>}
  </CodexSessionRow>;
  return <>{data.sections.map(section=><section className={`codex-sidebar-section ${section.kind}`} key={section.id} aria-label={section.name}>
    {!(creation&&section.kind==='projects')&&<h3>{section.kind==='pinned'&&<Icon name="pin" size={12}/>}<span>{section.name}</span></h3>}
    {section.threads.map(renderThread)}
    {section.projects.map(project=>{
      const isClosed=closed.has(project.id)&&!search.trim();
      const shown=visibleProjectThreads(project.threads,expanded.has(project.id),selectedId,search);
      return <div className="codex-project" key={project.id}>
        <div className="codex-project-heading-row"><button className="codex-project-heading" aria-label={uiText('项目 {0}', project.name)} aria-expanded={!isClosed} title={project.rootPaths.join('\n')} onClick={()=>toggle(project.id,setClosed)}>
          <Icon name="folder" size={17}/><span>{project.name}</span><small>{project.count}</small><Icon name="chevron" size={12} style={{transform:isClosed?'none':'rotate(90deg)'}}/>
        </button>
        {creation&&<CodexCreate {...creation} project={project}/>}</div>
        {!isClosed&&<div className="codex-project-threads">{shown.map(renderThread)}
          {shown.length<project.threads.length&&<button className="codex-show-more" onClick={()=>toggle(project.id,setExpanded)}>{uiText('展开显示 · 还有 ')}{project.threads.length-shown.length}{uiText(' 条')}</button>}
          {expanded.has(project.id)&&project.threads.length>5&&!search.trim()&&<button className="codex-show-more" onClick={()=>toggle(project.id,setExpanded)}>{uiText('收起部分会话')}</button>}
          {!project.threads.length&&<p className="codex-project-empty">{uiText('暂无会话')}</p>}
        </div>}
      </div>;
    })}
  </section>)}</>;
}

export function CodexSidebar({eventDriven=false,search,archived,refreshKey,active,selectedId,onSelect,viewedSession=null,offlineThreads,creation}:{eventDriven?:boolean;search:string;archived:ArchivedFilter;refreshKey:number;active:boolean;selectedId:string|null;onSelect:(id:string)=>void;viewedSession?:SessionDetail|null;offlineThreads?:{id:string;title:string}[];creation?:CodexCreationProps}) {
  const [data,setData]=useState<SidebarData|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [recentIds,setRecentIds]=useState(readRecentSessions);
  const attention=useSessionAttention();
  const [,redrawAttention]=useState(0);
  const [visible,setVisible]=useState(()=>typeof document!=='undefined'&&!document.hidden);
  const refresh=useRef(()=>{}),pages=useRef({key:search+'|'+archived,count:1});if(pages.current.key!==search+'|'+archived)pages.current={key:search+'|'+archived,count:1};
  useEffect(()=>{
    const update=()=>setVisible(!document.hidden);
    document.addEventListener('visibilitychange',update);window.addEventListener('pageshow',update);
    return()=>{document.removeEventListener('visibilitychange',update);window.removeEventListener('pageshow',update);};
  },[]);
  useEffect(()=>{
    let changed=false;
    if(data){
      const threads=data.sections.flatMap(section=>[...section.threads,...section.projects.flatMap(project=>project.threads)]);
      changed=attention.observe(threads,data.observedAt);
    }
    changed=attention.markViewed(viewedSession,active&&visible&&viewedSession?.session.id===selectedId)||changed;
    if(changed)redrawAttention(value=>value+1);
  },[data,viewedSession,selectedId,active,visible,attention]);
  useEffect(()=>{if((active||offlineThreads)&&selectedId)setRecentIds(previous=>rememberRecentSession(selectedId,undefined,previous));},[selectedId,active,!!offlineThreads]);
  useEffect(()=>{
    if(!active)return;
    setLoading(true);setError('');
    const scheduler=createSyncScheduler({intervalMs:eventDriven?null:5000,active:()=>!document.hidden&&navigator.onLine!==false,run:async signal=>{
      const query=new URLSearchParams({search,archived});
      try{
        const result=await readSidebarPages(`/api/apps/codex/sidebar?${query}`,pages.current.count,path=>apiGet(path,signal));
        if(!signal.aborted){setData(previous=>reuseSyncValue(previous,result));setError('');}
      }catch(error){if(!signal.aborted)setError(errorText(error));}
      finally{if(!signal.aborted)setLoading(false);}
    }});
    refresh.current=()=>scheduler.trigger(true);
    const changed=()=>scheduler.trigger();
    const unsubscribe=eventDriven?subscribeDirectoryChanges(changed,()=>false):subscribeSyncEvents('session','*',changed);
    const foreground=()=>{if(!document.hidden&&navigator.onLine!==false)scheduler.trigger(true);};
    document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',foreground);window.addEventListener('online',foreground);
    scheduler.trigger(!search.trim());
    return()=>{refresh.current=()=>{};scheduler.stop();unsubscribe();document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',foreground);window.removeEventListener('online',foreground);};
  },[search,archived,active,eventDriven]);
  useEffect(()=>{if(refreshKey)refresh.current();},[refreshKey]);
  const indicators:Indicators=Object.fromEntries((data?.sections??[]).flatMap(section=>[...section.threads,...section.projects.flatMap(project=>project.threads)]).map(thread=>[thread.id,nativeSessionPaused(thread)?'paused':attention.indicator(thread)]));
  const createHeading=creation&&<div className="codex-project-list-heading"><h3>{uiText('项目')}</h3><CodexCreate {...creation} projectOnly/></div>;
  if(offlineThreads){
    const threads=offlineThreads.filter(thread=>archived!=='true'&&thread.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
    const recent=[...threads].sort((a,b)=>{const ai=recentIds.indexOf(a.id),bi=recentIds.indexOf(b.id);return(ai<0?Infinity:ai)-(bi<0?Infinity:bi);}).slice(0,3).map(thread=>offlineSession(thread).session);
    return <div className="codex-sidebar-tree cloud-offline-directory">{createHeading}{!search.trim()&&<CodexRecentSessions threads={recent} selectedId={selectedId} onSelect={onSelect}/>}<h3>{uiText('会话')}</h3>{threads.map(thread=><CodexSessionRow key={thread.id} thread={thread} selected={thread.id===selectedId} onSelect={onSelect}><span>{thread.title}</span></CodexSessionRow>)}{!threads.length&&<p className="sidebar-empty">{uiText('没有已同步的匹配会话。')}</p>}</div>;
  }
  return <div className="codex-sidebar-tree" aria-busy={loading}>
    {createHeading}
    {error&&<p className="sidebar-empty sidebar-error" role="alert">{uiText(error)}</p>}
    {loading&&!data&&<p className="sidebar-empty">{uiText('正在同步 Codex 分类…')}</p>}
    {data&&<>{!search.trim()&&<CodexRecentSessions threads={recentCodexSessions(data,recentIds)} selectedId={selectedId} onSelect={onSelect} indicators={indicators}/>}<CodexProjectTree data={data} search={search} selectedId={selectedId} onSelect={onSelect} indicators={indicators} creation={creation}/>
      {!data.total&&!loading&&<p className="sidebar-empty">{uiText('没有匹配的会话。')}</p>}
      <p className="codex-sidebar-note" title={data.note}>{data.loaded}{uiText(' 条会话 · ')}{data.source==='codex-local-state'?uiText('Codex 原分类'):uiText('按本地工作目录分组')}</p>
      {data.nextCursor&&<button type="button" disabled={loading} onClick={()=>{pages.current.count++;setLoading(true);refresh.current();}}>{uiText('更多会话')}</button>}
      {data.partial&&<p className="codex-sidebar-note">{data.note}</p>}
    </>}
  </div>;
}

export function CodexRecentSessions({threads,selectedId,onSelect,indicators={}}:{threads:SessionSummary[];selectedId:string|null;onSelect:(id:string)=>void;indicators?:Indicators}){
  if(!threads.length)return null;
  return <section className="codex-recent-sessions" aria-label={uiText('最近使用的会话')}><h3>{uiText('最近使用')}</h3>{threads.map(thread=><CodexSessionRow key={thread.id} thread={thread} selected={thread.id===selectedId} onSelect={onSelect}><Icon name="chat" size={15}/><span>{thread.title||uiText('未命名会话')}</span><SessionPendingBadge count={thread.pendingInteractionCount} threadId={thread.archived?undefined:thread.id}/><SessionStatus state={indicators[thread.id]}/>{thread.archived&&<small>{uiText('归档')}</small>}</CodexSessionRow>)}</section>;
}
