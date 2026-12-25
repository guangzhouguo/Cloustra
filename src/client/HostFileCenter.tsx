import {sessionFileId} from '../shared/agent-workspace';
import {interfaceLanguage, uiText} from './language';
import {createPortal} from 'react-dom';
import {FileFinderEntry} from './FileFinderEntry';
import {useFileActions} from './use-file-actions';
import {FileSourceAddress} from './FileSourceAddress';
import {checkSessionCatalog,fileSessionLabels,FileSessionFilter,oldCatalogNotice,shortSessionName,unsupportedSessionCatalog} from './FileSessionFilter';
import {MAGIC_SPACE_CHANGED} from './magic-space-client';
import {catalogGeneration,removeFileSession} from './file-session-removal';
import {useDirectoryHost} from './WorkspaceNavigation';
import {LIBRARY_ORIGINAL_SAVED,originalEditor} from './library-original-client';
import {LibraryOriginalOpenWith} from './LibraryOriginalOpenWith';
import {FileSyncPanel} from './FileSyncPanel';
import {FileOpenWithDialog} from './FileOpenWithDialog';
import {useOptionalToolWindows} from './ToolWindows';
import {Fragment,useEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {apiFile,apiGet,apiPost,ApiResponseError,errorText,getAccessSignal,uploadLibraryFile} from './api';
import type {LibraryAction,LibraryActionResult,LibraryEntry,LibraryPage,LibraryPreview,LibrarySourceStatus,LibraryVersion} from '../shared/host-library';
import {LIBRARY_UPLOAD_LIMIT,libraryName} from '../shared/host-library';
import type {FileManagerPage,ManagedFile} from '../shared/file-manager';
import {Icon} from './icons';
import {bytes} from './formatting';
import {MarkdownFileContent} from './MarkdownFileContent';
import {RemoteDownload} from './RemoteDownload';
import {HostFilesPanel} from './HostFiles';
import {openFilePreview} from './file-preview-client';
import {documentBase,validateDocument} from './uw-document-client';
import type {UwDocument} from '../shared/uw-documents';
import {subscribeSyncEvents} from './sync-events';
import {LIBRARY_WORKSPACE_ID} from '../shared/office-workspace';
import {useDisabledApplications} from './application-center/plugin-preferences';
import {computerBasePath,computerStorageKey} from './computer-scope';
import {readWorkspaceDirectory} from './app-workspace-client';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import './host-file-center.css';

type ActionInput<T=LibraryAction>=T extends {requestId:string}?Omit<T,'requestId'>:never;
import {CenterPreview,recordFileUse,FileMark,FileOrigin,FormatFilter,itemReason,libraryItem,sessionItem,type CenterItem,type Format} from './CenterFiles';
import {isOfficeWorkspace} from '../shared/office-workspace';
import type {IconName} from './icons';
import './file-center-layout.css';

type View='files'|'recent'|'favorites'|'photos'|'backups'|'trash'|'sessions'|'office'|'host'|'sources'|'sync';
const views:Array<{id:View;label:string;icon:IconName}>=[
 {id:'recent',label:'最近使用',icon:'history'},{id:'favorites',label:'收藏',icon:'pin'},
 {id:'files',label:'我的文件',icon:'folder'},{id:'sessions',label:'会话文件',icon:'chat'},
 {id:'office',label:'文档空间',icon:'file'},{id:'host',label:'主机目录',icon:'computer'},
 {id:'photos',label:'照片与视频',icon:'image'},{id:'trash',label:'回收站',icon:'inbox'},
 {id:'sync',label:'同步任务',icon:'sync'},{id:'backups',label:'应用备份文件',icon:'folder'},{id:'sources',label:'数据来源',icon:'settings'},
];
const isManaged=(view:View)=>!['sessions','office','host','sources','sync'].includes(view);
const hasSessions=(view:View)=>['sessions','recent','office','favorites'].includes(view);
function dayGroup(time:string){
 const today=new Date();today.setHours(0,0,0,0);
 const before=new Date(today);before.setDate(before.getDate()-1);
 const date=new Date(time);return date>=today?uiText('今天'):date>=before?uiText('昨天'):uiText('更早');
}
function shortTime(time:string){
 if(!time)return '—';
 const date=new Date(time);
 return dayGroup(time)===uiText('更早')?date.toLocaleDateString(interfaceLanguage(),{month:'short',day:'numeric'}):date.toLocaleTimeString(interfaceLanguage(),{hour:'2-digit',minute:'2-digit',hour12:false});
}
const downloadPath=(entry:LibraryEntry)=>`/api/files/${entry.id}/download?revision=${entry.revision}`;
const targets=(entries:LibraryEntry[])=>entries.map(({id,revision})=>({id,revision}));

const inspectorQuery='(min-width:1100px)';
function subscribeInspector(notify:()=>void) {
 const media=window.matchMedia(inspectorQuery);
 media.addEventListener('change',notify);
 return ()=>media.removeEventListener('change',notify);
}
function LibraryDialog({title,onClose,busy=false,docked=false,children}:{title:string;onClose:()=>void;busy?:boolean;docked?:boolean;children:ReactNode}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const element=dialog.current;
  if(docked)element?.show();else element?.showModal();
  return ()=>element?.close();
 },[docked]);
 return <dialog ref={dialog} className={'file-center-dialog'+(docked?' file-inspector':'')} aria-label={title}
  onCancel={event=>{event.preventDefault();if(!busy)onClose();}}
  onKeyDown={event=>{if(docked&&event.key==='Escape'&&!busy){event.stopPropagation();onClose();}}}>
  <header><h2>{title}</h2><button type="button" aria-label={uiText('关闭{0}', title)} disabled={busy} onClick={onClose}><Icon name="close" size={20}/></button></header>{children}</dialog>;
}

function CenterRow({item,checked,viewing,disabled,selecting,onCheck,onOpen,children,onFavorite,onMore}:{
 item:CenterItem;checked:boolean;viewing:boolean;disabled:boolean;selecting:boolean;onCheck:()=>void;onOpen:()=>void;children:ReactNode;onFavorite:()=>void;onMore:()=>void;
}){
 const {entry,file}=item,favorite=entry?.favorite??file?.favorite,folder=entry?.kind==='folder',actions=useFileActions(onMore);
 const title=entry?uiText('打开{0} {1}',folder?uiText('文件夹'):uiText('文件'),item.name):item.name+' · '+item.origin;
 return <article {...actions} className="fc-row" data-active={checked||viewing} role="listitem">
  <input type="checkbox" aria-label={uiText('选择 {0}',item.name)} checked={checked} disabled={disabled} onChange={onCheck}/>
  <button type="button" className="fc-name" aria-label={title} disabled={!!entry?.trashedAt&&!selecting} onClick={selecting?onCheck:onOpen}>
   <FileMark name={item.name} folder={folder}/>
   <span><strong title={item.name}>{item.name}</strong><FileOrigin item={item}/>{file&&!file.available&&<small>{uiText('源文件暂不可读')}</small>}</span>
  </button>
  <FileOrigin item={item}/><time dateTime={item.time} title={item.time&&new Date(item.time).toLocaleString(interfaceLanguage())}>{shortTime(item.time)}</time>
  <div className="fc-actions">
   {favorite!==undefined&&!entry?.trashedAt&&<button type="button" className="fc-star" aria-pressed={favorite} aria-label={(favorite?uiText('取消收藏'):uiText('收藏'))+' '+item.name} disabled={disabled||file?.available===false} onClick={onFavorite}>{favorite?'★':'☆'}</button>}
   {children}
   {!entry?.trashedAt&&<button type="button" className="fc-more" aria-label={uiText('更多操作 {0}',item.name)} onClick={onMore}><Icon name="more" size={18}/></button>}
  </div>
 </article>;
}

