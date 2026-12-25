import {createContext,useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {draftImage,type DraftResult,type LibraryPage} from '../shared/host-library';
import type {FileManagerPage} from '../shared/file-manager';
import type {Attachment} from '../shared/types';
import {apiFile,apiGet,apiPost,captureAccessCheck,errorText,getAccessSignal,isPairedRoomAccess,uploadAttachment} from './api';
import {subscribeSyncEvents} from './sync-events';
import {computerStorageKey} from './computer-scope';
import {CODEX_FILE_LIMIT,CODEX_IMAGE_LIMIT,type CodexDrafts} from './codex-sync';
import {Icon} from './icons';
import {bytes} from './formatting';
import {uiText,interfaceLanguage} from './language';
import {validateDocument} from './uw-document-client';
import {fileSessionLabels,FileSessionFilter,shortSessionName} from './FileSessionFilter';
import {CenterPreview,Eye,FileMark,FileOrigin,FormatFilter,itemPath,itemReason,resolveCenterItem,libraryItem,locations,sessionItem,type CenterItem,type Format,type Location} from './CenterFiles';
import './file-center-button.css';

export type FileInvite={threadId:string;scope:string;items:CenterItem[];access:AbortSignal};
export const FileInviteContext=createContext<{invite?:FileInvite;clear:()=>void}|null>(null);
type Props={disabled:boolean;title:string;pickLocal:()=>void;localDisabled?:boolean;compact?:boolean;uploading?:boolean}&(
 {threadId:string;drafts:CodexDrafts;changed:()=>void;assistant?:never}|
 {assistant:(attachment:Attachment,key:string)=>void;existing:string[];threadId?:never}
);

function FileSources({anchor,close,local,center}:{anchor:HTMLButtonElement;close:()=>void;local:()=>void;center:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const panel=ref.current!,win=anchor.ownerDocument.defaultView!;
  const place=()=>{
   const rect=anchor.getBoundingClientRect(),gap=8;
   const left=Math.max(gap,Math.min(rect.left,win.innerWidth-panel.offsetWidth-gap));
   const above=rect.top-panel.offsetHeight-gap;
   const top=above>=gap?above:Math.max(gap,Math.min(rect.bottom+gap,win.innerHeight-panel.offsetHeight-gap));
   panel.style.setProperty('--source-x',left+'px');
   panel.style.setProperty('--source-y',top+'px');
  };
  panel.showModal();place();
  win.addEventListener('resize',place);
  return ()=>{win.removeEventListener('resize',place);panel.close();};
 },[anchor]);
 const select=(action:()=>void)=>{
  // Release the modal before clicking the original file input, in the same user gesture.
  ref.current?.close();close();action();
 };
 return <dialog className="fc-sources" ref={ref} aria-label={uiText('添加文件')}
  onCancel={event=>{event.preventDefault();close();}} onClick={event=>{event.stopPropagation();if(event.target===event.currentTarget)close();}}
  onKeyDown={event=>{
   event.stopPropagation();
   if(event.key==='ArrowUp'||event.key==='ArrowDown'){
    event.preventDefault();
    const choices=event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(.fc-sources-close)');
    (choices[0]===event.target?choices[1]:choices[0]).focus();
   }
  }}>
  <div>
   <header>{uiText('添加文件')}<button type="button" className="fc-sources-close" aria-label={uiText('关闭')} onClick={close}><Icon name="close" size={20}/></button></header>
   <button type="button" data-prepare-upload title={uiText('选择或拖入文件（图片每张不超过 20 MiB，其他文件不超过 50 MiB）')} onClick={()=>select(local)}><Icon name="file" size={19}/>{uiText('从本机选择')}</button>
   <button type="button" onClick={()=>select(center)}><Icon name="folder" size={19}/>{uiText('从文件中心选择')}</button>
  </div>
 </dialog>;
}

