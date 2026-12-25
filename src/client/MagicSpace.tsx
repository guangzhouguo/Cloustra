import {interfaceLanguage, uiText} from './language';
import {useContext,useLayoutEffect} from 'react';
import {FileSourceAddress} from './FileSourceAddress';
import {SponsoredAgentDialog} from './SponsoredAgentDialog';
import {MspaceShareDialog} from './MspaceShareDialog';
import {FileOpenWithDialog} from './FileOpenWithDialog';
import {useOptionalToolWindows} from './ToolWindows';
import {applicationRegistry,openRegisteredDocument} from './application-center/catalog';
import {useDisabledApplications} from './application-center/plugin-preferences';
import {ToolWindowSourcesContext} from './tool-window-sources';
import {computerBasePath,isPairedRoomAccess} from './computer-scope';
import {useToolWindowEnvironment} from './tool-window-environment';
import {DocumentHistory} from './DocumentHistory';
import {MspaceFileCenter} from './MspaceFileCenter';
import {recordFileUse} from './CenterFiles';
import {FileMark} from './CenterFiles';
import {FileManagerPanel} from './FileManager';
import {HostFilesPanel} from './HostFiles';
import {readCollectionWindow} from './collection-pages';
import {RemoteDownload} from './RemoteDownload';
import {createPortal} from 'react-dom';
import {CachedImage} from './CachedImage';
import {documentReadCache} from './document-read-cache';
import {rememberDocument} from './document-reads';
import {createFileCardGesture} from './magic-space-gestures';
import { useCallback,useEffect,useMemo,useRef,useState,type DragEvent,type ReactNode } from 'react';
import type { UwDocument } from '../shared/uw-documents';
import { apiGet,apiPost,errorText,uploadUwDocument,getAccessMode } from './api';
import { Icon } from './icons';
import { documentBase,openUwDocument,validateDocument,type UwDocumentSource } from './uw-document-client';
import type {CompanionDropHandlers} from './CompanionLauncher';
import { MAGIC_SPACE_ADD,MAGIC_SPACE_OPEN,MAGIC_SPACE_CHANGED,MAGIC_SPACE_DRAG_TYPE,changeMagicSpaceMembership,groupMagicSpace,mergeMagicSpaceAdmission,magicDocumentKind,readMagicSpaceTransfer,validateMagicSpace,type MagicSpaceTransfer,type MagicSpaceGroup } from './magic-space-client';
import './magic-space.css';
import {subscribeSyncEvents} from './sync-events';
import {createSyncScheduler} from './session-sync';
import {canPaintDocument,openInPaint} from './paint-events';

