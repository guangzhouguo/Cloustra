import {uiText} from './language';
import {ComposerSetting} from './ComposerSetting';
import {useToolWindowEnvironment} from './tool-window-environment';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CodexPermissionMode,CodexSessionSettingsView,CodexSessionSettingsUpdate,CodexSessionSettingsResult } from '../shared/codex-settings';
import { apiGet,apiPost,ApiResponseError,ApiTransportError,errorText } from './api';
import { createSyncScheduler,reuseSyncValue } from './session-sync';
import { dispatchSyncEvent,subscribeSyncEvents } from './sync-events';
import './codex-settings.css';
import {GptModeChoice} from './GptModeChoice';
import {effortLabel} from './codex-setting-labels';

const path=(threadId:string)=>`/api/apps/codex/sessions/${encodeURIComponent(threadId)}/settings`;
function invalid():never {throw Error('会话设置与原会话不匹配。');}
type SettingsKind='model'|'effort'|'permissionMode';
const isPermissionMode=(value:unknown):value is CodexPermissionMode=>['read-only','workspace','full-access'].includes(value as string);
const nonempty=(value:unknown):value is string=>typeof value==='string'&&value.length>0;
export function validateCodexSettingsView(threadId:string,value:unknown):CodexSessionSettingsView {
  const view=value as CodexSessionSettingsView;
  if(!view||view.threadId!==threadId||![view.model,view.reasoningEffort].every(value=>value===null||nonempty(value))||typeof view.canEdit!=='boolean'||typeof view.revision!=='string'||!/^[a-f0-9]{64}$/.test(view.revision)||!Array.isArray(view.models))invalid();
  if(view.gptMode!==undefined&&view.gptMode!==null&&!['codex','gptwork'].includes(view.gptMode))invalid();
  if(view.permissions!==undefined){
    const p=view.permissions;
    if(!p||p.mode!==null&&!isPermissionMode(p.mode)||![p.profileId,p.approvalPolicy].every(value=>value===null||nonempty(value))||typeof p.canEdit!=='boolean'||!Array.isArray(p.options))invalid();
    const ids=new Set<string>();
    for(const option of p.options){if(!option||!isPermissionMode(option.id)||!nonempty(option.label)||typeof option.description!=='string'||ids.has(option.id))invalid();ids.add(option.id);}
    if(p.canEdit&&!p.options.length)invalid();
  }
  const models=new Set<string>();
  for(const model of view.models) {
    if(!model||![model.id,model.model,model.displayName,model.defaultReasoningEffort].every(nonempty)||typeof model.description!=='string'||!Array.isArray(model.supportedReasoningEfforts)||models.has(model.model))invalid();
    const efforts=new Set<string>();
    for(const option of model.supportedReasoningEfforts) {
      if(!option||!nonempty(option.reasoningEffort)||typeof option.description!=='string'||efforts.has(option.reasoningEffort))invalid();
      efforts.add(option.reasoningEffort);
    }
    if(!efforts.has(model.defaultReasoningEffort))invalid();models.add(model.model);
  }
  return view;
}
export function buildCodexSettingsUpdate(view:CodexSessionSettingsView,kind:SettingsKind,value:string):CodexSessionSettingsUpdate {
  validateCodexSettingsView(view.threadId,view);
  if(kind==='permissionMode'){
    if(!isPermissionMode(value)||!view.permissions?.canEdit||!view.permissions.options.some(option=>option.id===value))throw Error('当前权限模式不可选择，请刷新。');
    return {permissionMode:value,revision:view.revision};
  }
  if(!view.canEdit)throw Error('此会话当前不能修改模型设置。');
  if(kind==='model') {
    if(!view.models.some(model=>model.model===value))throw Error('当前模型不可选择，请刷新。');
    return {model:value,revision:view.revision};
  }
  const model=view.models.find(model=>model.model===view.model);
  if(!model?.supportedReasoningEfforts.some(option=>option.reasoningEffort===value))throw Error('当前模型不支持所选推理程度。');
  return {effort:value,revision:view.revision};
}
export async function submitCodexSettings(threadId:string,body:CodexSessionSettingsUpdate,post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,20000),before?:CodexSessionSettingsView):Promise<CodexSessionSettingsResult> {
  let expectedModel:string|null|undefined=body.model;
  let expectedEffort:string|null|undefined=body.effort;
  if(before) {
    validateCodexSettingsView(threadId,before);if(before.revision!==body.revision)invalid();
    expectedModel=body.model??before.model;
    if(body.model!==undefined||body.effort!==undefined){
      const selected=before.models.find(model=>model.model===expectedModel);if(!selected)invalid();
      expectedEffort=body.effort??(expectedModel===before.model?before.reasoningEffort:selected.supportedReasoningEfforts.some(option=>option.reasoningEffort===before.reasoningEffort)?before.reasoningEffort:selected.defaultReasoningEffort);
    }else expectedEffort=before.reasoningEffort;
  }
  const result=await post(path(threadId),body) as CodexSessionSettingsResult;
  if(!result||result.threadId!==threadId||!['updated','unknown'].includes(result.status))invalid();
  if(result.settings)validateCodexSettingsView(threadId,result.settings);
  if(result.status==='updated'&&(!result.settings||expectedModel!==undefined&&result.settings.model!==expectedModel||expectedEffort!==undefined&&result.settings.reasoningEffort!==expectedEffort||body.permissionMode!==undefined&&result.settings.permissions?.mode!==body.permissionMode))invalid();
  return result;
}
/** Invalidating when a save begins also invalidates every earlier polling read. */
export function createCodexSettingsReader(threadId:string,read:(path:string,signal:AbortSignal)=>Promise<unknown>=(path,signal)=>apiGet(path,signal,10000)) {
  let generation=0;
  return {invalidate:()=>{generation++;},read:async(signal:AbortSignal):Promise<CodexSessionSettingsView>=>{
    const current=++generation;const result=await read(path(threadId),signal);
    signal.throwIfAborted();if(current!==generation)throw new DOMException('Settings read superseded','AbortError');
    return validateCodexSettingsView(threadId,result);
  }};
}
type SettingsSlots={inline?:boolean;leadingFields?:ReactNode;trailingFields?:ReactNode;showGptMode?:boolean};
export function CodexSessionSettingsFields({view,fresh,online,archived,busy,onChange,fallbackModel,leadingFields,trailingFields,showGptMode,inline,readFailed=false}:{view:CodexSessionSettingsView|null;fresh:boolean;online:boolean;archived:boolean;busy:boolean;onChange:(kind:SettingsKind,value:string)=>void;fallbackModel?:string;readFailed?:boolean}&SettingsSlots) {
  const model=view?.models.find(model=>model.model===view.model);
  const disabled=!view||!fresh||!online||archived||busy||!view.canEdit;
  const configuredModel=view?view.model:fallbackModel??null;
  const effort=view?.reasoningEffort??'';
  const effortKnown=!!model?.supportedReasoningEfforts.some(option=>option.reasoningEffort===effort);
  const readStatus=uiText(archived?'已归档':!online?'离线':readFailed?'读取失败':'正在读取…');
  const permissions=view?.permissions;
  const selectedPermission=permissions?.options.find(option=>option.id===permissions.mode);
  const permissionDisabled=!view||!fresh||!online||archived||busy||!permissions?.canEdit;
  const permissionHint=uiText(permissions?.reason||selectedPermission?.description||(permissions?.profileId
    ?uiText('审批策略：{0}',permissions.approvalPolicy??uiText('未确认'))
    :view&&!permissions?'更新主机后可读取并修改当前会话权限。':''))+uiText(' 修改仅对当前会话后续回合生效。');
  const implicitPermission=inline&&permissions?.profileId===null&&!!selectedPermission;
  return <div className={inline?'composer-setting-group':'codex-session-settings-fields'}>
    {leadingFields}
    {/* Desktop mode has its own confirmed state; a thread model read/save or
        archived thread must not disable an unrelated host-wide preference. */}
    {showGptMode&&<GptModeChoice mode={view?.gptMode} disabled={!online}/>}
    <ComposerSetting label={uiText('模型')} icon={inline?'chip':undefined} value={model?.displayName??configuredModel}><select aria-label={uiText('模型')} disabled={disabled} value={configuredModel??''} onChange={event=>onChange('model',event.target.value)}>
      {!model&&<option value={configuredModel??''} disabled>{configuredModel?`${configuredModel}${view?.models.length?uiText('（当前模型不可选）'):''}`:readStatus}</option>}
      {view?.models.map(option=><option key={option.model} value={option.model} title={uiText(option.description)}>{option.displayName}</option>)}
    </select></ComposerSetting>
    <ComposerSetting label={uiText('思考强度')} icon={inline?'gauge':undefined} value={effortLabel(effort)}><select aria-label={uiText('思考强度')} disabled={disabled||!model} value={effort} onChange={event=>onChange('effort',event.target.value)}>
      {!effortKnown&&<option value={effort} disabled>{effort?`${effortLabel(effort)}${model?uiText('（当前不可选）'):''}`:view?uiText('原会话未提供'):readStatus}</option>}
      {model?.supportedReasoningEfforts.map(option=><option key={option.reasoningEffort} value={option.reasoningEffort} title={uiText(option.description)}>{uiText(effortLabel(option.reasoningEffort))}</option>)}
    </select></ComposerSetting>
    <ComposerSetting label={uiText('权限模式')} className="codex-permission-setting" icon={inline?'shield':undefined} value={selectedPermission?uiText(selectedPermission.label):permissions?.profileId} hint={permissionHint}><select aria-label={uiText('权限模式')} disabled={permissionDisabled} value={implicitPermission?'':permissions?.mode??''} onChange={event=>onChange('permissionMode',event.target.value)}>
      {implicitPermission&&<option value="" disabled>{uiText(selectedPermission.label)}{uiText('（当前默认）')}</option>}
      {!selectedPermission&&<option value={permissions?.mode??''} disabled>{permissions?.profileId?uiText('当前：{0}（自定义或不可选）', permissions.profileId):permissions?.canEdit?uiText('请选择权限模式'):view?uiText('主机未提供权限设置'):readStatus}</option>}
      {permissions?.options.map(option=><option key={option.id} value={option.id} title={uiText(option.description)}>{uiText(option.label)}</option>)}
    </select></ComposerSetting>
    {!inline&&permissions?.profileId===null&&selectedPermission&&<button type="button" className="button" disabled={permissionDisabled} onClick={()=>onChange('permissionMode',selectedPermission.id)}>{uiText('保存当前权限')}</button>}
    {trailingFields}
  </div>;
}

