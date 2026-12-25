import {agentNotice,uiText} from './language';
import {useToolWindowEnvironment} from './tool-window-environment';
import {useEffect,useMemo,useRef,useState,type ComponentProps} from 'react';
import {isSessionAgent} from '../shared/agent-workspace';
import type {AgentSessionSettings as Settings,AgentSessionSettingsUpdate,CollaborationHandling,WorkspaceAgent} from '../shared/agent-workspace';
import {CodexSessionSettings} from './CodexSessionSettings';
import {apiGet,apiPost,errorText,ApiResponseError} from './api';
import {createSyncScheduler,reuseSyncValue} from './session-sync';
import {dispatchSyncEvent,subscribeSyncEvents} from './sync-events';

const path=(id:string)=>`/api/workspace/codex/sessions/${encodeURIComponent(id)}/settings`;
const policies:Record<CollaborationHandling,string>={execute_reply:'执行且回复',execute_wait_reply:'执行待回复',no_execute:'不执行'};
function invalid():never{throw Error('会话设置不匹配，请重新读取。');}
export function validateAgentSettings(threadId:string,value:unknown):Settings{
  const view=value as Settings;
  if(!view||view.threadId!==threadId||![view.sessionId,view.projectId,view.title].every(x=>typeof x==='string'&&x.length>0)||!Number.isSafeInteger(view.revision)||view.revision<0||!isSessionAgent(view.agent)||!Object.hasOwn(policies,view.collaboration)||typeof view.collaborationConnected!=='boolean'||!Array.isArray(view.agents))invalid();
  const seen=new Set<string>();
  for(const agent of view.agents){
    if(!agent||!isSessionAgent(agent.id)||seen.has(agent.id)||typeof agent.name!=='string'||!agent.name||typeof agent.available!=='boolean'||agent.reason!==undefined&&typeof agent.reason!=='string')invalid();
    seen.add(agent.id);
  }
  if(!view.agents.some(agent=>agent.id===view.agent&&agent.available))invalid();
  return view;
}
export async function submitAgentSettings(before:Settings,body:AgentSessionSettingsUpdate,post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,20000)):Promise<Settings>{
  validateAgentSettings(before.threadId,before);
  if(body.revision!==before.revision||body.agent===undefined&&body.collaboration===undefined||body.agent&&!before.agents.some(agent=>agent.id===body.agent&&agent.available)||body.collaboration&&!Object.hasOwn(policies,body.collaboration))invalid();
  const result=validateAgentSettings(before.threadId,await post(path(before.threadId),body));
  const agent=body.agent??before.agent,collaboration=body.collaboration??before.collaboration;
  const revision=before.revision+Number(agent!==before.agent||collaboration!==before.collaboration);
  if(result.sessionId!==before.sessionId||result.projectId!==before.projectId||result.agent!==agent||result.collaboration!==collaboration||result.revision!==revision)invalid();
  return result;
}
export function createAgentSettingsReader(threadId:string,read:(path:string,signal:AbortSignal)=>Promise<unknown>=(path,signal)=>apiGet(path,signal,10000)){
  let generation=0;
  return {invalidate:()=>{generation++;},read:async(signal:AbortSignal)=>{
    const current=++generation,value=await read(path(threadId),signal);
    signal.throwIfAborted();if(generation!==current)throw new DOMException('Settings read superseded','AbortError');
    return validateAgentSettings(threadId,value);
  }};
}
type ChoiceProps={view:Settings|null;disabled:boolean};
export function AgentChoice({view,disabled,onChange}:ChoiceProps&{onChange:(agent:WorkspaceAgent)=>void}){
  return <label><span>Agent</span><select aria-label="Agent" disabled={disabled||!view} value={view?.agent??'codex'} onChange={event=>onChange(event.target.value as WorkspaceAgent)}>
    {!view&&<option value="codex">GPT</option>}
    {view?.agents.map(agent=><option key={agent.id} value={agent.id} disabled={!agent.available} title={agent.reason&&agentNotice(agent.reason)}>{agent.id==='codex'?'GPT':agent.name}{!agent.available?`（${agent.reason?agentNotice(agent.reason):uiText('暂不可用')}）`:''}</option>)}
  </select></label>;
}
export function CollaborationChoice({view,disabled,onChange}:ChoiceProps&{onChange:(policy:CollaborationHandling)=>void}){
  return <label><span>{uiText('协作处理方式')}</span><select aria-label={uiText('协作处理方式')} disabled={disabled||!view} value={view?.collaboration??''} onChange={event=>onChange(event.target.value as CollaborationHandling)}>
    {!view&&<option value="" disabled>{uiText('读取设置…')}</option>}
    {Object.entries(policies).map(([value,label])=><option key={value} value={value}>{uiText(label)}</option>)}
  </select></label>;
}

