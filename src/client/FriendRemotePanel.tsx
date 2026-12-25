import {uiText,interfaceLanguage} from './language';
import {useRef,useState} from 'react';
import type {FriendSource,FriendTask} from '../shared/friends';
import {computerStorageKey} from './computer-scope';
import {ApiResponseError,errorText} from './api';
import {friendPost,friendStatus,useFriends} from './friends-client';
import './friends.css';
export function FriendTaskCard({task,onChanged}:{task:FriendTask;onChanged?:()=>void}){
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <article className="friend-task"><header><strong>{task.text}</strong><span className={'friend-badge status-'+task.status}>{uiText(friendStatus[task.status])}</span></header><small>{new Date(task.createdAt).toLocaleString(interfaceLanguage())} · {task.direction==='incoming'?uiText('对方发起 · 在本机执行'):task.source.kind==='dm'?uiText('从好友私信发起'):uiText('来自 ')+task.source.title}</small>
  <details><summary>{uiText('执行详情 · ')}{task.events.length}{uiText(' 条记录')}</summary><ol>{task.events.map(event=><li key={event.id}><span>{{accepted:uiText('已接收'),tool:uiText('工具请求'),result:uiText('执行回执'),assistant:uiText('Agent 答复'),usage:uiText('模型报告用量'),status:uiText('状态')}[event.type]}</span><pre>{event.text}</pre></li>)}</ol></details>
  {['running','unknown','interrupted'].includes(task.status)&&<button type="button" disabled={busy} onClick={async()=>{setBusy(true);try{await friendPost('/tasks/'+task.id+'/stop',{});onChanged?.();}catch(e){setError(errorText(e));}finally{setBusy(false);}}}>{uiText('停止本次操作')}</button>}{error&&<p role="alert">{uiText(error)}</p>}
 </article>;
}
export function FriendRemotePanel({source,peerId,expanded=false}:{source:FriendSource;peerId?:string;expanded?:boolean}){
 const {data,error,refresh}=useFriends();const storageKey=computerStorageKey('butler:friend-target:'+source.kind+':'+source.id);
 const [target,setTarget]=useState(()=>{if(peerId)return peerId;try{return localStorage.getItem(storageKey)??'';}catch{return '';}}),[text,setText]=useState(''),[busy,setBusy]=useState(false),[failure,setFailure]=useState('');const request=useRef<{id:string;text:string;target:string}|null>(null);
 const tasks=data?.tasks.filter(t=>t.direction==='outgoing'&&t.source.kind===source.kind&&t.source.id===source.id)??[];
 const send=async()=>{if(busy||!target||!text.trim())return;setBusy(true);setFailure('');const submitted=text.trim();if(!request.current||request.current.text!==submitted||request.current.target!==target)request.current={id:crypto.randomUUID(),text:submitted,target};try{await friendPost('/'+target+'/tasks',{id:request.current.id,source,text:submitted});setText('');request.current=null;await refresh();}catch(e){if(e instanceof ApiResponseError&&e.status<500)request.current=null;setFailure(errorText(e));await refresh();}finally{setBusy(false);}};
 return <details className="friend-remote" open={expanded||undefined}><summary>{uiText('遥控好友电脑 ')}<small>{uiText('任务与回执留在此会话')}</small></summary><div className="friend-remote-content">
  <label>{uiText('操作哪台电脑')}<select aria-label={uiText('操作哪台电脑')} value={target} disabled={busy||!!peerId} onChange={e=>{setTarget(e.target.value);request.current=null;try{localStorage.setItem(storageKey,e.target.value);}catch{}}}><option value="">{uiText('本机 · 继续使用原会话')}</option>{data?.friends.map(peer=><option key={peer.id} value={peer.id}>{peer.name}</option>)}</select></label>
  {target&&<><p className="friend-muted">{uiText('远程任务使用这台电脑登录的 Codex 会员。仅发送这里填写的任务内容，原会话的模型与历史保持原设置。')}</p><textarea aria-label={uiText('远程任务要求')} rows={3} value={text} onChange={e=>setText(e.target.value)} placeholder={uiText('告诉 agent 要在好友电脑上做什么…')}/><button type="button" className="friend-primary" disabled={busy||!text.trim()||!data?.friends.some(f=>f.id===target)} onClick={()=>void send()}>{busy?uiText('正在连接…'):uiText('交给 agent 执行')}</button></>}
  {!data?.friends.length&&!error&&<p>{uiText('先到“云舱 → 好友”添加另一台电脑。')}</p>}{(error||failure)&&<p role="alert">{uiText(failure||error)}</p>}
  {tasks.map(task=><FriendTaskCard key={task.id} task={task} onChanged={()=>void refresh()}/>)}
 </div></details>;
}
