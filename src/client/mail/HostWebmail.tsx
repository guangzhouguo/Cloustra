import {uiText} from '../language';
import {computerStorageKey} from '../computer-scope';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {createWebmailHistory} from '../../../native/desktop/webmail-history.mjs';
import {createPortal} from 'react-dom';
import {ChromeBrowser,type ChromeSession} from '../chrome-browser/ChromeBrowser';
import type {WebmailAccount,WebmailProvider,WebmailRequest,WebmailRow} from '../webmail-bridge';
import {readWebmailDocument,webmailSite,type WebmailDocument} from './webmail-document';
import {webmailNames,type HostRoom,type HostArchive,type MailDirectory} from './useMailAccounts';
import {WebmailMailbox} from './WebmailMailbox';

import type {HostPickup} from './HostMailbox';
import {bindMailbox,isMailGroup,sameLetter,verifiedLetter,webSnapshot,writeQueue} from './webmail-save';
import {apiDelete,apiPost,captureAccessCheck} from '../api';

const inbox={qq:'https://mail.qq.com/',gmail:'https://mail.google.com/mail/u/0/#inbox'};
type Props={preparing?:boolean;onPresented?:(ready:true)=>void;compact?:boolean;openLive?:()=>void;room:HostRoom;pickup?:HostPickup;website?:{archive:HostArchive;row?:WebmailRow;compose?:boolean};archiveEnabled:boolean;onSaved:(value:HostArchive)=>void;onRemove:(room:HostRoom)=>void;updateRoom:MailDirectory['updateRoom']};
type View=ReturnType<ChromeSession['getSnapshot']>;
function owned(view:View,id:string,provider:WebmailProvider){
 const tab=view.tabs.find(t=>t.tabId===id);
 return tab?.leaseId&&!tab.interaction&&!tab.pending&&webmailSite(provider,tab.url)!=='unknown'?tab:undefined;
}
function read(session:ChromeSession,id:string,provider:WebmailProvider,limit?:number,renderOnly=false){
 const view=session.getSnapshot(),tab=owned(view,id,provider);
 if(!tab||view.selected!==id||(!renderOnly&&(view.status!=='ready'||view.busy||view.pending)))return;
 // The catalog's loading flag can outlive a fully synchronized document.
 // Validate the current immutable document and origin before using its tree.
 const snapshot=session.readDocument({renderOnly});
 // An initial URL with an empty body is not a synchronized mailbox.
 if(snapshot.projection?.canonical===false||!snapshot.nodes.some(n=>
    n.tag!=='body'||n.children?.length||n.text?.trim()))return;
 if(snapshot.documentId!==tab.documentId||webmailSite(provider,snapshot.url)!==webmailSite(provider,tab.url)||
    new URL(snapshot.url).origin!==new URL(tab.url).origin)return;
 return readWebmailDocument(provider,snapshot,limit);
}
function empty(room:HostRoom):WebmailAccount{
 return {id:room.id,provider:room.provider,address:'',state:'login',rows:[],note:'',folder:'收件箱',updatedAt:0,next:false,previous:false};
}
function accountFor(room:HostRoom,doc:WebmailDocument,previous:WebmailAccount):WebmailAccount{
 const next=empty(room);
 if(doc.state==='unknown'&&doc.address&&doc.address===previous.address&&previous.rows.length){
  return {...previous,state:'unknown',collecting:false,message:undefined,note:'暂时无法更新，已保留上次同步的邮件。'};
 }
 if(doc.state==='login'||doc.state==='unknown')return {...next,state:doc.state,note:doc.state==='unknown'?'暂未识别此页面，请在官网中打开收件箱。':''};
 const retain=doc.state==='message'&&doc.address===previous.address;
 return {...next,state:doc.state,address:doc.address||'',folder:doc.folder||(retain?previous.folder:''),
  hasMore:retain?previous.hasMore:doc.hasMore,total:doc.total??(retain||doc.scroll&&doc.address===previous.address&&doc.folder===previous.folder?previous.total:undefined),rows:retain&&!doc.rows.length?previous.rows:doc.rows,message:doc.message,previous:!!doc.previous,next:!!doc.next,updatedAt:Date.now()};
}

