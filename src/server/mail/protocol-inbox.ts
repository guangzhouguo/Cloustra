import type {MailMessage,MailMessageSummary} from '../../shared/mail.js';
import type {MailStore} from './store.js';
import {MailGrantRejected} from './oauth.js';
import type {InboxSink,InboxSnapshot,MailConnection,MailTransport,StoredMailAccount} from './types.js';

export const INBOX_PAGE_SIZE=20;

/** One serial queue per observer. A failed body never delays a different UID. */
export class InboxBodies {
 private retries=new Map<string,{at:number;delay:number}>();
 async fetch(sink:InboxSink,missing:MailMessageSummary[],read:(item:MailMessageSummary)=>Promise<MailMessage>,interrupted?:()=>boolean){
  for(const id of this.retries.keys())if(!missing.some(row=>row.id===id))this.retries.delete(id);
  for(const item of missing){
   if(sink.signal.aborted||interrupted?.())break;
   const retry=this.retries.get(item.id);
   if(retry&&retry.at>Date.now())continue;
   try{
    const transfer=read(item).then(message=>sink.body(message));
    sink.fetching?.(item,transfer);
    await transfer;
    this.retries.delete(item.id);
   }catch{
    const delay=Math.min(300_000,(retry?.delay??15_000)*2);
    this.retries.set(item.id,{at:Date.now()+delay,delay});
   }
  }
 }
 nextDelay(period:number){
  return Math.min(period,...Array.from(this.retries.values(),retry=>Math.max(0,retry.at-Date.now())));
 }
}

type SyncStatus={state:'starting'|'ready'}|{state:'retrying';retryAt:string}|{state:'needs-login';message:string};
interface Job {
 status:SyncStatus;
 controller:AbortController;
 initial:Promise<void>;
 fetching?:{folder:string;id:string;done:Promise<void>};
 timer?:ReturnType<typeof setTimeout>;
 progress?:ReturnType<typeof setTimeout>;
 failures:number;
}

/** One account, one observer. The observer never sends, changes flags, or imports attachments. */
export class ProtocolInbox {
 private jobs=new Map<string,Job>();
 constructor(private store:MailStore,private transport:MailTransport,
  private connect:(account:StoredMailAccount)=>Promise<MailConnection>,
  private run:(work:()=>Promise<void>)=>Promise<void>,
  private changed:()=>void){}
 status(id:string):SyncStatus|undefined{
  const job=this.jobs.get(id);
  return job?{...job.status}:undefined;
 }
 initial(id:string){return this.jobs.get(id)?.initial;}
 fetching(account:string,folder:string,id:string){
  const active=this.jobs.get(account)?.fetching;
  return active?.folder===folder&&active.id===id?active.done:undefined;
 }
 private publish(job:Job){
  clearTimeout(job.progress);job.progress=undefined;
  this.changed();
 }
 bodySaved(account:string){
  const job=this.jobs.get(account);
  if(!job||job.progress)return;
  // The index is published immediately. Coalesce body commits so the UI
  // receives a final count even when the next index poll is unchanged.
  job.progress=setTimeout(()=>this.publish(job),1000);
  job.progress.unref?.();
 }
 start(account:StoredMailAccount){
  if(this.jobs.has(account.id)||account.status!=='ready')return;
  let release!:()=>void;
  const initial=new Promise<void>(resolve=>{release=resolve;});
  const job:Job={controller:new AbortController(),failures:0,initial,status:{state:'starting'}};
  this.jobs.set(account.id,job);
  const {signal}=job.controller;
  const bodies=new InboxBodies();
  // Until the first committed inbox, coalesce the initial UI read with this
  // connection. A slow provider cannot hold the fallback indefinitely.
  const timer=setTimeout(release,12_000);
  timer.unref?.();
  const ready=()=>{clearTimeout(timer);release();};
  signal.addEventListener('abort',ready,{once:true});
  const observe=async()=>{
   try{
    await this.run(async()=>{
     signal.throwIfAborted();
     const connection=await this.connect(account);
     signal.throwIfAborted();
     const valid=()=>{signal.throwIfAborted();return this.store.assertAccount(account.id,account.revision);};
     const sink:InboxSink={
      signal,previous:this.store.inbox(account),
      save:(snapshot:InboxSnapshot)=>{
       const current=valid();
       const old=this.store.inbox(account);
       const missing=this.store.putInbox(account,snapshot);
       const recovering=job.status.state==='retrying'||job.status.state==='needs-login';
       if(current.status==='needs-login'&&account.provider==='gmail')this.store.setLoginStatus(account);
       job.status={state:'ready'};
       job.failures=0;ready();
       if(!old||old.folderId!==snapshot.folderId||old.page.cursor!==snapshot.page.cursor||JSON.stringify(old.page.items)!==JSON.stringify(snapshot.page.items)||
          JSON.stringify(old.folders)!==JSON.stringify(snapshot.folders)){
        this.store.clearCache(account.id);
        this.publish(job);
       }else if(recovering)this.publish(job);
       return missing;
      },
      body:message=>{valid();if(this.store.putInboxBody(account,message))this.bodySaved(account.id);},
      fetching:(item,done)=>{
       const clear=()=>{if(job.fetching?.done===done)job.fetching=undefined;};
       job.fetching={folder:item.folderId,id:item.id,done};
       void done.then(clear,clear);
      },
     };
     if(this.transport.watchInbox&&account.provider!=='outlook')return this.transport.watchInbox(connection,sink);
     const folders=await this.transport.folders(connection);
     const folderId=folders.find(f=>f.role==='inbox')?.id;
     if(!folderId)throw Error('Missing inbox');
     valid();
     const page=await this.transport.messages(connection,{folderId,limit:INBOX_PAGE_SIZE});
     const missing=sink.save({folders,folderId,page});
     await bodies.fetch(sink,missing,row=>{
      valid();
      return this.transport.message(connection,folderId,row.id);
     });
    });
   }catch(error){
    if(signal.aborted)return;
    if(error instanceof MailGrantRejected){
     // Recheck only OAuth grants, whose invalid token is filtered locally.
     // Password observers resume explicitly after the new grant is verified.
     if(error.rejectedBy==='refresh'&&account.authMethod==='oauth2'){
      job.timer=setTimeout(observe,300_000);
      job.timer.unref?.();
     }
     if(job.status.state!=='needs-login'){
      if(account.provider==='qq'||account.provider==='gmail')this.store.setLoginStatus(account,error.message);
      job.status={state:'needs-login',message:error.message};
      this.publish(job);
     }
     return;
    }
    job.failures++;
   }finally{ready();}
   if(signal.aborted)return;
   const delay=job.failures?Math.min(300_000,5_000*2**Math.min(6,job.failures-1)):bodies.nextDelay(60_000);
   job.timer=setTimeout(observe,delay);
   job.timer.unref?.();
   if(job.failures){
    job.status={state:'retrying',retryAt:new Date(Date.now()+delay).toISOString()};
    this.publish(job);
   }
  };
  void observe();
 }
 stop(id:string){
  const job=this.jobs.get(id);
  if(job){this.jobs.delete(id);clearTimeout(job.timer);clearTimeout(job.progress);job.controller.abort();}
 }
 close(){for(const id of this.jobs.keys())this.stop(id);}
}
