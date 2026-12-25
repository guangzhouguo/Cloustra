import {uiText} from './language';
import {FileFinderEntry} from './FileFinderEntry';
import {MspaceShareDialog} from './MspaceShareDialog';
import {FileOpenWithDialog} from './FileOpenWithDialog';
import {useOptionalToolWindows} from './ToolWindows';
import {RemoteDownload} from './RemoteDownload';
import {getAccessMode} from './api';
import {computerStorageKey,isPairedRoomAccess} from './computer-scope';
import {fileManagerPreferenceStore} from './file-manager-preferences';
import {useMemo,useSyncExternalStore} from 'react';
import {useToolWindowEnvironment} from './tool-window-environment';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {FILE_APPS,FILE_TYPES,fileManagerSettings,type FileCollection,type FileManagerPage,type FileManagerSettings,type ManagedFile} from '../shared/file-manager';
import {apiGet,apiPost,errorText} from './api';
import {documentBase,validateDocument} from './uw-document-client';
import {openFilePreview} from './file-preview-client';
import type {UwDocument} from '../shared/uw-documents';
import {useFileActions} from './use-file-actions';
import {catalogGeneration,removeFileSession} from './file-session-removal';
import {FileSourceAddress} from './FileSourceAddress';
import {checkSessionCatalog,fileSessionLabels,FileSessionFilter,oldCatalogNotice,shortSessionName,unsupportedSessionCatalog} from './FileSessionFilter';
import {subscribeSyncEvents} from './sync-events';
import {Icon} from './icons';
import {documentReadCache} from './document-read-cache';
import {MAGIC_SPACE_CHANGED} from './magic-space-client';
import './file-manager.css';

interface ManagerSnapshot {at:number;change?:string;generation?:string;page:FileManagerPage}
function currentSnapshot(value:ManagerSnapshot|undefined){
 return value?.generation===catalogGeneration()?value:undefined;
}
const changes=new Map<string,string>(),changeKey=()=>computerStorageKey('butler:file-manager');
const changed=()=>{const key=changeKey();changes.delete(key);changes.set(key,crypto.randomUUID());while(changes.size>32)changes.delete(changes.keys().next().value!);};
subscribeSyncEvents('documents','*',changed);subscribeSyncEvents('session','*',changed);subscribeSyncEvents('session-deleted','*',changed);
// Local membership writes can precede (or run without) a sync connection. Do not
// reuse catalog entries that still point at the pre-import external source.
if(typeof window!=='undefined')window.addEventListener(MAGIC_SPACE_CHANGED,changed);
const managerPath=(thread:string,filters:Record<string,string|number|undefined>)=>`${documentBase(thread)}/manager?${new URLSearchParams(Object.entries(filters).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]))}`;

