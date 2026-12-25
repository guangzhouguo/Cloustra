import {uiText,interfaceLanguage} from '../language';
import {useEffect,useRef,useState} from 'react';
import type {MailAccountSummary,MailDraft,MailDraftInput,MailFolder,MailMessage,MailMessagePage,MailMessageSummary,MailSendReceipt} from '../../shared/mail';
import type {ServerDirectory} from '../../shared/agent-workbench';
import {mailImportTargets,type MailImportTarget} from './import-targets';
import {apiGet,apiPost,apiDelete,errorText} from '../api';
import {useSharedWorkspaceDirectory} from '../workspace-directory-client';
import {Icon} from '../icons';
import {RemoteDownload} from '../RemoteDownload';
import {MailBody} from './MailBody';
import {MailCompose,mailAccountPath,mailQuery} from './MailCompose';
import {MailConnect} from './MailConnect';
import {useMailAccounts,type MailDirectory} from './useMailAccounts';
import {HostMailbox} from './HostMailbox';
import {computerStorageKey} from '../computer-scope';
import './mail.css';
import './inbox.css';

const get=<T,>(path:string,signal?:AbortSignal)=>apiGet<T>(path,signal,60000);
const address=(value:MailMessageSummary['from'])=>value.map(a=>a.name?`${a.name} <${a.address}>`:a.address).join(', ');
type MailFlags=Pick<MailMessageSummary,'unread'|'flagged'>;
const draftInput=({updatedAt,...draft}:MailDraft):MailDraftInput=>draft;
type MailWorkspaceProps={title?:string;ready:boolean;onClose:()=>void;selectedAccountId?:string;onAccountChange?:(id:string)=>void;onAccountsChanged?:(accounts:MailAccountSummary[])=>void;closeLabel?:string};
export function MailWorkspace(props:MailWorkspaceProps){
 const directory=useMailAccounts(props.ready);
 const callback=useRef(props.onAccountsChanged);
 callback.current=props.onAccountsChanged;
 useEffect(()=>{if(directory.capabilities)callback.current?.(directory.accounts);},[directory.accounts,directory.capabilities]);
 return <MailWorkspaceView {...props} directory={directory}/>;
}
export function AddMailbox({directory,onClose,onSelect}:{directory:MailDirectory;onClose:()=>void;onSelect:(id:string)=>void}){
 return <MailConnect capabilities={directory.capabilities} connectWeb={directory.connectWeb}
  onClose={()=>{onClose();directory.refresh();}}
  onConnected={(account,webId)=>{
   onClose();
   if(account){directory.accept(account);onSelect(account.id);}
   else if(webId)onSelect(webId);
   else directory.refresh();
  }}/>;
}
export function MailWorkspaceView(props:MailWorkspaceProps&{directory:MailDirectory}){
 // A new host or access grant must never inherit a reader, a draft or a pending click.
 return <MailView key={computerStorageKey('mail.view')} {...props}/>;
}