function DraftDestination({items,choose}:{items:CenterItem[];choose:(session:AppWorkspaceSession)=>void}){
 const [sessions,setSessions]=useState<AppWorkspaceSession[]>(),[search,setSearch]=useState(''),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  void readWorkspaceDirectory(path=>apiGet(path,controller.signal)).then(value=>{
   if(!controller.signal.aborted)setSessions(value.sessions.filter(s=>!!sessionFileId(s)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));
  }).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
  return ()=>controller.abort();
 },[]);
 const shown=sessions?.filter(s=>s.title.toLowerCase().includes(search.trim().toLowerCase()));
 return <div className="fc-target">
  <p>{uiText('将在目标会话中确认 {0} 个附件，消息由你发送。',items.length)}</p>
  <input type="search" placeholder={uiText('搜索会话')} aria-label={uiText('搜索会话')} value={search} onChange={e=>setSearch(e.target.value)}/>
  {error?<p role="alert">{uiText(error)}</p>:!shown?<p role="status">{uiText('正在读取会话…')}</p>:!shown.length?<p>{uiText('没有找到可添加附件的会话')}</p>:
   shown.map(s=><button type="button" key={s.id} onClick={()=>choose(s)}><Icon name="chat" size={18}/><span>{s.title||uiText('未命名会话')}</span><small>{shortTime(s.updatedAt)}</small></button>)}
 </div>;
}

type EditDialog={kind:'mkdir';name:string}|{kind:'rename';name:string;entry:LibraryEntry}|{kind:'move';entries:LibraryEntry[]}|{kind:'copy';entries:LibraryEntry[]}|{kind:'trash';entries:LibraryEntry[]};
function FolderDestination({onChoose,busy}:{onChoose:(parentId?:string)=>void;busy:boolean}){
 const [parentId,setParent]=useState<string>(),[page,setPage]=useState<LibraryPage|null>(null),[error,setError]=useState('');
 useEffect(()=>{const controller=new AbortController();setError('');setPage(null);void apiGet<LibraryPage>('/api/files?'+new URLSearchParams({view:'files',...(parentId?{parentId}:{})}),controller.signal).then(setPage).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});return()=>controller.abort();},[parentId]);
 return <><nav className="file-center-breadcrumbs" aria-label={uiText('目标文件夹位置')}><button type="button" onClick={()=>setParent(undefined)}>{uiText('主机文件库')}</button>{page?.breadcrumbs.map(part=><button type="button" key={part.id} onClick={()=>setParent(part.id)}>{part.name}</button>)}</nav><div className="file-center-folder-picker">{error&&<p role="alert">{uiText(error)}</p>}{!page&&!error&&<p role="status">{uiText('正在读取文件夹…')}</p>}{page?.items.filter(item=>item.kind==='folder').map(item=><button key={item.id} type="button" aria-label={uiText('进入目标文件夹 {0}', item.name)} onClick={()=>setParent(item.id)}><Icon name="folder" size={20}/>{item.name}<span>›</span></button>)}{page&&!page.items.some(item=>item.kind==='folder')&&<p>{uiText('此位置没有子文件夹。')}</p>}{page?.nextOffset!==null&&page?.nextOffset!==undefined&&<button type="button" onClick={()=>{void apiGet<LibraryPage>('/api/files?'+new URLSearchParams({view:'files',offset:String(page.nextOffset),...(parentId?{parentId}:{})})).then(next=>setPage({...next,items:[...page.items,...next.items]})).catch(reason=>setError(errorText(reason)));}}>{uiText('继续读取文件夹')}</button>}</div><footer><button type="button" className="button primary" disabled={busy||!page} onClick={()=>onChoose(parentId)}>{uiText('选择此位置')}</button></footer></>;
}

function SessionDestination({entry,onAdded}:{entry:LibraryEntry;onAdded:(document:UwDocument)=>void}){
 const [sessions,setSessions]=useState<AppWorkspaceSession[]>([]),[threadId,setThread]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(false);
 const pending=useRef<{requestId:string;threadId:string;revision:number}|null>(null);
 useEffect(()=>{const controller=new AbortController();void readWorkspaceDirectory(path=>apiGet(path,controller.signal)).then(value=>{if(!controller.signal.aborted)setSessions(value.sessions.filter(session=>!session.archived));}).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});return()=>controller.abort();},[]);
 const save=async()=>{if(busy||!threadId)return;const body=pending.current??{requestId:crypto.randomUUID(),threadId,revision:entry.revision};pending.current=body;setBusy(true);setError('');try{const document=validateDocument(await apiPost<UwDocument>(`/api/files/${entry.id}/session`,body,120000),body.threadId);pending.current=null;onAdded(document);}catch(reason){const uncertain=!(reason instanceof ApiResponseError)||reason.status>=500;setRetry(uncertain);if(!uncertain)pending.current=null;setError(errorText(reason));}finally{setBusy(false);}};
 return <section className="file-center-session-destination" aria-label={uiText('复制到会话')}><p>{uiText('创建独立副本，沿用会话的编辑、批注和 Agent 工作流；后续修改不会自动回写文件库。')}</p><label>{uiText('目标会话')}<select aria-label={uiText('复制到目标会话')} value={threadId} disabled={busy||retry} onChange={event=>setThread(event.target.value)}><option value="">{uiText('请选择会话')}</option>{sessions.map(session=><option key={session.id} value={session.id}>{session.title||uiText('未命名会话')}</option>)}</select></label><button type="button" className="button" disabled={busy||!threadId||entry.size>50*1024*1024} onClick={()=>void save()}>{busy?uiText('正在核对…'):retry?uiText('核对同一次复制'):uiText('复制并打开 M 空间')}</button>{entry.size>50*1024*1024&&<p>{uiText('加入 M 空间的单个文件最大 50 MiB。')}</p>}{!sessions.length&&<p>{uiText('请先在项目中创建一个会话，再将文件复制到该会话。')}</p>}{error&&<p role="alert">{uiText(error)}</p>}</section>;
}

