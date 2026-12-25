import {useEffect,useMemo,useState} from 'react';
import {encodeAntigravityModel} from '../shared/antigravity-models';
import {AntigravityPermissions} from './AntigravityControls';
import {computerStorageKey,isPairedRoomAccess} from './computer-scope';
import {type CreationScope,useZCodeModels,zcodeLevels,zcodeLevelLabel} from './zcode-models';
import {managedDrivers,type ManagedLinkOptions} from './session-drivers';
import {SessionCreationGrid} from './SessionCreationFields';
import {ZCodeAccessOptions,zcodeAccessValue,zcodeAccessHint} from './ZCodeComposerSettings';
import type {ZCodeTurnSettings} from '../shared/agent-connection';
import {AntigravityRegistration,useAgentConnection} from './AgentConnection';
import {sessionAgents,type AppWorkspaceSession,type SessionAgent,type StoredWorkspaceProject} from '../shared/agent-workspace';
import {uiText} from './language';
import {apiGet,ApiResponseError,getAccessMode,getAccessSignal,isLocalContentAccess} from './api';
import {sessionInProject} from './app-workspace-client';
import './session-agent-picker.css';

// A desktop title may span several lines. The workspace creation API accepts one line.
function sessionTitle(value:string){
  return value.replace(/[\u0000-\u001f\u007f]+/gu,' ').trim().slice(0,200)||uiText('未命名会话');
}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
async function codexSessions(projectId:string,signal:AbortSignal){
  const data=await apiGet<ManagedLinkOptions>('/api/workspace/projects/'+encodeURIComponent(projectId)+'/codex/sessions',signal);
  // An older host may reply with the application shell or an unrelated catalog.
  if(!Array.isArray(data?.sessions)||typeof data.available!=='boolean'||data.sessions.some(row=>
    !row||typeof row.id!=='string'||!uuid.test(row.id)||typeof row.title!=='string'||
    row.workspaceSessionId!==undefined&&!uuid.test(row.workspaceSessionId)))return;
  return data;
}