export function MagicSpaceCard({group,onOpen,onRemove,removeDisabled=false,sessionTitle='来源会话'}:{group:MagicSpaceGroup;sessionTitle?:string;onOpen:(doc:UwDocument,followSource?:boolean)=>void;onRemove?:()=>void;removeDisabled?:boolean}) {
  const {document,window,overlayRoot}=useToolWindowEnvironment();
  const [openWith,setOpenWith]=useState(false);
  const doc=group.latest,[unavailable,setUnavailable]=useState(false),[historyOpen,setHistoryOpen]=useState(false),[sharingFile,setSharingFile]=useState(false);
  const [menu,setMenu]=useState<{x:number;y:number;trigger?:HTMLButtonElement}|null>(null),menuRef=useRef<HTMLDivElement>(null),openRef=useRef<HTMLButtonElement>(null);
  const gesture=useRef<ReturnType<typeof createFileCardGesture>|null>(null);
  if(!gesture.current)gesture.current=createFileCardGesture((x,y)=>setMenu({x,y}));
  useEffect(()=>()=>gesture.current?.cancel(),[]);
  useLayoutEffect(()=>{
    const node=menuRef.current;
    if(!menu||!node)return;
    const {width,height}=node.getBoundingClientRect();
    node.style.left=Math.max(8,Math.min(menu.x,window.innerWidth-width-8))+'px';
    node.style.top=Math.max(8,Math.min(menu.y,window.innerHeight-height-8))+'px';
  },[menu,doc.sourcePath,window]);
  useEffect(()=>{
    if(!menu)return;
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});
    const outside=(event:Event)=>{if(!menuRef.current?.contains(event.target as Node))setMenu(null);};
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();setMenu(null);(menu.trigger??openRef.current)?.focus({preventScroll:true});}};
    // Scrolling a short menu keeps its last actions reachable. A moving anchor still dismisses it.
    const close=(event:Event)=>{if(event.target!==menuRef.current)setMenu(null);};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);window.addEventListener('resize',close);window.addEventListener('scroll',close,true);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);window.removeEventListener('resize',close);window.removeEventListener('scroll',close,true);};
  },[menu,document,window]);
  const store=useOptionalToolWindows();
  const disabledApps=useDisabledApplications();
  const paintOpenerId='paint/editor';
  const canOpenPaint=menu&&(store
    ?applicationRegistry.openers(doc,disabledApps).some(opener=>opener.id===paintOpenerId)
    :!disabledApps.has('paint')&&canPaintDocument(doc));
  const openPaint=()=>{
    setMenu(null);
    if(!store){openInPaint(doc);return;}
    const owner={computerBase:computerBasePath(),threadId:doc.threadId,sessionTitle};
    if(!openRegisteredDocument({store,owner,document:doc,openerId:paintOpenerId}))setOpenWith(true);
  };
  const hasThumbnail=doc.kind!=='file'&&!doc.originalKind&&!doc.notabilityFormat;
  const thumbnail=`${documentBase(doc.threadId,doc.id)}/pages/1/image?revision=${doc.revision}&quality=thumbnail`;
  useEffect(()=>setUnavailable(false),[thumbnail]);
  return <article className="magic-space-card" data-kind={doc.originalKind??doc.kind}>
    <button ref={openRef} type="button" className="magic-space-card-open" aria-label={uiText('在 Magic Space {0} {1}', doc.textEditing===true?uiText('查看或编辑'):uiText('阅读并标注'), doc.name)} aria-haspopup="menu" aria-expanded={!!menu} title={doc.textEditing===true?uiText('打开编辑器（大文件只读）；长按或右键查看文件操作'):uiText('点击阅读；长按或右键查看文件操作')} onClick={event=>{if(gesture.current?.consumeClick()){event.preventDefault();return;}onOpen(doc);}}
      onPointerDown={event=>{if(event.pointerType==='mouse'&&event.button===0)gesture.current?.consumeClick();else if(event.button===0)gesture.current?.start(event.pointerId,event.clientX,event.clientY);}}
      onPointerMove={event=>gesture.current?.move(event.pointerId,event.clientX,event.clientY)} onPointerUp={()=>gesture.current?.end()} onPointerCancel={()=>gesture.current?.cancel()}
      onContextMenu={event=>{event.preventDefault();gesture.current?.context(event.clientX,event.clientY);}}
      onKeyDown={event=>{if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){event.preventDefault();const rect=event.currentTarget.getBoundingClientRect();gesture.current?.context(rect.left+12,rect.top+24);}}}>
      <span className="magic-space-thumbnail">{(unavailable||!hasThumbnail)&&<FileMark name={doc.name}/>} {hasThumbnail&&<CachedImage src={thumbnail} loading="lazy" decoding="async" alt={uiText('{0} 第一页', doc.name)} draggable={false} style={unavailable?{display:'none'}:undefined} onLoad={()=>setUnavailable(false)} onError={()=>setUnavailable(true)}/>}</span>
      <span className="magic-space-card-title" title={doc.name}>{doc.name}</span>
      <span className="magic-space-card-meta">{magicDocumentKind(doc)}{doc.kind!=='file'&&doc.pageCount>0?' · '+uiText('{0} 页', doc.pageCount):''}{doc.revision?uiText(' · {0} 次修改', doc.revision):''}{group.history.length?uiText(' · 来源已更新'):''}</span>
    </button>
    <button type="button" className="magic-space-card-more" aria-label={uiText('更多操作 {0}', doc.name)} aria-haspopup="menu" aria-expanded={!!menu} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();setMenu(menu?null:{x:rect.right-300,y:rect.bottom+4,trigger:event.currentTarget});}}><Icon name="more" size={17}/></button>
    {menu&&createPortal(<div ref={menuRef} data-tool-window-local-dialog className="magic-space-menu" role="menu" aria-label={uiText('{0} 的文件操作', doc.name)} style={{left:menu.x,top:menu.y}}>
      <span className="magic-space-menu-name">{doc.name}</span>
      <FileSourceAddress path={doc.sourcePath} menuItem/>
      <button type="button" role="menuitem" onClick={()=>{setMenu(null);onOpen(doc);}}><Icon name="file" size={16}/>{uiText('打开文件')}</button>
      {store&&<button type="button" role="menuitem" disabled={removeDisabled} onClick={()=>{setMenu(null);setOpenWith(true);}}><Icon name="external" size={16}/>{uiText('打开方式…')}</button>}
      {getAccessMode()==='local'&&<button type="button" role="menuitem" onClick={()=>{setMenu(null);setSharingFile(true);}}><Icon name="external" size={16}/>{uiText('分享给好友')}</button>}
      {(doc.historyCapability||group.history.length>0||doc.revision>0)&&<button type="button" role="menuitem" onClick={()=>{setMenu(null);setHistoryOpen(true);}}><Icon name="activity" size={16}/>{uiText('版本历史')}</button>}
      {canOpenPaint&&<button type="button" role="menuitem" onClick={openPaint}><Icon name="external" size={16}/>{uiText('在 PS 中编辑')}</button>}
      {onRemove&&<button type="button" role="menuitem" disabled={removeDisabled} aria-label={uiText('将 {0} 移出 Magic Space', doc.name)} title={uiText('原文件和历史版本保留')} onClick={()=>{setMenu(null);onRemove();}}><Icon name="close" size={16}/>{uiText('移出 Magic Space')}</button>}
    </div>,overlayRoot)}
    {openWith&&<FileOpenWithDialog file={doc} sessionTitle={sessionTitle} disabled={removeDisabled} onClose={()=>setOpenWith(false)}/>}
    {sharingFile&&<MspaceShareDialog documents={[doc]} title={doc.name} onClose={()=>setSharingFile(false)}/>}
    {doc.sourceNotDownloaded&&!doc.sourceMissing&&!doc.sourceError&&<small className="magic-space-cloud-note" title={uiText('主机尚未下载原件，当前可打开已保存版本')}>{uiText('云端原件未下载')}</small>}
    {(doc.sourceMissing||doc.sourceError)&&<p className="magic-space-source-note">{doc.sourceMissing?uiText('原文件暂不可用，已保留空间中的副本。'):doc.sourceError}</p>}
    {doc.historyCapability?<>{historyOpen&&<DocumentHistory doc={doc} onClose={()=>setHistoryOpen(false)} onRestored={value=>{setHistoryOpen(false);onOpen(value);}}/>}</>:historyOpen&&(group.history.length>0||doc.revision>0)&&<details open className="magic-space-history"><summary>{uiText('查看历史')}</summary><small>{uiText('当前主机不支持统一五版本恢复。')}</small>
      {group.history.map(previous=><button type="button" key={previous.id} onClick={()=>onOpen(previous,false)}><Icon name="file" size={14}/><span>{uiText('较早来源')}{previous.revision?uiText(' · {0} 次修改', previous.revision):''}<small>{previous.updatedAt?new Date(previous.updatedAt).toLocaleString(interfaceLanguage()):previous.name}</small></span></button>)}
      {Array.from({length:Math.min(101,doc.revision+1)},(_,index)=>doc.revision-index).map(revision=><span className="magic-space-history-version" key={revision}><RemoteDownload path={`${documentBase(doc.threadId,doc.id)}/download?revision=${revision}`} download>{revision?uiText('下载页面版本 {0}', revision):uiText('下载原始页面')}</RemoteDownload>{doc.originalKind&&<RemoteDownload path={`${documentBase(doc.threadId,doc.id)}/native/download?revision=${revision}`} download>{magicDocumentKind(doc)} {revision}</RemoteDownload>}</span>)}
    </details>}
  </article>;
}

