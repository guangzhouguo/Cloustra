import {uiText} from './language';
import {useEffect,useState} from 'react';
import type {BuildInfo,DeveloperStatus,ReleaseInfo} from '../shared/build-info';
import {apiGet,apiPost,errorText} from './api';
import './developer-settings.css';
declare const __BUTLER_BUILD__:BuildInfo|undefined;
const loadedBuild=typeof __BUTLER_BUILD__==='undefined'?null:__BUTLER_BUILD__;
const format=(build:BuildInfo|null)=>build?`${build.version} · ${build.buildId}`:'未提供版本信息';
export function DeveloperPanel({status,loaded,pending,onCapture,onRefresh}:{
 loadedRelease?:ReleaseInfo|null;
 status:DeveloperStatus;loaded:BuildInfo|null;pending:boolean;onCapture:()=>void;onRefresh:()=>void;
}){
 const latest=status.installed;
 const previewReady=!!latest&&status.enabled&&status.selected===latest.buildId;
 const mobileReady=previewReady&&status.previewBuild?.buildId===latest?.buildId;
 const oldPage=!!loaded&&!!latest&&loaded.buildId!==latest.buildId;
 const latestUrl=status.canManage?'/':status.previewUrl;
 return <div className="developer-panel">
  <dl className="developer-builds"><div><dt>{uiText('最新版本')}</dt><dd>{format(latest)}</dd></div></dl>
  <p className="settings-explanation">{uiText('只保留最新预览。更新后，电脑与手机重新打开预览网址即可使用。')}</p>
  {oldPage&&latestUrl&&<p role="status">{uiText('此页面仍是之前打开的版本。')}<a href={latestUrl}>{uiText('重新加载最新版')}</a></p>}
  {status.running&&latest&&status.running.buildId!==latest.buildId&&<p role="status">{uiText('更新已安装，请重启 云舱完成更新。')}</p>}
  <div className="button-row"><button className="button" disabled={pending} onClick={onRefresh}>{uiText('检查更新状态')}</button>
   {status.canManage&&<button className="button" disabled={pending||!latest} onClick={onCapture}>{uiText('更新到最新版本')}</button>}
   {previewReady&&status.canManage&&<a className="button" href="/_developer-preview/" target="_blank" rel="noreferrer">{uiText('打开预览')}</a>}
  </div>
  <h4>{uiText('手机访问 ')}<span className="pill muted">{mobileReady?uiText('手机已同步'):status.previewUrl?uiText('手机版本尚未同步'):uiText('尚未配置')}</span></h4>
  {status.previewUrl?<>
   <div className="developer-address"><a href={status.previewUrl} target="_blank" rel="noreferrer">{status.previewUrl}</a></div>
   <p className="settings-explanation">{uiText('在手机保存此网址。首次使用需配对，已有配对继续有效。')}</p>
   {!mobileReady&&<p role="status">{uiText('尚未确认手机入口使用最新版，请检查更新状态后再使用。')}</p>}
  </>:<p className="settings-explanation">{status.previewNote||uiText('尚未配置手机访问。')}</p>}
 </div>;
}
export function DeveloperSettings({initialOpen=false}:{initialOpen?:boolean}={}){
 const [open,setOpen]=useState(initialOpen),[status,setStatus]=useState<DeveloperStatus|null>(null),[pending,setPending]=useState(false),[error,setError]=useState('');
 const refresh=async()=>{setStatus(await apiGet<DeveloperStatus>('/api/developer/status'));};
 const action=async(run:()=>Promise<unknown>)=>{if(pending)return;setPending(true);setError('');try{await run();await refresh();}catch(cause){setError(errorText(cause));}finally{setPending(false);}};
 useEffect(()=>{if(open)void action(async()=>{});},[open]);
 return <details open={open} className="content-card developer-settings" onToggle={event=>setOpen(event.currentTarget.open)}><summary>{uiText('版本与手机访问')}</summary>
  {status&&<DeveloperPanel status={status} loaded={loadedBuild} pending={pending} onCapture={()=>void action(()=>apiPost('/api/developer/latest',{}))} onRefresh={()=>void action(async()=>{})}/>}
  {pending&&!status&&<p role="status">{uiText('正在读取版本…')}</p>}{error&&<p role="alert">{uiText(error)}</p>}
 </details>;
}