export function FileCenterButton(props:Props){
 const [open,setOpen]=useState<CenterItem[]|null>(null),request=useContext(FileInviteContext);
 const [anchor,setAnchor]=useState<HTMLButtonElement|null>(null);
 const scope=computerStorageKey('center-attachment');
 const localDisabled=props.localDisabled??props.disabled;
 const centerDisabled=props.disabled||isPairedRoomAccess();
 useEffect(()=>{
  const value=request?.invite;
  if(!value||value.threadId!==props.threadId||centerDisabled||value.scope!==scope||value.access.aborted)return;
  setAnchor(null);setOpen(value.items);request.clear();
 },[request,props.threadId,centerDisabled,scope]);
 useEffect(()=>{if(centerDisabled)setOpen(null);if(centerDisabled||localDisabled)setAnchor(null);},[centerDisabled,localDisabled]);
 const both=!localDisabled&&!centerDisabled;
 return <>
  <button data-prepare-upload className={props.compact?'icon-button':undefined} type="button" aria-label={uiText('添加图片或文件')}
   title={uiText('添加图片或文件')} aria-haspopup={both?'dialog':undefined} aria-expanded={both?!!anchor||!!open:undefined}
   disabled={localDisabled&&centerDisabled} onClick={event=>{
    if(both)setAnchor(event.currentTarget);
    else if(!localDisabled)props.pickLocal();
    else if(!centerDisabled)setOpen([]);
   }}>
   <Icon name={props.uploading?'refresh':'attach'} size={props.compact?18:20}/>
   {props.compact&&<span className="composer-tool-label">{props.uploading?uiText('上传中…'):uiText('图片或文件')}</span>}
  </button>
  {both&&anchor&&createPortal(<FileSources anchor={anchor} close={()=>setAnchor(null)} local={props.pickLocal} center={()=>setOpen([])}/>,anchor.ownerDocument.body)}
  {!centerDisabled&&open&&createPortal(<CenterPicker key={scope} {...props} initial={open} close={()=>setOpen(null)}/>,document.body)}
 </>;
}

type PickerProps=Props&{initial:CenterItem[];close:()=>void};