function SpaceSharing({disabled,onShare,onSponsor}:{disabled:boolean;onShare:()=>void;onSponsor:()=>void}){
 const {document}=useToolWindowEnvironment();
 const [open,setOpen]=useState(false),root=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(!open)return;
  const dismiss=(event:Event)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
  document.addEventListener('pointerdown',dismiss);document.addEventListener('focusin',dismiss);
  return ()=>{document.removeEventListener('pointerdown',dismiss);document.removeEventListener('focusin',dismiss);};
 },[open,document]);
 return <div className="magic-sharing" ref={root} onKeyDown={event=>{
   if(open&&event.key==='Escape'){event.stopPropagation();event.preventDefault();setOpen(false);button.current?.focus();}
  }}>
  <button ref={button} type="button" aria-expanded={open} title={uiText('更多操作')} aria-label={uiText('更多操作')} onClick={()=>setOpen(value=>!value)}><Icon name="more" size={19}/></button>
  {open&&<div className="magic-share-options">
   <button type="button" disabled={disabled} onClick={()=>{setOpen(false);onShare();}}><Icon name="external" size={17}/>{uiText('发送 M 空间 + agent 连接')}</button>
   <button type="button" onClick={()=>{setOpen(false);onSponsor();}}><Icon name="person" size={17}/>{uiText('分享我的 agent，操作对方文件')}</button>
  </div>}
 </div>;
}

