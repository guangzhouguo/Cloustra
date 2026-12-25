import {interfaceLanguage, uiText} from './language';
import {useLayoutEffect} from 'react';
import {createPortal} from 'react-dom';
import {useToolWindowEnvironment} from './tool-window-environment';
import {useEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import type {UwDocumentHistory} from '../shared/document-history';
import {apiGet,apiPost,ApiResponseError,errorText} from './api';
import {documentAssetUrl,documentBase,documentMutationFailure,validateDocument} from './uw-document-client';
import {acceptHistoryMutation,readDocumentHistory,readHistoryVersion,restoreDocumentVersion} from './document-history-client';
import {magicDocumentKind} from './magic-space-client';
import {RemoteDownload} from './RemoteDownload';
import {UwDocumentPages} from './UwDocumentPages';
import './document-history.css';
const causes={original:'原始导入',manual:'手动保存',codex:'Codex 修改',external:'来源更新',restore:'恢复版本'};
const problem=(error:unknown)=>error instanceof ApiResponseError&&error.status===410?'此版本已淘汰':errorText(error);
export function DocumentHistory({doc,blocked=false,onRestored,onStatus,onClose,onMutationState}:{doc:UwDocument;blocked?:boolean;onRestored:(doc:UwDocument)=>void;onStatus?:(doc:UwDocument)=>void;onClose:()=>void;onMutationState?:(locked:boolean)=>void}){
 const {overlayRoot}=useToolWindowEnvironment();
 const [history,setHistory]=useState<UwDocumentHistory|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[preview,setPreview]=useState<UwDocument|null>(null),[reload,setReload]=useState(0),[uncertain,setUncertain]=useState(false),[reviewedCandidate,setReviewedCandidate]=useState<{requestId:string;documentId:string}|null>(null);
 const attempt=useRef<{kind:'restore'|'apply';target:string;requestId:string;history:UwDocumentHistory;resultRequestId?:string}|null>(null);
 useEffect(()=>{let active=true;void readDocumentHistory(doc).then(value=>{if(active)setHistory(value);}).catch(e=>{if(active)setError(problem(e));});return()=>{active=false;};},[doc.threadId,doc.id,doc.historyVersionId,reload]);
 useLayoutEffect(()=>{onMutationState?.(busy||uncertain);},[onMutationState,busy,uncertain]);
 useLayoutEffect(()=>()=>onMutationState?.(false),[onMutationState]);
 const view=async(versionId:string)=>{setBusy(true);setError('');try{setPreview(await readHistoryVersion(doc,versionId));}catch(e){setError(problem(e));setReload(n=>n+1);}finally{setBusy(false);}};
 const mutate=async(kind:'restore'|'apply',target:string)=>{
  if(!history||blocked||busy)return;setBusy(true);setError('');
  const previous=attempt.current;if(previous&&(previous.kind!==kind||previous.target!==target)){setError('请先核对上次操作。');setBusy(false);return;}
  const request=previous??{kind,target,requestId:crypto.randomUUID(),history,...(kind==='apply'?{resultRequestId:reviewedCandidate?.requestId}:{})};attempt.current=request;
  try{
   const next=kind==='restore'?await restoreDocumentVersion(doc,request.history,target,request.requestId):await acceptHistoryMutation(validateDocument(await apiPost<UwDocument>(`${documentBase(doc.threadId,doc.id)}/history/apply-result`,{requestId:request.requestId,resultRequestId:request.resultRequestId,expectedVersionId:request.history.currentVersionId,expectedCandidateId:target}),doc.threadId));
   attempt.current=null;setUncertain(false);onRestored(next);setReload(n=>n+1);
  }catch(e){const unknown=documentMutationFailure(e,uncertain)==='uncertain';setUncertain(unknown);if(!unknown){attempt.current=null;setReload(n=>n+1);}setError(`${problem(e)}${unknown?' 操作结果待核对，请点击同一按钮核对。':''}`);}finally{setBusy(false);}
 };
 const discard=async()=>{
  if(!doc.pendingCommitId||busy)return;setBusy(true);setError('');try{await apiPost(`${documentBase(doc.threadId,doc.id)}/history/discard`,{transactionId:doc.pendingCommitId});const status=validateDocument(await apiGet<UwDocument>(documentBase(doc.threadId,doc.id)),doc.threadId);if(blocked)onStatus?.(status);else onRestored(status);setReload(n=>n+1);}catch(e){setError(problem(e));}finally{setBusy(false);}
 };
 return createPortal(<div role="dialog" aria-modal="false" data-tool-window-local-dialog className="document-history-dialog" aria-label={uiText('版本历史')} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();if(!busy&&!uncertain)onClose();}}}>
  <header><strong>{uiText('版本历史')}</strong><button type="button" disabled={busy||uncertain} onClick={onClose} aria-label={uiText('关闭版本历史')}>{uiText('关闭')}</button></header>
  <p>{uiText('滚动保留最近 5 版，包含当前版。恢复会生成一个新版本。')}{doc.historyCapability?.writeSource?uiText('恢复会更新主机上的原文件。'):uiText('恢复只更新 Magic Space。')}</p>
  {blocked&&<p role="status">{uiText('请先处理当前未保存的修改，再恢复或应用结果。')}</p>}
  {doc.sourceCommitState&&doc.sourceCommitState!=='saved'&&<aside><p>{doc.sourceCommitState==='conflict'?uiText('原文件在保存过程中发生变化，待处理保存未覆盖它。'):uiText('正在核对上次保存。')}</p>{doc.sourceCommitState==='conflict'&&<button type="button" disabled={busy||uncertain||blocked&&!onStatus} onClick={()=>void discard()}>{uiText('放弃待处理保存')}</button>}</aside>}
  {doc.pendingResult&&<aside><p>{uiText(doc.pendingResult.message)}</p><button type="button" disabled={busy} onClick={()=>{setBusy(true);void apiGet<UwDocument>(documentBase(doc.threadId,doc.pendingResult!.documentId)).then(value=>{setPreview(validateDocument(value,doc.threadId,doc.pendingResult!.documentId));setReviewedCandidate(doc.pendingResult!);}).catch(e=>setError(problem(e))).finally(()=>setBusy(false));}}>{uiText('预览 Codex 结果')}</button><button type="button" disabled={blocked||busy||!history||!reviewedCandidate} onClick={()=>void mutate('apply',reviewedCandidate!.documentId)}>{uncertain&&attempt.current?.kind==='apply'?uiText('核对应用结果'):uiText('应用 Codex 结果')}</button></aside>}
  {error&&<p role="alert">{uiText(error)}</p>}
  <ol aria-label={uiText('文件版本历史')}>{history?.versions.map(v=><li key={v.versionId} data-version-sequence={v.sequence}><div><strong>{uiText('版本 ')}{v.sequence}</strong>{v.versionId===history.currentVersionId&&<span>{uiText(' · 当前')}</span>}<small>{causes[v.cause]} · {new Date(v.createdAt).toLocaleString(interfaceLanguage())}</small></div><div className="document-history-actions"><button type="button" disabled={busy} onClick={()=>void view(v.versionId)}>{uiText('预览')}</button><RemoteDownload path={`${documentBase(doc.threadId,v.documentId)}/download?revision=${v.revision}`} download={doc.originalKind||doc.notabilityFormat?v.name.replace(/\.[^.]+$/,'.pdf'):v.name}>{uiText('下载')}</RemoteDownload>{doc.originalKind&&<RemoteDownload path={`${documentBase(doc.threadId,v.documentId)}/native/download?revision=${v.revision}`} download>{uiText('下载 ')}{magicDocumentKind(doc)}</RemoteDownload>}{v.versionId!==history.currentVersionId&&<button type="button" disabled={blocked||busy||uncertain&&attempt.current?.target!==v.versionId} onClick={()=>void mutate('restore',v.versionId)}>{uncertain&&attempt.current?.target===v.versionId?uiText('核对恢复结果'):uiText('恢复此版本')}</button>}</div></li>)}</ol>
  {!history&&!error&&<p role="status">{uiText('正在读取版本…')}</p>}
  {preview&&<DocumentVersionPreview doc={preview} onClose={()=>setPreview(null)}/>}
 </div>,overlayRoot);
}
function DocumentVersionPreview({doc,onClose}:{doc:UwDocument;onClose:()=>void}){
 const {overlayRoot}=useToolWindowEnvironment();
 const [zoom,setZoom]=useState(100);
 return createPortal(<div role="dialog" aria-modal="false" data-tool-window-local-dialog className="document-history-dialog document-history-preview" aria-label={uiText('只读版本预览')} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();onClose();}}}><header><strong>{doc.name}{uiText(' · 只读')}</strong><button type="button" aria-label={uiText('关闭版本预览')} onClick={onClose}>{uiText('关闭')}</button></header>{doc.kind==='file'?<p>{uiText('此文件请下载查看。')}</p>:<UwDocumentPages doc={doc} objects={doc.ink?.objects??[]} tool="view" color="#000000" zoom={zoom} onZoomChange={setZoom} marks={doc.marks} comments={doc.comments} locked jump={null} edits={doc.ink?.objects??[]} onAdd={()=>{}}/>}{documentAssetUrl(doc.downloadUrl,doc)&&<RemoteDownload path={doc.downloadUrl} download>{uiText('下载此版本')}</RemoteDownload>}</div>,overlayRoot);
}
