import {useUpdateDraft} from './update-documents';
import {useLocalDocumentDraft} from './use-local-document-draft';
import {officeSaveSchema} from '../shared/remote/documents';
import {useEffect,useRef,useState} from 'react';
import type {UwDocument,UwOfficeContent} from '../shared/uw-documents';
import type {OfficeEditorProps} from './OfficeWorkspace';
import {apiPost,errorText} from './api';
import {readOfficeContent} from './document-reads';
import {OfficeContentDraft,validateOfficeContent} from './office-content-client';
import {useOfficeSave} from './office-save';
import {documentBase,documentMutationFailure,validateDocument} from './uw-document-client';

/** Shared revision-scoped loading and exact-request save for Office content. */
export function useOfficeContentEditor(props:OfficeEditorProps){
 const {doc,locked}=props,callbacks=useRef(props),localDraft=useLocalDocumentDraft(doc);callbacks.current=props;
 const [content,setContent]=useState<UwOfficeContent|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[uncertain,setUncertain]=useState(false),[reload,setReload]=useState(0);
 const draft=useRef<OfficeContentDraft|null>(null),mounted=useRef(true),operation=useRef(false),[,render]=useState(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');setContent(null);draft.current=null;setUncertain(false);callbacks.current.onDirtyChange(false);
  void readOfficeContent(doc).then(result=>{const value=validateOfficeContent(result,doc);if(!controller.signal.aborted){draft.current=new OfficeContentDraft(value);setContent(value);}})
   .catch(error=>{if(!controller.signal.aborted)setError(errorText(error));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[doc.id,doc.threadId,doc.revision,reload]);
 const refresh=()=>{callbacks.current.onDirtyChange(!!draft.current?.dirty);setError('');render(value=>value+1);};
 const changed=()=>{refresh();if(draft.current?.dirty)localDraft.schedule(()=>({kind:'office',changes:draft.current!.changes()}));else void localDraft.clear().catch(()=>{});};
 const save=async()=>{
  const current=draft.current;if(!current||operation.current||locked)return false;if(!current.dirty)return true;
  let request;try{request=current.saveRequest(crypto.randomUUID());}catch(error){setError(errorText(error));return false;}
  operation.current=true;setSaving(true);callbacks.current.onBusyChange(true);setError('');
  try{
   await localDraft.persist({kind:'office',changes:request.changes});
   const next=validateDocument(await apiPost<UwDocument>(`${documentBase(doc.threadId,doc.id)}/content`,request),doc.threadId,doc.id);
   if(next.revision<=doc.revision)throw Error('保存版本未更新，请核对同一次保存。');
   if(mounted.current){current.reset();callbacks.current.onDirtyChange(false);setUncertain(false);callbacks.current.onSaved(next);void localDraft.clear().catch(()=>{});}return mounted.current;
  }catch(error){if(mounted.current){setUncertain(documentMutationFailure(error,uncertain)==='uncertain');setError(`${errorText(error)} 修改已保留。`);}return false;}
  finally{operation.current=false;if(mounted.current){setSaving(false);callbacks.current.onBusyChange(false);}}
 };
 useOfficeSave(save,props.onRegisterSave);
 const restoreDraft=(mode?:'update')=>{const saved=localDraft.recovery;if(!draft.current||saved?.payload.kind!=='office'||saved.document.revision!==doc.revision)return;try{const value=officeSaveSchema.parse({requestId:crypto.randomUUID(),revision:doc.revision,changes:saved.payload.changes});draft.current.applyBatch(value.changes);localDraft.adopt(mode);if(mode==='update')refresh();else changed();}catch(reason){setError(errorText(reason));}};
 useUpdateDraft(doc,localDraft,!!content&&!loading&&!locked&&!saving&&!uncertain,!!draft.current?.dirty,restoreDraft);
 return {localDraft,restoreDraft,content,draft,error,setError,loading,saving,uncertain,changed,save,retry:()=>setReload(value=>value+1),disabled:locked||saving||uncertain};
}