export default function HostWebmail(props:Props){
 const [session,setSession]=useState<ChromeSession>();
 const [bar,setBar]=useState<HTMLDivElement|null>(null);
 const [bound,setBound]=useState('');
 const shown=!props.pickup&&!props.compact;
 const show=useCallback(()=>props.openLive?.(),[props.openLive]);
 const [rendered,setRendered]=useState(''),[revision,setRevision]=useState(0);
 const remount=useCallback(()=>{setRendered('');setRevision(n=>n+1);},[]);
 const {provider}=props.room;
 const [owner]=useState(()=>bindMailbox(props.room,props.website?.archive));
 // Check the current replica before mounting its surface, not only when
 // the debounced inbox reader consumes it. Reuse the check for this view.
 const checked=useRef<{view:View;allowed:boolean}|undefined>(undefined);
 const allowed=useCallback((url:string)=>{
  if(!session||!bound)return false;
  const view=session.getSnapshot();
  if(view.selected!==bound||!owned(view,bound,provider)||webmailSite(provider,url)==='unknown')return false;
  if(!owner.pinned())return true;
  if(checked.current?.view===view)return checked.current.allowed;
  try{
   const doc=read(session,bound,provider,1,true);
   const allowed=doc?.state==='login'||owner.matches(doc?.address);
   checked.current={view,allowed};
   return allowed;
  }catch{return false;}
 },[session,bound,provider,owner]);
 return <>
  <section className="mail-host-site" data-preparing={props.preparing||undefined} data-inline={!props.pickup||undefined} data-qq-pickup={props.pickup&&provider==='qq'?true:undefined} role="region" aria-label={webmailNames[provider]+uiText('官网')} inert={!shown} aria-hidden={!shown}>

   <div ref={setBar}/>
   <ChromeBrowser homepage website={allowed} websiteRevision={revision} onWebsiteRendered={setRendered} active online onSession={setSession}/>
  </section>
  {session&&bar&&<Sync {...props} owner={owner} rendered={rendered} remount={remount} bar={bar} session={session} bound={bound} bind={setBound} show={show} shown={shown}/>}
 </>;
}
type SyncProps=Props&{owner:ReturnType<typeof bindMailbox>;rendered:string;remount:()=>void;bar:HTMLDivElement;session:ChromeSession;bound:string;bind:(id:string)=>void;show:()=>void;shown:boolean};
function Sync({website,pickup,preparing,onPresented,owner,archiveEnabled,onSaved,onRemove,rendered,remount,bar,room,updateRoom,session,bound,bind,show,shown}:SyncProps){
 const {id,provider}=room;
 const state=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot);
 const [account,setAccount]=useState<WebmailAccount>(()=>({...empty(room),state:'syncing'})),[failed,setFailed]=useState(false);
 const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
 const [history]=useState(createWebmailHistory);
 const [writer]=useState(()=>writeQueue(pickup?.previous));
 const splitView=useRef<{account:WebmailAccount;rows:WebmailRow[]}|undefined>(undefined);
 const [saveError,setSaveError]=useState(false);
 const opened=useRef(false),closing=useRef(false);
 const [blocked,setBlocked]=useState<''|'mismatch'|'pending'>('');
 const saved=useCallback((value:HostArchive)=>{
  owner.record(value);onSaved(value);setSaveError(false);
 },[owner,onSaved]);
 const selected=useRef<{row:WebmailRow;address:string}|undefined>(undefined);
 const reader=useRef<AbortController|undefined>(undefined);
 useEffect(()=>()=>reader.current?.abort(),[]);
 // The browser drives the visible mailbox. Index only a verified inbox,
 // never a search, a different account, or a login form. A provider's
 // unread markers remain authoritative, including after "mark unread".
 useEffect(()=>{
  if(pickup||!archiveEnabled||closing.current||!owner.matches(account.address))return;
  let candidate=account;
  if(account.state==='message'&&account.message){
   const body=account.message;
   const matches=account.rows.flatMap(row=>{
    const message=verifiedLetter(account.rows,row,body);
    return message?[{row,message}]:[];
   });
   if(matches.length!==1)return;
   candidate={...account,message:matches[0].message};
  }
  const snapshot=webSnapshot(candidate);
  if(snapshot)writer.submit(snapshot,saved,()=>setSaveError(true),
   splitView.current?.account===account?splitView.current.rows:undefined);
 },[account,archiveEnabled,owner,saved,writer,pickup]);
 const rewind=useRef(false);
 const [pulse,wake]=useState(0);
 useEffect(()=>{
  const resume=()=>{if(!document.hidden)wake(n=>n+1);};
  document.addEventListener('visibilitychange',resume);
  return ()=>document.removeEventListener('visibilitychange',resume);
 },[]);
 const [opening,setOpening]=useState(false);
 const latest=useRef(account),misses=useRef(0);
 const temporary=useRef<(()=>Promise<void>)|undefined>(undefined);
 const release=useCallback(async()=>{
  const close=temporary.current;
  temporary.current=undefined;
  await close?.();
 },[]);
 const mounted=useRef(false);
 useLayoutEffect(()=>{
  mounted.current=true;
  return ()=>{mounted.current=false;reader.current?.abort();void release();};
 },[release]);
 const started=useRef(false),last=useRef('');
 // A room restored from SQL has no record in useMailAccounts.rooms. Only
 // remember an opaque tab handle on this device. Recheck the live lease,
 // current provider and account every time, even after a page reload.
 const tabKey=room.archive?computerStorageKey('mail.tab.'+room.archive.id):undefined;
 useEffect(()=>{
  if(!pickup&&tabKey&&bound)try{sessionStorage.setItem(tabKey,bound);}catch{/* optional */}
 },[tabKey,bound,pickup]);
 const current=owned(state,bound,provider);
 const [synced,setSynced]=useState('');
 const unavailable=state.status==='unavailable'||state.status==='offline';
 const mismatch=!!bound&&state.status==='ready'&&!state.busy&&(!current||state.selected!==bound);

 const problem=unavailable||mismatch||failed||!!state.error||!!state.setupMessage||!!current?.error;
 const documentId=current?.documentId;
 const waiting=shown&&!problem&&(!documentId||rendered!==documentId||synced!==documentId);
 // Keep the SQL inbox visible until the current, verified document has painted.
 useLayoutEffect(()=>{
  if(preparing&&shown&&!problem&&!waiting&&!blocked&&current?.documentId===rendered)onPresented?.(true);
 },[preparing,shown,problem,waiting,blocked,current,rendered,onPresented]);
 const attempted=useRef('');
 // Only replace a stuck renderer when the host document has arrived.
 // A slow stream is not a load failure and must not be restarted mid-flight.
 useEffect(()=>{
  if(!waiting||!documentId||synced!==documentId||rendered===documentId||state.busy||state.status!=='ready'||attempted.current===documentId)return;
  const timer=setTimeout(()=>{
   attempted.current=documentId;
   remount();
  },5500);
  return ()=>clearTimeout(timer);
 },[waiting,documentId,rendered,synced,remount,state.status,state.busy]);

 // Bind only the page created by this request, or this room's own surviving lease.
 useEffect(()=>{
  if(started.current||state.status!=='ready'||state.busy||bound)return;
  started.current=true;
  let handle=room.tabId;
  if(!pickup&&tabKey)try{handle=sessionStorage.getItem(tabKey)??handle;}catch{/* optional */}
  const saved=!pickup&&handle&&owned(state,handle,provider);
  const enter=async()=>{
   if(saved){await session.selectTab(saved.tabId);}
   else await session.open(inbox[provider],undefined,requestId);
   const view=session.getSnapshot(),tabId=view.selected;
   if(!tabId||view.error||(saved&&saved.tabId!==tabId)||!owned(view,tabId,provider)){setFailed(true);return;}
   if(pickup){
    if(state.tabs.some(t=>t.tabId===tabId)){setFailed(true);return;}
    const lease=owned(view,tabId,provider)!.leaseId,guard=captureAccessCheck();
    temporary.current=async()=>{
     const latest=session.getSnapshot();
     if(latest.selected!==tabId||owned(latest,tabId,provider)?.leaseId!==lease)return;
     // Detached cleanup must not share the unmounting viewer's abort
     // controller. Never take over a tab, select another, or retry a close.
     try{
      guard();
      await apiPost('/api/browser/chrome/tabs/close',{tabId,requestId:crypto.randomUUID()},5000);
     }catch{/* The host may have disconnected or already closed the page. */}
    };
   }else if(!id.startsWith('archive:'))updateRoom(id,{tabId});
   if(!mounted.current){await release();return;}
   bind(tabId);
  };
  void enter().catch(()=>setFailed(true));
 },[state,session,bound,room,id,provider,requestId,bind,updateRoom,pickup,release]);

 useEffect(()=>{
  if(unavailable||mismatch||failed){
   if(unavailable&&!mismatch&&!failed&&latest.current.address&&latest.current.rows.length){
    last.current='';
    if(latest.current.state==='list'){
     latest.current={...latest.current,state:'offline',collecting:false,note:'所选主机暂时离线，已保留当前列表。'};
     setAccount(latest.current);
    }
    return;
   }
   last.current='';history.reset();
   latest.current=empty(room);setAccount(latest.current);
   return;
  }
  if(!bound||state.status!=='ready'||state.busy||state.pending||document.hidden)return;
  let recheck:ReturnType<typeof setTimeout>|undefined;
  const timer=setTimeout(()=>{
   let doc:WebmailDocument|undefined;
   try{doc=read(session,bound,provider,history.limit());}catch{/* Provider document is changing. */}
   if(!doc){
    setSynced('');
    if(misses.current++<8)recheck=setTimeout(()=>wake(n=>n+1),600);
    else if(latest.current.collecting){
     history.pause();last.current='';
     latest.current={...latest.current,collecting:false,note:'暂时无法加载旧邮件，请重试。'};
     setAccount(latest.current);
    }
    return;
   }
   setSynced(state.tabs.find(t=>t.tabId===bound)?.documentId??'');
   misses.current=0;
   if(opening)return;
   if(doc.state!=='login'&&(doc.state!=='unknown'||owner.pinned())&&!owner.check(doc.address)){
    history.reset();last.current='';selected.current=undefined;
    if(latest.current.address){latest.current=empty(room);setAccount(latest.current);}
    // Empty shells precede QQ/Gmail identity. Never dismiss the site while waiting.
    setBlocked(doc.address?'mismatch':'pending');
    return;
   }
   setBlocked('');
   if(rewind.current&&doc.state==='list'&&!shown){
    rewind.current=false;
    if(doc.scroll&&doc.scroll.top>0&&doc.address&&!state.error&&
       session.dispatch({kind:'scroll',mailList:true,nodeId:doc.scroll.nodeId,top:0,left:0})){
     recheck=setTimeout(()=>wake(n=>n+1),850);
     return;
    }
   }
   const {targets,...content}=doc;
   const stamp=JSON.stringify(content);
   const changed=stamp!==last.current;
   if(!changed&&!latest.current.collecting)return;
   last.current=stamp;
   const {snapshot,advance}=history.accept(doc);
   // The tab stays on the selected host. Move only its inbox viewport,
   // with no synthetic clicks, and only while the website is hidden.
   const next=accountFor(room,snapshot,latest.current);
   // In a split view the website can change flags in the visible list
   // while keeping the message pane open. Prefer those live flags.
   splitView.current=undefined;
   if(shown&&doc.state==='message'&&doc.rows.length&&doc.folder===next.folder){
    splitView.current={account:next,rows:doc.rows};
    const live=new Map(doc.rows.map(row=>[row.key,row]));
    next.rows=next.rows.map(old=>{
     const row=live.get(old.key);
     return row&&sameLetter(row,old)?row:old;
    });
   }
   if(snapshot.state==='message'&&snapshot.message&&snapshot.address&&selected.current?.address===snapshot.address){
    const body=verifiedLetter(next.rows,selected.current.row,snapshot.message);
    if(body)next.message=body;
   }else if(snapshot.state==='login'||snapshot.address&&selected.current?.address!==snapshot.address)selected.current=undefined;
   const scroll=doc.scroll;
   if(advance!==undefined&&(shown||state.error)){
    // Do not advance a visible site. Resume collection on returning to the
    // post office, even when the replica itself hasn't changed.
    last.current='';
    if(state.error){history.pause();next.note='暂时无法加载旧邮件，请重试。';}
   }
   if(!shown&&!opening&&advance!==undefined&&scroll&&doc.state==='list'&&doc.address&&!state.error){
    const accepted=session.dispatch({kind:'scroll',mailList:true,nodeId:scroll.nodeId,top:advance,left:0});
    if(accepted){
     next.collecting=true;
     recheck=setTimeout(()=>wake(n=>n+1),850);
    }else{
     history.pause();next.note='暂时无法加载旧邮件，请重试。';
    }
   }
   if(!changed&&next.collecting===latest.current.collecting)return;
   latest.current=next;setAccount(next);
   if(next.address&&next.address!==room.address)updateRoom(id,{address:next.address});
  },synced===documentId?120:0);
  return ()=>{clearTimeout(timer);clearTimeout(recheck);};
 },[state,session,bound,provider,room,updateRoom,id,unavailable,mismatch,failed,show,shown,opening,history,pulse,owner,website,synced,documentId]);

 const retry=()=>{
  last.current='';misses.current=0;history.reset();started.current=false;setFailed(false);bind('');show();
  if(mismatch)setRequestId(crypto.randomUUID());
  session.reconnect();
 };
 const request=async(input:WebmailRequest)=>{
  if(!('id' in input)||input.id!==id)throw Error();
  const view=session.getSnapshot(),tab=owned(view,bound,provider);
  if(input.action==='remove'){
   if(owner.pinned()&&!owner.matches(read(session,bound,provider)?.address))throw Error();
   if((owner.archive()||archiveEnabled&&owner.pinned())&&!window.confirm(uiText('同时删除这个邮箱在主机保存的网页归档和正文？官网邮件不受影响。取消将保留连接和归档。')))return [account];
   if(tab&&view.selected===bound){
    await session.closeTab(bound);
    if(session.getSnapshot().managementError)throw Error();
   }
   closing.current=true;
   try{
    await writer.flush();
    const archive=owner.archive();
    if(archive)await apiDelete('/api/mail/web-rooms/'+encodeURIComponent(archive.id),{});
    onRemove({...room,archive});return [];
   }catch(error){closing.current=false;throw error;}
  }
  if(input.action==='show'){
   if(failed||mismatch||unavailable)retry();else show();
   return [account];
  }
  if(!tab||view.selected!==bound||!owner.matches(account.address))throw Error();
  if(input.action==='refresh'){
   if(!owner.matches(read(session,bound,provider)?.address))throw Error();
   history.reset();rewind.current=true;last.current='';
   if(!session.reload())throw Error();
   return [account];
  }
  if(input.action==='older'){
   if(!account.hasMore||latest.current.collecting)return [account];
   const page=read(session,bound,provider,history.limit());
   if(!page||!owner.matches(page.address)||page.state==='login'||page.state==='unknown')throw Error();
   if(page.state==='message'){
    // Wait for the actual list before granting a new batch. A stale reader
    // snapshot would otherwise pause the just-requested scroll.
    setOpening(true);
    try{
     const inboxId=page.targets.get('inbox');
     if(!(inboxId===undefined?session.back():session.dispatch({kind:'click',nodeId:inboxId})))throw Error();
     for(let i=0;;i++){
      await new Promise(resolve=>setTimeout(resolve,150));
      const now=session.getSnapshot();
      if(now.selected!==bound||owned(now,bound,provider)?.leaseId!==tab.leaseId)throw Error();
      const live=read(session,bound,provider,history.limit());
      if(live?.state==='login'||live?.address&&live.address!==account.address)throw Error();
      if(live?.state==='list'){if(!owner.matches(live.address))throw Error();break;}
      if(i===23)throw Error();
     }
    }finally{setOpening(false);}
   }
   if(!history.requestMore())throw Error();
   last.current='';misses.current=0;
   latest.current={...account,collecting:true,note:''};
   setAccount(latest.current);wake(n=>n+1);
   return [latest.current];
  }
  const key=input.action==='open'?input.key:input.action;
  if(input.action==='open'){
   const row=account.rows.find(row=>row.key===key);
   if(!row||!account.address)throw Error();
   if(isMailGroup(row)){
    // QQ expands this collection into a list, never into a single letter.
    const live=read(session,bound,provider);
    if(!live||!owner.matches(live.address))throw Error();
    const target=live.targets.get(row.key);
    if(target!==undefined&&live.rows.some(r=>sameLetter(r,row))){
     session.dispatch({kind:'click',nodeId:target});
    }
    show();
    return [account];
   }
   const top=history.position(key),lease=tab.leaseId;
   const controller=new AbortController();
   reader.current?.abort();reader.current=controller;
   setOpening(true);
   try{
    // A queued click is not a completed read. React to actual host snapshots
    // and confirm the chosen letter under the same account and tab lease.
    const body=await new Promise<NonNullable<WebmailAccount['message']>>((resolve,reject)=>{
     let moved=false,returned=false,clicked=false,done=false;
     let unsubscribe=()=>{};
     const finish=(value?:WebmailAccount['message'])=>{
      if(done)return;
      done=true;clearTimeout(timer);unsubscribe();
      if(value)resolve(value);else reject(Error('No matching letter'));
     };
     const timer=setTimeout(()=>finish(),6000);
     controller.signal.addEventListener('abort',()=>finish(),{once:true});
     const check=()=>{
      if(done)return;
      try{
       const now=session.getSnapshot();
       if(now.selected!==bound||owned(now,bound,provider)?.leaseId!==lease||now.status==='offline')return finish();
       const live=read(session,bound,provider);
       if(!live)return;
       if(live.state==='login'||live.address&&live.address!==account.address)return finish();
       if(live.state==='unknown'){if(!clicked&&!returned&&!moved)finish();return;}
       if(!owner.matches(live.address))return finish();
       if(live.state==='message'&&live.message){
        const match=verifiedLetter(account.rows,row,live.message);
        if(match&&live.address===account.address&&(clicked||live.message.key===row.key))return finish(match);
       }
       if(clicked)return;
       // In split view the list remains clickable underneath the reader.
       // Return to the inbox first so its unread flags can be checked again.
       if(pickup&&live.state==='message'){
        if(!returned){
         const nodeId=live.targets.get('inbox');
         returned=true;
         if(!(nodeId===undefined?session.back():session.dispatch({kind:'click',nodeId})))finish();
        }
        return;
       }
       const target=live.targets.get(key);
       if(live.address===account.address&&target!==undefined&&live.rows.some(r=>sameLetter(r,row))){
        // Recheck after scrolling, immediately before the click. A missing
        // unread marker is insufficient to authorize opening a message.
        if(pickup&&(row.unread||live.state!=='list'||!['Inbox','收件箱'].includes(live.folder??'')||
          !live.confirmedRead?.has(key)||!live.rows.some(r=>sameLetter(r,row)&&!r.unread)))return finish();
        clicked=true;
        if(!session.dispatch({kind:'click',nodeId:target}))finish();
       }else if(live.state==='message'&&!returned){
        const nodeId=live.targets.get('inbox');
        returned=true;
        if(!(nodeId===undefined?session.back():session.dispatch({kind:'click',nodeId})))finish();
       }else if(live.state==='list'&&!moved){
        if(top===undefined||!live.scroll||live.address!==account.address)return finish();
        moved=true;
        if(!session.dispatch({kind:'scroll',mailList:true,nodeId:live.scroll.nodeId,top,left:0}))finish();
       }
      }catch{finish();}
     };
     unsubscribe=session.subscribe(()=>queueMicrotask(check));
     check();
    });
    if(controller.signal.aborted)throw Error();
    selected.current={row,address:account.address};
    const next:WebmailAccount={...account,state:'message',note:'',collecting:false,message:body,updatedAt:Date.now()};
    latest.current=next;setAccount(next);
    return [next];
   }finally{
    if(reader.current===controller)reader.current=undefined;
    setOpening(false);
   }
  }
  const doc=read(session,bound,provider);
  if(!doc||!owner.matches(doc.address))throw Error();
  const nodeId=doc.targets.get(key);
  if(input.action==='compose')show();
  if(nodeId!==undefined){
   if(!session.dispatch({kind:'click',nodeId}))throw Error();
   if(input.action==='next'||input.action==='previous'){history.reset();last.current='';}
  }else if(input.action==='inbox'&&doc.state==='message'){
   if(!session.back())throw Error();
  }else show();
  return [account];
 };
 // Archive misses use a fresh, scoped tab. Do not expose the provider
 // surface or navigate a tab already owned by a user. Resolve only once
 // the host has acknowledged the same account and matching message.
 const completing=useRef(false);
 const finishPickup=useCallback(async(ok:boolean)=>{
  if(!pickup||completing.current)return;
  completing.current=true;
  reader.current?.abort();
  await release();
  if(mounted.current)pickup.done(ok);
 },[pickup,release]);
 useEffect(()=>{
  if(!pickup)return;
  const timer=setTimeout(()=>void finishPickup(false),22000+(pickup.batch?.length??0)*6500);
  return ()=>clearTimeout(timer);
 },[pickup,finishPickup]);
 useEffect(()=>{
  if(!pickup||account.state!=='login'&&!blocked)return;
  // A provider's empty app shell does not identify the account. Keep all
  // reads blocked but give it time to paint its inbox before closing the tab.
  const timer=setTimeout(()=>void finishPickup(false),blocked==='pending'?15000:2500);
  return ()=>clearTimeout(timer);
 },[pickup,finishPickup,account.state,blocked]);
 useEffect(()=>{
  if(!pickup||opened.current||completing.current||opening)return;
  if(failed||mismatch||unavailable||state.setupMessage){void finishPickup(false);return;}
  if(account.state!=='list'||account.collecting||!owner.matches(account.address)||blocked)return;
  if(account.folder!=='收件箱'&&account.folder!=='Inbox'){void finishPickup(false);return;}
  const store=async(next:WebmailAccount,row?:WebmailRow)=>{
   const snapshot=webSnapshot(next);
   if(!mounted.current||completing.current||!archiveEnabled||!snapshot||!owner.matches(snapshot.address)||row&&!snapshot.message)throw Error();
   let committed=false;
   writer.submit(snapshot,value=>{
    if(!mounted.current||completing.current)return;
    saved(value);committed=true;
    if(row&&snapshot.message)pickup.onBody?.(row,snapshot.message);
   },()=>{committed=false;});
   await writer.flush();
   return committed;
  };
  const batch=pickup.batch;
  if(batch){
   opened.current=true;
   const collectRecent=async()=>{
    let committed=false;
    const recent=account.rows.slice(0,20);
    for(const row of batch){
     if(!mounted.current||completing.current||document.hidden)break;
     if(row.unread||isMailGroup(row)||!recent.some(r=>sameLetter(row,r)&&!r.unread))continue;
     try{
      const [next]=await request({action:'open',id,key:row.key});
      if(next&&await store(next,row))committed=true;
     }catch{ /* A changed row or missing body must not block the next letter. */ }
    }
    await finishPickup(committed);
   };
   void collectRecent().catch(()=>finishPickup(false));
   return;
  }
  const wanted=pickup.row;
  const found=wanted&&account.rows.some(r=>sameLetter(r,wanted));
  if(!found&&account.hasMore&&account.rows.length<pickup.until&&!account.note){
   void request({action:'older',id}).catch(()=>finishPickup(false));
   return;
  }
  opened.current=true;
  const collect=async()=>{
   if(wanted&&!found)throw Error();
   if(!wanted){
    const keys=new Set(pickup.previous.map(row=>row.key));
    if(!account.rows.some(row=>!keys.has(row.key)))throw Error();
   }
   const next=wanted?(await request({action:'open',id,key:wanted.key}))[0]:account;
   await finishPickup(!!next&&await store(next,wanted));
  };
  void collect().catch(()=>finishPickup(false));
 },[pickup,account,blocked,opening,owner,failed,mismatch,unavailable,state.setupMessage,finishPickup,id,saved,writer,archiveEnabled]);
 useEffect(()=>{
  if(website?.compose&&!opened.current&&!opening&&!blocked&&account.state==='list'&&owner.matches(account.address)){
   opened.current=true;
   void request({action:'compose',id}).catch(()=>show());
   return;
  }
  const wanted=website?.row;
  if(!wanted||opened.current||account.state!=='list'||account.collecting||!owner.matches(account.address))return;
  opened.current=true;
  if(!account.rows.some(row=>sameLetter(row,wanted))){show();return;}
  void request({action:'open',id,key:wanted.key}).then(()=>show(),()=>show());
 },[account,website,owner,id,show,opening,blocked]);
 const recover=()=>{
  if(!current||failed||unavailable||mismatch){retry();return;}
  if(rendered!==current.documentId)remount();
  session.reconnect();
 };
 if(pickup)return null;
 return <>
  {shown&&createPortal(<div className="mail-host-status" role="status">
   {blocked==='mismatch'?<><span>{uiText('主机网页当前账号与这个邮箱不一致，请先在主机切换账号。')}</span>
    <button type="button" onClick={recover}>{uiText('重新连接')}</button></>:<>
   {current&&!mismatch&&!unavailable&&!failed&&current.error?
    <><span>{webmailNames[provider]}{uiText(' 网页未能加载。')}</span><button type="button" disabled={state.busy||!!state.pending} onClick={()=>{
     const view=session.getSnapshot();
     if(view.selected!==bound||!owned(view,bound,provider)||view.busy||view.pending)return;
     if(!session.reload())recover();
    }}>{uiText('重新加载网页')}</button></>:
    problem?<><span>{unavailable||state.setupMessage?uiText('所选主机的浏览器暂不可用。'):uiText('此邮箱网页已关闭、跳转或未能打开。')}</span><button type="button" onClick={recover}>{uiText('重新连接')}</button></>:
    waiting?<><span>{uiText('正在加载 ')}{webmailNames[provider]}{uiText(' 网页…')}</span><button type="button" onClick={recover}>{uiText('重新连接')}</button></>:
    current&&account.state==='login'?<span>{new URL(current.url).hostname} · {uiText('请在官网验证，登录状态保留在所选主机。')}</span>:
    saveError?<span>{uiText('网页邮件尚未存入主机，请刷新收件箱后重试。')}</span>:null}
   </>}
  </div>,bar)}
  {!shown&&(blocked?<p role="alert">{blocked==='mismatch'
   ?uiText('主机网页当前账号与这个邮箱不一致，请先在主机切换账号。')
   :uiText('暂时无法确认主机网页账号，请在主机打开这个邮箱的收件箱。')}</p>:<WebmailMailbox host account={account} request={request}/>)}
 </>;
}