/** App preferences are scoped to a stable mapping; native model controls retain their own validation. */
export function AgentSessionSettings(props:ComponentProps<typeof CodexSessionSettings>){
  const {document,window}=useToolWindowEnvironment();
  const {threadId,active,online,archived}=props;
  const [view,setView]=useState<Settings|null>(null),[fresh,setFresh]=useState(false),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const enabled=(active||busy)&&online&&!archived,reader=useMemo(()=>createAgentSettingsReader(threadId),[threadId]);
  const epoch=useRef(0),scope=useRef(threadId),saving=useRef(false),uncertain=useRef(false),refresh=useRef(()=>{});scope.current=threadId;
  useEffect(()=>{
    const current=++epoch.current;
    setFresh(false);setBusy(false);setError('');setNotice('');saving.current=false;uncertain.current=false;
    if(!enabled)return ()=>{epoch.current++;reader.invalidate();};
    const foreground=()=>!document.hidden&&navigator.onLine!==false;
    const scheduler=createSyncScheduler({intervalMs:5000,active:foreground,run:async signal=>{
      if(saving.current)return;
      try{
        const next=await reader.read(signal);
        if(epoch.current!==current||saving.current||!foreground())return;
        setView(previous=>reuseSyncValue(previous,next));setFresh(true);setError('');
        if(uncertain.current){uncertain.current=false;setBusy(false);setNotice('');}
      }catch(cause){
        if(epoch.current!==current||signal.aborted||cause instanceof Error&&cause.name==='AbortError')return;
        setFresh(false);setError(cause instanceof ApiResponseError&&[404,503].includes(cause.status)?'当前后台暂未提供 Agent 设置，模型和强度仍可使用。':errorText(cause));
      }
    }});
    const changed=()=>{reader.invalidate();setFresh(false);if(foreground())scheduler.trigger(true);};
    const unsubscribe=subscribeSyncEvents('session',threadId,()=>scheduler.trigger());
    refresh.current=()=>scheduler.trigger(true);
    document.addEventListener('visibilitychange',changed);window.addEventListener('pageshow',changed);window.addEventListener('online',changed);window.addEventListener('offline',changed);
    scheduler.trigger(true);
    return ()=>{epoch.current++;reader.invalidate();scheduler.stop();unsubscribe();refresh.current=()=>{};document.removeEventListener('visibilitychange',changed);window.removeEventListener('pageshow',changed);window.removeEventListener('online',changed);window.removeEventListener('offline',changed);};
  },[threadId,enabled,reader,document,window]);
  const scoped=view?.threadId===threadId?view:null,disabled=!enabled||!fresh||busy;
  const change=async(update:Omit<AgentSessionSettingsUpdate,'revision'>)=>{
    if(disabled||saving.current||!scoped)return;
    const current=epoch.current,originalThread=threadId;
    reader.invalidate();saving.current=true;setBusy(true);setError('');setNotice('正在保存…');
    try{
      const result=await submitAgentSettings(scoped,{revision:scoped.revision,...update});
      if(current!==epoch.current||scope.current!==originalThread)return;
      setView(result);setFresh(true);setBusy(false);setNotice('会话设置已保存。');
      dispatchSyncEvent({type:'session.changed',app:'codex',threadId:originalThread});
    }catch(cause){
      if(current!==epoch.current||scope.current!==originalThread)return;
      setError(errorText(cause));setFresh(false);setNotice('');
      if(cause instanceof ApiResponseError&&cause.status>=400&&cause.status<500)setBusy(false);
      else uncertain.current=true;
    }finally{if(current===epoch.current&&scope.current===originalThread){saving.current=false;reader.invalidate();refresh.current();}}
  };
  return <div className="agent-session-settings">
    <CodexSessionSettings {...props} showGptMode leadingFields={<AgentChoice view={scoped} disabled={disabled} onChange={agent=>{void change({agent});}}/>} trailingFields={<CollaborationChoice view={scoped} disabled={disabled} onChange={collaboration=>{void change({collaboration});}}/>}/>
    <p className={`codex-session-settings-notice${error?' is-error':''}`} role="status">{uiText(error||notice)}</p>
    {scoped&&!scoped.collaborationConnected&&<p className="codex-session-settings-notice">{uiText('协作偏好已保存，接入其他用户的协作请求后生效。“执行待回复”会保留回复草稿，等待你发送。')}</p>}
  </div>;
}
