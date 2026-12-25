import {FileCenterButton} from './FileCenterButton';
import {LanguagePicker} from './LanguagePicker';
import {uiText} from './language';
import {UnifiedSearch} from './UnifiedSearch';
import {FileSearchConversation} from './FileSearchConversation';
import {fileConversationIntent} from './file-conversation-intent';
import {FriendsWorkspace} from './FriendsWorkspace';
import {FriendRemotePanel} from './FriendRemotePanel';
import {SocialWorkspace} from './SocialWorkspace';
import {TravelServiceSettings} from './TravelServiceSettings';
import {ModelServiceSettings} from './ModelServiceSettings';
import {SETUP_OPEN} from './SetupCenter';
import {NotificationSettings} from './NotificationSettings';
import {DeveloperSettings} from './DeveloperSettings';
import {HostCapabilitiesButton} from './HostCapabilities';
import { AgentsWorkspace } from './AgentsWorkspace';
import { ComposerTools, ComposerSubmitButton } from './ComposerTools';
import { useComposerAutosize } from './useComposerAutosize';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ApplicationId, Attachment, ChatRequest, TaskRecord } from '../shared/types';
import { apiPost, errorText, isLocalContentAccess, getAccessSignal, uploadAttachment } from './api';
import { ComputerSummary, ErrorNotice, Message, TaskCard } from './components';
import { bytes, dateTime, duration, isActive, modelName, taskNames, taskTone } from './formatting';
import { useService } from './hooks';
import { ButlerMark, Icon, type IconName } from './icons';
import { butlerChatEndpoint } from './application-routing';
import { MobileAccessSettings, useMobileAccess } from './MobileAccess';
import { shouldSendOnEnter } from './mobile';
import { imagePastePayload, readClipboardImages } from './image-clipboard';
import { MobileApplicationSwitcher, ApplicationSwitchContext } from './MobileApplicationSwitcher';
import { BrowserWorkspace } from './BrowserWorkspace';
import {OPEN_CHATGPT_BROWSER} from './chatgpt-browser-navigation';
import {computerBasePath} from './computer-scope';

type View = 'search' | 'friends' | 'social' | 'agents' | 'chat' | 'browser' | 'tasks' | 'computer' | 'settings';
const navigation: { id: View; label: string; icon: IconName }[] = [
  { id: 'friends', label: '好友 · 电脑协作', icon: 'computer' },
  { id: 'social', label: '遇见 · 社交实验', icon: 'chat' },
  { id: 'agents', label: 'Agent 工作台（实验）', icon: 'activity' },
  { id: 'search', label: '统一搜索', icon: 'search' },
  { id: 'chat', label: '云舱对话', icon: 'chat' },
  { id: 'browser', label: '网页助手', icon: 'search' },
  { id: 'tasks', label: '任务记录', icon: 'activity' },
  { id: 'computer', label: '我的电脑', icon: 'computer' },
  { id: 'settings', label: '设置', icon: 'settings' },
];

type ChatAttachment=Pick<Attachment,'id'|'name'>&{centerKey?:string;failure?:{file:File;error:string}};

