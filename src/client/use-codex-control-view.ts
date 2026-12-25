import {useMemo, useRef, useSyncExternalStore} from 'react';
import {CODEX_QUESTION_IGNORE_CAPABILITY,CODEX_SUBMISSION_RECEIPTS_CAPABILITY, type CodexInteraction, type CodexInteractionResult, type CodexInteractionSource, type CodexInteractionView, type CodexQueueView} from '../shared/codex-interactions';
import {apiGet, ApiResponseError, errorText, getAccessMode} from './api';
import {ControlSubmissions} from './codex-control-submissions';
import {recoverCodexControlSubmission} from './codex-control-recovery';
import type {CodexInteractionDismissResult} from '../shared/codex-interactions';
import {computerStorageKey} from './computer-scope';
import {useDelayedWarning} from './connection-feedback';
import {createSyncScheduler, reuseSyncValue} from './session-sync';
import {canStartLiveControl,onWorkspaceLiveReady,watchWorkspaceLive} from './workspace-live-client';
import type {WorkspaceLiveTarget} from '../shared/workspace-live';
import {subscribeSyncEvents} from './sync-events';
import {useToolWindowEnvironment} from './tool-window-environment';

type View = CodexInteractionView | CodexQueueView;
type Snapshot = {view:View|null; fresh:boolean; error:string; snapshotGeneration:number};
const empty:Snapshot = {view:null, fresh:false, error:'', snapshotGeneration:0};
const blank = () => empty;
const inactive = () => () => {};
const monitors = new WeakMap<Document, Map<string, ReturnType<typeof createMonitor>>>();
let sequence = 0;

