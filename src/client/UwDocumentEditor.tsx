import {uiText} from './language';
import {useUpdateDocument} from './update-documents';
import {OfficePreviewActions} from './application-center/OfficePreviewActions';
import {createDeliveryMonitor} from './delivery-monitor';
import {discardLocalDraft} from './local-document-drafts';
import type {WordAssistanceEditor} from '../shared/word-assistance';
import {textFileKind} from '../shared/uw-documents';
import {TextFileReadOnlyPreview} from './TextFileReadOnlyPreview';
import {DocumentHistory} from './DocumentHistory';
import {initializeDocumentHistory,acceptHistoryMutation} from './document-history-client';
import {defaultDocumentPen,type DocumentPen} from './document-ink';
import {initialFingerDrawing,rememberFingerDrawing} from './document-ink-input';
import {cachedDocument,readDocumentVersion,rememberDocument} from './document-reads';
import { lazy,Suspense,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState } from 'react';
import {readDeliveryPages} from './codex-display-pages';
import {RemoteDownload} from './RemoteDownload';
import {DetachedFileActions,ToolWindowFrame} from './ToolWindowFrame';
import {useToolWindows,useToolWindowReady} from './ToolWindows';
import {useRegisterToolWindowSource,useToolWindowSource} from './tool-window-sources';
import {useToolWindowEnvironment} from './tool-window-environment';
import type {ToolWindowEntry} from './tool-window-state';
import type { UwDocument,UwDocumentObject,UwDocumentEdit,UwDocumentSave,UwDocumentDraft } from '../shared/uw-documents';
import type { CodexDelivery } from '../shared/codex-sync';
import { apiGet,apiPost,errorText,uploadUwDocument } from './api';
import { Icon } from './icons';
import { DocumentEdits,PendingDocumentSends,UW_DOCUMENT_OPEN,documentAssetUrl,documentBase,documentDeliveryState,documentSendRequest,visibleDocumentPage,documentMutationFailure,saveDocumentDraft,documentSaveProblem,validateDocument,type DocumentTool,type DocumentSendAttempt,type UwDocumentSource } from './uw-document-client';
import './uw-documents.css';
import {UwDocumentPages} from './UwDocumentPages';
import { MAGIC_SPACE_CHANGED,magicDocumentKind,magicLatestDocument,validateMagicSpace } from './magic-space-client';
import {OfficeBoundary} from './OfficeBoundary';
const TextFileEditor=lazy(()=>import('./TextFileEditor').then(module=>({default:module.TextFileEditor})));
const OfficeContentEditor=lazy(()=>import('./OfficeWorkspace').then(module=>({default:module.OfficeWorkspace})));
import './office-content.css';
import { PdfContentEditor } from './PdfContentEditor';
import {CommentBar,CommentPanel,type CommentDraft} from './UwDocumentComments';
import type {OfficeSave} from './office-save';
import {OfficeAssistant} from './OfficeAssistant';
import {isOfficeWorkspace} from '../shared/office-workspace';
export {EditOverlay} from './UwDocumentPages';

const pendingSends=new PendingDocumentSends();
export function DocumentToolButtons({tool,disabled,editable=false,group='all',onChange}:{tool:DocumentTool;editable?:boolean;group?:'all'|'primary'|'extra';disabled:boolean;onChange:(tool:DocumentTool)=>void}) {
  const primary=[['view','浏览'],['ink','自由画笔'],['highlight','高亮']] as const;
  const extra=[['erase','橡皮擦'],['select','框选'],['lasso','套索'],['rect','方框'],['text','文字']] as const;
  return <>{[...(group==='extra'?[]:primary),...(editable&&group!=='primary'?extra:[])].map(([value,label])=><button type="button" key={value} aria-pressed={tool===value} disabled={disabled} onClick={()=>onChange(value)}>{uiText(label)}</button>)}</>;
}

export function UwDocumentHost({threadId,sessionTitle}:{threadId:string;sessionTitle:string}) {
  useRegisterToolWindowSource(threadId,sessionTitle);return null;
}
export function UwDocumentWindow({entry}:{entry:ToolWindowEntry}) {
  const store=useToolWindows(),source=useToolWindowSource(entry.request.owner),hostReady=useToolWindowReady();
  if(entry.request.kind!=='document')return null;
  const request=entry.request,ready=hostReady&&!source.archived&&!source.unavailable;
  return <UwDocumentEditor entry={entry} threadId={request.owner.threadId} sessionTitle={source.title} source={request.source} followSource={request.followSource!==false} ready={ready} sourceNotice={source.archived?'来源会话已归档，当前草稿保留。':source.unavailable?'来源会话暂不可用，当前草稿保留。':''} onClose={()=>store.remove(entry.id)}/>;
}

