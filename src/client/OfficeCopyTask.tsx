import {uiText} from './language';
import {useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import type {WordAssistanceEditor} from '../shared/word-assistance';
import type {CodexDelivery} from '../shared/codex-sync';
import {OFFICE_WORKSPACE_ID} from '../shared/office-workspace';
import {apiPost,errorText,uploadUwDocument} from './api';
import {readOfficeFile} from './document-reads';
import {documentBase,documentDeliveryState,documentMutationFailure} from './uw-document-client';
import {useToolWindows} from './ToolWindows';
import {computerBasePath} from './computer-scope';
import {openRegisteredDocument} from './application-center/catalog';
type CopyProps={doc:UwDocument;editor:WordAssistanceEditor|null;target:string|((copy:UwDocument)=>Promise<string>);note:string;onNoteChange:(text:string)=>void;locked:boolean;unsaved:boolean;onBusy:(busy:boolean)=>void;onUncertain:(value:boolean)=>void};
export function useOfficeCopyTask({doc,editor,target,note,onNoteChange,locked,unsaved,onBusy,onUncertain}:CopyProps){
 const [busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[copy,setCopy]=useState<UwDocument|null>(null),[notice,setNotice]=useState('');const operation=useRef(false),attempt=useRef<{id:string;target:string;note:string;file?:File;copy?:UwDocument}|null>(null),store=useToolWindows();
 const send=async()=>{if(operation.current||locked||!target||!note.trim())return;operation.current=true;setBusy(true);onBusy(true);setError('');let dispatched=false;
  try{if(attempt.current&&!uncertain&&attempt.current.note!==note.trim())attempt.current=null;const value=attempt.current??{id:crypto.randomUUID(),target:typeof target==='string'?target:'',note:note.trim()};attempt.current=value;
   if(!value.file){if(unsaved&&!editor?.exportFile)throw Error('请先保存当前修改，再生成副本。');const source=editor?.exportFile?await editor.exportFile():new File([await readOfficeFile(doc)],doc.name);const name=doc.name.replace(/(\.[^.]+)$/,'-AI副本-'+value.id.slice(0,6)+'$1');value.file=new File([source],name,{type:source.type});}
   if(!value.copy){dispatched=true;value.copy=await uploadUwDocument(OFFICE_WORKSPACE_ID,value.file);setCopy(value.copy);}
   if(!value.target&&typeof target==='function')value.target=await target(value.copy);
   dispatched=true;const receipt=await apiPost<CodexDelivery>(documentBase(value.copy.threadId,value.copy.id)+'/send',{requestId:value.id,revision:value.copy.revision,targetThreadId:value.target,note:value.note}),state=documentDeliveryState(receipt,value.target,value.id);
   if(state==='pending'){setUncertain(true);onUncertain(true);setNotice('副本已创建，发送结果待核对。');}
   else if(state==='failed'){setUncertain(false);onUncertain(false);attempt.current=null;throw Error(receipt.error||'副本已创建，辅助请求未送达。');}
   else{setUncertain(false);onUncertain(false);attempt.current=null;onNoteChange('');setNotice('已生成副本并发送。AI 结果将保存到此副本。');}
  }catch(reason){const unknown=dispatched&&documentMutationFailure(reason,uncertain)==='uncertain';setUncertain(unknown);onUncertain(unknown);if(!unknown&&!attempt.current?.copy)attempt.current=null;setError(errorText(reason));}finally{operation.current=false;setBusy(false);onBusy(false);}
 };
 const stop=()=>{attempt.current=null;setUncertain(false);onUncertain(false);setNotice('已停止核对；此前副本请求仍可能送达。');};
 const status=<>{copy&&<button type="button" onClick={()=>openRegisteredDocument({store,owner:{threadId:copy.threadId,computerBase:computerBasePath(),sessionTitle:'文档空间'},document:copy})}>{uiText('打开 ')}{copy.name}</button>}{uncertain&&<button type="button" disabled={busy} onClick={stop}>{uiText('停止核对')}</button>}{notice&&<p role="status">{uiText(notice)}</p>}{error&&<p role="alert">{uiText(error)}</p>}</>;
 return {busy,uncertain,send,status};
}
export function OfficeCopyTask(props:CopyProps){
 const {note,onNoteChange,locked,unsaved,editor,target}=props,{busy,uncertain,send,status}=useOfficeCopyTask(props);
 return <section aria-label={uiText('生成 AI 副本')}><p>{uiText('将当前内容另存为独立副本，再交给 AI 处理。')}</p><textarea aria-label={uiText('副本修改要求')} value={note} disabled={busy||uncertain} rows={3} onChange={e=>onNoteChange(e.target.value)}/><button type="button" className="primary" disabled={locked||busy||!target||!note.trim()||unsaved&&!editor?.exportFile} onClick={()=>void send()}>{busy?uiText('正在生成与发送…'):uncertain?uiText('核对同一次副本请求'):uiText('生成副本并发送')}</button>{unsaved&&!editor?.exportFile&&<p>{uiText('请先保存当前文件。')}</p>}{status}</section>;
}
