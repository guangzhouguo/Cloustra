import {useCallback,useEffect,useRef,useState} from 'react';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import {ApiResponseError,errorText} from './api';
import {useSharedWorkspaceDirectory} from './workspace-directory-client';
import {clearWorkspaceSelection,readWorkspaceSelection,rememberWorkspaceSelection,resolveWorkspaceSelection,type WorkspaceSelection} from './app-workspace-client';

export function useAppWorkspace(enabled:boolean,active:boolean,online:boolean,legacyId:string|null){
  const shared=useSharedWorkspaceDirectory(enabled&&active&&online),{reader,directory,loading,live}=shared;
  const [selection,setSelection]=useState<WorkspaceSelection|null>(()=>enabled?readWorkspaceSelection():null);
  const selectionVersion=useRef(0);
  const unsupported=shared.error instanceof ApiResponseError&&[404,503].includes(shared.error.status);
  const supported=unsupported?false:directory?true:null;
  const error=shared.error?(unsupported?'当前后台尚未提供 App 项目入口，暂时显示原会话目录。':errorText(shared.error)):'';
  // An embedded room owns its selection. A background directory must not rewrite its URL.
  const selected=enabled&&directory?resolveWorkspaceSelection(directory,selection,legacyId):null;
  useEffect(()=>{setSelection(enabled?readWorkspaceSelection():null);},[reader,enabled]);
  useEffect(()=>{if(active&&selected){rememberWorkspaceSelection(selected);if(!selection||selection.id!==selected.id)setSelection({id:selected.id,nativeThreadId:selected.nativeThreadId});}},[active,selected?.id,selected?.nativeThreadId]);
  const select=useCallback((record:AppWorkspaceSession)=>{selectionVersion.current++;setSelection({id:record.id,nativeThreadId:record.nativeThreadId});rememberWorkspaceSelection(record);},[]);
  const selectNative=(nativeId:string)=>{
    const record=directory?.sessions.find(s=>s.nativeThreadId===nativeId);
    if(record)select(record);else {selectionVersion.current++;setSelection(null);clearWorkspaceSelection();}
  };
  const upsert=useCallback((record:AppWorkspaceSession)=>reader.acceptCreated({session:record}),[reader]);
  const forNavigation=useCallback((record:AppWorkspaceSession)=>reader.forNavigation(record),[reader]);
  const renameNative=(nativeId:string,title:string)=>reader.renameNative(nativeId,title);
  const removeNative=(nativeId:string)=>{
    reader.removeNative(nativeId);
    if(selected?.nativeThreadId===nativeId||selection?.nativeThreadId===nativeId){selectionVersion.current++;setSelection(null);clearWorkspaceSelection();}
  };
  return {directory,selected,selection,supported,error,loading,live,selectionVersion,select,selectNative,upsert,forNavigation,renameNative,removeNative,refresh:()=>reader.refresh(),reconcileMutation:()=>{if(!reader.snapshot.live)reader.refresh();}};
}
