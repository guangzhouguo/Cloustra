import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {apiPost,ApiTransportError,errorText} from './api';
import {resolveMagicSpaceDocument} from './file-preview-client';
import {documentBase,validateDocument} from './uw-document-client';
import {rememberDocument} from './document-reads';
import {changeMagicSpaceMembership,MAGIC_SPACE_CHANGED} from './magic-space-client';
import type {UwDocument} from '../shared/uw-documents';
import {computerBasePath} from './computer-scope';

export type DraftAttachmentSource={url:string;document?:never}|{document:UwDocument;url?:never};
/** Membership changes never send, remove, or replace a conversation attachment. */
export async function addDraftAttachmentToMagicSpace(threadId:string,source:DraftAttachmentSource):Promise<UwDocument>{
 const computer=computerBasePath();
 let doc:UwDocument;
 try{
  if(source.document){
   validateDocument(source.document,threadId);
   const items=await changeMagicSpaceMembership(threadId,source.document,true);
   doc=items.find(item=>item.id===source.document.id)??source.document;
  }else doc=validateDocument(await apiPost<UwDocument>(`${documentBase(threadId)}/open`,{url:source.url},30000),threadId);
 }catch(cause){
  if(!(cause instanceof ApiTransportError)||computer!==computerBasePath())throw cause;
  // A lost reply may hide a successful add. Read membership once; never replay
  // the mutation, and never run recovery against a newly selected computer.
  const existing=await resolveMagicSpaceDocument(threadId,source.document?{path:source.document.sourcePath}:{url:source.url}).catch(()=>null);
  if(!existing)throw cause;
  doc=existing;
 }
 if(computer===computerBasePath()){
  rememberDocument(doc);
  window.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId}}));
 }
 return doc;
}

export function DraftMagicSpaceButton({threadId,url,document,disabled=false}:{threadId:string;disabled?:boolean}&DraftAttachmentSource){
 const [state,setState]=useState<'checking'|'ready'|'adding'|'added'|'error'>('checking'),[error,setError]=useState('');
 const generation=useRef(0),lookup=useRef(0),pending=useRef(false),refresh=useRef(()=>{}),path=document?.sourcePath;
 useEffect(()=>{const current=++generation.current;pending.current=false;setState('checking');setError('');
  const source=path?{path}:{url:url!};
  const check=()=>{
   if(pending.current)return;
   const request=++lookup.current;setState('checking');setError('');
   void resolveMagicSpaceDocument(threadId,source).then(doc=>{if(current===generation.current&&request===lookup.current&&!pending.current)setState(doc?'added':'ready');}).catch(cause=>{if(current===generation.current&&request===lookup.current&&!pending.current){setError(`M 状态尚未确认，请重新核对。${errorText(cause)}`);setState('error');}});
  };
  refresh.current=check;check();
  const changed=(event:Event)=>{if((event as CustomEvent).detail?.threadId===threadId)check();};
  window.addEventListener(MAGIC_SPACE_CHANGED,changed);
  return()=>{generation.current++;refresh.current=()=>{};window.removeEventListener(MAGIC_SPACE_CHANGED,changed);};
 },[threadId,url,path]);
 const add=async()=>{
  if(disabled||pending.current||state==='added'||state==='checking')return;
  const current=generation.current;lookup.current++;pending.current=true;setState('adding');setError('');
  try{await addDraftAttachmentToMagicSpace(threadId,document?{document}:{url:url!});if(current===generation.current)setState('added');}
  catch(cause){if(current===generation.current){setError(errorText(cause));setState('error');}}
  finally{if(current===generation.current)pending.current=false;}
 };
 return <span className="draft-magic-action"><button type="button" className="synced-image-edit" disabled={disabled||state==='checking'||state==='adding'||state==='added'} onClick={()=>{if(state==='error')refresh.current();else void add();}}>{state==='added'?uiText('已加入 M'):state==='adding'?uiText('加入中…'):state==='checking'?uiText('检查 M…'):state==='error'?uiText('核对 M'):uiText('加入 M')}</button>{error&&<small role="alert">{uiText(error)}</small>}</span>;
}
