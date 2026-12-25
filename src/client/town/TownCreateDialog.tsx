import {useAgentCreation,SessionLink,SessionAgentPicker} from '../SessionAgentPicker';
import {RoomFolderPicker} from './RoomFolderPicker';
import {agentNotice,uiText} from '../language';
import {SessionCreationFields,useSessionCreationOptions} from '../SessionCreationFields';
import {isPairedRoomAccess} from '../computer-scope';
import {AUTO_COLLABORATION_ROOM_PATH,COLLABORATION_BUILDING_ID} from '../../shared/collaboration';
import {useEffect,useRef,useState} from 'react';
import type {AppWorkspaceConnection,AppWorkspaceSession,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {ApiResponseError,errorText} from '../api';
import {workspaceMutation,checkWorkspaceMutation,ownsWorkspaceMutation} from '../app-workspace-mutations';
import {RemoteUncertainError} from '../remote-transport';
import type {BuildingId} from './town-state';
export type TownCreateTarget={kind:'room';building:BuildingId}|{kind:'session';project:StoredWorkspaceProject}|{kind:'office-session';projects:StoredWorkspaceProject[]};
export function TownCreateDialog({target,active,ready,nativeMini=false,onClose,onRoom,onSession,onRefresh}:{target:TownCreateTarget;active:boolean;ready:boolean;nativeMini?:boolean;onClose:()=>void;onRoom:(project:StoredWorkspaceProject,building:BuildingId)=>void;onSession:(session:AppWorkspaceSession,open:boolean)=>void;onRefresh:()=>void}){
 const [inputName,setName]=useState(''),[folder,setFolder]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState<string|null>(null),[checked,setChecked]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),lock=useRef(false),mounted=useRef(true),activeRef=useRef(active),attempt=useRef<{key:string;id:string;body:unknown;path:string}|null>(null);
 activeRef.current=active;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{const el=dialog.current;if(active&&!el?.open)el?.showModal();else if(!active&&el?.open)el.close();},[active]);
 const room=target.kind==='room',office=target.kind==='office-session';
 const [projectId,setProjectId]=useState(office&&target.projects.length===1?target.projects[0].id:'');
 const project=target.kind==='session'?target.project:office?target.projects.find(item=>item.id===projectId):undefined;
 const automaticRoom=room&&isPairedRoomAccess();
 const link=useAgentCreation(project,active&&ready,inputName);
 const {name,title}=link;
 const customRequest=!!link.request;
 const [mode,setMode]=useState<'native'|'server'>(nativeMini?'native':'server');
 const creationMode=project?.collaboration&&nativeMini?mode:undefined;
 const creation=useSessionCreationOptions(active&&!customRequest?project?.id:undefined,ready,creationMode);
 const {setSettings,requestSettings}=creation;
 const invalidSettings=customRequest?!link.ready:creation.blocked;
 useEffect(()=>{setSettings({});},[project?.id,creationMode,link.agent,setSettings]);
 useEffect(()=>setError(''),[project?.id,creationMode,link.agent,link.source,link.linking,link.folderSessionId,link.chosenWorkspace,link.model,link.reasoningLevel,link.permission]);
 const path=folder??'~/Projects/'+name.trim().replace(/[/\\\u0000-\u001f\u007f]/g,'_').replace(/^\.+$/,'_');
 const submit=async()=>{
  if(lock.current||uncertain||checked||invalidSettings||!ready||!title||room&&!path.trim())return;
  const body=room
   ? {name:name.trim(),path:automaticRoom?AUTO_COLLABORATION_ROOM_PATH:path.trim(),createDirectory:automaticRoom||!folder,...(target.building===COLLABORATION_BUILDING_ID?{collaboration:true}:{})}
   : project&&link.request?{projectId:project.id,title,...link.request}
   : project&&{projectId:project.id,title,agent:'codex',...(requestSettings?{settings:requestSettings}:{}),...(project.collaboration&&nativeMini?{mode}:{})};
  if(!body)return;
  lock.current=true;setBusy(true);setError('');
  const key=JSON.stringify(body);if(attempt.current?.key!==key){const id=crypto.randomUUID();attempt.current={key,id,body:{...body,requestId:id},path:room?'/api/workspace/projects':'/api/workspace/sessions'};}
  try{
   if(room){const project=await workspaceMutation<StoredWorkspaceProject>('/api/workspace/projects',{...body,requestId:attempt.current.id});if(mounted.current){onRoom(project,target.building);onClose();}}
   else{const result=await workspaceMutation<AppWorkspaceConnection>('/api/workspace/sessions',{...body,requestId:attempt.current.id});if(mounted.current){if(customRequest)link.checkResult(result.session);onSession(result.session,activeRef.current);onClose();}}
  }catch(cause){if(mounted.current){
   if(cause instanceof RemoteUncertainError)setUncertain(cause.requestId);
   if(requestSettings&&cause instanceof ApiResponseError&&cause.status===400)creation.reload();
   setError(errorText(cause));
  }}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const check=async()=>{
  if(lock.current||!ready||!uncertain)return;lock.current=true;setBusy(true);
  try{
   const own=attempt.current&&await ownsWorkspaceMutation(uncertain,attempt.current.path,attempt.current.body),result=await checkWorkspaceMutation(uncertain);
   if(!mounted.current)return;
   if(own){
    if(room){const project=result.body as StoredWorkspaceProject;if(!project||typeof project.id!=='string'||typeof project.name!=='string'||!Array.isArray(project.roots))throw Error('原操作回执不完整，请核对目录。');onRoom(project,target.building);}
    else{const connection=result.body as AppWorkspaceConnection;link.checkResult(connection?.session);onSession(connection.session,activeRef.current);}
    onClose();
   }else{onRefresh();setUncertain(null);setChecked(true);setError('已核对原操作，请关闭此窗口查看目录。新房间可通过“安排已有项目”放入建筑。');}
  }
  catch(cause){if(mounted.current)setError(errorText(cause));}finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 return <dialog ref={dialog} className="town-create-dialog" aria-label={room?uiText('新建主题房间'):uiText('新建会话')} onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
  <form onSubmit={event=>{event.preventDefault();void submit();}}>
   <header><h3>{room?uiText('新建主题房间'):uiText('新建会话')}</h3><button type="button" aria-label={uiText('关闭创建窗口')} disabled={busy} onClick={onClose}>×</button></header>
   {office?<><label>{uiText('所属项目')}<select value={projectId} disabled={busy||!!uncertain||checked} onChange={event=>setProjectId(event.target.value)}>
    <option value="" disabled>{uiText('选择项目')}</option>{target.projects.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
   </select></label></>:project&&<p className="town-muted">{project.name}</p>}
   {project?.collaboration&&<><label>{uiText('会话模式')}<select aria-label={uiText('会话模式')} value={mode} disabled={busy||!!uncertain} onChange={event=>setMode(event.target.value as 'native'|'server')}><option value="native" disabled={!nativeMini}>{uiText('原生会话')}{nativeMini?'':uiText('（此设备尚未支持）')}</option><option value="server">{uiText('Server 会话')}</option></select></label><p className="town-muted">{mode==='native'?uiText('与办公室使用相同的原生会话，保留原生工具和交互。'):uiText('使用云舱管理的 Server 执行器，原生桌面无需保持打开。')}{uiText('两种模式均使用主机推理，工具和文件留在当前设备。')}</p></>}
   <label><span>{room?uiText('房间名称'):uiText('会话名称')}{link.optional&&<small className="session-name-optional">{uiText('选填')}</small>}</span>
    <input aria-label={room?uiText('房间名称'):uiText('会话名称')} value={name} maxLength={200} readOnly={link.readOnly} disabled={busy||!!uncertain} onChange={event=>setName(event.target.value)} placeholder={room?uiText('例如：论文研究、产品设计'):link.readOnly?uiText('选择会话'):uiText('例如：文献整理、实验分析')}/></label>
   <SessionAgentPicker creation={link} disabled={busy||checked||!!uncertain}/>
   {link.selectable&&<SessionLink creation={link} disabled={busy||checked||!!uncertain} name={inputName} setName={setName}/>}
   {project&&!customRequest&&<SessionCreationFields {...creation} onChange={value=>{setSettings(value);setError('');}} disabled={busy||checked||!!uncertain} online={ready}/>}
   {automaticRoom?<p className="town-muted">{uiText('文件保存在目标设备为这个房间创建的专属目录。')}</p>:room?<RoomFolderPicker value={path} disabled={busy||checked||!!uncertain||!ready} onChange={setFolder}/>:project&&!link.selectable&&<p className="town-muted">{uiText('使用现有 GPT 会话，保留完整聊天、文件和 UW 功能。')}</p>}
   {!ready&&<p role="status" className="town-muted">{uiText('连接主机后即可创建。')}</p>}
   {error&&<p role="status" className="town-create-error">{agentNotice(error)}</p>}
   {uncertain&&<button type="button" className="town-secondary" disabled={busy||!ready} onClick={()=>void check()}>{uiText('核对原操作')}</button>}
   <footer><button type="button" className="town-secondary" disabled={busy} onClick={onClose}>{checked?uiText('完成'):uiText('取消')}</button><button className="town-primary" type="submit" disabled={busy||checked||invalidSettings||!!uncertain||!ready||!title||(room?!path.trim():!project)}>{busy?uiText('正在创建…'):room?uiText('创建房间'):customRequest&&link.linking?uiText('关联会话'):uiText('创建会话')}</button></footer>
  </form>
 </dialog>;
}
