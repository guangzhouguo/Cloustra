import {useEffect,useState} from 'react';
import {draftSizeLimit,fileFormat,type CenterFormat,type LibraryEntry,type LibraryDraft} from '../shared/host-library';
import {FILE_TYPES,type ManagedFile} from '../shared/file-manager';
import {isOfficeWorkspace} from '../shared/office-workspace';
import {apiFile,apiGet,apiPost,errorText,getAccessSignal,isPairedRoomAccess} from './api';
import {Icon} from './icons';
import {uiText} from './language';
import {PdfOriginalPage} from './PdfOriginalPage';
import './center-files.css';

// Called from user gestures only. Metadata refreshes must not count as a visit.
export function recordFileUse(id:string){
 if(!isPairedRoomAccess())void apiPost('/api/files/used',{requestId:crypto.randomUUID(),id},15000,getAccessSignal()).catch(()=>{});
}

export const locations={recent:'最近使用',favorites:'收藏',files:'我的文件',sessions:'会话文件',office:'文档空间'};
export type Location=keyof typeof locations;
export type Format=CenterFormat|'';
const types=Object.fromEntries(FILE_TYPES.map(([id,label])=>[id==='all'?'':id,label])) as Record<Format,string>;
export function FormatFilter({value,onChange,compact=false}:{value:Format;onChange:(format:Format)=>void;compact?:boolean}){
 const options=Object.keys(types) as Format[],more=options.slice(6);
 const menu=(extra:boolean)=><select aria-label={extra?uiText('更多类型'):uiText('文件类型')} className={extra?'fc-extra':'fc-format'} value={extra&&!more.includes(value)?'':value} onChange={e=>onChange(e.target.value as Format)}>
  {extra&&<option value="">{uiText('更多')}</option>}
  {(extra?more:options).map(key=><option key={key} value={key}>{key?uiText(types[key]):uiText('全部类型')}</option>)}
 </select>;
 if(compact)return menu(false);
 return <div role="group" className="fc-formats" aria-label={uiText('按类型筛选')}>
  {options.slice(0,6).map(key=><button key={key} type="button" aria-pressed={value===key} onClick={()=>onChange(key)}>{uiText(types[key])}</button>)}
  {menu(true)}{menu(false)}
 </div>;
}

const marks:Record<CenterFormat,string>={pdf:'PDF',document:'W',sheet:'X',slides:'P',image:'',media:'AV',code:'</>',data:'{}',archive:'ZIP',other:''};
export function FileMark({name,folder}:{name:string;folder?:boolean}){
 const type=fileFormat(name),text=/\.(md|txt)$/i.test(name)?name.slice(name.lastIndexOf('.')+1).toUpperCase():marks[type];
 if(folder)return <span className="fc-folder"><Icon name="folder" size={26}/></span>;
 return <span className={'fc-mark fc-'+type} aria-hidden="true"><b>{text||<Icon name={type==='image'?'image':'file'} size={15}/>}</b></span>;
}
export function Eye(){
 return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M2 12q10-16 20 0-10 16-20 0Z"/><circle cx="12" cy="12" r="3.4"/></svg>;
}

