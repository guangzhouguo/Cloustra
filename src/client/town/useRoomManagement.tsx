import {useEffect,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {captureAccessCheck,errorText} from '../api';
import {workspaceMutation} from '../app-workspace-mutations';
import {Icon} from '../icons';
import {uiText} from '../language';
import {useWorkspaceProjectRemoval} from './useWorkspaceProjectRemoval';
import type {BuildingId,TownLayout} from './town-state';

type Actions=ReturnType<typeof useWorkspaceProjectRemoval>;

function CheckResult({actions,ready}:{actions:Actions;ready:boolean}){
 return <button type="button" className="town-secondary" disabled={actions.projectBusy||!ready}
  onClick={()=>void actions.runProjectAction('check')}>{uiText('刷新结果')}</button>;
}

function RoomManagementDialog({actions,target,current,active,ready,renameSupported,onRefresh}:{
 actions:Actions;target:StoredWorkspaceProject;current?:StoredWorkspaceProject;
 active:boolean;ready:boolean;renameSupported:boolean;onRefresh:()=>void;
}){
 const {projectBusy,projectError,setProjectError,setProjectTarget,uncertainProject,projectSupported,canSubmit,runProjectAction}=actions;
 const [step,setStep]=useState<'menu'|'rename'|'remove'>('menu');
 const [input,setInput]=useState(target.name),[saving,setSaving]=useState(false),[conflict,setConflict]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),lock=useRef(false),mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  const node=dialog.current;
  if(!node||!active)return;
  node.showModal();
  return()=>node.close();
 },[active,step]);
 const busy=projectBusy||saving,name=input.trim();
 const canRename=ready&&current&&renameSupported&&!busy&&!conflict&&name&&name!==target.name&&name.length<=200;
 const close=()=>{if(!busy){setProjectTarget(null);setProjectError('');}};
 const save=async()=>{
  if(lock.current||!canRename)return;
  lock.current=true;setSaving(true);setProjectError('');
  const check=captureAccessCheck();
  try{
   // Compare against the name the user saw, even if another device updates this room while editing.
   const result=await workspaceMutation<{projectId:string;name:string}>(`/api/workspace/projects/${encodeURIComponent(target.id)}/rename`,
    {name,expectedName:target.name});
   check();
   if(!mounted.current)return;
   if(result?.projectId!==target.id||result.name!==name)throw Error('项目操作回执不完整。');
   setProjectTarget(null);onRefresh();
  }catch(cause){
   if(!mounted.current)return;
   const status=(cause as {status?:number}).status,message=errorText(cause);
   if(status===409||status===404&&message==='App 项目不存在。'){
    setConflict(true);
    setProjectError(message==='房间名称已变化，请刷新后重试。'?'房间名称已变化。请关闭窗口，核对最新名称后重试。':message);
    onRefresh();
   }else setProjectError(status===404||status===501?'请升级主机上的云舱后再重命名房间。':message);
  }finally{lock.current=false;if(mounted.current)setSaving(false);}
 };
 const title=step==='menu'?uiText('管理房间 {0}',target.name):step==='rename'?uiText('重命名房间 {0}',target.name):uiText('移除房间「{0}」？',target.name);
 const cancel=<button type="button" className="town-secondary" disabled={busy} onClick={close}>{uncertainProject?uiText('关闭'):uiText('取消')}</button>;
 const notice=<>
  {!ready&&<p>{uiText('连接主机后可操作。')}</p>}
  {!busy&&!uncertainProject&&(!current||step==='remove'&&current.name!==target.name)&&<p>{uiText('项目目录已变化，请刷新后重试。')}</p>}
  {projectError&&<p className="town-create-error" role="alert">{uiText(projectError)}</p>}
 </>;
 return <dialog key={step} ref={dialog} className="town-create-dialog town-room-management"
  aria-label={title} onCancel={event=>{event.preventDefault();close();}}>
  {step==='menu'?<>
   <header><h3>{target.name}</h3><button type="button" onClick={close} aria-label={uiText('关闭')}><Icon name="close"/></button></header>
   <div className="town-room-menu">
    <button type="button" aria-label={uiText('重命名房间 {0}',target.name)} onClick={()=>setStep('rename')}>
     <Icon name="edit"/>{uiText('重命名房间')}
    </button>
    <button type="button" aria-label={uiText('移除房间 {0}',target.name)} onClick={()=>setStep('remove')}>
     <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/><path d="M8 12h8" strokeLinecap="round"/>
     </svg>{uiText('移除房间')}
    </button>
   </div>
  </>:step==='rename'?<form onSubmit={event=>{event.preventDefault();void save();}}>
   <h3>{uiText('重命名房间')}</h3>
   <label>{uiText('房间名称')}<input type="text" maxLength={200} value={input} readOnly={busy||!renameSupported||conflict}
    onChange={event=>{setInput(event.target.value);setProjectError('');}}/></label>
   <p>{uiText('只修改云舱中的项目名称。会话、文件和工作目录保持不变。')}</p>
   {!renameSupported&&<p>{uiText('请升级主机上的云舱后再重命名房间。')}</p>}
   {notice}
   <footer>{cancel}<button type="submit" className="town-primary" disabled={!canRename}>{saving?uiText('正在保存…'):uiText('保存名称')}</button></footer>
  </form>:<>
   <h3>{title}</h3>
   <p>{uiText('这个项目将从项目列表中移除。它的会话归入“未分组”，仅关联到这里的会话仍归原项目。磁盘文件全部保留，现有会话仍使用原工作目录。')}</p>
   {!projectSupported&&<p>{uiText('请升级电脑上的云舱后使用项目移除功能。')}</p>}
   {notice}
   <footer>{cancel}
    {uncertainProject?<CheckResult actions={actions} ready={ready}/>:<button type="button" className="town-primary"
     disabled={!canSubmit||current?.name!==target.name} onClick={()=>void runProjectAction('remove')}>{uiText('移除房间，保留会话')}</button>}
   </footer>
  </>}
 </dialog>;
}