export function HostFileCenter({onDraft,ready,active=true,onHome,onSession,hostName,fileRequest,backLabel='返回应用中心'}:{onDraft?:(session:AppWorkspaceSession,items:CenterItem[])=>void;backLabel?:string;fileRequest?:{sequence:number;entry:LibraryEntry}|{sequence:number;view:'sync'|'files'|'conflicts'};ready:boolean;active?:boolean;onHome:()=>void;onSession?:(threadId:string)=>void;hostName?:string}){
 const [view,setView]=useState<View>('recent'),[parentId,setParent]=useState<string>(),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[offset,setOffset]=useState(0),[reload,setReload]=useState(0);
 const [page,setPage]=useState<LibraryPage|null>(null),[sessionPage,setSessionPage]=useState<FileManagerPage|null>(null),[sources,setSources]=useState<LibrarySourceStatus[]>([]),[selection,setSelection]=useState<string[]>([]);
 const [format,setFormat]=useState<Format>(''),[grid,setGrid]=useState(false),[selectMode,setSelectMode]=useState(false);
 const [inspected,setInspected]=useState<ManagedFile|null>(null),[source,setSource]=useState<ManagedFile|null>(null),[destination,setDestination]=useState<CenterItem[]|null>(null);
 const [mspace,setMspace]=useState(false),[owner,setOwner]=useState('');
 const labels=useMemo(()=>fileSessionLabels(sessionPage?.sessions),[sessionPage?.sessions]);
 const projectOf=owner.startsWith('project:')?owner.slice(8):'';
 const projectName=sessionPage?.sessions?.find(session=>session.threadId===(projectOf||owner))?.projectName;
 const ownerLabel=(id:string)=>isOfficeWorkspace(id)?uiText('文档空间'):labels.get(id)?.label??shortSessionName(id);
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[dialog,setDialog]=useState<EditDialog|null>(null);
 const toolHost=useOptionalToolWindows(),disabledApps=useDisabledApplications();
 const [original,setOriginal]=useState<LibraryEntry|null>(null);
 const [sessionOpenWith,setSessionOpenWith]=useState<ManagedFile|null>(null);
 const [selected,setSelected]=useState<LibraryEntry|null>(null),[preview,setPreview]=useState<LibraryPreview|null>(null),[versions,setVersions]=useState<LibraryVersion[]>([]),[image,setImage]=useState(''),[previewError,setPreviewError]=useState(''),[progress,setProgress]=useState(''),[attachOpen,setAttachOpen]=useState(false);
 const [detailView,setDetailView]=useState<'preview'|'history'>('preview');
 useEffect(()=>{setDetailView('preview');},[selected?.id]);
 const pending=useRef<{path:string;body:unknown}|null>(null),[uncertain,setUncertain]=useState(false);
 const uploads=useRef<Array<{file:File;requestId:string;parentId?:string;replaceId?:string;revision?:number;category:'file'|'backup'}>>([]),[uploadWaiting,setUploadWaiting]=useState(false);
 const writing=useRef(false),alive=useRef(true),uploadController=useRef<AbortController|null>(null),input=useRef<HTMLInputElement>(null),replacement=useRef<HTMLInputElement>(null);
 const scope=computerStorageKey('file-center'),scopeRef=useRef(scope);scopeRef.current=scope;
 useEffect(()=>{alive.current=true;const revoke=()=>{setSource(null);setDestination(null);setInspected(null);uploadController.current?.abort();uploads.current=[];pending.current=null;setPage(null);setSessionPage(null);setOwner('');setSessionOpenWith(null);setOriginal(null);setSelected(null);setPreview(null);setVersions([]);setImage('');setSources([]);setSelection([]);setUncertain(false);setUploadWaiting(false);};const access=getAccessSignal();access.addEventListener('abort',revoke);return()=>{alive.current=false;uploadController.current?.abort();access.removeEventListener('abort',revoke);};},[scope]);
 const refresh=()=>{setOffset(0);setReload(value=>value+1);};
 useEffect(()=>subscribeSyncEvents('documents','*',refresh),[]);
 useEffect(()=>{
  if(!hasSessions(view))return;
  const stop=subscribeSyncEvents('session-deleted','*',id=>{
   if(!id)return;
   setInspected(current=>current?.threadId===id?null:current);setSource(current=>current?.threadId===id?null:current);
   setDestination(null);setSelection([]);
   setSessionPage(before=>removeFileSession(before,id));
   setSessionOpenWith(file=>file?.threadId===id?null:file);
   if(id===owner||id===projectOf)setOwner('');
   refresh();
  });
  window.addEventListener(MAGIC_SPACE_CHANGED,refresh);return()=>{stop();window.removeEventListener(MAGIC_SPACE_CHANGED,refresh);};
 },[active,ready,view,owner,projectOf]);
 useEffect(()=>{window.addEventListener(LIBRARY_ORIGINAL_SAVED,refresh);return()=>window.removeEventListener(LIBRARY_ORIGINAL_SAVED,refresh);},[]);
 useEffect(()=>{if(!active||!ready)return;const resume=()=>{if(document.visibilityState==='visible')refresh();};window.addEventListener('focus',resume);window.addEventListener('online',resume);return()=>{window.removeEventListener('focus',resume);window.removeEventListener('online',resume);};},[active,ready]);
 useEffect(()=>{
  if(!active||!ready)return;const controller=new AbortController();setLoading(true);
  const read=async()=>{
   if(view==='sources'){const value=await apiGet<{items:LibrarySourceStatus[]}>('/api/files/sources',controller.signal);if(!controller.signal.aborted)setSources(value.items);return;}
   if(view==='host'||view==='sync')return;
   const filter={q:search,offset:String(offset),...(format?{format}:{})};
   const generation=catalogGeneration();
   const readSessions=async()=>{
    if(!hasSessions(view))return;
    const params=new URLSearchParams({...filter,center:view,...(mspace?{mspace:'1'}:{}),...(projectOf?{projectOf}:owner?{owner}:{})});
    let value:FileManagerPage;
    try{value=await apiGet<FileManagerPage>('/api/files/sessions?'+params,controller.signal,45000);}
    catch(reason){
     if(view!=='sessions'||format||projectOf||!unsupportedSessionCatalog(reason))throw reason;
     params.delete('center');if(!mspace)params.delete('owner');
     value=await apiGet<FileManagerPage>('/api/files/sessions?'+params,controller.signal,45000);
    }
    if(controller.signal.aborted||generation!==catalogGeneration())return;
    if(!Array.isArray(value?.items))throw new ApiResponseError(uiText('当前主机尚未提供会话文件目录。'),503);
    if(projectOf&&value.projectOf!==projectOf)throw Error(uiText('请更新主机后再按项目查看文件。'));
    if(mspace)checkSessionCatalog(value);
    setSessionPage(before=>offset&&before?{...value,items:[...before.items,...value.items.filter(item=>!before.items.some(old=>old.id===item.id))]}:value);
   };
   const readLibrary=async()=>{
    if(!isManaged(view))return;
    const params=new URLSearchParams({view,...filter,...(view==='recent'?{pick:'1'}:{}),...(view==='files'&&parentId?{parentId}:{})});
    let value:LibraryPage;
    try{value=await apiGet<LibraryPage>('/api/files?'+params,controller.signal);}
    catch(reason){
     if(view!=='recent'||format||!unsupportedSessionCatalog(reason))throw reason;
     params.delete('pick');value=await apiGet<LibraryPage>('/api/files?'+params,controller.signal);
     value={...value,items:value.items.filter(item=>item.category!=='backup')};
    }
    if(!Array.isArray(value?.items))throw Error(uiText('请刷新文件中心后重试。'));
    if(!controller.signal.aborted)setPage(before=>offset&&before?{...value,items:[...before.items,...value.items.filter(item=>!before.items.some(old=>old.id===item.id))]}:value);
   };
   await Promise.all([readLibrary(),readSessions().catch(reason=>{
    if(view!=='recent'&&view!=='favorites')throw reason;
    if(!controller.signal.aborted){setSessionPage(null);setNotice(uiText('暂时只显示我的文件，其他来源可稍后刷新。'));}
   })]);
  };
  void read().catch(reason=>{
   if(controller.signal.aborted)return;
   if(view==='sessions'&&mspace&&unsupportedSessionCatalog(reason)){setNotice(uiText(oldCatalogNotice));setSessionPage(null);setOffset(0);setOwner('');setMspace(false);return;}
   setError(reason instanceof ApiResponseError&&reason.status===404?'当前主机尚不支持文件中心，请更新主机后重试。':errorText(reason));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();
 },[active,ready,view,parentId,search,offset,reload,scope,mspace,owner,projectOf,format]);
 useEffect(()=>{
  setPreview(null);setVersions([]);setImage('');setPreviewError('');setAttachOpen(false);if(!selected||!ready)return;const controller=new AbortController();let url='';
  void(async()=>{const value=await apiGet<LibraryPreview>(`/api/files/${selected.id}/preview?revision=${selected.revision}`,controller.signal);if(controller.signal.aborted)return;setPreview(value);const history=await apiGet<{items:LibraryVersion[]}>(`/api/files/${selected.id}/history`,controller.signal);if(controller.signal.aborted)return;setVersions(history.items);if(value.kind==='image'){const blob=await apiFile(downloadPath(value.entry),controller.signal);if(controller.signal.aborted)return;url=URL.createObjectURL(new Blob([blob],{type:value.entry.mime}));setImage(url);}})().catch(reason=>{if(!controller.signal.aborted)setPreviewError(errorText(reason));});
  return()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
 },[selected,ready,scope]);
 const navigate=(next:View,folder?:string)=>{
  if(next===view)refresh();
  setFormat('');setInspected(null);setSelectMode(false);setGrid(next==='photos');setView(next);setSelected(null);setSessionOpenWith(null);
  setParent(folder);setQuery('');setSearch('');setOffset(0);setPage(null);setSessionPage(null);setOwner('');setMspace(false);setSelection([]);setError('');setNotice('');
 };
 const filterSessions=(onlyM:boolean,id='')=>{
  setMspace(onlyM);setOwner(id);setOffset(0);setSelection([]);setInspected(null);setSessionPage(null);setSessionOpenWith(null);setError('');setNotice('');
 };
 const all=useMemo(()=>{
  const items=[...(page?.items.map(libraryItem)??[]),...(sessionPage?.items.map(file=>sessionItem(file,ownerLabel(file.threadId)))??[])];
  return view==='recent'?items.sort((a,b)=>b.time.localeCompare(a.time)):items;
 },[page,sessionPage,labels,view]);
 const rows=all.flatMap(item=>item.entry&&selection.includes(item.key)?[item.entry]:[]),locked=!ready||busy||uncertain||uploadWaiting;
 const mutate=async(path:string,body:unknown,retry=false)=>{
  if(writing.current||!ready||(!retry&&(uncertain||uploadWaiting)))return;writing.current=true;setBusy(true);setError('');setNotice('');const originScope=scope;pending.current={path,body};
  try{
   const result=await apiPost<LibraryActionResult>(path,body,120000);
   if(!alive.current||scopeRef.current!==originScope)return;
   pending.current=null;setUncertain(false);setDialog(null);setSelection([]);refresh();
   const copy=selected&&path==='/api/files/actions'&&body&&typeof body==='object'&&'action' in body&&body.action==='copy'&&result.items.length===1?result.items[0]:null;
   setSelected(current=>{
    if(!current||current.id!==selected?.id)return current;
    if(copy)return copy;
    const next=result.items.find(item=>item.id===current.id);
    return next?(next.trashedAt?null:next):current;
   });
   setNotice(copy?uiText('已另存为「{0}」。',copy.name):'操作已保存在主机。');
  }
  catch(reason){if(!alive.current||scopeRef.current!==originScope)return;const unknown=!(reason instanceof ApiResponseError)||reason.status>=500;setUncertain(unknown);if(!unknown)pending.current=null;setError(errorText(reason)+(unknown?' 保留原操作编号，可核对同一次操作。':''));refresh();}
  finally{writing.current=false;if(alive.current&&scopeRef.current===originScope)setBusy(false);}
 };
 const action=(value:ActionInput)=>mutate('/api/files/actions',{...value,requestId:crypto.randomUUID()});
 const upload=async()=>{
  if(writing.current||!ready||!uploads.current.length)return;writing.current=true;setBusy(true);setError('');setUploadWaiting(false);const controller=new AbortController(),originScope=scope;uploadController.current=controller;
  try{while(uploads.current.length){const task=uploads.current[0];setProgress(uiText('正在上传 {0}',task.file.name));const result=await uploadLibraryFile(task.file,task.requestId,{...task,signal:controller.signal,onProgress:value=>{if(alive.current&&scopeRef.current===originScope)setProgress(`${task.file.name} · ${value.total?Math.round(value.loaded/value.total*100):0}%`);}});if(!alive.current||scopeRef.current!==originScope)return;uploads.current.shift();if(task.replaceId)setSelected(current=>current?.id===task.replaceId?result.items[0]:current);refresh();}setNotice('文件已保存在主机，原文件内容与格式保持不变。');setProgress('');}
  catch(reason){if(alive.current&&scopeRef.current===originScope){setUploadWaiting(true);setError(errorText(reason)+' 可继续核对这批上传，已保存的文件不会重复创建。');}}
  finally{writing.current=false;if(alive.current&&scopeRef.current===originScope)setBusy(false);}
 };
 const chooseUploads=(files:FileList|null,replace?:LibraryEntry)=>{if(!files?.length||locked)return;const list=Array.from(files);if(list.length>100){setError('单次最多选择 100 个文件。');return;}for(const file of list){if(file.size>LIBRARY_UPLOAD_LIMIT||!libraryName.safeParse(file.name).success){setError(uiText('「{0}」名称无效或超过 100 MiB 上传上限。',file.name));return;}}uploads.current=list.map(file=>({file,requestId:crypto.randomUUID(),...(view==='files'&&parentId?{parentId}:{}),...(replace?{replaceId:replace.id,revision:replace.revision}:{}),category:view==='backups'?'backup':'file'}));void upload();};
 const openEntry=(entry:LibraryEntry)=>{if(entry.kind==='folder'){navigate('files',entry.id);return;}if(!entry.trashedAt&&entry.category!=='backup')recordFileUse(entry.id);setSelected(entry);};
 const wide=useSyncExternalStore(subscribeInspector,()=>window.matchMedia(inspectorQuery).matches,()=>false);
 const directoryHost=useDirectoryHost(active),appliedFile=useRef<number|undefined>(undefined);
 useEffect(()=>{
  if(!active||!ready||!fileRequest||appliedFile.current===fileRequest.sequence)return;
  appliedFile.current=fileRequest.sequence;
  if('view' in fileRequest)navigate(fileRequest.view==='conflicts'?'sync':fileRequest.view);else{setInspected(null);openEntry(fileRequest.entry);}
 },[active,ready,fileRequest]);

 const editorFor=(entry:LibraryEntry)=>originalEditor(entry,page,disabledApps);
 const canEditOriginal=(entry:LibraryEntry)=>!!toolHost&&!!editorFor(entry).kind;
 const editOriginal=(entry:LibraryEntry)=>{
  const {kind}=editorFor(entry);if(!toolHost||!kind||locked)return;
  setSelected(null);
  if(kind==='office'){setOriginal(entry);return;}
  toolHost.open({kind:'document',source:{documentId:entry.id},owner:{computerBase:computerBasePath(),threadId:LIBRARY_WORKSPACE_ID,sessionTitle:(hostName?hostName+' · ':'')+'主机文件库'}});
 };
 const openSession=async(file:ManagedFile)=>{try{recordFileUse(file.id);if(file.documentId){const document=validateDocument(await apiGet<UwDocument>(documentBase(file.threadId,file.documentId),undefined,120000),file.threadId,file.documentId);openFilePreview(file.threadId,{url:document.downloadUrl});}else openFilePreview(file.threadId,{path:file.sourcePath});}catch(reason){setError(errorText(reason));}};
 const heading=uiText(views.find(item=>item.id===view)!.label);
 const navItem=({id,label,icon}:typeof views[number])=><button type="button" key={id} aria-current={view===id?'page':undefined} onClick={()=>navigate(id)}>
  {id==='favorites'?<span className="fc-nav-star" aria-hidden="true">☆</span>:<Icon name={icon} size={19}/>}<span>{uiText(label)}</span>
  {id==='host'&&<small>{uiText('只读')}</small>}
 </button>;
 const classification=<nav className="file-center-sidebar fc-nav" aria-label={uiText('文件中心分类')}>
  <div className="fc-machine"><Icon name="computer" size={22}/><div><strong>{hostName||uiText('当前主机')}</strong><small data-ready={ready}>{ready?uiText('已连接'):uiText('未连接')}</small></div></div>
  <small>{uiText('常用')}</small>{views.slice(0,2).map(navItem)}
  <small>{uiText('位置')}</small>{views.slice(2,7).map(navItem)}
  <hr/>{navItem(views[7])}
  <details key={String(['sync','backups','sources'].includes(view))} open={['sync','backups','sources'].includes(view)}><summary><Icon name="settings" size={19}/>{uiText('同步与管理')}<Icon name="chevron" size={14}/></summary>{views.slice(8).map(navItem)}</details>
 </nav>;
 const selectedSession=inspected&&sessionPage?.items.find(item=>item.id===inspected.id) || inspected;
 const sessionChoice=selectedSession&&sessionItem(selectedSession,ownerLabel(selectedSession.threadId));
 const draftAction=(choices:CenterItem[])=>{
  if(!onDraft||!choices.length)return null;
  const message=choices.map(item=>itemReason(item)).find(Boolean);
  return <button type="button" className="button primary fc-to-draft" disabled={locked||!!message} title={message} onClick={()=>setDestination(choices)}><Icon name="chat" size={17}/>{uiText('添加到会话…')}</button>;
 };
 const picked=all.filter(item=>selection.includes(item.key));
 const updateSearch=(value:string)=>{setSelected(null);setInspected(null);if(value!==search){setPage(null);setSessionPage(null);}setSearch(value);setOffset(0);setSelection([]);setError('');setNotice('');};
 useEffect(()=>{
  if(query.trim()===search)return;
  const timer=setTimeout(()=>updateSearch(query.trim()),220);return ()=>clearTimeout(timer);
 },[query,search]);
 const clearDetails=()=>{setSelected(null);setInspected(null);};
 const toggle=(item:CenterItem)=>{if(!locked)setSelection(current=>current.includes(item.key)?current.filter(key=>key!==item.key):[...current,item.key]);};
 const inspect=(item:CenterItem)=>{
  if(item.file){if(item.file.available)recordFileUse(item.file.id);setSelected(null);setInspected(item.file);}
  else if(item.entry){setInspected(null);openEntry(item.entry);}
 };
 const listView=isManaged(view)||hasSessions(view);
 return <main className={'file-center fc-home'+((selected||inspected)&&wide?' with-inspector':'')} aria-label={uiText('主机文件中心')}>
  <header className="file-center-heading"><h1 className="sr-only">{uiText('文件中心')}</h1>
   <button type="button" onClick={onHome}>{backLabel}</button>
   <button type="button" aria-label={uiText('刷新文件中心')} title={uiText('刷新文件中心')} disabled={!ready||busy} onClick={()=>{setError('');refresh();}}><Icon name="refresh" size={16}/></button>
  </header>
  <div className="file-center-layout">{directoryHost?createPortal(<div className="desk-items file-directory">{classification}<details><summary>{uiText('快速打开')}</summary>
    {['files','recent','favorites','photos','backups'].includes(view)&&page?.items.map(item=><button type="button" key={item.id} disabled={!ready} onClick={()=>openEntry(item)}><Icon name={item.kind==='folder'?'folder':'file'} size={15}/>{item.name}</button>)}
    {hasSessions(view)&&sessionPage?.items.map(item=><button type="button" key={item.id} disabled={!ready||!item.available} onClick={()=>void openSession(item)}>{item.name} · {ownerLabel(item.threadId)}</button>)}
    {view==='files'&&page&&!page.items.length&&<p>{uiText('当前文件夹为空')}</p>}
   </details></div>,directoryHost):classification}
   <section className="file-center-main" aria-label={heading} aria-busy={loading||busy}>
    <div className="fc-head">
     <h2>{heading}</h2>
     <select className="fc-place" aria-label={uiText('文件位置')} value={view} onChange={e=>navigate(e.target.value as View)}>
      {views.map(item=><option key={item.id} value={item.id}>{uiText(item.label)}</option>)}
     </select>
     {listView&&<form className="fc-search" onSubmit={event=>{event.preventDefault();updateSearch(query.trim());}}>
      <button type="submit" aria-label={uiText('搜索')} disabled={!ready}><Icon name="search" size={18}/></button>
      <input type="search" aria-label={uiText('搜索文件中心')} placeholder={view==='sessions'?uiText('搜索文件名或会话'):view==='files'?uiText('搜索文件名或文件夹'):uiText('搜索文件名或来源')} value={query} maxLength={200} onChange={event=>setQuery(event.target.value)}/>
     </form>}
     {isManaged(view)&&view!=='trash'&&<div className="fc-create">
      <button type="button" className="button primary" disabled={locked} onClick={()=>input.current?.click()}><Icon name="arrow" size={16}/>{view==='backups'?uiText('上传备份文件'):uiText('上传文件')}</button>
      <button type="button" className="button" aria-label={uiText('新建文件夹')} title={uiText('新建文件夹')} disabled={locked} onClick={()=>setDialog({kind:'mkdir',name:''})}><Icon name="plus" size={18}/></button>
     </div>}
    </div>
    {active&&view==='host'&&<FileFinderEntry query={query}/>}
    {listView&&<div className="fc-tools">
     <FormatFilter value={format} onChange={value=>{setFormat(value);updateSearch(query.trim());setPage(null);setSessionPage(null);clearDetails();}}/>
     <button className="fc-multi" type="button" onClick={()=>{setSelectMode(!selectMode);setSelection([]);}}>{selectMode?uiText('完成'):uiText('选择')}</button>
     <div className="fc-switch">
      <button type="button" aria-label={uiText('列表视图')} aria-pressed={!grid} onClick={()=>setGrid(false)}><Icon name="menu" size={17}/></button>
      <button type="button" aria-label={uiText('网格视图')} aria-pressed={grid} onClick={()=>setGrid(true)}><Icon name="apps" size={16}/></button>
     </div>
    </div>}
    <input ref={input} type="file" multiple hidden aria-label={uiText('选择上传文件')} onChange={event=>{chooseUploads(event.target.files);event.target.value='';}}/>
    {!ready&&<p role="status">{uiText('连接主机后可查看和管理文件。')}</p>}{error&&<p role="alert" className="file-center-error">{uiText(error)}</p>}{notice&&<p role="status" className="file-center-notice">{uiText(notice)}</p>}{progress&&<p role="status">{progress}</p>}
    {uncertain&&pending.current&&<button type="button" className="button" disabled={busy||!ready} onClick={()=>{const request=pending.current;if(request)void mutate(request.path,request.body,true);}}>{uiText('核对同一次操作')}</button>}
    {uploadWaiting&&<button type="button" className="button" disabled={busy||!ready} onClick={()=>void upload()}>{uiText('继续核对这批上传')}</button>}
    {view==='sync'?<FileSyncPanel conflictRequest={fileRequest&&'view' in fileRequest&&fileRequest.view==='conflicts'?fileRequest.sequence:undefined} active={active} ready={ready} onOpenFolder={id=>navigate('files',id)}/>:view==='host'?<HostFilesPanel addLabel={uiText('收录到文件库')} addDisabled={locked} onAdd={path=>{void mutate('/api/files/import',{requestId:crypto.randomUUID(),path});}}/>:view==='sources'?<div className="file-center-sources">{sources.map(source=><article key={source.id}><div><Icon name={source.id==='photos'?'image':'folder'} size={22}/><span className={'file-center-source-state '+source.state}>{source.state==='available'?uiText('可使用'):source.state==='requires-client'?uiText('待接入客户端'):uiText('通过导出接入')}</span></div><h3>{source.name}</h3><p>{source.description}</p>{source.id==='library'&&<button type="button" className="button" onClick={()=>navigate('files')}>{uiText('打开文件库')}</button>}{source.id==='photos'&&<button type="button" className="button" onClick={()=>navigate('photos')}>{uiText('查看已上传照片')}</button>}{source.id==='app-backup'&&<button type="button" className="button" onClick={()=>navigate('backups')}>{uiText('管理备份文件')}</button>}</article>)}</div>:<>
     {view==='files'&&!!page?.breadcrumbs.length&&<nav className="file-center-breadcrumbs" aria-label={uiText('文件夹位置')}><button type="button" onClick={()=>navigate('files')}>{uiText('主机文件库')}</button>{page?.breadcrumbs.map(part=><button type="button" key={part.id} onClick={()=>navigate('files',part.id)}>{part.name}</button>)}</nav>}
     {view==='sessions'&&<div className="file-center-session-filter">
      <FileSessionFilter mspace={mspace} labels={labels} value={owner} sourceProject={projectOf||projectName?{threadId:projectOf||owner,name:projectName}:undefined} disabled={!ready||!sessionPage&&!owner} onChange={id=>filterSessions(mspace,id)}/>
      <label><input type="checkbox" checked={mspace} onChange={e=>filterSessions(e.target.checked,owner)}/>{uiText('仅看 M 空间')}</label>
     </div>}
     {!!all.length&&<div className="fc-table" data-select={selectMode} data-grid={grid}>
      <div className="fc-columns" data-chosen={!!picked.length}>
       <input type="checkbox" aria-label={uiText('选择当前列表全部文件')} checked={picked.length===all.length} disabled={locked} onChange={e=>setSelection(e.target.checked?all.map(item=>item.key):[])}/>
       {picked.length?<><strong>{uiText('已选 {0} 项',picked.length)}</strong>
        <div className="fc-batch">
         {view!=='trash'&&draftAction(picked)}
         {rows.length===picked.length&&<>{view==='trash'?<button type="button" className="button" disabled={locked} onClick={()=>void action({action:'restore',items:targets(rows)})}>{uiText('恢复所选')}</button>:<><button type="button" className="button" disabled={locked||rows.length!==1} onClick={()=>setDialog({kind:'rename',name:rows[0].name,entry:rows[0]})}>{uiText('重命名')}</button><button type="button" className="button" disabled={locked} onClick={()=>setDialog({kind:'move',entries:rows})}>{uiText('移动到')}</button><button type="button" className="button" disabled={locked} onClick={()=>setDialog({kind:'copy',entries:rows})}>{uiText('复制到')}</button><button type="button" className="button" disabled={locked} onClick={()=>void action({action:'favorite',items:targets(rows),enabled:view!=='favorites'})}>{view==='favorites'?uiText('取消收藏'):uiText('收藏')}</button><button type="button" className="button" disabled={locked} onClick={()=>setDialog({kind:'trash',entries:rows})}>{uiText('移入回收站')}</button></>}</>}
        </div>
       </>:<><span>{uiText('名称')}</span><span>{uiText('来源')}</span><span>{view==='recent'?uiText('上次使用'):uiText('修改时间')} ↓</span></>}
      </div>
      <div className={'fc-list'+(view==='sessions'?' file-center-session-files':'')} role="list" aria-label={uiText('文件库列表')}>
       {all.map((item,index)=>{
        const {file,entry}=item;
        return <Fragment key={item.key}>
         {view==='recent'&&(!index||dayGroup(all[index-1].time)!==dayGroup(item.time))&&<h3>{dayGroup(item.time)}</h3>}
         <CenterRow item={item} checked={selection.includes(item.key)} viewing={entry?selected?.id===entry.id:inspected?.id===file?.id}
          disabled={locked} selecting={selectMode} onCheck={()=>toggle(item)} onOpen={()=>inspect(item)}
          onMore={()=>{if(entry?.kind==='folder'){setSelection([item.key]);setSelectMode(!wide);}else if(file)setSource(file);else inspect(item);}}
          onFavorite={()=>{if(entry)void action({action:'favorite',items:targets([entry]),enabled:!entry.favorite});else if(file)void mutate('/api/files/bookmark',{id:file.id,requestId:crypto.randomUUID(),enabled:!file.favorite});}}>
          {entry&&view==='trash'&&<button type="button" className="button" disabled={locked} onClick={()=>void action({action:'restore',items:targets([entry])})}>{uiText('恢复')}</button>}
          {entry&&view!=='trash'&&canEditOriginal(entry)&&<button type="button" className="fc-edit" disabled={locked} aria-label={uiText('编辑原件 ')+entry.name} title={uiText('编辑原件')} onClick={()=>editOriginal(entry)}><Icon name="edit" size={16}/></button>}
          {file&&toolHost&&file.documentId&&<button type="button" className="fc-edit" aria-label={uiText('打开方式 {0}',file.name)} title={uiText('打开方式…')} disabled={locked||!file.available} onClick={()=>setSessionOpenWith(file)}><Icon name="external" size={16}/></button>}
         </CenterRow>
        </Fragment>;
       })}
      </div>
     </div>}
     {loading&&<p role="status">{uiText('正在读取主机文件…')}</p>}{!loading&&!error&&ready&&!all.length&&<div className="file-center-empty"><Icon name="folder" size={44}/><h3>{search?uiText('没有找到匹配文件'):view==='trash'?uiText('回收站是空的'):view==='sessions'?(mspace?uiText('暂无 M 文件'):uiText('尚未读到已登记的会话文件')):uiText('这里还没有文件')}</h3><p>{view==='files'?uiText('可以上传文件、新建文件夹，或从主机目录与会话文件收录副本。'):view==='photos'?uiText('上传照片或视频后会自动出现在这里。'):view==='favorites'?uiText('收藏的文件和文件夹会出现在这里。'):view==='backups'?uiText('上传其他应用已经导出的备份包。'):uiText('文件会保留各自的来源与归属。')}</p></div>}
     {(sessionPage?.nextOffset!=null||page?.nextOffset!=null)&&<button type="button" className="button" disabled={loading} onClick={()=>setOffset(n=>n+60)}>{uiText('加载更多')}</button>}
    </>}
   </section>
  </div>
  {dialog&&<LibraryDialog title={dialog.kind==='mkdir'?uiText('新建文件夹'):dialog.kind==='rename'?uiText('重命名'):dialog.kind==='move'?uiText('移动到文件夹'):dialog.kind==='copy'?uiText('复制到文件夹'):uiText('移入回收站')} busy={busy} onClose={()=>setDialog(null)}>
   {(dialog.kind==='mkdir'||dialog.kind==='rename')?<form onSubmit={event=>{event.preventDefault();if(dialog.kind==='mkdir')void action({action:'mkdir',name:dialog.name,...(view==='files'&&parentId?{parentId}:{})});else if(dialog.entry)void action({action:'rename',id:dialog.entry.id,revision:dialog.entry.revision,name:dialog.name});}}><label>{uiText('名称')}<input aria-label={uiText('文件或文件夹名称')} value={dialog.name} maxLength={180} required onChange={event=>setDialog({...dialog,name:event.target.value})}/></label><p>{uiText('重命名与移动保留文件编号、收藏和历史。')}</p><footer><button type="submit" className="button primary" disabled={locked||!libraryName.safeParse(dialog.name).success}>{uiText('保存')}</button></footer></form>:dialog.kind==='move'||dialog.kind==='copy'?<FolderDestination busy={locked} onChoose={destination=>void action({action:dialog.kind,items:targets(dialog.entries),...(destination?{parentId:destination}:{})})}/>:<><p>{uiText('将 ')}{dialog.entries.length}{uiText(' 项移入回收站，文件内容和历史仍保留，可稍后恢复。')}</p><footer><button type="button" className="button" disabled={busy} onClick={()=>setDialog(null)}>{uiText('取消')}</button><button type="button" className="button primary" disabled={locked} onClick={()=>void action({action:'trash',items:targets(dialog.entries)})}>{uiText('确认移入回收站')}</button></footer></>}
   {error&&<p role="alert" className="file-center-error">{uiText(error)}</p>}{uncertain&&pending.current&&<button type="button" className="button" disabled={busy} onClick={()=>{const request=pending.current;if(request)void mutate(request.path,request.body,true);}}>{uiText('核对同一次操作')}</button>}
  </LibraryDialog>}
  {hasSessions(view)&&sessionOpenWith&&<FileOpenWithDialog file={sessionOpenWith} sessionTitle={ownerLabel(sessionOpenWith.threadId)} disabled={locked} onClose={()=>setSessionOpenWith(null)}/>}
  {source&&<LibraryDialog title={source.name} onClose={()=>setSource(null)}>
   <p>{ownerLabel(source.threadId)}</p><FileSourceAddress path={source.sourcePath}/>
   <div className="file-center-preview-actions">
    <button type="button" className="button" onClick={()=>{setSource(null);setSelected(null);setInspected(source);}}>{uiText('文件详情')}</button>
    {source.documentId&&toolHost&&<button type="button" className="button" disabled={locked||!source.available} onClick={()=>{setSessionOpenWith(source);setSource(null);}}>{uiText('打开方式…')}</button>}
    {onSession&&!isOfficeWorkspace(source.threadId)&&<button type="button" className="button" onClick={()=>{setSource(null);onSession(source.threadId);}}>{uiText('来源会话')}</button>}
   </div>
  </LibraryDialog>}
  {selectedSession&&sessionChoice&&<LibraryDialog title={uiText('文件详情')} docked={wide} busy={busy} onClose={clearDetails}>
   <div className="file-center-preview">
    <header className="file-inspector-title"><FileMark name={selectedSession.name}/><div><h3>{selectedSession.name}</h3><FileOrigin item={sessionChoice}/></div></header>
    {selectedSession.fileVersion||selectedSession.metadataDeferred?<CenterPreview key={sessionChoice.key+selectedSession.fileVersion} item={sessionChoice}/>:<p>{uiText('此文件暂不支持预览')}</p>}
    <p>{selectedSession.size!=null&&bytes(selectedSession.size)} · {sessionChoice.time&&new Date(sessionChoice.time).toLocaleString(interfaceLanguage())}</p>
    <div className="file-center-preview-actions">
     <button type="button" className="button" disabled={locked||!selectedSession.available} onClick={()=>void openSession(selectedSession)}>{uiText('打开文件')}</button>
     {toolHost&&selectedSession.documentId&&<button type="button" className="button" disabled={locked||!selectedSession.available} onClick={()=>setSessionOpenWith(selectedSession)}>{uiText('打开方式…')}</button>}
     <RemoteDownload className="button" disabled={!ready||!selectedSession.available} path={'/api/files/session-download?'+new URLSearchParams({id:selectedSession.id})}>{uiText('下载')}</RemoteDownload>
     <button type="button" className="button" disabled={locked||!selectedSession.available} onClick={()=>void mutate('/api/files/import',{requestId:crypto.randomUUID(),referenceId:selectedSession.id})}>{uiText('收录副本')}</button>
     <button type="button" className="button" onClick={()=>setSource(selectedSession)}>{uiText('文件来源')}</button>
     {onSession&&!isOfficeWorkspace(selectedSession.threadId)&&<button type="button" className="button" onClick={()=>{clearDetails();onSession(selectedSession.threadId);}}>{uiText('来源会话')}</button>}
    </div>
    {draftAction([sessionChoice])}
   </div>
  </LibraryDialog>}
  {original&&<LibraryDialog title={uiText('编辑文件库原件')} onClose={()=>setOriginal(null)}><LibraryOriginalOpenWith key={original.id} entry={original} hostName={hostName} disabled={locked} onOpened={()=>setOriginal(null)}/></LibraryDialog>}
  {selected&&<LibraryDialog title={uiText('文件详情')} docked={wide} busy={busy} onClose={()=>setSelected(null)}>
   <div className="file-center-preview">
    {error&&<p role="alert" className="file-center-error">{uiText(error)}</p>}
    {uploadWaiting&&<button type="button" className="button" disabled={busy} onClick={()=>void upload()}>{uiText('继续核对这批上传')}</button>}
    <header className="file-inspector-title"><FileMark name={selected.name}/><div><h3>{selected.name}</h3><FileOrigin item={libraryItem(selected)}/><p>{bytes(selected.size)}{uiText(' · 修订 ')}{selected.revision}</p></div></header>
    <div className="file-inspector-views" role="group" aria-label={uiText('文件详情视图')}>
     <button type="button" aria-pressed={detailView==='preview'} onClick={()=>setDetailView('preview')}>{uiText('预览')}</button>
     <button type="button" aria-pressed={detailView==='history'} onClick={()=>setDetailView('history')}>{uiText('版本历史')}</button>
    </div>
    {previewError&&<p role="alert">{uiText(previewError)}</p>}
    {detailView==='preview'?<>
     {!preview&&!previewError&&<p role="status">{uiText('正在读取预览…')}</p>}
     {preview?.kind==='text'&&<>{/\.(md|markdown)$/i.test(selected.name)?<><MarkdownFileContent text={preview.text??''}/><details className="file-markdown-source"><summary>{uiText('Markdown 源码')}</summary><pre>{preview.text}</pre></details></>:<pre>{preview.text}</pre>}{preview.truncated&&<p>{uiText('仅预览前 256 KiB，下载原文件可查看全部内容。')}</p>}</>}
     {preview?.kind==='download'&&/\.pdf$/i.test(selected.name)&&<CenterPreview key={selected.id+selected.revision} item={libraryItem(selected)}/>}
     {image&&<img src={image} alt={selected.name}/>}
     {editorFor(selected).reason?<p>{editorFor(selected).reason}</p>:canEditOriginal(selected)?<p>{uiText('「编辑原件」保存到当前文件的历史版本。')}</p>:preview?.kind==='download'?<p>{uiText('可下载原文件，修改后用「上传新版本」更新这一份。')}</p>:null}
    </>:<section aria-label={uiText('文件历史版本')}>
     <p>{uiText('恢复后将创建一个新版本。')}</p>
     {versions.map((version,index)=><div className="file-center-version" key={version.id}>
      <span>{uiText('版本 ')}{version.revision} · {bytes(version.size)}<small>{new Date(version.createdAt).toLocaleString(interfaceLanguage())}</small></span>
      {index===0?<small>{uiText('当前内容')}</small>:<button type="button" className="button" disabled={locked} onClick={()=>void action({action:'restore-version',id:selected.id,revision:selected.revision,versionId:version.id})}>{uiText('恢复此版本')}</button>}
     </div>)}
    </section>}
    <div className="file-center-preview-actions">
     {canEditOriginal(selected)&&<button type="button" className="button primary" disabled={locked} onClick={()=>editOriginal(selected)}>{uiText('编辑原件')}</button>}
     <RemoteDownload className="button" path={downloadPath(selected)} download={selected.name} disabled={!ready}>{uiText('下载原文件')}</RemoteDownload>
     <button type="button" className="button" disabled={locked} title={uiText('在同一文件夹中复制当前已保存的版本')} onClick={()=>void action({action:'copy',items:targets([selected]),...(selected.parentId?{parentId:selected.parentId}:{})})}>{uiText('另存副本')}</button>
     <button type="button" className="button" disabled={locked} onClick={()=>replacement.current?.click()}>{uiText('上传新版本')}</button>
     <input type="file" ref={replacement} hidden aria-label={uiText('选择文件新版本')} onChange={event=>{chooseUploads(event.target.files,selected);event.target.value='';}}/>
    </div>
    {selected.category!=='backup'&&draftAction([libraryItem(selected)])}
    <details key={selected.id} onToggle={event=>setAttachOpen(event.currentTarget.open)}><summary>{uiText('复制到会话 M 空间')}</summary>
     {attachOpen&&<SessionDestination entry={selected} onAdded={document=>{setSelected(current=>current?.id===selected.id?null:current);openFilePreview(document.threadId,{url:document.downloadUrl});}}/>}
    </details>
   </div>
  </LibraryDialog>}
  {destination&&onDraft&&<LibraryDialog title={uiText('添加到会话')} onClose={()=>setDestination(null)}>
   <DraftDestination items={destination} choose={session=>{setDestination(null);clearDetails();setSelection([]);setSelectMode(false);onDraft(session,destination);}}/>
  </LibraryDialog>}
 </main>;
}
