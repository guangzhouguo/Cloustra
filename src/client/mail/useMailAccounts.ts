import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState} from 'react';
import {clearMailVisit,deniedMailRead,onMailCleared,preparedRooms,rememberMailRooms,type MailListing} from './prepared-inbox';
import type {MailAccountSummary,MailCapabilities} from '../../shared/mail';
import type {WebmailAccount,WebmailProvider,WebmailRequest} from '../webmail-bridge';
import {computerStorageKey,isPairedRoomAccess} from '../computer-scope';
import {onResourceChange,resourcePushAvailable} from '../workspace-live-client';
import {apiGet,errorText,getAccessSignal} from '../api';

export const webmailNames={qq:'QQ 邮箱',gmail:'Gmail'};
const providers={...webmailNames,exmail:'腾讯企业邮',outlook:'Outlook',custom:'其他邮箱'};
export const webmailStatus={
 login:'等待网页登录',syncing:'正在同步',list:'已同步',message:'已同步',
 offline:'离线缓存',unknown:'请查看官网',error:'同步失败',
};
// Each provider initially uses the selected computer's browser profile.
// Keep only provider and tab references here. Never persist mail or sign-in data.
export type HostArchive={id:string;provider:WebmailProvider;address:string;updatedAt:number;unread?:number;prepared?:boolean;onDemand?:boolean;syncState?:'checking'|'ready'|'login'|'offline'|'mismatch'};
export type HostRoom={restored?:boolean;id:string;provider:WebmailProvider;tabId?:string;address?:string;archive?:HostArchive};
const roomId=(provider:WebmailProvider)=>'host-webmail:'+provider;
function restoredRooms(key:string):HostRoom[]{
 try{
  const saved=JSON.parse(sessionStorage.getItem(key)??'{}');
  const providers=JSON.parse(localStorage.getItem(key+'.providers')??'null');
  return (['qq','gmail'] as const).flatMap(provider=>{
   const candidate=saved?.[provider];
   const tabId=typeof candidate==='string'&&/^[a-zA-Z0-9._:-]{1,160}$/.test(candidate)?candidate:undefined;
   if(Array.isArray(providers)?!providers.includes(provider):!tabId)return [];
   return [{provider,id:roomId(provider),tabId,restored:true}];
  });
 }catch{return [];}
}
export type WebRequest=(input:WebmailRequest)=>Promise<WebmailAccount[]>;
export type MailDirectory=ReturnType<typeof useMailAccounts>;

function inboxStatus(a:MailAccountSummary){
 if(a.status==='needs-login')return uiText('需要重新登录');
 if(a.sync?.state==='retrying')return uiText('收信暂时中断，主机会自动重试');
 if(a.sync?.state==='starting'&&!a.inboxSummary)return uiText('主机正在接收邮件');
 const summary=a.inboxSummary;
 if(!summary)return uiText('已连接');
 const prefix=(a.provider==='qq'||a.provider==='gmail')&&a.sync?.state==='ready'?uiText('自动收信已开启 · '):'';
 if(summary.recent===0)return prefix+uiText('收件箱暂无邮件');
 const label=summary.recent===undefined?uiText('主机收件箱'):uiText('最近 {0} 封',summary.recent);
 const progress=summary.bodyTotal&&summary.bodyCount!==undefined
  ?' · '+uiText('主机已存正文 {0}/{1}',summary.bodyCount,summary.bodyTotal):'';
 return prefix+label+' · '+uiText('{0} 封未读',summary.unread)+progress;
}

