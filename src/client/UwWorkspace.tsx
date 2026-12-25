import {uiText} from './language';
import {uwLauncherRect} from './tool-window-geometry';
import type {SessionSettingsState} from './CodexSessionSettings';
import {sessionFileTarget} from './session-file-target';
import {CodexInteractions,CodexQueueDrafts,useInteractionView} from './CodexInteractions';
import {useContext,useLayoutEffect,useSyncExternalStore} from 'react';
import {useOptionalToolWindows} from './ToolWindows';
import {ToolWindowSourcesContext,useToolWindowRuntime,type ToolWindowSeed} from './tool-window-sources';
import type {ToolWindowEntry} from './tool-window-state';

import type {AppWorkspaceSession,ManagedSessionAgent} from '../shared/agent-workspace';
import {UwAutoApproval} from './UwAutoApproval';
import {pagedReader} from './paged-read';
import {RemoteDownload} from './RemoteDownload';
import type {CodexQueueView,CodexQueueItem,CodexQueueActionResult} from '../shared/codex-interactions';
import type {CodexDelivery} from '../shared/codex-sync';
import {computerBasePath,computerStorageKey} from './computer-scope';


import {useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {type CodexControlStatus} from './CodexInteractions';


import {CompanionLauncher} from './CompanionLauncher';

import {MagicSpace} from './MagicSpace';

import {openMagicSpace} from './magic-space-client';
import {UwDocumentScope,openUwDocument} from './uw-document-client';
import type {Attachment,SessionDetail,SessionItem} from '../shared/types';
import type {UwMessage,UwPdfPreview,UwRequest,UwTask,UwView} from '../shared/uw';
import {documentPreviewReferences} from '../shared/artifact-references';
import {UW_ARTIFACT_READ_MS} from '../shared/uw';
import {createSyncScheduler} from './session-sync';
import {subscribeSyncEvents} from './sync-events';
import {ApiResponseError,apiGet,apiPost,errorText,isLocalContentAccess,type UploadProgress} from './api';
import {ApplicationMark,Icon} from './icons';
import {MessageContent,MessageWorkingDirectory} from './message-content';
import {DocumentThumbnailSync} from './FilePreviewCard';
import {SessionConversation} from './SessionConversation';
import {useCodexQuestionHistory} from './CodexQuestionHistory';
import {UW_PENDING_OPEN} from './codex-pending';
import {SyncedImages} from './SyncedImages';

import {CODEX_IMAGE_LIMIT,type CodexDraftImage} from './codex-sync';


import {dateTime} from './formatting';
import './uw.css';

export interface UwSubmission extends UwRequest { threadId: string; revision: number }
interface UwDraft { text:string; images:CodexDraftImage[]; revision:number; pending:boolean; error:string; imageError:string; attempt:UwSubmission|null }
const sessionPath = (id:string) => `/api/uw/codex/sessions/${encodeURIComponent(id)}`;
const sameIds = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((id,index)=>id===b[index]);
export const matchesTask = (attempt:UwSubmission, task:UwTask) => task.threadId===attempt.threadId && task.requestId===attempt.requestId && task.text===attempt.text && sameIds(task.attachmentIds,attempt.attachmentIds);
export function validateUwView(threadId:string, view:UwView):UwView {
  if (view.threadId!==threadId || !Array.isArray(view.messages) || !Array.isArray(view.tasks) || view.messages.some(item=>item.threadId!==threadId) || view.tasks.some(item=>item.threadId!==threadId)) throw new Error('UW 会话来源不匹配，已保留当前草稿。');
  return view;
}

/** Uploads, receipts and draft edits always belong to the session that started them. */
export class UwDrafts {
  private values = new Map<string,UwDraft>();
  get(id:string):Readonly<UwDraft> { return this.values.get(id) ?? {text:'',images:[],revision:0,pending:false,error:'',imageError:'',attempt:null}; }
  edit(id:string,text:string) { const draft=this.get(id);this.values.set(id,{...draft,text,revision:draft.revision+1}); }
  beginImageUpload(id:string,image:Pick<CodexDraftImage,'id'|'name'|'previewUrl'|'sourceFile'>) {
    const draft=this.get(id);if(draft.images.length>=CODEX_IMAGE_LIMIT)throw new Error('每条消息最多可选 10 张图片。');
    this.values.set(id,{...draft,images:[...draft.images,{...image,state:'uploading'}],revision:draft.revision+1,imageError:''});
  }
  completeImageUpload(id:string,imageId:string,attachment:Attachment) { this.imageResult(id,imageId,{state:'ready',attachment,error:undefined}); }
  updateImageUploadProgress(id:string,imageId:string,progress:UploadProgress){
    const draft=this.get(id);if(!draft.images.some(image=>image.id===imageId&&image.state==='uploading'))return;
    this.values.set(id,{...draft,images:draft.images.map(image=>image.id===imageId?{...image,progress}:image)});
  }
  failImageUpload(id:string,imageId:string,error:string) { this.imageResult(id,imageId,{state:'failed',error}); }
  private imageResult(id:string,imageId:string,patch:Partial<CodexDraftImage>) {
    const draft=this.get(id);if(!draft.images.some(image=>image.id===imageId&&image.state==='uploading'))return;
    this.values.set(id,{...draft,images:draft.images.map(image=>image.id===imageId?{...image,...patch}:image),revision:draft.revision+1});
  }
  removeImage(id:string,imageId:string) { const draft=this.get(id);this.values.set(id,{...draft,images:draft.images.filter(image=>image.id!==imageId),revision:draft.revision+1}); }
  imageError(id:string,imageError:string) { this.values.set(id,{...this.get(id),imageError}); }
  begin(id:string,requestId:string):UwSubmission {
    const draft=this.get(id);if(draft.pending||draft.images.some(image=>image.state!=='ready')||(!draft.text.trim()&&!draft.images.length))throw new Error('请等待图片上传完成并输入要求。');
    const attachmentIds=draft.images.flatMap(image=>image.attachment?[image.attachment.id]:[]);
    const retry=draft.attempt&&draft.attempt.text===draft.text&&sameIds(draft.attempt.attachmentIds,attachmentIds);
    const attempt={threadId:id,text:draft.text,requestId:retry?draft.attempt!.requestId:requestId,attachmentIds,revision:draft.revision};
    this.values.set(id,{...draft,attempt,pending:true,error:''});return attempt;
  }
  accept(attempt:UwSubmission,task:UwTask) {
    if(!matchesTask(attempt,task))throw new Error('UW 接收结果与原消息不匹配，草稿已保留。');
    const draft=this.get(attempt.threadId);if(draft.attempt!==attempt)return;
    this.values.set(attempt.threadId,{...draft,text:draft.text===attempt.text?'':draft.text,images:draft.images.filter(image=>!image.attachment||!attempt.attachmentIds?.includes(image.attachment.id)),pending:false,error:'',attempt:null});
  }
  fail(attempt:UwSubmission,error:string) { const draft=this.get(attempt.threadId);if(draft.attempt===attempt)this.values.set(attempt.threadId,{...draft,pending:false,error}); }
  reconcile(id:string,view:UwView) {
    validateUwView(id,view);const attempt=this.get(id).attempt;if(!attempt)return;
    const task=view.tasks.find(task=>matchesTask(attempt,task));if(task)this.accept(attempt,task);
  }
}
export async function dispatchUwMessage(attempt:UwSubmission,post:(path:string,body:UwRequest)=>Promise<UwTask>=apiPost,get:(path:string)=>Promise<UwView>=apiGet):Promise<UwTask> {
  try {
    const task=await post(`${sessionPath(attempt.threadId)}/messages`,{requestId:attempt.requestId,text:attempt.text,attachmentIds:attempt.attachmentIds});
    if(!matchesTask(attempt,task))throw new Error('UW 接收结果与原消息不匹配。');return task;
  } catch(error) {
    if(error instanceof ApiResponseError&&error.status>=400&&error.status<500&&error.status!==408)throw error;
    // A broken HTTP reply is not evidence of a failed send. Read once, never repost.
    try { const view=validateUwView(attempt.threadId,await get(sessionPath(attempt.threadId)));const received=view.tasks.find(task=>matchesTask(attempt,task));if(received)return received; } catch { /* The polling view will continue reconciling the same request. */ }
    throw error;
  }
}

export {UwPdfCards,uwPdfUrl} from './FilePreviewCard';
export function UwMessageView({message}:{message:UwMessage}) {
  const fullText=message.textTruncated&&message.textUrl?<p>{uiText('此处显示部分内容。')}<RemoteDownload path={message.textUrl} download>{uiText('下载完整消息')}</RemoteDownload></p>:null;
  if(message.role==='system')return <details className="uw-process"><summary>{uiText('UW 工作记录')}</summary><MessageContent text={message.text}/>{fullText}</details>;
  return <article className={`message ${message.role} uw-message`}>
    {message.role==='assistant'?<ApplicationMark app="butler" small/>:<span className="user-avatar" aria-hidden="true">{uiText('我')}</span>}
    <div className="message-content"><div className="message-heading"><span>{message.role==='user'?uiText('你'):uiText('UW 助手')}</span><time dateTime={message.createdAt}>{dateTime(message.createdAt)}</time></div>
      {message.role==='user'?<>{message.images&&<SyncedImages images={message.images}/>}<MessageContent text={message.text}/></>:<MessageContent text={message.text} images={message.images}/>}
      {fullText}
      {'documentId'in message&&typeof message.documentId==='string'&&<button {...sessionFileTarget(message.threadId,{url:`/api/uw/codex/sessions/${message.threadId}/documents/${message.documentId}/download?revision=0`})} className="uw-document-message-open" type="button" onClick={()=>openUwDocument(message.threadId,{documentId:message.documentId as string})}><Icon name="file" size={16}/>{uiText('在 Magic Space 打开')}</button>}
      {message.source&&<details className="uw-source"><summary>{uiText('查看 Codex 原回复')}</summary><SessionConversation application="codex" items={message.source.items}/>{message.source.truncated&&message.source.originalUrl&&<p>{uiText('此引用记录较大，请下载查看全部原文。')}<RemoteDownload path={message.source.originalUrl} download>{uiText('完整原会话记录')}</RemoteDownload></p>}</details>}
    </div>
  </article>;
}

const statusLabels:Record<UwTask['status']|'submitted',string>={queued:'准备处理',thinking:'正在理解要求',dispatching:'正在提交',waiting:'已提交，回执未确认',submitted:'已提交',needs_input:'需要你的补充',completed:'已完成',failed:'未完成',stopped:'已停止'};
export function currentUwTask(tasks:UwTask[]):UwTask|null {
  const priority:Partial<Record<UwTask['status'],number>>={queued:1,thinking:2,dispatching:3};
  return tasks.filter(task=>!!priority[task.status]).sort((a,b)=>(priority[b.status]??0)-(priority[a.status]??0)||a.createdAt.localeCompare(b.createdAt))[0]??null;
}
export function UwTaskActivity({tasks,records=[],stopping,onStop}:{tasks:UwTask[];records?:UwMessage[];stopping:string|null;onStop:(task:UwTask)=>void}) {
  const current=currentUwTask(tasks);
  const history=[...tasks].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,20);
  return <>
    {current&&<div className="uw-task-current" role="status"><span><Icon name="spark" size={13}/>{uiText(statusLabels[current.status])}</span><button type="button" onClick={()=>onStop(current)} disabled={stopping===current.id}><Icon name="stop" size={12}/>{stopping===current.id?uiText('正在停止'):uiText('停止 UW')}</button></div>}
    {(history.length>0||records.length>0)&&<details className="uw-task-history"><summary>{uiText('任务记录')}</summary><ol>{history.map(task=><li key={task.id}><div><span>{statusLabels[task.status]??uiText('已记录')}</span><time dateTime={task.createdAt}>{dateTime(task.createdAt)}</time></div><p>{task.text?task.text.slice(0,120):uiText('图片要求')}</p>{task.error&&<p className="uw-task-record-error">{uiText(task.error)}</p>}</li>)}</ol>{records.map(record=><div className="uw-task-system-record" key={record.id}><time dateTime={record.createdAt}>{dateTime(record.createdAt)}</time><MessageContent text={record.text}/></div>)}</details>}
  </>;
}
export async function readUwWindow(threadId:string,pages:{messages:number;tasks:number},signal?:AbortSignal,read:(path:string,signal?:AbortSignal)=>Promise<UwView>=apiGet){
 const readPage=pagedReader(path=>read(path,signal)),path=sessionPath(threadId);
 const next=validateUwView(threadId,await readPage(path));
 for(let n=1;n<pages.messages&&next.messagePage?.before;n++){const page=validateUwView(threadId,await readPage(path+'?before='+encodeURIComponent(next.messagePage.before)));next.messages=[...page.messages,...next.messages];next.messagePage=page.messagePage;}
 for(let n=1;n<pages.tasks&&next.taskPage?.before;n++){const page=validateUwView(threadId,await readPage(path+'?taskBefore='+encodeURIComponent(next.taskPage.before)));next.tasks.push(...page.tasks);next.taskPage=page.taskPage;}
 return next;
}

