import {useCallback,useLayoutEffect,useRef,useState} from 'react';
import {FILE_TYPES,fileFormat,mspaceQueryFields,type FileManagerPage,type FileManagerSettings} from '../shared/file-manager';
import {isOfficeWorkspace} from '../shared/office-workspace';
import type {LibraryPage} from '../shared/host-library';
import {apiGet,ApiResponseError,errorText,getAccessSignal} from './api';
import {libraryItem,sessionItem,type CenterItem,type Format,type Location} from './CenterFiles';
import {fileSessionLabels,shortSessionName} from './FileSessionFilter';
import {uiText} from './language';

export type SpaceView='current'|'search'|Location;
export interface SpaceQuery {
 view:SpaceView;query:string;format:Format;owner:string;onlyM:boolean;
 parent:string;collection:string;process:boolean;
 origin:''|'project'|'sessions'|'files'|'office';
}
export const startQuery:SpaceQuery={view:'current',query:'',owner:'',format:'',parent:'',collection:'',onlyM:false,process:false,origin:''};
type Library=LibraryPage&{settings?:FileManagerSettings};
interface Result {
 legacy?:boolean;
 items:CenterItem[];more:boolean;hidden:number;labels:ReturnType<typeof fileSessionLabels>;
 settings?:FileManagerSettings;breadcrumbs:LibraryPage['breadcrumbs'];types:FileManagerPage['types'];
}
const empty:Result={items:[],more:false,hidden:0,labels:new Map(),breadcrumbs:[],types:[]};

async function loadCatalog(threadId:string,title:string,filters:SpaceQuery,offset:number,signal:AbortSignal,legacy:boolean):Promise<Result>{
 const {view,query,format,parent,owner,onlyM,collection,process,origin}=filters;
 const picker=process?'all':'normal';
 const project=origin==='project'||view==='sessions'&&owner==='project';
 // Through 1.2.221 the host accepts separate session and Office lists, with no
 // combined search, custom collection, or process-file classification.
 if(legacy&&(collection||project&&view!=='sessions'&&view!=='search'))throw Error(uiText('请更新主机后再使用 M 空间文件中心。'));
 const common={...(!legacy?{picker}:{}),q:query.trim(),offset:String(offset),...(format?{format}:{}),...(collection?{collection}:{})};
 const center=view==='current'?'sessions':legacy&&view==='search'?(origin==='office'?'office':'sessions'):view;
 const sessionParams=new URLSearchParams({...common,center,
  ...(legacy?{}:view==='current'||project||origin==='sessions'?{fileOrigin:'sessions'}:origin==='office'?{fileOrigin:'office'}:{}),
  ...(project?{projectOf:threadId}:{}),
  ...(view==='current'?{owner:threadId}:view==='sessions'&&owner&&!project?{owner}:{}),
  ...(view==='sessions'&&onlyM?{mspace:'1'}:{})});
 const libraryParams=new URLSearchParams({...common,view:view==='search'?'files':view,pick:'1',...(parent?{parentId:parent}:{})});
 const includeLibrary=view==='files'||(!origin||origin==='files')&&(view==='recent'||view==='favorites'||view==='search');
 const sessions=(params:URLSearchParams)=>apiGet<FileManagerPage>('/api/files/sessions?'+params,signal,45000);
 const [catalog,library,office]=await Promise.all([
  view==='files'||origin==='files'?undefined:sessions(sessionParams),
  includeLibrary?apiGet<Library>('/api/files?'+libraryParams,signal,45000):undefined,
  legacy&&view==='search'&&!origin?sessions(new URLSearchParams({...common,center:'office'})):undefined,
 ]);
 signal.throwIfAborted();
 if(catalog&&(!Array.isArray(catalog.items)||catalog.picker!==(legacy?undefined:picker)||!Array.isArray(catalog.sessions)
    ||project&&catalog.projectOf!==threadId)
    ||office&&(!Array.isArray(office.items)||!Array.isArray(office.sessions))
    ||library&&(!library.draftAttachments||!Array.isArray(library.items))){
  throw Error(uiText('请更新主机后再使用 M 空间文件中心。'));
 }
 const labels=fileSessionLabels(catalog?.sessions,threadId,title);
 const items:CenterItem[]=[];
 const selectedOwner=sessionParams.get('owner');
 for(const file of [...catalog?.items??[],...office?.items??[]]){
  if(selectedOwner&&file.threadId!==selectedOwner||!process&&file.processFile||view==='recent'&&!file.lastUsed)continue;
  if(legacy&&((origin==='sessions'||project)&&isOfficeWorkspace(file.threadId)||origin==='office'&&!isOfficeWorkspace(file.threadId)))continue;
  items.push(sessionItem(file,labels.get(file.threadId)?.label??shortSessionName(file.threadId)));
 }
 for(const entry of library?.items??[]){
  if(view==='recent'&&!entry.lastUsed)continue;
  items.push(libraryItem(entry));
 }
 const more=library?.nextOffset!=null||catalog?.nextOffset!=null||office?.nextOffset!=null;
 // Offer only types that occur in this result when both sources fit on one page.
 // In a folder, the format search can reach children below the visible level.
 let types=library?[]:catalog?.types??[];
 if(library&&view!=='files'&&!format&&!more&&!offset){
  const found=items.filter(f=>f.entry?.kind!=='folder').map(f=>fileFormat(f.name));
  types=FILE_TYPES.map(([id])=>({id,count:id==='all'?found.length:found.filter(type=>type===id).length}));
 }
 return {items,labels,legacy,settings:legacy?undefined:catalog?.settings??library?.settings,breadcrumbs:library?.breadcrumbs??[],
   hidden:catalog?.processCount??0,types,more};
}

