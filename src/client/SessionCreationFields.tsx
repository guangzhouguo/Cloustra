import {uiText} from './language';
import {useEffect,useState,type ReactNode} from 'react';
import {creationSelectionError,type SessionCreationOptions,type SessionCreationSettings} from '../shared/codex-settings';
import {apiGet,ApiResponseError,errorText} from './api';
import {effortLabel} from './codex-setting-labels';
import './session-creation-fields.css';

export function useSessionCreationOptions(projectId:string|undefined,online:boolean,mode?:'native'|'server'){
  const [settings,setSettings]=useState<SessionCreationSettings>({});
  const [catalog,setCatalog]=useState<{path:string;options:SessionCreationOptions|null;error:string}|null>(null);
  const [attempt,setAttempt]=useState(0);
  const path=online&&projectId?`/api/workspace/projects/${encodeURIComponent(projectId)}/session-options${mode?'?mode='+mode:''}`:undefined;
  useEffect(()=>{
    setCatalog(null);
    if(!path)return;
    const controller=new AbortController();
    void apiGet<SessionCreationOptions>(path,controller.signal)
      .then(options=>{
        if(!Array.isArray(options?.models)||!Array.isArray(options.permissions))throw Error('主机返回的会话选项不完整。');
        if(!controller.signal.aborted)setCatalog({path,options,error:''});
      })
      .catch(cause=>{
        if(controller.signal.aborted)return;
        const error=cause instanceof ApiResponseError&&[404,501].includes(cause.status)
          ?'此主机暂不支持在创建时选择设置。':errorText(cause);
        setCatalog({path,options:null,error});
      });
    return ()=>controller.abort();
  },[path,attempt]);
  const current=catalog?.path===path?catalog:null,options=current?.options??null;
  const hasSettings=!!(settings.model||settings.permissionMode);
  const selectionError=options&&hasSettings?creationSelectionError(settings,options):undefined;
  return {options,error:current?.error??'',reload:()=>setAttempt(value=>value+1),settings,setSettings,selectionError,
    requestSettings:hasSettings?settings:undefined,blocked:hasSettings&&(!options||!!selectionError)};
}

export function SessionCreationGrid({model,effort,permission,permissionAction,children}:{
  model:ReactNode;effort:ReactNode;permission:ReactNode;permissionAction?:boolean;children?:ReactNode;
}){
  return <div className="session-creation-settings">
    <label>{uiText('模型')}{model}</label>
    <div className="session-creation-details">
      <label>{uiText('思考强度')}{effort}</label>
      {permissionAction?<div className="session-permission-action">{uiText('权限模式')}{permission}</div>:
        <label>{uiText('权限模式')}{permission}</label>}
    </div>
    {children}
  </div>;
}

const inherited=(label?:string)=>label?uiText('默认 · {0}',label):uiText('主机默认');
export function SessionCreationFields({options,error,reload,settings,selectionError,onChange,disabled,online}:Pick<ReturnType<typeof useSessionCreationOptions>,'options'|'error'|'reload'|'settings'|'selectionError'>&{
  onChange:(value:SessionCreationSettings)=>void;disabled:boolean;online:boolean;
}){
  const models=options?.models??[],permissions=options?.permissions??[],defaults=options?.defaults;
  const defaultModel=models.find(m=>m.model===defaults?.model);
  const selected=settings.model?models.find(m=>m.model===settings.model):defaultModel;
  const defaultPermission=permissions.find(p=>p.id===defaults?.permissionMode);
  const changeModel=(id:string)=>{
    const model=models.find(m=>m.model===id);
    const current=settings.effort??defaults?.effort;
    const effort=model?.supportedReasoningEfforts.some(e=>e.reasoningEffort===current)
      ?current:model?.defaultReasoningEffort;
    onChange({...settings,model:model?.model,effort});
  };
  const notice=error||selectionError||(options&&!models.length?'当前主机暂未提供可选模型。':options&&!permissions.length?'当前项目暂未提供可选权限。':'');
  return <SessionCreationGrid
    model={<select aria-label={uiText('模型')} value={settings.model??''} disabled={disabled||!online||!models.length} onChange={e=>changeModel(e.target.value)}>
      <option value="">{!options&&online&&!error?uiText('正在读取模型…'):inherited(defaultModel?.displayName??defaults?.model)}</option>
      {settings.model&&!selected&&<option disabled value={settings.model}>{settings.model}{uiText('（暂不可用）')}</option>}
      {models.map(m=><option key={m.model} value={m.model}>{m.displayName}</option>)}
    </select>}
    effort={<select aria-label={uiText('思考强度')} value={settings.effort??''} disabled={disabled||!online||!selected} onChange={e=>onChange({...settings,model:selected?.model,effort:e.target.value})}>
        {!settings.model&&<option value="">{defaults?.effort?inherited(effortLabel(defaults.effort,true)):selected?uiText('主机默认'):uiText('先选择模型')}</option>}
        {selected?.supportedReasoningEfforts.map(e=><option key={e.reasoningEffort} value={e.reasoningEffort} title={e.description&&uiText(e.description)}>{uiText(effortLabel(e.reasoningEffort,true))}</option>)}
      </select>}
    permission={<select aria-label={uiText('权限模式')} value={settings.permissionMode??''} disabled={disabled||!online||!permissions.length} onChange={e=>onChange({...settings,permissionMode:permissions.find(p=>p.id===e.target.value)?.id})}>
        <option value="">{inherited(defaultPermission&&uiText(defaultPermission.label))}</option>
        {permissions.map(p=><option key={p.id} value={p.id} title={p.description&&uiText(p.description)}>{uiText(p.label)}</option>)}
      </select>}>
    {notice&&<small role="status">{uiText(notice)} <button type="button" disabled={!online||disabled} onClick={reload}>{uiText('重新读取选项')}</button>
      {(settings.model||settings.permissionMode)&&<button type="button" disabled={disabled} onClick={()=>onChange({})}>{uiText('使用主机默认')}</button>}
    </small>}
  </SessionCreationGrid>;
}