export function pdfSourceSignature(items:SessionItem[],cwd='/'):string {
  const sources=items.flatMap(item=>{
    if(item.role!=='assistant')return [];
    const paths=documentPreviewReferences(item.text).map(ref=>ref.path).filter(path=>path.startsWith('/')||cwd.startsWith('/'));
    return paths.length?[[item.turnId??'',item.id,...new Set(paths)]]:[];
  });
  return sources.length?JSON.stringify(sources):'';
}

type ConversationProps={detail:SessionDetail;active:boolean;inlinePending?:boolean};

// Only a Codex thread owns replies to Codex questions and its artifact lookups.
export function UwConversation({application='codex',...props}:ConversationProps & {application?:'codex'|ManagedSessionAgent}){
  const {detail}=props;
  const cwd=detail.session.cwd??'';
  // file:///C:/… is parsed as /C:/… regardless of the viewing device.
  const directory=/^[a-z]:[\\/]/i.test(cwd)?'/'+cwd.replaceAll('\\','/'):cwd;
  return <UwDocumentScope.Provider value={detail.session.id}>
    <MessageWorkingDirectory.Provider value={directory}>
      <div className="uw-history" data-location-app={application==='codex'?undefined:application} data-location-session={application==='codex'?undefined:detail.session.id}>
        {application==='codex'?<CodexConversation {...props}/>:<SessionConversation application={application} items={detail.items}/>}
      </div>
    </MessageWorkingDirectory.Provider>
  </UwDocumentScope.Provider>;
}