export function useMspaceCatalog(threadId:string,title:string,filters:SpaceQuery,paused:boolean){
 const legacyAccess=useRef<AbortSignal|null>(null);
 const [data,setData]=useState(empty),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [cursor,setCursor]=useState({filters,offset:0});
 const refresh=useCallback(()=>setCursor(c=>({...c,offset:0})),[]);
 const more=()=>setCursor(c=>({filters,offset:(c.filters===filters?c.offset:0)+60}));
 useLayoutEffect(()=>{
  if(paused){
   if(cursor.offset)refresh();
   return;
  }
  const access=getAccessSignal(),controller=new AbortController(),signal=AbortSignal.any([controller.signal,access]);
  const offset=cursor.filters===filters?cursor.offset:0;
  const legacy=legacyAccess.current===access;
  if(!offset)setData(prev=>({...empty,legacy,settings:prev.settings,types:prev.types,labels:prev.labels}));
  async function read(){
   try{return await loadCatalog(threadId,title,filters,offset,signal,legacy)}
   catch(error){
    // Negotiate once, only for an explicit old strict-query rejection. Keep
    // the exact owner, project and access lifetime, including on pagination.
    signal.throwIfAborted();
    if(legacy||offset||!(error instanceof ApiResponseError)||error.status!==400||error.message!=='请求参数不正确。'
      ||!mspaceQueryFields.owner.safeParse(threadId).success)throw error;
    const page=await loadCatalog(threadId,title,filters,offset,signal,true);
    legacyAccess.current=access;
    return page;
   }
  }
  setLoading(true);setError('');
  const timer=setTimeout(()=>{
   void read().then(page=>{
    if(signal.aborted)return;
    setData(previous=>{
     const map=new Map([...(offset?previous.items:[]),...page.items].map(item=>[item.key,item]));
     const items=Array.from(map.values());
     // Combine independently paged sources without grouping recents by origin.
     if(['recent','favorites','search'].includes(filters.view))items.sort((a,b)=>b.time.localeCompare(a.time)||a.key.localeCompare(b.key));
     const types=filters.format&&!page.types.length?previous.types:page.types;
     return {...page,items,types};
    });
   }).catch(e=>{if(!signal.aborted)setError(errorText(e)||uiText('暂时无法读取主机文件，请重试。'))}).finally(()=>{if(!signal.aborted)setLoading(false)});
  },filters.query.trim()?180:0);
  return ()=>{clearTimeout(timer);controller.abort()};
 },[cursor,filters,threadId,title,paused,refresh]);
 return {data,loading,error,refresh,more};
}