export function useMailAccounts(ready:boolean){
 const browser=!isPairedRoomAccess();
 const scope=computerStorageKey('mail.web.tabs.v1');
 const [host,setHost]=useState(()=>({scope,rooms:restoredRooms(scope)}));
 const rooms=browser&&scope===host.scope?host.rooms:[];
 const [storedArchives,setArchives]=useState<HostArchive[]>(()=>preparedRooms()??[]);
 const [archiveEnabled,setArchiveEnabled]=useState(()=>!!preparedRooms());
 const [sync,setSync]=useState(0);
 useEffect(()=>{
  if(host.scope!==scope){setHost({scope,rooms:restoredRooms(scope)});return;}
  if(!browser)return;
  try{
   // Across app launches only remember provider names. Tab handles are
   // ephemeral and are revalidated against the host's current lease.
   if(host.rooms.length||localStorage.getItem(scope+'.providers')!==null)
    localStorage.setItem(scope+'.providers',JSON.stringify(host.rooms.map(r=>r.provider)));
   sessionStorage.setItem(scope,JSON.stringify(Object.fromEntries(host.rooms.filter(r=>r.tabId).map(r=>[r.provider,r.tabId]))));
  }catch{/* Storage is optional. */}
 },[browser,scope,host.scope,host.rooms]);
 const updateRoom=useCallback((id:string,patch:Partial<Pick<HostRoom,'tabId'|'address'|'archive'>>|null)=>{
  setHost(old=>old.scope!==scope?old:{scope,rooms:patch?old.rooms.map(r=>r.id===id?{...r,...patch}:r):old.rooms.filter(r=>r.id!==id)});
 },[scope]);
 const connectHost=async(provider:WebmailProvider)=>{
  const id=roomId(provider);
  setHost(old=>{
   const current=old.scope===scope?old.rooms:[];
   return {scope,rooms:[...current.filter(r=>r.id!==id),{id,provider,tabId:current.find(r=>r.id===id)?.tabId}]};
  });
  return id;
 };
 const [storedAccounts,setAccounts]=useState<MailAccountSummary[]>([]);
 const [storedCapabilities,setCapabilities]=useState<MailCapabilities|null>(null);
 const [loaded,setLoaded]=useState(()=>!!preparedRooms()),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 const access=getAccessSignal();
 const [source,setSource]=useState({scope,access});
 const current=browser&&source.scope===scope&&source.access===access&&!access.aborted;
 const archives=current?storedArchives:[];
 const directoryRead=useRef<AbortController|undefined>(undefined);
 useEffect(()=>onMailCleared(denied=>{
  setArchives([]);setArchiveEnabled(false);
  // Never re-open a denied room in a directory / room request loop.
  if(denied){
   directoryRead.current?.abort();
   setHost({scope,rooms:[]});setError(uiText('无法访问主机邮件库，请检查权限后刷新。'));return;
  }
  if(!access.aborted&&browser&&ready)setRevision(v=>v+1);
 }),[access,browser,ready,scope]);
 const accounts=current?storedAccounts:[];
 const capabilities=current?storedCapabilities:null;
 useEffect(()=>{
  const clear=()=>{
   setHost({scope,rooms:[]});setArchives([]);setAccounts([]);setCapabilities(null);
   setArchiveEnabled(false);setLoaded(false);setError('');
  };
  if(source.scope!==scope||source.access!==access){
   clear();
   setHost({scope,rooms:browser?restoredRooms(scope):[]});
   setSource({scope,access});
  }
  access.addEventListener('abort',clear,{once:true});
  return ()=>access.removeEventListener('abort',clear);
 },[access,scope]);
 useEffect(()=>{
  if(!ready||!browser)return;
  const c=new AbortController();
  void apiGet<MailCapabilities>('/api/mail/capabilities',c.signal,60000).then(caps=>{
   if(!c.signal.aborted)setCapabilities(caps.available?caps:null);
  }).catch(()=>{if(!c.signal.aborted)setCapabilities(null);});
  return ()=>c.abort();
 },[ready,browser,scope,revision,access]);
 useEffect(()=>{
  if(!ready||!browser)return;
  const c=new AbortController();
  directoryRead.current=c;
  let renew:ReturnType<typeof setTimeout>|undefined;
  // A burst can contain a list commit and many body commits. Keep one
  // request in flight and remember the last change even on a slow link.
  let pending=false,fetching=false,timer:ReturnType<typeof setTimeout>|undefined;
  const queue=()=>{
   pending=true;
   if(c.signal.aborted||document.hidden||timer!==undefined||fetching)return;
   timer=setTimeout(()=>{
    timer=undefined;
    if(!document.hidden)void load(true);
   },100);
  };
  async function load(push:boolean){
   if(c.signal.aborted)return;
   pending=false;fetching=true;
   try{
    const result=await apiGet<MailListing>('/api/mail/accounts',c.signal,60000);
    if(c.signal.aborted)return;
    if(!Array.isArray(result.accounts))throw Error('主机暂不支持邮件协议连接。');
    rememberMailRooms(result);
    clearTimeout(renew);
    if(result.webRooms?.some(room=>room.prepared))renew=setTimeout(queue,240_000);
    setAccounts(result.accounts);
    if(!result.webArchiveUnavailable)setArchives(result.webRooms??[]);
    setArchiveEnabled(Array.isArray(result.webRooms));
    setError(result.webArchiveUnavailable?'主机网页邮箱库暂不可用，自动收信账号仍可使用。':'');
    setLoaded(true);
    if(push)setSync(n=>n+1);
   }catch(e){
    if(!c.signal.aborted){
     if(deniedMailRead(e))clearMailVisit(true);
     setError(errorText(e)||'暂时无法读取主机邮箱。');
    }
   }finally{
    fetching=false;
    if(pending)queue();
   }
  }
  const stop=onResourceChange(resource=>{
   if(resource==='mail'||(!resource&&resourcePushAvailable()))queue();
  });
  const resume=()=>{if(!document.hidden&&(pending||!resourcePushAvailable()))queue();};
  document.addEventListener('visibilitychange',resume);
  void load(false);
  return ()=>{
   c.abort();directoryRead.current=undefined;clearTimeout(timer);clearTimeout(renew);
   stop();document.removeEventListener('visibilitychange',resume);
  };
 },[ready,browser,revision,scope,access]);
 const accepts=(item:HostRoom,other:{provider:string;address:string})=>
  item.provider===other.provider&&item.address?.toLowerCase()===other.address.toLowerCase();
 const resolved:HostRoom[]=[];
 if(browser){
  for(const room of rooms){
   if(room.restored&&!room.address&&[...archives,...accounts].some(a=>a.provider===room.provider))continue;
   const archive=archives.find(a=>accepts(room,a));
   resolved.push(archive?{...room,archive,address:archive.address}:room);
  }
  for(const archive of archives){
   if(!resolved.some(r=>accepts(r,archive))){
    const id='archive:'+archive.id;
    resolved.push({id,address:archive.address,provider:archive.provider,archive});
   }
  }
 }
 const entries=[
  ...accounts.map(a=>({
   id:a.id,account:a,title:a.label||a.address,detail:a.address,provider:providers[a.provider],
   warning:a.status==='needs-login'||a.sync?.state==='retrying',status:inboxStatus(a),
  })),
  ...resolved.map(room=>({
   id:room.id,room,title:room.address||webmailNames[room.provider],detail:uiText('主机浏览器'),
   provider:webmailNames[room.provider],warning:false,status:uiText('主机浏览器'),
  })),
 ];
 const reload=()=>setRevision(v=>v+1);
 const accept=(account:MailAccountSummary)=>{
  setAccounts(items=>[...items.filter(a=>a.id!==account.id),account]);
  reload();
 };
 const saved=useCallback((room:HostArchive)=>{
  setArchives(old=>old.some(a=>a.id===room.id&&a.updatedAt>room.updatedAt)?old:[room,...old.filter(a=>a.id!==room.id)]);
 },[]);
 const forget=useCallback((room:HostRoom)=>{
  if(room.archive?.prepared)clearMailVisit();
  setArchives(old=>old.filter(a=>a.id!==room.archive?.id));
  updateRoom(room.id,null);
 },[updateRoom]);
 return {
  entries,accounts,accept,capabilities,reload,browser,updateRoom,archiveEnabled,sync,saved,forget,
  connectWeb:ready&&browser?connectHost:undefined,refresh:reload,canAdd:ready&&browser,
  loaded:!browser||current&&(loaded||!!error),error:current?error:'',
 };
}
