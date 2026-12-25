import {uiText,interfaceLanguage} from '../language';
import {useEffect,useState,type ReactNode} from 'react';
import {apiGet,errorText,getAccessSignal} from '../api';
import {officeHistorySearchKey,runOfficeHistorySearch,type OfficeSearchHit,type OfficeSearchState,type SearchSession} from './office-history-search';
import './office-history-search.css';
export function SearchHighlight({text,query}:{text:string;query:string}){const lower=text.toLocaleLowerCase(),needle=query.toLocaleLowerCase(),parts:ReactNode[]=[];let at=0,index=needle?lower.indexOf(needle): -1;while(index>=0){parts.push(text.slice(at,index),<mark key={index}>{text.slice(index,index+query.length)}</mark>);at=index+query.length;index=lower.indexOf(needle,at);}parts.push(text.slice(at));return <>{parts}</>;}

type SearchProps={sessions:SearchSession[];query:string;onOpen:(hit:OfficeSearchHit,query:string)=>void};
export function OfficeHistorySearch({connected,...props}:SearchProps&{connected:boolean}){
 if(!connected)return <p className="office-history-search-note" role="status">{uiText('连接主机后可搜索会话正文。')}</p>;
 // Each query and set of source threads owns its own pagination, even when a directory refreshes.
 return <HistoryMatches key={officeHistorySearchKey(props.sessions,props.query)} {...props}/>;
}

function HistoryMatches({sessions,query,onOpen}:SearchProps){
 const [request,setRequest]=useState<{previous?:OfficeSearchState;paused?:boolean}>({});
 const [{state,busy,error},setResult]=useState<{state:OfficeSearchState|null;busy:boolean;error:string}>({state:null,busy:true,error:''});
 const byId=new Map(sessions.map(s=>[s.id,s]));
 useEffect(()=>{
  const controller=new AbortController(),access=getAccessSignal(),signal=AbortSignal.any([controller.signal,access]);
  const revoked=()=>setResult({state:null,busy:false,error:''});
  access.addEventListener('abort',revoked,{once:true});
  setResult({state:request.previous??null,busy:!request.paused,error:''});
  const timer=request.paused?undefined:setTimeout(()=>{
   void runOfficeHistorySearch(sessions,query,{
    read:apiGet,signal,previous:request.previous,
    onProgress:state=>{if(!signal.aborted)setResult({state,busy:true,error:''});}
   }).then(state=>{
    if(!signal.aborted)setResult({state,busy:false,error:''});
   }).catch(error=>{
    if(!signal.aborted)setResult({state:null,busy:false,error:errorText(error)});
   });
  },request.previous?0:300);
  return()=>{clearTimeout(timer);controller.abort();access.removeEventListener('abort',revoked);};
 },[request]);

 return <section className="office-history-results" aria-label={uiText('会话正文搜索结果')} aria-busy={busy}>
  <p role="status">
   {busy?uiText('正在搜索正文…'):request.paused&&state?uiText('已停止'):null}
   {state&&<> {uiText('正文匹配 {0} 条 · 已检查 {1} 条记录', state.hits.length, state.scanned)}</>}
  </p>
  {state&&busy&&state.remaining.length>0&&<button type="button" className="town-secondary" onClick={()=>setRequest({previous:state,paused:true})}>{uiText('停止搜索')}</button>}
  {error&&<p role="alert">{uiText(error)}</p>}
  {state?.hits.map(hit=><button type="button" className="office-history-hit" key={JSON.stringify([hit.sessionId,hit.turnId,hit.itemId])}
   aria-label={uiText('在 {0} 中定位命中记录', byId.get(hit.sessionId)?.title??uiText('会话'))} onClick={()=>onOpen(hit,query)}>
   <strong>{byId.get(hit.sessionId)?.title??uiText('会话')}</strong>
   <small>{hit.role==='user'?uiText('你'):hit.role==='assistant'?uiText('助手'):uiText('处理记录')}{hit.timestamp?' · '+new Date(hit.timestamp).toLocaleString(interfaceLanguage()):''}</small>
   <span><SearchHighlight text={hit.snippet} query={query}/></span>
   <small>{uiText('打开原会话并定位 ↗')}</small>
  </button>)}
  {state&&Object.entries({...state.notes,...state.errors}).map(([id,note])=><p className="office-history-search-note" key={id}>{byId.get(id)?.title??uiText('会话')}：{uiText(note)}</p>)}
  {state&&!busy&&state.remaining.length>0&&<button type="button" className="town-secondary" onClick={()=>setRequest({previous:state})}>{uiText('继续搜索更早记录')}</button>}
  {state?.partial&&!busy&&state.hits.length===0&&state.remaining.length===0&&<p>{uiText('部分会话正文暂不可读取。')}</p>}
  {!busy&&(error||state&&Object.keys(state.errors).length>0)&&<button type="button" onClick={()=>setRequest({})}>{uiText('重试搜索')}</button>}
 </section>;
}
