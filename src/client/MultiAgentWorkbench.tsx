import {uiText} from './language';
import {useEffect,useState} from 'react';
import {AgentTaskCenter} from './AgentTaskCenter';
import type {WorkbenchTaskDraft} from './workbench-actions';
import { MobileApplicationSwitcher } from './MobileApplicationSwitcher';
import {MultiAgentWorkspace} from './MultiAgentWorkspace';
import type {AgentTaskTarget} from '../shared/agent-task-center';
import './multi-agent-workbench.css';

export function MultiAgentWorkbench({ active,attentionRequest,initialTask,initialDraft,embedded=false }: { active: boolean;attentionRequest?:number;initialTask?:AgentTaskTarget;initialDraft?:WorkbenchTaskDraft;embedded?:boolean }) {
  const [center,setCenter]=useState(!!initialDraft),[visited,setVisited]=useState(!!initialDraft);
  useEffect(()=>{if(initialDraft||attentionRequest)setCenter(true);},[initialDraft,attentionRequest]);
  useEffect(()=>{if(center)setVisited(true);},[center]);
  return <main className="multi-agent-workbench" aria-label={uiText('Multi Agent 工作台')}>
    {!embedded&&<MobileApplicationSwitcher compact/>}
    <div role="group" aria-label={uiText('任务视图')} className="multi-agent-workbench-views">
      <button type="button" className="button" aria-pressed={!center} onClick={()=>setCenter(false)}>{uiText('任务工作台')}</button>
      <button type="button" className="button" aria-pressed={center} onClick={()=>setCenter(true)}>{uiText('任务中心')}</button>
    </div>
    <div className="multi-agent-workbench-content" hidden={center}><MultiAgentWorkspace active={active&&!center} initialTask={initialTask}/></div>
    {visited&&<div className="multi-agent-workbench-content" hidden={!center}><AgentTaskCenter attentionRequest={attentionRequest} active={active&&center} initialTask={initialTask} initialDraft={initialDraft}/></div>}
  </main>;
}