function CodexConversation({detail,active,inlinePending=false}:ConversationProps) {
  const {id:threadId,cwd,provider}=detail.session;
  const questions=useCodexQuestionHistory(threadId,active);
  const [artifacts,setArtifacts]=useState<{scope:string;items:UwPdfPreview[];error:string}|null>(null);
  const retry=useRef<()=>void>(undefined);
  const visibleCards=useRef(new Set<Element>());
  const resume=useRef<()=>void>(undefined);
  const visibility=useCallback((card:Element,visible:boolean)=>{
    const cards=visibleCards.current,wasEmpty=cards.size===0;
    if(visible)cards.add(card);else cards.delete(card);
    if(wasEmpty&&cards.size)resume.current?.();
  },[]);
  const retryLookup=useCallback(()=>retry.current?.(),[]);
  const signature=useMemo(()=>provider==='codex'?pdfSourceSignature(detail.items,cwd):'',[provider,detail.items,cwd]);
  const scope=signature&&computerStorageKey(JSON.stringify([threadId,cwd,signature]));
  useEffect(()=>{
    if(!active||!scope)return;
    let interval=15_000, nextRead=0, lookup='start', legacy=false;
    const path=`${sessionPath(threadId)}/artifacts`;
    const scheduler=createSyncScheduler({
      active:()=>!document.hidden&&visibleCards.current.size>0,
      intervalMs:()=>!document.hidden&&visibleCards.current.size?Math.max(0,nextRead-Date.now()):null,
      run:async signal=>{
        if(Date.now()<nextRead)return;
        try {
          type Result={items:UwPdfPreview[];pending?:string};
          let result:Result;
          try {
            result=await apiGet<Result>(legacy?path:path+'?lookup='+encodeURIComponent(lookup),signal,UW_ARTIFACT_READ_MS+10_000);
          }catch(error){
            if(legacy||lookup!=='start'||!(error instanceof ApiResponseError)||error.status!==400)throw error;
            legacy=true;
            result=await apiGet<Result>(path,signal,UW_ARTIFACT_READ_MS+10_000);
          }
          if(signal.aborted)return;
          if(result.pending){
            interval=lookup==='start'?1500:Math.min(interval*2,5000);
            lookup=result.pending;
            setArtifacts(previous=>({scope,items:previous?.scope===scope?previous.items:[],error:''}));
            return;
          }
          lookup='start';
          setArtifacts({scope,items:result.items,error:''});
          interval=result.items.some(item=>item.error)?30_000:300_000;
        } catch(error) {
          if(signal.aborted)return;
          interval=15_000;
          if(error instanceof ApiResponseError)lookup='start';
          const denied=error instanceof ApiResponseError&&[401,403].includes(error.status);
          setArtifacts(previous=>({scope,items:!denied&&previous?.scope===scope?previous.items:[],error:errorText(error)}));
        }
        finally {nextRead=Date.now()+interval;}
      }
    });
    resume.current=()=>scheduler.trigger();
    retry.current=()=>{nextRead=0;scheduler.trigger(true);};
    const refresh=()=>{nextRead=0;if(!document.hidden&&visibleCards.current.size)scheduler.trigger();};
    const unsubscribe=subscribeSyncEvents('documents',threadId,refresh);
    document.addEventListener('visibilitychange',refresh);
    if(visibleCards.current.size)scheduler.trigger(true);
    return ()=>{
      resume.current=undefined;
      retry.current=undefined;
      unsubscribe();
      document.removeEventListener('visibilitychange',refresh);
      scheduler.stop();
    };
  },[threadId,scope,active]);
  const current=scope&&artifacts?.scope===scope?artifacts:null;
  const error=current?.error??'';
  const sync=useMemo(()=>active&&scope?{visibility,error,retry:retryLookup}:null,[active,scope,visibility,error,retryLookup]);
  return <DocumentThumbnailSync.Provider value={sync}>
    <SessionConversation items={detail.items} application="codex" inlinePending={inlinePending} questionHistory={questions} filePreviews={current?.items??[]}/>
  </DocumentThumbnailSync.Provider>;
}

