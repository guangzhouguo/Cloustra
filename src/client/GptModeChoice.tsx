import {uiText} from './language';
import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import {useEffect,useRef,useState} from 'react';
import type {CodexSessionSettingsView} from '../shared/codex-settings';
import type {GptDesktopMode,GptDesktopModeResult,GptDesktopModeView} from '../shared/gpt-desktop-mode';
import {apiGet,apiPost,errorText} from './api';
import {createSyncScheduler} from './session-sync';
const path='/api/apps/codex/desktop-mode';
function validate(value:unknown):GptDesktopModeView{
  const view=value as GptDesktopModeView;
  if(!view||view.scope!=='desktop'||!['work','codex',null].includes(view.mode)||typeof view.canEdit!=='boolean'||(view.canEdit&&view.mode===null)||typeof view.revision!=='string'||!/^[a-f0-9]{64}$/.test(view.revision))throw Error('主机模式尚未确认。');
  return view;
}
/** Old per-thread gptMode values never stand in for the desktop-wide preference. */
export function GptModeChoice({disabled,label='GPT 模式',creating=false}:{mode:CodexSessionSettingsView['gptMode'];disabled:boolean;label?:string;creating?:boolean}){
  const [view,setView]=useState<GptDesktopModeView|null>(null),[fresh,setFresh]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [readError,setReadError]=useState('');
  const generation=useRef(0),mounted=useRef(false),saving=useRef(false),refresh=useRef(()=>{});
  useEffect(()=>{
    mounted.current=true;
    if(creating)return ()=>{mounted.current=false;};
    const active=()=>appIsForeground()&&navigator.onLine!==false;
    const scheduler=createSyncScheduler({intervalMs:5000,active,run:async signal=>{
      if(saving.current)return;
      const current=++generation.current;
      try{
        const next=validate(await apiGet(path,signal,10000));
        if(signal.aborted||!mounted.current||!active()||current!==generation.current||saving.current)return;
        setView(next);setFresh(true);setReadError('');
      }catch(cause){
        if(!signal.aborted&&mounted.current&&current===generation.current){setFresh(false);setReadError(errorText(cause)||'主机模式读取暂时失败');}
      }
    }});
    refresh.current=()=>scheduler.trigger(true);
    const foreground=()=>{generation.current++;setFresh(false);if(active())scheduler.trigger(true);};
    document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',foreground);window.addEventListener(APP_SURFACE_CHANGE,foreground);window.addEventListener('online',foreground);window.addEventListener('offline',foreground);
    scheduler.trigger(true);
    return ()=>{mounted.current=false;generation.current++;scheduler.stop();refresh.current=()=>{};document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',foreground);window.removeEventListener(APP_SURFACE_CHANGE,foreground);window.removeEventListener('online',foreground);window.removeEventListener('offline',foreground);};
  },[creating]);
  const change=async(mode:GptDesktopMode)=>{
    if(disabled||!fresh||!view?.canEdit||saving.current||mode===view.mode)return;
    const current=++generation.current;saving.current=true;setBusy(true);setNotice('正在等待主机确认…');
    try{
      const result=await apiPost(path,{mode,revision:view.revision},20000) as GptDesktopModeResult;
      if(!mounted.current)return;
      if(current!==generation.current||document.hidden||navigator.onLine===false){setFresh(false);setNotice('');return;}
      if(!result||!['updated','unknown'].includes(result.status))throw Error('主机切换结果尚未确认。');
      const next=result.view?validate(result.view):null;
      if(result.status==='updated'&&next?.mode!==mode)throw Error('主机回读的模式与请求不符。');
      setView(next);setFresh(result.status==='updated'&&!!next);
      setNotice(result.status==='updated'?'已同步主机任务模式。':'');
    }catch(cause){if(mounted.current){setFresh(false);setNotice(errorText(cause));}}
    finally{saving.current=false;if(mounted.current){setBusy(false);generation.current++;refresh.current();}}
  };
  return <div className="gpt-mode-status" aria-label={label}>
    <span>{creating?uiText('会话类型'):uiText('主机任务模式')}</span>
    {creating?<p>{uiText('本地 GPT 任务')}</p>:view?.mode?<select aria-label={label} value={view.mode} disabled={disabled||!fresh||!view.canEdit||busy} onChange={event=>{void change(event.target.value as GptDesktopMode);}}><option value="work">ChatGPT Work</option><option value="codex">Codex</option></select>:<p>{uiText('尚未取得桌面的 Work / Codex 模式')}</p>}
    <small>{creating?uiText('创建本地主会话。'):view?.mode?uiText('与主机双向同步，影响主机 GPT 任务。切换时主机打开所选模式首页，原会话和消息保留。'):view?.reason??uiText('连接支持此功能的主机后，自动读取并允许切换。')}</small>
    {!creating&&readError&&<small role="status">{uiText(readError)}</small>}
    {!creating&&(readError||view&&!view.canEdit)&&<button type="button" disabled={disabled||busy} onClick={()=>{generation.current++;setFresh(false);refresh.current();}}>{uiText('重新读取主机模式')}</button>}
    {!creating&&notice&&<small aria-live="polite">{uiText(notice)}</small>}
  </div>;
}
