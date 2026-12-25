import {useEffect,useState} from 'react';
import {apiGet,captureAccessCheck,directSelected,getAccessMode,getAccessSignal,isPairedRoomAccess} from './api';
import {computerStorageKey} from './computer-scope';
import {documentSurfaceVisible,watchDocumentSurface} from './app-surface-visibility';
import {readWorkspaceBaseline,rememberWorkspaceCache} from './app-workspace-client';
import {readSharedWorkspaceDirectory,rememberSharedWorkspaceDirectory} from './workspace-session-cache';
import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';
import {subscribeDirectoryChanges} from './sync-events';
import {watchWorkspaceLive,onWorkspaceLiveReady} from './workspace-live-client';
import {WorkspaceDirectoryController,type WorkspaceDirectoryState} from './workspace-directory-controller';

/** Direct selection and room grants never borrow a full-account reader. */
export function sharedWorkspaceDirectory(){
 const direct=directSelected(),mode=getAccessMode(),paired=isPairedRoomAccess();
 const key=`directory-reader:${mode}:${direct?'direct':'service'}`;
 const parent=direct||paired?undefined:parentWorkspaceValue<{reader:WorkspaceDirectoryController}>(key);
 if(parent&&!parent.reader.closed)return parent.reader;
 const create=()=>{
  const access=getAccessSignal(),checkAccess=captureAccessCheck(access),scope=computerStorageKey('directory-reader');
  const check=()=>{checkAccess();if(scope!==computerStorageKey('directory-reader')||direct!==directSelected()||mode!==getAccessMode())throw Error('目录授权范围已改变。');};
  const baseline=ownWorkspaceValue('directory-baseline:'+mode+':'+direct,()=>({current:paired?null:readSharedWorkspaceDirectory()}));
  let saved:unknown;
  const reader=new WorkspaceDirectoryController({initial:baseline.current,check,
   read:signal=>readWorkspaceBaseline(path=>apiGet(path,signal)),
   save:(directory,authoritative)=>{baseline.current=authoritative;rememberSharedWorkspaceDirectory(directory);if(!paired&&saved!==authoritative){rememberWorkspaceCache(authoritative);saved=authoritative;}},
   watch:(cursor,update,lost)=>direct||paired?undefined:watchWorkspaceLive({kind:'directory'},cursor,update,lost),
   onReady:callback=>onWorkspaceLiveReady(callback,'state'),onLegacy:subscribeDirectoryChanges,
  });
  access.addEventListener('abort',()=>reader.dispose(),{once:true});return reader;
 };
 const owner=ownWorkspaceValue(key,()=>({reader:create()}));
 if(owner.reader.closed)owner.reader=create();
 return owner.reader;
}

export function useSharedWorkspaceDirectory(enabled:boolean){
 const reader=sharedWorkspaceDirectory();
 const [current,setCurrent]=useState<{reader:WorkspaceDirectoryController;value:WorkspaceDirectoryState}>(()=>({reader,value:reader.snapshot}));
 useEffect(()=>{
  if(!enabled){setCurrent({reader,value:reader.snapshot});return;}
  let stop:(()=>void)|undefined,visible=documentSurfaceVisible(document);
  const reconcile=()=>{
   if(!visible||navigator.onLine===false){stop?.();stop=undefined;setCurrent({reader,value:reader.snapshot});return;}
   if(!stop)stop=subscribeWorkspaceOwner(listener=>reader.subscribe(()=>listener()),()=>setCurrent({reader,value:reader.snapshot}));
   setCurrent({reader,value:reader.snapshot});
  };
  const unwatch=watchDocumentSurface(document,next=>{visible=next;reconcile();});
  const online=()=>{if(stop)reader.foreground();else reconcile();};
  window.addEventListener('online',online);window.addEventListener('offline',reconcile);reconcile();
  return()=>{stop?.();unwatch();window.removeEventListener('online',online);window.removeEventListener('offline',reconcile);};
 },[reader,enabled]);
 return {reader,...(current.reader===reader?current.value:reader.snapshot)};
}

/** Choosers and navigation share an in-flight baseline with mounted directories. */
export function readSharedWorkspaceDirectoryOnce(signal?:AbortSignal){
 signal?.throwIfAborted();
 const reader=sharedWorkspaceDirectory();
 return new Promise<NonNullable<WorkspaceDirectoryState['directory']>>((resolve,reject)=>{
  let stop:(()=>void)|undefined,done=false;
  const finish=(error:unknown,value?:WorkspaceDirectoryState['directory'])=>{
   if(done)return;done=true;stop?.();signal?.removeEventListener('abort',abort);
   if(error)reject(error);else if(value)resolve(value);else reject(Error('项目目录暂不可用。'));
  };
  const abort=()=>finish(signal?.reason??new DOMException('Read cancelled','AbortError'));
  signal?.addEventListener('abort',abort,{once:true});
  stop=reader.subscribe(value=>{if(reader.closed)finish(new DOMException('Directory scope ended','AbortError'));else if(value.error)finish(value.error);else if(!value.loading&&value.directory)finish(null,value.directory);});
  if(done)stop();
 });
}

export function beginWorkspaceRename(nativeId:string,title:string){const reader=sharedWorkspaceDirectory();return {reader,token:reader.beginRename(nativeId,title)};}
export function finishWorkspaceRename(pending:ReturnType<typeof beginWorkspaceRename>,title?:string){return pending.reader.finishRename(pending.token,title);}
