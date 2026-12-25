import {uiText} from './language';
import type {useOfficeCopyTask} from './OfficeCopyTask';
import {wordInstructionMode} from './word-instruction';
import {useEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import {wordAssistanceRequestSchema,wordAssistanceResultSchema,type WordAssistanceEditor,type WordAssistanceRequest,type WordAssistanceResult,type WordSuggestion} from '../shared/word-assistance';
import type {CodexDelivery} from '../shared/codex-sync';
import {ApiResponseError,apiGet,apiPost,errorText} from './api';
import {documentBase,documentDeliveryState,documentMutationFailure} from './uw-document-client';

const problem=(reason:unknown)=>reason instanceof ApiResponseError&&reason.status===404?'当前主机尚不支持边写边改，请更新主机后重试。':errorText(reason);
type Decision={status:'applied'|'failed'|'ignored';message:string};
export function WordAssistanceControls({doc,editor,target,note,onNoteChange,locked,active,onStateChange,mode='edit',compact=false,copy}:{doc:UwDocument;editor:WordAssistanceEditor|null;target:string|(()=>Promise<string>);compact?:boolean;copy?:ReturnType<typeof useOfficeCopyTask>;note:string;onNoteChange:(value:string)=>void;locked:boolean;active:boolean;onStateChange:(busy:boolean,uncertain:boolean)=>void;mode?:'edit'|'analyze'}){
 const [requestId,setRequestId]=useState<string|null|undefined>(),[result,setResult]=useState<WordAssistanceResult|null>(null),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[actionNotice,setActionNotice]=useState(''),[refresh,setRefresh]=useState(0),[decisions,setDecisions]=useState<Record<string,Decision>>({}),[applying,setApplying]=useState(''),[finished,setFinished]=useState(0),[automaticRequest,setAutomaticRequest]=useState<string|null>(null);
 const attempt=useRef<WordAssistanceRequest|null>(null),operation=useRef(false),lastSubmission=useRef<string|null>(null),applyingNow=useRef(false),mounted=useRef(true),automatic=useRef<string|null>(null),handled=useRef(new Set<string>()),currentResult=useRef(result),callbacks=useRef({onStateChange,onNoteChange,editor,locked});callbacks.current={onStateChange,onNoteChange,editor,locked};currentResult.current=result;
 const application=doc.originalKind==='xlsx'?'Excel':'Word';
 const path=documentBase(doc.threadId,doc.id)+'/word-assistance';
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;automatic.current=null;callbacks.current.onStateChange(false,false);};},[]);
 useEffect(()=>{
  // Continue a request explicitly sent here when the assistant is collapsed.
  // Historical requests discovered on mount are never automatically replayed.
  if(requestId===null||!active&&automaticRequest!==requestId)return;
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const poll=async()=>{
   try{
    const value=wordAssistanceResultSchema.parse(await apiGet<WordAssistanceResult>(path+(requestId?'?requestId='+requestId:''),controller.signal));
    if(controller.signal.aborted)return;
    if(!value||!Array.isArray(value.suggestions)||requestId&&value.requestId!==requestId)throw Error('修改建议的请求编号不匹配。');
    setResult(value);setError('');
    if(requestId===undefined){setRequestId(value.requestId??null);return;}
    if(value.status==='waiting')timer=setTimeout(poll,3000);
    else if(value.status==='unknown')timer=setTimeout(poll,15000);
   }catch(reason){if(!controller.signal.aborted){setError(problem(reason));if(requestId)timer=setTimeout(poll,6000);}}
  };
  void poll();return()=>{controller.abort();clearTimeout(timer);};
 },[active,path,requestId,refresh,automaticRequest]);
 const instructionMode=compact?wordInstructionMode(note):mode;
 const send=async()=>{
  if(operation.current||applyingNow.current||locked||!callbacks.current.editor||!target||!note.trim()&&!attempt.current)return;
  if(copy&&(copy.uncertain||(!attempt.current&&instructionMode==='copy'))){await copy.send();return;}
  operation.current=true;setBusy(true);callbacks.current.onStateChange(true,uncertain);setError('');setActionNotice('');
  try{
   const currentEditor=callbacks.current.editor;
   const body=attempt.current??wordAssistanceRequestSchema.parse({requestId:crypto.randomUUID(),revision:doc.revision,...await currentEditor.snapshot(),targetThreadId:typeof target==='string'?target:await target(),note:note.trim(),...(instructionMode==='analyze'?{mode:'analyze'}:{})});
   if(!mounted.current)return;
   attempt.current=body;if(lastSubmission.current!==body.requestId){lastSubmission.current=body.requestId;handled.current.clear();setDecisions({});setResult(null);}automatic.current=body.requestId;setAutomaticRequest(body.requestId);
   const receipt=await apiPost<CodexDelivery>(path,body),state=documentDeliveryState(receipt,body.targetThreadId,body.requestId);
   if(!mounted.current)return;
   if(state==='pending'){setUncertain(true);callbacks.current.onStateChange(false,true);setError('发送结果待核对，请使用同一次请求。你可以继续编辑。');}
   else if(state==='failed'){attempt.current=null;automatic.current=null;setAutomaticRequest(null);setUncertain(false);callbacks.current.onStateChange(false,false);setError(receipt.error||'AI 请求未送达，要求已保留。');}
   else{attempt.current=null;setUncertain(false);callbacks.current.onStateChange(false,false);if(currentResult.current?.requestId!==body.requestId)setResult(null);setRequestId(body.requestId);callbacks.current.onNoteChange('');}
  }catch(reason){if(mounted.current){const unknown=attempt.current!==null&&documentMutationFailure(reason,uncertain)==='uncertain';setUncertain(unknown);callbacks.current.onStateChange(false,unknown);if(!unknown){attempt.current=null;automatic.current=null;setAutomaticRequest(null);}setError(problem(reason)+' 正文与要求均保留。');}}
  finally{operation.current=false;if(mounted.current)setBusy(false);}
 };
 const apply=async(suggestion:WordSuggestion,originRequest:string)=>{
  const currentEditor=callbacks.current.editor;
  if(applyingNow.current||operation.current||callbacks.current.locked||!currentEditor)return;
  applyingNow.current=true;handled.current.add(originRequest+':'+suggestion.id);setApplying(suggestion.id);
  try{
   await currentEditor.apply(suggestion);
   if(mounted.current&&currentResult.current?.requestId===originRequest)setDecisions(value=>({...value,[suggestion.id]:{status:'applied',message:`已修改，可在 ${application} 中撤销`}}));
  }catch(reason){if(mounted.current&&currentResult.current?.requestId===originRequest){const message=errorText(reason);setDecisions(value=>({...value,[suggestion.id]:{status:'failed',message}}));}}
  finally{applyingNow.current=false;if(mounted.current){setApplying('');setFinished(value=>value+1);}}
 };
 useEffect(()=>{
  if(busy||locked||!editor||applyingNow.current||!result?.requestId||result.status!=='ready'||automatic.current!==result.requestId)return;
  const next=result.suggestions.find(s=>!('type' in s&&(s.type==='unsupported'||s.type==='analysis'))&&!handled.current.has(result.requestId+':'+s.id));
  if(next)void apply(next,result.requestId);
 },[result,editor,locked,busy,finished,automaticRequest]);
 const stop=()=>{automatic.current=null;setAutomaticRequest(null);};
 const sending=busy||copy?.busy,checking=uncertain||copy?.uncertain;
 const disabled=locked||sending||!!applying||!editor||!target||!note.trim()&&!attempt.current;
 const sendLabel=sending?'正在发送快照…':checking?'核对同一次修改请求':'发送修改建议';
 return <section className="word-assistance" aria-label={application+uiText(' 修改建议')}>
  {compact?<form className="word-instruction" onSubmit={e=>{e.preventDefault();if(!disabled)void send();}}>
   <input type="text" aria-label={uiText('修改要求')} placeholder={uiText('例如：把这段话写得更简洁')} enterKeyHint="send" maxLength={12000} value={note} disabled={sending||checking} onChange={e=>onNoteChange(e.target.value)}/>
   <button type="submit" className="primary" aria-label={sendLabel} disabled={disabled}>{sending?uiText('发送中…'):checking?uiText('核对'):uiText('发送')}</button>
  </form>:<><p>{mode==='analyze'?uiText('只分析当前内容，不修改草稿。'):uiText('AI 修改会直接生效到当前草稿，无需预览或确认。你可以继续编辑、在 {0} 中撤销，最后保存 {1}。', application, application)}</p>
  <textarea aria-label={uiText('修改要求')} rows={3} placeholder={application==='Excel'?uiText('例如：把选定单元格标红，或填入合计公式。'):uiText('例如：全文字体改成红色、调整行距、插入表格或润色措辞。')} value={note} disabled={busy||uncertain} onChange={event=>onNoteChange(event.target.value)}/>
  <button type="button" className="primary" disabled={disabled} onClick={()=>void send()}>{sendLabel}</button></>}
  {copy?.status}
  {!editor&&<p>{compact?uiText('排版编辑器就绪后即可发送。'):uiText('请打开 {0} 编辑器后使用边写边改。', application)}</p>}
  {uncertain&&<p>{uiText('此前请求仍可能送达。')}<button type="button" disabled={busy} onClick={()=>{const id=attempt.current?.requestId;attempt.current=null;setUncertain(false);callbacks.current.onStateChange(false,false);if(id)setRequestId(id);}}>{uiText('只检查建议结果')}</button></p>}
  {error&&<p role="alert">{uiText(error)}</p>}{actionNotice&&<p role="status">{uiText(actionNotice)}</p>}
  {result?.status==='waiting'&&<p role="status">{(compact?wordInstructionMode(result.note??''):mode)==='analyze'?uiText('正在等待 AI 分析，你可以继续编辑。'):uiText('正在等待 AI 修改，你可以继续编辑；收到结果后直接应用到当前草稿。')}</p>}
  {automaticRequest&&(result?.status==='waiting'||!!applying)&&<button type="button" onClick={stop}>{uiText('停止自动修改')}</button>}
  {result?.note&&<p>{uiText('本次要求：')}{result.note}</p>}
  {editor?.undoLast&&Object.values(decisions).some(d=>d.status==='applied')&&<button type="button" disabled={!!applying||busy||locked} onClick={()=>void editor.undoLast!().then(()=>{setError('');setActionNotice('已撤销最近一次 AI 修改');}).catch(reason=>{setActionNotice('');setError(errorText(reason));})}>{uiText('撤销最近一次 AI 修改')}</button>}
  {requestId&&<button type="button" disabled={busy||!!applying} onClick={()=>setRefresh(value=>value+1)}>{uiText('检查修改建议')}</button>}
  {result?.summary&&<p role={result.status==='failed'?'alert':'status'}>{result.summary}</p>}
  {result?.status==='ready'&&!result.suggestions.length&&!result.summary&&<p role="status">{uiText('此前请求仅支持文字建议，未返回文字修改。字体、颜色、表格或排版修改，请重新发送要求。')}</p>}
  {!!result?.suggestions.length&&<ol>{result.suggestions.map(suggestion=>{
   const analysis='type' in suggestion&&suggestion.type==='analysis',unsupported='type' in suggestion&&suggestion.type==='unsupported',readonly=unsupported||analysis,decision=decisions[suggestion.id],automaticPending=automaticRequest===result.requestId&&!handled.current.has(result.requestId+':'+suggestion.id);
   return <li key={suggestion.id}>
    <strong>{'title' in suggestion?suggestion.title:uiText('文字修改')}</strong>
    {analysis?<p>{'text' in suggestion?suggestion.text:''}</p>:'before' in suggestion?<details><summary>{uiText('文字修改记录')}</summary><small>{uiText('修改前')}</small><p>{suggestion.before}</p><small>{uiText('修改后')}</small><p>{suggestion.after}</p></details>:unsupported?<p role="status">{'reason' in suggestion?suggestion.reason:''}</p>:<p>{'description' in suggestion?suggestion.description:''}</p>}
    {decision&&<p role={decision.status==='failed'?'alert':'status'}>{decision.message}</p>}
    {!decision&&automaticPending&&!readonly&&<p role="status">{applying===suggestion.id?uiText('正在修改…'):uiText('等待自动修改…')}</p>}
    {(!decision||decision.status==='failed')&&<div className="word-assistance-actions">
     {!readonly&&!automaticPending&&<button type="button" disabled={!!applying||busy||locked||!editor} onClick={()=>{if(result.requestId)void apply(suggestion,result.requestId);}}>{applying===suggestion.id?uiText('正在修改…'):decision?uiText('重试修改'):uiText('应用修改')}</button>}
     <button type="button" disabled={!!applying} onClick={()=>{if(result.requestId)handled.current.add(result.requestId+':'+suggestion.id);setDecisions(value=>({...value,[suggestion.id]:{status:'ignored',message:readonly?'已知悉':'已忽略'}}));}}>{readonly?uiText('知道了'):uiText('忽略建议')}</button>
    </div>}
   </li>;
  })}</ol>}
 </section>;
}
