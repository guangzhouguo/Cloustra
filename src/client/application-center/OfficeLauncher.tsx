import {uiText} from '../language';
import {documentLocation} from '../DocumentLocation';
import {MAGIC_SPACE_CHANGED} from '../magic-space-client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {UwDocument} from '../../shared/uw-documents';
import type {ToolWindowEntry} from '../tool-window-state';
import {apiPost,errorText,uploadUwDocument} from '../api';
import {documentBase,validateDocument} from '../uw-document-client';
import {rememberDocument} from '../document-reads';
import {ToolWindowFrame} from '../ToolWindowFrame';
import {useToolWindows} from '../ToolWindows';
import {HostFilesPanel} from '../HostFiles';
import {readCollectionWindow} from '../collection-pages';
import {applicationRegistry,openRegisteredDocument,toolDocuments} from './catalog';
import {DocumentOpenWith} from './DocumentOpenWith';
import {useDisabledApplications} from './plugin-preferences';
import {extensionOf} from './plugin';
import {blankOfficeFile} from '../blank-office';
import './office-launcher.css';

export function OfficeLauncher({entry,ready,onNewText}:{entry:ToolWindowEntry;ready:boolean;onNewText?:()=>void}){
 const store=useToolWindows(),picker=useRef<HTMLInputElement>(null),operation=useRef(false),mounted=useRef(true);
 const [files,setFiles]=useState<UwDocument[]>([]),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[creating,setCreating]=useState(false),[error,setError]=useState(''),[path,setPath]=useState(''),[hostOpen,setHostOpen]=useState(false),[refresh,setRefresh]=useState(0);
 const request=entry.request;
 const application=request.kind==='office'?request.application:request.kind==='application'?request.pluginId:'word';
 const plugin=applicationRegistry.get(application)!;
 const title=uiText(plugin.name),extensions=plugin.extensions!,accept=extensions.map(extension=>'.'+extension).join(',');
 const disabledPlugins=useDisabledApplications();
 const enabled=!disabledPlugins.has(application);
 useLayoutEffect(()=>store.setDocumentTab(entry.id,title,false),[store,entry.id,title]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  const changed=(event:Event)=>{
   const detail=(event as CustomEvent).detail;
   if(detail?.threadId===entry.request.owner.threadId&&detail.documentId)setRefresh(value=>value+1);
  };
  window.addEventListener(MAGIC_SPACE_CHANGED,changed);
  return()=>window.removeEventListener(MAGIC_SPACE_CHANGED,changed);
 },[entry.request.owner.threadId]);
 useEffect(()=>{
  if(!ready)return;const controller=new AbortController();setLoading(true);
  void readCollectionWindow<UwDocument>(documentBase(entry.request.owner.threadId),1,controller.signal).then(value=>{if(!controller.signal.aborted){setFiles(toolDocuments(application,value.items));setError('');}}).catch(error=>{if(!controller.signal.aborted)setError(errorText(error));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[entry.request.owner.threadId,application,refresh,ready]);
 const show=(value:UwDocument)=>{
  const doc=validateDocument(value,entry.request.owner.threadId);
  if(!mounted.current)return;
  const opener=applicationRegistry.openers(doc,disabledPlugins).find(opener=>opener.pluginId===application);
  if(!opener){setError('此文件没有可用的打开方式。');return;}
  rememberDocument(doc);
  if(!openRegisteredDocument({store,owner:entry.request.owner,document:doc,openerId:opener.id})){
   setError('此应用或文件来源已改变，请重新打开。');return;
  }
  setRefresh(value=>value+1);
 };
 const open=async(source:string|File,creating=false)=>{
  if(operation.current||!enabled||!ready)return;
  const name=typeof source==='string'?source:source.name;
  if(!extensions.includes(extensionOf(name))){setError(uiText('请选择 {0} 文件。',extensions.map(v=>v.toUpperCase()).join(uiText('、'))));return;}
  operation.current=true;setBusy(true);setError('');setCreating(creating);
  try{show(typeof source==='string'?await apiPost<UwDocument>(`${documentBase(entry.request.owner.threadId)}/open`,{path:source}):await uploadUwDocument(entry.request.owner.threadId,source));}
  catch(error){if(mounted.current)setError(errorText(error));}finally{operation.current=false;if(mounted.current)setBusy(false);}
 };
 const createBlank=()=>{
  if(application==='script'){onNewText?.();return;}if(application!=='word'&&application!=='excel')return;
  const base=uiText(application==='word'?'空白文档':'空白表格'),extension=application==='word'?'.docx':'.xlsx';
  let name=base+extension,index=2;while(files.some(file=>file.name===name))name=`${base} (${index++})${extension}`;
  void open(blankOfficeFile(application,name),true);
 };
 return <ToolWindowFrame entry={entry} title={title} ariaLabel={title} canDetach={false} onRequestClose={()=>{if(!busy)store.remove(entry.id);}}><main className="office-launcher" aria-label={uiText('{0}开始页', title)}>
  <header><span className="office-launcher-mark" aria-hidden="true">{plugin.mark}</span><div><h1>{title}</h1><p>{application==='word'?uiText('直接编辑文档，或在 Word 助手中输入修改要求。'):uiText('直接打开文件进行编辑，之后可按需选择会话辅助。')}</p></div></header>
  <div className="office-launcher-actions">{application!=='pdf'&&<button type="button" className="primary" disabled={!enabled||!ready||busy} onClick={createBlank}>{busy&&creating?uiText('正在新建…'):application==='script'?uiText('新建文本或脚本'):uiText('新建空白文件')}</button>}<button type="button" disabled={!enabled||!ready||busy} onClick={()=>picker.current?.click()}>{busy&&!creating?uiText('正在打开…'):uiText('打开设备文件')}</button><button type="button" disabled={!enabled||!ready||busy} onClick={()=>setHostOpen(value=>!value)}>{hostOpen?uiText('收起主机文件'):uiText('浏览主机文件')}</button><button type="button" disabled={!enabled||!ready||busy||loading} onClick={()=>setRefresh(value=>value+1)}>{uiText('刷新最近文档')}</button></div>
  <input ref={picker} type="file" accept={accept} hidden onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void open(file);}}/>
  <form className="office-launcher-path" onSubmit={event=>{event.preventDefault();if(path.trim())void open(path.trim());}}><label>{uiText('主机文件路径')}<input value={path} disabled={!enabled||!ready||busy} placeholder={application==='word'?uiText('/…/文档.docx'):application==='excel'?uiText('/…/表格.xlsx'):uiText('/…/文件.')+extensions[0]} onChange={event=>setPath(event.target.value)} autoComplete="off"/></label><button type="submit" disabled={!enabled||!ready||busy||!path.trim()}>{uiText('打开')}</button></form>
  {hostOpen&&<HostFilesPanel addLabel="打开文件" addDisabled={!enabled||!ready||busy} onAdd={path=>void open(path)}/>}
  {!enabled&&<p role="status">{uiText('此应用已卸载，可在「管理应用」重新安装。')}</p>}{error&&<p role="alert">{uiText(error)}</p>}{!ready&&<p role="status">{uiText('主机暂不可达，连接恢复后可打开文件。')}</p>}
  <section aria-label={uiText('最近文档')}><h2>{uiText('最近文档')}</h2>{loading&&<p role="status">{uiText('正在读取文档…')}</p>}{!loading&&!files.length&&<p>{uiText('打开的文件会保留在文档空间，之后可在这里继续编辑。')}</p>}<ul>{files.map(file=><li key={file.id}><button type="button" disabled={!enabled||!ready||busy} onClick={()=>show(file)}><strong>{file.name}</strong><small>{documentLocation(file)}{uiText(' · 版本 ')}{file.revision}</small></button><DocumentOpenWith document={file} owner={entry.request.owner} disabled={!ready||busy}/></li>)}</ul></section>
 </main></ToolWindowFrame>;
}
