import {uiText} from '../language';
import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {apiDelete,apiGet,apiPost,ApiResponseError,ApiTransportError,captureAccessCheck} from '../api';
import {preparedHead,readHead,type MailIndex as Index,clearMailVisit,deniedMailRead} from './prepared-inbox';
import {openOfficialMail} from './official-mail';
import type {WebmailAccount,WebmailBody,WebmailRow} from '../webmail-bridge';
import {MailConnect} from './MailConnect';
import {WebmailMailbox} from './WebmailMailbox';
import {isMailGroup,sameLetter} from './webmail-save';
import type {HostArchive,HostRoom,MailDirectory,WebRequest} from './useMailAccounts';

const LiveWebmail=lazy(()=>import('./HostWebmail'));
type Props={room:HostRoom;directory:MailDirectory;ready:boolean;mode:'web'|'simple'|'saved';openLive:()=>void;onSelect:(id:string)=>void};
// A prepared inbox never waits for the live provider. Older hosts still
// support their existing explicit archive and verified website switch.
export function HostMailbox({room,directory,ready,mode,openLive,onSelect}:Props){
 const [target,setTarget]=useState<{archive:HostArchive;row?:WebmailRow;compose?:boolean}>();
 const mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
 const archive=room.archive;
 const [presented,setPresented]=useState(false);
 const preparing=!!archive?.prepared&&mode==='web'&&!presented;
 // The host observer owns website synchronization. Reading an inbox must not launch another browser.
 const openWebsite=async(row?:WebmailRow,compose=false,verify=false)=>{
  if(!archive||!ready)throw Error();
  const guard=captureAccessCheck();
  if(archive.prepared&&!row&&!verify&&archive.syncState!=='login'&&archive.syncState!=='mismatch'){
   const result=await openOfficialMail(archive.provider,archive.address,compose?'compose':'inbox');
   guard();
   if(result==='blocked')throw Error();
   if(result==='opened')return;
  }
  if(!mounted.current)return;
  setPresented(false);setTarget({archive,row,compose});openLive();
 };
 const saved=archive&&(mode==='saved'||archive.prepared)?<SavedMailbox key={JSON.stringify([archive.id,archive.provider,archive.address])} archive={archive} room={room}
  onSelect={onSelect} directory={directory} ready={ready} active={mode==='saved'} openWebsite={openWebsite}/>:null;
 if(!archive?.prepared&&saved)return saved;
 const state=archive?.prepared&&mode==='saved'&&ready&&!directory.error?archive.syncState:undefined;
 const issue=state==='login'?uiText('主机上的邮箱需要登录。当前显示已保存的邮件。')
  :state==='mismatch'?uiText('主机登录的邮箱与当前账号不符。当前显示已保存的邮件。')
  :state==='offline'?uiText('主机暂时无法同步，当前显示已保存的邮件。'):'';
 return <>
  {issue&&<div className="mail-host-tools mail-host-recovery" role="status">
   <span>{issue}</span>
   {state!=='offline'&&<button type="button" onClick={()=>void openWebsite(undefined,false,true)}>{uiText('在所选主机登录')}</button>}
  </div>}
  {mode!=='saved'&&<Suspense fallback={<p role="status">{uiText('正在连接所选主机…')}</p>}>
  <LiveWebmail room={room} preparing={preparing} onPresented={setPresented} updateRoom={directory.updateRoom} archiveEnabled={directory.archiveEnabled}
   onSaved={directory.saved} onRemove={directory.forget} website={target} compact={mode==='simple'} openLive={openLive}/>
 </Suspense>}
  {saved&&<div className="mail-prepared" hidden={mode!=='saved'&&!preparing} inert={preparing}>{saved}</div>}
 </>;
}

export type HostPickup={
 row?:WebmailRow;previous:WebmailRow[];until:number;done:(ok:boolean)=>void;
 batch?:WebmailRow[];onBody?:(row:WebmailRow,body:WebmailBody)=>void;
};


function appendPage(previous:Index,page:Index):Index{
 const known=new Set(previous.rows.map(row=>row.key));
 const rows=[...previous.rows,...page.rows.filter(row=>!known.has(row.key))];
 return {...page,rows,saved:[...new Set([...previous.saved,...page.saved])],bodies:[...previous.bodies??[],...page.bodies??[]]};
}