export type CenterItem={key:string;name:string;origin:string;size:number;time:string;source:LibraryDraft['source'];entry?:LibraryEntry;file?:ManagedFile};
export function libraryItem(entry:LibraryEntry):CenterItem{
 return {entry,key:'library:'+entry.id,name:entry.name,size:entry.size,time:entry.lastUsed??entry.updatedAt,
  origin:[uiText(entry.category==='backup'?'应用备份文件':'我的文件'),entry.parentName].filter(Boolean).join(' / '),
  source:{kind:'library',id:entry.id,revision:entry.revision}};
}
export function sessionItem(file:ManagedFile,label:string):CenterItem{
 return {file,key:'session:'+file.id,name:file.name,size:file.size??0,time:file.lastUsed??file.updatedAt??'',
  origin:isOfficeWorkspace(file.threadId)?uiText('文档空间'):label,source:{kind:'session',id:file.id,version:file.fileVersion??''}};
}
export function itemReason(item:CenterItem,spaceThread?:string){
 if(item.entry?.category==='backup'||item.entry?.trashedAt||item.entry?.kind==='folder')return uiText('不可添加');
 if(item.file&&(!item.file.available||(!item.file.fileVersion&&!item.file.metadataDeferred)))return uiText('源文件暂不可读');
 if(spaceThread&&item.file?.threadId===spaceThread&&item.file.inSpace)return uiText('已在 M 空间');
 if(item.file?.metadataDeferred)return '';
 if(!item.size)return uiText('空文件');
 const limit=spaceThread?50*1024*1024:draftSizeLimit(item.name);
 if(item.size>limit)return uiText('超过 {0} MiB',String(limit/1024/1024));
 return '';
}
// A picker may list a registered file without accessing a protected folder.
// Resolve the exact version only when the user asks to preview or attach it.
export async function resolveCenterItem(item:CenterItem,signal:AbortSignal){
 const file=item.file;
 if(!file?.metadataDeferred)return item;
 signal.throwIfAborted();
 const info=await apiGet<{id:string;size:number;fileVersion:string}>('/api/files/sessions?'+new URLSearchParams({inspect:file.id}),signal);
 signal.throwIfAborted();
 if(info?.id!==file.id||!Number.isSafeInteger(info.size)||info.size<0||typeof info.fileVersion!=='string'||!/^[a-f0-9]{64}$/.test(info.fileVersion))
  throw Error(uiText('源文件暂不可读'));
 return sessionItem({...file,size:info.size,fileVersion:info.fileVersion,metadataDeferred:false},item.origin);
}
export function itemPath({source,file}:CenterItem){
 return source.kind==='library'?'/api/files/'+source.id+'/download?revision='+source.revision:'/api/files/session-download?'+new URLSearchParams(file?.metadataDeferred?{id:source.id}:{id:source.id,version:source.version});
}
export function FileOrigin({item}:{item:CenterItem}){
 return <span className="fc-origin" title={item.origin}>
  <Icon name={item.file?isOfficeWorkspace(item.file.threadId)?'file':'chat':'folder'} size={14}/><span>{item.origin}</span>
  {item.file?.inSpace&&<b aria-label={uiText('M 空间')}>M</b>}
 </span>;
}

/** Explicit previews only. Text is rendered as text, and a PDF uses the existing isolated viewer. */
export function CenterPreview({item}:{item:CenterItem}){
 const [content,setContent]=useState<{pdf?:Blob;image?:string;text?:string;error?:string}>({});
 useEffect(()=>{
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
  let url='';
  void (async()=>{
   const pdf=/\.pdf$/i.test(item.name),image=/\.(png|jpe?g|gif|webp)$/i.test(item.name),text=/\.(txt|md|markdown|log|csv|tsv|json)$/i.test(item.name);
   const current=pdf||image||text?await resolveCenterItem(item,signal):item;
   if((!pdf&&!image&&!text)||current.size>(text?1:20)*1024*1024){setContent({error:uiText('此文件暂不支持预览')});return;}
   const blob=await apiFile(itemPath(current),signal);signal.throwIfAborted();
   if(pdf)setContent({pdf:blob});
   else if(image){url=URL.createObjectURL(new Blob([blob],{type:'image/'+item.name.split('.').pop()?.toLowerCase().replace(/^jpg$/,'jpeg')}));setContent({image:url});}
   else{const value=await blob.text();if(!signal.aborted)setContent({text:value.slice(0,65536)});}
  })().catch(reason=>{if(!signal.aborted)setContent({error:errorText(reason)});});
  return ()=>{controller.abort();if(url)URL.revokeObjectURL(url);};
 },[itemPath(item)]);
 const failed=()=>setContent({error:uiText('此文件暂不支持预览')});
 return <div className="fc-preview">{content.error?<small>{uiText(content.error)}</small>:content.pdf?<><PdfOriginalPage blob={content.pdf} page={1} className="fc-pdf-page" onLoad={()=>{}} onError={failed}/><small>{uiText('第 1 页')}</small></>:content.image?<img alt={item.name} src={content.image} onError={failed}/>:content.text!==undefined?<pre>{content.text}</pre>:<small role="status">{uiText('正在读取预览…')}</small>}</div>;
}
