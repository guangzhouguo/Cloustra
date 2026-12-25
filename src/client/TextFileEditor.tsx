import {uiText} from './language';
import {useUpdateDraft} from './update-documents';
import {DocumentLocation} from './DocumentLocation';
import {useLocalDocumentDraft} from './use-local-document-draft';
import {DocumentDraftStatus} from './DocumentDraftStatus';
import {MarkdownFigureScope} from './MarkdownFigure';
import {lazy,Suspense,memo,useEffect,useRef,useState,type ReactNode} from 'react';
import {MarkdownFileContent} from './MarkdownFileContent';
export {MarkdownFileContent} from './MarkdownFileContent';
import {isLibraryWorkspace} from '../shared/office-workspace';
import {LIBRARY_TEXT_LIMIT} from '../shared/host-library';
import {isHtmlFile,textFileKind,MAX_TEXT_BYTES} from '../shared/uw-documents';
import type {OfficeEditorProps} from './OfficeWorkspace';
import {useOfficeSave} from './office-save';
import {errorText,getAccessSignal} from './api';
import {downloadTextDraft} from './text-draft-download';
import {saveTextDocument} from './text-save-client';
import {MarkdownFileReader} from './MarkdownFileReader';
const ScriptTextEditor=lazy(()=>import('./ScriptTextEditor').then(module=>({default:module.ScriptTextEditor})));
import {documentReadBase,documentBase,documentMutationFailure,validateDocument} from './uw-document-client';
import {readPreviewText,readTextPart} from './text-file-read';
import {HtmlFilePreview} from './HtmlFilePreview';
import {TextContentDraft} from './text-content-client';
import './text-file-editor.css';

