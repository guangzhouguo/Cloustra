import type {CodexDelivery} from '../shared/codex-sync';
import {apiGet,directSelected} from './api';
import {validateCodexDeliveries} from './codex-sync';
import {readDeliveryPages} from './codex-display-pages';
import {createSyncScheduler} from './session-sync';
import {onWorkspaceLiveReady,watchWorkspaceLive} from './workspace-live-client';

interface Options {
  threadId:string;
  recent:boolean;
  requests:()=>string[]|Promise<string[]>;
  active:()=>boolean;
  fallbackMs:()=>number;
  receive:(rows:CodexDelivery[])=>void;
  error:(error:unknown)=>void;
}

/** A recent-receipts view and an exact, bounded view of older pending sends.
 * A document observing one send needs only the exact view. */
export function createDeliveryMonitor(options:Options){
  const {threadId,recent}=options;
  let recentIds:Set<string>|undefined;
  let recentWatch:(()=>void)|undefined,exactWatch:(()=>void)|undefined;
  let exactKey='',live=false,disposed=false,unavailable=false;
  let rotate=false;
  const clear=()=>{
    recentWatch?.();exactWatch?.();
    recentWatch=exactWatch=undefined;recentIds=undefined;exactKey='';live=false;
  };
  const lost=()=>{clear();unavailable=true;reader.trigger(true);};
  function watch(ids:string[]|undefined,receive:(rows:CodexDelivery[])=>void){
    return watchWorkspaceLive({kind:'deliveries',id:threadId,...(ids?{requestIds:ids}:{})},'initial',message=>{
      if(disposed||!options.active())return;
      const value=message as {cursor?:string;value?:CodexDelivery[]};
      if(typeof value?.cursor!=='string')throw Error('发送回执缺少游标。');
      if(value.value===undefined)return;
      const rows=validateCodexDeliveries(threadId,value.value);
      if(ids&&rows.some(row=>!ids.includes(row.requestId)))throw Error('发送回执与请求不匹配。');
      receive(rows);
    },lost);
  }
  const reader=createSyncScheduler({intervalMs:()=>live&&!rotate?null:options.fallbackMs(),active:options.active,run:async signal=>{
    try{
      const ids=await options.requests();
      if(signal.aborted)return;
      rotate=ids.length>=200;
      if(!unavailable&&!directSelected()){
        if(recent)recentWatch??=watch(undefined,rows=>{
          recentIds=new Set(rows.map(row=>row.requestId));
          options.receive(rows);
          reader.trigger();
        });
        const older=recent?(recentIds?ids.filter(id=>!recentIds!.has(id)):[]):ids;
        const key=older.slice().sort().join(',');
        if(key!==exactKey){exactWatch?.();exactWatch=undefined;exactKey=key;}
        if(older.length)exactWatch??=watch(older,options.receive);
        live=(!recent||!!recentWatch)&&(!older.length||!!exactWatch);
        if(live)return;
        clear();
      }
      const query=ids.length?'?'+new URLSearchParams({requestIds:ids.join(',')}):'';
      const rows=await readDeliveryPages('/api/apps/codex/sessions/'+encodeURIComponent(threadId)+'/deliveries'+query,path=>apiGet(path,signal));
      if(!signal.aborted)options.receive(validateCodexDeliveries(threadId,recent?rows:rows.filter(row=>ids.includes(row.requestId))));
    }catch(error){if(!signal.aborted)options.error(error);}
  }});
  const ready=onWorkspaceLiveReady(()=>{unavailable=false;reader.trigger(true);},'control');
  const visibility=()=>{if(!options.active())clear();else reader.trigger(true);};
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('pagehide',clear);
  window.addEventListener('offline',clear);
  window.addEventListener('pageshow',visibility);
  window.addEventListener('online',visibility);
  return {trigger:reader.trigger,stop:()=>{
    disposed=true;reader.stop();ready();clear();
    document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('pagehide',clear);window.removeEventListener('offline',clear);
    window.removeEventListener('pageshow',visibility);window.removeEventListener('online',visibility);
  }};
}