function createMonitor(doc:Document, win:Window, threadId:string, target:WorkspaceLiveTarget, validate:(value:View)=>View, read:(signal:AbortSignal)=>Promise<View>) {
  const listeners = new Set<()=>void>();
  const submissions=new ControlSubmissions(threadId);
  let rawView:View|null=null;
  let submissionReceipts=false;
  let snapshot = empty, started = 0, foreground = 0, observing = false;
  const publish = (next:Snapshot) => {snapshot=next; for(const listener of listeners)listener();};
  const project=()=>rawView&&('activeTurnId' in rawView?rawView:submissions.project(rawView));
  const active = () => listeners.size>0 && !doc.hidden && win.navigator.onLine!==false;
  let stopLive:(()=>void)|undefined,cursor='initial',generation=0,stopped=false,liveFailed=false,forceNext=false;
  const observe=(value:View,request:number)=>{
    started=Math.max(started,request);rawView=value;
    if(!('activeTurnId' in value))submissions.observe(value,request);
    publish({view:reuseSyncValue(snapshot.view,project()),fresh:true,error:'',snapshotGeneration:request});
  };
  function watch(){
    if(stopped||liveFailed||stopLive||!active()||(!rawView&&!canStartLiveControl()))return;
    stopLive=watchWorkspaceLive(target,cursor,data=>{
      const event=data as {cursor?:string;value?:View;type?:string};
      if(typeof event?.cursor!=='string')throw Error('Invalid control update');
      if(event.value!==undefined){
        const value=validate(event.value);
        if('submissionReceipts' in value)submissionReceipts=value.submissionReceipts===CODEX_SUBMISSION_RECEIPTS_CAPABILITY;
        ++generation;observe(value,++sequence);
      }
      else if(!rawView||event.type!=='unchanged'||event.cursor!==cursor)throw Error('Missing control update');
      else if(!snapshot.fresh)publish({...snapshot,fresh:true,error:''});
      cursor=event.cursor;
    },()=>{stopLive=undefined;liveFailed=true;if(active()&&!stopped)scheduler.trigger(true);});
  }
  const scheduler = createSyncScheduler({
    active, intervalMs:null,
    run:async signal=>{
      // A legacy event can be queued before the initial watch handshake.
      if(stopLive&&!forceNext)return;
      forceNext=false;
      const visible=foreground,atStart=generation,request=++sequence;
      started=request;
      try {
        const result=await read(signal);
        if(!signal.aborted && visible===foreground && atStart===generation && active()){
          // Older hosts negotiate submission IDs on the HTTP snapshot.
          submissionReceipts='submissionReceipts' in result&&result.submissionReceipts===CODEX_SUBMISSION_RECEIPTS_CAPABILITY;
          observe(result,request);watch();
        }
      } catch(error) {
        if(!signal.aborted && visible===foreground && atStart===generation)publish({...snapshot,fresh:false,error:errorText(error)});
      }
    },
  });
  const wake = () => {
    foreground++;
    publish({...snapshot,fresh:false});
    stopLive?.();stopLive=undefined;
    if(active()){watch();if(!stopLive)scheduler.trigger(true);}
  };
  const unsubscribe=subscribeSyncEvents('session',threadId,()=>{if(!stopLive&&active())scheduler.trigger();});
  const stopReady=onWorkspaceLiveReady(()=>{liveFailed=false;watch();},'control');
  doc.addEventListener('visibilitychange',wake);
  for(const event of ['pageshow','online','offline'])win.addEventListener(event,wake);
  return {
    submissions,
    async submit(item:CodexInteraction,send:(clientRequestId?:string)=>Promise<CodexInteractionResult>){
      const attempt=submissions.begin(item,started);if(!attempt)return;
      const modern=submissionReceipts;
      publish({...snapshot,view:project()});
      try{submissions.accept(attempt,(await send(modern?attempt.clientRequestId:undefined)).status);}
      catch(error){
        const definite=error instanceof ApiResponseError&&error.status>=400&&error.status<500;
        submissions.reject(attempt,definite?errorText(error):'提交结果未知；回答已保留，不会自动重发。',definite,started);
        if(!definite||error instanceof ApiResponseError&&error.status===409){
          publish({...snapshot,view:project()});
          if(modern){try{submissions.recover(attempt,await recoverCodexControlSubmission(threadId,attempt.clientRequestId,item.id));}catch{/* Keep this exact intent unknown; never replay. */}}
          else {forceNext=true;scheduler.trigger(true);}
        }
      }
      publish({...snapshot,view:project()});
    },
    async dismiss(items:CodexInteraction[],restore:boolean,send:(clientRequestId?:string)=>Promise<CodexInteractionDismissResult>){
      if(items.some(item=>!submissions.canBegin(item,restore?'restore':'ignore')))return;
      const clientRequestId=crypto.randomUUID();
      const modern=submissionReceipts;
      const attempts=items.map(item=>submissions.begin(item,started,clientRequestId,restore?'restore':'ignore'));
      if(attempts.some(attempt=>!attempt))return;
      publish({...snapshot,view:project()});
      try{
        const result=await send(modern?clientRequestId:undefined);
        for(const attempt of attempts){const status=result.items.find(item=>item.requestId===attempt!.item.id)?.status;if(status)submissions.recover(attempt!,{threadId,clientRequestId,questionId:attempt!.item.id,action:restore?'restore':'ignore',status:'resolved',dismissStatus:status});}
      }catch(error){
        const definite=error instanceof ApiResponseError&&error.status>=400&&error.status<500;
        for(const attempt of attempts)submissions.reject(attempt!,definite?errorText(error):'提交结果未知；不会自动重发。',definite,started);
        publish({...snapshot,view:project()});
        if(!definite||error instanceof ApiResponseError&&error.status===409){
          if(modern)for(const attempt of attempts){try{submissions.recover(attempt!,await recoverCodexControlSubmission(threadId,clientRequestId,attempt!.item.id));}catch{/* Keep the affected question unknown. */}}
          else {forceNext=true;scheduler.trigger(true);}
        }
      }
      publish({...snapshot,view:project()});
    },
    // A launcher can hand its last listener to the inline panel in the same
    // React commit. Keep the outstanding read until an actual pause.
    start(){if(observing)return;observing=true;watch();if(!stopLive)scheduler.trigger(true);},
    pause:()=>{observing=false;stopLive?.();stopLive=undefined;},
    listeners, snapshot:()=>snapshot, latestRequest:()=>started, live:()=>!!stopLive, refresh:()=>{forceNext=true;scheduler.trigger(true);},
    stop(){
      stopped=true;stopReady();stopLive?.();scheduler.stop();unsubscribe();
      doc.removeEventListener('visibilitychange',wake);
      for(const event of ['pageshow','online','offline'])win.removeEventListener(event,wake);
    },
  };
}

