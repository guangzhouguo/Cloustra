import {interfaceLanguage, uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {AgentSessions,AgentGuidance,AgentSession,AgentActivity} from '../shared/agent-session';
import {apiGet,apiPost,ApiResponseError,errorText} from './api';
import {computerStorageKey} from './computer-scope';
import './agent-sessions.css';

type Intent={requestId:string;sessionId:string;commandId?:string;text:string};
const isSummary=(a:AgentActivity)=>a.kind==='summary'||a.kind==='message'&&a.summarySource==='agent-progress';
const summaryLabel=(a:AgentActivity)=>a.summarySource==='agent-progress'?'进度摘要 · Agent 公开说明':'思考摘要 · 模型原生';
const activityText=(a:AgentActivity)=>a.summarySource==='agent-progress'?a.text.replace(/^\[进度摘要\]\s*/,''):a.text;
const receiptLabel=(g:AgentGuidance)=>g.state==='delivered'?(g.delivery==='active-turn'?'已送入当前轮':'已带入后续轮次输入'):g.state==='queued'?'已收到，等待安全交接点':g.state==='dispatching'?'正在发送，等待回执':g.state==='unknown'?'发送结果未知，不会自动重发':'未送达';
const statusLabel=(s:string)=>({queued:'等待执行',dispatching:'正在启动',acked:'执行中',completed:'已完成',failed:'未完成',unknown:'待核对',received:'已收到',planning:'规划中',expert:'执行中',reviewing:'验收中',cancelled:'已停止',active:'执行中',working:'执行中',review:'待验收',accepted:'已验收',stopped:'已停止'}[s]??s);
function restore(key:string):Intent|null{try{const v=JSON.parse(localStorage.getItem(key)??'null');return v&&typeof v.requestId==='string'&&typeof v.sessionId==='string'&&typeof v.text==='string'&&v.text.length<=3000?v:null;}catch{return null;}}
export function AgentSessionsPanel({taskId,active,supported,readOnly=false}:{taskId:string;active:boolean;supported:boolean;readOnly?:boolean}){
 const storageKey=computerStorageKey('butler:agent-guidance:'+taskId),path='/api/agent-tasks/'+taskId;
 const [data,setData]=useState<AgentSessions|null>(null),[selected,setSelected]=useState(''),[drafts,setDrafts]=useState<Record<string,string>>({}),[error,setError]=useState(''),[notice,setNotice]=useState(''),[fresh,setFresh]=useState(false),[busy,setBusy]=useState(false),[reload,setReload]=useState(0),[pending,setPending]=useState<Intent|null>(()=>restore(storageKey));
 const lock=useRef(false);
 useEffect(()=>{
  if(!active||!supported)return;
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,loading=false,delay=15000;
  const read=async()=>{
   if(stopped||loading||document.visibilityState==='hidden')return;loading=true;
   try{const view=await apiGet<AgentSessions>(path+'/sessions');if(stopped)return;delay=view.sessions.some(s=>['acked','dispatching','planning','reviewing','expert','working'].includes(s.status))?5000:30000;setData(view);setFresh(true);setError('');setSelected(old=>view.sessions.some(s=>s.id===old)?old:view.sessions.find(s=>s.guidance.mode==='active-turn')?.id??view.sessions[0]?.id??'');}
   catch(e){if(!stopped){setFresh(false);setError(errorText(e));}}
   finally{loading=false;if(!stopped)timer=setTimeout(()=>void read(),delay);}
  };
  const visible=()=>{clearTimeout(timer);if(document.visibilityState!=='hidden')void read();};
  void read();document.addEventListener('visibilitychange',visible);
  return()=>{stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
 },[active,supported,path,reload]);
 function savePending(value:Intent|null){setPending(value);try{if(value)localStorage.setItem(storageKey,JSON.stringify(value));else localStorage.removeItem(storageKey);}catch{/* The server still deduplicates this request during the current view. */}}
 async function send(intent:Intent){
  if(lock.current||readOnly||!active)return;lock.current=true;setBusy(true);setError('');savePending(intent);
  try{
   const receipt=await apiPost<AgentGuidance>(path+'/guidance',intent);savePending(null);setNotice(receiptLabel(receipt)+'。送达不代表 Agent 已采纳，请结合后续执行核对。');
   setDrafts(old=>old[intent.sessionId]?.trim()===intent.text?{...old,[intent.sessionId]:''}:old);setReload(v=>v+1);
  }catch(e){setError(errorText(e));if(e instanceof ApiResponseError&&[400,403,404,409,429].includes(e.status)){savePending(null);setNotice('此次请求未获确认，请核对所属会话与原回执后再决定。');}else setNotice('发送状态待核对。请核对原请求，不要另发相同内容。');}
  finally{lock.current=false;setBusy(false);}
 }
 if(!supported)return <section className="agent-sessions" aria-label={uiText('Agent 会话')}><h4>{uiText('Agent 会话')}</h4><p>{uiText('当前宿主尚不支持会话观察，请更新宿主后使用。')}</p></section>;
 const session=data?.sessions.find(s=>s.id===selected),draft=drafts[selected]??'',disabled=readOnly||!active||!fresh||busy||!!pending||navigator.onLine===false;
 const latestSummary=session?.turns.at(-1)?.activities.findLast(isSummary);
 return <section className="agent-sessions" aria-label={uiText('Agent 会话')}><div className="agent-sessions-heading"><div><h4>{uiText('Agent 会话')}</h4><p>{uiText('查看公开思考摘要与执行进度，及时补充引导。')}</p></div><button className="button" disabled={busy||!active} onClick={()=>setReload(v=>v+1)}>{uiText('刷新会话')}</button></div>
  {error&&<p role="alert">{uiText(error)}{uiText(' · 当前记录可能已过期。')}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  {pending&&<div className="agent-guidance-pending"><p>{uiText('有一条发送请求等待核对，核对使用同一个请求编号。')}</p><blockquote>{pending.text}</blockquote><button className="button" disabled={busy||readOnly} onClick={()=>void send(pending)}>{uiText('核对原请求')}</button></div>}
  {!data&&!error&&<p role="status">{uiText('正在读取会话…')}</p>}{data?.warnings.map(w=><p key={w}>{w}</p>)}
  {!!data?.sessions.length&&<div className="agent-sessions-layout"><nav aria-label={uiText('Agent 会话列表')}>{data.sessions.map(s=><button className="agent-session-choice" key={s.id} aria-pressed={selected===s.id} onClick={()=>setSelected(s.id)}><strong>{s.label}</strong><span>{s.provider} · {uiText(statusLabel(s.status))}</span><small>{s.turns.length}{uiText(' 个执行轮次')}{s.guidance.mode==='active-turn'?uiText(' · 可补充引导'):''}</small></button>)}</nav>
   {session&&<div className="agent-session-detail"><div className="agent-session-heading"><strong>{session.label}</strong><span>{session.provider} · {uiText(statusLabel(session.status))}</span></div><p>{session.objective}</p>{session.threadId&&<details><summary>{uiText('会话标识')}</summary><code>{session.threadId}</code></details>}
    {latestSummary&&<div className="agent-session-latest"><strong>{uiText('最新')}{uiText(summaryLabel(latestSummary))}</strong><p>{activityText(latestSummary).slice(0,1200)}{activityText(latestSummary).length>1200?uiText('…（下方执行过程可查看）'):''}</p></div>}
    <form className="agent-guidance-form" onSubmit={e=>{e.preventDefault();if(!disabled&&draft.trim()&&session.guidance.mode!=='unavailable')void send({requestId:crypto.randomUUID(),sessionId:session.id,...(session.guidance.commandId?{commandId:session.guidance.commandId}:{}),text:draft.trim()});}}>
     <label>{uiText('补充引导')}<textarea aria-label={uiText('补充引导')} value={draft} maxLength={3000} rows={3} onChange={e=>setDrafts(old=>({...old,[selected]:e.target.value}))} placeholder={uiText('例如：先检查缓存失效原因，再继续修改。')} disabled={busy||readOnly||session.guidance.mode==='unavailable'}/></label>
     <p>{session.guidance.mode==='active-turn'?uiText('发送到当前 Codex 轮次；不会更改项目范围、权限或预算。'):session.guidance.mode==='next-cycle'?uiText('进入现有持续任务队列，在安全交接点带入下一轮；受原轮次与预算限制。'):session.guidance.reason}</p>
     {session.guidance.mode!=='unavailable'&&<button className="button primary" disabled={disabled||!draft.trim()}>{uiText('发送补充引导')}</button>}
    </form>
    <SessionTurns key={session.id} session={session}/>
   </div>}
  </div>}
 </section>;
}
function SessionTurns({session}:{session:AgentSession}){
 const [earlier,setEarlier]=useState(false),turns=earlier?session.turns:session.turns.slice(-1);
 return <><div className="agent-session-history"><h5>{uiText('执行过程')}</h5>{session.turns.length>1&&<button className="button" aria-expanded={earlier} onClick={()=>setEarlier(v=>!v)}>{earlier?uiText('只看最新一轮'):uiText('查看之前 ')+(session.turns.length-1)+uiText(' 轮')}</button>}</div>
  {!session.turns.length&&<p>{uiText('尚未开始执行轮次。')}</p>}{turns.map(turn=><article className="agent-session-turn" key={turn.id}><header><strong>{uiText('第 ')}{session.turns.indexOf(turn)+1}{uiText(' 轮 · ')}{uiText(statusLabel(turn.status))}</strong><time>{new Date(turn.createdAt).toLocaleString(interfaceLanguage())}</time></header>
   {!turn.activities.some(isSummary)&&<p className="agent-session-muted">{uiText('此轮没有公开思考摘要；可查看已有计划、消息及结果。')}</p>}
   <ol className="agent-session-stream">{turn.activities.map(a=><li key={a.id} data-kind={isSummary(a)?'summary':a.kind}><span>{isSummary(a)?summaryLabel(a):{summary:uiText('思考摘要'),message:uiText('执行消息'),plan:uiText('执行计划 / 验收方案'),tool:uiText('工具状态')}[a.kind]}{!a.complete?(turn.status==='acked'?uiText(' · 更新中'):uiText(' · 过程片段')):''}</span><div>{activityText(a)}</div>{a.truncated&&<small>{uiText('内容过长，仅保留摘要片段。')}</small>}</li>)}</ol>
   {!!turn.guidance.length&&<div className="agent-guidance-receipts"><h5>{uiText('引导回执')}</h5>{turn.guidance.map(g=><div key={g.id}><strong>{receiptLabel(g)}</strong><p>{g.text}</p></div>)}</div>}
   {turn.output&&<details><summary>{uiText('本轮输出')}</summary><pre>{turn.output}</pre></details>}
  </article>)}
 </>;
}
