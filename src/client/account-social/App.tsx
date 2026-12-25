import {uiText,interfaceLanguage} from '../language';
import {InboxClient} from './inbox';
import {InboxSettings} from './InboxSettings';
import type {InboxReceipt} from '../../shared/account-inbox';
import {SpaceCard} from './SpaceCard';
import {parseSpaceCard} from '../../shared/web-space-card';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {AccountAccess} from '../../shared/accounts';
import type {SocialHistory,SocialMessage,SocialProfile,SocialSnapshot} from '../../shared/account-social';
import {SocialError,socialFetch,socialNotifications,socialPath} from './client';
import {shouldSendOnEnter} from '../mobile';
import './styles.css';
import {MeetingProvider} from '../meetings/context';
import {MeetingActions,MeetingInvites,MeetingOverlay,MeetingStartError} from '../meetings/MeetingPanel';
import {EncryptedSocialSender} from './brain';
import {Experts} from './Experts';
import {Fuel} from './Fuel';
import {Icon} from '../icons';
import {SocialNavigation,type SocialPanel} from './SocialNavigation';
import {Avatar,ConversationList,SocialInbox,type ContactTarget} from './SocialInbox';
const errorText=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试。';
function receiptLabel(r:InboxReceipt){
 const counts=[r.full&&uiText('{0} 人收件箱已满',r.full),r.expired&&uiText('{0} 人未送达',r.expired),
  r.missing&&uiText('{0} 人待登录启用收信',r.missing),r.waiting&&uiText('{0} 人待接收',r.waiting)].filter(Boolean);
 return ' · '+(counts.join(' · ')||uiText('已送达'));
}
class DeliveryProblem {
 constructor(readonly receipt:InboxReceipt){}
}
type Notice=string|DeliveryProblem|{checked:number};
function noticeLabel(value:Notice){
 if(typeof value==='string')return uiText(value);
 if('checked' in value)return uiText('已核对主机上的 {0} 条记录。',value.checked);
 const {full,missing}=value.receipt;
 return [full&&uiText('{0} 位成员收件箱已满，未送达',full),
  missing&&uiText('{0} 位成员尚未登记收信。对方登录新版后会自动启用。你的原收信设备需在 72 小时内联网补发。',missing)].filter(Boolean).join(' · ');
}
function MessageText({text}:{text:string}){if(parseSpaceCard(text))return <SpaceCard text={text}/>;return <>{text.split(/(https?:\/\/[^\s]+)/g).map((part,i)=>/^https?:\/\//.test(part)?<a key={i} href={part} target="_blank" rel="noreferrer">{part}</a>:part)}</>;}
type FriendLookup =
 | {status:'idle'|'searching'}
 | {status:'found';profile:SocialProfile}
 | {status:'error';message:string};

function friendRequestStatus(data:SocialSnapshot,peer:SocialProfile){
 if(peer.id===data.me.id)return '这是你的好友号';
 if(data.blocked.some(p=>p.id===peer.id))return '你已屏蔽此账号';
 if(data.friends.some(p=>p.id===peer.id))return '已是好友';
 const pending=data.requests.find(r=>r.from.id===peer.id||r.to.id===peer.id);
 if(!pending)return '';
 return pending.to.id===data.me.id?'对方已发来好友申请，可在下方处理。':'已发送申请，等待对方接受。';
}

export function SocialApp(){
 const [archiveBefore,setArchiveBefore]=useState(Number.MAX_SAFE_INTEGER);
 const [archiveBusy,setArchiveBusy]=useState(false);
 const [fuelThread,setFuelThread]=useState('');
 const [data,setData]=useState<SocialSnapshot|null>(null),[error,setError]=useState(''),[status,setStatus]=useState('正在连接…'),[authAction,setAuthAction]=useState<'login'|'activate'|null>(null),[selection,setSelection]=useState(''),[panel,setPanel]=useState<SocialPanel>(location.hash.startsWith('#fuel')?'fuel':'messages'),[messages,setMessages]=useState<SocialMessage[]>([]),[hasMore,setHasMore]=useState(false),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[settings,setSettings]=useState(false),[notice,setNotice]=useState<Notice>(''),[historyError,setHistoryError]=useState('');
 const spaceDraft=useRef<string|null>(null),[brainId,setBrainId]=useState<string|null>(null);
 useEffect(()=>{const enter=()=>{if(location.hash.startsWith('#fuel')){setFuelThread('');setPanel('fuel');setSelection('');}};window.addEventListener('hashchange',enter);return()=>window.removeEventListener('hashchange',enter);},[]);
 useEffect(()=>{try{const hash=new URLSearchParams(location.hash.slice(1)),value=hash.get('space-draft');if(value&&value.length<24000){const text=new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)));if(parseSpaceCard(text)){spaceDraft.current=text;setNotice('选择好友或群聊后确认发送空间卡片');history.replaceState(null,'',location.pathname+location.search);}}}catch{}},[]);
 const [code,setCode]=useState(''),[groupName,setGroupName]=useState(''),[nickname,setNickname]=useState(''),[retry,setRetry]=useState(0);
 const [lookup,setLookup]=useState<FriendLookup>({status:'idle'}),lookupAttempt=useRef(0);
 const editFriendCode=(value:string)=>{
  ++lookupAttempt.current;
  setCode(value);
  setLookup({status:'idle'});
 };
 const findFriend=async()=>{
  const query=code.trim();
  if(!query||busy||lookup.status==='searching')return;
  const attempt=++lookupAttempt.current;
  setLookup({status:'searching'});
  setNotice('');
  try{
   const profile=await socialFetch<SocialProfile>(socialPath+'/lookup?code='+encodeURIComponent(query));
   if(attempt===lookupAttempt.current)setLookup({status:'found',profile});
  }catch(e){
   if(attempt===lookupAttempt.current)setLookup({status:'error',message:errorText(e)});
  }
 };
 const found=lookup.status==='found'?lookup.profile:null;
 const requestStatus=data&&found?friendRequestStatus(data,found):'';
 const inbox=useRef<InboxClient|null>(null),[inboxProblem,setInboxProblem]=useState(''),[inboxRevision,setInboxRevision]=useState(0);
 const updateInbox=useCallback(async(state:SocialSnapshot)=>{
  if(state.me.id!==account.current)return;
  if(!state.inbox){
   if(inbox.current)throw Error('云端暂不支持账号收信，已暂停发送，请稍后重试。');
   return;
  }
  const client=inbox.current??=new InboxClient(state.me.id);
  try{
   await client.sync(state,csrf.current);
   if(client===inbox.current){setInboxProblem('');setInboxRevision(n=>n+1);}
  }catch(e){
   if(e instanceof SocialError&&e.status===401)throw e;
   if(client===inbox.current)setInboxProblem(errorText(e));
  }
 },[]);
 const mode=useRef<'cloud'|'brain'>('cloud'),sender=useRef<EncryptedSocialSender|null>(null);mode.current=data?.storage?.mode??'cloud';
 const csrf=useRef(''),account=useRef(''),selected=useRef(selection);selected.current=selection;
 const drafts=useRef(new Map<string,string>()),pending=useRef(new Map<string,{id:string;text:string}>()),groupPending=useRef<{id:string;name:string}|null>(null),stale=useRef(0),read=useRef(new Map<string,number>()),bottom=useRef<HTMLDivElement>(null);
 const conversation=data?.conversations.find(c=>c.id===selection),latest=conversation?.lastMessage?.seq;
 useEffect(()=>{
  let closed=false,running=false,again=false,stopSocket:(()=>void)|undefined;const generation=++stale.current;
  const clear=()=>{
   stopSocket?.();stopSocket=undefined;
   inbox.current?.close();inbox.current=null;setInboxProblem('');spaceDraft.current=null;groupPending.current=null;sender.current=null;mode.current='cloud';account.current='';csrf.current='';
   drafts.current.clear();pending.current.clear();read.current.clear();
   setBrainId(null);setData(null);setMessages([]);setSelection('');setDraft('');editFriendCode('');
   setSettings(false);setHasMore(false);setHistoryError('');setNickname('');setGroupName('');setNotice('');
  };
  const refresh=async()=>{if(closed)return;if(running){again=true;return;}running=true;
   do{again=false;try{
     const session=await socialFetch<AccountAccess|{account:null}>('/api/account/session');
     if(closed||generation!==stale.current)return;
     if(!session.account)throw new SocialError('请先登录云舱账号。',401);
     if(session.account.activation==='pending'){
      clear();setAuthAction('activate');setStatus('等待账号激活');setError('请先激活云舱账号。');continue;
     }
     if(account.current&&account.current!==session.account.id)clear();
     if(account.current!==session.account.id)sender.current=new EncryptedSocialSender(session.account.id);
     account.current=session.account.id;csrf.current=session.csrfToken;setBrainId(session.account.brainId??null);
     const state=await socialFetch<SocialSnapshot>(socialPath+'/state?inbox=2');
     if(closed||generation!==stale.current)return;
     if(state.me.id!==account.current)throw new SocialError('账号已改变，请重新打开消息。',401);
     await updateInbox(state);
     if(closed||generation!==stale.current)return;
     setData(old=>old?.me.id===state.me.id&&old.version>state.version?old:state);setNickname(v=>v||state.me.name);setAuthAction(null);setError('');
     stopSocket??=socialNotifications(()=>void refresh(),online=>{if(!closed)setStatus(online?'实时同步':'连接中断 · 重连后补收');});
    }catch(e){
     if(closed||generation!==stale.current)return;
     setError(errorText(e));
     if(e instanceof SocialError&&e.status===401){clear();setAuthAction('login');setStatus('请登录账号');}
    }
   }while(again&&!closed);running=false;
  };
  void refresh();
  const focus=()=>{void refresh();},visibility=()=>{if(document.visibilityState==='visible')void refresh();};window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visibility);
  return()=>{closed=true;stopSocket?.();window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visibility);};
 },[retry]);
 useEffect(()=>{if(data&&selection&&!data.conversations.some(c=>c.id===selection)){setSelection('');setMessages([]);}},[data,selection]);
 const mutate=useCallback(async<T,>(path:string,body:unknown)=>{const identity=account.current;const message=/^\/threads\/([^/]+)\/messages$/.exec(path);const value=message&&inbox.current?await inbox.current.send(message[1],body as {id:string;text:string}) as T:message&&mode.current==='brain'?await sender.current!.send(message[1],body as {id:string;text:string},csrf.current) as T:await socialFetch<T>(socialPath+path,{body,csrf:csrf.current});if(identity!==account.current)throw Error('账号已改变。');const state=await socialFetch<SocialSnapshot>(socialPath+'/state?inbox=2');if(identity!==account.current||state.me.id!==identity)throw Error('账号已改变。');await updateInbox(state);if(identity!==account.current)throw Error('账号已改变。');setData(old=>old?.me.id===state.me.id&&old.version>state.version?old:state);return value;},[]);
 const choose=useCallback((id:string)=>{if(id===selected.current)return;drafts.current.set(selected.current,draft);setSelection(id);setDraft(drafts.current.get(id)??spaceDraft.current??'');spaceDraft.current=null;setMessages([]);setHistoryError('');setSettings(false);setPanel('messages');setNotice('');},[draft]);
 useEffect(()=>{
  if(!selection||!conversation)return;const abort=new AbortController(),id=selection,identity=account.current;
  const current=inbox.current;
  if(current&&data?.inbox){
   if(inboxProblem){setHistoryError(inboxProblem);return;}
   const stillHere=()=>!abort.signal.aborted&&selected.current===id&&account.current===identity;
   const joined=conversation.joinedSeq??0;
   const load=async()=>{
    const local=await current.history(id,joined);
    const gaps=(await current.vault.checkpoint()).gaps;
    if(!stillHere())return;
    const paint=(rows:SocialMessage[],more:boolean)=>{
     if(!stillHere())return;
     setMessages(old=>[...new Map([...old.filter(m=>m.threadId===id&&m.seq>=joined),...rows].map(m=>[m.seq,m])).values()].sort((a,b)=>a.seq-b.seq));
     setHasMore(more);
    };
    const markRead=(last?:number)=>{
     if(last&&document.visibilityState==='visible'&&Math.max(read.current.get(id)??0,conversation!.readSeq)<last){
      read.current.set(id,last);
      void socialFetch(socialPath+'/inbox/'+id+'/read?account='+identity,{csrf:csrf.current,body:{seq:last}}).catch(()=>read.current.delete(id));
     }
    };
    setHistoryError(gaps.includes(id)?'部分消息已过云端保留期或无法解密，可从账号主机或其他可信设备查看。':'');
    paint(local.messages,local.hasMore);markRead(local.messages.at(-1)?.seq);
    if(local.messages.some(m=>m.authorId===identity)){
     void current.receipts(id,local.messages[0].seq).then(rows=>{
      if(!stillHere())return;
      const bySeq=new Map(rows.map(r=>[r.seq,r]));
      setMessages(old=>old.map(m=>bySeq.has(m.seq)?{...m,receipt:bySeq.get(m.seq)}:m));
     }).catch(()=>{ /* Delivery details may arrive on the next invalidation. */ });
    }
    if(local.hasMore)return;
    try{
     const old=await socialFetch<SocialHistory>(socialPath+'/threads/'+id+'/messages?account='+identity,{signal:abort.signal});
     if(!stillHere())return;
     paint(old.messages,old.hasMore);markRead(old.messages.at(-1)?.seq);
    }catch(e){if(stillHere())setHistoryError(data.inbox?.brain?'旧主机历史暂不可用，新消息仍可收发。':errorText(e));}
   };
   void load().catch(e=>{if(stillHere())setHistoryError(errorText(e));});
   return()=>abort.abort();
  }
  void socialFetch<SocialHistory>(socialPath+'/threads/'+id+'/messages',{signal:abort.signal}).then(value=>{if(abort.signal.aborted||selected.current!==id||account.current!==identity)return;
   setMessages(old=>{const overlap=old.some(m=>value.messages.some(n=>n.seq===m.seq));return overlap?[...new Map([...old,...value.messages].map(m=>[m.seq,m])).values()].sort((a,b)=>a.seq-b.seq):value.messages;});setHasMore(value.hasMore);setHistoryError('');
   const last=value.messages.at(-1)?.seq;if(last&&document.visibilityState==='visible'&&(read.current.get(id)??0)<last){read.current.set(id,last);void mutate('/threads/'+id+'/read',{seq:last}).catch(()=>read.current.delete(id));}
  }).catch(e=>{if(!abort.signal.aborted&&selected.current===id)setHistoryError(errorText(e));});
  return()=>abort.abort();
 },[selection,latest,conversation?.readSeq,data?.version,mutate,inboxRevision,inboxProblem]);
 useEffect(()=>{bottom.current?.scrollIntoView({block:'nearest'});},[selection,latest]);
 const act=async(fn:()=>Promise<unknown>,message='')=>{if(busy)return;setBusy(true);setNotice('');try{const done=await fn();setNotice(typeof done==='string'||done instanceof DeliveryProblem?done:message);}catch(e){setNotice(errorText(e));}finally{setBusy(false);}};
 const openFriend=(peer:SocialProfile)=>act(async()=>{const t=await mutate<{id:string}>('/direct',{accountId:peer.id});choose(t.id);});
 const send=()=>{if(!conversation||!draft.trim()||busy||inboxProblem||!conversation.canSend)return;const id=selection,body=draft.trim();let request=pending.current.get(id);if(request?.text!==body){request={id:crypto.randomUUID(),text:body};pending.current.set(id,request);}void act(async()=>{const receipt=await mutate<InboxReceipt>('/threads/'+id+'/messages',request);pending.current.delete(id);drafts.current.delete(id);if(selected.current===id)setDraft(value=>value.trim()===body?'':value);if(receipt?.full||receipt?.missing)return new DeliveryProblem(receipt);},'');};
 useEffect(()=>{setArchiveBefore(Number.MAX_SAFE_INTEGER);},[selection,data?.me.id]);
 const recoverArchive=async()=>{
  const current=inbox.current,id=selection;
  if(!current||archiveBusy||!conversation)return;
  setArchiveBusy(true);
  try{
   const page=await current.loadArchive(id,conversation.joinedSeq??0,archiveBefore);
   if(current!==inbox.current||selected.current!==id)return;
   setMessages(old=>[...new Map([...page.messages,...old].map(m=>[m.seq,m])).values()].sort((a,b)=>a.seq-b.seq));
   setArchiveBefore(page.more?page.messages.at(-1)!.seq:0);
   setNotice(page.messages.length?{checked:page.messages.length}:'主机上暂无可补收的记录。');
  }catch(e){if(current===inbox.current&&selected.current===id)setNotice(errorText(e));}
  finally{setArchiveBusy(false);}
 };
 const earlier=()=>void act(async()=>{const id=selection,identity=account.current;const before=messages[0].seq,local=inbox.current?await inbox.current.history(id,conversation?.joinedSeq??0,before):undefined;const page=local?.messages.length?{messages:local.messages,hasMore:true}:await socialFetch<SocialHistory>(socialPath+'/threads/'+id+'/messages?before='+before);if(selected.current!==id||account.current!==identity)return;setMessages(old=>[...new Map([...page.messages,...old].map(m=>[m.seq,m])).values()].sort((a,b)=>a.seq-b.seq));setHasMore(page.hasMore);});
 const requestCount=data?data.requests.filter(r=>r.to.id===data.me.id).length+data.invitations.length:0;
 const contactsRoot=useRef<HTMLDivElement>(null);
 const [contactTarget,setContactTarget]=useState<ContactTarget|null>(null);
 const navigate=(view:SocialPanel)=>{if(view==='fuel')setFuelThread('');setSelection('');setPanel(view);setNotice('');setContactTarget(null);};
 const openContacts=(target:ContactTarget)=>{navigate('contacts');setContactTarget(target);};
 useEffect(()=>{
  if(panel!=='contacts'||!contactTarget||!data)return;
  const section=contactsRoot.current?.querySelector<HTMLElement>('[data-contact="'+contactTarget+'"]');
  if(section instanceof HTMLDetailsElement)section.open=true;
  section?.scrollIntoView({block:'nearest'});
  section?.querySelector<HTMLElement>('input,summary,button')?.focus({preventScroll:true});
  setContactTarget(null);
 },[panel,contactTarget,data]);
 const refresh=()=>setRetry(n=>n+1);
 const syncLabel=error&&!authAction?'同步失败':status;
 const unread=data?.conversations.reduce((count,row)=>count+row.unread,0)??0;
 const detail=!!data&&(!!conversation||panel==='experts'||panel==='fuel');
 return <MeetingProvider actorId={data?.me.id??''} csrf={()=>csrf.current} conversations={data?.conversations??[]}>
  <div className={'social-app'+(detail?' showing-chat':'')}>
   <SocialNavigation panel={panel} accountName={data?.me.name} unread={unread} requests={requestCount} navigate={navigate}>
    {conversation&&data&&<section className="social-switcher"><h2>{uiText('最近会话')}</h2><ConversationList rows={data.conversations} active={selection} choose={choose}/></section>}
    {data?.inbox&&inbox.current&&<InboxSettings key={data.me.id} client={inbox.current} problem={inboxProblem} keyId={data.inbox.keyId} restored={refresh}/>}
    {!data?.inbox&&data?.storage&&<details className="social-storage"><summary><Icon name="cloud" size={17}/>{uiText('消息存储')}</summary><div>
     <strong>{data.storage.mode==='brain'?uiText('记录保存在自己的主机'):uiText('云端存储')}</strong>
     <small>{data.storage.mode==='brain'?(data.storage.online?uiText('主机在线'):uiText('主机离线，恢复后自动补收。')):data.storage.brainId?uiText('将已有记录核对后移到主机。原记录暂时保留。'):uiText('先在云舱账号设置中选择自己的主机。')}</small>
     {data.storage.mode==='cloud'&&<button disabled={busy||!data.storage.brainId} onClick={()=>void act(async()=>{await mutate('/brain/prepare',{});await mutate('/brain/migrate',{});},'记录已迁移并核对。旧云端副本尚未删除。')}>{uiText('启用主机存储')}</button>}
     {data.storage.pending>0&&<small>{data.storage.pending}{uiText(' 条加密消息等待主机保存')}</small>}</div>
    </details>}
   </SocialNavigation>
   <main className="social-main">
    <header className="social-toolbar">
     <div className="social-crumb"><Icon name="town" size={16}/><span>{uiText('我的城镇')}</span><Icon name="chevron" size={12}/><strong>{uiText('邻里会馆')}</strong></div>
     <div className="social-status" role="status"><span className={syncLabel==='实时同步'?'live':''}/>{uiText(syncLabel)}<button onClick={refresh} aria-label={uiText('刷新')} title={uiText('刷新')}><Icon name="refresh" size={15}/></button></div>
    </header>
    {data&&inboxProblem&&!conversation&&<p role="alert" className="social-error">{uiText(inboxProblem)}</p>}
    {data&&error&&<p role="alert" className="social-error">{uiText(error)}</p>}
    {!conversation&&notice&&<p className="social-notice" role="status">{noticeLabel(notice)}</p>}
    {data&&panel==='contacts'?<div className="social-scroll"><div className="social-page social-contacts" ref={contactsRoot}>
     <header className="social-page-title"><h2>{uiText('通讯录')}</h2></header>
     <div className="social-contacts-layout"><div className="social-directory">
      {(data.requests.length>0||data.invitations.length>0)&&<section className="social-card"><h3>{uiText('好友申请与邀请')}</h3>
    {data.requests.map(r=><article className="social-request" key={r.id}><span>{r.from.id===data.me.id?uiText('等待 ')+r.to.name+uiText(' 接受'):r.from.name+uiText(' 想添加你为好友')}</span>{r.to.id===data.me.id&&<div><button disabled={busy} aria-label={uiText('接受 ')+r.from.name+uiText(' 的好友申请')} onClick={()=>void act(()=>mutate('/requests/'+r.id+'/answer',{accept:true}))}>{uiText('接受')}</button><button disabled={busy} aria-label={uiText('拒绝 ')+r.from.name+uiText(' 的好友申请')} onClick={()=>void act(()=>mutate('/requests/'+r.id+'/answer',{accept:false}))}>{uiText('拒绝')}</button></div>}</article>)}
    {data.invitations.map(i=><article className="social-request" key={i.id}><strong>{i.name}</strong><small>{i.from.name}{uiText(' 邀请你加入')}</small><button disabled={busy} aria-label={uiText('加入 ')+i.name} onClick={()=>void act(async()=>{const result=await mutate<{threadId:string}>('/invitations/'+i.id+'/answer',{accept:true});choose(result.threadId);})}>{uiText('加入群聊')}</button><button disabled={busy} onClick={()=>void act(()=>mutate('/invitations/'+i.id+'/answer',{accept:false}))}>{uiText('拒绝邀请')}</button></article>)}
      </section>}
      <section className="social-card" data-contact="friends">
    <h3>{uiText('我的好友 ')}<span className="social-tally">{data.friends.length}</span></h3>{!data.friends.length&&<p className="social-muted">{uiText('添加好友后，会在这里显示。')}</p>}{data.friends.map(p=><article className="social-friend" key={p.id}><button className="social-contact" aria-label={uiText('与 ')+p.name+uiText(' 聊天')} disabled={busy} onClick={()=>void openFriend(p)}><Avatar name={p.name}/><strong>{p.name}</strong></button><details><summary>{uiText('更多')}</summary><button disabled={busy} onClick={()=>{if(window.confirm(uiText('删除好友 {0}？历史消息保留。',p.name)))void act(()=>mutate('/friends/remove',{accountId:p.id}));}}>{uiText('删除好友')}</button><button disabled={busy} onClick={()=>{if(window.confirm(uiText('屏蔽 {0}？将拒绝私聊和新申请。',p.name)))void act(()=>mutate('/friends/block',{accountId:p.id,enabled:true}));}}>{uiText('屏蔽')}</button></details></article>)}
      </section>
    {!!data.blocked.length&&<details className="social-card social-blocked"><summary>{uiText('已屏蔽账号')}</summary>{data.blocked.map(p=><p key={p.id}>{p.name}<button disabled={busy} onClick={()=>void act(()=>mutate('/friends/block',{accountId:p.id,enabled:false}))}>{uiText('取消屏蔽')}</button></p>)}</details>}
     </div><div className="social-directory-tools">
      <section className="social-card">
    <form className="social-add" data-contact="add" onSubmit={e=>{e.preventDefault();void findFriend();}}>
     <h3><Icon name="person"/>{uiText('添加好友')}</h3><label>{uiText('好友号')}<input value={code} onChange={e=>editFriendCode(e.target.value)} autoCapitalize="characters" maxLength={64} placeholder={uiText('输入对方的好友号')}/></label>
     <button className="social-primary" disabled={busy||lookup.status==='searching'||!code.trim()}>{uiText('查找好友')}</button>
    </form>
    {lookup.status==='error'&&<p className="social-error" role="alert">{lookup.message}</p>}
    {found&&<div className="social-found"><strong>{found.name}</strong>
     {requestStatus?<span role="status">{uiText(requestStatus)}</span>:<button disabled={busy} onClick={()=>void act(()=>mutate('/requests',{code:found.code}))}>{uiText('发送好友申请')}</button>}
    </div>}
      </section>
    <details className="social-profile social-card" data-contact="profile"><summary><Icon name="person"/>{uiText('我的名片')}</summary><p className="social-muted">{uiText('好友号可公开分享，与账号激活邀请码无关。')}</p><code>{data.me.code}</code><button onClick={()=>void (navigator.clipboard?.writeText(data.me.code)??Promise.reject()).then(()=>setNotice('好友号已复制。')).catch(()=>setNotice('请选中好友号复制。'))}>{uiText('复制好友号')}</button><form onSubmit={e=>{e.preventDefault();void act(()=>mutate('/profile',{name:nickname}),'昵称已保存。');}}><label>{uiText('我的昵称')}<input value={nickname} maxLength={80} onChange={e=>setNickname(e.target.value)}/></label><button disabled={busy||!nickname.trim()}>{uiText('保存昵称')}</button></form></details>
    <form data-contact="group" className="social-add social-card" onSubmit={e=>{e.preventDefault();if(groupPending.current?.name!==groupName.trim())groupPending.current={id:crypto.randomUUID(),name:groupName.trim()};void act(async()=>{const t=await mutate<{id:string}>('/groups',groupPending.current);groupPending.current=null;setGroupName('');choose(t.id);});}}><h3><Icon name="chat"/>{uiText('新建群聊')}</h3><label>{uiText('群名称')}<input value={groupName} maxLength={80} onChange={e=>setGroupName(e.target.value)}/></label><button disabled={busy||!groupName.trim()}>{uiText('创建群聊')}</button></form>
     </div></div>
    </div></div>:conversation?<><header className="social-chat-heading"><button className="social-back" aria-label={uiText('返回会话列表')} onClick={()=>{drafts.current.set(selection,draft);setSelection('');}}><Icon name="chevron"/></button><Avatar name={conversation.name} group={conversation.kind==='group'}/><div><h2>{conversation.name}</h2><small>{conversation.kind==='group'?conversation.members.length+uiText(' 位成员'):uiText('私聊 · 同账号设备同步')}</small></div><MeetingActions threadId={conversation.id} canSend={conversation.canSend}/>{conversation.kind==='group'&&<button onClick={()=>{drafts.current.set(selection,draft);setFuelThread(conversation.id);setPanel('fuel');setSelection('');}}>{uiText('群聊额度池')}</button>}{conversation.kind==='group'&&<button onClick={()=>setSettings(v=>!v)}><Icon name="settings" size={16}/>{uiText('群设置')}</button>}</header>
   <MeetingStartError threadId={conversation.id}/>
   {settings&&<section className="social-group-settings" aria-label={uiText('群成员与设置')}><h3>{uiText('群成员')}</h3>{conversation.members.map(p=><span key={p.id}>{p.name}{conversation.ownerId===data?.me.id&&p.id!==data.me.id&&<button disabled={busy} onClick={()=>void act(()=>mutate('/groups/'+selection+'/manage',{action:'remove',accountId:p.id}))}>{uiText('移除')}</button>}</span>)}<h3>{uiText('邀请好友')}</h3>{data?.friends.filter(p=>!conversation.members.some(m=>m.id===p.id)).map(p=><button key={p.id} disabled={busy} aria-label={uiText('邀请 ')+p.name+uiText(' 入群')} onClick={()=>void act(()=>mutate('/groups/'+selection+'/invite',{accountId:p.id}),'入群邀请已发送。')}>{p.name} ＋</button>)}{conversation.ownerId===data?.me.id?<><form onSubmit={e=>{e.preventDefault();const n=new FormData(e.currentTarget).get('name');void act(()=>mutate('/groups/'+selection+'/manage',{action:'rename',name:n}));}}><label>{uiText('修改群名称')}<input name="name" defaultValue={conversation.name} maxLength={80} required/></label><button disabled={busy}>{uiText('保存群名称')}</button></form><button disabled={busy} onClick={()=>{if(window.confirm(uiText('解散群聊后，所有成员将无法继续访问此群。')))void act(()=>mutate('/groups/'+selection+'/manage',{action:'disband'}));}}>{uiText('解散群聊')}</button></>:<button disabled={busy} onClick={()=>{if(window.confirm(uiText('退出此群？重新加入后只能看到新消息。')))void act(()=>mutate('/groups/'+selection+'/manage',{action:'leave'}));}}>{uiText('退出群聊')}</button>}</section>}
   <div className="social-message-list" role="log" aria-label={uiText('聊天消息')} aria-live="polite">{data?.inbox?.archive&&!inbox.current?.secondary&&!inboxProblem&&archiveBefore>0&&<button className="social-earlier" disabled={archiveBusy} onClick={()=>void recoverArchive()}>{archiveBusy?uiText('正在补收…'):archiveBefore===Number.MAX_SAFE_INTEGER?uiText('从账号主机补收'):uiText('补收更早的主机记录')}</button>}{hasMore&&messages.length>0&&<button className="social-earlier" disabled={busy} onClick={earlier}>{uiText('加载更早消息')}</button>}{messages.map(m=><article className={'social-message'+(m.authorId===data?.me.id?' mine':'')} key={m.authorId+':'+m.id}><small>{conversation.members.find(p=>p.id===m.authorId)?.name??uiText('原群成员')} · {new Date(m.createdAt).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}{m.authorId===data?.me.id&&m.receipt&&receiptLabel(m.receipt)}{m.authorId===data?.me.id&&m.delivery&&(m.delivery==='saved'?uiText(' · 各方主机已保存'):uiText(' · 已进入加密投递队列'))}</small><p><MessageText text={m.text}/></p></article>)}{!messages.length&&!historyError&&<p className="social-muted">{conversation.kind==='group'?uiText('本次入群后还没有消息。'):uiText('还没有消息，向好友打个招呼吧。')}</p>}<div ref={bottom}/></div>
   {historyError&&<p className="social-error" role="alert">{uiText(historyError)}</p>}{notice&&<p className="social-notice" role="status">{noticeLabel(notice)}</p>}
   <form className="social-compose" onSubmit={e=>{e.preventDefault();send();}}><label className="social-visually-hidden" htmlFor="social-message">{uiText('消息内容')}</label><textarea id="social-message" rows={2} maxLength={16000} value={draft} onChange={e=>{setDraft(e.target.value);drafts.current.set(selection,e.target.value);}} onKeyDown={e=>{if(shouldSendOnEnter(e.nativeEvent,false)){e.preventDefault();send();}}} placeholder={conversation.canSend?uiText('写消息…'):uiText('好友关系已变化，历史消息保留')} disabled={!conversation.canSend}/><button disabled={busy||!!inboxProblem||!draft.trim()||!conversation.canSend} aria-label={uiText('发送消息')}><Icon name="arrow" size={18}/></button><small>{uiText('Enter 发送 · Shift+Enter 换行 · ')}{data?.inbox?uiText('账号加密 · 云端保留 3 天'):data?.storage?.mode==='brain'?uiText('自己的主机保存记录'):uiText('云端保存记录')}</small></form>
  </>:(panel==='fuel')&&data?<Fuel initialThread={fuelThread} friends={data.friends} key={data.me.id+':'+fuelThread} brainId={brainId} accountId={data.me.id} csrf={csrf.current} version={data.version} onBack={()=>fuelThread&&data.conversations.some(c=>c.id===fuelThread)?choose(fuelThread):setPanel('messages')}/>:panel==='experts'&&data?<Experts key={data.me.id} accountId={data.me.id} friends={data.friends} csrf={csrf.current} version={data.version} onBack={()=>setPanel('messages')}/>:<SocialInbox data={data} auth={authAction} error={error} openContacts={openContacts} choose={choose} refresh={refresh}/>}
   </main>
  </div><MeetingInvites/><MeetingOverlay/>
 </MeetingProvider>;
}
