import {uiText} from './language';
import {useEffect,useState} from 'react';
import type {LibraryEntry} from '../shared/host-library';
import type {UwDocument} from '../shared/uw-documents';
import {LIBRARY_WORKSPACE_ID} from '../shared/office-workspace';
import {getAccessSignal,errorText} from './api';
import {DocumentOpenWith} from './application-center/DocumentOpenWith';
import {computerBasePath} from './computer-scope';
import {readLibraryOriginal} from './library-original-client';

export function LibraryOriginalOpenWith({entry,hostName,disabled,onOpened}:{entry:LibraryEntry;hostName?:string;disabled:boolean;onOpened:()=>void}){
 const [doc,setDoc]=useState<UwDocument>(),[error,setError]=useState('');
 const base=computerBasePath(),destination=(hostName?hostName+' · ':'')+'主机文件库';
 useEffect(()=>{
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
  setError('');setDoc(undefined);
  void readLibraryOriginal(entry.id,signal,entry.revision)
    .then(value=>{if(!signal.aborted)setDoc(value);})
    .catch(reason=>{if(!signal.aborted)setError(errorText(reason));});
  return()=>controller.abort();
 },[entry.id,entry.revision,base]);
 return <><p><strong>{entry.name}</strong><br/>{uiText('保存位置：')}{destination}{uiText('。编辑后会在原文件上生成新版本。')}</p>
  {error?<p role="alert">{uiText(error)}</p>:doc?<DocumentOpenWith document={doc} owner={{computerBase:base,threadId:LIBRARY_WORKSPACE_ID,sessionTitle:destination}} disabled={disabled} variant="buttons" onOpened={onOpened}/>:<p role="status">{uiText('正在读取文件库原件…')}</p>}
 </>;
}