function ManagerDialog({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
 const {overlayRoot}=useToolWindowEnvironment();
 return createPortal(<div role="dialog" aria-modal="false" data-tool-window-local-dialog className="file-manager-dialog" aria-label={title} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();onClose();}}}><header><strong>{title}</strong><button type="button" aria-label={uiText('关闭分类设置')} onClick={onClose}><Icon name="close" size={20}/></button></header>{children}</div>,overlayRoot);
}
function CommonApps({settings,disabled,onSave}:{settings:FileManagerSettings;disabled:boolean;onSave:(value:FileManagerSettings)=>void}){
 const base=useRef(settings).current;
 const [pins,setPins]=useState(settings.pins);
 const move=(id:typeof pins[number],direction:number)=>{const copy=[...pins],i=copy.indexOf(id),j=i+direction;if(i<0||j<0||j>=copy.length)return;[copy[i],copy[j]]=[copy[j],copy[i]];setPins(copy);};
 return <><div className="file-manager-dialog-body">{[...pins,...FILE_APPS.map(a=>a.id).filter(id=>!pins.includes(id))].map(id=><div className="file-manager-pin" key={id}><label><input type="checkbox" checked={pins.includes(id)} onChange={e=>setPins(e.target.checked?[...pins,id]:pins.filter(p=>p!==id))}/>{uiText(FILE_APPS.find(a=>a.id===id)!.name)}</label><button type="button" aria-label={uiText('上移 {0}', id)} disabled={disabled||pins.indexOf(id)<=0} onClick={()=>move(id,-1)}>↑</button><button type="button" aria-label={uiText('下移 {0}', id)} disabled={disabled||!pins.includes(id)||pins.indexOf(id)===pins.length-1} onClick={()=>move(id,1)}>↓</button></div>)}</div><footer><button type="button" disabled={disabled} onClick={()=>onSave({...base,pins})}>{uiText('保存常用分类')}</button></footer></>;
}
function CollectionForm({collection,settings,disabled,onSave}:{collection?:FileCollection;settings:FileManagerSettings;disabled:boolean;onSave:(value:FileManagerSettings)=>void}){
 const base=useRef(settings).current;
 const [draft,setDraft]=useState<FileCollection>(()=>collection??{id:crypto.randomUUID(),name:'',mode:'rules',keywords:[],directory:'',app:'',type:'all',included:[],excluded:[]}),[keywords,setKeywords]=useState(collection?.keywords.join(', ')??''),[error,setError]=useState('');
 const legacyType=!draft.byFormat&&['document','data','other'].includes(draft.type);
 const submit=(event:React.FormEvent)=>{event.preventDefault();const next={...draft,keywords:keywords.split(/[,，;；\n]/).map(s=>s.trim()).filter(Boolean)};const value={...base,collections:[...base.collections.filter(c=>c.id!==draft.id),next]};const parsed=fileManagerSettings.safeParse(value);if(!parsed.success){setError(parsed.error.issues[0]?.message??'请检查分类条件。');return;}onSave(parsed.data);};
 return <form onSubmit={submit}><div className="file-manager-dialog-body">
  <label>{uiText('分类名称')}<input aria-label={uiText('分类名称')} value={draft.name} maxLength={80} required onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
  <label>{uiText('收录方式')}<select aria-label={uiText('收录方式')} value={draft.mode} onChange={e=>setDraft({...draft,mode:e.target.value as 'manual'|'rules'})}><option value="manual">{uiText('手动收录')}</option><option value="rules">{uiText('按条件规则')}</option></select></label>
  {draft.mode==='rules'&&<><label>{uiText('文件名包含任意关键词')}<input aria-label={uiText('收录关键词')} placeholder={uiText('潮汐，tidal，tides')} value={keywords} maxLength={2500} onChange={e=>setKeywords(e.target.value)}/></label><label>{uiText('目录范围')}<input aria-label={uiText('收录目录')} placeholder={uiText('可选：主机上的文件夹路径')} value={draft.directory} maxLength={4096} onChange={e=>setDraft({...draft,directory:e.target.value})}/></label><label>{uiText('应用关联')}<select aria-label={uiText('收录应用')} value={draft.app} onChange={e=>setDraft({...draft,app:e.target.value as FileCollection['app']})}><option value="">{uiText('不限')}</option>{FILE_APPS.map(a=><option key={a.id} value={a.id}>{uiText(a.name)} · {uiText(a.basis)}</option>)}</select></label><label>{uiText('文件类型')}<select aria-label={uiText('收录文件类型')} value={legacyType?'legacy':draft.type} onChange={e=>setDraft({...draft,byFormat:true,type:e.target.value as FileCollection['type']})}>
    {legacyType&&<option value="legacy" disabled>{uiText('沿用原分类')} · {uiText(FILE_TYPES.find(([id])=>id===draft.type)![1])}</option>}
    {FILE_TYPES.map(([id,name])=><option key={id} value={id}>{uiText(name)}</option>)}</select></label></>}
  <p>{uiText('收录仅增加引用，源文件与批注共用。手动排除优先于自动规则。')}</p>
  {collection&&collection.excluded.length>0&&<button type="button" disabled={disabled} onClick={()=>{setDraft({...draft,excluded:[]});}}>{uiText('恢复已排除文件（')}{draft.excluded.length}）</button>}
  {error&&<p role="alert">{uiText(error)}</p>}
 </div><footer>{collection&&<button type="button" disabled={disabled} onClick={()=>onSave({...base,collections:base.collections.filter(c=>c.id!==draft.id)})}>{uiText('删除分类，保留文件')}</button>}<button type="submit" disabled={disabled}>{uiText('保存分类')}</button></footer></form>;
}
function ManagedFileRow({file,owner,disabled,onOpen,onMenu}:{file:ManagedFile;owner?:string;disabled:boolean;onOpen:()=>void;onMenu:()=>void}){
 const actions=useFileActions(onMenu);
 return <article className="file-manager-row" role="listitem" aria-label={owner} {...actions}>
  <button type="button" className="file-manager-open" aria-label={uiText('打开 {0}', file.name)} disabled={disabled||!file.available} onClick={onOpen}>
   <span className="file-manager-file-icon" data-file-type={file.type} aria-hidden="true"><Icon name={file.type==='code'?'terminal':'file'} size={56}/><em>{file.name.split('.').length>1?file.name.split('.').pop()!.slice(0,6).toUpperCase():uiText(FILE_TYPES.find(([id])=>id===file.type)?.[1]??'')}</em></span><span className="file-manager-file-label"><strong title={file.name}>{file.name}</strong><small>{uiText(FILE_TYPES.find(([id])=>id===file.type)?.[1]??'')}{!file.available?uiText(' · 暂不可读'):''}</small>{owner&&<small className="file-manager-owner" title={owner}>{owner}</small>}</span>
  </button><button type="button" disabled={disabled} aria-label={uiText('更多操作 {0}', file.name)} onClick={onMenu}><Icon name="menu" size={19}/></button>
 </article>;
}

