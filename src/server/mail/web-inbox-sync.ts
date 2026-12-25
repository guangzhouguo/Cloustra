import {isDeepStrictEqual} from 'node:util';
import {webmailSite,type WebmailDocument} from '../../shared/webmail-document.js';
import type {WebmailBody} from '../../shared/webmail.js';
import {sameGmailExcerpt,sameLetter} from '../../shared/webmail-identity.js';
import {webArchiveSchema} from '../../shared/remote/mail.js';
import type {DailyChromeBrowserService} from '../browser/daily-chrome/service.js';
import type {DailyChromeSource} from '../browser/daily-chrome/source.js';
import type {MailService,WebInboxState} from './service.js';
import {inboxHead,inboxStamp,inboxView,inboxViewport,openWebmailLetter,webInboxReader} from './web-inbox-reader.js';

const inbox={qq:'https://mail.qq.com/',gmail:'https://mail.google.com/mail/u/0/#inbox'};
type Provider=keyof typeof inbox;
const inboxOwners=new Set(Object.keys(inbox).flatMap(provider=>[
 'web-inbox-sync:'+provider,'web-inbox-reader:'+provider,'web-inbox-open:'+provider,
]));
type Mail=Pick<MailService,'webArchive'|'mailboxChanged'|'webInbox'>;
export type WebInboxDiagnostics=ReturnType<ReturnType<typeof webInboxReader>['diagnostics']>;
const needsLogin=Symbol(),wrongAccount=Symbol();

