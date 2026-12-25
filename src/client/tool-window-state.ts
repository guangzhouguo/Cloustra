import {focusToolPopout} from './tool-window-popout';
import type {UwDocumentSource} from './uw-document-client';
import type {FilePreviewSource} from './file-preview-client';
import {isOfficeWorkspace,isLibraryWorkspace,type OfficeApplication} from '../shared/office-workspace';
export const TOOL_WINDOW_CLOSE='butler-tool-window-close';

export type ToolWindowCloseState={dirty:boolean;busy:boolean;discard?:()=>void};
export type ToolWindowRect={x:number;y:number;width:number;height:number};
export type ToolWindowOwner={computerBase:string;threadId:string;sessionTitle:string};
export type DocumentView='office'|'pages';
export type ToolWindowRequest={owner:ToolWindowOwner}&(
 |{kind:'uw';tab?:'chat'|'gpt'|'supervision';launcher?:ToolWindowRect}
 |{kind:'session-settings'}
 |{kind:'magic-space'}
 |{kind:'new-text'}
 |{kind:'office';application:OfficeApplication}
 |{kind:'application';pluginId:string;documentId?:string;documentRevision?:number}
 |{kind:'document';source:UwDocumentSource;sessionTab?:boolean;followSource?:boolean;view?:DocumentView}
 |{kind:'file-preview';source:FilePreviewSource;page?:number}
);
export const isInlineTool=(kind:ToolWindowRequest['kind'])=>kind==='uw'||kind==='session-settings'||kind==='magic-space';
export const isFilePage=(kind:ToolWindowRequest['kind'])=>kind==='document'||kind==='file-preview';
export type ToolWindowEntry={id:string;request:ToolWindowRequest;rect:ToolWindowRect|null;maximized:boolean;z:number;placement:'inline'|'opening'|'detached';tabDetachable?:boolean;shelved?:boolean;documentTab?:{title:string;dirty:boolean;active:boolean;fileAssistant?:boolean}};
const sessionOwner=({threadId}:ToolWindowOwner)=>!isOfficeWorkspace(threadId)&&!isLibraryWorkspace(threadId);
export const isSessionFile=(entry:ToolWindowEntry|undefined)=>entry?.request.kind==='document'&&entry.request.sessionTab===true&&sessionOwner(entry.request.owner);
export interface ToolWindowStore {
 captureSessionReturn?:(owner:ToolWindowOwner)=>(()=>void)|undefined;
 returnToSession(id:string):void;
 getSnapshot():readonly ToolWindowEntry[];
 subscribe(listener:()=>void):()=>void;
 open(request:ToolWindowRequest):string;
 focus(id:string):void;
 setDocumentTab(id:string,title:string,dirty:boolean,fileAssistant?:boolean):void;
 selectDocumentTab(id:string|null):void;
 setTabDetachable(id:string,allowed:boolean):void;
 setGeometry(id:string,rect:ToolWindowRect,maximized:boolean):void;
 setPlacement(id:string,placement:ToolWindowEntry['placement']):void;
 remove(id:string):void;
}

/** Legacy launcher kinds refer to the same panels as their registered applications. */
export function applicationPanelId(request:ToolWindowRequest):string|undefined {
 switch(request.kind){
  case 'application':return request.pluginId;
  case 'office':return request.application;
  case 'new-text':return 'script';
 }
}

export function toolWindowKey(request:ToolWindowRequest):string {
 const owner=[request.owner.computerBase,request.owner.threadId];
 const plugin=applicationPanelId(request);
 if(plugin!==undefined){
  const documentId=request.kind==='application'?request.documentId:null;
  return JSON.stringify([...owner,'application',plugin,documentId??null]);
 }
 const source='source'in request?request.source:null;
 return JSON.stringify([...owner,request.kind,null,
  source&&('documentId'in source?['documentId',source.documentId]:'path'in source?['path',source.path]:['url',source.url])]);
}