const scopes=[['mspace','M 文件'],['session','当前会话'],['project','当前项目'],['computer','全部会话']] as const;
export function FileManagerPanel({threadId,ready,onBack,onClose,sessionTitle,initialScope,embedded=false}:{embedded?:boolean;threadId:string;ready:boolean;onBack:()=>void;onClose:()=>void;sessionTitle:string;initialScope?:'session'|'project'|'computer'}){
 const roomOnly=isPairedRoomAccess();
 const [shareFile,setShareFile]=useState<UwDocument|null>(null);
 const toolHost=useOptionalToolWindows();
 const [openWith,setOpenWith]=useState<ManagedFile|null>(null);
 const [scope,setScope]=useState<typeof scopes[number][0]>(roomOnly?'session':initialScope??'mspace');
 const [owner,setOwner]=useState(''),mspace=scope==='mspace';
 const [selection,setSelection]=useState<{app?:string;collection?:string;type?:string}|null>(null);
 const preferenceScope=computerStorageKey('butler:file-grouping:v1'),preference=useMemo(()=>fileManagerPreferenceStore(),[preferenceScope]),preferenceState=useSyncExternalStore(preference.store.subscribe,preference.store.snapshot,preference.store.snapshot),grouping=roomOnly?'all':preferenceState.value.grouping;
 useEffect(()=>{if(!ready||roomOnly||mspace)return;const refresh=()=>{void preference.store.refresh(threadId);};refresh();const stop=subscribeSyncEvents('documents','*',refresh),storage=(event:StorageEvent)=>{if(event.key===preference.scope)refresh();};window.addEventListener('focus',refresh);window.addEventListener('storage',storage);return()=>{stop();window.removeEventListener('focus',refresh);window.removeEventListener('storage',storage);};},[preference,threadId,ready,roomOnly,mspace]);
 useEffect(()=>{setSelection(null);setOffset(0);},[grouping]);
 const [pageState,setPageState]=useState<{path:string;page:FileManagerPage}|null>(null),[query,setQuery]=useState(''),[search,setSearch]=useState(''),[offset,setOffset]=useState(0),[reload,setReload]=useState(0),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const filters=mspace?{scope:'computer',mspace:1,owner:owner||undefined,q:search}:{scope,q:search,...selection};
 const path=managerPath(threadId,{...filters,offset}),viewPath=managerPath(threadId,{...filters,offset:0}),page=pageState?.path===viewPath?pageState.page:currentSnapshot(documentReadCache.peek<ManagerSnapshot>(viewPath))?.page??null;
 const setPage=(update:FileManagerPage|null|((before:FileManagerPage|null)=>FileManagerPage|null))=>setPageState(before=>{const current=before?.path===viewPath?before.page:currentSnapshot(documentReadCache.peek<ManagerSnapshot>(viewPath))?.page??null,next=typeof update==='function'?update(current):update;return next?{path:viewPath,page:next}:null;});
 const labels=useMemo(()=>fileSessionLabels(page?.sessions,threadId,sessionTitle),[page?.sessions,threadId,sessionTitle]);
 const ownerLabel=(id:string)=>labels.get(id)?.label??(id===threadId?sessionTitle||'当前会话':shortSessionName(id));
 const settingsCache=useRef<{scope:string;value:FileManagerSettings}|null>(null);
 const rememberSettings=(value:FileManagerSettings)=>{if(settingsCache.current?.scope!==preferenceScope||(settingsCache.current?.value.revision??-1)<=value.revision)settingsCache.current={scope:preferenceScope,value};};
 const [dialog,setDialog]=useState<{kind:'pins'}|{kind:'collection';id?:string}|{kind:'file';file:ManagedFile}|null>(null),[reference,setReference]=useState<ManagedFile|null>(null);
 const alive=useRef(true),writing=useRef(false);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const force=useRef(false),refresh=()=>{force.current=true;setOffset(0);setReload(n=>n+1);};
 useEffect(()=>subscribeSyncEvents('documents','*',refresh),[]);
 useEffect(()=>subscribeSyncEvents('session-deleted','*',id=>{
  if(!id)return;
  void documentReadCache.invalidate([...new Set([path,viewPath])]);
  setPage(before=>removeFileSession(before,id));
  setReference(file=>file?.threadId===id?null:file);
  setShareFile(file=>file?.threadId===id?null:file);
  setOpenWith(file=>file?.threadId===id?null:file);
  setDialog(value=>value?.kind==='file'&&value.file.threadId===id?null:value);
  if(id===owner)setOwner('');
  refresh();
 }),[owner,path,viewPath]);
 useEffect(()=>{window.addEventListener(MAGIC_SPACE_CHANGED,refresh);return()=>window.removeEventListener(MAGIC_SPACE_CHANGED,refresh);},[]);
 const home=!mspace&&selection===null&&grouping!=='all',settings=settingsCache.current?.scope===preferenceScope&&(settingsCache.current.value.revision>=(page?.settings.revision??-1))?settingsCache.current.value:page?.settings;
 useEffect(()=>{
  if(!ready)return;let cancelled=false;const forced=force.current;force.current=false;setError('');
  const apply=(value:FileManagerPage)=>{if(!cancelled){rememberSettings(value.settings);setPage(before=>offset&&before?{...value,items:[...before.items,...value.items.filter(item=>!before.items.some(old=>old.id===item.id))]}:value);}};
  const warm=currentSnapshot(documentReadCache.peek<ManagerSnapshot>(path));if(warm)apply(warm.page);else if(!offset&&!forced)setPage(null);
  void(async()=>{
   const cached=warm??currentSnapshot(await documentReadCache.read<ManagerSnapshot>(path));if(cancelled)return;
   if(cached){apply(cached.page);if(!forced&&Date.now()-cached.at>=0&&Date.now()-cached.at<30000&&cached.change===changes.get(changeKey()))return;}
   setLoading(true);const value=await documentReadCache.refresh<ManagerSnapshot>(path,async()=>{
    const generation=catalogGeneration(),change=changes.get(changeKey()),page=await apiGet<FileManagerPage>(path,undefined,45000);
    if(mspace)checkSessionCatalog(page);
    if(!Array.isArray(page.items)||!Array.isArray(page.apps)||!fileManagerSettings.safeParse(page.settings).success)throw Error('主机尚不支持文件分类，请更新 云舱。');
    return {page,change,generation,at:Date.now()};
   });if(currentSnapshot(value))apply(value.page);if(!cancelled&&value.change!==changes.get(changeKey()))refresh();
  })().catch(reason=>{
   if(cancelled)return;
   if(mspace&&unsupportedSessionCatalog(reason)){setNotice(uiText(oldCatalogNotice));setScope('session');reset();return;}
   setError(errorText(reason));
  }).finally(()=>{if(!cancelled)setLoading(false);});return()=>{cancelled=true;};
 },[threadId,scope,owner,selection,search,offset,reload,ready]);
 const reset=()=>{setOwner('');setSelection(null);setOffset(0);setSearch('');setQuery('');};
 const choose=(value:NonNullable<typeof selection>)=>{setSelection(value);setOffset(0);setSearch('');setQuery('');};
 const save=async(value:FileManagerSettings)=>{
  if(!ready||writing.current)return;writing.current=true;setBusy(true);setError('');
  try{const result=await apiPost<FileManagerSettings>(`${documentBase(threadId)}/manager/settings`,value);if(alive.current){rememberSettings(result);changed();setPage(before=>before?{...before,settings:result}:before);setDialog(null);if(selection?.collection&&!result.collections.some(c=>c.id===selection.collection))reset();setNotice('分类已保存在主机，源文件未复制。');refresh();}}
  catch(reason){if(alive.current){setDialog(null);setNotice('分类未能保存：'+errorText(reason)+' 请重新打开设置核对后修改。');refresh();}}finally{writing.current=false;if(alive.current)setBusy(false);}
 };
 const include=(file:ManagedFile,id:string,exclude=false)=>{if(!settings)return;void save({...settings,collections:settings.collections.map(set=>set.id===id?{...set,included:exclude?set.included.filter(k=>k!==file.key):[...new Set([...set.included,file.key])],excluded:exclude?[...new Set([...set.excluded,file.key])]:set.excluded.filter(k=>k!==file.key)}:set)});};
 const open=async(file:ManagedFile)=>{
  if(file.type==='archive'){setDialog({kind:'file',file});return;}
  if(!ready||writing.current)return;writing.current=true;setBusy(true);setError('');setDialog(null);
  try{
   // Browsing never imports or enrolls a file. Managed snapshots remain readable
   // even after their external source moves. Display the saved composite so
   // native Office bytes cannot silently omit saved page annotations.
   if(file.documentId){const doc=validateDocument(await apiGet<UwDocument>(documentBase(file.threadId,file.documentId),undefined,120000),file.threadId,file.documentId);if(alive.current)openFilePreview(doc.threadId,{url:doc.downloadUrl});}
   else if(roomOnly){const doc=validateDocument(await apiPost<UwDocument>(documentBase(threadId)+'/manager/open',{id:file.id},120000),threadId);if(alive.current)openFilePreview(threadId,{url:doc.downloadUrl});}
   else if(alive.current)openFilePreview(file.threadId,{path:file.sourcePath});
  }
  catch(reason){if(alive.current)setError(errorText(reason));}finally{writing.current=false;if(alive.current)setBusy(false);}
 };
 const activeCollection=settings?.collections.find(c=>c.id===selection?.collection),disabled=!ready||busy||loading&&!page;
 const share=async(file:ManagedFile)=>{if(writing.current)return;writing.current=true;setBusy(true);setError('');setDialog(null);try{const doc=validateDocument(await apiPost<UwDocument>(`${documentBase(threadId)}/manager/open`,{id:file.id}),threadId);if(alive.current)setShareFile(doc);}catch(e){if(alive.current)setError(errorText(e));}finally{writing.current=false;if(alive.current)setBusy(false);}};
 return <section className="file-manager" aria-label={uiText('文件管理')} aria-busy={busy||loading&&!page}>
  <header className="file-manager-heading"><button type="button" className="file-manager-back" aria-label={embedded?uiText('返回文件中心'):uiText('返回 M 空间')} onClick={onBack}><Icon name="chevron" size={20}/></button><div><strong>{embedded?uiText('分类与集合'):uiText('文件管理')}</strong><small>{mspace?(owner?ownerLabel(owner):uiText('全部会话 · M 空间')):sessionTitle||uiText('当前会话')}</small></div><button type="button" aria-label={uiText('刷新')} disabled={!ready||busy} onClick={refresh}><Icon name="refresh" size={19}/></button><button type="button" aria-label={uiText('关闭文件管理')} onClick={onClose}><Icon name="close" size={21}/></button></header>
  {!mspace&&preferenceState.error&&<p role="status">{uiText(preferenceState.error)}</p>}
  {!roomOnly&&<div className="file-manager-controls"><nav aria-label={uiText('文件范围')}>{scopes.map(([id,name])=><button key={id} type="button" aria-pressed={scope===id} disabled={busy} onClick={()=>{if(scope===id)return;if(mspace||id==='mspace'){reset();setNotice('');}setScope(id);setOffset(0);}}>{uiText(name)}</button>)}</nav>
   {!mspace&&<div className="file-manager-pickers"><label>{uiText('归类')}<select aria-label={uiText('归类方式')} value={grouping} disabled={!ready||preferenceState.saving||preferenceState.supported!==true} onChange={e=>{void preference.store.set(threadId,e.target.value as typeof grouping);}}><option value="apps">{uiText('按应用')}</option><option value="types">{uiText('按文件类型')}</option><option value="custom">{uiText('自定义集合')}</option><option value="all">{uiText('全部文件')}</option></select></label>{grouping==='apps'&&<label>{uiText('其他应用')}<select aria-label={uiText('其他应用')} value="" onChange={e=>{if(e.target.value)choose({app:e.target.value});}}><option value="">{uiText('选择应用…')}</option>{page?.apps.filter(app=>!settings?.pins.includes(app.id as FileManagerSettings['pins'][number])).map(a=><option key={a.id} value={a.id}>{uiText(a.name)} · {a.count}{uiText(' 项')}</option>)}</select></label>}</div>}
  </div>}
  <div className="file-manager-content">
   {scope==='computer'&&<p className="file-manager-note">{uiText('显示可访问会话的附件、M 空间文件和 Agent 产出。')}</p>}
   {!ready&&<p role="status">{uiText('连接主机后即可使用文件管理。')}</p>}{error&&<p role="alert">{uiText(error)}</p>}{notice&&<p role="status" className="file-manager-note">{uiText(notice)}</p>}
   <div className="file-manager-section-heading"><h3>{mspace?uiText('各会话 M 文件'):!home?uiText('文件'):grouping==='apps'?uiText('常用分类'):grouping==='types'?uiText('文件类型'):uiText('自定义集合')}</h3>{mspace?<FileSessionFilter labels={labels} value={owner} disabled={busy||!ready||!page&&!owner} onChange={id=>{setOwner(id);setOffset(0);}}/>:!roomOnly&&<div className="file-manager-tools"><button type="button" disabled={disabled||!settings} onClick={()=>setDialog({kind:'pins'})}>{uiText('管理常用')}</button><button type="button" disabled={disabled||!settings} onClick={()=>setDialog({kind:'collection'})}><Icon name="plus" size={15}/>{uiText('新建分类')}</button></div>}</div>
   {home?<><div className="file-manager-categories">
    {grouping==='apps'&&settings?.pins.map(id=>{const app=page?.apps.find(a=>a.id===id);return app&&<button type="button" key={id} disabled={disabled} aria-label={uiText('{0} {1} · {2} 项', uiText(app.name), uiText(app.basis), app.count)} onClick={()=>choose({app:id})}><span className="file-manager-app-icon" data-app={id}>{id==='wps'?'W':<Icon name={id==='safari'?'compass':id==='nutstore'?'cloud':id==='vscode'?'terminal':'file'} size={24}/>}</span><span className="file-manager-category-label"><strong>{uiText(app.name)}</strong><small>{uiText(app.basis)}</small></span><span className="file-manager-category-count">{app.count}</span></button>;})}
    {grouping==='types'&&FILE_TYPES.filter(([id])=>id!=='all').map(([id,name])=><button type="button" key={id} disabled={disabled} onClick={()=>choose({type:id})}><Icon name="file" size={23}/><strong>{uiText(name)}</strong><small>{page?.types.find(t=>t.id===id)?.count??0}{uiText(' 项')}</small></button>)}
    {grouping!=='types'&&settings?.collections.map(set=><button type="button" key={set.id} disabled={disabled} aria-label={uiText('{0} {1} 项', set.name, page?.collections.find(c=>c.id===set.id)?.count??0)} onClick={()=>choose({collection:set.id})}><Icon name="folder" size={23}/><strong>{set.name}</strong><small>{set.mode==='manual'?uiText('手动'):uiText('条件规则')} · {page?.collections.find(c=>c.id===set.id)?.count??0}{uiText(' 项')}</small></button>)}
   </div>{page&&!loading&&page.total===0&&!error&&scope==='session'&&<div className="file-manager-scope-empty"><p>{page.discoveryAvailable?uiText('当前会话还没有收录文件。'):uiText('会话附件暂未读到，可先查看已收录文件。')}</p><button type="button" onClick={()=>{setScope('computer');reset();}}>{uiText('查看全部会话文件')}</button></div>}{grouping==='custom'&&!settings?.collections.length&&<p className="file-manager-note">{uiText('创建一个集合，通过文件操作手动收录，或设置自动匹配条件。')}</p>}</>:<>
    {!mspace&&<div className="file-manager-location">{!roomOnly&&<button type="button" onClick={()=>{if(grouping==='all')void preference.store.set(threadId,'apps');reset();}} aria-label={uiText('返回分类')}>{uiText('‹ 分类')}</button>}<strong>{activeCollection?.name??uiText(page?.apps.find(a=>a.id===selection?.app)?.name??FILE_TYPES.find(([id])=>id===selection?.type)?.[1]??'全部文件')}</strong>{activeCollection&&<button type="button" disabled={disabled} onClick={()=>setDialog({kind:'collection',id:activeCollection.id})}>{uiText('编辑分类')}</button>}</div>}
    <form className="file-manager-search" onSubmit={e=>{e.preventDefault();setOffset(0);setSearch(query.trim());}}><input aria-label={mspace?uiText('搜索 M 文件'):uiText('搜索分类中的文件')} placeholder={uiText('搜索文件名')} value={query} maxLength={200} onChange={e=>setQuery(e.target.value)}/><button type="submit" disabled={busy}>{uiText('搜索')}</button></form>
    {activeCollection&&reference&&<button type="button" disabled={disabled} onClick={()=>include(reference,activeCollection.id)}>{uiText('粘贴引用到此分类 · ')}{reference.name}</button>}
    <p className="file-manager-note">{page?uiText('{0} 项 · 共用源文件与批注', page.total):error?uiText('目录暂不可用'):uiText('正在读取文件目录…')}</p>
    <div className="file-manager-files" role="list" aria-label={uiText('文件图标')}>{page?.items.map(file=><ManagedFileRow key={file.id} file={file} owner={scope!=='session'?ownerLabel(file.threadId):undefined} disabled={disabled} onOpen={()=>void open(file)} onMenu={()=>setDialog({kind:'file',file})}/>)}</div>
    {!loading&&page&&!page.items.length&&<p>{search?uiText('没有找到匹配文件'):mspace?(owner?uiText('此会话暂无 M 文件'):uiText('各会话暂无 M 文件')):uiText('此分类暂时没有匹配文件')}</p>}
    {page?.nextOffset!==null&&page?.nextOffset!==undefined&&<button type="button" disabled={disabled} onClick={()=>setOffset(page.nextOffset!)}>{uiText('加载更多')}</button>}
   </>}{loading&&!page&&<p role="status">{uiText('正在读取文件目录…')}</p>}
  </div>
  {!roomOnly&&ready&&<FileFinderEntry query={query}/>}
  {openWith&&<FileOpenWithDialog file={openWith} sessionTitle={ownerLabel(openWith.threadId)} disabled={!ready||busy} onClose={()=>setOpenWith(null)}/>}
  {shareFile&&<MspaceShareDialog documents={[shareFile]} title={shareFile.name} onClose={()=>setShareFile(null)}/>}
  {dialog&&settings&&<ManagerDialog title={dialog.kind==='pins'?uiText('管理常用分类'):dialog.kind==='collection'?uiText('自定义分类'):dialog.file.name} onClose={()=>{if(!busy)setDialog(null);}}>
   {toolHost&&dialog.kind==='file'&&dialog.file.documentId&&<button type="button" disabled={busy||!ready||!dialog.file.available} onClick={()=>{setOpenWith(dialog.file);setDialog(null);}}>{uiText('打开方式…')}</button>}
   {dialog.kind==='file'&&getAccessMode()==='local'&&<button type="button" disabled={busy||!dialog.file.available} onClick={()=>void share(dialog.file)}>{uiText('分享给好友')}</button>}
   {error&&<p role="alert" className="file-manager-dialog-error">{uiText(error)}</p>}
   {dialog.kind==='pins'?<CommonApps settings={settings} disabled={busy} onSave={value=>void save(value)}/>:dialog.kind==='collection'?<CollectionForm settings={settings} collection={settings.collections.find(c=>c.id===dialog.id)} disabled={busy} onSave={value=>void save(value)}/>:<div className="file-manager-dialog-body file-manager-file-actions"><p>{uiText('所属会话 · ')}{ownerLabel(dialog.file.threadId)}</p><FileSourceAddress path={dialog.file.sourcePath}/>{dialog.file.type!=='archive'&&<button type="button" disabled={busy||!dialog.file.available} onClick={()=>void open(dialog.file)}>{uiText('打开源文件')}</button>}<RemoteDownload path={`${documentBase(threadId)}/manager/download?${new URLSearchParams({id:dialog.file.id})}`} disabled={busy||!ready||!dialog.file.available}>{uiText('下载原文件')}</RemoteDownload>{!roomOnly&&<button type="button" onClick={()=>{setReference(dialog.file);setNotice(`已复制「${dialog.file.name}」的引用，可进入集合后粘贴。`);setDialog(null);}}>{uiText('复制引用')}</button>}{settings.collections.map(set=><button key={set.id} type="button" disabled={busy} onClick={()=>include(dialog.file,set.id)}>{uiText('收录到 ')}{set.name}</button>)}{activeCollection&&<button type="button" disabled={busy} onClick={()=>include(dialog.file,activeCollection.id,true)}>{uiText('从此分类排除')}</button>}<p>{uiText('修改和批注沿用来源文件。发送进入文件所属会话。')}</p></div>}
  </ManagerDialog>}
 </section>;
}
