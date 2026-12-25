import {uiText} from './language';
import {isLibraryWorkspace} from '../shared/office-workspace';
import {useEffect,useState,useSyncExternalStore,type ReactNode} from 'react';
import {useToolWindows} from './ToolWindows';
import {requestWorkbenchAssistance,type WorkbenchTaskDraft} from './workbench-actions';

import {MspaceDockContext,WorkspaceToolbarHost} from './WorkspaceToolbar';
import {DirectoryHost} from './WorkspaceNavigation';
import {WorkspaceBrowserHost} from './WorkspaceWebTabs';

import './workbench.css';

export function WorkbenchLayout({docked,children,ready,hostName,onPrepareTask,desktop,phoneToolbar,companion}:{docked?:boolean;companion?:HTMLElement|null;phoneToolbar?:HTMLElement|null;desktop?:{header:()=>ReactNode;directory:boolean};children:ReactNode;ready:boolean;hostName?:string;onPrepareTask:(draft:WorkbenchTaskDraft)=>void}){
 const [directory,setDirectory]=useState<HTMLElement|null>(null);
 const [browserHost,setBrowserHost]=useState<HTMLElement|null>(null);
 const store=useToolWindows(),entries=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
 const active=entries.find(entry=>entry.documentTab?.active);
 const supportsFile=!!active?.documentTab?.fileAssistant&&active.request.kind==='document'&&!isLibraryWorkspace(active.request.owner.threadId);
 const [goal,setGoal]=useState(''),[scope,setScope]=useState<'file'|'task'>('file'),[kind,setKind]=useState<'text'|'code'>('text'),[error,setError]=useState('');
 const fileScope=supportsFile&&scope==='file';
 useEffect(()=>setError(''),[active?.id]);
 function assist(toggle=false){if(!active||!requestWorkbenchAssistance(active,toggle?'':goal.trim(),toggle)){setError('当前文件尚未准备好，或上一次 AI 请求仍待核对。请先打开 AI 协作面板查看状态。');return false;}setError('');return true;}
 const form=<form className="workbench-toolbar" data-file-assist={supportsFile||undefined} aria-label={uiText('快捷 AI 任务')} onSubmit={event=>{
   event.preventDefault();if(!ready||!goal.trim())return;
   if(fileScope){if(assist()){setGoal('');}}
   else{onPrepareTask({id:crypto.randomUUID(),objective:goal.trim(),kind});setGoal('');setError('');}
  }}>
   <span className="workbench-task-host">{uiText('执行设备 · ')}{hostName||uiText('当前主机')}</span>
   <label className="workbench-goal"><span className="sr-only">{uiText('快捷任务要求')}</span><input value={goal} maxLength={12000} onChange={event=>{setGoal(event.target.value);setError('');}} placeholder={fileScope?uiText('希望 AI 如何帮助处理当前文件？'):uiText('描述任务，例如整理文稿、分析预算或修改代码…')}/></label>
   {supportsFile&&<label className="workbench-task-scope"><span className="sr-only">{uiText('任务对象')}</span><select aria-label={uiText('任务对象')} value={scope} onChange={event=>setScope(event.target.value as 'file'|'task')}><option value="file">{uiText('当前文件：')}{active?.documentTab?.title}</option><option value="task">{uiText('独立任务')}</option></select></label>}
   {!fileScope&&<label className="workbench-task-kind"><span className="sr-only">{uiText('任务类型')}</span><select aria-label={uiText('任务类型')} value={kind} onChange={event=>setKind(event.target.value as 'text'|'code')}><option value="text">{uiText('文字与资料')}</option><option value="code">{uiText('代码与应用')}</option></select></label>}
   <button type="submit" className="button primary" disabled={!ready||!goal.trim()}>{fileScope?uiText('交给文件 AI'):uiText('准备任务')}</button>
   {supportsFile&&!desktop&&<button type="button" className="button" onClick={()=>assist(true)}>{uiText('AI 协作')}</button>}
  </form>;
 return <section className="unified-workbench" aria-label={uiText('统一应用工作台')}>
  {desktop?<WorkspaceBrowserHost.Provider value={{element:browserHost,online:ready}}>{desktop.header()}</WorkspaceBrowserHost.Provider>:form}
  {desktop&&supportsFile&&<div className="document-assist-action"><button className="button" onClick={()=>assist(true)}>{uiText('AI 协作')}</button></div>}
  {error&&<div className="workbench-error" role="alert">{uiText(error)}<button type="button" onClick={()=>setError('')}>{uiText('关闭')}</button></div>}
  {!docked&&<div id="workbench-document-tabs"/>}
  {desktop&&<div ref={setBrowserHost} className="workbench-browser-host"/>}
  <div className={'workbench-split'+(desktop?(desktop.directory?' with-directory':' compact-navigation'):'')}>
   {desktop?.directory&&<div className="desk-directory"><div className="desk-directory-content" ref={setDirectory}/></div>}
   <WorkspaceToolbarHost.Provider value={desktop?undefined:phoneToolbar??undefined}><DirectoryHost.Provider value={desktop?.directory?directory:null}><div className="workbench-document-stage">
   <div className="workbench-views"><MspaceDockContext.Provider value={active?null:companion??null}>{children}</MspaceDockContext.Provider></div>
   <div id="workbench-document-mount"/>
  </div></DirectoryHost.Provider></WorkspaceToolbarHost.Provider></div>
 </section>;
}
