import {createHash} from 'node:crypto';import type {NotificationEvent} from '../../shared/notifications.js';import {NotificationStore} from './store.js';
export interface NotificationObservation {key:string;source:NotificationEvent['source'];sessionId:string;title:string;runId:string;status:'running'|'completed'|'failed'|'input'|'unknown'|'stopped';updatedAt:string;completedAt?:string;ordinal?:number;hasResult:boolean;inputId?:string}
interface Saved extends NotificationObservation {seenRunning:boolean}
/** Uses native run identities, never an idle spinner or a missing connection. */
export class NotificationObserver {
 constructor(private store:NotificationStore){}
 observe(values:NotificationObservation[]){
  const baseline=this.store.observation<{at:string}>('notification-baseline'),now=new Date().toISOString();
  for(const value of values){
   if(!value.runId||!Number.isFinite(Date.parse(value.updatedAt)))continue;
   const key='source:'+value.key,old=this.store.observation<Saved>(key),same=old?.runId===value.runId;
   if(old&&old.ordinal!==undefined&&value.ordinal!==undefined&&value.ordinal<old.ordinal)continue;
   if(old&&!same&&old.ordinal===undefined&&value.ordinal===undefined&&Date.parse(value.updatedAt)<Date.parse(old.updatedAt))continue;
   if(same&&(['stopped','failed'].includes(old.status)||old.status==='completed'&&old.hasResult))continue;
   const seenRunning=value.status==='running'||same&&old.seenRunning;
   const fresh=!!old&&(same?old.seenRunning||old.status==='input':value.ordinal!==undefined&&old.ordinal!==undefined?value.ordinal>old.ordinal:Date.parse(value.updatedAt)>=Date.parse(old.updatedAt))||!old&&!!baseline&&!!value.completedAt&&Date.parse(value.completedAt)>=Date.parse(baseline.at);
   const kind=value.status==='input'&&(value.source!=='orchestration'||!!old?.seenRunning||!!baseline&&Date.parse(value.updatedAt)>=Date.parse(baseline.at))?'input':value.status==='failed'&&fresh?'failed':value.status==='completed'&&value.hasResult&&fresh?'completed':null;
   if(kind){
    const id=createHash('sha256').update(JSON.stringify([value.key,value.runId,kind,kind==='input'?value.inputId??value.runId:null])).digest('hex');
    this.store.enqueue({key:id,source:value.source,sessionId:value.sessionId,title:Array.from(value.title.replace(/[\r\n\t]/g,' ')).slice(0,100).join(''),runId:value.runId,...(kind==='input'?{inputId:value.inputId}:{}),kind,at:value.completedAt??value.updatedAt});
   }
   this.store.saveObservation(key,{...value,seenRunning:!!seenRunning});
  }
  if(!baseline)this.store.saveObservation('notification-baseline',{at:now});
 }
}
