import {useEffect,useRef,useState} from 'react';
import {UNGROUPED_PROJECT_ID,type AppWorkspaceDirectory,type StoredWorkspaceProject,type WorkspaceProjectState} from '../../shared/agent-workspace';
import {uuidParams} from '../../shared/remote/contracts';
import {captureAccessCheck,errorText,getAccessMode} from '../api';
import {readWorkspaceProjectUndo,rememberWorkspaceProjectUndo} from '../app-workspace-client';
import {workspaceMutation,checkWorkspaceMutation,ownsWorkspaceMutation} from '../app-workspace-mutations';
import {pendingRemoteMutations,RemoteUncertainError} from '../remote-transport';
import {isPairedRoomAccess} from '../computer-scope';

const projectPath=(id:string,action:'remove'|'restore')=>`/api/workspace/projects/${encodeURIComponent(id)}/${action}`;
const projectIdValid=(id:unknown)=>id!==UNGROUPED_PROJECT_ID&&uuidParams.safeParse({id}).success;

/** Room cards and the project directory share the same host operation and undo slot. */
export function useWorkspaceProjectRemoval(directory:AppWorkspaceDirectory|null,online:boolean,onChanged?:()=>void){
 const enabled=!!onChanged&&!isPairedRoomAccess();
 const [projectTarget,setProjectTarget]=useState<StoredWorkspaceProject|null>(null);
 const [removed,setRemoved]=useState(()=>enabled?readWorkspaceProjectUndo():null);
 const [projectBusy,setProjectBusy]=useState(false),[projectError,setProjectError]=useState('');
 const [uncertainProject,setUncertainProject]=useState<string|null>(null),[journalReady,setJournalReady]=useState(false);
 const lock=useRef(false),mounted=useRef(false);
 const projectSupported=enabled&&directory?.capabilities?.projectRemoval===true;
 useEffect(()=>{
  if(!enabled)return;
  mounted.current=true;
  if(getAccessMode()!=='public')setJournalReady(true);
  else void pendingRemoteMutations().then(rows=>{
   if(!mounted.current)return;
   setUncertainProject(rows.find(row=>row.operation==='workspace.removeProject'||row.operation==='workspace.restoreProject')?.requestId??null);
   setJournalReady(true);
  }).catch(cause=>{if(mounted.current)setProjectError(errorText(cause));});
  // A nested “All projects” panel can change the same undo slot.
  const syncUndo=(event:Event)=>{
   if(lock.current)return;
   setRemoved(readWorkspaceProjectUndo());
   const checked=(event as CustomEvent<string|null>).detail;
   if(checked)setUncertainProject(request=>request===checked?null:request);
  };
  window.addEventListener('cloustra-project-undo',syncUndo);
  return()=>{mounted.current=false;window.removeEventListener('cloustra-project-undo',syncUndo);};
 },[enabled]);
 const canSubmit=online&&projectSupported&&journalReady&&!uncertainProject&&!projectBusy;
 const runProjectAction=async(action:'remove'|'restore'|'check')=>{
  if(!enabled||lock.current||!online||!onChanged)return;
  const id=action==='restore'?removed?.projectId:projectTarget?.id;
  if(action==='check'&&!uncertainProject)return;
  if(action!=='check'&&(!canSubmit||!id||id===UNGROUPED_PROJECT_ID||action==='remove'&&projectTarget?.systemGroup))return;
  if(action==='remove'&&directory?.projects.find(row=>row.id===id)?.name!==projectTarget?.name){
   setProjectError('项目目录已变化，请刷新后重试。');onChanged();return;
  }
  lock.current=true;setProjectBusy(true);setProjectError('');
  const check=captureAccessCheck();
  try{
   const result=action==='check'?(await checkWorkspaceMutation(uncertainProject!)).body as WorkspaceProjectState
    :await workspaceMutation<WorkspaceProjectState>(projectPath(id!,action),{});
   if(!mounted.current)return;
   if(!result||!projectIdValid(result.projectId)||result.requestedProjectId!==undefined&&!projectIdValid(result.requestedProjectId)||
      typeof result.removed!=='boolean'||!Number.isSafeInteger(result.preservedSessions)||result.preservedSessions<0)
    throw Error('项目操作回执不完整。');
   // Older hosts return only the surviving ID after a native import merges a
   // hidden project. In that case the saved undo still identifies the request.
   const requestedId=result.requestedProjectId??(!result.removed?removed?.projectId:undefined)??result.projectId;
   const matches=action==='check'
    ?await ownsWorkspaceMutation(uncertainProject!,projectPath(requestedId,result.removed?'remove':'restore'),{})
    :requestedId===id&&result.removed===(action==='remove');
   if(!matches)throw Error('项目操作回执不完整。');
   check();
   if(!mounted.current)return;
   const name=projectTarget?.id===requestedId?projectTarget.name:directory?.projects.find(p=>p.id===result.projectId)?.name;
   const undo=result.removed?{...result,name:name??''}:null;
   rememberWorkspaceProjectUndo(undo);
   window.dispatchEvent(new CustomEvent('cloustra-project-undo',{detail:uncertainProject}));
   setUncertainProject(null);setRemoved(undo);setProjectTarget(null);onChanged();
  }catch(cause){
   if(!mounted.current)return;
   if(cause instanceof RemoteUncertainError)setUncertainProject(cause.requestId);
   const message=errorText(cause),status=(cause as {status?:number}).status;
   if(status===404&&message==='App 项目不存在。'){setProjectError(message);onChanged();}
   else setProjectError(status===404||status===501?'此电脑尚未支持项目移除，请升级电脑上的云舱后重试。':message);
  }finally{lock.current=false;if(mounted.current)setProjectBusy(false);}
 };
 return {enabled,projectTarget,setProjectTarget,removed,projectBusy,projectError,setProjectError,uncertainProject,projectSupported,canSubmit,runProjectAction};
}