export function ButlerWorkspace({ service, selectedApplication, importedContext, onOpenApplication,onOpenCodex,initialTaskId,initialView,viewRequestKey }: { service: ReturnType<typeof useService>; selectedApplication: ApplicationId|null; initialTaskId?:string;initialView?:'chat'|'browser'|'tasks'|'settings';viewRequestKey?:number; importedContext: { id: string; text: string } | null; onOpenApplication: (id: ApplicationId) => void; onOpenCodex?:(id:string)=>void }) {
  const applicationSwitch=useContext(ApplicationSwitchContext);
  const { data, setData, loadOlderMessages, loadingMessages, error: serviceError, loading, connected, online, refresh } = service;
  const access = useMobileAccess();
  const reachable = access.mode === 'local' || (online && !serviceError);
  const [view, setView] = useState<View>(()=>{if(typeof location!=='undefined'&&new URLSearchParams(location.search).get('view')==='search')return 'search';if(initialView)return initialView;if(typeof location!=='undefined'){const params=new URLSearchParams(location.search);if(params.get('friends')==='1')return 'friends';if(params.get('social')==='1')return 'social';}return 'chat';});
  const [notificationTask,setNotificationTask]=useState(initialTaskId);
  const [chatGptSession,setChatGptSession]=useState<{computer:string;sessionId:string}|null>(null);
  useEffect(()=>{if(initialView)setView(initialView);setNotificationTask(initialTaskId);},[initialView,viewRequestKey,initialTaskId]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const localChat=selectedApplication==='butler' && view==='chat' && access.mode==='local' && isLocalContentAccess();
  const [findFile,setFindFile]=useState(false);
  const [fileConversation,setFileConversation]=useState<{id:number;query:string;followUp?:{id:number;text:string}}|null>(null);
  const nextFileTurn=useRef(0);
  useEffect(()=>{
    const closeLocalFiles=()=>{setFileConversation(null);setFindFile(false);};
    if(!localChat){closeLocalFiles();return;}
    const accessSignal=getAccessSignal();
    accessSignal.addEventListener('abort',closeLocalFiles);
    return ()=>accessSignal.removeEventListener('abort',closeLocalFiles);
  },[localChat,fileConversation?.id,findFile]);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const failedAttachment=attachments.find(item=>item.failure);
  const [uploading, setUploading] = useState(false);
  const [readingClipboard, setReadingClipboard] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [actionError, setActionError] = useState('');
  const [agentSaving,setAgentSaving]=useState(false);
  useEffect(()=>{if(view==='agents'&&data&&!data.agentControl?.enabled)setView('chat');},[view,data?.agentControl?.enabled]);
  const [stopping, setStopping] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const sendLock = useRef(false);
  const uploadLock = useRef(false);
  const clipboardReadLock = useRef(false);
  const stoppingIds = useRef(new Set<string>());
  const pendingRequest = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useComposerAutosize(composer, draft, `${view}:${!!data}`);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const shouldFollow = useRef(true);
  const lastMessage = data?.messages.at(-1);
  const activeTasks = data?.tasks.filter(isActive) ?? [];

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) { void refresh(); } }, 30000);
    return () => clearInterval(timer);
  }, [refresh]);

  const lastImport = useRef('');
  useEffect(() => {
    if (!importedContext || importedContext.id === lastImport.current) return;
    lastImport.current = importedContext.id;
    setDraft(previous => previous ? `${previous}\n\n${importedContext.text}` : importedContext.text);
    setView('chat');
    setToast('已加入云舱草稿，请查看后再发送');
    requestAnimationFrame(() => composer.current?.focus());
  }, [importedContext]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (view === 'chat' && shouldFollow.current && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [lastMessage?.id, lastMessage?.text, data?.messages.length, view]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { setSidebarOpen(false); setInspectorOpen(false); } };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);

  const go = useCallback((next: View) => { setView(next); setSidebarOpen(false); setActionError(''); }, []);
  useEffect(()=>{
    const open=(event:Event)=>{const detail=(event as CustomEvent).detail;if(detail?.computer!==computerBasePath()||typeof detail.sessionId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(detail.sessionId))return;setChatGptSession({computer:detail.computer,sessionId:detail.sessionId});onOpenApplication('butler');go('browser');};
    window.addEventListener(OPEN_CHATGPT_BROWSER,open);return()=>window.removeEventListener(OPEN_CHATGPT_BROWSER,open);
  },[go,onOpenApplication]);
  const refreshAll = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };
  const setExample = (text: string) => { setDraft(text); setSendError(''); requestAnimationFrame(() => composer.current?.focus()); };

  // Only explicit searches and replies to a local result enter the file flow.
  const fileIntent=localChat && !attachments.length
    ? (findFile?'search':fileConversationIntent(draft,!!fileConversation)) : undefined;
  const send = async () => {
    if (!reachable || selectedApplication !== 'butler' || !data || !draft.trim() || failedAttachment || sendLock.current || uploadLock.current || clipboardReadLock.current) return;
    if(fileIntent){
      if(!isLocalContentAccess()) return;
      if(fileIntent==='unsupported'){setSendError('请在文件候选中选择具体文件，然后核对正文短语或预览收录位置。');return;}
      if(draft.trim().length>600){setSendError('文件查找或追问最多可输入 600 个字符。');return;}
      const text=draft.trim(),id=++nextFileTurn.current;
      if(fileIntent==='follow-up') setFileConversation(previous=>previous && {...previous,followUp:{id,text}});
      else setFileConversation({id,query:text});
      setDraft('');setFindFile(false);setSendError('');shouldFollow.current=true;
      requestAnimationFrame(()=>{composer.current?.focus();if(messages.current)messages.current.scrollTop=messages.current.scrollHeight;});
      return;
    }
    if(!data.settings.credentialConfigured) return;
    const submittedDraft = draft;
    const body: Omit<ChatRequest, 'requestId'> = { text: draft.trim(), model: data.settings.model, attachmentIds: attachments.map(item => item.id) };
    const fingerprint = JSON.stringify(body);
    if (pendingRequest.current?.fingerprint !== fingerprint) pendingRequest.current = { fingerprint, requestId: crypto.randomUUID() };
    sendLock.current = true;
    setSending(true);
    setSendError('');
    try {
      const task = await apiPost<TaskRecord>(butlerChatEndpoint(selectedApplication), { ...body, requestId: pendingRequest.current.requestId });
      setDraft(current => current === submittedDraft ? '' : current);
      setAttachments(current => current.filter(item => !body.attachmentIds?.includes(item.id)));
      pendingRequest.current = null;
      shouldFollow.current = true;
      setData(previous => previous ? { ...previous, tasks: [task, ...previous.tasks.filter(old => old.id !== task.id)] } : previous);
      await refresh();
    } catch (error) { setSendError(errorText(error)); }
    finally { sendLock.current = false; setSending(false); requestAnimationFrame(() => composer.current?.focus()); }
  };

  const upload = async (files: FileList | readonly File[] | null, retryId?:string) => {
    if (!reachable || !files?.length || uploadLock.current) return;
    setFindFile(false);
    uploadLock.current = true;
    setUploading(true);
    setSendError('');
    try {
      for (const file of Array.from(files)) {
        let item:ChatAttachment;
        try { item=await uploadAttachment(file); }
        catch (error) {
          item={id:retryId??crypto.randomUUID(),name:file.name,failure:{file,error:errorText(error)}};
        }
        setAttachments(previous=>retryId?previous.map(a=>a.id===retryId?item:a):[...previous,item]);
      }
    } finally { uploadLock.current = false; setUploading(false); if (attachmentInput.current) attachmentInput.current.value = ''; }
  };
  const pasteImages = async () => {
    if (!reachable || sendLock.current || uploadLock.current || clipboardReadLock.current) return;
    clipboardReadLock.current = true;
    setReadingClipboard(true);
    setSendError('');
    try {
      const files = await readClipboardImages(navigator.clipboard);
      if (files.length) await upload(files);
      else setSendError('剪贴板中没有可读取的图片，可用“添加图片或文件”选择照片。');
    } catch (error) { setSendError(errorText(error)); }
    finally { clipboardReadLock.current = false; setReadingClipboard(false); }
  };

  const stopTask = async (id: string) => {
    if (stoppingIds.current.has(id)) return;
    stoppingIds.current.add(id);
    setStopping(new Set(stoppingIds.current));
    setActionError('');
    try { await apiPost(`/api/tasks/${encodeURIComponent(id)}/stop`, {}); await refresh(); }
    catch (error) { setActionError(errorText(error)); }
    finally { stoppingIds.current.delete(id); setStopping(new Set(stoppingIds.current)); }
  };


  if (!data) return <div className="global-loading"><ButlerMark/><h1>{uiText('云舱')}</h1>{loading || (access.mode==='local'&&!serviceError) ? <><p>{uiText('正在打开工作台…')}</p><Icon name="refresh" style={{ animation: 'spin 1.5s linear infinite' }}/></> : <><p role="alert">{serviceError || uiText('本地服务尚未就绪。')}</p><div className="button-row"><button className="button primary" onClick={() => void refresh()}><Icon name="refresh" size={14}/>{uiText('重新连接')}</button></div><p>{uiText('请先启动云舱，再打开本地地址。')}</p></>}</div>;

  const title = uiText(navigation.find(item => item.id === view)!.label);
  const availability = data.settings.credentialConfigured;
  const sortedTasks = [...data.tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const visibleTasks=notificationTask?sortedTasks.filter(task=>task.id===notificationTask):sortedTasks;

  return <div className={`app ${view === 'social' ? 'social-active' : ''}`}>
    {sidebarOpen && <button aria-label={uiText('关闭导航')} className="drawer-backdrop sidebar-backdrop" onClick={() => setSidebarOpen(false)}/>}
    <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={uiText('主导航')}>
      <MobileApplicationSwitcher onChoose={()=>setSidebarOpen(false)}/>
      <div className="brand"><ButlerMark small/><div><strong>{uiText('云舱')}</strong><small>CLOUSTRA</small></div></div>
      <nav className="nav">{navigation.filter(item => item.id !== 'agents' || data.agentControl?.enabled).map(item => <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => go(item.id)} aria-current={view === item.id ? 'page' : undefined}><Icon name={item.icon}/>{uiText(item.label)}{item.id === 'tasks' && activeTasks.length > 0 && <span className="nav-count">{activeTasks.length}</span>}</button>)}</nav>
      <div className="sidebar-divider"/>
      <div className="butler-app-links"><span className="section-label">{uiText('继续原应用中的工作')}</span><button onClick={() => onOpenApplication('codex')}><span>Codex</span><Icon name="chevron" size={13}/></button><button onClick={() => onOpenApplication('zcode')}><span>ZCode</span><Icon name="chevron" size={13}/></button><p>{uiText('选择左侧应用，打开它自己的会话与对话入口。')}</p></div>
      <div className="sidebar-footer"><span className="machine-icon"><Icon name="computer" size={16}/></span><div><div className="machine-name" title={data.system.hostname}>{data.system.hostname}</div><div className="machine-status"><span className={`status-dot ${serviceError ? 'offline' : ''}`}/>{serviceError ? uiText('连接待恢复') : uiText('本地工作台')}</div></div></div>
    </aside>

    <main className="main">
      <header className="topbar"><button className="icon-button mobile-menu" aria-label={uiText('打开导航和会话列表')} onClick={() => setSidebarOpen(true)}><Icon name="menu"/></button><div className="topbar-title"><div className="eyebrow">{uiText('个人工作台 ')}<span>/</span> {view === 'search' ? 'SEARCH' : view === 'social' ? 'SOCIAL AGENT' : view === 'chat' ? 'CLOUSTRA' : view === 'browser' ? 'WEB ASSISTANT' : view === 'tasks' ? 'ACTIVITY' : view === 'computer' ? 'COMPUTER' : 'SETTINGS'}</div><h1 title={title}>{title}</h1></div><div className="topbar-controls"><span className="sync-status" title={serviceError ? serviceError : connected ? uiText('本地事件通道已连接') : uiText('正在重连；每 5 秒检查本地服务')}><span className={`status-dot ${connected && !serviceError ? '' : 'offline'}`}/>{connected && !serviceError ? uiText('已连接') : uiText('同步中')}</span><button className={`icon-button ${refreshing ? 'spin' : ''}`} disabled={refreshing} aria-label={uiText('刷新工作台')} title={uiText('刷新工作台')} onClick={() => void refreshAll()}><Icon name="refresh"/></button><button className="icon-button inspector-toggle" aria-label={uiText('查看模型和电脑状态')} onClick={() => setInspectorOpen(true)}><Icon name="panel"/></button></div></header>
      {serviceError && <div className="notice-banner" role="status"><span>{uiText(serviceError)}{uiText(' 当前显示上次读取的数据。')}</span><button onClick={() => void refreshAll()}>{uiText('重试')}</button></div>}
      {actionError && <div className="notice-banner" role="alert"><span>{uiText(actionError)}</span><button aria-label={uiText('关闭错误提示')} onClick={() => setActionError('')}><Icon name="close" size={12}/></button></div>}
      <div className={`main-body ${view === 'browser' ? 'browser-active' : ''}`}>
        {view === 'search' && <UnifiedSearch onOpenCodex={data.system.platform?.startsWith('darwin')?undefined:onOpenCodex} onOpenButler={next=>next==='orchestration'?applicationSwitch?.multiAgent?.():go(next)}/>}
        {view === 'friends' && selectedApplication === 'butler' && <FriendsWorkspace/>}
        {view === 'social' && selectedApplication === 'butler' && <SocialWorkspace local={access.mode==='local'}/>}
        {view === 'agents' && data.agentControl?.enabled && selectedApplication === 'butler' && <AgentsWorkspace/>}
        <BrowserWorkspace active={selectedApplication === 'butler' && view === 'browser'} online={reachable} onOpenNavigation={()=>setSidebarOpen(true)} model={data.settings.model} chatGptSessionId={chatGptSession?.computer===computerBasePath()?chatGptSession?.sessionId:undefined}/>
        {view === 'chat' && <div className="chat-pane"><div className="messages" ref={messages} onScroll={() => { const node = messages.current; if (node) shouldFollow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 100; }}>
          {data.messagePage?.hasMore&&<button type="button" disabled={loadingMessages} onClick={()=>void loadOlderMessages()}>{loadingMessages?uiText('正在加载更早消息…'):uiText('加载更早消息')}</button>}
          {data.messages.length === 0 && !fileConversation ? <div className="welcome"><ButlerMark/><div className="welcome-kicker">{uiText('让工作井然有序')}</div><h2>{uiText('你好，今天从哪里开始？')}</h2><p>{uiText('查看电脑状态，了解会话进展，')}<br/>{uiText('把需要的上下文交给你的个人云舱。')}</p><div className="starter-grid"><button className="starter" onClick={() => setExample(uiText('请读取当前主机的系统状态，告诉我内存和运行负载情况。'))}><Icon name="computer" size={21}/><div><strong>{uiText('看看我的电脑')}</strong><span>{uiText('了解电脑状态与资源使用情况')}</span></div></button><button className="starter" onClick={() => setExample('请列出当前能读取的最近会话，说明各会话的来源、状态和可用操作，不要发送任何消息。')}><Icon name="sessions" size={21}/><div><strong>{uiText('梳理最近会话')}</strong><span>{uiText('找到进行中的工作与可用信息')}</span></div></button></div><div className="welcome-footnote"><Icon name="check" size={12}/><span>{uiText('工作台在本机运行 · 发送的消息和所选上下文由 DeepSeek 处理')}</span></div></div> : data.messages.map(message => <Message key={message.id} message={message}/>)}
          {localChat && fileConversation && <FileSearchConversation key={fileConversation.id} query={fileConversation.query} followUp={fileConversation.followUp} onClose={()=>setFileConversation(null)}/>}
          {activeTasks.map(task => <div className="task-inline" key={task.id}><span><i className="pulse"/>{uiText(taskNames[task.status])} · {task.title.slice(0, 60)}</span><button disabled={stopping.has(task.id)} onClick={() => void stopTask(task.id)}><Icon name="stop" size={12}/>{stopping.has(task.id) ? uiText('停止中…') : uiText('停止')}</button></div>)}
          {sortedTasks[0]?.error && !isActive(sortedTasks[0]) && <div className="task-inline"><span>{taskNames[sortedTasks[0].status]}：{sortedTasks[0].error}</span><button onClick={() => go('tasks')}>{uiText('查看记录')}</button></div>}
        </div><div className="composer-wrap">
          {access.mode==='local'&&<FriendRemotePanel source={{kind:'session',id:'butler-chat',title:'云舱对话'}}/>}
          {sendError && <ErrorNotice>{uiText(sendError)}</ErrorNotice>}
          {!availability && !fileIntent && <div className="inline-error"><Icon name="warning" size={14}/><span>{uiText('DeepSeek 凭据尚未配置。请在主机上配置后刷新工作台。')}</span></div>}
          <form className="composer compact-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
            {attachments.length > 0 && <div className="draft-attachments">{attachments.map(({id,name,failure})=>
              <div className="draft-attachment" key={id}>
                <Icon name="file" size={12}/><span title={name}>{name}</span>
                {failure&&<button type="button" className="draft-upload-retry" aria-label={uiText('重试上传 {0}',name)}
                  disabled={!reachable||uploading||sending||readingClipboard} onClick={()=>void upload([failure.file],id)}>{uiText('重试')}</button>}
                <button type="button" aria-label={uiText('移除 {0}',name)} disabled={sending} onClick={()=>setAttachments(previous=>previous.filter(item=>item.id!==id))}><Icon name="close" size={11}/></button>
              </div>
            )}</div>}
            {failedAttachment?.failure&&!uploading&&<div role="alert" className="inline-error">{uiText(failedAttachment.failure.error||'上传失败')}</div>}
            <div className={`compact-composer-row${draft.trim() || attachments.length || sending ? ' has-content' : ''}`}><label className="sr-only" htmlFor="composer-input">{uiText('发送给 云舱的消息')}</label><textarea id="composer-input" ref={composer} value={draft} disabled={sending} placeholder={findFile?uiText('输入文件名、主题或记得的内容…'):uiText('发送消息…')} rows={1} onChange={event => setDraft(event.target.value)} onPaste={event => {
              if (!reachable || sendLock.current || uploadLock.current || clipboardReadLock.current) return;
              const pasted = imagePastePayload(event.clipboardData);
              if (!pasted.files.length) return;
              if (pasted.preventDefault) event.preventDefault();
              void upload(pasted.files);
            }} onKeyDown={event => { if (shouldSendOnEnter(event.nativeEvent, window.matchMedia('(pointer: coarse)').matches)) { event.preventDefault(); void send(); } }}/>
            <div className="composer-bottom"><ComposerTools className="composer-tools">{localChat && <button className="icon-button" type="button" aria-label={uiText('查本机文件')} aria-pressed={findFile} title={findFile?uiText('取消本机文件查找'):uiText('用输入内容查找本机文件')} disabled={!!attachments.length || uploading || sending || readingClipboard} onClick={()=>{setFindFile(value=>!value);composer.current?.focus();}}><Icon name="search"/><span>{findFile?uiText('取消本机查找'):uiText('查本机文件')}</span></button>}<input type="file" multiple ref={attachmentInput} hidden onChange={event => void upload(event.target.files)}/><FileCenterButton compact uploading={uploading} pickLocal={()=>attachmentInput.current?.click()}
              title={uiText('云舱')} existing={attachments.flatMap(a=>a.centerKey?[a.centerKey]:[])} assistant={(attachment,centerKey)=>{setFindFile(false);setAttachments(previous=>[...previous,{...attachment,centerKey}]);}} disabled={!reachable||uploading||sending||readingClipboard}/><button className="icon-button" type="button" aria-label={uiText('粘贴图片')} title={uiText('从剪贴板粘贴图片')} disabled={!reachable || uploading || sending || readingClipboard} onClick={() => void pasteImages()}><Icon name={readingClipboard ? 'refresh' : 'copy'}/><span>{readingClipboard ? uiText('读取中…') : uiText('粘贴图片')}</span></button><span className="composer-separator"/><span className="composer-model"><Icon name="spark" size={12}/>{uploading ? uiText('附件上传中…') : modelName(data.settings.model)}</span></ComposerTools><ComposerSubmitButton className="send-button compact-send" aria-label={sending ? uiText('正在发送') : uiText('发送消息')} title={uiText('发送消息')} disabled={!reachable || !draft.trim() || !!failedAttachment || sending || uploading || readingClipboard || (!availability && !fileIntent)}><Icon name={sending ? 'refresh' : 'arrow'} size={19}/><span className="compact-send-label">{sending ? uiText('提交中') : uiText('发送')}</span></ComposerSubmitButton></div></div>
          </form><div className="composer-foot"><span>{uiText('Enter 发送 · Shift + Enter 换行')}</span></div>
        </div></div>}

        {view === 'tasks' && <div className="page-content"><div className="page-intro"><h2>{uiText('每一步，都有记录')}</h2><p>{uiText('查看云舱任务的处理状态、所用模型与执行结果。')}</p></div>{notificationTask&&<div className="content-card"><p>{uiText('来自通知的任务记录')}</p><button className="button" onClick={()=>setNotificationTask(undefined)}>{uiText('查看全部任务')}</button>{!visibleTasks.length&&<p>{uiText('此任务不在最近记录中，可在云舱对话中查看历史。')}</p>}</div>}{visibleTasks.length ? <div className="task-list">{visibleTasks.map(task => <TaskCard key={task.id} task={task} stopping={stopping.has(task.id)} onStop={id => void stopTask(id)}/>)}</div> : !notificationTask&&<div className="empty-state"><Icon name="activity" size={34}/><h2>{uiText('还没有云舱任务')}</h2><p>{uiText('向云舱发送第一条消息后，任务记录会显示在这里。')}</p><button className="button" onClick={() => go('chat')}>{uiText('开始对话')}<Icon name="chevron" size={12}/></button></div>}</div>}

        {view==='tasks'&&notificationTask&&<div className="page-content">{data.messages.filter(message=>message.taskId===notificationTask).map(message=><Message key={message.id} message={message}/>)}</div>}
        {view === 'computer' && <div className="page-content"><div className="page-intro"><h2>{data.system.hostname}</h2><p>{data.system.platform} · {data.system.architecture}{uiText(' · 数据采集于 ')}{dateTime(data.system.observedAt)}</p></div><div className="system-grid"><div className="system-stat"><div className="system-stat-label"><Icon name="computer" size={13}/>{uiText('系统内存')}</div><div className="system-stat-value">{bytes(data.system.totalMemory - data.system.freeMemory)}</div><div className="system-stat-note">{uiText('已用 / 共 ')}{bytes(data.system.totalMemory)}</div></div><div className="system-stat"><div className="system-stat-label"><Icon name="activity" size={13}/>{uiText('系统负载')}</div><div className="system-stat-value">{data.system.loadAverage[0]?.toFixed(2) ?? uiText('未提供')}</div><div className="system-stat-note">{uiText('最近 1 分钟 · ')}{data.system.cpuCount}{uiText(' 个逻辑核心')}</div></div></div><div className="content-card"><h3>{uiText('运行信息')}</h3><div className="metric-list"><div className="metric"><span>{uiText('运行时间')}</span><span>{duration(data.system.uptimeSeconds)}</span></div><div className="metric"><span>{uiText('可用内存')}</span><span>{bytes(data.system.freeMemory)}</span></div><div className="metric"><span>{uiText('5 / 15 分钟负载')}</span><span>{data.system.loadAverage.slice(1, 3).map(value => value.toFixed(2)).join(' / ') || uiText('未提供')}</span></div><div className="metric"><span>{uiText('云舱目录')}</span><span>{data.system.appRoot}</span></div></div><p className="metric-detail">{uiText('负载表示等待或执行的任务量，并非 CPU 使用率。内存指标来自操作系统快照。')}</p></div><div className="content-card"><div className="host-connections-heading"><h3>{uiText('应用连接')}</h3><HostCapabilitiesButton/></div>{data.adapters.length ? data.adapters.map(adapter => <div className="adapter" key={adapter.id}><span className={`status-dot ${adapter.status === 'ready' ? '' : 'offline'}`}/><div><div className="adapter-name">{adapter.name}<span className={`pill ${adapter.status === 'ready' ? '' : 'muted'}`}>{adapter.status === 'ready' ? uiText('可用') : adapter.status === 'partial' ? uiText('部分能力') : uiText('未接通')}</span></div><p className="adapter-note">{adapter.description}</p></div></div>) : <p className="settings-explanation">{uiText('尚无应用连接信息。')}</p>}</div></div>}

        {view === 'settings' && <div className="page-content"><div className="page-intro"><h2>{uiText('你的云舱，按需配置')}</h2><button className="button" onClick={()=>window.dispatchEvent(new Event(SETUP_OPEN))}>{uiText('打开就绪中心')}</button><p>{uiText('模型设置用于后续云舱任务，已有任务保留提交时的模型。')}</p></div><div className="content-card"><LanguagePicker/></div><div className="content-card"><div className="host-connections-heading"><h3>{uiText('模型服务')}</h3><HostCapabilitiesButton/></div><ModelServiceSettings settings={data.settings}/></div>{access.mode === 'local' && data.agentControl && <div className="content-card"><h3>{uiText('Agent 工作台（实验）')}</h3><p>{uiText('远程 DSH 控制及人工确认的 Codex 往返。自动回流关闭；真实收发与 iPad 验收尚未完成。')}</p><button disabled={agentSaving} onClick={()=>void (async()=>{setAgentSaving(true);try{await apiPost('/api/agents/feature',{enabled:!data.agentControl?.enabled});await refresh();}catch(e){setActionError(errorText(e));}finally{setAgentSaving(false);}})()}>{data.agentControl.enabled?uiText('关闭 Agent 实验功能'):uiText('开启 Agent 实验功能')}</button></div>}{access.mode==='local'&&<details className="content-card"><summary>{uiText('出行服务')}</summary><TravelServiceSettings/></details>}<NotificationSettings/><MobileAccessSettings/><DeveloperSettings/></div>}
      </div>
    </main>

    {inspectorOpen && <button aria-label={uiText('关闭状态面板')} className="drawer-backdrop inspector-backdrop" onClick={() => setInspectorOpen(false)}/>}
    <aside className={`inspector ${inspectorOpen ? 'open' : ''}`} aria-label={uiText('工作台状态')}><div className="inspector-title">{uiText('工作台状态')}<button className="icon-button inspector-close" aria-label={uiText('关闭状态面板')} onClick={() => setInspectorOpen(false)}><Icon name="close"/></button></div><section className="inspector-section"><div className="inspector-label">{uiText('云舱模型')}<Icon name="spark" size={12}/></div><div className="model-card"><div className="model-name"><Icon name="spark" size={16}/>{modelName(data.settings.model)}</div><p className="model-description">{data.settings.model === 'deepseek-v4-pro' ? uiText('用于需要深入处理的工作') : uiText('用于日常对话与工作协调')}</p><div className={`credential-status ${availability ? '' : 'missing'}`}><Icon name={availability ? 'check' : 'warning'} size={11}/>{availability ? uiText('服务凭据已配置') : uiText('服务凭据尚未配置')}</div></div></section>
      <section className="inspector-section"><div className="inspector-label">{uiText('这台电脑')}<Icon name="computer" size={13}/></div><ComputerSummary system={data.system}/></section>
      <section className="inspector-section"><div className="inspector-label">{uiText('应用连接')}<HostCapabilitiesButton/></div>{data.adapters.length ? data.adapters.map(adapter => <div className="adapter" key={adapter.id}><span className={`status-dot ${adapter.status === 'ready' ? '' : 'offline'}`}/><div><div className="adapter-name">{adapter.name}<span className={`pill ${adapter.status === 'ready' ? '' : 'muted'}`}>{adapter.status === 'ready' ? uiText('可用') : adapter.status === 'partial' ? uiText('部分能力') : uiText('未接通')}</span></div><p className="adapter-note">{adapter.description}</p></div></div>) : <p className="adapter-note">{uiText('未提供应用连接信息')}</p>}</section>
      {sortedTasks.length > 0 && <section className="inspector-section"><div className="inspector-label">{uiText('最近的云舱任务')}<button onClick={() => go('tasks')} aria-label={uiText('查看全部任务')}><Icon name="chevron" size={12}/></button></div>{sortedTasks.slice(0, 3).map(task => <div className="inspector-task" key={task.id}><span className={`pill ${taskTone(task)}`}>{uiText(taskNames[task.status])}</span><p className="inspector-task-title" title={task.title}>{task.title}</p><span className="inspector-task-time">{dateTime(task.updatedAt)}</span></div>)}</section>}
      <p className="inspector-note">{uiText('从实际数据出发。')}<br/>{uiText('不可读取的信息会明确标注。')}</p>
    </aside>
    <nav className="mobile-tabs" aria-label={uiText('移动端导航')}>{navigation.filter(item=>['chat','tasks','computer'].includes(item.id)).map(item=><button key={item.id} className={view===item.id?'active':''} onClick={()=>go(item.id)} aria-current={view===item.id?'page':undefined}><Icon name={item.icon}/>{item.id==='chat'?uiText('对话'):item.id==='tasks'?uiText('任务'):uiText('电脑')}</button>)}<button onClick={()=>setSidebarOpen(true)} aria-label={uiText('更多云舱功能')}><Icon name="menu"/>{uiText('更多')}</button></nav>
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>;
}
