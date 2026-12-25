import {useMemo,useState} from 'react';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import type {AgentConnection,ZCodeTurnSettings} from '../shared/agent-connection';
import type {SessionDetail} from '../shared/types';
import {ComposerSetting} from './ComposerSetting';
import {uiText} from './language';
import {useZCodeModels,zcodeLevelLabel,zcodeLevels} from './zcode-models';

type Access=NonNullable<ZCodeTurnSettings['access']>;
const basicAccess=['default','read-only'] as const;
const nativeAccess=[...basicAccess,'plan','ask','autonomous','full'] as const;
export function zcodeAccessValue(value:string):Access{
  return nativeAccess.find(mode=>mode===value)??'default';
}

function accessLabel(value:Access){
  switch(value){
    case 'plan':return uiText('计划模式');
    case 'ask':return uiText('变更前确认');
    case 'autonomous':return uiText('自主模式');
    case 'full':return uiText('完全访问');
    case 'read-only':return uiText('只读');
    case 'default':return uiText('沿用 ZCode');
  }
}

export function zcodeAccessHint(value:Access){
  switch(value){
    case 'plan':return uiText('编辑文件前先制定计划。');
    case 'ask':return uiText('修改文件前先征求你的确认。');
    case 'autonomous':return uiText('仅在有风险时询问。');
    case 'full':return uiText('完全访问会减少操作前的确认。');
    case 'read-only':return uiText('只允许读取文件');
    case 'default':return uiText('沿用会话权限，自动执行模式下仅允许读取文件');
  }
}

export function ZCodeAccessOptions({modes}:{modes?:boolean}){
  return <>{(modes===true?nativeAccess:basicAccess).map(value=>
    <option key={value} value={value} title={zcodeAccessHint(value)}>{accessLabel(value)}</option>
  )}</>;
}

export function useZCodeComposer({session,host,access,discover,reported,current,defaultAccess,attempt,modes}:{
  session?:AppWorkspaceSession|null;host:string;access:AbortSignal;discover:boolean;modes?:boolean;
  reported?:AgentConnection['models'];current?:SessionDetail['zcodeModel'];defaultAccess?:SessionDetail['zcodeAccess'];attempt?:ZCodeTurnSettings;
}){
  const project=discover?session?.projectId:undefined;
  const scope=useMemo(()=>project?{project,host,access}:undefined,[project,host,access]);
  const {models=[],loading,error,retry}=useZCodeModels(scope,reported);
  // Changes are scoped to this host and chat. An unchanged selection follows
  // the native session, including a model changed by the desktop between turns.
  const [choices,setChoices]=useState<{access:AbortSignal;host:string;byId:Record<string,ZCodeTurnSettings>}>();
  const id=session?.id;
  const choice=id&&choices?.access===access&&choices.host===host?choices.byId[id]:undefined;
  const requested=choice??attempt;
  const change=(next:ZCodeTurnSettings)=>{
    if(!id||access.aborted)return;
    setChoices(previous=>({host,access,byId:{
      ...(previous?.host===host&&previous.access===access?previous.byId:{}),[id]:next
    }}));
  };
  const model=requested?.model??current?.model??'';
  const selected=models.find(item=>item.id===model);
  const levels=zcodeLevels(selected);
  const level=(requested?.model?requested.reasoningLevel:current?.reasoningLevel)??selected?.defaultReasoningLevel??'';
  const permission=requested?.access??defaultAccess??'default';
  const supported=(mode?:Access)=>!mode||mode==='default'||mode==='read-only'||modes===true;
  const unsupported=!supported(permission);
  // Include the draft's initial permission on the wire, without pinning it
  // to later turns just because the user adjusted the model or effort.
  const settings=unsupported?undefined:permission!=='default'?{...requested,access:permission}:requested;
  return {models,model,selected,levels,level,permission,settings,modes,loading,error,retry,unsupported,supported,
    setModel:(value:string)=>change({...(value?{model:value}:{}),access:requested?.access}),
    setLevel:(value:string)=>change({model,reasoningLevel:value,access:requested?.access}),
    setAccess:(value:string)=>{
      const mode=zcodeAccessValue(value);
      if(supported(mode))change({...requested,access:mode});
    }
  };
}

export function ZCodeComposerSettings({state,inline,disabled}:{
  state:ReturnType<typeof useZCodeComposer>;inline:boolean;disabled:boolean;
}){
  const {model,models,selected,level,levels,permission,loading,error,unsupported}=state;
  const currentModel=loading?uiText('正在读取模型设置…'):uiText('使用当前会话模型');
  const effort=level?zcodeLevelLabel(level):loading?currentModel:!model?uiText('先选择模型'):
    levels.length?uiText('主机默认'):uiText('此模型不支持调整思考强度');
  const permissionHint=unsupported?uiText('此主机不支持之前选择的权限模式，请重新选择。'):zcodeAccessHint(permission);
  return <>
  <div className={inline?'composer-setting-group':'codex-session-settings-fields'}>
    <ComposerSetting label={uiText('模型')} icon={inline?'chip':undefined} value={selected?.name||model||currentModel}>
      <select aria-label={uiText('模型')} value={model} disabled={disabled||!models.length} onChange={e=>state.setModel(e.target.value)}>
        <option value="">{currentModel}</option>
        {model&&!selected&&<option value={model} disabled>{model}</option>}
        {models.map(item=><option key={item.id} value={item.id}>{item.name||item.id}</option>)}
      </select>
    </ComposerSetting>
    <ComposerSetting label={uiText('思考强度')} icon={inline?'gauge':undefined} value={effort}>
      <select aria-label={uiText('思考强度')} value={level} disabled={disabled||levels.length<2} onChange={e=>state.setLevel(e.target.value)}>
        {!levels.includes(level)&&<option value={level} disabled>{effort}</option>}
        {levels.map(value=><option key={value} value={value}>{zcodeLevelLabel(value)}</option>)}
      </select>
    </ComposerSetting>
    <ComposerSetting label={uiText('权限模式')} icon={inline?'shield':undefined}
      value={unsupported?uiText('请选择权限模式'):accessLabel(permission)} hint={permissionHint}>
      <select aria-label={uiText('权限模式')} value={unsupported?'':permission} disabled={disabled} onChange={e=>state.setAccess(e.target.value)}>
        {unsupported&&<option value="" disabled>{uiText('请选择权限模式')}</option>}
        <ZCodeAccessOptions modes={state.modes}/>
      </select>
    </ComposerSetting>
  </div>
  {inline&&(unsupported||permission==='full')&&<span className="composer-settings-feedback" role="status">{permissionHint}</span>}
  {(loading||error)&&<span className={inline?'composer-settings-feedback':'codex-session-settings-notice'} role="status">
    {loading?currentModel:error}
    {error&&<button type="button" className="button" disabled={disabled} onClick={state.retry}>{uiText('重试加载')}</button>}
  </span>}
  </>;
}