function verifiedBodies(page?:Index){
 const bodies=new Map<string,WebmailBody>();
 for(const body of page?.bodies??[]){
  if(page?.saved.includes(body.key)&&body.text.trim()&&page.rows.some(row=>
   row.key===body.key&&row.subject===body.subject&&row.from===body.from&&!isMailGroup(row)))bodies.set(body.key,body);
 }
 return bodies;
}

function SavedMailbox({archive,room,directory,ready,active,openWebsite,onSelect}:{
 onSelect:(id:string)=>void;
 archive:HostArchive;room:HostRoom;directory:MailDirectory;ready:boolean;active:boolean;openWebsite:(row?:WebmailRow,compose?:boolean,verify?:boolean)=>Promise<void>;
}){
 const [configureQQ,setConfigureQQ]=useState(false);
 const linked=archive.provider==='qq'?directory.accounts.find(a=>
  a.provider==='qq'&&a.address.toLowerCase()===archive.address.toLowerCase()):undefined;
 const canConfigure=archive.provider==='qq'&&archive.prepared&&active&&ready&&!directory.error&&
  directory.capabilities?.canConfigure&&directory.capabilities.providers.some(p=>p.id==='qq');
 const qqImap=linked?{linked:true,open:()=>onSelect(linked.id)}:
  canConfigure?{linked:false,open:()=>setConfigureQQ(true)}:undefined;
 useEffect(()=>{if(!canConfigure||linked)setConfigureQQ(false);},[canConfigure,linked]);
 const base='/api/mail/web-rooms/'+encodeURIComponent(archive.id);
 const [initial]=useState(()=>archive.prepared?preparedHead(archive):undefined);
 const [index,setIndex]=useState<Index|undefined>(initial);
 const [selection,setSelection]=useState<{row:WebmailRow;body?:WebmailBody;opening?:'loading'|'failed'}>();
 const opening=useRef<{row:WebmailRow;controller:AbortController}|undefined>(undefined);
 function cancelOpen(){
  opening.current?.controller.abort();
  opening.current=undefined;
 }
 const canOpen=active&&ready&&directory.archiveEnabled&&archive.prepared&&archive.onDemand===true&&
  room.provider===archive.provider&&room.address===archive.address;
 useLayoutEffect(()=>{
  if(!canOpen)setSelection(old=>old?.opening?undefined:old);
  return cancelOpen;
 },[canOpen]);
 const [failure,setFailure]=useState('');
 const [reload,setReload]=useState(0);
 const [firstBodies]=useState(()=>verifiedBodies(initial));
 const bodies=useRef(firstBodies);
 const reading=useRef<AbortController|null>(null);
 const paging=useRef<AbortController|null>(null);
 const current=useRef<Index|undefined>(initial);
 const requested=useRef(20);
 const loaded=useRef<{updatedAt:number;reload:number}|undefined>(initial?{updatedAt:initial.updatedAt,reload:0}:undefined);
 const [pickup,setPickup]=useState<HostPickup>();
 const [backfill,setBackfill]=useState<HostPickup>();
 const tried=useRef(new Set<string>());
 const [visible,setVisible]=useState(()=>!document.hidden);
 useEffect(()=>{
  const change=()=>setVisible(!document.hidden);
  document.addEventListener('visibilitychange',change);
  change();
  return ()=>document.removeEventListener('visibilitychange',change);
 },[]);
 const [working,setWorking]=useState(false);
 function revoke(error:unknown,room=false){
  if(!deniedMailRead(error,room))return false;
  cancelOpen();reading.current?.abort();paging.current?.abort();bodies.current.clear();current.current=undefined;
  setIndex(undefined);setSelection(undefined);setFailure(uiText('无法访问主机邮件库，请检查权限后刷新。'));
  clearMailVisit(true);
  return true;
 }
 const page=(cursor:string|undefined,signal:AbortSignal,includeBodies=false)=>
  archive.prepared&&!cursor?readHead(archive,reload!==(loaded.current?.reload??0)):
   apiGet<Index>(base+(cursor?'?cursor='+encodeURIComponent(cursor)+(archive.prepared&&includeBodies?'&prepared=true':''):''),signal);

 function install(result:Index){
  // Recheck a reused web key before keeping a selected or in-memory body.
  const previous=current.current;
  const unchanged=(row:WebmailRow)=>result.rows.some(item=>sameLetter(row,item));
  if(opening.current&&!unchanged(opening.current.row))cancelOpen();
  for(const [key] of bodies.current){
   const old=previous?.rows.find(row=>row.key===key);
   if(!old||!unchanged(old)||!result.saved.includes(key))bodies.current.delete(key);
  }
  for(const [key,body] of verifiedBodies(result))bodies.current.set(key,body);
  while(bodies.current.size>40)bodies.current.delete(bodies.current.keys().next().value!);
  setSelection(old=>{
   if(!old)return;
   const row=result.rows.find(item=>sameLetter(item,old.row));
   if(!row)return;
   const body=result.saved.includes(row.key)?bodies.current.get(row.key)??old.body:undefined;
   return {row,body,opening:body?undefined:old.opening};
  });
  const {bodies:_decoded,...listing}=result;
  current.current=listing;setIndex(listing);setFailure('');
 }
 useEffect(()=>{
  if(!ready){loaded.current=undefined;return;}
  if(working||backfill)return;
  // Ending an empty backfill must not reload every SQL page already open.
  if(loaded.current?.updatedAt===archive.updatedAt&&loaded.current.reload===reload)return;
  const c=new AbortController();
  void (async()=>{
   const before=current.current;
   let result=await page(undefined,c.signal);
   // Revalidate only the portion the user has opened. A new arrival must
   // not send a person who is reading a later page back to the first one.
   // Revalidate older page membership without downloading the same bodies again.
   while(!c.signal.aborted&&result.rows.length<Math.max(requested.current,before?.rows.length??0)&&result.nextCursor){
    const next=appendPage(result,await page(result.nextCursor,c.signal));
    if(next.rows.length===result.rows.length)break;
    result=next;
   }
   if(!c.signal.aborted){loaded.current={updatedAt:archive.updatedAt,reload};requested.current=result.rows.length;install(result);}
  })().catch(error=>{
   if(c.signal.aborted)return;
   if(!revoke(error,true))setFailure(uiText('暂时无法读取主机邮件库。'));
  });
  return ()=>c.abort();
 },[base,ready,reload,archive.updatedAt,working,backfill]);
 useEffect(()=>()=>reading.current?.abort(),[]);
 useLayoutEffect(()=>()=>paging.current?.abort(),[base,ready]);
 // The SQL list is immediately usable. One temporary tab can fill missing
 // read messages. Do not recursively start a new pass after each save.
 useEffect(()=>{
  if(archive.prepared||!visible||!ready||!directory.archiveEnabled){setBackfill(undefined);return;}
  if(!index||index.stored===undefined||working||backfill)return;
  const batch=index.rows.slice(0,20).filter(row=>!row.unread&&!isMailGroup(row)&&
   !index.saved.includes(row.key)&&!tried.current.has(row.key));
  if(!batch.length)return;
  const timer=setTimeout(()=>{
   if(document.hidden||current.current!==index)return;
   setBackfill({batch,previous:index.rows,until:20,done:()=>{
     // Suspended passes unmount before completion. Let the next visible
     // pass consult the SQL index instead of suppressing untouched rows.
     if(!document.hidden)for(const row of batch)tried.current.add(row.key);
     setBackfill(undefined);
    },
    onBody(row,body){
     const at=current.current;
     if(!at||!at.rows.some(item=>sameLetter(row,item))||at.saved.includes(row.key))return;
     const next={...at,saved:[...at.saved,row.key]};
     current.current=next;setIndex(next);
     setSelection(old=>old&&sameLetter(old.row,row)?{row,body}:old);
    }});
  },800);
  return ()=>clearTimeout(timer);
 },[index,working,ready,directory.archiveEnabled,backfill,visible,archive.prepared]);
 async function readSaved(row:WebmailRow,signal:AbortSignal){
   const body=await apiGet<WebmailBody>(base+'/messages/'+encodeURIComponent(row.key),signal).catch(error=>{
    // A single 404 can just mean this body was evicted.
    if(!signal.aborted)revoke(error);
    throw error;
   });
   if(signal.aborted||!current.current?.rows.some(item=>sameLetter(row,item)))throw Error();
   if(body.key!==row.key||body.subject!==row.subject||body.from!==row.from)throw Error();
   if(bodies.current.size>=40)bodies.current.delete(bodies.current.keys().next().value!);
   bodies.current.set(body.key,body);return body;
 }
 // Only a deliberate click may ask the host to open a provider message.
 // Return navigation stays usable while the isolated reader runs on the host.
 async function openMissing(row:WebmailRow){
  const controller=new AbortController();
  opening.current={controller,row};
  const {signal}=controller;
  const guard=captureAccessCheck(signal);
  setSelection({row,opening:'loading'});
  try{
   const path=base+'/messages/'+encodeURIComponent(row.key);
   const body=await apiPost<WebmailBody>(path+'/open',{row},30000,signal).catch(error=>{
    // The host may have committed the body before the response was lost.
    // Check that exact SQL record once. Never replay a website gesture.
    if(!(error instanceof ApiTransportError||error instanceof ApiResponseError&&[408,502,503,504].includes(error.status)))throw error;
    guard();
    if(!current.current?.rows.some(item=>sameLetter(item,row)))throw error;
    return apiGet<WebmailBody>(path,signal,3500);
   });
   guard();
   const at=current.current;
   const selected=at?.rows.find(item=>sameLetter(item,row));
   if(!at||!selected||body.key!==row.key||body.subject!==row.subject||body.from!==row.from||
      !body.text.trim()||!Array.isArray(body.attachments))throw Error();
   if(bodies.current.size>=40)bodies.current.delete(bodies.current.keys().next().value!);
   bodies.current.set(row.key,body);
   if(!at.saved.includes(row.key)){
    const next={...at,saved:[...at.saved,row.key]};
    current.current=next;setIndex(next);
   }
   setSelection(old=>old?.opening==='loading'&&sameLetter(old.row,row)?{row:selected,body}:old);
  }catch(error){
   if(signal.aborted||revoke(error))return;
   setSelection(old=>old?.opening==='loading'&&sameLetter(old.row,row)?{...old,opening:'failed'}:old);
  }finally{
   if(opening.current?.controller===controller)opening.current=undefined;
  }
 }
 // A separate client may finish archiving the open message after we
 // have shown its summary. Stay in the reader and fetch only this body.
 const awaiting=selection&&!selection.body&&selection.opening!=='loading'&&index?.saved.includes(selection.row.key)?selection.row:undefined;
 useEffect(()=>{
  if(!awaiting||!ready)return;
  const c=new AbortController();
  void readSaved(awaiting,c.signal).then(body=>{
   if(!c.signal.aborted)setSelection(old=>old&&!old.body&&sameLetter(old.row,awaiting)?{row:old.row,body}:old);
  }).catch(()=>{if(!c.signal.aborted)setFailure(uiText('主机正文暂时无法读取。'));});
  return ()=>c.abort();
 },[base,awaiting,ready]);
 // Only the explicitly selected, visible stored body counts as a view.
 // This updates the host archive, without silently clicking through webmail.
 const viewed=useRef<WebmailBody|undefined>(undefined);
 useEffect(()=>{
  if(!selection){viewed.current=undefined;return;}
  const {body,row}=selection;
  if(!active||!ready||!body||!body.text.trim()||!row.unread||!visible||document.hidden||
     !index?.saved.includes(row.key)||viewed.current===body)return;
  viewed.current=body;
  void apiPost<HostArchive>('/api/mail/web-rooms',{
   provider:archive.provider,address:archive.address,folder:index.folder,
   older:true,viewedIn:archive.id,rows:[{...row,unread:false}],
  }).then(saved=>{
   if(saved.id!==archive.id||saved.provider!==archive.provider||saved.address!==archive.address)throw Error();
   directory.saved(saved);
  }).catch(error=>{if(!revoke(error)&&viewed.current===body)setFailure(uiText('主机未能保存已读状态。'));});
 },[selection,index,archive,ready,visible,directory.saved,active]);
 if(!index)return failure?<p role="alert">{uiText(failure)} <button onClick={()=>setReload(n=>n+1)}>{uiText('重试')}</button></p>:<p role="status">{uiText('正在读取主机邮件库…')}</p>;
 const missing=selection&&!selection.body?selection.row:undefined;
 const message=selection?.body??(missing?{...missing,text:'',attachments:[]}:undefined);
 const online=ready&&directory.archiveEnabled&&index.stored!==undefined;
 const moreOnSite=online&&room.provider==='qq'&&index.rows.length<Math.min(index.total??0,3000);
 const account:WebmailAccount={...index,id:room.id,address:archive.address,provider:room.provider,rows:index.rows,
  hasMore:!!index.nextCursor||moreOnSite,collecting:!!pickup&&!pickup.row,
  state:message?'message':'list',message,note:selection?.opening==='loading'?uiText('正在取回正文…')
   :selection?.opening==='failed'?uiText('未能取回正文。请重试或在主机网页查看原文。'):missing?.unread
   ?uiText('为保留未读状态，后台不会点开这封信。请在邮箱网页查看原文。')
   :missing?backfill?.batch?.some(r=>sameLetter(r,missing))?uiText('正在补齐已读邮件正文…'):uiText('这封信目前只有摘要，正文尚未同步到主机。'):'',next:false,previous:false};

 // Mount a temporary host reader only for an explicit cache miss. A failed
 // website read leaves both the archive and the selected summary available.
 async function collect(signal:AbortSignal,until:number,row?:WebmailRow){
  setBackfill(undefined);
  if(row)tried.current.add(row.key);
  setWorking(true);
  return new Promise<boolean>(resolve=>{
   const timer=setTimeout(()=>done(false),30000);
   function done(ok:boolean){
    clearTimeout(timer);signal.removeEventListener('abort',cancel);resolve(ok);
   }
   const cancel=()=>done(false);
   signal.addEventListener('abort',cancel,{once:true});
   setPickup({row,previous:current.current?.rows??[],until,done});
  }).finally(()=>{if(!signal.aborted){setPickup(undefined);setWorking(false);}});
 }
 const request=async (input:Parameters<WebRequest>[0],retry=false)=>{
  if(input.action==='open'||input.action==='inbox'||input.action==='remove')cancelOpen();
  if(input.action==='open'){
   const at=index.rows.findIndex(r=>r.key===input.key),row=index.rows[at];
   if(!row)throw Error();
   if(isMailGroup(row)){await openWebsite(row);return [account];}
   const cached=bodies.current.get(row.key);
   if(cached){setSelection({row,body:cached});return [account];}
   if(canOpen&&!index.saved.includes(row.key)){
    void openMissing(row);
    return [account];
   }
   const c=new AbortController();reading.current=c;
   if(!index.saved.includes(row.key)){
    if(!retry||row.unread||backfill||!online||!await collect(c.signal,at+21,row)){
     if(!c.signal.aborted)setSelection({row});
     return [account];
    }
   }
   const body=await readSaved(row,c.signal);
   if(c.signal.aborted)return [account];
   if(retry)setReload(n=>n+1);
   setSelection({row,body});
  }else if(input.action==='older'){
   const c=new AbortController();
   if(index.nextCursor){
    paging.current=c;
    const next=await page(index.nextCursor,c.signal,true).catch(error=>{
     if(!c.signal.aborted)revoke(error,true);
     throw error;
    });
    if(!c.signal.aborted&&current.current?.nextCursor===index.nextCursor){
     const merged=appendPage(current.current,next);
     requested.current=Math.max(requested.current,merged.rows.length);
     install(merged);
    }
   }else if(moreOnSite){
    reading.current=c;
    if(!await collect(c.signal,Math.min(index.rows.length+20,index.total!)))throw Error();
    if(!c.signal.aborted){requested.current=index.rows.length+20;setReload(n=>n+1);}
   }
  }else if(input.action==='remove'){
   if(backfill||working)throw Error();
   await apiDelete(base,{});directory.forget(room);return [];
  }else if(input.action==='inbox'){setSelection(undefined);}
  else if(input.action==='refresh'){tried.current.clear();setReload(n=>n+1);}
  else if(input.action==='show')await openWebsite(selection?.row);
  else if(input.action==='resume')await openWebsite();
  else if(input.action==='compose')await openWebsite(undefined,true);
  return [account];
 };
 return <>
  {failure&&<p role="alert">{uiText(failure)}</p>}
  {canConfigure&&!linked&&configureQQ&&<MailConnect capabilities={directory.capabilities}
   initial={{provider:'qq',address:archive.address}} onClose={()=>setConfigureQQ(false)}
   onConnected={result=>{
    setConfigureQQ(false);
    if(result?.provider==='qq'&&result.address.toLowerCase()===archive.address.toLowerCase()){
     directory.accept(result);onSelect(result.id);
    }else directory.refresh();
   }}/>}
  <WebmailMailbox qqImap={qqImap} host archived onHostLogin={archive.prepared&&ready?()=>openWebsite(undefined,false,true):undefined} prepared={archive.prepared} storedPage={!!index.nextCursor} offline={!ready} backfilling={!!backfill} summaryOnly={missing} opening={selection?.opening} saved={index.saved} account={account} request={request} retryBody={input=>request(input,true)}/>
  {(pickup||backfill)&&<Suspense key={pickup?'request':'background'} fallback={null}>
   <LiveWebmail room={room} pickup={pickup??backfill} updateRoom={directory.updateRoom} archiveEnabled={directory.archiveEnabled}
    onSaved={directory.saved} onRemove={directory.forget}/>
  </Suspense>}
 </>;
}