export function useRoomManagement(directory:AppWorkspaceDirectory|null,layout:TownLayout,building:BuildingId,active:boolean,ready:boolean,onRefresh?:()=>void){
 const actions=useWorkspaceProjectRemoval(directory,ready,onRefresh);
 if(!actions.enabled||!onRefresh)return {};
 const {projectTarget:target,setProjectTarget,removed,projectBusy,projectError,setProjectError,uncertainProject,canSubmit,runProjectAction}=actions;
 const inBuilding=(id:string)=>(layout.assignments[id]??'office')===building;
 const manageable=(room:StoredWorkspaceProject)=>!room.collaboration&&!room.systemGroup&&inBuilding(room.id);
 const manageButton=(room:StoredWorkspaceProject)=>manageable(room)&&<button type="button" className="town-room-manage"
  aria-label={uiText('管理房间 {0}',room.name)} title={uiText('管理房间 {0}',room.name)} aria-haspopup="dialog"
  disabled={projectBusy||!!uncertainProject} onClick={()=>{setProjectError('');setProjectTarget(room);}}>
  <Icon name="more" size={20}/>
 </button>;
 const current=target?directory?.projects.find(project=>project.id===target.id&&manageable(project)):undefined;
 const undo=removed&&inBuilding(removed.projectId)?removed:null;
 const dialog=target&&<RoomManagementDialog key={target.id} actions={actions} active={active} ready={ready}
  target={target} current={current} renameSupported={directory?.capabilities?.projectRename===true} onRefresh={onRefresh}/>;
 const feedback=!target&&<>
  {uncertainProject?<div className="town-room-removal-notice" role="status">
   <span>{uiText('尚未收到原操作的确认，已保留发送记录。')}</span><CheckResult actions={actions} ready={ready}/>
  </div>:undo&&<div className="town-room-removal-notice" role="status">
   <span>{uiText('已移除「{0}」，{1} 条会话保留在未分组。',undo.name||uiText('项目'),undo.preservedSessions)}</span>
   <button type="button" className="town-secondary" disabled={!canSubmit} onClick={()=>void runProjectAction('restore')}>{uiText('撤销移除')}</button>
  </div>}
  {projectError&&<p className="town-create-error" role="alert">{uiText(projectError)}</p>}
 </>;
 return {manageButton,feedback,dialog};
}