/** The conversation, launcher and UW panel observe one live read per source.
 * A detached window has its own foreground lifecycle and authorization freshness. */
export function useControlView<T extends View>(threadId:string,kind:'interactions'|'queue',enabled:boolean,validate:(threadId:string,view:T)=>T,source?:CodexInteractionSource){
  const {document:doc,window:win}=useToolWindowEnvironment();
  const query = new URLSearchParams({capabilities:CODEX_QUESTION_IGNORE_CAPABILITY});
  if(source)query.set('source',source);
  const path = '/api/apps/codex/sessions/'+encodeURIComponent(threadId)+'/'+kind+(kind==='interactions'?'?'+query:'');
  const key=computerStorageKey(getAccessMode()+':'+path);
  const binding=useMemo(()=>{
    const current=()=>monitors.get(doc)?.get(key);
    return {
      snapshot:()=>current()?.snapshot()??empty,
      subscribe(listener:()=>void){
        let group=monitors.get(doc);
        if(!group){group=new Map();monitors.set(doc,group);}
        let monitor=group.get(key);
        if(!monitor){
          const check=(view:View)=>{
            const result=validate(threadId,view as T);
            if(source && 'source' in result && result.source!==undefined && result.source!==source)throw Error('交互来源不匹配。');
            return result;
          };
          const target:WorkspaceLiveTarget=kind==='queue'?{kind,id:threadId}:{kind,id:threadId,source};
          monitor=createMonitor(doc,win,threadId,target,check,async signal=>check(await apiGet<T>(path,signal,10000)));
          group.set(key,monitor);
        }
        const dormant=!monitor.listeners.size;
        monitor.listeners.add(listener);
        if(dormant)monitor.start();
        return ()=>{
          monitor.listeners.delete(listener);
          // React can transfer the final subscription to another component in the same commit.
          if(!monitor.listeners.size)queueMicrotask(()=>{
            if(!monitor.listeners.size)monitor.pause();
            if(!monitor.listeners.size && !monitor.submissions.size && group.get(key)===monitor){
              monitor.stop();
              group.delete(key);
            }
          });
        };
      },
      latestRequest:()=>current()?.latestRequest()??0,
      live:()=>current()?.live()??false,
      optimistic:()=>!!current()?.submissions.size,
      refresh:()=>current()?.refresh(),
      submit:(item:CodexInteraction,send:(clientRequestId?:string)=>Promise<CodexInteractionResult>)=>current()?.submit(item,send)??Promise.resolve(),
      dismiss:(items:CodexInteraction[],restore:boolean,send:(clientRequestId?:string)=>Promise<CodexInteractionDismissResult>)=>current()?.dismiss(items,restore,send)??Promise.resolve(),
    };
  },[doc,win,threadId,path,key,validate,source]);
  const observing=enabled&&!!threadId;
  const snapshot=useSyncExternalStore(observing?binding.subscribe:inactive,observing?binding.snapshot:blank,blank);
  const lastView=useRef<{binding:typeof binding;view:View}|null>(null);
  if(snapshot.view)lastView.current={binding,view:snapshot.view};
  const view=snapshot.view??(lastView.current?.binding===binding?lastView.current.view:null);
  const showWarning=useDelayedWarning(observing&&!!snapshot.error,20000,doc);
  return {...snapshot,view:view as T|null,optimistic:binding.optimistic(),notice:showWarning?snapshot.error:'',latestRequest:binding.latestRequest,live:binding.live,refresh:observing?binding.refresh:()=>{},submit:binding.submit,dismiss:binding.dismiss};
}
