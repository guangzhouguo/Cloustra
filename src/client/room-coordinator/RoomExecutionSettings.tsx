import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import type {RoomView} from '../../shared/room-coordinator';
import {apiGet,apiPost,errorText} from '../api';
import {dispatchSyncEvent} from '../sync-events';
import './room-main.css';

/** The inline settings and the floating UW edit the same host-owned room value. */
export function RoomExecutionSettings({sessionId,ready}:{sessionId:string;ready:boolean}){
 const [view,setView]=useState<RoomView|null>(null),[value,setValue]=useState('10'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 const latest=useRef<RoomView|null>(null),dirty=useRef(false),expectedLimit=useRef<number|undefined>(undefined),mounted=useRef(false),generation=useRef(0);
 const accept=(next:RoomView)=>{
  if(next.room.mainSessionId!==sessionId||next.detail.session.id!==sessionId||next.detail.session.provider!=='deepseek')throw Error('房间设置来源不匹配。');
  if(latest.current&&next.room.revision<latest.current.room.revision)return;
  latest.current=next;setView(next);if(!dirty.current){expectedLimit.current=next.room.executionSessionLimit;setValue(String(next.room.executionSessionLimit??10));}
 };
 useEffect(()=>{
  mounted.current=true;generation.current++;latest.current=null;dirty.current=false;expectedLimit.current=undefined;setView(null);setValue('10');setError('');setSaved(false);setBusy(false);
  const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const load=async()=>{try{const next=await apiGet<RoomView>(`/api/workspace/sessions/${sessionId}/coordination`,abort.signal);if(!abort.signal.aborted)accept(next);}catch(cause){if(!abort.signal.aborted)setError(errorText(cause));}finally{if(!abort.signal.aborted)timer=setTimeout(()=>void load(),2500);}};
  if(ready)void load();
  return()=>{mounted.current=false;generation.current++;abort.abort();clearTimeout(timer);};
 },[sessionId,ready]);
 const supported=typeof view?.room.executionSessionLimit==='number';
 const valid=/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)>=1;
 const save=async()=>{
  const before=latest.current;if(!ready||busy||!supported||!valid||!before)return;
  const limit=Number(value),version=generation.current;setBusy(true);setError('');setSaved(false);
  try{
   const next=await apiPost<RoomView>(`/api/workspace/sessions/${sessionId}/coordination/actions`,{requestId:crypto.randomUUID(),revision:before.room.revision,action:'set-execution-limit',executionSessionLimit:limit,expectedExecutionSessionLimit:expectedLimit.current});
   if(!mounted.current||generation.current!==version)return;
   if(next.room.executionSessionLimit!==limit)throw Error('主机尚未确认此房间的设置，请刷新后核对。');
   accept(next);dirty.current=false;expectedLimit.current=latest.current!.room.executionSessionLimit;setValue(String(expectedLimit.current));
   const confirmed=latest.current!.room.executionSessionLimit===limit;setSaved(confirmed);
   if(!confirmed)setError('此房间的设置已在其他窗口更新，请核对当前值。');
   dispatchSyncEvent({type:'session.changed',app:'codex',threadId:sessionId});
  }catch(cause){if(mounted.current&&generation.current===version)setError(errorText(cause));}finally{if(mounted.current&&generation.current===version)setBusy(false);}
 };
 const reload=async()=>{
  if(!ready||busy)return;const version=generation.current;setBusy(true);setError('');setSaved(false);
  try{const next=await apiGet<RoomView>(`/api/workspace/sessions/${sessionId}/coordination`);if(!mounted.current||generation.current!==version)return;accept(next);dirty.current=false;expectedLimit.current=latest.current!.room.executionSessionLimit;setValue(String(expectedLimit.current??10));}
  catch(cause){if(mounted.current&&generation.current===version)setError(errorText(cause));}finally{if(mounted.current&&generation.current===version)setBusy(false);}
 };
 return <form className="room-execution-settings" onSubmit={event=>{event.preventDefault();void save();}}>
  <label>{uiText('执行会话上限')}<input type="number" inputMode="numeric" min="1" max={Number.MAX_SAFE_INTEGER} step="1" value={value} disabled={!ready||busy||!supported} onChange={event=>{if(!dirty.current)expectedLimit.current=latest.current?.room.executionSessionLimit;dirty.current=true;setValue(event.target.value);setSaved(false);}}/></label>
  <p>{uiText('默认 10 个，分别保存在每个房间。调整上限不会删除已有会话与历史。')}</p>
  {!ready&&<p role="status">{uiText('连接恢复后可以修改此房间的设置。')}</p>}
  {view&&!supported&&<p role="status">{uiText('当前主机尚不支持修改执行会话上限。')}</p>}
  {!view&&ready&&!error&&<p role="status">{uiText('正在读取房间设置…')}</p>}
  {supported&&!valid&&<p role="status">{uiText('请输入大于或等于 1 的整数。')}</p>}
  {error&&<p role="alert">{uiText(error)}</p>}
  <div className="button-row"><button className="button primary" disabled={!ready||busy||!supported||!valid}>{busy?uiText('处理中…'):uiText('保存房间设置')}</button><button className="button" type="button" disabled={!ready||busy} onClick={()=>void reload()}>{uiText('重新读取房间设置')}</button></div>
  {saved&&<p role="status">{uiText('已保存此房间的设置。')}</p>}
 </form>;
}