/** Collection refresh changes the gallery, never the document currently being annotated. */
export function MagicSpace({threadId,sessionTitle,active,ready,onSelectSession,open,onOpenChange:setOpen,renderLauncher,launcherOnly=false,windowed=false}:{threadId:string;sessionTitle:string;active:boolean;ready:boolean;onSelectSession:()=>void;open:boolean;onOpenChange:(open:boolean)=>void;renderLauncher?:(handlers:CompanionDropHandlers,dragging:boolean)=>ReactNode;launcherOnly?:boolean;windowed?:boolean}) {
  const sources=useContext(ToolWindowSourcesContext);
  const store=useOptionalToolWindows();
  const openCard=(doc:UwDocument,followSource?:boolean)=>{
    if(doc.threadId!==threadId)return;
    recordFileUse(`saved:${threadId}:${doc.id}`);
    const owner={computerBase:computerBasePath(),threadId,sessionTitle};
    if(store){
      if(followSource!==false&&openRegisteredDocument({store,owner,document:doc,followSource,sessionTab:true}))return;
      store.open({kind:'document',owner,source:{documentId:doc.id},followSource,sessionTab:true});
      return;
    }
    openUwDocument(threadId,{documentId:doc.id},{followSource});
  };
  const {document,window,appWindow}=useToolWindowEnvironment();
  const [items,setItems]=useState<{threadId:string;values:UwDocument[]}|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(false),[pending,setPending]=useState(0),[dragging,setDragging]=useState(false);
  const [view,setView]=useState<'space'|'host'|'center'|'manager'>('space');
  const [layout,setLayout]=useState<'grid'|'list'>('grid');
  const roomOnly=isPairedRoomAccess();
  const launchCenter=useRef<HTMLButtonElement>(null);
  const backToSpace=()=>{setView('space');window.requestAnimationFrame(()=>launchCenter.current?.focus({preventScroll:true}));};
  const [sharing,setSharing]=useState(false),[sponsoring,setSponsoring]=useState(false);
  useEffect(()=>{setSharing(false);setSponsoring(false);},[threadId,active]);
  const [removed,setRemoved]=useState<UwDocument|null>(null),membershipPending=useRef(false);
  const currentThread=useRef(threadId);currentThread.current=threadId;
  const currentActive=useRef(active);currentActive.current=active;
  const readEpoch=useRef(0),pageCount=useRef(1);
  const [hasMore,setHasMore]=useState(false);
  const mounted=useRef(true),panel=useRef<HTMLElement>(null),picker=useRef<HTMLInputElement>(null),dragDepth=useRef(0),syncing=useRef(new Set<string>()),queuedReads=useRef(new Map<string,'list'|'sync'|'manual'>()),imports=useRef(new Set<string>());
  const groups=useMemo(()=>groupMagicSpace(items?.threadId===threadId?items.values:[]),[items,threadId]);
  const visible=useCallback((target:string)=>mounted.current&&currentActive.current&&currentThread.current===target,[]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{readEpoch.current++;pageCount.current=1;setHasMore(false);if(!windowed)setOpen(false);setError('');setNotice('');setLoading(false);setPending(0);setView('space');setDragging(false);setRemoved(null);dragDepth.current=0;},[threadId,active,setOpen,windowed]);
  useEffect(()=>{
    if(!threadId)return;
    const epoch=readEpoch.current;let cancelled=false;
    void documentReadCache.read<UwDocument[]>(documentBase(threadId)).then(values=>{
      if(!cancelled&&values&&readEpoch.current===epoch)setItems(previous=>previous?.threadId===threadId?previous:{threadId,values:validateMagicSpace({items:values},threadId)});
    }).catch(()=>{});return()=>{cancelled=true;};
  },[threadId]);
  useEffect(()=>{if(items)void documentReadCache.remember(documentBase(items.threadId),items.values).catch(()=>{});},[items]);
  const read=useCallback(async(target:string,mode:'list'|'sync'|'manual'='list')=>{
    if(!target)return;
    if(syncing.current.has(target)){
      const queued=queuedReads.current.get(target);
      if(!queued||mode==='manual'||queued==='list')queuedReads.current.set(target,mode);
      return;
    }
    syncing.current.add(target);
    try{do{
      // Reads from manual sync and file notifications share one trailing check.
      queuedReads.current.delete(target);
      const epoch=readEpoch.current,isCurrent=()=>visible(target)&&readEpoch.current===epoch;
      if(isCurrent())setLoading(true);
      try {
        const first=mode==='list'?undefined:await apiPost<unknown>(`${documentBase(target)}/refresh?pages=true`,mode==='manual'?{syncOriginals:true}:{});
        const result=await readCollectionWindow<UwDocument>(documentBase(target),pageCount.current,undefined,first);
        const values=validateMagicSpace(result,target);if(isCurrent()){setHasMore(!!result.nextCursor);setItems(previous=>previous?.threadId===target&&JSON.stringify(previous.values)===JSON.stringify(values)?previous:{threadId:target,values});setError('');appWindow.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:target,items:values}}));}
      }catch(error){if(isCurrent())setError(errorText(error));}
      finally{if(isCurrent())setLoading(false);}
      mode=queuedReads.current.get(target)??'list';
    }while(queuedReads.current.has(target)&&mounted.current);
    }finally{syncing.current.delete(target);queuedReads.current.delete(target);}
  },[visible]);
  useEffect(()=>{const changed=(event:Event)=>{if((event as CustomEvent).detail?.threadId===threadId)void read(threadId);};window.addEventListener('butler-document-history-changed',changed);return()=>window.removeEventListener('butler-document-history-changed',changed);},[threadId,read]);
  useEffect(()=>{
    if(!threadId||!active||!ready||!open||launcherOnly)return;
    let pendingChange=true,firstRead=true,stopped=false;
    const scheduler=createSyncScheduler({run:async()=>{
      pendingChange=false;
      // Show registered files before source reconciliation reads/hashes originals.
      // A slow or unavailable source must not hide already saved thumbnails.
      if(firstRead){firstRead=false;await read(threadId);}
      if(!stopped)await read(threadId,'sync');
    },active:()=>!document.hidden&&navigator.onLine!==false,intervalMs:null});
    const unsubscribe=subscribeSyncEvents('documents',threadId,eventThread=>{if(eventThread!==threadId)return;pendingChange=true;scheduler.trigger();});
    const wake=()=>{if(pendingChange&&!document.hidden)scheduler.trigger(true);};
    document.addEventListener('visibilitychange',wake);window.addEventListener('pageshow',wake);window.addEventListener('online',wake);scheduler.trigger(true);
    return()=>{stopped=true;scheduler.stop();unsubscribe();document.removeEventListener('visibilitychange',wake);window.removeEventListener('pageshow',wake);window.removeEventListener('online',wake);};
  },[threadId,active,ready,open,read,launcherOnly,document,window]);
  useEffect(()=>{const changed=(event:Event)=>{if((event as CustomEvent).detail?.threadId===threadId&&!(event as CustomEvent).detail?.items)void read(threadId);};appWindow.addEventListener(MAGIC_SPACE_CHANGED,changed);return()=>appWindow.removeEventListener(MAGIC_SPACE_CHANGED,changed);},[threadId,read,appWindow]);
  const add=useCallback(async(source:Exclude<UwDocumentSource,null>,options:{open?:boolean;edit?:boolean}={})=>{
    const target=threadId;if(!target||!ready||!active)return;
    if(options.open!==false)setOpen(true);
    const key=JSON.stringify([target,source]);if(imports.current.has(key))return;
    imports.current.add(key);readEpoch.current++;setLoading(false);setPending(value=>value+1);setError('');setNotice('正在加入 Magic Space…');
    try {
      const result='documentId'in source?await apiGet<UwDocument>(documentBase(target,source.documentId)):await apiPost<UwDocument>(`${documentBase(target)}/open`,source);
      const doc=validateDocument(result,target,'documentId'in source?source.documentId:undefined);
      rememberDocument(doc);
      if('documentId'in source)await changeMagicSpaceMembership(target,doc,true);
      if(visible(target)){
        recordFileUse(`saved:${target}:${doc.id}`);
        // Reads started before or during the import must not replace its result.
        readEpoch.current++;setLoading(false);
        setItems(previous=>({threadId:target,values:mergeMagicSpaceAdmission(previous?.threadId===target?previous.values:[],doc)}));setRemoved(null);setNotice(`已加入 ${doc.name}`);setView('space');if(options.edit)openUwDocument(target,{documentId:doc.id});
      }
      appWindow.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:target}}));
    }catch(error){if(visible(target)){setError(errorText(error));setNotice('');}}
    finally{imports.current.delete(key);if(visible(target))setPending(value=>Math.max(0,value-1));}
  },[threadId,ready,active,visible,setOpen,appWindow]);
  useEffect(()=>{if(!windowed)return;return sources?.subscribeTransfers({computerBase:computerBasePath(),threadId,sessionTitle},value=>void add(value.source,value));},[sources,windowed,threadId,sessionTitle,add]);
  const changeMembership=async(doc:UwDocument,member:boolean)=>{
    const target=threadId;if(!target||!ready||!active||pending>0||membershipPending.current||doc.threadId!==target)return;
    membershipPending.current=true;readEpoch.current++;setLoading(false);setPending(value=>value+1);setError('');setNotice(member?'正在放回 Magic Space…':'正在移出 Magic Space…');
    try{
      const values=await changeMagicSpaceMembership(target,doc,member);
      if(visible(target)){
        // Discard gallery reads started before or during this membership write.
        readEpoch.current++;setLoading(false);
        setItems(previous=>{
          const current=previous?.threadId===target?previous.values:values;
          const key=doc.sourceKey??doc.id;
          return {threadId:target,values:member?mergeMagicSpaceAdmission(current,doc):current.filter(item=>(item.sourceKey??item.id)!==key)};
        });setRemoved(member?null:doc);
        void read(target);
        setNotice(member?`已放回 ${doc.name}`:`已移出 ${doc.name}，原文件和历史版本保留。`);
        // The open editor owns its draft. Collection changes never close it or discard edits.
        appWindow.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId:target,items:values}}));
      }
    }catch(error){if(visible(target)){setError(errorText(error));setNotice('');}}
    finally{membershipPending.current=false;if(visible(target))setPending(value=>Math.max(0,value-1));}
  };
  useEffect(()=>{
    const receive=(event:Event)=>{if(windowed||sources)return;const value=(event as CustomEvent<MagicSpaceTransfer>).detail;const parsed=readMagicSpaceTransfer(JSON.stringify(value),threadId);if(parsed)void add(parsed.source,parsed);};
    const reveal=(event:Event)=>{if(active&&(event as CustomEvent<{threadId:string}>).detail?.threadId===threadId)setOpen(true);};
    appWindow.addEventListener(MAGIC_SPACE_ADD,receive);appWindow.addEventListener(MAGIC_SPACE_OPEN,reveal);
    return()=>{appWindow.removeEventListener(MAGIC_SPACE_ADD,receive);appWindow.removeEventListener(MAGIC_SPACE_OPEN,reveal);};
  },[threadId,active,add,setOpen,launcherOnly,windowed,appWindow,sources]);
  useEffect(()=>{
    if(!notice||pending||removed)return;
    const timer=window.setTimeout(()=>setNotice(''),3000);
    return ()=>window.clearTimeout(timer);
  },[notice,pending,removed,window]);
  useEffect(()=>{if(!open||windowed)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector('dialog[open]'))setOpen(false);};window.addEventListener('keydown',close);panel.current?.focus({preventScroll:true});return()=>window.removeEventListener('keydown',close);},[open,setOpen,windowed,document,window]);
  const upload=async(files:File[])=>{
    const target=threadId;if(!target||!ready||!active||!files.length)return;
    if(view==='center')setView('space');
    readEpoch.current++;setLoading(false);setOpen(true);setPending(value=>value+files.length);setError('');setNotice('正在加入文件…');
    for(const file of files){try{const doc=validateDocument(await uploadUwDocument(target,file),target);if(visible(target)){
      recordFileUse(`saved:${target}:${doc.id}`);
      readEpoch.current++;setLoading(false);
      setItems(previous=>({threadId:target,values:mergeMagicSpaceAdmission(previous?.threadId===target?previous.values:[],doc)}));setRemoved(null);setNotice(`已加入 ${doc.name}`);
    }}catch(error){if(visible(target))setError(errorText(error));}finally{if(visible(target))setPending(value=>Math.max(0,value-1));}}
  };
  const addedFromCenter=(doc:UwDocument)=>{
    if(!visible(doc.threadId))return;
    rememberDocument(doc);readEpoch.current++;setLoading(false);setError('');setRemoved(null);
    setItems(previous=>({threadId,values:mergeMagicSpaceAdmission(previous?.threadId===threadId?previous.values:[],doc)}));
    setNotice(uiText('已加入 {0}',doc.name));
    appWindow.dispatchEvent(new CustomEvent(MAGIC_SPACE_CHANGED,{detail:{threadId}}));
  };
  const canDrop=(event:DragEvent)=>Array.from(event.dataTransfer.types).some(type=>type===MAGIC_SPACE_DRAG_TYPE||type==='Files');
  const dragEnter=(event:DragEvent)=>{if(!canDrop(event))return;event.preventDefault();dragDepth.current++;setDragging(true);};
  const dragLeave=(event:DragEvent)=>{if(!canDrop(event))return;dragDepth.current=Math.max(0,dragDepth.current-1);if(!dragDepth.current)setDragging(false);};
  const drop=(event:DragEvent)=>{
    if(!canDrop(event))return;event.preventDefault();event.stopPropagation();dragDepth.current=0;setDragging(false);
    if(!threadId){onSelectSession();return;}
    const raw=event.dataTransfer.getData(MAGIC_SPACE_DRAG_TYPE);
    if(raw){const value=readMagicSpaceTransfer(raw,threadId);if(value)void add(value.source);else{setOpen(true);setError('请将这个会话里的文件加入它自己的 Magic Space。');}}
    else void upload(Array.from(event.dataTransfer.files));
  };
  const dragOver=(event:DragEvent)=>{if(canDrop(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';}};
  if(!active)return null;
  return <>{renderLauncher?.({onDragEnter:dragEnter,onDragLeave:dragLeave,onDragOver:dragOver,onDrop:drop},dragging)}<div className={`magic-space-companion${open?' is-open':''}${dragging?' is-dragging':''}`} onDragEnter={dragEnter} onDragLeave={dragLeave} onDragOver={dragOver} onDrop={drop}>

    {open&&!launcherOnly&&<section ref={panel} tabIndex={-1} className="magic-space-panel" aria-label={uiText('Magic Space 文件空间')}>{view!=='manager'&&view!=='center'&&!windowed&&<header><span className="magic-space-symbol"><Icon name="folder" size={23}/></span><strong>Magic Space</strong><button type="button" className="icon-button" aria-label={uiText('关闭 Magic Space')} onClick={()=>setOpen(false)}><Icon name="close" size={21}/></button></header>}
      {!threadId?<div className="magic-space-empty"><Icon name="sessions" size={32}/><strong>{uiText('先选择一个 Codex 会话')}</strong><p>{uiText('Magic Space 按会话保存文件。选择会话后即可打开，即使对话历史暂时加载失败。')}</p><button type="button" className="button primary" onClick={()=>{setOpen(false);onSelectSession();}}>{uiText('选择会话')}</button></div>:<>
      {view==='space'&&<div className="magic-space-actions">
        <button type="button" className="magic-upload" disabled={!ready||pending>0} onClick={()=>picker.current?.click()}><Icon name="plus" size={18}/>{uiText('添加文件')}</button>
        <button ref={launchCenter} type="button" className="magic-center"
          disabled={!ready||pending>0} onClick={()=>{setView(roomOnly?'manager':'center');setNotice('');setError('');}}><Icon name="folder" size={18}/>{uiText('文件中心')}</button>
        <button type="button" className="magic-space-refresh" disabled={!ready||loading||pending>0} title={uiText('同步 Magic Space 源文件')} aria-label={uiText('同步 Magic Space 源文件')} onClick={()=>void read(threadId,'manual')}><Icon name="refresh" size={17}/><span>{loading?uiText('同步中'):uiText('同步')}</span></button>
        {getAccessMode()==='local'&&<SpaceSharing disabled={!ready||pending>0||loading||!groups.length} onShare={()=>setSharing(true)} onSponsor={()=>setSponsoring(true)}/>}
      </div>}
      {sponsoring&&<SponsoredAgentDialog onClose={()=>setSponsoring(false)}/>}
      {sharing&&<MspaceShareDialog documents={groups.map(group=>group.latest)} title={sessionTitle} onClose={()=>setSharing(false)}/>}
      <input ref={picker} type="file" multiple hidden  onChange={event=>{const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';void upload(files);}}/>
      <div className="magic-space-feedback" hidden={view!=='space'&&!error}>
        {error&&<p className="magic-space-error" role="alert">{uiText(error)}</p>}{notice&&<p className="magic-space-notice" role="status">{uiText(notice)}{pending>0?uiText(' · 处理中'):''}{removed?.threadId===threadId&&<button type="button" className="magic-space-undo" disabled={!ready||pending>0} onClick={()=>void changeMembership(removed,true)}>{uiText('撤销移出')}</button>}</p>}
      </div>
      {view!=='space'&&!roomOnly&&<div className="magic-center-browser" hidden={view!=='center'}>
        <MspaceFileCenter key={threadId} threadId={threadId} title={sessionTitle} disabled={!ready||pending>0}
          paused={view!=='center'} onUpload={()=>picker.current?.click()} onDismiss={windowed?undefined:()=>setOpen(false)} close={backToSpace} onAdded={addedFromCenter} navigate={setView}/>
      </div>}
      {view==='manager'&&<FileManagerPanel key={threadId} threadId={threadId} ready={ready&&pending===0}
        onBack={()=>roomOnly?backToSpace():setView('center')} onClose={()=>setOpen(false)} sessionTitle={sessionTitle} embedded={!roomOnly}/>}
      {view==='host'&&!roomOnly&&<section className="magic-space-host-files" aria-label={uiText('主机文件浏览器')}>
        <div className="magic-space-files-heading"><button type="button" onClick={()=>setView('center')}>{uiText('‹ 返回文件中心')}</button><span>{uiText('主机目录')}</span></div>
        <HostFilesPanel key={threadId} onAdd={path=>void add({path})} addDisabled={!ready||pending>0}/>
      </section>}
      {view==='space'&&<div className="magic-space-content">
        {!groups.length?<div className="magic-space-empty">
          <div className="magic-empty-art" aria-hidden="true"><Icon name="folder" size={42}/></div>
          <strong>{loading?uiText('正在读取文件空间…'):uiText('当前会话还没有文件')}</strong>
          {!loading&&<p>{roomOnly?uiText('添加文件后，可在这里查看和批注。'):uiText('添加本机文件，或从文件中心选择。')}</p>}
        </div>:<>
          <div className="magic-gallery-bar">
            <h3>{uiText('会话文件')} <span>{groups.length}{hasMore?'+':''}</span></h3>
            <div role="group" aria-label={uiText('显示方式')}>
              <button type="button" aria-label={uiText('网格视图')} title={uiText('网格视图')} aria-pressed={layout==='grid'} onClick={()=>setLayout('grid')}><Icon name="apps" size={16}/></button>
              <button type="button" aria-label={uiText('列表视图')} title={uiText('列表视图')} aria-pressed={layout==='list'} onClick={()=>setLayout('list')}><Icon name="menu" size={16}/></button>
            </div>
          </div>
          <div className="magic-space-grid" data-layout={layout}>{groups.map(group=><MagicSpaceCard key={group.key} group={group} sessionTitle={sessionTitle} onOpen={openCard} onRemove={()=>void changeMembership(group.latest,false)} removeDisabled={!ready||pending>0}/>)}</div>
        </>}
        {hasMore&&<button type="button" className="magic-load" disabled={loading||pending>0} onClick={()=>{pageCount.current++;void read(threadId);}}>{uiText('加载更多文件')}</button>}
      </div>}
    </>}
    </section>}
  </div></>;
}
