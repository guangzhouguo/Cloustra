import {layoutPushAvailable,subscribeLayoutUpdates} from '../layout-events';
import {createSyncScheduler} from '../session-sync';
import type {TownLayoutSync} from './town-layout-sync';
import type {TownRoomSync} from './town-room-sync';

/** Only a missing initial snapshot, a failed sync or a host without push needs a timer. */
export function watchTownLayout(kind:'town'|'rooms',engine:TownLayoutSync|TownRoomSync){
 let timer:ReturnType<typeof setTimeout>|undefined;
 let readRequested=false,retryDelay=1000,updates=0;
 const active=()=>!document.hidden&&navigator.onLine!==false;
 const scheduleRead=(delay:number)=>{
  clearTimeout(timer);
  timer=setTimeout(refresh,delay);
 };
 const scheduler=createSyncScheduler({
  active,intervalMs:null,debounceMs:100,
  run:async signal=>{
   const read=readRequested;
   readRequested=false;
   if(!read&&!engine.needsWrite)return;
   clearTimeout(timer);
   const before=updates;
   await engine.sync(signal,!read&&!engine.needsRetry);
   if(signal.aborted)return;
   if(engine.needsRetry&&(before===updates||engine.needsWrite)){
    scheduleRead(retryDelay);
    retryDelay=Math.min(30_000,retryDelay*2);
   }else{
    retryDelay=1000;
    if(!layoutPushAvailable())scheduleRead(4000);
   }
  }
 });
 function refresh(){
  clearTimeout(timer);
  if(!active())return;
  readRequested=true;
  scheduler.trigger(true);
 }
 const edit=()=>scheduler.trigger();
 const unsubscribe=subscribeLayoutUpdates(kind,snapshot=>{
  if(snapshot===undefined||!engine.receive(snapshot)){refresh();return;}
  updates++;
  clearTimeout(timer);
  retryDelay=1000;
  readRequested=false;
  if(engine.needsWrite)edit();
 });
 window.addEventListener('online',refresh);
 window.addEventListener('focus',refresh);
 document.addEventListener('visibilitychange',refresh);
 if(!updates){
  if(layoutPushAvailable())scheduleRead(3000);
  else refresh();
 }
 return {edit,refresh,stop(){
  unsubscribe();scheduler.stop();clearTimeout(timer);
  window.removeEventListener('online',refresh);
  window.removeEventListener('focus',refresh);
  document.removeEventListener('visibilitychange',refresh);
 }};
}
