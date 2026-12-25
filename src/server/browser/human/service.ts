import {randomUUID,createHash} from 'node:crypto';
import type {AgentBrowserCommand,SessionPage,HumanRuntime,HumanRuntimeFactory,NativeExchange} from '../../../shared/human-browser.js';
import type {PageRegistry} from '../../native-browser/page-registry.js';
import {HumanBrowserStore,type StoredHumanTask} from './store.js';
import {NativeBrowserBroker} from './broker.js';
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
interface Live {
 runtime:HumanRuntime;tail:Promise<unknown>;
 promptedAt:number;promptId?:string;requests:Set<string>;loginHandoff?:boolean;
}
export interface HumanServiceOptions {
 directory:string;factory?:HumanRuntimeFactory;pages?:Pick<PageRegistry,'homePage'|'returnRevision'>;
 onChange?:()=>void;onHostJob?:()=>void;activeSession?:(sessionId:string)=>boolean;
}
export class HumanBrowserService {
 private store:HumanBrowserStore;
 private live=new Map<string,Live>();
 private opens=new Map<string,{hash:string;work:Promise<{taskId:string;taskToken:string}>}>();
 private closed=false;
 private linkIds='';
 private broker=new NativeBrowserBroker({onHostJob:()=>this.options.onHostJob?.()});
 constructor(private options:HumanServiceOptions){this.store=new HumanBrowserStore(options.directory);}
 exchange(owner:string,input:NativeExchange){
  const check=input.verifyLogin;
  if(!check)return this.broker.exchange(owner,input,true);
  // The desktop checks the live broker queue directly. A renderer-supplied
  // job alone must never unlock a local credential, even with a valid lease.
  const task=this.store.tasks.find(t=>t.id===check.taskId),live=this.live.get(check.taskId);
  const valid=!!(!input.result&&!input.lostTasks&&task&&live?.loginHandoff&&
   this.broker.pendingLogin(owner,input.clientId,check)&&live.runtime.clientId===input.clientId&&
   live.runtime.info().pageId===check.pageId&&this.loginReady(task,live,check));
  return {valid,job:null,ack:undefined};
 }
 private loginReady(task:StoredHumanTask,live:Live,check:{sessionId:string;origin:string}){
  const info=live.runtime.info(),page=this.options.pages?.homePage(info.pageId);
  return !task.closed&&live.runtime.alive()&&task.sessionId===check.sessionId&&this.options.activeSession?.(check.sessionId)&&
   info.origin===check.origin&&!!page&&!page.away&&!page.transferring;
 }
 clients(){return {clients:this.broker.list()};}
 private notify(){
  this.linkIds=this.list().map(page=>page.id).join(',');
  this.options.onChange?.();
 }
 private changed(){this.store.save();this.notify();}
 private task(id:string,token:string){
  const t=this.store.tasks.find(t=>t.id===id);
  if(!t||!this.store.authorized(id,token))throw fail('任务网页权限无效。',403);
  return t;
 }
 private running(t:StoredHumanTask){
  const l=this.live.get(t.id);
  if(t.closed||!l?.runtime.alive())throw fail('原网页已关闭。',410);
  return l;
 }
 async open(input:{requestId:string;label:string;url:string;sessionId?:string;clientId?:string}){
  if(this.closed)throw fail('浏览器任务服务已停止。',503);
  const url=new URL(input.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw fail('仅支持 HTTP 或 HTTPS 网页。',400);
  const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex'),old=this.store.tasks.find(t=>t.openId===input.requestId);
  const opening=this.opens.get(input.requestId);if(opening){if(opening.hash!==hash)throw fail('请求编号已被其他任务使用。');return opening.work;}
  if(old){if(old.openHash!==hash)throw fail('请求编号已被其他任务使用。');this.running(old);return {taskId:old.id,taskToken:this.store.token(old.id)};}
  for(const [id,l] of this.live)if(!l.runtime.alive())this.live.delete(id);
  if(this.store.tasks.length>=500)this.store.prune(id=>this.live.has(id),key=>this.opens.has(key));
  const work=(async()=>{const taskId=randomUUID();
   this.store.tasks.push({id:taskId,openId:input.requestId,openHash:hash,label:input.label,sessionId:input.sessionId,closed:false});this.changed();
   const promptedAt=this.options.pages?.returnRevision??0;
   const runtime=await (this.options.factory??this.broker.factory)({taskId,url:input.url,clientId:input.clientId});
   if(this.closed){await runtime.close();throw fail('浏览器任务服务已停止。',503);}
   this.live.set(taskId,{runtime,tail:Promise.resolve(),promptedAt,requests:new Set()});
   this.changed();return {taskId,taskToken:this.store.token(taskId)};
  })();this.opens.set(input.requestId,{hash,work});try{return await work;}finally{this.opens.delete(input.requestId);}
 }
 async agent(taskId:string,token:string,command:AgentBrowserCommand){
  const t=this.task(taskId,token),l=this.running(t);
  const work=l.tail.catch(()=>{}).then(async()=>{
   this.running(t);
   if(l.loginHandoff)throw fail('此标签已交给本人处理登录，请在原设备核对。');
   if(command.kind==='websiteLogin'){
    if(!this.loginReady(t,l,command))throw fail('请核对原会话、任务标签及完整 HTTPS 来源。');
    // Fence queued commands even if the desktop fills the form but its
    // acknowledgement is lost. Never resume automation on this tab.
    l.loginHandoff=true;
    try{await l.runtime.act(command);}
    catch{throw fail('代填未确认。请本人在原设备核对登录页、可信设备和网站授权，多个账号请手动选择。');}
    finally{if(!t.closed&&l.runtime.alive())this.requestHuman(taskId,token,randomUUID());}
    return {applied:true,humanRequired:true};
   }
   if(command.kind==='read')return l.runtime.read();
   await l.runtime.act(command);return {applied:true};
  });
  l.tail=work;return work;
 }
 // A new request can surface the same tab again. Replaying a request after
 // its return must not bring the old prompt back.
 requestHuman(taskId:string,token:string,requestId:string){
  const live=this.running(this.task(taskId,token));
  if(!live.requests.has(requestId)){
   live.requests.add(requestId);
   live.promptedAt=this.options.pages?.returnRevision??0;
   live.promptId=randomUUID();
   this.notify();
  }
  return this.status(taskId,token);
 }
 status(taskId:string,token:string){
  const task=this.task(taskId,token),runtime=this.live.get(task.id)?.runtime;
  const open=!task.closed&&!!runtime?.alive();
  const page=open&&runtime?this.options.pages?.homePage(runtime.info().pageId):undefined;
  return {taskId,closed:!open,available:open&&!page?.away&&!page?.transferring,away:!!page?.away};
 }
 // Publication may arrive after the open command. Wake sessions only when
 // their shortcuts change, never for every title or navigation event.
 directoryChanged(){
  const next=this.list().map(page=>page.id).join(',');
  if(this.linkIds!==next){this.linkIds=next;this.options.onChange?.();}
 }
 list(){
  const links:SessionPage[]=[];
  for(const t of this.store.tasks){
   if(!t.sessionId||t.closed)continue;
   const live=this.live.get(t.id);
   if(!live?.runtime.alive())continue;
   const page=this.options.pages?.homePage(live.runtime.info().pageId);
   if(!page||(page.lastReturn??0)>live.promptedAt)continue;
   links.push({id:page.id,sessionId:t.sessionId,label:t.label,promptId:live.promptId});
  }
  return links.reverse();
 }
 async closeTask(taskId:string,token:string){
  const task=this.task(taskId,token),live=this.live.get(taskId);
  if(live){
   const work=live.tail.catch(()=>{}).then(async()=>{
    if(live.runtime.alive())await live.runtime.close();
    task.closed=true;this.live.delete(taskId);this.changed();
   });
   live.tail=work;await work;
  }
  return {closed:true};
 }
 async close(){
  this.closed=true;this.broker.close();this.live.clear();
  // The ordinary browser restores its own tabs. Never close them on service shutdown.
 }
}