function captured(request:ToolWindowRequest):ToolWindowRequest {
 const copy=structuredClone(request);
 Object.freeze(copy.owner);if('source'in copy&&copy.source)Object.freeze(copy.source);
 if(copy.kind==='uw'&&copy.launcher)Object.freeze(copy.launcher);
 return Object.freeze(copy);
}
const sameRect=(a:ToolWindowRect|null,b:ToolWindowRect)=>a?.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
type LayoutStorage=Pick<Storage,'getItem'|'setItem'>;
const UW_LAYOUT_KEY='butler-uw-window-layout:v1';
function readUwRect(storage?:LayoutStorage):ToolWindowRect|null {
 try{
  const raw=storage?.getItem(UW_LAYOUT_KEY);if(!raw||raw.length>512)return null;
  const value=JSON.parse(raw),rect=value?.rect;
  if(typeof value?.maximized!=='boolean'||!rect||!['x','y','width','height'].every(key=>typeof rect[key]==='number'&&Number.isFinite(rect[key])&&Math.abs(rect[key])<=100000)||rect.width<=0||rect.height<=0)return null;
  return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
 }catch{return null;}
}

/** One page owns the instances; UW retains only numeric layout in this browser. */
export function createToolWindowStore(storage?:LayoutStorage):ToolWindowStore {
 let entries:readonly ToolWindowEntry[]=[],z=0;
 let uwRect=readUwRect(storage);
 const listeners=new Set<()=>void>(),layouts=new Map<string,ToolWindowRect>();
 const publish=(next:readonly ToolWindowEntry[])=>{entries=next;for(const listener of listeners)listener();};
 const replace=(id:string,change:(entry:ToolWindowEntry)=>ToolWindowEntry)=>{
  let changed=false;
  const next=entries.map(entry=>{if(entry.id!==id)return entry;const value=change(entry);changed ||= value!==entry;return value;});
  if(changed)publish(next);
 };
 const origins=new Map<string,()=>void>();
 const store:ToolWindowStore={
  getSnapshot:()=>entries,
  subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
  open(request){
   // A session attachment can resolve to an existing Magic Space document without going through its card.
   if(request.kind==='document'&&request.sessionTab===undefined&&request.source&&'documentId' in request.source
      &&store.captureSessionReturn&&sessionOwner(request.owner)){
    request={...request,sessionTab:true};
   }
   const key=toolWindowKey(request),existing=entries.find(entry=>toolWindowKey(entry.request)===key);
   const sessionReturn=request.kind==='document'&&request.sessionTab?store.captureSessionReturn?.(request.owner):undefined;
   if(existing){
    if(sessionReturn)origins.set(existing.id,sessionReturn);
    // An explicit click on a mutable file path must reread it even when its
    // preview is already open. Focusing or moving the window does not reread.
    if(request.kind==='file-preview'&&'path' in request.source){
     replace(existing.id,entry=>({...entry,request:captured(request)}));
    }else if(request.kind==='file-preview'&&request.page&&existing.request.kind==='file-preview'){
     const previous=existing.request;
     replace(existing.id,entry=>({...entry,request:Object.freeze({...previous,page:request.page})}));
    }
    if(request.kind==='document'&&(request.view||request.sessionTab)&&existing.request.kind==='document'){
     // The source must keep its identity: replacing it would reload the document over a live draft.
     const viewRequest=Object.freeze({...existing.request,view:request.view??existing.request.view,sessionTab:request.sessionTab??existing.request.sessionTab});
     replace(existing.id,entry=>({...entry,request:viewRequest}));
    }
    if(request.kind==='uw'&&existing.request.kind==='uw'){
     const previous=existing.request,tab=request.tab??previous.tab;
     const launcher=request.launcher&&!sameRect(previous.launcher??null,request.launcher)?Object.freeze({...request.launcher}):previous.launcher;
     if(launcher!==previous.launcher||tab!==previous.tab){
      replace(existing.id,entry=>({...entry,request:Object.freeze({...previous,tab,launcher})}));
     }
    }
    store.focus(existing.id);return existing.id;
   }
   const id=crypto.randomUUID();
   if(sessionReturn)origins.set(id,sessionReturn);
   const rect=request.kind==='uw'?uwRect:null;
   publish([...entries,{id,request:captured(request),rect:rect??layouts.get(key)??null,maximized:false,z:++z,placement:'inline'}]);
   return id;
  },
  focus(id){const target=entries.find(entry=>entry.id===id);if(!target)return;if(target.placement==='detached'){focusToolPopout(id);return;}if(target.shelved)replace(id,entry=>({...entry,shelved:false}));if(target.documentTab)store.selectDocumentTab(id);if(target.z!==z)replace(id,entry=>({...entry,z:++z}));},
  setDocumentTab(id,title,dirty,fileAssistant=false){
   const target=entries.find(entry=>entry.id===id);
   if(!target||target.placement!=='inline')return;
   if(target.request.kind!=='document'&&applicationPanelId(target.request)===undefined)return;
   const previous=target.documentTab;
   if(previous?.title===title&&previous.dirty===dirty&&!!previous.fileAssistant===fileAssistant)return;
   publish(entries.map(entry=>entry.id===id?{...entry,documentTab:{title,dirty,active:previous?.active??true,...(fileAssistant?{fileAssistant:true}:{})}}:!previous&&entry.documentTab?.active?{...entry,documentTab:{...entry.documentTab,active:false}}:entry));
  },
  returnToSession(id){
   const target=entries.find(entry=>entry.id===id);
   if(!target||!isSessionFile(target))return;
   const owner=target.request.owner;
   publish(entries.map(entry=>{
    if(isInlineTool(entry.request.kind)&&entry.placement==='inline'&&entry.request.owner.computerBase===owner.computerBase&&entry.request.owner.threadId===owner.threadId)return {...entry,shelved:true};
    if(entry.documentTab?.active)return {...entry,documentTab:{...entry.documentTab,active:false}};
    return entry;
   }));
   origins.get(id)?.();
  },
  selectDocumentTab(id){
   if(id!==null&&!entries.some(entry=>entry.id===id&&entry.documentTab))return;
   let changed=false;const next=entries.map(entry=>{if(!entry.documentTab||entry.documentTab.active===(entry.id===id))return entry;changed=true;return {...entry,documentTab:{...entry.documentTab,active:entry.id===id}};});
   if(changed)publish(next);
  },
  setGeometry(id,rect,requestedMaximized){
   if(!Object.values(rect).every(Number.isFinite)||rect.width<0||rect.height<0)return;
   replace(id,entry=>{
    const maximized=requestedMaximized&&!isInlineTool(entry.request.kind);
    if(sameRect(entry.rect,rect)&&entry.maximized===maximized)return entry;
    const copy=Object.freeze({...rect});layouts.set(toolWindowKey(entry.request),copy);
    if(entry.request.kind==='uw'){
     uwRect=copy;
     try{storage?.setItem(UW_LAYOUT_KEY,JSON.stringify({rect:copy,maximized:false}));}catch{/* Storage denial must not prevent window use. */}
    }
    return {...entry,rect:copy,maximized};
   });
  },
  setTabDetachable(id,allowed){replace(id,entry=>!!entry.tabDetachable===allowed?entry:{...entry,tabDetachable:allowed});},
  setPlacement(id,placement){replace(id,entry=>{
   if(entry.placement===placement)return entry;
   if(placement==='detached'&&entry.documentTab)return {...entry,placement,documentTab:{...entry.documentTab,active:false}};
   return {...entry,placement};
  });},
  remove(id){origins.delete(id);const target=entries.find(entry=>entry.id===id);if(!target)return;let next=entries.filter(entry=>entry.id!==id);if(target.documentTab?.active){const last=next.filter(entry=>entry.documentTab&&entry.placement!=='detached').sort((a,b)=>b.z-a.z)[0];if(last)next=next.map(entry=>entry.id===last.id?{...entry,documentTab:{...entry.documentTab!,active:true}}:entry);}publish(next);},
 };
 return store;
}
