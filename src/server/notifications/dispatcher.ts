import {createHash} from 'node:crypto';
import type {NotificationEvent,NotificationPayload,NotificationPreferences} from '../../shared/notifications.js';
import type {PushSender} from './push.js';
import {NotificationStore} from './store.js';
export function notificationQuiet(p:NotificationPreferences,now:number){if(!p.quiet.enabled)return false;const parts=new Intl.DateTimeFormat('en-GB',{timeZone:p.quiet.timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);const n=Number(parts.find(p=>p.type==='hour')?.value)*60+Number(parts.find(p=>p.type==='minute')?.value),{start,end}=p.quiet;return start===end||start<end&&n>=start&&n<end||start>end&&(n>=start||n<end);}
export class NotificationDispatcher {
 private running=false;
 constructor(private options:{store:NotificationStore;send:PushSender;isOwnerActive:(owner:string)=>boolean;now?:()=>number;computerName?:string;isInputCurrent?:(event:NotificationEvent)=>Promise<boolean>}){}
 async flush(){
  if(this.running)return;this.running=true;
  const clock=this.options.now??Date.now;
  try{
   const jobs=this.options.store.pending(clock()).slice(0,4);
   await Promise.all(jobs.map(async job=>{
    const store=this.options.store;if(!store.claim(job.id))return;
    try{
     if(job.expiresAt<=clock()){store.finish(job.id,'expired');return;}
     if((job.event.kind==='input'||job.event.source==='orchestration')&&this.options.isInputCurrent&&!await this.options.isInputCurrent(job.event)){store.finish(job.id,'cancelled');return;}
     // All asynchronous source checks precede the final permission/preferences read.
     const now=clock(),device=store.device(job.owner,job.deviceId);
     if(job.expiresAt<=now){store.finish(job.id,'expired');return;}
     if(!device||!this.options.isOwnerActive(job.owner)){store.unsubscribe(job.owner,job.deviceId);store.finish(job.id,'cancelled');return;}
     const p=device.preferences;
     if(!p.enabled||job.event.source!=='test'&&(job.event.source!=='personal'&&!p[job.event.kind]||p.mutedSessions.includes(job.event.sessionId)||notificationQuiet(p,now))){store.finish(job.id,'cancelled');return;}
     const labels={completed:'本轮处理已完成',failed:'本轮处理失败，请查看会话',input:'需要你回答或确认'};
     const names=[this.options.computerName?.replace(/[\r\n\t]/g,' ').slice(0,60),job.event.title].filter(Boolean).join(' · ');
     const payload:NotificationPayload={version:1,id:job.id,title:'云舱',kind:job.event.kind,body:job.event.source==='personal'?'你的到期与价格提醒有新消息':job.event.source==='test'?'测试通知 · 手机通知已接通':(p.showNames?names+' · ':'')+(job.event.source==='orchestration'?{completed:'协作结果已就绪，等待你验收',failed:'协作未完成，请查看任务',input:'协作需要你处理'}[job.event.kind]:labels[job.event.kind]),url:device.basePath+'/?notificationSession='+encodeURIComponent(job.event.sessionId)+'&notificationSource='+job.event.source};
     await this.options.send(device.subscription,payload,createHash('sha256').update(job.id).digest('base64url').slice(0,32));store.finish(job.id,'sent');
    }catch(error){
     const status=(error as {statusCode?:number})?.statusCode;
     if(status===404||status===410){store.unsubscribe(job.owner,job.deviceId);store.finish(job.id,'cancelled');}
     else if(job.attempts>=5||status&&status>=400&&status<500&&status!==429)store.finish(job.id,'failed');
     else store.retry(job.id,clock()+Math.min(300000,5000*2**job.attempts));
    }
   }));
  }finally{this.running=false;}
 }
}