// Only the native browser shares the host's signed-in website profile. These
// internal owners cannot collide with chromeOwnerKey's local or paired owners.
export function startWebInboxSync(mail:Mail,{host}:Pick<DailyChromeBrowserService,'host'>,paused=()=>false){
 let closed=false;
 type Opening={id:string;key:string;signal:AbortSignal;pending:Promise<WebmailBody>;onClose?:()=>void};
 const shutdown=new AbortController(),opening=new Map<Provider,Opening>();
 function watch(provider:Provider){
  const owner='web-inbox-sync:'+provider;
  const rooms=()=>mail.webArchive.list().filter(room=>room.provider===provider);
  const reader=webInboxReader(mail,host,provider,inbox[provider],()=>closed||paused());
  let page:DailyChromeSource|undefined,roomId:string|undefined,revision='',head:WebmailDocument|undefined;
  let headDocument='',headUrl='';
  let unsubscribe:(()=>void)|undefined,lastChange=0,repairDeadline=0,failures=0,retryAt=0,due=Infinity;
  let incompleteSince:number|undefined;
  // Health belongs to this live observer, never to the age of a SQL row.
  // No website address or error text leaves the observer.
  let state:WebInboxState='checking',disconnected=false,registered=false;
  function publish(next:WebInboxState,updated=false){
   const notify=updated||state!==next;
   state=next;
   if(notify&&registered&&!closed)mail.mailboxChanged();
  }
  let timer:ReturnType<typeof setTimeout>|undefined,working:Promise<void>|undefined;
  function wake(delay=500){
   if(closed||due<=Date.now()+delay)return;
   clearTimeout(timer);due=Date.now()+delay;
   timer=setTimeout(()=>{
    due=Infinity;
    if(working){wake();return;}
    working=run().catch(async error=>{
     publish(error===needsLogin?'login':error===wrongAccount?'mismatch':'offline');
     const delay=Math.min(300_000,30_000*2**Math.min(failures++,4));
     retryAt=Date.now()+delay;
     await release().catch(()=>{});
     wake(delay);
    }).finally(()=>{working=undefined;});
   },delay);
   timer.unref();
  }
  // A host restart may have recovered a previous background page. Never
  // adopt a recovered page or enumerate the user's interactive tabs.
  async function discardOldPages(){
   if(host.state.connected)for(const old of host.list(owner))if(old!==page)await host.close(owner,old.id);
  }
  async function release(){
   unsubscribe?.();unsubscribe=undefined;
   page=undefined;roomId=undefined;revision='';head=undefined;repairDeadline=0;incompleteSince=undefined;
   await reader.stop();
   await discardOldPages();
  }
  async function run(){
   if(paused()){publish('offline');disconnected=true;await release();wake(30_000);return;}
   const accounts=rooms();
   registered=accounts.length>0;
   if(!registered){
    state='checking';failures=retryAt=0;await release();return;
   }
   if(!host.state.connected||host.state.capabilities?.feedbackProtocol!==1){
    publish('offline');disconnected=true;await release();return;
   }
   if(disconnected||roomId&&!accounts.some(room=>room.id===roomId)){
    disconnected=false;failures=retryAt=0;publish('checking');await release();
   }
   if(retryAt>Date.now()){wake(retryAt-Date.now());return;}
   if(!page){
    await release();
    const guard=()=>{
     if(closed||paused()||!rooms().some(room=>accounts.some(r=>r.id===room.id)))throw Error();
    };
    page=await host.open(owner,inbox[provider],undefined,inboxViewport(provider),guard);
    await discardOldPages(); // open() can complete restoration of a previous owner registry.
    await reader.stop();
    const source=page;
    unsubscribe=page.subscribe(()=>{
     if(source.closed||source.state.error||inboxStamp(source)!==revision)wake(120);
    });
    lastChange=Date.now();wake(120);return;
   }
   if(page.closed||page.state.error)throw Error();
   const observed=inboxStamp(page);
   if(observed!==revision){
    if(webmailSite(provider,page.state.url)==='login')throw needsLogin;
    const doc=inboxView(page,provider,true)?.doc;
    const room=accounts.find(r=>r.address===doc?.address?.toLowerCase());
    if(doc?.state==='login')throw needsLogin;
    if(doc?.address&&!room)throw wrongAccount;
    if(roomId&&room&&room.id!==roomId){publish('checking');await release();wake();return;}
    if(!room||!doc||!inboxHead(doc)){
     // A loading shell, login prompt or empty viewport must never clear SQL.
     incompleteSince??=Date.now();
     if(Date.now()-incompleteSince>=30_000)throw Error();
     wake(2500);return;
    }
    roomId=room.id;
    const prior=mail.webArchive.read(room.id);
    // Keep the archived preview stable across Gmail's two render lengths.
    // A real summary change must still invalidate its body and view receipt.
    const rows=doc.rows.slice(0,20).map(row=>{
     const old=provider==='gmail'&&prior.rows.find(r=>r.key===row.key);
     return old&&sameGmailExcerpt(old,row)?{...row,preview:old.preview}:row;
    });
    // A head observation is not authority to prune older archived letters.
    const truncated=prior.stored>rows.length||prior.rows.some(old=>!rows.some(row=>old.key===row.key));
    const total=doc.total===rows.length&&truncated?undefined:doc.total;
    // Local views affect presentation only. The reader below must see the
    // unmodified live rows, including the provider's own read markers.
    const observation=webArchiveSchema.parse({provider,address:room.address,folder:doc.folder,rows,total});
    const confirmed=doc.confirmedRead??new Set<string>();
    const visible=mail.webArchive.reconcileViews(room.id,observation.rows,confirmed);
    const updated=!isDeepStrictEqual(prior.rows.slice(0,rows.length),visible)||total!==undefined&&total!==prior.total;
    if(updated)mail.webArchive.save(observation,confirmed);
    publish('ready',updated);
    incompleteSince=undefined;
    failures=retryAt=repairDeadline=0;revision=observed;head=doc;lastChange=Date.now();
    headDocument=page.state.documentId;headUrl=page.state.url;
   }else if(repairDeadline){
    if(Date.now()>=repairDeadline)throw Error();
    wake(repairDeadline-Date.now());return;
   }else if(Date.now()-lastChange>=300_000){
    // Ask a silent collector for a fresh projection. Do not navigate or
    // replace the website unless the collector has genuinely stopped.
    repairDeadline=Date.now()+30_000;
    await page.command({kind:'resync'});
    wake(30_000);return;
   }
   const room=accounts.find(r=>r.id===roomId);
   if(head&&room)reader.prepare(room,head,row=>{
    if(!page||page.closed||page.state.error||roomId!==room.id||page.state.documentId!==headDocument||
       page.state.url!==headUrl||!head)return false;
    // A same-document notification can arrive before the coalesced index
    // refresh. Verify this row against the live tree without advancing the
    // observer's revision or accepting a page/account change.
    const live=inboxStamp(page)===revision?head:inboxView(page,provider,true)?.doc;
    if(!live||!inboxHead(live)||live.address?.toLowerCase()!==room.address||
       !live.targets.has(row.key)||!live.confirmedRead?.has(row.key)||
       !live.rows.some(r=>!r.unread&&sameLetter(r,row)))return false;
    return mail.webArchive.read(room.id).rows.some(r=>!r.unread&&sameGmailExcerpt(r,row));
   });
   wake(60_000);
  }
  const status=(id:string):WebInboxState=>state==='ready'&&id!==roomId?'mismatch':state;
  // A foreground inbox after sign-in can shorten backoff, but only a new
  // independent observation may clear the warning. Never replay user input.
  let nextHint=0;
  function recheck(){
   if(closed||disconnected||!retryAt||Date.now()<nextHint)return;
   nextHint=Date.now()+15_000;retryAt=0;wake();
  }
  return {wake,status,recheck,diagnostics:reader.diagnostics,async close(){clearTimeout(timer);await working;await release().catch(()=>{});}};
 }
 const observers={qq:watch('qq'),gmail:watch('gmail')},watchers=Object.values(observers);
 const diagnostics=(provider:Provider)=>observers[provider].diagnostics();
 mail.webInbox={
  diagnostics,
  async open(id,row,guard,signal){
   const check=()=>{
    guard();
    if(closed||paused()||signal.aborted)throw Error('Mailbox unavailable');
   };
   check();
   const room=mail.webArchive.list().find(r=>r.id===id);
   if(!room)throw Error('Mailbox unavailable');
   const active=AbortSignal.any([signal,shutdown.signal]);
   const prior=opening.get(room.provider);
   if(prior){
    // Only a switch to another letter in this room can wait for an
    // already cancelled page to close. Never queue clicks or share results.
    if(!prior.signal.aborted||prior.id!==id||prior.key===row.key||prior.onClose)throw Error('Mailbox unavailable');
    await new Promise<void>(resolve=>{
     const finish=()=>{
      clearTimeout(timer);active.removeEventListener('abort',finish);
      prior.onClose=undefined;resolve();
     };
     const timer=setTimeout(finish,1500);timer.unref();
     prior.onClose=finish;
     active.addEventListener('abort',finish,{once:true});
    });
    check();
    if(opening.has(room.provider))throw Error('Mailbox unavailable');
   }
   // A fresh reader rechecks this request's SQL selection before opening.
   const pending=openWebmailLetter(mail,host,room,inbox[room.provider],row,check,active);
   const entry:Opening={id,key:row.key,signal:active,pending};
   opening.set(room.provider,entry);
   try{
    const message=await pending;
    check();
    return message;
   }finally{opening.delete(room.provider);entry.onClose?.();}
  },
  state:room=>closed?'offline':observers[room.provider].status(room.id),
  recheck:provider=>observers[provider].recheck(),
 };
 const changed=()=>{for(const watcher of watchers)watcher.wake();};
 const unsubscribe=host.port.onConnection(changed);
 changed();
 return {changed,diagnostics,
  isSource:(id:string)=>!closed&&host.ownedBy(id,inboxOwners),
  async close(){
   closed=true;shutdown.abort();unsubscribe();
   await Promise.allSettled([...opening.values()].map(entry=>entry.pending));
   await Promise.all(watchers.map(w=>w.close()));
  }};
}