function MailView({directory,ready,onClose,selectedAccountId,onAccountChange,closeLabel='返回应用',title}:MailWorkspaceProps&{directory:MailDirectory}){
 const key=computerStorageKey('mail.selected.v1');
 const [chosen,choose]=useState(()=>{try{return localStorage.getItem(key)??'';}catch{return '';}});
 const [connecting,setConnecting]=useState(false);
 const [renew,setRenew]=useState('');
 const {entries,canAdd,error,loaded}=directory;
 const stored=(entry:typeof entries[number])=>'account' in entry?entry.account.id:entry.room.archive?.id;
 const explicit=entries.find(entry=>entry.id===(selectedAccountId??chosen));
 const active=explicit??(selectedAccountId===undefined?entries.find(entry=>stored(entry)===chosen)??entries.find(entry=>stored(entry))??(loaded&&entries.length===1&&'room' in entries[0]&&entries[0].room.restored?entries[0]:undefined):undefined);
 const selected=active&&stored(active);
 useEffect(()=>{
  if(selectedAccountId!==undefined||!active)return;
  choose(active.id);
  // Only an opaque host record ID survives a visit. Credentials and message data stay on the host.
  if(selected)try{localStorage.setItem(key,selected);}catch{/* Storage is optional. */}
 },[selectedAccountId,active?.id,selected,key]);
 const account=active&&'account' in active?active.account:undefined;
 const room=active&&'room' in active?active.room:undefined;
 const [alternate,setAlternate]=useState<{id:string;mode:'saved'|'simple'|'web'}>();
 const prepared=room?.archive?.prepared;
 const mode=room&&alternate?.id===room.id?alternate.mode:prepared?'saved':'web';
 const select=(id:string)=>{setAlternate(undefined);setRenew('');choose(id);onAccountChange?.(id);};
 const expired=account?.status==='needs-login'&&(account.provider==='qq'||account.provider==='gmail')&&directory.capabilities?.canConfigure
  ?{provider:account.provider,address:account.address,reconnectAccountId:account.id} as const:undefined;
 const switchLabel=mode!=='web'?prepared?uiText('打开官网'):uiText('返回邮箱网页'):room?.archive?uiText('查看主机邮件库'):uiText('简洁视图');
 const cached=prepared&&mode==='saved'&&!!error;
 const status=cached?uiText('离线缓存'):active&&(room?(mode==='saved'?prepared?uiText('收件箱'):uiText('主机邮件库'):active.detail):active.warning||account?.sync?active.status:uiText('已连接'));
 return <main className="mail-workspace" aria-label={uiText('轻量邮箱')}>
  <header className="mail-top">
   <h1><Icon name="inbox" size={22}/>{title||uiText('邮箱')}</h1>
   {active&&<div className="mail-accountbar">
    {selectedAccountId!==undefined?<strong>{active.title}</strong>:
     <label><strong>{active.title}</strong><Icon name="chevron" size={15}/>
      <select aria-label={uiText('邮箱账号')} value={active.id} onChange={e=>select(e.target.value)}>
       {entries.map(a=><option key={a.id} value={a.id}>{a.title}{a.title===a.detail?'':' · '+a.detail}</option>)}
      </select>
     </label>}
    {ready&&<small className={active.warning||cached?'mail-warning':''}>{status && uiText(status)}</small>}
   </div>}
   <div className="mail-top-actions">
    {room&&(!prepared||mode==='web')&&<button type="button" className="mail-view-switch"
     onClick={()=>setAlternate(mode==='web'?{id:room.id,mode:room.archive?'saved':'simple'}:undefined)}
     aria-label={prepared?uiText('返回邮件列表'):switchLabel} title={prepared?uiText('返回邮件列表'):switchLabel}>
     <Icon name={mode==='web'?'folder':'external'} size={17}/><span>{prepared?uiText('返回邮件列表'):mode==='web'&&room.archive?uiText('主机存档'):switchLabel}</span>
    </button>}
    <button type="button" disabled={!ready} onClick={directory.refresh} aria-label={uiText('刷新邮箱')} title={uiText('刷新邮箱')}><Icon name="refresh" size={17}/></button>
    <button type="button" disabled={!canAdd} onClick={()=>setConnecting(true)} aria-label={title?uiText('添加邮箱'):uiText('连接邮箱')} title={uiText('添加邮箱')}><Icon name="plus" size={17}/><span>{uiText('添加邮箱')}</span></button>
    <button type="button" onClick={onClose}>{closeLabel}</button>
   </div>
  </header>
  {!ready&&<p role="status">{prepared?uiText('主机离线，当前显示上次同步的邮件。'):uiText('主机暂不可达，连接恢复后可读取邮件。')}</p>}
  {error&&!cached&&<p className="mail-error" role="alert">{uiText(error)}</p>}
  {!loaded&&!error&&ready&&!active&&<p role="status">{uiText('正在连接主机邮箱…')}</p>}
  {loaded&&!entries.length&&canAdd&&!error&&<div className="mail-empty">
   <Icon name="inbox" size={40}/><h2>{title?uiText('邮局还没有邮箱房间'):uiText('添加邮箱')}</h2>
   <p>{uiText('选择 QQ 邮箱或 Gmail，登录后在各设备使用主机上的邮箱网页。')}</p>
   <button className="mail-primary" type="button" onClick={()=>setConnecting(true)}>{uiText('添加第一个邮箱')}</button>
  </div>}
  {loaded&&!active&&selectedAccountId===undefined&&entries.length>0&&<div className="mail-empty">
   {entries.map(entry=><button type="button" key={entry.id} onClick={()=>select(entry.id)}><Icon name="external"/>{uiText('继续网页登录')} · {entry.title}</button>)}
  </div>}
  {expired&&<div className="mail-host-tools">
   <span>{uiText('授权已失效，已保存的邮件仍可阅读。')}</span>
   <button disabled={!ready} onClick={()=>setRenew(expired.reconnectAccountId)}>{uiText('重新授权')}</button>
  </div>}
  {expired&&renew===expired.reconnectAccountId&&ready&&<MailConnect key={'renew:'+renew} capabilities={directory.capabilities}
   initial={expired} onClose={()=>setRenew('')} onConnected={result=>{
    setRenew('');
    if(result?.id===renew)directory.accept(result);
    else directory.refresh();
   }}/>}
  {account&&<AccountMailbox sync={directory.sync} key={account.id} account={account} ready={ready} canConfigure={!!directory.capabilities?.canConfigure} onAccountsChanged={directory.reload}/>}
  {room&&loaded&&mode==='saved'&&!room.archive&&!error&&<p role="status">{uiText('主机邮件库不可用，请刷新邮箱。')}</p>}
  {room&&loaded&&(mode!=='saved'||room.archive)&&<HostMailbox onSelect={select} key={room.id} room={room} directory={directory} ready={ready} mode={mode} openLive={()=>setAlternate({id:room.id,mode:'web'})}/>}
  {connecting&&canAdd&&<AddMailbox directory={directory} onClose={()=>setConnecting(false)} onSelect={select}/>}
 </main>;
}
const PROTOCOL_PAGE_SIZE=20;
function uniqueMail(items:MailMessageSummary[]){
 const seen=new Set<string>();
 return items.filter(row=>{
  if(seen.has(row.id))return false;
  seen.add(row.id);
  return true;
 });
}
function AccountMailbox({sync,account,ready,canConfigure,onAccountsChanged}:{sync:number;account:MailAccountSummary;ready:boolean;canConfigure:boolean;onAccountsChanged:()=>void}){
 const base=mailAccountPath(account.id),[folders,setFolders]=useState<MailFolder[]>([]),[folder,setFolder]=useState(account.inboxSummary?.folderId??''),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState<MailMessagePage|null>(null),[selected,setSelected]=useState<MailMessageSummary|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[compose,setCompose]=useState<MailDraftInput|null>(null),[drafts,setDrafts]=useState<MailDraft[]|null>(null),[receipts,setReceipts]=useState<MailSendReceipt[]>([]),[draftOffset,setDraftOffset]=useState<number|null>(null),[manage,setManage]=useState(false);
 const scope=useRef(0),readGeneration=useRef(0),viewKey=useRef(''),mounted=useRef(true),flagFlight=useRef(false);const [mutationRefresh,setMutationRefresh]=useState(0);const [flagging,setFlagging]=useState(false);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const loadingOlder=useRef<number|null>(null),listScrollTop=useRef(0),listRevision=useRef(account.revision);
 const latestRefresh=useRef(0),folderRefresh=useRef(0),lastMutation=useRef(0);
 const bodies=useRef(new Map<string,MailMessage>());
 // A body commit can wake all workspaces. Only an index change needs a new page.
 const indexVersion=account.inboxSummary?.indexRevision??sync;
 useEffect(()=>{
  if(!ready)return;
  const c=new AbortController(),generation=readGeneration.current;
  const current=()=>!c.signal.aborted&&mounted.current&&!flagFlight.current&&generation===readGeneration.current;
  const force=folderRefresh.current!==refresh;
  folderRefresh.current=refresh;
  void get<{items:MailFolder[]}>(base+'/folders?refresh='+String(force),c.signal).then(value=>{
   if(!current())return;
   setFolders(value.items);
   setFolder(old=>value.items.some(f=>f.id===old)?old:value.items.find(f=>f.role==='inbox')?.id??value.items[0]?.id??'');
  }).catch(e=>{if(current())setError(errorText(e));});
  return()=>c.abort();
 },[base,account.revision,refresh,mutationRefresh,ready,indexVersion]);
 const isInbox=account.inboxSummary?.folderId===folder||folders.some(f=>f.role==='inbox'&&f.id===folder);
 const inboxSync=isInbox&&!search?indexVersion:0;
 useEffect(()=>{
  const generation=++scope.current,reads=readGeneration.current,key=JSON.stringify([base,folder,search]);
  const changed=viewKey.current!==key;
  // IMAP cursors belong to one grant. Discard older pages without closing the reader or composer.
  const renewed=listRevision.current!==account.revision;
  listRevision.current=account.revision;
  if(changed||renewed){listScrollTop.current=0;viewKey.current=key;setPage(null);setError('');}
  if(changed)setSelected(null);
  if(!folder||!ready){setBusy(false);return;}
  const c=new AbortController(),current=()=>!c.signal.aborted&&mounted.current&&!flagFlight.current&&scope.current===generation&&reads===readGeneration.current;
  const force=latestRefresh.current!==refresh;
  latestRefresh.current=refresh;
  if(force||changed||renewed||lastMutation.current!==mutationRefresh)setBusy(true);
  lastMutation.current=mutationRefresh;
  const path=base+'/messages?'+mailQuery({folderId:folder,query:search,limit:String(PROTOCOL_PAGE_SIZE)});
  void get<MailMessagePage>(path+(force?'&refresh=true':''),c.signal).then(next=>{
   if(!current())return;
   setError('');
   setPage(old=>{
    if(!changed&&!force&&old&&old.items.length>PROTOCOL_PAGE_SIZE&&next.cursor&&next.items.length===PROTOCOL_PAGE_SIZE){
     const last=next.items.at(-1)?.id;
     const overlap=old.items.findIndex(row=>row.id===last);
     if(overlap>=0)return {...next,items:uniqueMail([...next.items,...old.items.slice(overlap+1)]),cursor:old.cursor};
    }
    return {...next,items:uniqueMail(next.items)};
   });
   setSelected(old=>old?next.items.find(row=>row.id===old.id)??old:old);
  }).catch(e=>{if(current())setError(errorText(e));}).finally(()=>{if(current())setBusy(false);});
  return()=>c.abort();
 },[base,account.revision,folder,search,refresh,mutationRefresh,ready,inboxSync]);
 const more=async()=>{
  if(!ready||drafts||!page?.cursor||busy||flagFlight.current||loadingOlder.current===scope.current)return;
  const generation=scope.current,reads=readGeneration.current,cursor=page.cursor;
  const current=()=>mounted.current&&!flagFlight.current&&generation===scope.current&&reads===readGeneration.current;
  loadingOlder.current=generation;
  setBusy(true);
  try{
   const next=await get<MailMessagePage>(base+'/messages?'+mailQuery({folderId:folder,query:search,limit:String(PROTOCOL_PAGE_SIZE),cursor}));
   if(!current())return;
   setError('');
   setPage(p=>p?.cursor===cursor?{...next,items:uniqueMail([...p.items,...next.items])}:p);
  }catch(e){if(current())setError(errorText(e));}
  finally{
   if(loadingOlder.current===generation)loadingOlder.current=null;
   if(current())setBusy(false);
  }
 };
 const scrollList=(list:HTMLElement)=>{
  const forward=list.scrollTop>listScrollTop.current;
  listScrollTop.current=list.scrollTop;
  if(forward&&!error&&list.scrollHeight-list.scrollTop-list.clientHeight<=120)void more();
 };
 const loadDrafts=async(offset=0)=>{const generation=scope.current;try{const [value,sends]=await Promise.all([get<{items:MailDraft[];nextOffset:number|null}>('/api/mail/drafts?'+mailQuery({accountId:account.id,offset:String(offset),limit:'30'})),get<{items:MailSendReceipt[]}>('/api/mail/sends?'+mailQuery({accountId:account.id,offset:'0',limit:'30'}))]);if(mounted.current&&generation===scope.current){setDrafts(old=>offset?[...(old??[]),...value.items]:value.items);setDraftOffset(value.nextOffset);setReceipts(sends.items);setSelected(null);}}catch(e){if(mounted.current)setError(errorText(e));}};
 const flag=async(target:MailMessageSummary,patch:Partial<MailFlags>)=>{
  if(flagFlight.current||!mounted.current)return;
  flagFlight.current=true;readGeneration.current++;setBusy(false);setFlagging(true);
  try{
   await apiPost(base+'/messages/'+encodeURIComponent(target.id)+'/flags',{folderId:target.folderId,...patch},60000);
   if(!mounted.current)return;
   setError('');
   const matches=(item:MailMessageSummary)=>item.id===target.id&&item.folderId===target.folderId;
   setPage(old=>old?{...old,items:old.items.map(item=>matches(item)?{...item,...patch}:item)}:old);
   setSelected(old=>old&&matches(old)?{...old,...patch}:old);
   if(patch.unread!==undefined&&patch.unread!==target.unread){const change=patch.unread?1:-1;setFolders(old=>old.map(item=>item.id===target.folderId&&item.unread!==undefined?{...item,unread:Math.max(0,item.unread+change)}:item));}
  }finally{readGeneration.current++;flagFlight.current=false;if(mounted.current){setFlagging(false);setMutationRefresh(v=>v+1);}}
 };
 const write=(message?:MailMessage)=>{setCompose({accountId:account.id,to:message?message.from.map(a=>a.address).join(', '):'',cc:'',bcc:'',subject:message?(/^re:/i.test(message.subject)?message.subject:'Re: '+message.subject):'',text:message?'\n\n—— 原邮件 ——\n'+message.text.slice(0,40000):'',attachmentIds:[],...(message?{reply:{folderId:message.folderId,messageId:message.id}}:{})});};
 return <><div className={'mail-panels'+(selected?' mail-reading':'')}><aside className="mail-folders"><button type="button" className="mail-primary mail-write" disabled={!ready} onClick={()=>write()}><Icon name="edit"/>{uiText('写邮件')}</button><nav aria-label={uiText('邮箱文件夹')}>{folders.map(f=><button key={f.id} type="button" aria-current={!drafts&&folder===f.id?'page':undefined} onClick={()=>{setDrafts(null);setSelected(null);setFolder(f.id);}}><Icon name={f.role==='inbox'?'inbox':'folder'} size={16}/><span>{f.name}</span>{!!f.unread&&<small>{f.unread}</small>}</button>)}<button type="button" aria-current={drafts?'page':undefined} onClick={()=>void loadDrafts()}><Icon name="file" size={16}/>{uiText('主机草稿与回执')}</button></nav><button type="button" className="mail-manage" onClick={()=>setManage(true)}><Icon name="settings" size={16}/>{uiText('账号设置')}</button></aside>
 <section className="mail-list" aria-label={uiText('邮件列表')} onScroll={e=>scrollList(e.currentTarget)}><form className="mail-search" onSubmit={e=>{e.preventDefault();setDrafts(null);setSearch(query);setRefresh(v=>v+1);}}><Icon name="search" size={17}/><input type="search" aria-label={uiText('搜索邮件')} placeholder={uiText('搜索当前文件夹')} value={query} onChange={e=>setQuery(e.target.value)} maxLength={500}/><button type="submit" disabled={!ready}>{uiText('搜索')}</button></form><div className="mail-list-meta"><strong>{drafts?uiText('主机草稿'):folders.find(f=>f.id===folder)?.name||uiText('邮件')}</strong><button type="button" disabled={!ready} aria-label={uiText('刷新邮件')} onClick={()=>drafts?void loadDrafts():setRefresh(v=>v+1)}><Icon name="refresh" size={15}/></button></div>{page&&!drafts&&<small className="mail-sync">{page.hostStored?uiText('主机邮件库'):page.source==='cache'?uiText('主机缓存'):uiText('已同步')} · {new Date(page.syncedAt).toLocaleString(interfaceLanguage())}</small>}{error&&<p role="alert">{uiText(error)}</p>}{busy&&<p role="status">{uiText('正在同步邮件…')}</p>}
 {drafts?<><ul className="mail-messages">{drafts.map(d=><li key={d.id}><button type="button" onClick={()=>setCompose(draftInput(d))}><strong>{d.subject||uiText('（无主题草稿）')}</strong><small>{d.to||uiText('未填写收件人')}</small></button></li>)}</ul>{draftOffset!==null&&<button type="button" onClick={()=>void loadDrafts(draftOffset)}>{uiText('更多草稿')}</button>}<h3 className="mail-history-title">{uiText('最近发送回执')}</h3>{receipts.map(r=><p className="mail-send-row" key={r.requestId}>{r.status==='sent'?uiText('服务器已接受'):r.status==='failed'?uiText('未接受'):r.status==='sending'?uiText('正在提交'):uiText('结果待核对')}<small>{r.error||r.requestId}</small></p>)}</>:<><ul className="mail-messages">{page?.items.map(m=><li key={m.id}><button type="button" className={(selected?.id===m.id?'selected ':'')+(m.unread?'unread':'')} onClick={()=>setSelected(m)}><span className="mail-message-from"><span title={address(m.from)}>{m.from.map(a=>a.name||a.address).join(', ')||uiText('未知发件人')}</span>{m.flagged&&<Icon name="pin" size={14}/>}{m.date&&<time dateTime={m.date}>{new Date(m.date).toLocaleDateString(interfaceLanguage(),{month:'short',day:'numeric'})}</time>}</span><strong>{m.subject||uiText('（无主题）')}</strong>{(m.preview||m.hasAttachments)&&<small>{m.hasAttachments&&<Icon name="attach" size={13}/>}{m.preview}</small>}</button></li>)}</ul>{!busy&&!page?.items.length&&!error&&<p className="mail-muted">{uiText('此文件夹没有匹配的邮件。')}</p>}{page?.cursor&&<button type="button" disabled={busy} onClick={()=>void more()}>{uiText('加载更多邮件')}</button>}</>}
 </section><section className="mail-reader" aria-label={uiText('邮件阅读')}><button type="button" className="mail-back" aria-label={uiText('返回邮件列表')} onClick={()=>setSelected(null)}>{uiText('← 返回列表')}</button>{selected?<Reader bodies={bodies.current} key={folder+'/'+selected.id} account={account} selected={selected} ready={ready} onReply={write} onFlag={flag} flagging={flagging}/>:<div className="mail-empty"><Icon name="book" size={36}/><h2>{uiText('选择一封邮件阅读')}</h2></div>}</section></div>
 {compose&&<MailCompose key={account.id+':'+(compose.id??'new')} account={account} initial={compose} onClose={()=>setCompose(null)} onSaved={()=>{if(drafts)void loadDrafts();}}/>}
 {manage&&<div className="mail-overlay"><section className="mail-dialog" role="dialog" aria-modal="true" aria-label={uiText('邮箱账号设置')}><header><h2>{account.label||account.address}</h2><button type="button" aria-label={uiText('关闭账号设置')} onClick={()=>setManage(false)}><Icon name="close"/></button></header><p>{account.address}</p>{!canConfigure?<p>{uiText('请在主机上管理账号连接和 Agent 访问权限。')}</p>:<><label className="mail-check"><input type="checkbox" checked={account.agentEnabled} onChange={e=>{void apiPost(base+'/agent',{enabled:e.target.checked},60000).then(onAccountsChanged).catch(e=>setError(errorText(e)));}}/>{uiText('允许 Agent 读取邮件与建立草稿')}</label><p>{uiText('移除会删除主机上的邮箱连接、凭据、缓存和本地草稿。邮箱服务器上的邮件会保留。')}</p><button type="button" onClick={()=>{if(!window.confirm(uiText('从此主机移除 {0}？',account.address)))return;void apiDelete(base,{},60000).then(onAccountsChanged).catch(e=>{setError(errorText(e));onAccountsChanged();});}}>{uiText('移除邮箱连接')}</button></>}</section></div>}
 </>;
}
function Reader({account,selected,ready,onReply,onFlag,flagging,bodies}:{bodies:Map<string,MailMessage>;account:MailAccountSummary;selected:MailMessageSummary;ready:boolean;onReply:(message:MailMessage)=>void;onFlag:(target:MailMessageSummary,patch:Partial<MailFlags>)=>Promise<void>;flagging:boolean}){
 const key=JSON.stringify([selected.folderId,selected.id]);
 const [message,setMessage]=useState<MailMessage|null>(()=>bodies.get(key)??null),[error,setError]=useState(''),[importing,setImporting]=useState<string|null>(null);
 const base=mailAccountPath(account.id),path=base+'/messages/'+encodeURIComponent(selected.id);
 const [retry,setRetry]=useState(0);
 const progress=account.inboxSummary?.folderId===selected.folderId?account.inboxSummary.bodyCount:undefined;
 const startedAt=useRef(progress);
 // Do not abort an in-flight request on progress for another letter. If
 // this read failed, a later host commit can supply the body from SQLite.
 useEffect(()=>{
  if(error&&!message&&progress!==undefined&&progress>(startedAt.current??0)){
   startedAt.current=progress;
   setRetry(n=>n+1);
  }
 },[error,message,progress]);
 useEffect(()=>{
  if(!ready||bodies.has(key))return;
  startedAt.current=progress;
  const c=new AbortController();setError('');
  void get<MailMessage>(path+'?'+mailQuery({folderId:selected.folderId}),c.signal).then(value=>{
   if(c.signal.aborted)return;
   if(value.id!==selected.id||value.folderId!==selected.folderId)throw Error('邮件来源不匹配。');
   if(bodies.size>=12)bodies.delete(bodies.keys().next().value!);
   bodies.set(key,value);setMessage(value);
  }).catch(e=>{if(!c.signal.aborted)setError(errorText(e));});
  return()=>c.abort();
 },[path,selected.folderId,ready,key,bodies,retry]);
 // Only this explicitly opened reader can mark a letter read. Consume the
 // intent once, so a manual "mark unread" or a failed write stays intact.
 const readOnOpen=useRef(selected.unread);
 const flag=async(patch:Partial<MailFlags>)=>{
  if(patch.unread!==undefined)readOnOpen.current=false;
  setError('');
  try{await onFlag(selected,patch);}catch(e){setError(errorText(e));}
 };
 useEffect(()=>{
  if(!readOnOpen.current||!message||!ready||flagging||account.status==='needs-login')return;
  if(!selected.unread){readOnOpen.current=false;return;}
  const markVisible=()=>{if(!document.hidden&&readOnOpen.current)void flag({unread:false});};
  if(!document.hidden){markVisible();return;}
  document.addEventListener('visibilitychange',markVisible);
  return ()=>document.removeEventListener('visibilitychange',markVisible);
 },[message,selected,ready,flagging,account.status,onFlag]);
 return <>{error&&<p role="alert">{uiText(error)}{!message&&<button type="button" disabled={!ready} onClick={()=>setRetry(n=>n+1)}>{uiText('重试读取正文')}</button>}</p>}{!message&&!error&&<p role="status">{ready?uiText('正在读取正文…'):uiText('正文尚未读取，主机恢复连接后自动取回。')}</p>}{message&&<><header className="mail-reader-heading"><h2>{message.subject||uiText('（无主题）')}</h2><p>{address(message.from)}</p><small>{uiText('收件人：')}{address(message.to)}{message.date&&' · '+new Date(message.date).toLocaleString(interfaceLanguage())}</small><div className="mail-reader-actions"><button type="button" disabled={!ready} onClick={()=>onReply(message)}>{uiText('回复')}</button><button type="button" disabled={!ready||flagging} onClick={()=>void flag({unread:!selected.unread})}>{selected.unread?uiText('标为已读'):uiText('标为未读')}</button><button type="button" disabled={!ready||flagging} onClick={()=>void flag({flagged:!selected.flagged})}>{selected.flagged?uiText('取消星标'):uiText('星标')}</button></div></header>{message.truncated&&<p role="status">{uiText('此邮件正文较长，当前显示部分内容。')}</p>}<MailBody html={message.html} text={message.text}/>{!!message.attachments.length&&<section className="mail-attachments" aria-label={uiText('邮件附件')}><h3>{uiText('附件')}</h3>{message.attachments.map(a=><div key={a.id}><Icon name="file"/><span>{a.name}<small>{Math.ceil(a.size/1024)} KB</small></span><RemoteDownload path={base+'/attachments/'+encodeURIComponent(a.id)+'?'+mailQuery({folderId:message.folderId,messageId:message.id})} download={a.name}>{uiText('下载')}</RemoteDownload><button type="button" disabled={!ready} onClick={()=>setImporting(a.id)}>{uiText('存入 M')}</button></div>)}</section>}{importing&&<ImportAttachment accountId={account.id} message={message} attachmentId={importing} onClose={()=>setImporting(null)}/>}</>}</>;
}
function ImportAttachment({accountId,message,attachmentId,onClose}:{accountId:string;message:MailMessage;attachmentId:string;onClose:()=>void}){
 const shared=useSharedWorkspaceDirectory(true),[serverSessions,setServerSessions]=useState<ServerDirectory['sessions']>([]),[serverFailure,setServerFailure]=useState(false);
 const sessions=mailImportTargets(shared.directory?.sessions??[],serverSessions);
 const [target,setTarget]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);const request=useRef(crypto.randomUUID());
 useEffect(()=>{const c=new AbortController();void apiGet<ServerDirectory>('/api/codex-server',c.signal).then(value=>{if(!c.signal.aborted)setServerSessions(value.sessions);}).catch(()=>{if(!c.signal.aborted)setServerFailure(true);});return()=>c.abort();},[]);
 useEffect(()=>{if(shared.error&&serverFailure)setError(errorText(shared.error));},[shared.error,serverFailure]);
 return <div className="mail-overlay"><section className="mail-dialog" role="dialog" aria-modal="true" aria-label={uiText('导入邮件附件')}><header><h2>{uiText('存入 M 空间')}</h2><button type="button" onClick={onClose}>{uiText('关闭')}</button></header><p>{uiText('选择附件所属的会话，邮件不会自动发送给 Agent。仅列出已绑定 Codex 或 Codex Server 的 M 空间；未绑定、ZCode 和已归档会话暂不支持。')}</p><label>{uiText('目标会话')}<select value={target} disabled={busy||saved} onChange={e=>{setTarget(e.target.value);request.current=crypto.randomUUID();}}><option value="">{uiText('请选择会话')}</option>{sessions.map(s=><option key={s.id} value={s.id}>{s.title||uiText('未命名会话')}</option>)}</select></label>{error&&<p role="alert">{uiText(error)}</p>}{saved?<p role="status">{uiText('附件已保存在所选会话的 M 空间。')}</p>:<button type="button" className="mail-primary" disabled={!target||busy} onClick={async()=>{setBusy(true);setError('');try{const doc=await apiPost<{threadId:string}>(mailAccountPath(accountId)+'/attachments/'+encodeURIComponent(attachmentId)+'/import',{folderId:message.folderId,messageId:message.id,threadId:target,requestId:request.current},60000);if(doc.threadId!==target)throw Error('附件保存位置不匹配。');setSaved(true);}catch(e){setError(errorText(e));}finally{setBusy(false);}}}>{busy?uiText('正在保存…'):uiText('确认存入所选会话')}</button>}</section></div>;
}