export function useAgentCreation(project:StoredWorkspaceProject|undefined,online:boolean,inputName:string){
  const [choice,setChoice]=useState<SessionAgent>('codex');
  const [existing,setExisting]=useState(false);
  const [source,setSource]=useState('');
  const [model,setModelId]=useState('');
  const [level,setReasoningLevel]=useState('');
  const [permission,setPermission]=useState<NonNullable<ZCodeTurnSettings['access']>>('default');
  const [chosenWorkspace,setWorkspace]=useState('');
  const setModel=(id:string)=>{
    setModelId(id);
    setReasoningLevel(id&&models?.find(item=>item.id===id)?.reasoningLevels?.includes(reasoningLevel)?reasoningLevel:'');
  };
  const [folderSessionId,setFolderSessionId]=useState('');
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState<{scope:CreationScope;agent:SessionAgent;options?:ManagedLinkOptions;error?:'unsupported'|'load'}>();
  const selectable=!!project&&!project.collaboration&&!project.systemGroup&&!isPairedRoomAccess();
  const driver=selectable?managedDrivers.find(item=>item.provider===choice):undefined;
  const agent=driver?.provider??'codex',label=sessionAgents[agent].name;
  const id=selectable&&online?project.id:undefined;
  const host=computerStorageKey(getAccessMode()),access=getAccessSignal();
  const scope=useMemo(()=>id?{project:id,host,access}:undefined,[id,host,access]);
  const connection=useAgentConnection(driver,!!id&&!!driver);
  const setupProject=agent==='antigravity'&&connection.verified&&connection.enabled&&!connection.ready?id:undefined;
  const existingOnly=!!driver&&(connection.history||connection.resume&&!connection.canCreate);
  const linking=selectable&&(existingOnly||existing||!!source);
  const codexLink=linking&&agent==='codex';
  const canRead=driver?connection.ready||connection.history:codexLink;
  const reset=()=>{setSource('');setWorkspace('');setFolderSessionId('');setModel('');setPermission('default');setExisting(false);};
  const choose=(value:SessionAgent)=>{reset();setChoice(value);};
  useEffect(reset,[project?.id,host,access]);
  useEffect(()=>{if(linking){setWorkspace('');setModel('');setPermission('default');}},[linking]);
  useEffect(()=>{
    setResult(undefined);
    if(!scope||!canRead)return;
    const abort=new AbortController();
    const load=driver?driver.options:codexSessions;
    void load(scope.project,abort.signal)
      .then(options=>{
        if(abort.signal.aborted||scope.access.aborted)return;
        setResult(options?{scope,agent,options}:{scope,agent,error:'unsupported'});
      })
      .catch(error=>{
        if(abort.signal.aborted||scope.access.aborted)return;
        const unsupported=error instanceof ApiResponseError&&[404,405,501].includes(error.status);
        setResult({scope,agent,error:unsupported?'unsupported':'load'});
      });
    return ()=>abort.abort();
  },[scope,driver,agent,canRead,connection.history,connection.canCreate,revision]);
  const current=scope===result?.scope&&result?.agent===agent?result:undefined;
  const options=canRead?current?.options:undefined;
  const selected=linking&&source?options?.sessions.find(item=>item.id===source):undefined;
  const readOnly=codexLink||!!selected?.workspaceSessionId;
  const name=readOnly?(selected?sessionTitle(selected.title):''):inputName;
  const optional=selectable&&!linking;
  const title=name.trim()||(optional?uiText('新会话'):'');
  const localCatalog=options?.scope==='all'&&(agent==='antigravity'||isLocalContentAccess());
  const localProjects=agent==='zcode'&&localCatalog;
  const folders=localProjects?options.projects:undefined;
  const validFolder=!folderSessionId||folders?.some(item=>item.id===folderSessionId);
  const creatingZCode=agent==='zcode'&&!linking&&connection.canCreate&&options?.available;
  const canSetAccess=!!creatingZCode&&connection.resume;
  const modes=canSetAccess&&connection.connection?.zcodeModes===true;
  const validAccess=permission==='default'||canSetAccess&&(permission==='read-only'||modes);
  const catalog=useZCodeModels(creatingZCode?scope:undefined,connection.connection?.models);
  const newAntigravity=agent==='antigravity'&&!linking&&connection.canCreate&&options?.available;
  const workspace=newAntigravity&&localCatalog&&options.canCreateHere===false&&options.antigravityWorkspace?.folder&&
    /^[a-f0-9]{64}$/.test(options.antigravityWorkspace.id)?options.antigravityWorkspace:undefined;
  const usingWorkspace=!!workspace&&workspace.id===chosenWorkspace;
  const creatingAntigravity=newAntigravity&&(options.canCreateHere||!!workspace);
  const models=creatingAntigravity?connection.connection?.models:catalog.models;
  const selectedModel=models?.find(item=>item.id===model);
  const reasoningLevels=zcodeLevels(selectedModel);
  const reasoningLevel=reasoningLevels.length>1&&reasoningLevels.includes(level)?level:
    (creatingAntigravity?selectedModel?.defaultReasoningLevel??'':'');
  const requestedModel=creatingAntigravity?encodeAntigravityModel(model,reasoningLevel||undefined):model;
  const validModel=!model||!!(selectedModel&&requestedModel);
  const ready=!!id&&canRead&&(linking?!!selected&&(!codexLink||options?.available===true):
    connection.canCreate&&options?.available===true&&(agent!=='antigravity'||options.canCreateHere===true||usingWorkspace)&&!!validFolder&&!!validModel&&validAccess);
  const hint=!id||!driver&&!codexLink?'':connection.busy||canRead&&!current?uiText('正在检查 {0}…',label):
    current?.error==='unsupported'?uiText('此主机暂不支持关联 {0} 会话。',label):
    current?.error||(codexLink||!linking)&&options?.available===false?uiText('暂时无法读取 {0} 会话列表。',label):
    workspace?uiText('此文件夹与房间目录不同，Antigravity 只会在所选文件夹中工作。'):
    !validAccess?uiText('此主机不支持之前选择的权限模式，请重新选择。'):
    !linking&&agent==='antigravity'&&options?.canCreateHere===false?uiText('此房间与 Antigravity 的授权文件夹不一致。'):
    creatingAntigravity?uiText('发送第一条消息后，会话会保存到 {0}。',label):
    linking&&options&&!options.sessions.length?(codexLink||localCatalog?uiText('没有可关联的 {0} 会话。',label):uiText('此文件夹中没有可关联的 {0} 会话。',label)):
    readOnly&&selected?uiText('保留原会话的名称、消息和工作目录。'):
    codexLink?uiText('选择要关联的 {0} 会话。',label):
    connection.firstMessage&&!linking?connection.firstMessage:
    connection.hint?connection.hint:
    connection.ready&&options?.available?(linking?uiText('继续原会话'):uiText('使用主机上的 {0} 和这个房间的工作目录。',label)):
    uiText('请在功能状态中重新连接 {0}。',label);
  const request=codexLink?{agent,sourceSessionId:selected?.id}:driver?{
    agent:driver.provider,...driver.binding(selected?.id??''),
    ...(!linking&&localProjects&&validFolder&&folderSessionId?{folderSessionId}:{}),
    ...(usingWorkspace?{antigravityWorkspace:workspace.id}:{}),
    ...(canSetAccess&&permission!=='default'?{access:permission}:{}),
    ...(selectedModel?{model:requestedModel,...(reasoningLevel&&!creatingAntigravity?{reasoningLevel}:{})}:{})
  }:undefined;
  const checkResult=(session:AppWorkspaceSession)=>{
    if(!session||typeof session.id!=='string'||session.agent!==agent||!sessionInProject(session,project?.id)||
      codexLink&&(!source||session.nativeThreadId!==source||session.archived||!!session.executionDriver)||
      (selected?.workspaceSessionId?session.id!==selected.workspaceSessionId:!codexLink&&session.projectId!==project?.id))
      throw Error(uiText('原操作回执不完整，请核对目录。'));
  };
  const refresh=()=>{if(linking)setExisting(true);setSource('');setFolderSessionId('');setWorkspace('');setRevision(n=>n+1);};
  return {selectable,agent,request,label,choose,source,setSource,options,ready,hint,linking,existingOnly,setExisting,
    name,title,optional,readOnly,folders,folderSessionId,setFolderSessionId,models,model,setModel,checkResult,refresh,
    reasoningLevel,reasoningLevels,setReasoningLevel,permission,setPermission,canSetAccess,modes,validAccess,catalog,
    workspace,chosenWorkspace,setWorkspace,creatingAntigravity,setupProject,recheck:connection.load,
    folderMismatch:agent==='antigravity'&&connection.connection?.antigravityFolderMismatch,
    legacyAntigravity:creatingAntigravity&&connection.connection?.antigravityModelIds===false,
    retry:!!current?.error||(codexLink||!linking)&&options?.available===false};
}
export function SessionAgentPicker({creation,disabled,sidebar=false,onChange}:{creation:ReturnType<typeof useAgentCreation>;disabled:boolean;sidebar?:boolean;onChange?:()=>void}){
  const {selectable,agent,choose}=creation;
  if(!selectable&&!sidebar)return null;
  return <label>{sidebar?'Agent':uiText('会话应用')}<select aria-label={uiText(sidebar?'新会话 Agent':'会话应用')} disabled={disabled}
    value={agent} onChange={e=>{choose(e.target.value as SessionAgent);onChange?.();}}>
    <option value="codex">{sidebar?'GPT':'GPT (Codex)'}</option>
    {selectable&&managedDrivers.map(item=><option key={item.provider} value={item.provider}>{item.name}</option>)}
  </select></label>;
}

