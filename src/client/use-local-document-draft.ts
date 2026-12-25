import {useEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import {currentWriterDraft,adoptLocalDraft,discardLocalDraft,draftEpoch,draftScope,readLocalDraft,storeLocalDraft,type DraftPayload,type LocalDraft} from './local-document-drafts';
// A restarted editor has a new writer. Reuse the previous writer's record only
// while the exact restored payload remains durable and the editor is untouched.
function samePayload(a:DraftPayload,b:DraftPayload){
 if(a.kind==='text')return b.kind==='text'&&a.text===b.text;
 if(a.kind==='office')return b.kind==='office'&&JSON.stringify(a.changes)===JSON.stringify(b.changes);
 if(b.kind!=='word'||a.bytes.byteLength!==b.bytes.byteLength)return false;
 for(let i=0;i<a.bytes.length;i++)if(a.bytes[i]!==b.bytes[i])return false;
 return true;
}
export function useLocalDocumentDraft(doc:UwDocument){
 const resumed=useRef<{record:LocalDraft;epoch:number;version:number}|null>(null);
 const [recovery,setRecovery]=useState<LocalDraft|null>(null),[status,setStatus]=useState(''),[error,setError]=useState('');const committed=useRef(-1),mounted=useRef(true),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),generation=useRef(0),pending=useRef<Promise<void>|null>(null),current=useRef(doc);current.current=doc;
 useEffect(()=>{mounted.current=true;let stopped=false;void readLocalDraft(doc).then(value=>{if(!stopped)setRecovery(value);}).catch(()=>{});return()=>{stopped=true;mounted.current=false;resumed.current=null;clearTimeout(timer.current);generation.current++;};},[doc.id,doc.threadId]);
 const persist=async(payload:DraftPayload)=>{const epoch=draftEpoch(doc),scope=draftScope();try{await storeLocalDraft(doc,payload,epoch,scope);if(mounted.current){setStatus('本机草稿已保存');setError('');}}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'本机草稿未保存，请保存原文件。');}};
 const schedule=(capture:()=>DraftPayload|Promise<DraftPayload>)=>{resumed.current=null;clearTimeout(timer.current);const version=++generation.current,epoch=draftEpoch(doc),scope=draftScope(),base=doc;setStatus('正在保存本机草稿…');timer.current=setTimeout(()=>{const task=(async()=>{try{await pending.current;const payload=await capture();if(!mounted.current||version!==generation.current||current.current.revision!==base.revision)return;await storeLocalDraft(base,payload,epoch,scope);if(mounted.current&&version===generation.current&&scope===draftScope()&&epoch===draftEpoch(doc)){committed.current=version;setStatus('本机草稿已保存');setError('');}}catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'本机草稿未保存，请保存原文件。');}})();pending.current=task;void task.finally(()=>{if(pending.current===task)pending.current=null;});},700);};
 const clear=async()=>{resumed.current=null;generation.current++;clearTimeout(timer.current);await discardLocalDraft(doc);if(mounted.current){setRecovery(null);setStatus('');setError('');}};
 const adopt=(mode?:'update')=>{
  generation.current++;clearTimeout(timer.current);resumed.current=null;
  if(!recovery)return;
  adoptLocalDraft(doc,recovery.key);
  if(mode==='update'&&!pending.current&&recovery.scope===draftScope()&&recovery.document.revision===doc.revision){
   resumed.current={version:generation.current,epoch:draftEpoch(doc),record:recovery};
  }
  setRecovery(null);setStatus('已恢复本机草稿，尚未保存到文件');
 };
 const checkpoint=async()=>{
  const version=generation.current,source=resumed.current,scope=draftScope(),epoch=draftEpoch(doc);
  if(error||pending.current)return null;
  let record:LocalDraft|null;
  if(source){
   const saved=source.record;
   if(source.version!==version||source.epoch!==epoch||saved.scope!==scope||
    saved.document.id!==doc.id||saved.document.threadId!==doc.threadId||saved.document.revision!==doc.revision)return null;
   record=await readLocalDraft(doc);
   if(!record||record.key!==saved.key||record.writer!==saved.writer||record.scope!==scope||
    record.document.revision!==doc.revision||record.document.id!==doc.id||record.document.threadId!==doc.threadId||
    record.updatedAt!==saved.updatedAt||record.size!==saved.size||!samePayload(record.payload,saved.payload))return null;
  }else{
   if(version!==committed.current)return null;
   record=await currentWriterDraft(doc);
  }
  return mounted.current&&version===generation.current&&current.current.revision===doc.revision&&
   scope===draftScope()&&epoch===draftEpoch(doc)?record:null;
 };
 return {checkpoint,recovery,status,error,persist,schedule,clear,adopt,dismiss:async()=>{try{if(recovery)await discardLocalDraft(doc,recovery.key);setRecovery(null);}catch(reason){setError(reason instanceof Error?reason.message:'草稿清理失败，请重试。');}}};
}
