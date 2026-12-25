import {DesktopCompletions} from './sources.js';
import type {AppWorkspaceSession} from '../../shared/agent-workspace.js';
import {join} from 'node:path';import {createHash} from 'node:crypto';import type {NotificationEvent,NotificationSettings} from '../../shared/notifications.js';import {NotificationStore} from './store.js';import {createPushSender,type PushSender} from './push.js';import {NotificationDispatcher} from './dispatcher.js';import {NotificationObserver,type NotificationObservation} from './observer.js';
export class NotificationService {
 private readonly desktop=new DesktopCompletions();
 readonly store:NotificationStore;readonly publicKey:string;
 private dispatcher:NotificationDispatcher;private observer:NotificationObserver;private running:Promise<void>|null=null;private timer:ReturnType<typeof setInterval>|undefined;private queued:ReturnType<typeof setTimeout>|undefined;private closed=false;private prunedAt=0;private ownerActive:(owner:string)=>boolean;private inputCurrent:((event:NotificationEvent)=>Promise<boolean>)|undefined;private collect:(()=>Promise<NotificationObservation[]>)|undefined;
 constructor(options:{dataDir:string;computerName?:string;isOwnerActive:(owner:string)=>boolean;send?:PushSender}){
  this.ownerActive=options.isOwnerActive;const push=createPushSender(options.dataDir);this.publicKey=push.publicKey;this.store=new NotificationStore(join(options.dataDir,'notifications','notifications.sqlite'));this.observer=new NotificationObserver(this.store);this.dispatcher=new NotificationDispatcher({store:this.store,send:options.send??push.send,isOwnerActive:options.isOwnerActive,computerName:options.computerName,isInputCurrent:event=>this.inputCurrent?this.inputCurrent(event):Promise.reject(Error('需操作状态暂不可核对。'))});
 }
 status(owner:string,deviceId:string):NotificationSettings{return {...this.store.status(owner,deviceId),available:true,publicKey:this.publicKey,scope:'all',capabilities:['多 Agent 协作','Codex','云舱任务','UW 执行','UW 讨论','ZCode（原生终态可用时）','Antigravity']};}
 start(collect:()=>Promise<NotificationObservation[]>,inputCurrent?:(event:NotificationEvent)=>Promise<boolean>){this.collect=collect;this.inputCurrent=inputCurrent;this.timer??=setInterval(()=>void this.scan(),5000);this.timer.unref();this.schedule();}
 schedule(){if(this.closed||this.queued||!this.store.hasActiveDevices())return;this.queued=setTimeout(()=>{this.queued=undefined;void this.scan();},750);this.queued.unref();}
 async scan(){
  if(this.closed)return;if(this.running)return this.running;
  this.running=(async()=>{
   try{
    this.retireRevoked();
    if(Date.now()-this.prunedAt>3600000){this.store.prune();this.prunedAt=Date.now();}
    if(this.store.hasActiveDevices()&&this.collect){
     const values=await this.collect();
     this.observer.observe(values.flatMap(value=>this.desktop.preferRoom(value)??[]));
    }
    if(!this.closed)await this.dispatcher.flush();
   }catch{/* Private background recovery retries on the next hint/timer, never runs a task. */}
  })();
  try{await this.running;}finally{this.running=null;}
 }
 private retireRevoked(){for(const device of this.store.subscribedDevices())if(!this.ownerActive(device.owner))this.store.unsubscribe(device.owner,device.deviceId);}
 async subscribe(owner:string,id:string,subscription:unknown,basePath:string){this.retireRevoked();this.store.subscribe(owner,id,subscription,basePath);if(!this.store.observation('notification-baseline'))this.store.saveObservation('notification-baseline',{at:new Date().toISOString()});void this.scan();return this.status(owner,id);}
 // Capture each changed workspace row synchronously, before another turn replaces
 // its completion marker. Dispatch still uses the normal subscription and mute rules.
 workspaceChanged(read:()=>AppWorkspaceSession|null,zcodeId?:()=>string){
  if(this.closed)return;
  try{
   if(!this.store.hasActiveDevices()){this.desktop.reset();return;}
   const completion=this.desktop.observe(read(),zcodeId);
   if(!completion)return;
   this.observer.observe([completion]);
   this.schedule();
  }catch{/* Notification failures must not change the delivery receipt. */}
 }
 cancelPersonal(owner:string,deviceId:string){
  if(!this.closed)this.store.cancelPersonal(owner,deviceId);
 }
 personal(owner:string,deviceId:string,alertId:string,at:string){
  if(this.closed||!this.ownerActive(owner))return;
  const key='personal:'+createHash('sha256').update(JSON.stringify([owner,deviceId,alertId])).digest('hex');
  if(this.store.enqueue({key,source:'personal',sessionId:'personal-reminders',title:'到期与价格提醒',runId:alertId,kind:'completed',at},{owner,deviceId}))this.schedule();
 }
 async test(owner:string,deviceId:string,requestId:string){
  if(!this.store.status(owner,deviceId).subscribed||!this.store.status(owner,deviceId).preferences.enabled)throw Object.assign(Error('请先开启这部手机的通知。'),{status:409});
  const key='test:'+createHash('sha256').update(JSON.stringify([owner,deviceId,requestId])).digest('hex'),old=this.store.observation<{at:number;key:string}>('test:'+owner+':'+deviceId),now=Date.now();
  if(old?.key===key)return {accepted:true};if(old&&now-old.at<60000)throw Object.assign(Error('测试通知已提交，请稍候一分钟再测试。'),{status:429});
  this.store.saveObservation('test:'+owner+':'+deviceId,{at:now,key});this.store.enqueue({key,source:'test',sessionId:'notification-test',title:'测试通知',runId:requestId,kind:'completed',at:new Date(now).toISOString()},{owner,deviceId});void this.scan();return {accepted:true};
 }
 async close(){this.closed=true;clearInterval(this.timer);clearTimeout(this.queued);await this.running;this.store.close();}
}