type SettingsSource={threadId:string;active:boolean;online:boolean;archived:boolean;fallbackModel?:string;onBusyChange?:(busy:boolean)=>void};
export type SessionSettingsState=ReturnType<typeof useCodexSettingsState>;

// A live composer and its UW window share the same revision, save lock and reader.
export function useCodexSettingsState({threadId,active,online,archived,fallbackModel,onBusyChange,inline}:SettingsSource & {inline?:boolean}) {
  const {document,window}=useToolWindowEnvironment();
  const [view,setView]=useState<CodexSessionSettingsView|null>(null);
  const [fresh,setFresh]=useState(false);const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');const [error,setError]=useState('');
  const reader=useMemo(()=>createCodexSettingsReader(threadId),[threadId]);
  const refresh=useRef(()=>{});const saving=useRef(false);const uncertain=useRef(false);
  const changed=useRef(false);
  const refreshIfNeeded=useCallback(()=>{
    if(changed.current&&!saving.current){changed.current=false;refresh.current();}
  },[]);
  const epoch=useRef(0);const scope=useRef(threadId);scope.current=threadId;
  const busyCallback=useRef(onBusyChange);busyCallback.current=onBusyChange;
  const enabled=(active||busy)&&online&&!archived;
  useEffect(()=>{
    const current=++epoch.current;let disposed=false;changed.current=false;
    // Capture the original session's callback. A render that switches sessions
    // can replace the callback ref before React cleans up the previous effect.
    const notifyBusy=busyCallback.current;
    setFresh(false);setBusy(false);saving.current=false;uncertain.current=false;notifyBusy?.(false);
    setNotice('');setError('');
    if(!enabled)return ()=>{epoch.current++;reader.invalidate();};
    let foregroundGeneration=0;
    const foregroundActive=()=>!document.hidden&&navigator.onLine!==false;
    const scheduler=createSyncScheduler({intervalMs:inline?null:5000,active:foregroundActive,run:async signal=>{
      if(saving.current)return;
      changed.current=false;
      const foreground=foregroundGeneration;
      try {
        const next=await reader.read(signal);
        if(disposed||epoch.current!==current||foreground!==foregroundGeneration||!foregroundActive()||saving.current)return;
        setView(previous=>reuseSyncValue(previous,next));setFresh(true);setError('');
        if(uncertain.current){uncertain.current=false;setBusy(false);notifyBusy?.(false);setNotice('');}
      } catch(cause) {
        if(!disposed&&!signal.aborted&&!(cause instanceof Error&&cause.name==='AbortError')){
          changed.current=true;
          // A transient read failure does not invalidate the last confirmed
          // revision. Writes still carry that revision to the native service.
          const transient=cause instanceof ApiTransportError||cause instanceof ApiResponseError&&(cause.status>=500||cause.status===408||cause.status===429);
          if(!transient||uncertain.current)setFresh(false);
          setError(errorText(cause)||'暂未刷新会话设置，保留上次读取的选项。');
        }
      }
    }});
    const foreground=()=>{foregroundGeneration++;if(navigator.onLine===false)setFresh(false);reader.invalidate();if(foregroundActive())scheduler.trigger(true);};
    // Transcript notifications are not settings deltas. In an always-visible
    // composer, coalesce them until someone uses the settings controls.
    const unsubscribe=subscribeSyncEvents('session',threadId,id=>{
      if(inline&&id){if(!saving.current)changed.current=true;}
      else scheduler.trigger();
    });
    refresh.current=()=>scheduler.trigger(true);
    document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',foreground);window.addEventListener('online',foreground);window.addEventListener('offline',foreground);
    scheduler.trigger(true);
    return ()=>{disposed=true;epoch.current++;reader.invalidate();scheduler.stop();unsubscribe();refresh.current=()=>{};notifyBusy?.(false);document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',foreground);window.removeEventListener('online',foreground);window.removeEventListener('offline',foreground);};
  },[threadId,enabled,document,window,reader,inline]);
  const scopedView=view?.threadId===threadId?view:null;
  const change=async(kind:SettingsKind,value:string)=>{
    if(!enabled||navigator.onLine===false||!fresh||busy||saving.current||!scopedView)return;
    if(value===(kind==='model'?scopedView.model:kind==='effort'?scopedView.reasoningEffort:scopedView.permissions?.mode)&&!(kind==='permissionMode'&&scopedView.permissions?.profileId===null))return;
    let body:CodexSessionSettingsUpdate;
    try {body=buildCodexSettingsUpdate(scopedView,kind,value);}catch(cause){setError(errorText(cause));return;}
    const current=epoch.current;const originalThreadId=threadId;
    const notifyBusy=busyCallback.current;
    reader.invalidate();saving.current=true;setBusy(true);notifyBusy?.(true);setError('');setNotice('正在同步至原会话…');
    let confirmed=false;
    try {
      const result=await submitCodexSettings(originalThreadId,body,undefined,scopedView);
      if(epoch.current!==current||scope.current!==originalThreadId)return;
      if(result.status==='updated') {
        confirmed=true;setView(result.settings!);setFresh(true);setBusy(false);notifyBusy?.(false);setNotice('已同步至原会话，下次发送生效。');
      } else {uncertain.current=true;setFresh(false);setNotice('');}
      dispatchSyncEvent({type:'session.changed',app:'codex',threadId:originalThreadId});
    } catch(cause) {
      if(epoch.current!==current||scope.current!==originalThreadId)return;
      setError(errorText(cause));setFresh(false);setNotice('');
      if(cause instanceof ApiResponseError&&cause.status>=400&&cause.status<500){setBusy(false);notifyBusy?.(false);}
      else uncertain.current=true;
    } finally {
      if(epoch.current===current&&scope.current===originalThreadId){saving.current=false;reader.invalidate();if(!inline||!confirmed)refresh.current();}
    }
  };
  return {threadId,refreshIfNeeded,view:scopedView,fallbackModel,online,archived,busy,error,notice,fresh:enabled&&fresh,onChange:change};
}

export function SessionSettingsControls({state,inline,leadingFields,trailingFields,showGptMode}:{state:SessionSettingsState}&SettingsSlots){
  const {error,notice,online,archived,view,fresh}=state;
  return <div onFocusCapture={fresh?state.refreshIfNeeded:undefined} className={inline?'composer-session-settings':'codex-session-settings'}>
    <CodexSessionSettingsFields {...state} inline={inline} readFailed={!!error} leadingFields={leadingFields} trailingFields={trailingFields} showGptMode={showGptMode}/>
    {inline&&error&&!fresh&&online&&!archived&&<button type="button" className="icon-button" onClick={state.refreshIfNeeded}>{uiText('重试设置')}</button>}
    {inline?<span className={error?'composer-settings-feedback':'sr-only'} role="status" aria-live="polite">{uiText(error||notice)}</span>:
      <span className={`codex-session-settings-notice${error?' is-error':''}`} role="status" aria-live="polite">{uiText(error||notice)||(!online?uiText('连接后可修改模型'):archived?uiText('已归档会话'):view?.reason||(fresh?uiText('已同步主机会话设置；修改经主机确认后生效。'):''))}</span>}
  </div>;
}

function LocalSettings(props:SettingsSource & SettingsSlots) {
  const state=useCodexSettingsState(props);
  return <SessionSettingsControls {...props} state={state}/>;
}

export function CodexSessionSettings({shared,...props}:SettingsSource & SettingsSlots & {shared?:SessionSettingsState}) {
  const refresh=shared?.threadId===props.threadId?shared.refreshIfNeeded:undefined;
  useEffect(()=>{if(props.active)refresh?.();},[props.active,refresh]);
  const slots={...props,showGptMode:props.active&&props.showGptMode};
  return shared?.threadId===props.threadId?<SessionSettingsControls {...slots} state={shared}/>:<LocalSettings {...slots}/>;
}