function CenterPicker(props:PickerProps){
 const {threadId,close}=props,dialog=useRef<HTMLDialogElement>(null),lifetime=useRef<AbortController|null>(null);
 const [view,setView]=useState<Location>('recent'),[format,setFormat]=useState<Format>(''),[query,setQuery]=useState(''),[parent,setParent]=useState('');
 const [owner,setOwner]=useState(threadId??''),[onlyM,setOnlyM]=useState(false),[offset,setOffset]=useState(0),[more,setMore]=useState(false);
 const [chosen,setChosen]=useState<CenterItem[]>(props.initial),[review,setReview]=useState(!!props.initial.length),[preview,setPreview]=useState<CenterItem>();
 const [items,setItems]=useState<CenterItem[]>([]),[page,setPage]=useState<LibraryPage>(),[sessions,setSessions]=useState<FileManagerPage['sessions']>();
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 const requestIds=useRef(new Map<string,string>()),locked=useRef(false),list=useRef<HTMLDivElement>(null);
 const labels=fileSessionLabels(sessions,threadId,props.title);
 if(threadId&&!labels.has(threadId))labels.set(threadId,{label:uiText('当前会话')+' · '+props.title,count:0});
 useEffect(()=>{
  const node=dialog.current!,controller=new AbortController(),access=getAccessSignal();
  lifetime.current=controller;node?.showModal();
  const revoke=()=>{controller.abort();close();};
  access.addEventListener('abort',revoke);
  return ()=>{access.removeEventListener('abort',revoke);controller.abort();node?.close();};
 },[]);
 useEffect(()=>subscribeSyncEvents('session-deleted','*',id=>{
  if(!id)return;
  setChosen(old=>old.filter(item=>item.file?.threadId!==id));
  setPreview(old=>old?.file?.threadId===id?undefined:old);
  setItems(old=>old.filter(item=>item.file?.threadId!==id));
  setSessions(old=>old?.filter(s=>s.threadId!==id));
  setOwner(old=>old===id?'':old);setOffset(0);setRefresh(n=>n+1);
 }),[]);
 // Invalidate the old list before painting a new location or filter. The previous
 // query may still be in flight, especially when closing and reopening on mobile.
 useLayoutEffect(()=>{
  if(review){setLoading(false);setOffset(0);return;}
  const controller=new AbortController(),signal=controller.signal;
  setLoading(true);setMore(false);setError('');
  if(!offset){setItems([]);setPage(undefined);list.current?.scrollTo(0,0);}
  async function load(){
   const filter={q:query.trim(),offset:String(offset),...(format?{format}:{})};
   const source=view!=='files'?view:null;
   const params=new URLSearchParams({...filter,center:view,...(view==='sessions'&&onlyM?{mspace:'1'}:{}),
    ...(view==='sessions'&&owner==='project'&&threadId?{projectOf:threadId}:
       view==='sessions'&&owner?{owner}:view==='recent'&&threadId?{owner:threadId}:{})});
   const [library,catalog]=await Promise.all([
    view==='office'||view==='sessions'?undefined:apiGet<LibraryPage>('/api/files?'+new URLSearchParams({...filter,view,pick:'1',...(parent?{parentId:parent}:{})}),signal),
    source?apiGet<FileManagerPage>('/api/files/sessions?'+params,signal,45000):undefined,
   ]);
   if(signal.aborted)return;
   if(view==='sessions'&&owner==='project'&&catalog?.projectOf!==threadId)throw Error(uiText('请更新主机后再按项目查看文件。'));
   if(library&&(!Array.isArray(library.items)||!library.draftAttachments)||catalog&&(!Array.isArray(catalog.items)||!Array.isArray(catalog.sessions)))throw Error(uiText('请更新主机后再从文件中心添加附件。'));
   const owners=fileSessionLabels(catalog?.sessions,threadId,props.title);
   const rows=[...(library?.items.map(libraryItem)??[]),...(catalog?.items.map(f=>sessionItem(f,owners.get(f.threadId)?.label??shortSessionName(f.threadId)))??[])];
   setItems(old=>{
    const merged=Array.from(new Map([...(offset?old:[]),...rows].map(item=>[item.key,item])).values());
    return view==='recent'?merged.sort((a,b)=>b.time.localeCompare(a.time)):merged;
   });
   setPage(library);setSessions(catalog?.sessions);setMore(library?.nextOffset!=null||catalog?.nextOffset!=null);
  }
  const timer=window.setTimeout(()=>void load().catch(e=>{if(!signal.aborted)setError(errorText(e));}).finally(()=>{if(!signal.aborted)setLoading(false);}),query?180:0);
  return ()=>{window.clearTimeout(timer);controller.abort();};
 },[view,query,format,parent,owner,onlyM,offset,review,refresh,threadId,props.title]);
 function change(next:Location,folder=''){
  setReview(false);setPreview(undefined);if(view!==next||parent!==folder||query||format||offset){setItems([]);setPage(undefined);setMore(false);}
  setView(next);setParent(folder);setQuery('');setFormat('');setOffset(0);
 }
 const draft=props.assistant?null:props.drafts.get(props.threadId);
 const existing=new Set(props.assistant?props.existing:[...draft!.files,...draft!.images].map(f=>f.centerKey));
 function reason(item:CenterItem){
  const file=item.file;
  const linked=file?.threadId===threadId&&file&&(
   draft?.files.some(f=>f.document?.id===file.documentId&&!!file.documentId)||
   draft?.images.some(f=>f.attachment&&file.id==='session:'+threadId+':'+f.attachment.id));
  return linked||existing.has(item.key)?uiText('已在草稿中'):itemReason(item);
 }
 function toggle(item:CenterItem){
  if(locked.current)return;
  setError('');
  setChosen(old=>old.some(f=>f.key===item.key)?old.filter(f=>f.key!==item.key):[...old,item]);
 }
 const blocked=chosen.some(item=>reason(item));
 const images=chosen.filter(f=>draftImage(f.name)).length;
 const limit=draft&&(draft.images.length+images>CODEX_IMAGE_LIMIT||draft.files.length+chosen.length-images>CODEX_FILE_LIMIT);
 async function add(){
  if(!chosen.length||locked.current||props.disabled||blocked||limit)return;
  locked.current=true;setBusy(true);setError('');
  const signal=lifetime.current!.signal,check=captureAccessCheck(signal);
  try{
   for(const selected of chosen){
    check();
    const item=await resolveCenterItem(selected,signal);check();
    const issue=itemReason(item);if(issue)throw Error(issue);
    if(props.assistant){
     const blob=await apiFile(itemPath(item),signal);check();
     const attachment=await uploadAttachment(new File([blob],item.name,{type:draftImage(item.name)?'image/'+item.name.split('.').pop()?.replace(/^jpg$/i,'jpeg'):blob.type}));
     check();props.assistant(attachment,item.key);
    }else{
     const {threadId}=props,source=item.source,fingerprint=JSON.stringify(source);
     const requestId=requestIds.current.get(fingerprint)??crypto.randomUUID();requestIds.current.set(fingerprint,requestId);
     const result=await apiPost<DraftResult>('/api/files/draft',{requestId,threadId,source},120000,signal);check();
     const {drafts}=props,current=drafts.get(threadId);
     if(result.threadId!==threadId||current.pending||current.attempt)throw Error(uiText('请核对当前会话后再添加。'));
     const info={id:requestId,name:item.name,centerKey:item.key,centerSource:item.origin};
     if('attachment' in result){
      const attachment=result.attachment;
      if(attachment.url!=='/api/attachments/'+attachment.id)throw Error(uiText('图片地址无效。'));
      drafts.beginImageUpload(threadId,{...info,previewUrl:attachment.url});drafts.completeImageUpload(threadId,info.id,attachment);
     }else{
      const doc=validateDocument(result.document,threadId);
      drafts.beginFileUpload(threadId,info);
      try{drafts.completeFileUpload(threadId,info.id,doc);}catch(e){drafts.removeFile(threadId,info.id);throw e;}
     }
     props.changed();
    }
    setChosen(old=>old.filter(f=>f.key!==item.key));
   }
   close();
  }catch(e){if(!signal.aborted){setError(errorText(e));setReview(true);}}
  finally{locked.current=false;if(!signal.aborted)setBusy(false);}
 }
 const back=()=>{if(preview)setPreview(undefined);else if(review){setReview(false);setOffset(0);}else close();};
 const shown=review?chosen:items;
 const body=<div className="fc-picker-panel">
   <header><div><h2>{preview?uiText('文件预览'):review?uiText('已选文件'):uiText('从文件中心添加')}</h2><small>{uiText('当前会话')} · {props.title}</small></div>
    <button type="button" aria-label={uiText('关闭')} disabled={busy} onClick={close}><Icon name="close" size={21}/></button>
   </header>
   {!review&&!preview&&<>
    <div className="fc-queries">
     <label><Icon name="search" size={18}/><input type="search" maxLength={200} aria-label={uiText('搜索文件名或来源')} placeholder={uiText('搜索文件名或来源')} value={query} onChange={e=>{setQuery(e.target.value);setOffset(0);}}/></label>
     <select className="fc-locations" aria-label={uiText('文件位置')} value={view} onChange={e=>change(e.target.value as Location)}>{Object.entries(locations).map(([key,label])=><option key={key} value={key}>{uiText(label)}</option>)}</select>
     <FormatFilter compact value={format} onChange={type=>{setFormat(type);setOffset(0);}}/>
    </div>
    <nav>{Object.entries(locations).map(([key,label])=><button key={key} type="button" aria-pressed={key===view} onClick={()=>change(key as Location)}>{uiText(label)}</button>)}</nav>
    {view==='sessions'&&<div className="fc-owner">
     <FileSessionFilter labels={labels} project={!!threadId} value={owner} mspace={onlyM} disabled={busy} onChange={id=>{setOwner(id);setOffset(0);}}/>
     <label><input type="checkbox" checked={onlyM} onChange={e=>{setOnlyM(e.target.checked);setOffset(0);}}/>{uiText('仅看 M 空间')}</label>
    </div>}
    {parent&&<div className="fc-crumbs"><button type="button" onClick={()=>change('files')}>{uiText('我的文件')}</button>{page?.breadcrumbs.map(folder=><button key={folder.id} type="button" onClick={()=>change('files',folder.id)}>/ {folder.name}</button>)}</div>}
   </>}
   <div className="fc-results" ref={list} aria-busy={loading}>
    {preview?<div className="fc-peek"><strong>{preview.name}</strong><FileOrigin item={preview}/><small>{bytes(preview.size)} · {preview.time&&new Date(preview.time).toLocaleString(interfaceLanguage())}</small><CenterPreview item={preview}/></div>:
     shown.map(item=>{
      const selected=chosen.some(f=>f.key===item.key),message=reason(item);
      if(item.entry?.kind==='folder')return <button className="fc-pick-folder" key={item.key} type="button" onClick={()=>change('files',item.entry!.id)}><Icon name="folder" size={23}/>{item.name}<Icon name="chevron"/></button>;
      return <div className="fc-pick" data-selected={selected} key={item.key}>
       <label><input type="checkbox" checked={selected} aria-label={uiText('选择 {0}',item.name)} disabled={busy||!selected&&!!message} onChange={()=>toggle(item)}/>
        <FileMark name={item.name}/><span className="fc-item-name"><strong>{item.name}</strong><FileOrigin item={item}/>{message&&<small>{uiText(message)}</small>}</span>
        <small>{bytes(item.size)}</small>
       </label>
       <button type="button" aria-label={uiText('预览文件 {0}',item.name)} disabled={busy||item.file?.available===false} onClick={()=>setPreview(item)}><Eye/></button>
      </div>;
     })}
    {!error&&!preview&&(!shown.length||loading&&!review)&&<p role="status">{loading&&!review?uiText('正在读取主机文件…'):uiText('没有找到匹配文件')}</p>}
    {!preview&&!review&&more&&<button type="button" disabled={loading} onClick={()=>setOffset(n=>n+60)}>{uiText('加载更多')}</button>}
   </div>
   {(error||limit||blocked)&&<div className="fc-problem" role="alert">{error||(limit?uiText('每条消息最多可选 10 张图片和 10 个文件。'):uiText('请移除不可用或重复的文件。'))}
    {error&&!review&&<button type="button" onClick={()=>{setOffset(0);setRefresh(n=>n+1);}}>{uiText('重试')}</button>}</div>}
   <footer>
    <button type="button" disabled={busy||!chosen.length&&!preview&&!review} onClick={()=>{if(preview||review)back();else setReview(true);}}>{preview||review?uiText('返回'):uiText('已选 {0} 项',chosen.length)}<Icon name="chevron" size={13}/></button>
    {preview?<button type="button" className="fc-confirm" disabled={!!reason(preview)&&!chosen.some(f=>f.key===preview.key)} onClick={()=>{toggle(preview);setPreview(undefined);}}>{chosen.some(f=>f.key===preview.key)?uiText('取消选择'):uiText('选择')}</button>:<>
     <button type="button" disabled={busy} onClick={close}>{uiText('取消')}</button>
     <button type="button" className="fc-confirm" disabled={props.disabled||!chosen.length||busy||!!limit||blocked} onClick={()=>void add()}>{busy?uiText('正在添加…'):uiText('添加到草稿（{0}）',chosen.length)}</button>
    </>}
   </footer>
  </div>;
 return <dialog ref={dialog} className="fc-picker" aria-label={uiText('从文件中心添加')} onCancel={event=>{event.preventDefault();if(!busy)back();}} onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter'&&e.target instanceof HTMLInputElement)e.preventDefault();}} onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget&&!busy)back();}}>{body}</dialog>;
}
