import {uiText} from '../language';
import {useDraftClipboard} from '../DraftClipboard';
import {useVisibleReply} from '../use-visible-reply';
import {serverReply} from '../server-session-activity';
import {SessionTitle} from '../SessionActivityTabs';
import {MspaceDockContext,WorkspaceToolbarSection} from '../WorkspaceToolbar';
import {CodexVoiceChat} from '../CodexVoiceChat';
import {uwLauncherRect} from '../tool-window-geometry';
import {createDeliveryMonitor} from '../delivery-monitor';
import {ContinueNativeTurn} from '../ContinueNativeTurn';
import {StopNativeTurn} from '../StopNativeTurn';
import {mergeServerHistory} from './server-history';
import {useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {apiGet,apiPost,ApiResponseError,errorText,isPairedRoomAccess} from '../api';
import {SessionConversation} from '../SessionConversation';
import {serverConversationItems} from '../../shared/agent-workbench';
import {ServerSidebar} from './ServerSidebar';
import {effortLabels,ServerSettings,ServerPendingPanel} from './ServerUwContent';
import {useChenSessionTools} from '../ThemeToggle';
import {Icon} from '../icons';
import {useConversationScroll,useSessionScrollMemory} from '../useConversationScroll';
import {SessionTextInput} from '../SessionDraftInput';
import {HumanBrowserInbox} from '../human-browser/HumanBrowserPanel';
import {FileCenterButton} from '../FileCenterButton';
import {ComposerTools,ComposerSubmitButton,ComposerTurnActions} from '../ComposerTools';
import {ComposerDropForm} from '../ComposerDropForm';
import {CodexDraftImages} from '../CodexDraftImages';
import {CodexDraftFiles} from '../CodexDraftFiles';
import {CodexDrafts,validateCodexImageFiles,isComposerImage,validateCodexDocumentFiles} from '../codex-sync';
import type {CodexDelivery} from '../../shared/codex-sync';
import type {UploadProgressListener} from '../upload-transport';
import {uploadCodexImage,uploadUwDocument,prepareCodexInputs} from '../api';
import {readDraftImages} from '../draft-clipboard-data';
import {shouldSendOnEnter} from '../mobile';
import {CompanionLauncher} from '../CompanionLauncher';
import {MagicSpace} from '../MagicSpace';
import {useToolWindows} from '../ToolWindows';
import {computerBasePath} from '../computer-scope';
import {SessionPendingBadge} from '../SessionPendingBadge';
import {SessionInteractionsButton} from '../SessionInteractionsButton';
import {computerStorageKey} from '../computer-scope';
import {serverSendSchema} from '../../shared/agent-workbench';
import type {ServerCatalog,ServerDirectory,ServerSession,ServerSend,ServerCreate} from '../../shared/agent-workbench';
import {UwDocumentScope} from '../uw-document-client';
import {openMagicSpace} from '../magic-space-client';
import {ToolWindowSourcesContext,useRegisterToolWindowSource,useToolWindowRuntime} from '../tool-window-sources';
import {useServerPrompts} from './server-prompts';
import './codex-server.css';
const base='/api/codex-server';
const stateLabel:Record<ServerSession['state'],string>={idle:'准备就绪',sending:'正在提交',running:'正在处理',completed:'已完成',failed:'已结束',unknown:'正在恢复连接'};
function readMemory(key:string):unknown{try{return JSON.parse(sessionStorage.getItem(computerStorageKey('codex-server:'+key))??'null');}catch{return null;}}
function saveMemory(key:string,value:unknown){try{sessionStorage.setItem(computerStorageKey('codex-server:'+key),JSON.stringify(value));}catch{}}
function loadDrafts():Record<string,string>{const value=readMemory('drafts');return value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).filter(([k,v])=>typeof v==='string'&&k.length<100)):{};}
function loadAttempts(){const value=readMemory('attempts'),map=new Map<string,ServerSend>();if(Array.isArray(value))for(const row of value){if(!Array.isArray(row)||typeof row[0]!=='string')continue;const parsed=serverSendSchema.safeParse(row[1]);if(parsed.success)map.set(row[0],parsed.data);}return map;}
function loadSelected(){try{return sessionStorage.getItem(computerStorageKey('codex-server:selected'))??'';}catch{return '';}}
export function CodexServerWorkspace({sessionId,embedded=false,archived=false,ready=true,active:visible=true}:{sessionId?:string;archived?:boolean;embedded?:boolean;ready?:boolean;active?:boolean}={}){
 const [directory,setDirectory]=useState<ServerDirectory|null>(null),[selected,setSelected]=useState(()=>sessionId??loadSelected()),[detail,setDetail]=useState<ServerSession|null>(null);
 const [creating,setCreating]=useState(false),[title,setTitle]=useState('新会话'),[project,setProject]=useState(''),[drawer,setDrawer]=useState(false);
 const [model,setModel]=useState(''),[effort,setEffort]=useState(''),[drafts,setDrafts]=useState<Record<string,string>>(loadDrafts);
 const [historyBusy,setHistoryBusy]=useState(false),[readError,setReadError]=useState('');
 const chenTools=useChenSessionTools();
 const [savingSettings,setSavingSettings]=useState<Set<string>>(()=>new Set());
 const settingsBusy=savingSettings.has(selected);
 const readOnly=archived||(!creating&&detail?.id===selected&&!!detail.archived);
 const canWrite=ready&&visible&&!readError&&!readOnly;
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[connectionError,setConnectionError]=useState(''),[connecting,setConnecting]=useState(false),[pendingVersion,bumpPending]=useState(0);
 const posting=useRef<{sessionId:string;requestId:string}|null>(null),observed=useRef(new Map<string,string>());
 const attempts=useRef(loadAttempts()),creation=useRef<ServerCreate|null>(null),active=useRef(selected),mounted=useRef(true),inputRef=useRef<HTMLTextAreaElement>(null),picker=useRef<HTMLInputElement>(null),pickerOwner=useRef(''),attachments=useRef(new CodexDrafts()),previews=useRef(new Set<string>()),uploads=useRef(new Map<string,AbortController>());
 active.current=selected;
 useRegisterToolWindowSource(selected,detail?.id===selected?detail.title:directory?.sessions.find(s=>s.id===selected)?.title??'Codex Server','codex-server');
 const sources=useContext(ToolWindowSourcesContext),computerBase=computerBasePath();
 const mspaceDock=useContext(MspaceDockContext);
 const runtime=useToolWindowRuntime({computerBase,threadId:selected,sessionTitle:''});
 const currentSession=detail?.id===selected?detail:null;
 const prompts=useServerPrompts(selected,currentSession);
 const onSettingsBusy=useCallback((saving:boolean)=>setSavingSettings(prev=>{
  const next=new Set(prev);if(saving)next.add(selected);else next.delete(selected);return next;
 }),[selected]);
 const windows=useToolWindows();
 const scrollMemory=useSessionScrollMemory();
 const history=useConversationScroll('server:'+selected,visible&&!!selected&&!creating,scrollMemory);
 const conversation=useMemo(()=>detail?serverConversationItems(detail):[],[detail]);
 const replyDetail=detail&&detail.id===selected?{session:{id:detail.id,provider:'codex' as const,title:detail.title,cwd:detail.cwd,updatedAt:detail.updatedAt,model:detail.model,archived:readOnly,state:detail.state,stateSource:'codex-server',capabilities:{read:true,send:!readOnly,interrupt:!readOnly}},coverage:'partial' as const,items:conversation,latestTurn:serverReply(detail)}:null;
 useVisibleReply(replyDetail,history.viewport,visible&&!creating&&!drawer&&!readError);
 const openUw=(tab:'supervision'|'settings',anchor?:HTMLButtonElement)=>{
  if(!selected)return;
  const owner={computerBase:computerBasePath(),threadId:selected,sessionTitle:detail?.title??'Codex Server'};
  windows.open(tab==='settings'?{kind:'session-settings',owner}:{kind:'uw',owner,tab,launcher:uwLauncherRect(anchor??null)});
 };
 const changeMagicOpen=useCallback((open:boolean)=>{if(open&&selected)windows.open({kind:'magic-space',owner:{computerBase:computerBasePath(),threadId:selected,sessionTitle:detail?.title??'Codex Server'}});},[windows,selected,detail?.title]);
 const [sessionCatalog,setSessionCatalog]=useState<{id:string;value:ServerCatalog}|null>(null);
 const catalog=selected?(sessionCatalog?.id===selected?sessionCatalog.value:null):directory?.catalog,models=catalog?.models??[],draft=drafts[selected]??'',attempt=attempts.current.get(selected);
 useEffect(()=>saveMemory('drafts',drafts),[drafts]);
 const attachmentDraft=attachments.current.get(selected);
 const bump=()=>bumpPending(n=>n+1);
 const upload=async(id:string,key:string,file:File,image:boolean)=>{
   const controller=new AbortController();
   uploads.current.set(key,controller);
   bump();
   const progress:UploadProgressListener=value=>{
    if(!mounted.current||controller.signal.aborted)return;
    if(image)attachments.current.updateImageUploadProgress(id,key,value);
    else attachments.current.updateFileUploadProgress(id,key,value);
    bump();
   };
   try{
    if(image)attachments.current.completeImageUpload(id,key,await uploadCodexImage(file,controller.signal,progress,id));
    else attachments.current.completeFileUpload(id,key,await uploadUwDocument(id,file,controller.signal,progress,'deferred'));
   }
   catch(e){if(image)attachments.current.failImageUpload(id,key,errorText(e));else attachments.current.failFileUpload(id,key,errorText(e));}
   finally{uploads.current.delete(key);if(mounted.current)bump();}
 };
 const retryUpload=(key:string,kind:'image'|'file')=>{
  if(!canWrite||busy||!selected||attempts.current.has(selected))return;
  const file=attachments.current.retryUpload(selected,key,kind);
  if(file)void upload(selected,key,file,kind==='image');
 };
 const addFiles=async(id:string,files:File[])=>{
  if(!canWrite||!id||attempts.current.has(id)||!files.length)return;
  const images=files.filter(isComposerImage),others=files.filter(f=>!isComposerImage(f));
  const issue=validateCodexImageFiles(images,attachments.current.get(id).images.length)||validateCodexDocumentFiles(others,attachments.current.get(id).files.length);
  if(issue){setError(issue);return;}
  await Promise.all(files.map(file=>{
   const image=isComposerImage(file),key=crypto.randomUUID();
   if(image){const previewUrl=URL.createObjectURL(file);previews.current.add(previewUrl);attachments.current.beginImageUpload(id,{id:key,name:file.name,previewUrl,sourceFile:file});}
   else attachments.current.beginFileUpload(id,{id:key,name:file.name,sourceFile:file});
   return upload(id,key,file,image);
  }));
 };
 const clipboard=useDraftClipboard({
  scope:selected,input:inputRef,images:attachmentDraft.images,files:attachmentDraft.files,
  disabled:!canWrite||busy||!!attempt,addFiles:files=>void addFiles(selected,files),
  edit:text=>setDrafts(d=>({...d,[selected]:text}))
 });
 useEffect(()=>()=>{for(const c of uploads.current.values())c.abort();for(const url of previews.current)URL.revokeObjectURL(url);},[]);
 const rememberAttempt=useCallback((id:string,value?:ServerSend)=>{
  if(value)attempts.current.set(id,value);else attempts.current.delete(id);
  saveMemory('attempts',[...attempts.current]);bumpPending(n=>n+1);
 },[]);
 const refreshDirectory=useCallback(async(signal?:AbortSignal)=>{const d=await apiGet<ServerDirectory>(base,signal);if(!mounted.current)return;setDirectory(d);if(!sessionId&&!active.current&&d.sessions.length)setSelected(d.sessions[0].id);},[sessionId]);
 const accept=useCallback((s:ServerSession,recovered?:CodexDelivery)=>{
  if(!mounted.current)return;
  const sent=attempts.current.get(s.id);
  const receipt=sent&&(s.messages.find(m=>m.role==='user'&&m.id===sent.requestId)??
   (recovered?.threadId===s.id&&recovered.requestId===sent.requestId?{turnId:recovered.turnId,delivery:recovered}:undefined));
  if(sent&&receipt){
   observed.current.set(s.id,sent.requestId);
   if(posting.current?.sessionId===s.id&&posting.current.requestId===sent.requestId){posting.current=null;setBusy(false);}
   const status=receipt.delivery?.status;
   if(status!=='submitting'){
    observed.current.delete(s.id);rememberAttempt(s.id);
    if(status==='failed'&&!receipt.turnId){
     const submission=attachments.current.get(s.id).attempt;
     const reason=receipt.delivery?.error??'消息未送达。';
     if(submission)attachments.current.rejectUnsent(submission,reason);
     if(active.current===s.id)setError(reason);
    }else{
     if(status==='delivery_unknown'&&active.current===s.id)setError(receipt.delivery?.error??'原生送达待核实。');
     setDrafts(d=>({...d,[s.id]:''}));attachments.current.discard(s.id);
    }
   }
  }
  if(active.current===s.id)setDetail(current=>current?.id===s.id&&Date.parse(current.updatedAt)>Date.parse(s.updatedAt)?current:mergeServerHistory(current,s));
  setDirectory(d=>{
   if(!d)return d;
   const others=d.sessions.filter(x=>x.id!==s.id);
   // A selected archive still receives history updates, but stays out of the active directory.
   if(s.archived)return others.length===d.sessions.length?d:{...d,sessions:others};
   return {...d,sessions:[{...s,pendingCount:s.pending.length},...others]};
  });
 },[rememberAttempt]);
 useEffect(()=>{mounted.current=true;const c=new AbortController();void refreshDirectory(c.signal).catch(e=>{if(!c.signal.aborted)setError(errorText(e));});return()=>{mounted.current=false;c.abort();};},[refreshDirectory]);
 useEffect(()=>{
  setDetail(current=>current?.id===selected?current:null);setError('');settingsFor.current='';setModel('');setEffort('');
  if(!selected||!ready||!visible)return;
  try{sessionStorage.setItem(computerStorageKey('codex-server:selected'),selected);}catch{}
  let disposed=false,polling=false,cycles=0,timer:ReturnType<typeof setTimeout>;const c=new AbortController();
  const poll=async()=>{
   if(disposed||polling)return;polling=true;
   try{
    if(document.visibilityState==='hidden')return;
    const version=prompts.controller.generation();
    const s=await apiGet<ServerSession>(`${base}/sessions/${selected}`,c.signal);
    if(disposed||version!==prompts.controller.generation())return;
    if(s.id!==selected)throw Error('读取结果与当前 Server 会话不匹配。');
    setReadError('');accept(s);
    if(++cycles%5===0)await refreshDirectory(c.signal);
   }
   catch(e){if(!disposed&&!c.signal.aborted){setReadError(errorText(e));}}
   finally{polling=false;if(!disposed)timer=setTimeout(()=>void poll(),1200);}
  };
  const foreground=()=>{clearTimeout(timer);if(!disposed)void poll();};
  void poll();document.addEventListener('visibilitychange',foreground);
  return()=>{disposed=true;c.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',foreground);};
 },[selected,accept,refreshDirectory,ready,visible,prompts.controller]);
 // Initialize selectors once for the selected session; polling never overwrites an unsent choice.
 const settingsFor=useRef('');
 useEffect(()=>{
  if(!detail||detail.id!==selected||settingsFor.current===[selected,detail.model,detail.effort].join('|'))return;
  if(catalog?.source&&catalog.catalogState!==undefined&&detail.model&&detail.effort){
   setModel(detail.model);setEffort(detail.effort);settingsFor.current=[selected,detail.model,detail.effort].join('|');return;
  }
  if(!models.length)return;
  const choice=models.find(m=>m.id===detail.model)??models.find(m=>m.isDefault)??models[0];
  setModel(choice.id);setEffort(choice.efforts.includes(detail.effort)?detail.effort:choice.defaultEffort);settingsFor.current=[selected,detail.model,detail.effort].join('|');
 },[detail,selected,models,catalog]);
 const catalogRequest=useRef(0);
 const connect=useCallback(async()=>{
  if(!ready||!visible)return;
  const id=selected,request=++catalogRequest.current;
  const current=()=>mounted.current&&active.current===id&&catalogRequest.current===request;
  setConnecting(true);setConnectionError('');
  try{
   const value=await apiPost<ServerCatalog>(base+'/connect',id?{sessionId:id}:{},65000);
   if(current()){setSessionCatalog({id,value});setConnectionError(value.error);}
  }catch(e){if(current()){setSessionCatalog(null);setConnectionError(errorText(e));}}
  finally{if(current())setConnecting(false);}
 },[selected,ready,visible]);
 const shareSession=chenTools&&visible&&!!currentSession;
 useLayoutEffect(()=>{
  if(!sources||!shareSession||!currentSession)return;
  sources.setRuntime({computerBase,threadId:selected,sessionTitle:currentSession.title},{server:{
   session:currentSession,catalog:catalog??null,catalogLoading:connecting,catalogError:connectionError,refreshCatalog:connect,
   locked:!canWrite||busy||!!attempt,settingsBusy,onSettingsBusy,accept
  }});
 },[sources,computerBase,selected,shareSession,currentSession,catalog,connecting,connectionError,connect,canWrite,busy,attempt,settingsBusy,onSettingsBusy,accept]);
 useLayoutEffect(()=>{
  if(!shareSession||!sources)return;
  return ()=>sources.setRuntime({computerBase,threadId:selected,sessionTitle:''},{server:undefined});
 },[sources,computerBase,selected,shareSession]);
 const create=async()=>{
  if(busy)return;setBusy(true);setError('');
  creation.current??={requestId:crypto.randomUUID(),title:title.trim()||'新会话',projectId:project||null};
  try{const s=await apiPost<ServerSession>(base+'/sessions',creation.current,15000);creation.current=null;setDirectory(d=>d?{...d,sessions:[{...s,pendingCount:s.pending.length},...d.sessions.filter(x=>x.id!==s.id)]}:d);setSelected(s.id);setCreating(false);setDrawer(false);}
  catch(e){if(e instanceof ApiResponseError&&e.status<500)creation.current=null;setError(errorText(e));}finally{setBusy(false);}
 };
 const working=!!detail&&['sending','running','unknown'].includes(detail.state);
 const steerTurn=directory?.capabilities?.steer===1&&detail?.id===selected&&detail.canSteer===true&&detail.state==='running'&&!detail.pending.length?detail.turnId:null;
 const sendModel=steerTurn?detail!.model:model,sendEffort=steerTurn?detail!.effort:effort;
 const offeredEfforts=steerTurn?[sendEffort]:models.find(m=>m.id===model)?.efforts??[];
 const effortOptions=sendEffort&&!offeredEfforts.includes(sendEffort)?[sendEffort,...offeredEfforts]:offeredEfforts;
 const writableSession=detail?.id===selected&&!detail.pending.length&&
  (steerTurn||!working&&catalog?.connected&&catalog.account!=='unavailable');
 const pauseSupported=directory?.capabilities?.resumeInterruptedTurn===1;
 const pausedTurnId=pauseSupported&&currentSession?.state==='failed'&&currentSession.turnId===currentSession.pausedTurnId&&
  !isPairedRoomAccess()&&!currentSession.pending.length?currentSession.pausedTurnId:null;
 const stopTurn=canWrite&&!isPairedRoomAccess()&&detail?.id===selected&&['running','unknown'].includes(detail.state)?detail.turnId:null;
 const hasDraft=!!(draft.trim()||attachmentDraft.images.length||attachmentDraft.files.length);
 const canSubmit=canWrite&&!settingsBusy&&!busy&&!attempt&&!!writableSession&&!!sendModel&&!!sendEffort&&
  hasDraft&&
  attachmentDraft.images.every(i=>i.state==='ready')&&attachmentDraft.files.every(f=>f.state==='ready');
 const send=async(recover=false)=>{
  const id=selected;let outgoing=attempts.current.get(id);
  if(!canWrite||busy||posting.current||!id||(!recover&&!canSubmit)||
    (recover&&(!outgoing||observed.current.get(id)===outgoing.requestId)))return;
  const ticket={sessionId:id,requestId:outgoing?.requestId??crypto.randomUUID()};
  posting.current=ticket;setBusy(true);setError('');
  try{
   if(!outgoing){
    attachments.current.edit(id,draft);
    const submission=await attachments.current.prepare(id,ticket.requestId,(body,lookupOnly)=>prepareCodexInputs(id,body,lookupOnly));
    outgoing={requestId:submission.requestId,text:submission.text,model:sendModel,effort:sendEffort,...steerTurn?{expectedTurnId:steerTurn}:{},
     ...submission.attachmentIds?.length?{attachmentIds:[...submission.attachmentIds]}:{}};
    ticket.requestId=outgoing.requestId;rememberAttempt(id,outgoing);
   }
   const response=await apiPost<ServerSession>(`${base}/sessions/${id}/messages`,outgoing,15000);
   if(posting.current===ticket)accept(response);
  }catch(e){
   if(!mounted.current||posting.current!==ticket)return;
   if(e instanceof ApiResponseError&&e.status<500){
    rememberAttempt(id);const submitted=attachments.current.get(id).attempt;
    if(submitted)attachments.current.rejectUnsent(submitted,errorText(e));
   }
   if(active.current===id)setError(errorText(e));
  }finally{if(posting.current===ticket){posting.current=null;if(mounted.current)setBusy(false);}}
 };
 const currentDetail=useRef(detail);currentDetail.current=detail;
 const [absent,setAbsent]=useState('');
 useEffect(()=>{
  if(!attempt||!canWrite||busy||observed.current.get(selected)===attempt.requestId)return;
  const id=selected,requestId=attempt.requestId;
  const monitor=createDeliveryMonitor({threadId:id,recent:false,requests:()=>[requestId],
    active:()=>!document.hidden&&navigator.onLine!==false,fallbackMs:()=>5000,error:e=>setReadError(errorText(e)),
    receive:rows=>{
      if(attempts.current.get(id)?.requestId!==requestId)return;
      const receipt=rows.find(row=>row.requestId===requestId);
      setAbsent(receipt?'':requestId);
      if(receipt&&currentDetail.current?.id===id)accept(currentDetail.current,receipt);
    }});
  monitor.trigger(true);return monitor.stop;
 },[attempt,canWrite,busy,selected,accept]);
 const stopping=useRef(''),[stopPending,setStopPending]=useState('');
 const action=async(kind:'sync'|'stop')=>{
  if(!canWrite||!selected)return;
  const id=selected;
  if(kind==='stop'){
   if(detail?.id!==id||!detail.turnId)return;
   const key=id+':'+detail.turnId;if(stopping.current===key)return;
   stopping.current=key;setStopPending(key);setError('');
   try{accept(await apiPost<ServerSession>(`${base}/sessions/${id}/stop`,{},15000));}
   catch(e){if(active.current===id)setError(errorText(e));}
   finally{if(stopping.current===key){stopping.current='';setStopPending('');}}
   return;
  }
  if(busy)return;
  setBusy(true);setError('');
  try{accept(await apiGet<ServerSession>(`${base}/sessions/${id}/sync`,undefined,35000));}
  catch(e){if(active.current===id)setError(errorText(e));}finally{setBusy(false);}
 };
 const magicSpace=async()=>{
  const id=selected;if(!id)return;
  try{
   if(canWrite&&detail?.id===id&&!['sending','running','unknown'].includes(detail.state)&&model&&effort&&catalog?.connected&&(detail.model!==model||detail.effort!==effort))
    accept(await apiPost<ServerSession>(`${base}/sessions/${id}/settings`,{model,effort},15000));
   if(active.current===id)openMagicSpace(id);
  }catch(e){if(active.current===id)setError(errorText(e));}
 };
 useEffect(()=>{if(selected)void connect();return()=>{catalogRequest.current++;};},[selected,connect]);
 const older=async()=>{if(!ready||historyBusy||!detail?.history?.before)return;setHistoryBusy(true);try{const page=await apiGet<ServerSession>(`${base}/sessions/${selected}/history?before=${encodeURIComponent(detail.history.before)}`);if(active.current===page.id){history.preparePrepend();setDetail(current=>mergeServerHistory(current,page,true));}}catch(e){setError(errorText(e));}finally{setHistoryBusy(false);}};
 const newSession=(projectId='')=>{setCreating(true);setProject(projectId);setTitle('新会话');setDrawer(false);setError('');};
 const connectionLabel=connecting?'连接中…':catalog?.connected?'刷新连接':'连接主机';
 const connectionTools=<>
  <span className={'cs-status '+(catalog?.connected?'online':'')}>{catalog?.connected?uiText('已连接'):uiText('未连接')}</span>
  <button type="button" className="icon-button" aria-label={connectionLabel} title={connectionLabel} disabled={connecting||!ready||!visible} onClick={()=>void connect()}>
   <Icon name="refresh" size={20}/>{!catalog?.connected&&<span>{connectionLabel}</span>}
  </button>
  {selected&&!creating&&<SessionInteractionsButton threadId={selected} count={detail?.pending.length} onOpen={anchor=>openUw('supervision',anchor)}/>}
 </>;
 return <div className={`app application-workspace cs-workspace${embedded?' cs-embedded':''}`} aria-label={uiText('Codex Server 工作台')} data-pending-version={pendingVersion}>
  {drawer&&<button className="drawer-backdrop sidebar-backdrop" aria-label={uiText('关闭会话列表')} onClick={()=>setDrawer(false)}/>}
  {!embedded&&<ServerSidebar directory={directory} selected={creating?'':selected} open={drawer} onClose={()=>setDrawer(false)} onSelect={id=>{setSelected(id);setCreating(false);setDrawer(false);}} onNew={newSession} onRefresh={()=>void refreshDirectory().catch(e=>setError(errorText(e)))}/> }
  <main className="main cs-main">
   <WorkspaceToolbarSection active={visible}><header className="topbar cs-header"><button className="icon-button mobile-menu cs-mobile" aria-label={uiText('打开会话列表')} onClick={()=>setDrawer(true)}><Icon name="menu" size={22}/></button><div className="cs-heading"><span className="cs-caption">{embedded?uiText('协作楼 / GPT · 主机额度'):uiText('项目 / Codex Server')}</span><SessionTitle id={creating?null:selected} title={creating||!selected?uiText('新建会话'):detail?.title??uiText('正在读取会话')}/></div><div className="cs-connect">{selected&&!creating&&<>{!mspaceDock&&<button className="button cs-magic" aria-label={uiText('打开 M 空间')} onClick={()=>void magicSpace()}><Icon name="folder" size={17}/><span>{uiText('M 空间')}</span></button>}<button className="icon-button" aria-label={uiText('会话设置')} onClick={()=>openUw('settings')}><Icon name="settings" size={19}/></button></>}{connectionTools}</div></header></WorkspaceToolbarSection>
   {readOnly&&!embedded&&<p className="session-archive-notice">{uiText('会话已归档，仅供查看。')}</p>}
   {!readOnly&&!canWrite&&<p className="cs-error" role="status">{uiText('连接暂不可用，记录和草稿已保留。')}</p>}
   {(error||readError)&&<div className="cs-error" role="alert">{uiText(error||readError)}</div>}
   {(connectionError||catalog?.error)&&<div className="cs-error" role="alert">{connectionError||catalog?.error}</div>}
   {creating||!selected?<div className="cs-welcome"><Icon name="chat" size={36}/><h2>{uiText('开始一段新的工作')}</h2><p>{uiText('选择项目并创建会话，文件和工作记录保存在主机。')}</p><form onSubmit={e=>{e.preventDefault();void create();}} className="cs-create"><label>{uiText('项目')}<select aria-label={uiText('会话所属项目')} value={project} disabled={!canWrite||busy||!!creation.current} onChange={e=>setProject(e.target.value)}><option value="">{uiText('独立工作目录')}</option>{directory?.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>{uiText('会话名称')}<input value={title} disabled={!canWrite||busy||!!creation.current} onChange={e=>setTitle(e.target.value)} maxLength={160}/></label><button className="button primary" disabled={!directory||busy||!title.trim()} type="submit">{busy?uiText('正在创建…'):creation.current?uiText('核对同次创建'):uiText('创建会话')}</button></form></div>:<>
    <div className="main-body cs-transcript" ref={history.viewportRef} aria-label={uiText('Codex Server 对话')}><div className="page-content application-content" ref={history.contentRef}>
     {!!detail?.history?.before&&<button className="button" disabled={historyBusy||!ready} onClick={()=>void older()}>{historyBusy?uiText('正在读取…'):uiText('读取更早记录')}</button>}
     {!detail?.messages.length&&<div className="page-intro cs-empty"><Icon name="chat" size={32}/><h2>{detail?.title??uiText('正在读取会话')}</h2><p>{uiText('描述目标，或添加需要处理的图片、文件。')}</p></div>}
     {detail&&<UwDocumentScope.Provider value={selected}><SessionConversation application="codex" items={conversation}/></UwDocumentScope.Provider>}
     {!chenTools&&!!currentSession?.pending.length&&<div className="codex-question-record"><strong>{uiText('有 ')}{currentSession.pending.length}{uiText(' 项待你处理')}</strong><button type="button" className="button" onClick={()=>openUw('supervision')}>{uiText('在会话交互中回答')}</button></div>}
     {detail&&!pausedTurnId&&<div className="cs-activity-state">
      <span className="native-activity-label" role="status"><SessionPendingBadge count={detail.pending.length}/>{working&&<i className="spinner"/>}<span>{detail.pending.length?uiText('等待你的回答'):stateLabel[detail.state]}{detail.error?' · '+detail.error:''}</span></span>
     </div>}
     {chenTools&&!!currentSession?.pending.length&&!runtime?.showingInteractions&&<section className="conversation-pending" aria-label={uiText('当前会话待处理选项')}>
      <ServerPendingPanel session={currentSession} prompts={prompts} locked={!canWrite||busy||settingsBusy||!!attempt} accept={accept}/>
     </section>}
    </div></div>
    {history.paused&&<div className="conversation-jump-row"><button type="button" aria-label={uiText('回到最新消息')} onClick={history.jumpToLatest}><Icon name="arrow" size={14}/>{uiText('回到最新')}</button></div>}
    {!readOnly&&<section className="codex-composer-wrap cs-composer" aria-label={uiText('发送到 Codex Server')}>
     {attempt&&absent===attempt.requestId&&<button type="button" className="button" disabled={!canWrite||busy} onClick={()=>void send(true)}>{uiText('主机尚无回执，重试原请求')}</button>}
     <HumanBrowserInbox ready={visible&&ready} sessionId={selected||undefined}/>
     <ComposerDropForm {...clipboard.events} uploadThreadId={selected} className={chenTools?'composer codex-composer session-composer':'composer codex-composer compact-composer'} disabled={!canWrite||busy||!!attempt} onFiles={files=>void addFiles(selected,files)} onDropError={setError} onSubmit={e=>{e.preventDefault();void send();}}>
      {clipboard.tools}
      <CodexDraftImages active={visible} viewport={history.viewport} pick={clipboard.pick} threadId={selected} images={attachmentDraft.images} onRetry={canWrite&&!busy&&!attempt?id=>retryUpload(id,'image'):undefined} onRemove={id=>{uploads.current.get(id)?.abort();attachments.current.removeImage(selected,id);bump();}}/>
      <CodexDraftFiles pick={clipboard.pick} files={attachmentDraft.files} onRetry={canWrite&&!busy&&!attempt?id=>retryUpload(id,'file'):undefined} onRemove={id=>{uploads.current.get(id)?.abort();attachments.current.removeFile(selected,id);bump();}}/>
      <input ref={picker} type="file" multiple hidden aria-label={uiText('选择要发给 Codex Server 的图片或文件')} onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';void addFiles(pickerOwner.current,files);}}/>
      <div className={chenTools?'session-compose-row':`codex-compose-input-row compact-composer-row${hasDraft||attempt?' has-content':''}`}>
       <SessionTextInput key={selected} input={inputRef} active={visible} aria-label={uiText('发送给 Codex Server')}
        placeholder={steerTurn?uiText('向当前任务补充…'):uiText('发送消息…')} text={draft} rows={1} disabled={!!attempt||busy}
        edit={text=>setDrafts(d=>({...d,[selected]:text}))} onKeyDown={e=>{if(shouldSendOnEnter(e.nativeEvent,window.matchMedia('(any-pointer:coarse)').matches)||(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.nativeEvent.isComposing)){e.preventDefault();void send();}}}/>
       <div className={chenTools?'session-compose-toolbar':'composer-bottom'}><ComposerTools voice={<CodexVoiceChat key={selected} threadId={selected} title={currentSession?.title||'Codex Server'} disabled={!canWrite||!currentSession||!!catalog?.source||!!currentSession.inferenceSource}/>} className={chenTools?'':'codex-compose-actions'}>
         <FileCenterButton compact={!chenTools} pickLocal={()=>{pickerOwner.current=selected;picker.current?.click();}}
          key={selected} threadId={selected} title={currentSession?.title||'Codex Server'} drafts={attachments.current} changed={bump} disabled={!visible||!selected||!canWrite||busy||!!attempt}/>
         <button data-prepare-upload className={chenTools?undefined:"icon-button"} type="button" title={uiText('粘贴图片')} aria-label={uiText('粘贴图片')} disabled={!canWrite||busy||!!attempt} onClick={()=>{const id=selected;void readDraftImages(navigator.clipboard).then(files=>addFiles(id,files)).catch(e=>setError(errorText(e)));}}><Icon name={chenTools?"paste":"copy"} size={18}/>{!chenTools&&<span className="codex-paste-label">{uiText('粘贴图片')}</span>}</button>{!chenTools&&<><button className="icon-button" type="button" onClick={()=>openUw('settings')}><Icon name="settings" size={17}/><span className="composer-tool-label">{uiText('会话设置')}</span></button><span className="codex-composer-hint">{uiText('Enter 发送 · Shift + Enter 换行')}</span></>}
        </ComposerTools>
        {chenTools&&detail?.id===selected&&<ServerSettings key={selected} inline session={{...detail,model:sendModel,effort:sendEffort}} catalog={catalog??null}
          locked={!canWrite||busy||prompts.busy||settingsBusy||!!attempt||working} onChange={accept} onBusyChange={onSettingsBusy}/>}
        <ComposerTurnActions hasDraft={hasDraft||!!attempt} controlLast={pauseSupported} stop={pausedTurnId?
          <ContinueNativeTurn key={selected+':resume:'+pausedTurnId} threadId={selected} turnId={pausedTurnId}
            disabled={!canWrite||busy||settingsBusy||!!attempt||!writableSession}/>:stopTurn&&(directory?.capabilities?.stopTurn
          ?<StopNativeTurn pause={pauseSupported} key={selected+':'+stopTurn} threadId={selected} turnId={stopTurn}/>
          :<button type="button" className="native-turn-stop session-compose-send" title={uiText('停止任务')}
            aria-label={stopPending===selected+':'+stopTurn?uiText('正在提交停止请求…'):uiText('停止任务')}
            disabled={stopPending===selected+':'+stopTurn} onClick={()=>void action('stop')}><Icon name="stop" size={20}/></button>)}>
          <ComposerSubmitButton className={chenTools?'codex-send-button session-compose-send':'button primary codex-send-button compact-send'} aria-label={attempt?uiText('正在恢复发送'):steerTurn?uiText('追问当前任务'):uiText('发送')} disabled={!canSubmit}><Icon name="arrow" size={18}/>{!chenTools&&<span>{busy?uiText('处理中…'):attempt?uiText('正在恢复发送'):steerTurn?uiText('追问'):uiText('发送')}</span>}</ComposerSubmitButton>
        </ComposerTurnActions>
       </div>
      </div>
      {!chenTools&&<div className="codex-composer-footer"><div className="codex-project-address" title={detail?.cwd}><Icon name="folder" size={12}/><span>{detail?.cwd}</span></div><div className="cs-options"><label>{uiText('模型')}<select aria-label={uiText('模型')} value={sendModel} disabled={!canWrite||busy||!!steerTurn||!models.length} onChange={e=>{const m=models.find(m=>m.id===e.target.value)!;setModel(m.id);setEffort(m.efforts.includes(effort)?effort:m.defaultEffort);}}>{sendModel&&!models.some(m=>m.id===sendModel)?<option value={sendModel}>{sendModel}</option>:!models.length&&<option value="">{uiText('连接后加载')}</option>}{models.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label><label>{uiText('强度')}<select aria-label={uiText('思考强度')} value={sendEffort} disabled={!canWrite||busy||!!steerTurn||!models.length} onChange={e=>setEffort(e.target.value)}>{effortOptions.map(e=><option key={e} value={e}>{effortLabels[e]??e}</option>)}</select></label></div></div>}
     </ComposerDropForm>
    </section>}
    {detail&&<MagicSpace threadId={selected} sessionTitle={detail.title} active={visible} ready={canWrite} open={false} onOpenChange={changeMagicOpen} onSelectSession={()=>setDrawer(true)} launcherOnly renderLauncher={(dropHandlers,dragging)=><CompanionLauncher key={selected} visible={visible} dragging={dragging} dropHandlers={dropHandlers} onMagic={()=>void magicSpace()}/>}/>}</>}
  </main>
 </div>;
}
