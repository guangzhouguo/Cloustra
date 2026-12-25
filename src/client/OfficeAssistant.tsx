import {uiText} from './language';
import {resolveWordTarget} from './word-assistant-target';
import {useHostReadiness} from './host-readiness';
import {OfficeCopyTask,useOfficeCopyTask} from './OfficeCopyTask';
import {computerStorageKey} from './computer-scope';
import type {WordAssistanceEditor} from '../shared/word-assistance';
import {WordAssistanceControls} from './WordAssistanceControls';
import {useEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import type {CodexDelivery} from '../shared/codex-sync';
import {isOfficeWorkspace} from '../shared/office-workspace';
import {apiPost,errorText} from './api';
import {useSharedWorkspaceDirectory} from './workspace-directory-client';
import {documentBase,documentDeliveryState,documentMutationFailure} from './uw-document-client';
import './office-assistant.css';
import {useWorkbenchAssistance} from './workbench-actions';

type Attempt={path:string;target:string;body:{requestId:string;revision:number;targetThreadId:string;note:string}};
export function OfficeAssistant({doc,open,locked,unsaved,note,onNoteChange,onBusyChange,onClose,entryId,onOpen,onToggle,wordEditor,active=true}:{doc:UwDocument;open:boolean;locked:boolean;unsaved:boolean;note:string;onNoteChange:(value:string)=>void;onBusyChange:(value:boolean)=>void;onClose:()=>void;entryId?:string;onOpen?:()=>void;onToggle?:()=>void;wordEditor?:WordAssistanceEditor|null;active?:boolean}){
 const word=doc.originalKind==='docx'||doc.originalKind==='doc';
 const host=useHostReadiness(),extended=host.report?.features?.some(f=>f.id==='office-collaboration-v3')??false;
 const directory=useSharedWorkspaceDirectory(open&&active&&!word);
 const sessions=directory.directory?.sessions.filter(session=>!session.archived&&session.agent==='codex'&&!!session.nativeThreadId)??[];
 const reading=directory.loading;
 const [target,setTarget]=useState(()=>{if(word)return '';try{return localStorage.getItem(computerStorageKey('office:assistant-target'))||(isOfficeWorkspace(doc.threadId)?'':doc.threadId);}catch{return isOfficeWorkspace(doc.threadId)?'':doc.threadId;}}),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [intent,setIntent]=useState<'edit'|'analyze'|'copy'>('edit');
 const [wordMode,setWordMode]=useState(false),[wordBusy,setWordBusy]=useState(false),[wordUncertain,setWordUncertain]=useState(false);
 const wordState=useRef({busy:false,uncertain:false});
 const updateWordState=(b:boolean,u:boolean)=>{wordState.current={busy:b,uncertain:u};setWordBusy(b);setWordUncertain(u);onBusyChange(b);};
 const copy=useOfficeCopyTask({doc,editor:wordEditor??null,target:resolveWordTarget,note,onNoteChange,locked,unsaved,onBusy:value=>{setBusy(value);onBusyChange(value);},onUncertain:setUncertain});
 const attempt=useRef<Attempt|null>(null),operation=useRef(false),mounted=useRef(true),callbacks=useRef({onBusyChange,onNoteChange});callbacks.current={onBusyChange,onNoteChange};
 useWorkbenchAssistance(entryId??'',!!entryId,(text,toggle)=>{if(text.trim()&&(busy||uncertain||wordState.current.busy||wordState.current.uncertain))return false;if(text.trim())callbacks.current.onNoteChange(text);if(toggle)onToggle?.();else onOpen?.();return true;});
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  if(!open||word||!directory.directory||busy||uncertain||wordBusy||wordUncertain)return;
  const available=directory.directory.sessions;
  setTarget(current=>available.some(s=>!s.archived&&s.agent==='codex'&&s.nativeThreadId===current)?current:'');
 },[open,word,directory.directory,busy,uncertain,wordBusy,wordUncertain]);
 const send=async()=>{
  if(operation.current||locked||unsaved||!note.trim()||(!word&&!target))return;
  operation.current=true;setBusy(true);callbacks.current.onBusyChange(true);setError('');
  try{
   const resolved=attempt.current?.target??(word?await resolveWordTarget(doc):target);if(!mounted.current)return;
   const request=attempt.current??{path:`${documentBase(doc.threadId,doc.id)}/send`,target:resolved,body:{requestId:crypto.randomUUID(),revision:doc.revision,targetThreadId:resolved,note:note.trim()}};
  attempt.current=request;
   const result=await apiPost<CodexDelivery>(request.path,request.body),state=documentDeliveryState(result,request.target,request.body.requestId);
   if(!mounted.current)return;
   if(state==='pending'){setUncertain(true);setNotice('请求正在核对，请保留同一次发送。');}
   else if(state==='failed'){attempt.current=null;setUncertain(false);setError(result.error||'辅助请求未送达，要求已保留，可重试。');}
   else{attempt.current=null;setUncertain(false);callbacks.current.onNoteChange('');setNotice(word?'已发送到此文件的 Word 文档助手。':'文件与要求已发送到所选会话，文件保存位置保持不变。');}
  }catch(error){if(mounted.current){const unknown=!!attempt.current&&documentMutationFailure(error,uncertain)==='uncertain';setUncertain(unknown);if(!unknown)attempt.current=null;setError(`${errorText(error)} 辅助要求仍保留。`);}}
  finally{operation.current=false;if(mounted.current){setBusy(false);callbacks.current.onBusyChange(false);}}
 };
 if(word)return <aside hidden={!open} className="office-assistant word-assistant" aria-label={uiText('会话辅助')}>
  <header><strong>{uiText('Word 助手')}</strong><button type="button" onClick={onClose}>{uiText('收起')}</button></header>
  {doc.originalKind==='docx'?<WordAssistanceControls compact copy={copy} key={doc.threadId+':'+doc.id} doc={doc} editor={wordEditor??null} target={()=>resolveWordTarget(doc)} note={note} onNoteChange={onNoteChange} locked={locked} active={active&&open&&!!wordEditor} onStateChange={updateWordState}/>:<>
   <form className="word-instruction" onSubmit={e=>{e.preventDefault();void send();}}>
    <input aria-label={uiText('辅助要求')} placeholder={uiText('希望如何处理这份文件？')} value={note} maxLength={12000} disabled={busy||uncertain} onChange={e=>onNoteChange(e.target.value)}/>
    <button type="submit" className="primary" disabled={locked||busy||unsaved||!note.trim()}>{busy?uiText('发送中…'):uncertain?uiText('核对'):uiText('发送')}</button>
   </form>{error&&<p role="alert">{uiText(error)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  </>}
 </aside>;
 return <aside hidden={!open} className="office-assistant" aria-label={uiText('会话辅助')}>
  <header><strong>{uiText('AI 协作')}</strong><button type="button" onClick={onClose}>{uiText('收起')}</button></header>
  <p>{uiText('范围：')}{doc.name}{uiText(' · 已保存版本 ')}{doc.revision}</p>
  {(doc.originalKind==='xlsx')&&<div className="office-assistant-modes"><button type="button" aria-pressed={!wordMode} disabled={busy||uncertain||wordBusy||wordUncertain} onClick={()=>setWordMode(false)}>{uiText('文件辅助')}</button><button type="button" aria-pressed={wordMode} disabled={busy||uncertain||wordBusy||wordUncertain||!wordEditor||doc.originalKind==='xlsx'&&!extended} onClick={()=>setWordMode(true)}>{uiText('边写边改')}</button></div>}
  {!extended&&(wordMode||doc.originalKind==='xlsx')&&<p role="status">{uiText('当前主机需要更新才能使用 Excel 边写边改、分析解释和生成副本。')}</p>}
  <div className="office-assistant-target"><label>{uiText('辅助会话')}<select aria-label={uiText('辅助会话')} value={target} disabled={busy||uncertain||wordBusy||wordUncertain||reading} onChange={event=>{setTarget(event.target.value);try{localStorage.setItem(computerStorageKey('office:assistant-target'),event.target.value);}catch{}setError('');setNotice('');}}><option value="">{uiText('请选择会话')}</option>{sessions.map(session=><option key={session.id} value={session.nativeThreadId!}>{session.title||uiText('未命名会话')}</option>)}</select></label><button type="button" disabled={busy||uncertain||wordBusy||wordUncertain||reading} onClick={()=>directory.reader.refresh()}>{uiText('刷新会话')}</button></div>
  {!!directory.error&&<p role="alert">{errorText(directory.error)}</p>}
  {reading&&<p role="status">{uiText('正在读取可用会话…')}</p>}{!reading&&!sessions.length&&<p>{uiText('暂无可用辅助会话，可以继续独立编辑文件。')}</p>}
  {wordMode&&<label>{uiText('处理方式（用于下次发送）')}<select aria-label={uiText('AI 处理方式')} value={intent} disabled={busy||uncertain||wordBusy||wordUncertain} onChange={e=>setIntent(e.target.value as typeof intent)}><option value="edit">{uiText('修改当前内容')}</option><option value="analyze" disabled={!extended}>{uiText('分析解释')}</option><option value="copy" disabled={!extended}>{uiText('生成副本')}</option></select></label>}
  <div hidden={!wordMode||intent==='copy'}>{(doc.originalKind==='xlsx')&&<WordAssistanceControls mode={intent==='analyze'?'analyze':'edit'} key={doc.threadId+':'+doc.id} doc={doc} editor={wordEditor??null} target={target} note={note} onNoteChange={onNoteChange} locked={locked} active={active&&open&&wordMode&&intent!=='copy'} onStateChange={updateWordState}/>}</div>
  {wordMode&&intent==='copy'&&<OfficeCopyTask doc={doc} editor={wordEditor??null} target={target} note={note} onNoteChange={onNoteChange} locked={locked} unsaved={unsaved} onUncertain={setUncertain} onBusy={value=>{setBusy(value);onBusyChange(value);}}/>}
  <div hidden={wordMode}>
  <div className="office-assistant-send"><textarea aria-label={uiText('辅助要求')} rows={2} placeholder={uiText('说明希望会话如何帮助修改或分析这个文件…')} value={note} disabled={busy||uncertain} onChange={event=>{onNoteChange(event.target.value);setNotice('');}}/><button type="button" className="primary" disabled={locked||busy||unsaved||!note.trim()||!sessions.some(session=>session.nativeThreadId===target)} onClick={()=>void send()}>{busy?uiText('正在发送…'):uncertain?uiText('核对同一次发送'):uiText('发送辅助请求')}</button></div>
  {unsaved&&<p>{uiText('请先保存文件修改，再发送辅助请求。')}</p>}{error&&<p role="alert">{uiText(error)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  {uncertain&&<p>{uiText('此前请求仍可能送达。')}<button type="button" disabled={busy} onClick={()=>{attempt.current=null;setUncertain(false);setNotice('已停止核对；此前请求仍可能送达。');}}>{uiText('停止核对')}</button></p>}
  </div>
 </aside>;
}