export function SessionLink({creation,disabled,name,setName}:{creation:ReturnType<typeof useAgentCreation>;disabled:boolean;name:string;setName:(value:string)=>void}){
  const {existingOnly,linking,setExisting,options,source,setSource,hint,folders,folderSessionId,setFolderSessionId,model,models=[],setModel}=creation;
  const {reasoningLevel,reasoningLevels,setReasoningLevel,permission,setPermission,canSetAccess,modes,catalog,workspace}=creation;
  if(!creation.selectable)return null;
  const folderCounts=new Map<string,number>();
  for(const {folder} of folders??[])folderCounts.set(folder,(folderCounts.get(folder)??0)+1);
  const selectSource=(id:string)=>{
    const previous=options?.sessions.find(s=>s.id===source);
    const selected=options?.sessions.find(s=>s.id===id);
    if(creation.agent!=='codex'&&!selected?.workspaceSessionId&&(!name.trim()||previous&&name===sessionTitle(previous.title)&&!previous.workspaceSessionId))setName(selected?sessionTitle(selected.title):'');
    if(id)setExisting(true);
    setSource(id);
  };
  return <div className="session-link">
    <div className="session-link-choice" role="group" aria-label={uiText('会话方式')}>
      <button type="button" disabled={disabled||existingOnly} aria-pressed={!linking} onClick={()=>{selectSource('');setExisting(false);}}>{uiText('新建')}</button>
      <button type="button" disabled={disabled} aria-pressed={linking} onClick={()=>setExisting(true)}>{uiText('关联已有会话')}</button>
    </div>
    {workspace&&<label>{uiText('Antigravity 授权文件夹')}
      <select value={creation.chosenWorkspace} disabled={disabled} onChange={e=>creation.setWorkspace(e.target.value)}>
        <option value="">{uiText('请选择文件夹')}</option>
        <option value={workspace.id}>{workspace.folder}</option>
      </select>
    </label>}
    {(creation.agent==='zcode'||creation.creatingAntigravity)&&!linking&&<SessionCreationGrid
      model={<select aria-label={uiText('模型')} value={model} disabled={disabled||!models.length&&!model} onChange={e=>setModel(e.target.value)}>
        <option value="">{uiText('主机默认')}</option>
        {model&&!models.some(item=>item.id===model)&&<option value={model} disabled>{uiText('所选模型已不可用，请重新选择。')}</option>}
        {models.map(item=><option key={item.id} value={item.id}>{item.name||item.id}</option>)}
      </select>}
      effort={<select aria-label={uiText('思考强度')} value={reasoningLevel} disabled={disabled||reasoningLevels.length<2} onChange={e=>setReasoningLevel(e.target.value)}>
        <option value="">{!model?uiText('先选择模型'):reasoningLevels.length===0?uiText('不可调整'):
          reasoningLevels.length===1?zcodeLevelLabel(reasoningLevels[0]):uiText('主机默认')}</option>
        {reasoningLevels.length>1&&reasoningLevels.map(level=><option key={level} value={level}>{zcodeLevelLabel(level)}</option>)}
      </select>}
      permissionAction={creation.agent==='antigravity'}
      permission={creation.agent==='antigravity'?<AntigravityPermissions creation disabled={disabled} mismatch={creation.folderMismatch}/>:<select aria-label={uiText('权限模式')} value={creation.validAccess?permission:''} disabled={disabled||!canSetAccess}
        onChange={e=>setPermission(zcodeAccessValue(e.target.value))}>
        {!creation.validAccess&&<option value="" disabled>{uiText('请选择权限模式')}</option>}
        <ZCodeAccessOptions modes={modes}/>
      </select>}/>}
    {creation.folderMismatch&&!linking&&<p className="town-muted" role="status">{uiText('项目文件夹和当前连接的文件夹不同。请在主机的 Antigravity → Automations → Cloustra 中核对工作区。')}</p>}
    {creation.legacyAntigravity&&<p className="town-muted">{uiText('重新打开主机上的 Antigravity，即可加载更多模型和思考强度。')}</p>}
    {creation.creatingAntigravity&&model.startsWith('gemini-')&&<p className="town-muted">{uiText('所选模型不可用时，Antigravity 可能改用 Flash。')}</p>}
    {catalog.loading&&<p role="status" className="town-muted">{uiText('正在读取模型设置…')}</p>}
    {catalog.error&&<>
      <p role="status" className="town-muted">{catalog.error}</p>
      <button type="button" className="town-secondary" disabled={disabled} onClick={catalog.retry}>{uiText('重试加载')}</button>
    </>}
    {modes&&permission!=='default'&&<p className="town-muted">{zcodeAccessHint(permission)} {uiText('此设置适用于这条 ZCode 会话。')}</p>}
    {options&&linking&&!!options.sessions.length&&<label>{uiText('关联会话')}<select value={source} disabled={disabled} onChange={e=>selectSource(e.target.value)}>
      <option value="">{uiText('选择会话')}</option>
      {options.sessions.map(item=><option key={item.id} value={item.id}>
        {[item.title||uiText('未命名会话'),item.projectName,item.folder,item.id.slice(-6)].filter(Boolean).join(' · ')}
      </option>)}
    </select></label>}
    {!linking&&!!folders?.length&&<>
      <label>{uiText('ZCode 项目文件夹')}<select value={folderSessionId} disabled={disabled} onChange={e=>setFolderSessionId(e.target.value)}>
        <option value="">{uiText('房间目录（默认）')}</option>
        {folders.map(item=><option key={item.id} value={item.id}>
          {folderCounts.get(item.folder)===1?item.folder:[item.folder,item.title,item.id.slice(-6)].filter(Boolean).join(' · ')}
        </option>)}
      </select></label>
      <p className="town-muted">{uiText('ZCode 按文件夹显示会话。')}</p>
    </>}
    {linking&&creation.agent==='antigravity'&&options?.available&&<p className="town-muted">
      {uiText('仅列出主机上尚未加入此房间的本地会话，不含云端会话。')}
    </p>}
    {hint&&(!creation.setupProject||linking)&&<p className="town-muted" role="status">{hint}</p>}
    {creation.setupProject&&<div className="session-agent-setup">
      <AntigravityRegistration disabled={disabled} projectId={creation.setupProject} onReturn={creation.recheck}/>
    </div>}
    {(creation.retry||linking&&options&&(!options.sessions.length||creation.agent==='antigravity')||!!workspace)&&<button type="button" disabled={disabled} className="town-secondary" onClick={creation.refresh}>{uiText('刷新列表')}</button>}
  </div>;
}