export function releaseUwPreview(previews:Set<string>,url:string,pendingMessages:readonly {images:readonly Pick<CodexDraftImage,'previewUrl'>[]}[]) {
  if(pendingMessages.some(message=>message.images.some(image=>image.previewUrl===url)))return;
  if(previews.delete(url))URL.revokeObjectURL(url);
}

export function MagicSpaceButton({threadId,onSelectSession}:{threadId:string;onSelectSession:()=>void}) {
  return <button className="button session-magic-entry" type="button" aria-label={uiText('打开 Mspace')} onClick={()=>threadId?openMagicSpace(threadId):onSelectSession()}><Icon name="folder" size={16}/><span>Mspace</span></button>;
}
export function UwSupervision({threadId,sessionTitle,computer,ready,status,children}:{threadId:string;sessionTitle:string;computer:string;ready:boolean;status:CodexControlStatus|null;children?:ReactNode}) {
  const current=status?.threadId===threadId?status:null;
  return <section className="uw-supervision" aria-label={uiText('当前会话待处理事项')}><div className="uw-supervision-scope"><strong>{computer}</strong><span title={sessionTitle}>{sessionTitle}</span></div>
    <div className="uw-supervision-status" role="status">{!ready?(isLocalContentAccess()?'':uiText('当前电脑暂未连接，重新连接后才能处理。')):!current||!current.fresh?'':current.total===0?uiText('当前没有待处理事项。'):current.questions?uiText('点选项即可作答。'):''}</div>
    {current&&<div className="uw-supervision-counts">{current.approvals>0&&<span>{current.approvals}{uiText(' 项审批')}</span>}{current.questions>0&&<span>{current.questions}{uiText(' 个问题')}</span>}{current.unsupported>0&&<span>{current.unsupported}{uiText(' 项需在 Codex 处理')}</span>}{current.queued>0&&<span>{current.queued}{uiText(' 条排队消息')}</span>}</div>}
    <UwAutoApproval key={'auto-approval:'+threadId} threadId={threadId} view={current?.autoApproval} ready={ready&&!!current?.fresh}/>{children}<p className="uw-supervision-scope-note">{uiText('这里只显示当前会话已同步的 Codex 请求；系统权限窗口仍需在对应电脑处理。')}</p>
  </section>;
}

