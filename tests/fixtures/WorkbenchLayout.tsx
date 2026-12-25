import {isLibraryWorkspace} from '../../src/shared/office-workspace';
import {useEffect,useState,useSyncExternalStore,type ReactNode} from 'react';
import {useToolWindows} from '../../src/client/ToolWindows';
import {requestWorkbenchAssistance,type WorkbenchTaskDraft} from '../../src/client/workbench-actions';

import './workbench-fixture.css';

export function WorkbenchLayout({children,ready,hostName,onPrepareTask}:{children:ReactNode;ready:boolean;hostName?:string;onPrepareTask:(draft:WorkbenchTaskDraft)=>void}){
 const store=useToolWindows(),entries=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
 const active=entries.find(entry=>entry.documentTab?.active);
 const supportsFile=!!active&&active.request.kind==='document'&&!isLibraryWorkspace(active.request.owner.threadId);
 const [goal,setGoal]=useState(''),[scope,setScope]=useState<'file'|'task'>('file'),[kind,setKind]=useState<'text'|'code'>('text'),[error,setError]=useState('');
 const fileScope=supportsFile&&scope==='file';
 useEffect(()=>setError(''),[active?.id]);
 function assist(toggle=false){if(!active||!requestWorkbenchAssistance(active,toggle?'':goal.trim(),toggle)){setError('当前文件尚未准备好，或上一次 AI 请求仍待核对。请先打开 AI 协作面板查看状态。');return false;}setError('');return true;}
 const form=<form className="workbench-toolbar" data-file-assist={supportsFile||undefined} aria-label="快捷 AI 任务" onSubmit={event=>{
   event.preventDefault();if(!ready||!goal.trim())return;
   if(fileScope){if(assist()){setGoal('');}}
   else{onPrepareTask({id:crypto.randomUUID(),objective:goal.trim(),kind});setGoal('');setError('');}
  }}>
   <span className="workbench-task-host">执行设备 · {hostName||'当前主机'}</span>
   <label className="workbench-goal"><span className="sr-only">快捷任务要求</span><input value={goal} maxLength={12000} onChange={event=>{setGoal(event.target.value);setError('');}} placeholder={fileScope?'希望 AI 如何帮助处理当前文件？':'描述任务，例如整理文稿、分析预算或修改代码…'}/></label>
   {supportsFile&&<label className="workbench-task-scope"><span className="sr-only">任务对象</span><select aria-label="任务对象" value={scope} onChange={event=>setScope(event.target.value as 'file'|'task')}><option value="file">当前文件：{active?.documentTab?.title}</option><option value="task">独立任务</option></select></label>}
   {!fileScope&&<label className="workbench-task-kind"><span className="sr-only">任务类型</span><select aria-label="任务类型" value={kind} onChange={event=>setKind(event.target.value as 'text'|'code')}><option value="text">文字与资料</option><option value="code">代码与应用</option></select></label>}
   <button type="submit" className="button primary" disabled={!ready||!goal.trim()}>{fileScope?'交给文件 AI':'准备任务'}</button>
   {supportsFile&&<button type="button" className="button" onClick={()=>assist(true)}>AI 协作</button>}
  </form>;
 return <section className="unified-workbench" aria-label="统一应用工作台">
  {form}
  {error&&<div className="workbench-error" role="alert">{error}</div>}
  <div id="workbench-document-tabs"/>
  <div className="workbench-document-stage">
   <div className="workbench-views">{children}</div>
   <div id="workbench-document-mount"/>
  </div>
 </section>;
}
