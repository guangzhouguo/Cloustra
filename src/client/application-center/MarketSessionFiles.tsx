import {uiText} from '../language';
import {useEffect,useState} from 'react';
import type {UwDocument} from '../../shared/uw-documents';
import {errorText} from '../api';
import {readWorkspaceSelection} from '../app-workspace-client';
import {useSharedWorkspaceDirectory} from '../workspace-directory-client';
import {documentBase,validateDocument} from '../uw-document-client';
import {readCollectionWindow} from '../collection-pages';
import {computerBasePath} from '../computer-scope';
import {useHostReadiness} from '../host-readiness';
import {Icon} from '../icons';
import {MAGIC_SPACE_CHANGED} from '../magic-space-client';
import {useToolWindows} from '../ToolWindows';
import {applicationRegistry,openRegisteredDocument,toolDocuments} from './catalog';
import {DocumentOpenWith} from './DocumentOpenWith';
import {documentToolsOnDemand} from './application-status';
import type {ApplicationPlugin} from './plugin';
import {useDisabledApplications} from './plugin-preferences';

type Props={selected:ApplicationPlugin;applications:ApplicationPlugin[];ready:boolean;active:boolean;onSelect:(id:string)=>void;onBack:()=>void;onSetup:()=>void};

export function MarketSessionFiles({selected,applications,ready,active,onSelect,onBack,onSetup}:Props){
 const store=useToolWindows(),host=useHostReadiness(),disabledPlugins=useDisabledApplications();
 const shared=useSharedWorkspaceDirectory(active&&ready);
 const sessions=shared.error?[]:shared.directory?.sessions.filter(item=>!item.archived)??[];
 const directoryError=shared.error?'无法读取会话：'+errorText(shared.error):'';
 const [sessionId,setSessionId]=useState('');
 const [documents,setDocuments]=useState<UwDocument[]>([]),[pages,setPages]=useState(1),[more,setMore]=useState(false);
 const [error,setError]=useState(''),[loading,setLoading]=useState(false);
 const [refresh,setRefresh]=useState(0),[fileRefresh,setFileRefresh]=useState(0);
 const picker=selected.sessionFiles;
 const session=sessions.find(session=>session.id===sessionId),documentThreadId=session?.nativeThreadId??'';
 useEffect(()=>{
  if(!active||!documentThreadId)return;
  const changed=(event:Event)=>{
   if((event as CustomEvent).detail?.threadId===documentThreadId)setFileRefresh(value=>value+1);
  };
  window.addEventListener(MAGIC_SPACE_CHANGED,changed);
  return ()=>window.removeEventListener(MAGIC_SPACE_CHANGED,changed);
 },[active,documentThreadId]);
 useEffect(()=>{
  if(!active||!shared.directory)return;
  const remembered=readWorkspaceSelection()?.id;
  const available=shared.directory.sessions.filter(item=>!item.archived);
  setSessionId(current=>available.find(item=>item.id===(current||remembered))?.id??'');
 },[shared.directory,active]);
 const listsDocuments=!!picker?.accepts;
 useEffect(()=>{
  setDocuments([]);setMore(false);setLoading(false);setError('');
  if(!active||!ready||!documentThreadId||!listsDocuments)return;
  const controller=new AbortController();
  setLoading(true);
  void readCollectionWindow<UwDocument>(documentBase(documentThreadId),pages,controller.signal).then(page=>{
   if(controller.signal.aborted)return;
   setDocuments(page.items.map(doc=>validateDocument(doc,documentThreadId)));
   setMore(!!page.nextCursor);
  }).catch(reason=>{
   if(!controller.signal.aborted)setError(errorText(reason));
  }).finally(()=>{
   if(!controller.signal.aborted)setLoading(false);
  });
  return ()=>controller.abort();
 },[active,ready,documentThreadId,listsDocuments,pages,refresh,fileRefresh]);
 const owner=session&&documentThreadId?{computerBase:computerBasePath(),threadId:documentThreadId,sessionTitle:session.title||'未命名会话'}:null;
 if(!picker)return null;
 const matches=toolDocuments(selected.id,documents).filter(doc=>doc.threadId===documentThreadId);
 const documentsFeature=host.report?.features.find(feature=>feature.id==='documents');
 return <main className="application-center market-center" aria-label={uiText('会话文件')}><div className="market-content">
  <div className="market-toolbar"><nav aria-label={uiText('当前位置')}><button type="button" onClick={onBack} aria-label={uiText('返回应用中心')}><Icon name="chevron" size={14}/>{uiText('应用中心')}</button><span aria-hidden="true">/</span><span>{uiText('会话文件')}</span></nav></div>
  <header className="market-heading"><h1>{uiText('会话文件')}</h1></header>
  <section className="application-center-picker" aria-label={uiText('应用文件选择')}>
   <label>{uiText('应用')}<select value={selected.id} onChange={event=>{setError('');setPages(1);onSelect(event.target.value);}}>{applications.map(plugin=><option key={plugin.id} value={plugin.id}>{plugin.name}</option>)}</select></label>
   <label>{uiText('文件所属会话')}<select value={sessionId} onChange={event=>{setSessionId(event.target.value);setPages(1);}}><option value="">{uiText('请选择会话')}</option>{sessions.map(session=><option key={session.id} value={session.id}>{session.title||uiText('未命名会话')}</option>)}</select></label>
   {!sessions.length&&<p>{uiText('暂未读取到可用会话。请先在项目中创建会话，或重新读取目录。')}</p>}
   {session&&!documentThreadId&&<p role="status">{uiText('这个会话尚未连接 Agent。请先打开会话完成连接，再添加或编辑文件。')}</p>}
   <div className="application-center-picker-actions">
    {picker.actions.map(action=><button key={action.label} className="button primary" type="button" disabled={!owner||!ready} onClick={()=>owner&&action.run(store,owner)}>{uiText(action.label)}</button>)}
    <button className="button" type="button" onClick={()=>{setRefresh(value=>value+1);shared.reader.refresh();}}>{uiText('重新读取')}</button>
   </div>
   {picker.hint&&<p>{uiText(picker.hint)}</p>}
   {picker.needsDocumentTools&&documentsFeature&&!documentToolsOnDemand(host.report)&&['unavailable','needs-action'].includes(documentsFeature.state)&&<p role="status">{uiText(documentsFeature.detail)}<button className="button" type="button" onClick={onSetup}>{uiText('检查文档环境')}</button></p>}
   {loading&&<p role="status">{uiText('正在读取 M 空间文件…')}</p>}{error&&<p role="alert">{uiText(error)}</p>}
   {session&&owner&&picker.accepts&&!loading&&<ul className="application-center-files">{matches.map(doc=><li key={doc.id}>
    <button type="button" disabled={!ready} onClick={()=>{
      const opener=applicationRegistry.openers(doc,disabledPlugins).find(choice=>choice.pluginId===selected.id);
      if(!opener||!openRegisteredDocument({store,owner,document:doc,openerId:opener.id}))setError('无法使用此应用打开文件，请重新读取。');
    }}><strong>{doc.name}</strong><small>{picker.status?.(doc)??uiText('版本 {0} · {1}', doc.revision, session.title)}</small><span aria-hidden="true">↗</span></button>
    <DocumentOpenWith document={doc} owner={owner} disabled={!ready}/>
   </li>)}</ul>}
   {documentThreadId&&picker.accepts&&!loading&&!matches.length&&<p>{uiText('这个会话的 M 空间中还没有匹配的文件。')}</p>}
   {more&&<button className="button" type="button" disabled={loading} onClick={()=>setPages(value=>value+1)}>{uiText('继续读取文件')}</button>}
   {directoryError&&<p role="alert">{uiText(directoryError)}</p>}
  </section>
 </div></main>;
}