type FloatingUwProps={sessionActions?:ToolWindowSeed['sessionActions'];composerSettings?:SessionSettingsState;autoOpen?:{id:number;tab:'chat'|'gpt'|'supervision'};detail:SessionDetail|null;appSession?:AppWorkspaceSession|null;selectedThreadId?:string|null;active:boolean;ready:boolean;sessionSettings?:ReactNode;onSelectSession:()=>void;controlsTarget?:HTMLElement|null;queueTarget?:HTMLElement|null;deliveries?:readonly CodexDelivery[];onSettingsBusy?:(threadId:string,busy:boolean)=>void;onQueueObserved?:(view:CodexQueueView)=>void;onQueueAccepted?:(view:CodexQueueView,item:CodexQueueItem,result:CodexQueueActionResult)=>void};
export function FloatingUw({sessionActions,composerSettings,autoOpen,detail,appSession,selectedThreadId,active,ready,onSelectSession,controlsTarget,queueTarget,deliveries,onQueueObserved,onQueueAccepted,onSettingsBusy}:FloatingUwProps) {
  const store=useOptionalToolWindows(),sources=useContext(ToolWindowSourcesContext),queueDrafts=useRef(new CodexQueueDrafts());
  const nativeThreadId=(selectedThreadId===undefined?detail?.session.id??appSession?.nativeThreadId:selectedThreadId)??'';
  const threadId=nativeThreadId||appSession?.id||'';
  const owner={computerBase:computerBasePath(),threadId,sessionTitle:detail?.session.title??appSession?.title??'选择会话'};
  useLayoutEffect(()=>{if(threadId&&active)return sources?.register(owner,{nativeThreadId,sessionActions,composerSettings,queueTarget,queueDrafts:queueDrafts.current,detail,appSession,deliveries,onQueueObserved,onQueueAccepted,onSettingsBusy});},[sources,threadId,nativeThreadId,active,sessionActions,composerSettings,queueTarget,detail,appSession,deliveries,onQueueObserved,onQueueAccepted,onSettingsBusy]);
  useInteractionView(nativeThreadId,active&&ready&&!!nativeThreadId&&!(queueTarget&&detail));
  const runtime=useToolWindowRuntime(owner);
  const entries=useSyncExternalStore(store?.subscribe??emptySubscribe,store?.getSnapshot??emptySnapshot,emptySnapshot);
  const own=entries.filter(e=>e.request.owner.threadId===threadId&&e.request.owner.computerBase===owner.computerBase);
  const uwOpen=own.some(entry=>entry.request.kind==='uw');
  const open=(anchor?:HTMLButtonElement)=>{if(threadId)store?.open({kind:'uw',owner,tab:'supervision',launcher:uwLauncherRect(anchor??null)});};
  const handled=useRef(0);
  useEffect(()=>{if(active&&threadId&&autoOpen?.tab==='supervision'&&handled.current!==autoOpen.id){handled.current=autoOpen.id;open();}},[active,threadId,autoOpen]);
  useEffect(()=>{const show=(event:Event)=>{const target=(event as CustomEvent).detail;if(active&&threadId&&target?.threadId===threadId&&target.computer===computerBasePath())open(target.anchor);};window.addEventListener(UW_PENDING_OPEN,show);return()=>window.removeEventListener(UW_PENDING_OPEN,show);},[active,threadId,store]);
  return <>
    {queueTarget&&detail&&<CodexInteractions controlsTarget={controlsTarget} queueOnly={!controlsTarget||!!runtime?.showingInteractions||uwOpen&&!!(runtime?.archived||runtime?.unavailable)} threadId={detail.session.id} active={active} ready={ready} queueTarget={queueTarget} queueDrafts={queueDrafts.current} deliveries={deliveries} historyItems={detail.items} onQueueObserved={onQueueObserved} onQueueAccepted={onQueueAccepted} />}
    <MagicSpace threadId={threadId} sessionTitle={owner.sessionTitle} active={active} ready={ready} open={false}
      onOpenChange={value=>{if(value&&threadId)store?.open({kind:'magic-space',owner});}} onSelectSession={onSelectSession} launcherOnly
      renderLauncher={(dropHandlers,dragging)=><CompanionLauncher key={threadId} visible={active} dragging={dragging} dropHandlers={dropHandlers}
        onMagic={()=>threadId?store?.open({kind:'magic-space',owner}):onSelectSession()}/>}/>
  </>;
}
const emptySubscribe=()=>()=>{},emptySnapshot=()=>noEntries;
const noEntries:readonly ToolWindowEntry[]=[];
