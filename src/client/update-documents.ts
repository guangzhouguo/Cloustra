import {useLayoutEffect} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import type {LocalDraft} from './local-document-drafts';
import type {DocumentView,ToolWindowRequest,ToolWindowStore} from './tool-window-state';

type Marker=Pick<LocalDraft,'key'|'updatedAt'|'size'> & {kind:LocalDraft['payload']['kind']};
type DocumentState={id:string;threadId:string;revision:number;dirty:boolean;view:DocumentView};
type SavedDocument={request:Extract<ToolWindowRequest,{kind:'document'}>;revision:number;active:boolean;draft?:Marker};
const documents=new Map<string,()=>DocumentState|null>();
const editors=new Map<string,()=>Promise<Marker|null>>();
const resuming=new Map<string,Marker>();
const key=(doc:Pick<UwDocument,'threadId'|'id'|'revision'>)=>JSON.stringify([doc.threadId,doc.id,doc.revision]);
const marker=(value:LocalDraft):Marker=>({key:value.key,updatedAt:value.updatedAt,size:value.size,kind:value.payload.kind});

export function useUpdateDocument(id:string,read:()=>DocumentState|null){
 useLayoutEffect(()=>{
  if(!window.cloustraUpdateWork)return;
  documents.set(id,read);
  return ()=>{documents.delete(id);};
 });
}

/** Restore only the precise local draft named by the updater, never another tab's draft. */
export function useUpdateDraft(doc:UwDocument,local:{checkpoint:()=>Promise<LocalDraft|null>;recovery:LocalDraft|null},
 ready:boolean,dirty:boolean,restore:(mode:'update')=>void){
 useLayoutEffect(()=>{
  if(!window.cloustraUpdateWork)return;
  const id=key(doc),saved=local.recovery,expected=resuming.get(id);
  if(ready&&!dirty&&saved&&expected&&saved.document.revision===doc.revision&&JSON.stringify(marker(saved))===JSON.stringify(expected)){
   resuming.delete(id);
   restore('update');
  }
  const read=async()=>{
   if(!ready||!dirty)return null;
   const record=await local.checkpoint();
   return record&&record.document.revision===doc.revision?marker(record):null;
  };
  editors.set(id,read);
  return ()=>{if(editors.get(id)===read)editors.delete(id);};
 });
}

export async function captureDocuments(store:ToolWindowStore):Promise<SavedDocument[]>{
 const entries=store.getSnapshot(),result:SavedDocument[]=[],ids=new Set<string>();
 for(const entry of entries){
  const info=documents.get(entry.id)?.(),tab=entry.documentTab,request=entry.request;
  if(!info||!tab||entry.placement!=='inline'||request.kind!=='document'||info.threadId!==request.owner.threadId
    ||info.dirty!==tab.dirty||ids.has(key(info)))throw Error('Document not ready');
  ids.add(key(info));
  const draft=info.dirty?await editors.get(key(info))?.():null;
  if(info.dirty&&!draft)throw Error('Draft is not durable');
  result.push({request:{kind:'document',owner:request.owner,source:{documentId:info.id},sessionTab:request.sessionTab,
   view:info.view,followSource:request.followSource},revision:info.revision,active:tab.active,...(draft?{draft}:{})});
 }
 if(store.getSnapshot()!==entries)throw Error('Open documents changed');
 return result;
}

export async function restoreDocuments(store:ToolWindowStore,items:SavedDocument[]){
 if(!items.length)return;
 if(store.getSnapshot().length)throw Error('Workspace already in use');
 const opened=items.map(item=>{
  const {request,draft,revision}=item;
  if(!request.source||!('documentId' in request.source))throw Error('Missing document');
  const id=key({threadId:request.owner.threadId,id:request.source.documentId,revision});
  if(draft)resuming.set(id,draft);
  return {item,id,tab:store.open(request)};
 });
 try{
  // Opening reads by document ID through the normal permission checks. No file is saved or sent.
  for(let attempt=0;attempt<160;attempt++){
   if(opened.every(({id,item,tab})=>{
    const info=documents.get(tab)?.();
    return info&&key(info)===id&&info.dirty===!!item.draft&&!resuming.has(id)
     &&store.getSnapshot().some(row=>row.id===tab&&row.documentTab?.dirty===info.dirty);
   })){
    store.selectDocumentTab(opened.find(row=>row.item.active)?.tab??null);
    return;
   }
   await new Promise(resolve=>setTimeout(resolve,125));
  }
  throw Error('Document recovery not confirmed');
 }finally{for(const {id} of opened)resuming.delete(id);}
}
