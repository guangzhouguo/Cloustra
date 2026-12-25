import {uiText} from './language';
import {Icon} from './icons';
import {documentLocation} from './DocumentLocation';
import {useEffect,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import {OFFICE_WORKSPACE_ID} from '../shared/office-workspace';
import {errorText} from './api';
import {documentBase,validateDocument} from './uw-document-client';
import {computerBasePath} from './computer-scope';
import {readCollectionWindow} from './collection-pages';
import {applicationRegistry,openRegisteredDocument} from './application-center/catalog';
import {useToolWindows} from './ToolWindows';
import {queueWorkbenchAssistance} from './workbench-actions';
import {MAGIC_SPACE_CHANGED,validateMagicSpace} from './magic-space-client';
import {useDisabledApplications} from './application-center/plugin-preferences';

/** One catalog, one captured owner and the same registered editor from every
 * entry point. Opening a recent file never imports or copies it. */
export function WorkbenchRecentDocuments({ready,active=true,compact=false}:{ready:boolean;active?:boolean;compact?:boolean}){
 const [expanded,setExpanded]=useState(false);
 const disabled=useDisabledApplications();
 const base=computerBasePath();
 const [loadedScope,setLoadedScope]=useState<string|null>(null);
 const store=useToolWindows(),[documents,setDocuments]=useState<UwDocument[]>([]),[reading,setReading]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 useEffect(()=>{
  function changed(event:Event){
   const detail=(event as CustomEvent).detail;
   if(!active||!ready||detail?.threadId!==OFFICE_WORKSPACE_ID||base!==computerBasePath())return;
   if(!detail.items){setRefresh(value=>value+1);return;}
   setDocuments(validateMagicSpace(detail,OFFICE_WORKSPACE_ID).slice(0,8));
   setLoadedScope(base);setError('');
  }
  window.addEventListener(MAGIC_SPACE_CHANGED,changed);
  return()=>window.removeEventListener(MAGIC_SPACE_CHANGED,changed);
 },[active,ready,base]);
 useEffect(()=>{
  if(!active||!ready)return;const scope=base;const controller=new AbortController();setReading(true);setError('');
  void readCollectionWindow<UwDocument>(documentBase(OFFICE_WORKSPACE_ID),1,controller.signal).then(page=>{if(!controller.signal.aborted&&computerBasePath()===scope){setDocuments(page.items.map(doc=>validateDocument(doc,OFFICE_WORKSPACE_ID)).slice(0,8));setLoadedScope(scope);}}).catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));}).finally(()=>{if(!controller.signal.aborted)setReading(false);});
  return()=>controller.abort();
 },[ready,active,refresh,base]);
 function open(doc:UwDocument,assist=false){
  if(loadedScope!==computerBasePath()){setError('主机已切换，请刷新最近文件后再打开。');return;}
  const owner={computerBase:loadedScope,threadId:OFFICE_WORKSPACE_ID,sessionTitle:'文档空间'};
  const opener=assist?applicationRegistry.openers(doc,disabled).find(opener=>opener.id==='word/document'||opener.id==='excel/document'):undefined;
  if(assist&&!opener){setError('请启用 Word 或 Excel 应用，再使用文件 AI 协作。');return;}
  if(!openRegisteredDocument({store,owner,document:doc,...(opener?{openerId:opener.id}:{})})){setError('当前没有可用的文件打开方式，请在管理应用中启用对应应用。');return;}
  if(assist){const entry=store.getSnapshot().find(entry=>entry.request.kind==='document'&&entry.request.owner.threadId===owner.threadId&&entry.request.owner.computerBase===owner.computerBase&&entry.request.source&&'documentId' in entry.request.source&&entry.request.source.documentId===doc.id);if(entry)queueWorkbenchAssistance(entry);else setError('当前打开方式尚不提供文件 AI 协作，请选择 Word 或 Excel。');}
 }
 const available=loadedScope===base?documents:[];
 const visible=compact&&!expanded?available.slice(0,3):available;
 return <section className={'workbench-recent'+(compact?' market-recent':'')} aria-label={uiText('文档空间最近文件')}>
  <header><div><h2>{compact?uiText('最近文件'):uiText('继续工作')}</h2>{!compact&&<p>{uiText('文档空间中的文件 · 打开和协作共用同一编辑标签')}</p>}</div>
   {compact&&available.length>3&&<button type="button" className="market-text-action" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?uiText('收起'):uiText('查看全部')}</button>}
   <button type="button" className={compact?'market-refresh':'button'} aria-label={uiText('刷新最近文件')} disabled={!ready||reading} onClick={()=>setRefresh(value=>value+1)}>{compact?<Icon name="refresh" size={16}/>:uiText('刷新最近文件')}</button>
  </header>
  {reading&&<p role="status">{uiText('正在读取最近文件…')}</p>}{error&&<p role="alert">{uiText('最近文件暂不可用：')}{uiText(error)}</p>}
  {!reading&&!error&&!available.length&&<p className="market-empty">{!ready?uiText('连接主机后可查看最近文件。'):compact?uiText('还没有最近文件。可打开设备上的文档，或新建 Word、Excel 文件。'):uiText('还没有文档。可直接打开 Word、Excel 新建或导入文件。')}</p>}
  <ul>{visible.map(doc=><li key={doc.id}>{compact?<>
   <button type="button" className="market-document" aria-label={uiText('打开 ')+doc.name} disabled={!ready} onClick={()=>open(doc)}>
    <Icon name="file" size={21}/><span><strong>{doc.name}</strong><small>{documentLocation(doc)}{uiText(' · 版本 ')}{doc.revision}</small></span>
   </button>
   {applicationRegistry.openers(doc,disabled).some(choice=>choice.id==='word/document'||choice.id==='excel/document')&&<button className="market-assist" type="button" aria-label={uiText('AI 协作 ')+doc.name} title={uiText('AI 协作')} disabled={!ready} onClick={()=>open(doc,true)}><Icon name="spark" size={17}/></button>}
  </>:<><div><strong>{doc.name}</strong><small>{documentLocation(doc)}{uiText(' · 版本 ')}{doc.revision}</small></div><div><button type="button" className="button" aria-label={uiText('打开 ')+doc.name} disabled={!ready} onClick={()=>open(doc)}>{uiText('打开')}</button><button type="button" className="button" aria-label={uiText('AI 协作 ')+doc.name} disabled={!ready} onClick={()=>open(doc,true)}>{uiText('AI 协作')}</button></div></>}</li>)}</ul>
 </section>;
}