function UwDocumentEditor({entry,threadId,sessionTitle,source,followSource,ready,sourceNotice,onClose}:{entry:ToolWindowEntry;threadId:string;sessionTitle:string;source:UwDocumentSource;followSource:boolean;ready:boolean;sourceNotice:string;onClose:()=>void}) {
  const environment=useToolWindowEnvironment(),windows=useToolWindows(),writingWasMaximized=useRef(false);
  const content=useRef<HTMLDivElement>(null),filePicker=useRef<HTMLInputElement>(null),mounted=useRef(true),draft=useRef<DocumentEdits|null>(null),operation=useRef(false),sourceLoading=useRef(false);
  const [doc,setDoc]=useState<UwDocument|null>(null),[pageNumber,setPageNumber]=useState(1),[jump,setJump]=useState<{page:number;request:number}|null>(null);
  const [path,setPath]=useState(source&&'path'in source?source.path:''),[opening,setOpening]=useState(false),[error,setError]=useState('');
  const [focused,setFocused]=useState(false),[penSettingsOpen,setPenSettingsOpen]=useState(false),[infoOpen,setInfoOpen]=useState(false),[moreOpen,setMoreOpen]=useState(false),[historyOpen,setHistoryOpen]=useState(false),[historyBusy,setHistoryBusy]=useState(false),[fitPage,setFitPage]=useState(false);
  const startWriting=()=>{writingWasMaximized.current=entry.maximized;if(entry.rect)windows.setGeometry(entry.id,entry.rect,true);setFocused(true);setPenSettingsOpen(false);setInfoOpen(false);};
  const finishWriting=()=>{setFocused(false);setPenSettingsOpen(false);if(entry.rect&&entry.maximized&&!writingWasMaximized.current)windows.setGeometry(entry.id,entry.rect,false);};
  const [textObject,setTextObject]=useState<UwDocumentEdit|null>(null);
  const [pen,setPen]=useState<DocumentPen>(defaultDocumentPen),[fingerDrawing,setFingerDrawing]=useState(()=>initialFingerDrawing(environment.appWindow));
  const [tool,setTool]=useState<DocumentTool>('view'),[inkColor,setInkColor]=useState('#d24d43'),[highlightColor,setHighlightColor]=useState('#ffe066'),[zoom,setZoom]=useState(100);
  const [mode,setMode]=useState<'pages'|'office'|'pdf'>('pages'),[officeLoaded,setOfficeLoaded]=useState(false),[officeDirty,setOfficeDirty]=useState(false),[officeBusy,setOfficeBusy]=useState(false);
  const officeSave=useRef<OfficeSave|null>(null),closeSaving=useRef(false);
  const registerOfficeSave=useCallback((save:OfficeSave|null)=>{officeSave.current=save;},[]);
  const [wordAssistance,setWordAssistance]=useState<WordAssistanceEditor|null>(null);
  const registerWordAssistance=useCallback((value:WordAssistanceEditor|null)=>setWordAssistance(value),[]);
  const [closing,setClosing]=useState(false),[assistantOpen,setAssistantOpen]=useState(false),[assistantBusy,setAssistantBusy]=useState(false);
  const independent=isOfficeWorkspace(threadId);
  const officeInteraction=useRef({dirty:officeDirty,busy:officeBusy});officeInteraction.current={dirty:officeDirty,busy:officeBusy};
  const [sourceUpdate,setSourceUpdate]=useState<UwDocument|null>(null),[confirmSource,setConfirmSource]=useState(false);
  const [commentsOpen,setCommentsOpen]=useState(false),[commentDraft,setCommentDraft]=useState<CommentDraft|null>(null),[selectedComment,setSelectedComment]=useState<string|null>(null);
  const [followingSource,setFollowingSource]=useState(followSource);
  const color=tool==='highlight'?highlightColor:inkColor;
  const [busy,setBusy]=useState<'save'|'send'|null>(null),[saveUncertain,setSaveUncertain]=useState(false),[notice,setNotice]=useState(''),[note,setNote]=useState(''),[sent,setSent]=useState(false),[locallySubmitted,setLocallySubmitted]=useState(false),[observeHandoff,setObserveHandoff]=useState(false),[sendFailed,setSendFailed]=useState(false),[unknown,setUnknown]=useState(false),[confirmClose,setConfirmClose]=useState(false);
  const [,render]=useState(0);
  const sendAttempt=useRef<DocumentSendAttempt|null>(null),restoredDraft=useRef<string|undefined>(undefined);
  const edits=draft.current?.items??[],overlays=draft.current?.overlays??[],objects=draft.current?.objects??[];
  const editable=doc?.documentFormat==='ink-v1'&&!!doc.ink;
  const comments=draft.current?.comments??[],marks=draft.current?.marks??[],pendingMarks=draft.current?.pendingMarks??[];
  const dirty=draft.current?.dirty??false;
  const detached=environment.document!==environment.appWindow.document;
  const contentViewLocked=detached||opening||!!busy||officeBusy||unknown||saveUncertain||commentDraft!==null||!!textObject||!!doc?.originalKind&&dirty;
  const lastView=useRef<{request:ToolWindowEntry['request'];documentId:string} | null>(null);
  useEffect(()=>{
    const request=entry.request;
    if(!doc||opening||request.kind!=='document')return;
    if(lastView.current?.request===request&&lastView.current.documentId===doc.id)return;
    const defaultOffice=doc.originalKind==='xlsx'||independent&&doc.originalKind==='docx';
    const view=request.view??(defaultOffice?'office':undefined);
    // A cached, older descriptor may not have its Office metadata yet.
    if(!view||view==='pages'&&doc.kind!=='pdf'||view==='office'&&doc.originalKind!=='docx'&&doc.originalKind!=='xlsx')return;
    lastView.current={request,documentId:doc.id};
    if(view==='office'&&contentViewLocked){
      setNotice(detached?'请先返回工作区再打开内容编辑器。':'请先完成当前操作并保存批注，再打开内容编辑器。');
      return;
    }
    if(view==='office')setOfficeLoaded(true);
    setMode(view);
  },[entry.request,doc,opening,independent,contentViewLocked,detached]);
  const preserveDraft=useRef(false);
  preserveDraft.current=dirty||officeDirty||officeBusy||!!busy||commentDraft!==null||textObject!==null||!!note.trim()||unknown||saveUncertain||observeHandoff;
  const sendComplete=sent&&!note.trim()&&(sendAttempt.current?.draftKey?sendAttempt.current.draftKey===draft.current?.snapshotKey:!dirty);
  const commentUnsaved=commentDraft!==null&&commentDraft.text!==(comments.find(item=>item.id===commentDraft.id)?.text??'');
  useUpdateDocument(entry.id,()=>!doc||!ready||detached||opening||operation.current||busy||officeBusy||historyBusy||assistantBusy
    ||dirty||commentDraft||textObject||note||unknown||saveUncertain||observeHandoff||confirmClose||sourceUpdate||closeSaving.current
    ?null:{id:doc.id,threadId,revision:doc.revision,dirty:officeDirty,view:mode==='office'?'office':'pages'});
  const saveProblem=dirty&&draft.current?documentSaveProblem({requestId:'00000000-0000-4000-8000-000000000000',revision:doc?.revision??0,edits,comments,...(editable?{ink:{version:1,objects}}:{})}):null;
  const tabDocumentName=doc&&(entry.request.kind==='document'&&entry.request.sessionTab||doc.originalKind==='docx'||doc.originalKind==='xlsx'||independent&&(
    doc.originalKind==='doc'||doc.kind==='pdf'&&!doc.originalKind
  ))?doc.name:null;
  useLayoutEffect(()=>{
    if(tabDocumentName!==null)windows.setDocumentTab(entry.id,tabDocumentName,dirty||officeDirty||commentUnsaved||!!textObject,doc?.originalKind==='doc'||doc?.originalKind==='docx'||doc?.originalKind==='xlsx');
  },[windows,entry.id,entry.placement,doc?.originalKind,tabDocumentName,dirty,officeDirty,commentUnsaved,textObject]);
  const close=()=>{if(busy||officeBusy||historyBusy||assistantBusy||closeSaving.current)return;if(dirty||officeDirty||commentUnsaved||textObject){setConfirmClose(true);return;}onClose();};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const acceptDocument=(value:UwDocument)=>{validateDocument(value,threadId);rememberDocument(value);draft.current=new DocumentEdits(value);setTextObject(null);setCommentDraft(null);setSelectedComment(null);setCommentsOpen(false);setDoc(value);setError('');setPageNumber(1);sendAttempt.current=null;restoredDraft.current=undefined;setUnknown(false);setSent(false);setLocallySubmitted(false);setObserveHandoff(false);setSendFailed(false);setNotice('');const pending=pendingSends.get(`${threadId}:${value.id}:${value.revision}`);if(pending){sendAttempt.current=pending;restoredDraft.current=pending.draftKey;setNote(pending.handedOff?'':pending.note);setUnknown(!pending.handedOff);setSent(!!pending.handedOff);setLocallySubmitted(!!pending.handedOff);setObserveHandoff(!!pending.handedOff);if(pending.handedOff)setNotice('文件已提交到原会话。');}};
  useEffect(()=>{if(!dirty&&!officeDirty&&!commentUnsaved&&!textObject)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};environment.appWindow.addEventListener('beforeunload',warn);return()=>environment.appWindow.removeEventListener('beforeunload',warn);},[dirty,officeDirty,commentUnsaved,textObject,environment.appWindow]);
  useEffect(()=>{
    if(!source)return;let cancelled=false;setOpening(true);
    let restored:UwDocument|undefined;
    const open=async()=>{
      if('documentId'in source){
        restored=await cachedDocument(threadId,source.documentId);
        if(!cancelled&&restored){acceptDocument(restored);setOpening(false);}
      }
      let value=validateDocument(await ('documentId'in source?apiGet<UwDocument>(documentBase(threadId,source.documentId),undefined,120000):apiPost<UwDocument>(`${documentBase(threadId)}/open`,source)),threadId);
      value=await initializeDocumentHistory(value);if(value.documentFormat==='ink-v1'&&!value.ink)value=await readDocumentVersion(value);
      if(cancelled)return;
      rememberDocument(value);
      if(!restored)acceptDocument(value);
      // Never replace a draft typed while the background version check ran.
      else if(value.id!==restored.id||value.revision!==restored.revision){
        if(followSource&&!preserveDraft.current)acceptDocument(value);else setSourceUpdate(value);
      }
      else if(!officeInteraction.current.dirty&&!officeInteraction.current.busy&&!draft.current?.dirty&&restored.documentFormat!==value.documentFormat)acceptDocument(value);
      else if(!officeInteraction.current.dirty&&!officeInteraction.current.busy)setDoc(current=>current&&current.id===value.id&&current.revision===value.revision?{...current,sourceError:value.sourceError,sourceMissing:value.sourceMissing,nativeEditing:value.nativeEditing,visualEditing:value.visualEditing,textKind:value.textKind,textEditing:value.textEditing,notabilityFormat:value.notabilityFormat,notabilityWarnings:value.notabilityWarnings,inkVersion:value.inkVersion,historyCapability:value.historyCapability,historyVersionId:value.historyVersionId,sourceCommitState:value.sourceCommitState,pendingCommitId:value.pendingCommitId,pendingResult:value.pendingResult}:current);
    };
    void open().catch(error=>{if(!cancelled){if(restored)setNotice('');else setError(errorText(error));}}).finally(()=>{if(!cancelled)setOpening(false);});
    return()=>{cancelled=true;};
  },[threadId,source]);
  const openPath=async()=>{if(!path.trim()||opening)return;setOpening(true);setError('');try{let value=await apiPost<UwDocument>(`${documentBase(threadId)}/open`,{path:path.trim()});value=await initializeDocumentHistory(value);if(value.documentFormat==='ink-v1'&&!value.ink)value=await readDocumentVersion(value);if(mounted.current)acceptDocument(value);}catch(error){if(mounted.current)setError(errorText(error));}finally{if(mounted.current)setOpening(false);}};
  const upload=async(file:File)=>{if(opening)return;setOpening(true);setError('');try{let value=await uploadUwDocument(threadId,file);value=await initializeDocumentHistory(value);if(value.documentFormat==='ink-v1'&&!value.ink)value=await readDocumentVersion(value);if(mounted.current)acceptDocument(value);}catch(error){if(mounted.current)setError(errorText(error));}finally{if(mounted.current)setOpening(false);}};
  const changeObjects=(objects:UwDocumentObject[],removed?:string[])=>{draft.current?.updateObjects(objects,removed);setNotice('');render(value=>value+1);};
  const add=(edit:UwDocumentEdit)=>{draft.current?.add(edit);setNotice('');render(value=>value+1);};
  const editComment=(id?:string)=>{
    if(commentDraft||opening||busy||officeBusy||officeDirty||unknown||saveUncertain)return;
    const existing=comments.find(item=>item.id===id);
    if(id&&!existing||!id&&!pendingMarks.length)return;
    setSelectedComment(id??null);setCommentDraft({...(id?{id}:{}),text:existing?.text??''});setCommentsOpen(true);setError('');
  };
  const finishComment=()=>{
    if(!commentDraft||!draft.current)return;
    try{const value=draft.current.setComment(commentDraft.text,commentDraft.id);setSelectedComment(value.id);setCommentDraft(null);setCommentsOpen(false);setNotice(commentDraft.id?'批注意见已修改，关联区域保持不变。':'批注已加入。本组已结束，接下来的标记用于下一条批注。');render(value=>value+1);}
    catch(error){setError(errorText(error));}
  };
  const receiveDelivery=(result:CodexDelivery,document:UwDocument,request:DocumentSendAttempt,background=false)=>{
    if(draft.current?.document.id!==document.id||draft.current.document.revision!==document.revision||sendAttempt.current?.requestId!==request.requestId)return;
    const state=documentDeliveryState(result,threadId,request.requestId),handedOff=state==='accepted'||state==='queued'||state==='submitted';
    setUnknown(state==='pending');setSent(handedOff);setLocallySubmitted(state==='submitted');setSendFailed(state==='failed');setNotice(state==='submitted'?'文件已提交到原会话。':handedOff?(state==='queued'?'文件已加入这个 Codex 会话的队列。':'文件已送达这个 Codex 会话。'):state==='failed'?'文件未送达。':'待送达');
    const continueObserving=state==='submitted'||state==='queued';setObserveHandoff(continueObserving);
    if(handedOff){
      if(request.draftKey)setNotice('批注副本已发送给 Codex；当前文件尚未保存这些批注。');
      // A receipt consumes only its own draft, once. Later queue updates must not erase a new requirement.
      if(!sendAttempt.current.handedOff)setNote(current=>current.trim()===request.note?'':current);
      sendAttempt.current={...request,handedOff:true};
    }
    if(continueObserving)pendingSends.set(`${threadId}:${document.id}:${document.revision}`,sendAttempt.current);
    else if(state==='accepted'||state==='failed')pendingSends.delete(`${threadId}:${document.id}:${document.revision}`);
    if(handedOff){if(!background||unknown)setError('');if(!background)setTool('view');}else if(result.error)setError(result.error);
  };
  useEffect(()=>{
    if((!unknown&&!observeHandoff)||!doc||!sendAttempt.current)return;
    const target=doc,attempt=sendAttempt.current;
    const monitor=createDeliveryMonitor({threadId,recent:false,active:()=>!document.hidden&&navigator.onLine!==false,
      requests:()=>[attempt.requestId],fallbackMs:()=>1800,receive:rows=>{
        const result=rows.find(row=>row.requestId===attempt.requestId);
        if(result)receiveDelivery(result,target,attempt,true);
      },error:()=>{/* Keep the same submission until the host is available again. */}});
    monitor.trigger(true);
    return monitor.stop;
  },[unknown,observeHandoff,doc?.id,doc?.revision,threadId,sendAttempt.current?.requestId]);
  const performAction=async(sendAfter:boolean,finishDrafts=false):Promise<boolean>=>{
    if(!ready){setError(sourceNotice||'来源会话暂不可用，当前草稿保留。');return false;}
    const current=draft.current;if(!doc||!current||opening||busy||operation.current||!finishDrafts&&(commentDraft||textObject))return false;
    if(finishDrafts)try{
      if(commentUnsaved&&commentDraft)current.setComment(commentDraft.text,commentDraft.id);
      if(textObject){if(!textObject.text?.trim())throw Error('请填写批注文字后再保存。');if(textObject.id)current.updateObjects([textObject as UwDocumentObject]);else current.add(textObject);}
      setCommentDraft(null);setTextObject(null);render(value=>value+1);
    }catch(error){setError(errorText(error));return false;}
    const dirty=current.dirty;if(!dirty&&(!sendAfter||sendComplete))return !sendAfter;
    if(dirty){const problem=documentSaveProblem({requestId:crypto.randomUUID(),revision:current.document.revision,...current.snapshot()});if(problem){setError(problem);return false;}}
    operation.current=true;setError('');setNotice('');
    const phase:{value:'save'|'send'}={value:sendAfter?'send':'save'};
    const draftKey=dirty?current.snapshotKey:undefined,annotations:UwDocumentDraft|undefined=dirty?current.snapshot():undefined;
    const save=async(document:UwDocument,request:UwDocumentSave)=>{setBusy('save');return apiPost<UwDocument>(`${documentBase(threadId,document.id)}/save`,request);};
    const afterSaved=(value:UwDocument)=>{rememberDocument(value);if(!mounted.current)return;setDoc(value);setSaveUncertain(false);setNotice('修改已保存到当前文件。');setSent(false);setLocallySubmitted(false);setObserveHandoff(false);setUnknown(false);setSendFailed(false);sendAttempt.current=null;restoredDraft.current=undefined;render(value=>value+1);};
    const submit=async(document:UwDocument)=>{
      if(!mounted.current)throw new Error('文件已保存；会话窗口已关闭，尚未发送。');
      phase.value='send';setBusy('send');
      const previous=sendAttempt.current;
      if(sendFailed&&previous?.draftKey&&restoredDraft.current===previous.draftKey&&!dirty&&note.trim()===previous.note.trim()){
        setNotice('之前未保存的批注已不在当前画面，请重新批注后发送。');return;
      }
      // A reopened editor has no copy of an unsaved drawing. Only reconcile
      // its old receipt; never replace that send with the now-empty draft.
      if(unknown&&previous?.draftKey&&previous.draftKey!==draftKey){
        const values=await readDeliveryPages(`/api/apps/codex/sessions/${encodeURIComponent(threadId)}/deliveries?requestIds=${previous.requestId}`,path=>apiGet(path));
        const result=values.find(value=>value.threadId===threadId&&value.requestId===previous.requestId);
        if(result)receiveDelivery(result,document,previous);else setNotice('尚未确认之前的批注副本发送结果，当前文件未重新发送。');
        return;
      }
      const focusPage=mode==='pages'&&document.kind==='pdf'&&document.focusPageSupported
        ?visibleDocumentPage(content.current?.querySelector<HTMLElement>('.uw-document-canvas-scroll')):undefined;
      const request=documentSendRequest(previous,document.revision,note,()=>crypto.randomUUID(),sent||sendFailed,draftKey,focusPage);
      if(previous?.requestId!==request.requestId){setObserveHandoff(false);setUnknown(false);setSent(false);setSendFailed(false);}
      sendAttempt.current=request;restoredDraft.current=undefined;pendingSends.set(`${threadId}:${document.id}:${document.revision}`,request);
      const result=await apiPost<CodexDelivery>(`${documentBase(threadId,document.id)}/send`,{requestId:request.requestId,revision:request.revision,note:request.note,...(request.focusPage?{focusPage:request.focusPage}:{}),...(annotations?{draft:annotations}:{})});
      if(mounted.current)receiveDelivery(result,document,request);return result;
    };
    try{if(sendAfter)await submit(current.document);else afterSaved(await acceptHistoryMutation(await saveDocumentDraft(current,save)));return true;}
    catch(error){if(mounted.current){if(phase.value==='save'){setSaveUncertain(documentMutationFailure(error)==='uncertain');setError(`${errorText(error)} 修改已保留。`);if(doc.historyCapability)void apiGet<UwDocument>(documentBase(threadId,doc.id)).then(status=>{if(mounted.current)setDoc(value=>value?{...value,sourceCommitState:status.sourceCommitState,pendingCommitId:status.pendingCommitId,pendingResult:status.pendingResult}:value);}).catch(()=>{});}else{
      const uncertain=documentMutationFailure(error,unknown)==='uncertain';setUnknown(uncertain);setNotice('');
      if(!uncertain){pendingSends.delete(`${threadId}:${current.document.id}:${current.document.revision}`);sendAttempt.current=null;setSendFailed(false);}
      setError(uncertain?'待送达':`${errorText(error)} 当前编辑已保留，可处理提示后重试。`);
    }}return false;}finally{operation.current=false;if(mounted.current)setBusy(null);}
  };
  const saveAndClose=async()=>{
    if(closeSaving.current||busy||officeBusy||historyBusy||assistantBusy||opening)return;
    closeSaving.current=true;setClosing(true);setError('');
    try{
      if(officeDirty){if(dirty||commentUnsaved||textObject){setError('请先完成当前批注，再保存原文修改。所有修改均已保留。');return;}if(!officeSave.current){setError('编辑器尚未就绪，当前修改已保留。');return;}if(!await officeSave.current())return;}
      else if(!await performAction(false,true))return;
      if(mounted.current)onClose();
    }catch(error){if(mounted.current)setError(`${errorText(error)} 修改仍保留，请重试保存。`);}
    finally{closeSaving.current=false;if(mounted.current)setClosing(false);}
  };
  const stopReconciliation=()=>{
    if(!doc||busy||operation.current)return;
    pendingSends.delete(`${threadId}:${doc.id}:${doc.revision}`);sendAttempt.current=null;restoredDraft.current=undefined;
    setUnknown(false);setObserveHandoff(false);setSent(false);setSendFailed(false);setLocallySubmitted(false);setError('');
    setNotice('已停止查询。之前的发送仍可能送达。');
  };
  const commentLocked=historyOpen||opening||assistantBusy||!!busy||unknown||saveUncertain||officeDirty||officeBusy;
  const editingLocked=commentLocked||commentDraft!==null||textObject!==null;
  const officeSaved=(value:UwDocument)=>{acceptDocument(value);setSaveUncertain(false);if(!pendingSends.get(`${threadId}:${value.id}:${value.revision}`))setNotice('内容已保存到新版本，页面预览已更新。');setOfficeDirty(false);};
  const loadSource=async(value:UwDocument)=>{
    if(sourceLoading.current)return;sourceLoading.current=true;setOpening(true);
    try{
      // List entries omit annotation metadata; hydrate the revision before editing it.
      const full=await initializeDocumentHistory(await readDocumentVersion(value));
      if(!mounted.current)return;
      const scroller=content.current?.querySelector<HTMLElement>('.uw-document-canvas-scroll'),bounds=scroller?.getBoundingClientRect();
      const visiblePage=bounds&&[...scroller!.querySelectorAll<HTMLElement>('[data-document-page]')].find(element=>element.getBoundingClientRect().bottom>bounds.top+12);
      const page=Math.min(full.pageCount,Number(visiblePage?.dataset.documentPage)||pageNumber);
      acceptDocument(full);setOfficeDirty(false);setMode('pages');setTool('view');setPageNumber(page);setJump({page,request:Date.now()});setSourceUpdate(null);setConfirmSource(false);setFollowingSource(true);setNotice('已同步文件的最新内容，历史版本仍保留在 Magic Space。');
    }catch(error){if(mounted.current)setError(errorText(error));}finally{sourceLoading.current=false;if(mounted.current)setOpening(false);}
  };
  useEffect(()=>{
    if(!doc)return;
    const applyLatest=(latest:UwDocument)=>{
      const hasUnsentNote=!!note.trim();
      if(followingSource&&mode==='pages'&&tool==='view'&&!dirty&&!commentDraft&&!textObject&&!officeDirty&&!busy&&!officeBusy&&!unknown&&!saveUncertain&&!observeHandoff&&!hasUnsentNote)loadSource(latest);
      else setSourceUpdate(latest);
    };
    const changed=(event:Event)=>{
      const value=(event as CustomEvent<{threadId:string;items:UwDocument[]}>).detail;
      if(value?.threadId!==threadId)return;
      let latest:UwDocument|null;try{latest=magicLatestDocument(doc,validateMagicSpace(value,threadId));}catch{return;}
      if(latest)applyLatest(latest);
    };
    let active=true;
    const foreground=()=>{
      if(!followingSource||!ready||environment.document.hidden)return;
      void apiGet<UwDocument>(documentBase(threadId,doc.id)).then(result=>{
        const latest=validateDocument(result,threadId,doc.id);
        if(active&&latest.revision>doc.revision)applyLatest(latest);
      }).catch(()=>{});
    };
    environment.document.addEventListener('visibilitychange',foreground);
    window.addEventListener(MAGIC_SPACE_CHANGED,changed);
    return()=>{active=false;environment.document.removeEventListener('visibilitychange',foreground);window.removeEventListener(MAGIC_SPACE_CHANGED,changed);};
  },[doc,threadId,followingSource,ready,environment.document,mode,tool,dirty,commentDraft,officeDirty,busy,officeBusy,unknown,saveUncertain,observeHandoff,note,sent,pageNumber,textObject]);
  const openAssistant=()=>{if(doc?.originalKind==='docx'&&mode==='pages'&&!contentViewLocked){setMode('office');setOfficeLoaded(true);}setAssistantOpen(true);};
  const toggleAssistant=()=>{if(assistantOpen)setAssistantOpen(false);else openAssistant();};
  const nativeMode=mode!=='pages'||officeLoaded;
  const supportsContentEditing=doc?.originalKind!=='doc'&&doc?.originalKind!=='ppt';
  const textEditor=doc?.kind==='file'&&!!doc.textKind&&(!!textFileKind(doc.name)||doc.textEditing===true);
  const closeEditor=()=>{if(focused&&!entry.documentTab)finishWriting();else close();};
  const documentActions=doc&&<footer>{saveProblem&&<p className="uw-document-error" role="alert">{uiText(saveProblem)}</p>}<div className="uw-document-save-row">{!textEditor&&<><button type="button" aria-expanded={moreOpen} onClick={()=>setMoreOpen(value=>!value)}>{moreOpen?uiText('收起下载'):uiText('更多')}</button><small>{doc.sourceCommitState==='conflict'?uiText('保存冲突待处理'):doc.sourceCommitState==='pending'?uiText('保存待完成'):officeDirty?uiText('内容修改未保存'):dirty?uiText('{0} 项未保存修改', draft.current?.changeCount??0):uiText('已保存')}{!doc.historyCapability?uiText(' · 原文件保留'):''}</small></>}{doc.historyCapability&&<button type="button" className="uw-document-history-button" disabled={historyOpen||!ready||opening||!!busy||officeBusy} onClick={()=>setHistoryOpen(true)}>{uiText('版本历史')}{doc.pendingResult||doc.pendingCommitId?uiText(' · 待处理'):''}</button>}{mode!=='office'&&doc.kind!=='file'&&<button type="button" disabled={historyOpen||!ready||!dirty||opening||!!busy||unknown||officeDirty||officeBusy||commentDraft!==null||textObject!==null||!!saveProblem} onClick={()=>void performAction(false)}>{busy==='save'?uiText('正在保存…'):saveUncertain?uiText('刷新保存状态'):doc.historyCapability?(doc.historyCapability.writeSource?uiText('保存并更新主机上的原文件'):(independent?uiText('保存到文档空间'):uiText('保存到 Magic Space'))):uiText('仅保存')}</button>}{documentAssetUrl(doc.downloadUrl,doc)&&<RemoteDownload className="uw-document-download" path={doc.downloadUrl} download={doc.originalKind||doc.notabilityFormat?doc.name.replace(/\.[^.]+$/,'.pdf'):doc.name}>{uiText('下载')}{doc.originalKind||doc.notabilityFormat?(doc.revision?uiText('PDF 修改版'):uiText('PDF 预览')):doc.revision?uiText('修改版'):uiText('文件')}</RemoteDownload>}{doc.nativeDownloadUrl===`${documentBase(doc.threadId,doc.id)}/native/download?revision=${doc.revision}`&&<RemoteDownload className="uw-document-download" path={doc.nativeDownloadUrl} download>{uiText('下载')}{magicDocumentKind(doc)}</RemoteDownload>}{doc.originalDownloadUrl===`${documentBase(doc.threadId,doc.id)}/original/download`&&<RemoteDownload className="uw-document-download" path={doc.originalDownloadUrl} download>{uiText('原文件')}</RemoteDownload>}
          <DetachedFileActions entry={entry} onClose={closeEditor} closeLabel={uiText('关闭文件编辑器')}/>
        </div>
        {!independent&&doc.originalKind!=='docx'&&doc.originalKind!=='xlsx'&&<div className="uw-document-send-row"><textarea aria-label={uiText('发给 Codex 的文件说明')} value={note} disabled={historyOpen||!ready||opening||!!busy||officeBusy||unknown||commentDraft!==null} rows={1} placeholder={uiText('附上给 Codex 的要求…')} onChange={event=>setNote(event.target.value)}/><button type="button" className="primary" disabled={historyOpen||!ready||opening||!!busy||officeBusy||officeDirty||commentDraft!==null||textObject!==null||!!saveProblem||sendComplete||saveUncertain} onClick={()=>void performAction(true)}>{busy==='save'?uiText('正在保存…'):busy==='send'?uiText('正在发送…'):sendComplete?uiText('已发送'):sendFailed?uiText('重试发送'):unknown?uiText('刷新发送状态'):uiText('发给 Codex')}</button></div>}
        {unknown&&<p className="uw-document-notice">{uiText('之前的发送仍可能送达。')}<button type="button" disabled={!!busy} onClick={stopReconciliation}>{uiText('停止查询')}</button></p>}
      </footer>;
  return <ToolWindowFrame entry={entry} title={doc?.name??uiText('在 Magic Space 打开文件')} subtitle={`${independent?uiText('文档空间'):uiText('Magic Space · 发送到：{0}', sessionTitle)}${doc?uiText(' · 版本 {0}', doc.revision):''}`} ariaLabel={uiText('Magic Space 文件编辑器')} closeLabel={uiText('关闭文件编辑器')} canDetach={!opening&&!busy&&!officeBusy&&!historyBusy&&!nativeMode} onRequestClose={closeEditor}><div ref={content} data-active-word={entry.documentTab?.active&&(doc?.originalKind==='docx'||doc?.originalKind==='doc')?true:undefined} className={`uw-document-dialog${assistantOpen?' has-workbench-assistant':''}${doc?.textKind?' is-text-document':''}${doc?.notabilityFormat?' is-notability-document':''}${commentDraft?' is-comment-editing':''}${focused&&mode==='pages'?' is-focused':''}${moreOpen?' show-more-actions':''}`}>
    {sourceNotice&&<p className="uw-document-notice" role="status">{uiText(sourceNotice)}</p>}
    {nativeMode&&doc?.originalKind!=='docx'&&doc?.originalKind!=='xlsx'&&<p className="uw-document-window-note">{uiText('此内容编辑方式暂保留在网页内；浏览与批注可使用独立窗口。当前修改仍保留。')}</p>}
    {doc?.notabilityFormat&&infoOpen&&<aside className="uw-notability-info" aria-label={uiText('笔记信息')}><button type="button" onClick={()=>setInfoOpen(false)}>{uiText('关闭信息')}</button><strong>{uiText('Notability 实验预览与批注 · 原笔记保留')}</strong><p>{uiText('新增笔迹、文字和高亮保存后仍可编辑。原笔记内容保留为背景，橡皮擦和选择工具只作用于新增批注；下载或发送时生成 PDF。')}</p>{doc.notabilityWarnings?.map((warning,index)=><p key={index}>{uiText(warning)}</p>)}</aside>}
    {doc?.latestSourceId&&doc.latestSourceId!==doc.id&&<p className="uw-document-notice">{uiText('当前打开的是较早来源的副本。你的批注仍保留，新来源可在 Magic Space 中打开。')}</p>}
    {sourceUpdate&&<div className="uw-document-source-update" role="status"><span>{uiText('源文件已有更新。当前修改保留，可先保存再查看新版。')}</span><button type="button" disabled={opening||!!busy||officeBusy||unknown||saveUncertain||observeHandoff} onClick={()=>{if(dirty||commentUnsaved||officeDirty||textObject)setConfirmSource(true);else loadSource(sourceUpdate);}}>{uiText('查看新版')}</button></div>}
    {!doc?<form className="uw-document-open" onSubmit={event=>{event.preventDefault();void openPath();}}><button type="button" disabled={opening} onClick={()=>filePicker.current?.click()}>{uiText('选择文件')}</button><input ref={filePicker} type="file" hidden onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void upload(file);}}/><label>{uiText('主机文件路径')}<input value={path} onChange={event=>setPath(event.target.value)} placeholder={uiText('主机上的文件完整路径')} autoComplete="off" autoCapitalize="none" spellCheck={false}/></label><button type="submit" className="primary" disabled={!path.trim()||opening}>{opening?uiText('正在打开…'):uiText('打开主机上的文件')}</button><p>{uiText('文件会保留在这个会话的 Magic Space，之后可继续查看或批注。')}</p></form>:<>
      {doc.kind==='pdf'&&<nav className="uw-document-mode-bar" aria-label={uiText('文件编辑方式')}><button type="button" aria-pressed={mode==='pages'} onClick={()=>{setMode('pages');if(entry.request.kind==='document'&&entry.request.sessionTab&&!officeDirty&&!officeBusy&&!assistantBusy)setOfficeLoaded(false);}}>{uiText('浏览与批注')}</button>{supportsContentEditing&&<button type="button" aria-pressed={mode!=='pages'} title={detached?uiText('请先返回网页再编辑原文'):undefined} disabled={contentViewLocked} onClick={()=>{setMode(doc.originalKind?'office':'pdf');if(doc.originalKind)setOfficeLoaded(true);}}>{doc.originalKind?uiText('编辑内容'):uiText('编辑文字')}</button>}{doc.originalKind&&supportsContentEditing&&dirty&&<small>{uiText('先保存批注后可编辑内容')}</small>}{officeDirty&&mode==='pages'&&<small>{uiText('原文修改尚未保存，已暂停新批注')}</small>}{mode==='pages'&&(doc.originalKind==='doc'||doc.originalKind==='docx'||doc.originalKind==='xlsx')&&<button type="button" onClick={toggleAssistant}>{uiText('会话辅助')}</button>}</nav>}
      {mode==='pages'&&doc.kind!=='file'&&<nav className="uw-document-toolbar has-pinned-tools" aria-label={uiText('文档工具')}>
        <div className="uw-document-primary-tools"><DocumentToolButtons group="primary" tool={tool} disabled={editingLocked} onChange={value=>{setTool(value);setPenSettingsOpen(false);}}/></div>
        <div className="uw-document-toolbar-scroll">
        {focused?<button type="button" onClick={finishWriting}>{uiText('完成书写')}</button>:<button type="button" disabled={commentDraft!==null} onClick={startWriting}>{uiText('专注书写')}</button>}{doc.notabilityFormat&&<button type="button" aria-expanded={infoOpen} onClick={()=>{setInfoOpen(value=>!value);setPenSettingsOpen(false);}}>{uiText('笔记信息')}</button>}<DocumentToolButtons group="extra" tool={tool} editable={editable} disabled={editingLocked} onChange={value=>{setTool(value);setPenSettingsOpen(false);}}/>{tool!=='view'&&<button type="button" aria-expanded={penSettingsOpen} onClick={()=>{setPenSettingsOpen(value=>!value);setInfoOpen(false);}}>{uiText('手写设置')}</button>}
        {['ink','highlight','rect','text'].includes(tool)&&<input type="color" aria-label={tool==='highlight'?uiText('高亮颜色'):uiText('画笔颜色')} value={color} disabled={editingLocked} onChange={event=>{if(tool==='highlight')setHighlightColor(event.target.value);else setInkColor(event.target.value);}}/>}
        <button type="button" disabled={!draft.current?.canUndo||editingLocked} onClick={()=>{draft.current?.undo();render(value=>value+1);}}>{uiText('撤销')}</button>
        {editable&&<button type="button" disabled={!draft.current?.canRedo||editingLocked} onClick={()=>{draft.current?.redo();render(value=>value+1);}}>{uiText('重做')}</button>}
        <form className="uw-document-page-select" onSubmit={event=>{event.preventDefault();setJump({page:pageNumber,request:Date.now()});}}><label>{uiText('页')}<input type="number" aria-label={uiText('页码')} min="1" max={doc.pageCount} value={pageNumber} disabled={!!busy} onChange={event=>{const next=Number(event.target.value);if(Number.isInteger(next)&&next>=1&&next<=doc.pageCount)setPageNumber(next);}}/></label> / {doc.pageCount}<button type="submit" disabled={!!busy}>{uiText('跳转')}</button></form>
        <select aria-label={uiText('缩放')} value={fitPage?'page':zoom} onChange={event=>{setFitPage(event.target.value==='page');if(event.target.value!=='page')setZoom(Number(event.target.value));}}><option value="page">{uiText('适应整页')}</option>{[...new Set([50,75,100,125,150,200,300,400,zoom])].sort((a,b)=>a-b).map(value=><option key={value} value={value}>{value===100?uiText('适应宽度'):`${value}%`}</option>)}</select>
        </div>
      </nav>}
      {mode==='pages'&&editable&&['erase','select','lasso'].includes(tool)&&<p className="uw-document-object-hint">{tool==='erase'?uiText('划过可擦除整条新增批注；可撤销恢复。'):uiText('圈选或框选新增批注，再拖动移动或删除。')}{uiText(' 原文和导入的原笔迹保留为背景。')}</p>}
      {mode==='pages'&&doc.kind!=='file'&&(pendingMarks.length>0||comments.length>0||commentDraft!==null)&&<CommentBar pending={pendingMarks.length} comments={comments.length} open={commentsOpen} locked={editingLocked} onAdd={()=>editComment()} onToggle={()=>{if(!commentDraft)setCommentsOpen(value=>!value);}}/>}
      {mode==='pages'&&doc.kind!=='file'&&tool!=='view'&&penSettingsOpen&&<div className="uw-document-pen-settings" role="group" aria-label={uiText('手写设置')}><button type="button" onClick={()=>setPenSettingsOpen(false)}>{uiText('收起设置')}</button>
        {tool==='ink'&&doc.inkVersion===1&&<>
          <label>{uiText('粗细 ')}<input type="range" aria-label={uiText('笔画粗细')} min="0.5" max="12" step="0.5" value={pen.width} disabled={editingLocked} onChange={event=>setPen({...pen,width:Number(event.target.value)})}/><output>{pen.width} pt</output></label>
          <label>{uiText('笔锋 ')}<select aria-label={uiText('书写笔锋')} value={pen.style} disabled={editingLocked} onChange={event=>setPen({...pen,style:event.target.value as DocumentPen['style']})}><option value="pressure">{uiText('压感笔锋')}</option><option value="uniform">{uiText('等宽圆笔')}</option></select></label>
          <label>{uiText('平滑 ')}<input type="range" aria-label={uiText('笔迹平滑')} min="0" max="80" step="5" value={Math.round((pen.smoothing??0)*100)} disabled={editingLocked} onChange={event=>setPen({...pen,smoothing:Number(event.target.value)/100})}/><output>{Math.round((pen.smoothing??0)*100)}%</output></label>
        </>}
        <label><input type="checkbox" checked={fingerDrawing} disabled={editingLocked} onChange={event=>{setFingerDrawing(event.target.checked);rememberFingerDrawing(environment.appWindow,event.target.checked);}}/>{uiText('手指书写')}</label>
        <small>{fingerDrawing?uiText('单指书写，双指缩放。使用 Apple Pencil 时暂停手指书写。'):uiText('防误触已开启。用 Apple Pencil 或鼠标书写，手指拖动，双指缩放。')}{tool==='ink'&&uiText(' 画线、画弧都能批注，无需闭合。')}{tool==='ink'&&doc.inkVersion!==1?uiText(' 主机升级后可使用粗细和笔锋。'):tool==='ink'?uiText(' 压感取决于触控笔支持。'):''}</small>
      </div>}
      {mode==='pages'&&doc.kind!=='file'&&<div className="uw-document-body"><UwDocumentPages objects={objects} onObjectsChange={editable?changeObjects:undefined} onTextEdit={setTextObject} pen={pen} fingerDrawing={fingerDrawing} doc={doc} tool={commentDraft?'view':tool} color={color} zoom={zoom} fitPage={fitPage} onZoomChange={value=>{setFitPage(false);setZoom(value);}} locked={editingLocked} edits={overlays} onAdd={add} jump={jump} marks={marks} comments={comments} selectedComment={selectedComment} onCommentSelect={id=>{if(!commentDraft){setSelectedComment(id);setCommentsOpen(true);}}}/>
        {commentsOpen&&!focused&&<CommentPanel comments={comments} marks={marks} pending={pendingMarks} draft={commentDraft} selected={selectedComment} locked={commentLocked} onDraft={text=>setCommentDraft(value=>value?{...value,text}:null)} onFinish={finishComment} onCancel={()=>{setCommentDraft(null);setCommentsOpen(false);}} onEdit={editComment} onJump={page=>setJump({page,request:Date.now()})} onClose={()=>setCommentsOpen(false)}/>}
      </div>}
      {doc.kind==='file'&&!doc.textKind&&mode==='pages'&&<div className="uw-document-body generic-file-preview"><Icon name="file" size={42}/><p>{doc.name}</p><small>{uiText('原文件已保留，可下载或附上要求交给 Codex。')}</small>{/\.(docx?|pptx?|xlsx)$/i.test(doc.name)&&<OfficePreviewActions key={doc.id+':'+doc.revision} doc={doc}/>}</div>}
      {doc.kind==='file'&&doc.textKind&&!textFileKind(doc.name)&&doc.textEditing!==true&&<OfficeBoundary><TextFileReadOnlyPreview doc={doc} preview={false}/></OfficeBoundary>}
      {textEditor&&<OfficeBoundary key={doc.id}><Suspense fallback={<p role="status">{uiText('正在加载文本编辑器…')}</p>}><TextFileEditor doc={doc} fileActions={documentActions} locked={historyOpen||!ready||opening||assistantBusy||!!busy||unknown||saveUncertain} onDirtyChange={setOfficeDirty} onBusyChange={setOfficeBusy} onSaved={officeSaved} onRegisterSave={registerOfficeSave} onDone={()=>{}}/></Suspense></OfficeBoundary>}
      {doc.originalKind&&supportsContentEditing&&officeLoaded&&<div className="uw-document-native-content" hidden={mode!=='office'}><OfficeBoundary key={doc.id}><Suspense fallback={<p className="office-content-status">{uiText('正在加载 Office 编辑器…')}</p>}><OfficeContentEditor doc={doc} locked={historyOpen||!ready||opening||(assistantBusy&&!wordAssistance)||!!busy||unknown||saveUncertain} onDirtyChange={setOfficeDirty} onBusyChange={setOfficeBusy} onSaved={officeSaved} onRegisterSave={registerOfficeSave} onRegisterWordAssistance={registerWordAssistance} onAssist={toggleAssistant} onDone={()=>setMode('pages')}/></Suspense></OfficeBoundary></div>}
      {mode==='pdf'&&!doc.originalKind&&<div className="uw-document-native-content"><PdfContentEditor doc={doc} edits={edits} onAdd={add} onDone={()=>setMode('pages')} locked={editingLocked}/></div>}
      {doc&&!textEditor&&documentActions}
    </>}
    {doc&&(doc.originalKind==='doc'||doc.originalKind==='docx'||doc.originalKind==='xlsx')&&<OfficeAssistant active={!entry.documentTab||entry.documentTab.active} wordEditor={mode==='office'?wordAssistance:null} entryId={entry.id} onOpen={openAssistant} onToggle={toggleAssistant} doc={doc} open={assistantOpen} locked={!ready||opening||!!busy||officeBusy||historyBusy||unknown||saveUncertain} unsaved={dirty||officeDirty||commentDraft!==null||textObject!==null} note={note} onNoteChange={setNote} onBusyChange={setAssistantBusy} onClose={()=>setAssistantOpen(false)}/>}
    {historyOpen&&doc&&<DocumentHistory doc={doc} onMutationState={setHistoryBusy} blocked={dirty||officeDirty||commentDraft!==null||textObject!==null||!!busy||unknown||saveUncertain} onClose={()=>setHistoryOpen(false)} onStatus={value=>setDoc(current=>current?{...current,sourceCommitState:value.sourceCommitState,pendingCommitId:value.pendingCommitId,pendingResult:value.pendingResult}:current)} onRestored={value=>{acceptDocument(value);setTool('view');setMode('pages');setSourceUpdate(null);setNotice('当前文件已更新，历史最多保留 5 版。');}}/>}
    {textObject&&<form className="uw-document-object-text" aria-label={uiText('批注文字')} onSubmit={event=>{event.preventDefault();if(!textObject.text?.trim())return;if(textObject.id)changeObjects([textObject as UwDocumentObject]);else add(textObject);setTextObject(null);}}>
      <label>{uiText('文字内容')}<textarea aria-label={uiText('批注文字内容')} value={textObject.text??''} maxLength={12000} rows={3} onChange={event=>setTextObject({...textObject,text:event.target.value})}/></label>
      <label>{uiText('字号')}<input aria-label={uiText('批注字号')} type="number" min={4} max={144} value={textObject.fontSize??16} onChange={event=>{const value=Number(event.target.value);if(Number.isFinite(value)&&value>=4&&value<=144)setTextObject({...textObject,fontSize:value});}}/></label>
      <button type="submit" disabled={!textObject.text?.trim()}>{uiText('确认文字')}</button><button type="button" onClick={()=>setTextObject(null)}>{uiText('取消文字')}</button>
    </form>}
    {error&&<p className="uw-document-error" role="alert">{uiText(error)}</p>}{notice&&<p className="uw-document-notice" role="status">{uiText(notice)}</p>}
    {confirmClose&&<div className="uw-document-close-confirm" role="alert" aria-busy={closing}><span>{closing?uiText('正在保存，完成后退出…'):uiText('还有未保存的修改。')}</span><button type="button" disabled={closing||!!busy||officeBusy||assistantBusy} onClick={()=>setConfirmClose(false)}>{uiText('继续编辑')}</button><button type="button" disabled={closing||!!busy||officeBusy||assistantBusy} onClick={()=>{if(doc)void discardLocalDraft(doc).catch(()=>{}).then(onClose);else onClose();}}>{uiText('放弃修改并关闭')}</button><button type="button" className="primary" disabled={closing||!ready||opening||!!busy||officeBusy||assistantBusy||historyBusy||historyOpen||unknown||!!saveProblem} onClick={()=>void saveAndClose()}>{closing?uiText('正在保存…'):uiText('保存并退出')}</button></div>}
    {confirmSource&&sourceUpdate&&<div className="uw-document-close-confirm" role="alert"><span>{uiText('当前修改尚未保存。可以先保存到历史，再查看新版。')}</span><button type="button" onClick={()=>setConfirmSource(false)}>{uiText('继续编辑')}</button><button type="button" onClick={()=>loadSource(sourceUpdate)}>{uiText('放弃未保存修改并查看新版')}</button></div>}
  </div></ToolWindowFrame>;
}
