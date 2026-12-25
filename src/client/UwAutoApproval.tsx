import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {CodexAutoApprovalView} from '../shared/codex-interactions';
import {apiPost,errorText} from './api';
import {dispatchSyncEvent} from './sync-events';
const path=(id:string)=>`/api/apps/codex/sessions/${encodeURIComponent(id)}/interactions`;
export function autoApprovalRemaining(view:CodexAutoApprovalView,receivedAt:number,now=Date.now()):number|null{
  if(!view.enabled||!view.nextAt)return null;
  const remaining=Date.parse(view.nextAt)-Date.parse(view.observedAt)-(now-receivedAt);
  return Number.isFinite(remaining)?Math.max(0,Math.ceil(remaining/1000)):null;
}
export function UwAutoApproval({threadId,view,ready}:{threadId:string;view?:CodexAutoApprovalView;ready:boolean}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[,tick]=useState(0);
  const observed=useRef({view,at:Date.now()});if(observed.current.view!==view)observed.current={view,at:Date.now()};
  useEffect(()=>{if(!view?.enabled||!view.nextAt)return;const timer=setInterval(()=>tick(n=>n+1),1000);return()=>clearInterval(timer);},[view?.enabled,view?.nextAt]);
  const change=async()=>{
    setBusy(true);setError('');
    try{await apiPost(path(threadId)+'/auto-approval',{enabled:!view?.enabled});dispatchSyncEvent({type:'session.changed',app:'codex',threadId});}
    catch(e){setError(errorText(e));}finally{setBusy(false);}
  };
  const remaining=view?autoApprovalRemaining(view,observed.current.at):null;
  return <div className="uw-auto-approval">
    <label><input type="checkbox" checked={!!view?.enabled} disabled={(!ready&&!view?.enabled)||!view||busy} onChange={()=>void change()}/>{uiText('30 秒未操作时自动同意')}</label>
    <p>{uiText('仅当前会话的单次命令、文件及本轮权限授权；在会话交互中点击、输入或滚动会重新计时。验证、表单及长期规则仍手动处理。')}</p>
    {view?.enabled&&<p role="status">{remaining===null?uiText('已开启，等待可自动同意的授权。'):remaining>0?uiText('{0} 秒后同意一次；操作 UW 可延后。', remaining):uiText('正在核对授权状态…')}</p>}
    {view?.lastAction&&<p role="status">{view.lastAction.message}</p>}
    {!view&&<small>{uiText('当前主机尚未提供自动同意状态。')}</small>}
    {error&&<p role="alert">{uiText(error)}</p>}
  </div>;
}
/** Report actual UW activity, not polling or background rendering. The host owns the timer. */
export function useUwApprovalActivity(threadId:string,enabled:boolean){
  const throttle=useRef(0),trailing=useRef<ReturnType<typeof setTimeout>|null>(null);
  useEffect(()=>()=>{
    if(trailing.current)clearTimeout(trailing.current);trailing.current=null;throttle.current=0;
    if(threadId)void apiPost(path(threadId)+'/auto-approval',{enabled:false}).catch(()=>{});
  },[threadId]);
  return ()=>{
    if(!enabled||!threadId)return;
    const send=()=>{trailing.current=null;throttle.current=Date.now();void apiPost(path(threadId)+'/activity',{}).then(()=>dispatchSyncEvent({type:'session.changed',app:'codex',threadId})).catch(()=>{});};
    if(Date.now()-throttle.current>=500){if(trailing.current)clearTimeout(trailing.current);send();}
    else if(!trailing.current)trailing.current=setTimeout(send,500);
  };
}
