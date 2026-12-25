import {uiText} from './language';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {apiGet,apiPost,errorText} from './api';
import {Icon} from './icons';
import {SendProgress} from './SendProgress';
import type {CreatedSession,WorkspaceProject,WorkspaceProjects} from '../shared/codex-workspace';
import type {CodexSidebarProject} from '../shared/codex-sidebar';
import {resolveCreateProject} from './codex-create-project';
import './codex-create.css';

type Mode='project'|'session';
export function CodexCreateActions({onChoose}:{onChoose:(mode:Mode)=>void}){
  return <div className="codex-create-actions"><button type="button" onClick={()=>onChoose('session')}><Icon name="plus" size={14}/>{uiText('新会话')}</button><button type="button" onClick={()=>onChoose('project')}><Icon name="folder" size={14}/>{uiText('新项目')}</button></div>;
}
interface FormProps {error?:string;mode:Mode;online:boolean;projects:WorkspaceProject[];name:string;path:string;projectId:string;busy:boolean;preparing?:boolean;readyToCreate?:boolean;projectName?:string;onName:(value:string)=>void;onPath:(value:string)=>void;onProject:(value:string)=>void;onSubmit:()=>void;onCancel:()=>void}
export function CodexCreateForm({error,mode,online,projects,name,path,projectId,busy,preparing=false,readyToCreate=true,projectName,onName,onPath,onProject,onSubmit,onCancel}:FormProps){
  const valid=mode==='project'?!!name.trim()&&!!path.trim():!!projectId||!!path.trim();
  return <form className="codex-create-form" onSubmit={event=>{event.preventDefault();if(online&&valid&&!busy&&readyToCreate)onSubmit();}}>
    <h3>{mode==='project'?uiText('新项目'):uiText('新会话')}</h3>
    <div className="codex-create-fields">
    {mode==='session'&&(projectName?<p className="codex-create-target">{projectName}</p>:<label>{uiText('项目')}<select value={projectId} onChange={event=>onProject(event.target.value)} disabled={busy}><option value="">{uiText('选择工作目录')}</option>{projects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}</select></label>)}
    <label>{mode==='project'?uiText('项目名称'):uiText('会话名称（可选）')}<input autoFocus value={name} maxLength={200} readOnly={busy} onChange={event=>onName(event.target.value)} placeholder={mode==='project'?uiText('例如：我的项目'):uiText('新会话')}/></label>
    {(mode==='project'||!projectId&&!projectName)&&<label>{uiText('工作目录')}<input value={path} readOnly={busy} onChange={event=>onPath(event.target.value)} placeholder={uiText('目标电脑上的文件夹路径')}/><small>{mode==='project'?uiText('使用此文件夹；不存在时创建。'):uiText('使用目标电脑上已有的文件夹。')}</small></label>}
    {preparing&&online&&<small>{uiText('正在读取项目…')}</small>}
    {!online&&<small>{uiText('电脑连接后即可创建')}</small>}
    {error&&<p className="codex-create-error" role="status">{uiText(error)}</p>}
    </div>
    <div className="codex-create-actions"><button type="submit" disabled={!online||busy||!readyToCreate||!valid}>{busy?<SendProgress label={uiText('正在创建')}/>:uiText('创建')}</button><button type="button" disabled={busy} onClick={onCancel}>{uiText('取消')}</button></div>
  </form>;
}
/** Native top layer escapes the sidebar scrollport and supplies modal focus/escape behavior. */
function CodexCreateDialog({mode,busy,onCancel,children}:{mode:Mode;busy:boolean;onCancel:()=>void;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const element=dialog.current;if(element&&!element.open)element.showModal();return()=>element?.close();},[]);
  return createPortal(<dialog ref={dialog} className="codex-create-dialog" aria-label={mode==='project'?uiText('新项目'):uiText('新会话')} onCancel={event=>{event.preventDefault();if(!busy)onCancel();}}>{children}</dialog>,document.body);
}
export interface CodexCreationProps {online:boolean;cwd:string;onCreated:(result:CreatedSession)=>void;onChanged:()=>void}
export function CodexCreate({online,cwd,onCreated,onChanged,project,projectOnly=false}:CodexCreationProps&{project?:CodexSidebarProject;projectOnly?:boolean}){
  const [mode,setMode]=useState<Mode|null>(null),[data,setData]=useState<WorkspaceProjects|null>(null),[name,setName]=useState(''),[path,setPath]=useState(''),[projectId,setProjectId]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [resolved,setResolved]=useState(false),[loadAttempt,setLoadAttempt]=useState(0);
  const attempt=useRef<{key:string;id:string}|null>(null),mounted=useRef(true),manualPath=useRef(false),lock=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    if(!mode||!online)return;
    if(project?.source==='workspace-fallback'){setResolved(true);return;}
    const controller=new AbortController();
    void apiGet<WorkspaceProjects>('/api/apps/codex/projects',controller.signal).then(value=>{if(!controller.signal.aborted){
      setData(value);setError('');
      if(project){const target=resolveCreateProject(project,value.projects);setProjectId(target.id);setPath(target.roots[0]?.path??'');setResolved(true);}
      if(mode==='project'&&!manualPath.current)setPath(`${value.defaultDirectory}/${name.replace(/[/\\]/g,'_')}`);
    }}).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
    return()=>controller.abort();
  },[mode,online,project?.id,loadAttempt]);
  const choose=(next:Mode)=>{if(lock.current)return;setMode(next);setLoadAttempt(value=>value+1);setName('');setProjectId('');setResolved(false);setPath(next==='session'?(project?.rootPaths[0]??cwd):`${data?.defaultDirectory??'~/Projects'}/`);manualPath.current=false;setError('');attempt.current=null;};
  const submit=async()=>{
    if(lock.current||!mode||!online||project&&!resolved)return;lock.current=true;setBusy(true);setError('');
    const body=mode==='project'?{name:name.trim(),path:path.trim(),createDirectory:true}:{title:name.trim(),...projectId?{projectId}:{cwd:path.trim()}};
    const key=JSON.stringify({mode,body});if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};
    try{
      if(mode==='project'){
        const project=await apiPost<WorkspaceProject>('/api/apps/codex/projects',{...body,requestId:attempt.current.id},20000);
        if(!mounted.current)return;setProjectId(project.id);setData(previous=>({projects:[...previous?.projects??[],project],defaultDirectory:previous?.defaultDirectory??'~/Projects'}));onChanged();setMode(null);
      }else{
        const result=await apiPost<CreatedSession>('/api/apps/codex/sessions',{...body,requestId:attempt.current.id},20000);
        if(!mounted.current)return;onCreated(result);setMode(null);
      }
    }catch(reason){if(mounted.current)setError(errorText(reason));}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  };
  return <div className={`codex-create${project?' codex-project-create':projectOnly?' codex-new-project':''}`}>
    {project?<button type="button" className="codex-project-add" aria-label={uiText('在 {0} 中新建会话', project.name)} title={uiText('新建会话')} onClick={()=>choose('session')}><Icon name="plus" size={16}/></button>:projectOnly?<button type="button" className="codex-project-add" aria-label={uiText('新建项目')} title={uiText('新建项目')} onClick={()=>choose('project')}><Icon name="plus" size={16}/></button>:<CodexCreateActions onChoose={choose}/>}
    {mode&&<CodexCreateDialog mode={mode} busy={busy} onCancel={()=>setMode(null)}><CodexCreateForm error={error} mode={mode} online={online} preparing={!!project&&!resolved&&!error} projects={data?.projects??[]} name={name} path={path} projectId={projectId} projectName={project?.name} busy={busy} readyToCreate={!project||resolved} onName={value=>{setName(value);if(mode==='project'&&!manualPath.current)setPath(`${data?.defaultDirectory??'~/Projects'}/${value.replace(/[/\\]/g,'_')}`);}} onPath={value=>{manualPath.current=true;setPath(value);}} onProject={setProjectId} onSubmit={()=>void submit()} onCancel={()=>setMode(null)}/></CodexCreateDialog>}</div>;
}