const LargeTextReader=lazy(()=>import('./TextFileReadOnlyPreview').then(module=>({default:module.TextFileReadOnlyPreview})));
export const TextFilePreview=memo(function TextFilePreview({text,markdown}:{text:string;markdown:boolean}){
 const rich=markdown;
 return <div className="text-file-preview" aria-label={rich?uiText('Markdown 预览'):uiText('纯文本预览')}>{rich?<MarkdownFileContent text={text}/>:<pre>{text||uiText('（空文件）')}</pre>}</div>;
});
export function TextFileEditor({doc,locked,onDirtyChange,onBusyChange,onSaved,onRegisterSave,fileActions}:OfficeEditorProps&{fileActions?:ReactNode}){
 const localDraft=useLocalDocumentDraft(doc);
 const markdown=doc.textKind==='md',html=isHtmlFile(doc.name),original=isLibraryWorkspace(doc.threadId);
 const [draft,setDraft]=useState<TextContentDraft|null>(null),[mode,setMode]=useState<'preview'|'edit'>(()=>html||!original&&textFileKind(doc.name)==='txt'?'preview':'edit'),[markdownMode,setMarkdownMode]=useState<'rich'|'source'>('rich'),[error,setError]=useState(''),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[readingAll,setReadingAll]=useState(false),[uncertain,setUncertain]=useState(false),[reload,setReload]=useState(0),[discard,setDiscard]=useState(false),[,render]=useState(0);
 const callbacks=useRef({onDirtyChange,onBusyChange,onSaved});callbacks.current={onDirtyChange,onBusyChange,onSaved};
 const [actionsOpen,setActionsOpen]=useState(false),[editorToolbar,setEditorToolbar]=useState<HTMLDivElement|null>(null);
 const mounted=useRef(true),operation=useRef(false),loadEpoch=useRef(0);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  const generation=++loadEpoch.current;let cancelled=false;const access=getAccessSignal(),revoke=()=>{cancelled=true;setDraft(null);setLoading(false);setError('文件访问权限已变更，请重新连接后打开。');callbacks.current.onDirtyChange(false);};access.addEventListener('abort',revoke,{once:true});setDraft(null);setLoading(true);setError('');setUncertain(false);setDiscard(false);callbacks.current.onDirtyChange(false);if(access.aborted)revoke();
  void readPreviewText(doc,false,()=>cancelled).then(content=>{if(!cancelled){setDraft(new TextContentDraft(content));if(content.nextOffset!==undefined||(content.totalBytes??0)>MAX_TEXT_BYTES||new TextEncoder().encode(content.text).length>MAX_TEXT_BYTES)setMode('preview');}}).catch(reason=>{if(!cancelled)setError(errorText(reason));}).finally(()=>{if(!cancelled)setLoading(false);});
  return()=>{cancelled=true;if(loadEpoch.current===generation)loadEpoch.current++;access.removeEventListener('abort',revoke);};
 },[doc.id,doc.threadId,doc.revision,doc.textKind,reload]);
 useEffect(()=>{if(!draft?.dirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[draft?.dirty]);
 const draftBytes=draft?new TextEncoder().encode(draft.text).length:0,tooLargeToSave=original&&draftBytes>LIBRARY_TEXT_LIMIT;
 const save=async()=>{
  const access=getAccessSignal();if(!draft||operation.current||locked||access.aborted)return false;if(!draft.dirty)return true;
  if(tooLargeToSave)return false;
  let request;try{request=draft.request(crypto.randomUUID());}catch(reason){setError(errorText(reason));return false;}
  operation.current=true;setSaving(true);callbacks.current.onBusyChange(true);setError('');
  try{
   await localDraft.persist({kind:'text',text:request.text});
   const next=validateDocument(await saveTextDocument(`${documentBase(doc.threadId,doc.id)}/text`,request),doc.threadId,doc.id);
   if(next.revision!==doc.revision+1||next.textKind!==doc.textKind)throw Error('保存结果尚未确认，请核对同一次保存。');
   if(mounted.current&&!access.aborted){setUncertain(false);callbacks.current.onDirtyChange(false);callbacks.current.onSaved(next);void localDraft.clear().catch(()=>{});}
   return mounted.current&&!access.aborted;
  }catch(reason){if(mounted.current&&!access.aborted){setUncertain(documentMutationFailure(reason,uncertain)==='uncertain');setError(`${errorText(reason)} 修改仍保留。`);}return false;}
  finally{operation.current=false;if(mounted.current){setSaving(false);callbacks.current.onBusyChange(false);}}
 };
 const restoreDraft=(mode?:'update')=>{const saved=localDraft.recovery;if(!draft||saved?.payload.kind!=='text'||saved.document.revision!==doc.revision)return;draft.text=saved.payload.text;localDraft.adopt(mode);callbacks.current.onDirtyChange(draft.dirty);render(v=>v+1);if(mode!=='update')localDraft.schedule(()=>({kind:'text',text:draft.text}));};
 useUpdateDraft(doc,localDraft,!!draft&&!loading&&!locked&&!saving&&!readingAll&&!uncertain&&!discard,!!draft?.dirty,restoreDraft);
 useOfficeSave(save,onRegisterSave);
 const large=!!draft&&(draft.content.nextOffset!==undefined||(draft.content.totalBytes??0)>MAX_TEXT_BYTES||draftBytes>MAX_TEXT_BYTES);
 const edit=async()=>{
  if(!draft||operation.current)return;const access=getAccessSignal(),generation=loadEpoch.current;if(access.aborted)return;operation.current=true;setReadingAll(true);setError('');callbacks.current.onBusyChange(true);
  try{let content=draft.content;while(content.nextOffset!==undefined){const offset=content.nextOffset,chunk=await readTextPart(doc,false,offset);if(generation!==loadEpoch.current||access.aborted)return;content={...chunk,offset:0,text:content.text+chunk.text};}if(generation!==loadEpoch.current||access.aborted)return;if(content!==draft.content)setDraft(new TextContentDraft(content));setMarkdownMode('source');setMode('edit');}
  catch(reason){if(mounted.current&&!access.aborted)setError(errorText(reason));}
  finally{operation.current=false;if(mounted.current){setReadingAll(false);callbacks.current.onBusyChange(false);}}
 };
 return <MarkdownFigureScope.Provider value={`${documentReadBase(doc,false)}/markdown-image?revision=${doc.revision}`}><section className="text-file-editor" aria-label={uiText('文本文件预览与编辑')}>
  <nav aria-label={uiText('文本查看方式')}>{markdown?<><button aria-pressed={large?mode==='preview':markdownMode==='rich'} disabled={!draft||readingAll} onClick={()=>{if(large)setMode('preview');setMarkdownMode('rich');}}>{uiText('正文')}</button><button aria-pressed={large?mode==='edit':markdownMode==='source'} disabled={!draft||readingAll} onClick={()=>{if(large)void edit();else setMarkdownMode('source');}}>{uiText('源码')}</button></>:<><button aria-pressed={mode==='preview'} onClick={()=>setMode('preview')}>{html?uiText('网页'):uiText('预览')}</button><button aria-pressed={mode==='edit'} disabled={!draft||readingAll} onClick={()=>void edit()}>{html?uiText('源码'):uiText('编辑文本')}</button></>}
   <div className="text-file-toolbar-actions" data-tool-window-local-dialog={actionsOpen||undefined} onKeyDown={event=>{if(event.key==='Escape'&&actionsOpen)setActionsOpen(false);}}>
    {draft?.dirty&&<button type="button" className="primary" disabled={locked||saving||readingAll||tooLargeToSave} onClick={()=>void save()}>{saving?uiText('正在保存…'):uncertain?uiText('核对同一次保存'):original?uiText('保存到原件'):uiText('保存新版本')}</button>}
    <button type="button" aria-expanded={actionsOpen} onClick={()=>setActionsOpen(value=>!value)}>{uiText('文件操作')}</button>
   </div>
  </nav>
  <div className="text-file-menu" hidden={!actionsOpen} data-tool-window-local-dialog onKeyDown={event=>{if(event.key==='Escape')setActionsOpen(false);}}>
   <div ref={setEditorToolbar} className="text-file-menu-row" aria-label={uiText('文本编辑工具')}/>
   {draft&&<div className="text-file-menu-row"><small>{draft.dirty?uiText('未保存修改'):uiText('{0} · 已保存', draft.content.encoding)}</small>
    {draft.dirty&&<><button type="button" disabled={locked||saving||uncertain} onClick={()=>{setActionsOpen(false);setDiscard(true);}}>{uiText('放弃修改')}</button><button type="button" onClick={()=>downloadTextDraft(doc.name,draft.text)}>{uiText('下载草稿')}</button></>}
   </div>}
   <DocumentLocation doc={doc}/>
   {fileActions}
  </div>
  <DocumentDraftStatus {...localDraft} revision={doc.revision} onDismiss={()=>void localDraft.dismiss()} onRestore={restoreDraft}/>
  {tooLargeToSave&&<p role="status" className="text-file-error">{uiText('文本超过 128 KiB，无法保存到原件。可减少内容或下载草稿。')}</p>}
  {loading&&<p role="status">{uiText('正在读取文本…')}</p>}{readingAll&&<p role="status">{uiText('正在读取其余内容，完成后可编辑全文…')}</p>}{error&&<p className="text-file-error" role="alert">{uiText(error)}{!draft&&!loading&&<button onClick={()=>setReload(value=>value+1)}>{uiText('重试')}</button>}{draft?.dirty&&!actionsOpen&&<button type="button" onClick={()=>downloadTextDraft(doc.name,draft.text)}>{uiText('下载草稿')}</button>}</p>}
  {draft&&<><div className="text-file-content">{html&&mode==='preview'?<HtmlFilePreview html={draft.text}/>:large&&mode==='preview'?(draft.content.nextOffset!==undefined?<Suspense fallback={<p role="status">{uiText('正在打开正文…')}</p>}><LargeTextReader doc={doc} preview={false} controls={false}/></Suspense>:markdown?<MarkdownFileReader controls={false} name={doc.name} text={draft.text} hasMore={false} readingMore={false} onLoadMore={()=>{}}/>:<TextFilePreview text={draft.text} markdown={false}/>):!markdown&&mode==='preview'?<TextFilePreview text={draft.text} markdown={false}/>:<Suspense fallback={<p role="status">{uiText('正在加载编辑器…')}</p>}><ScriptTextEditor name={doc.name} text={draft.text} readOnly={locked||saving||uncertain} markdownMode={markdown?(large?'source':markdownMode):undefined} toolbar={editorToolbar} onToggleSearch={()=>setActionsOpen(false)} onSave={()=>void save()} onChange={text=>{draft.text=text;callbacks.current.onDirtyChange(draft.dirty);setError('');localDraft.schedule(()=>({kind:'text',text}));render(value=>value+1);}}/></Suspense>}</div>
  {discard&&<div className="text-file-discard" role="alert"><span>{uiText('放弃未保存的文本修改？')}</span><button onClick={()=>setDiscard(false)}>{uiText('继续编辑')}</button><button onClick={()=>{draft.text=draft.content.text;void localDraft.clear().catch(()=>{});callbacks.current.onDirtyChange(false);setDiscard(false);setError('');render(value=>value+1);}}>{uiText('确认放弃')}</button></div>}
  </>}
 </section></MarkdownFigureScope.Provider>;
}
