import {useEffect,useReducer,useState} from 'react';
import type {AgentConnection} from '../shared/agent-connection';
import {apiGet} from './api';
import {effortLabel} from './codex-setting-labels';
import {uiText} from './language';

export type CreationScope={project:string;host:string;access:AbortSignal};
type Models=AgentConnection['models'];
export function useZCodeModels(scope:CreationScope|undefined,reported:Models|undefined){
  const active=scope&&!scope.access.aborted?scope:undefined;
  const lookup=reported?.length?undefined:active;
  const [revision,retry]=useReducer((n:number)=>n+1,0);
  const [catalog,setCatalog]=useState<{scope:CreationScope;revision:number;models?:Models}>();
  useEffect(()=>{
    if(!lookup){setCatalog(undefined);return;}
    const abort=new AbortController();
    const cancel=()=>abort.abort();
    lookup.access.addEventListener('abort',cancel,{once:true});
    void apiGet<{models:Models}>('/api/workspace/projects/'+encodeURIComponent(lookup.project)+'/zcode/models',abort.signal)
      .then(data=>{
        if(abort.signal.aborted||lookup.access.aborted)return;
        const models=Array.isArray(data?.models)?data.models.filter(item=>item&&typeof item.id==='string'&&item.id.trim()&&typeof item.name==='string'):undefined;
        setCatalog({scope:lookup,revision,models});
      })
      .catch(()=>{if(!abort.signal.aborted&&!lookup.access.aborted)setCatalog({scope:lookup,revision});});
    return ()=>{lookup.access.removeEventListener('abort',cancel);cancel();};
  },[lookup,revision]);
  const result=catalog&&catalog.scope===lookup&&catalog.revision===revision?catalog:undefined;
  const models=active?(reported?.length?reported:result?.models??[]):undefined;
  const error=!result?'':!result.models?uiText('暂时无法读取 ZCode 模型列表。'):
    !result.models.length?uiText('ZCode 暂无可选模型。'):'';
  return {models,loading:!!lookup&&!result,error,retry};
}

export function zcodeLevels(model?:Models[number]){
  const levels=model?.reasoningLevels;
  return Array.isArray(levels)?[...new Set(levels.filter(value=>typeof value==='string'&&value.trim()))]:[];
}
export function zcodeLevelLabel(level:string){
  return level==='enabled'?uiText('已启用'):level==='disabled'?uiText('已停用'):effortLabel(level,true);
}
