import {uiText} from './language';
import {MarkdownFigureScope} from './MarkdownFigure';
import {Component,lazy,Suspense,useEffect,useRef,useState,type ReactNode} from 'react';
import {isHtmlFile,MAX_TEXT_BYTES,textFileKind,type UwDocument,type UwTextContent} from '../shared/uw-documents';
import {errorText,getAccessSignal} from './api';
import {documentReadBase} from './uw-document-client';
import {TextFilePreview} from './TextFileEditor';
import {HtmlFilePreview} from './HtmlFilePreview';
import {readPreviewText,readTextPart} from './text-file-read';
import {MarkdownFileReader} from './MarkdownFileReader';

class CodeViewerBoundary extends Component<{children:ReactNode;text:string},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<div className="text-file-preview"><p role="status">{uiText('代码查看器暂不可用，已切换为纯文本。')}</p><pre>{this.props.text||uiText('（空文件）')}</pre></div>:this.props.children;}
}
const CodeFileViewer=lazy(()=>import('./CodeFileViewer').then(module=>({default:module.CodeFileViewer})));
export function TextFileReadOnlyPreview({doc,preview=true,controls=true}:{doc:UwDocument;preview?:boolean;controls?:boolean}){
 const html=isHtmlFile(doc.name),[source,setSource]=useState(false);
 const epoch=useRef(0),moreBusy=useRef(false);const [readingMore,setReadingMore]=useState(false);
 const [content,setContent]=useState<UwTextContent|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[retry,setRetry]=useState(0);
 useEffect(()=>{
  epoch.current++;moreBusy.current=false;setReadingMore(false);let cancelled=false;const access=getAccessSignal(),revoke=()=>{cancelled=true;setContent(null);setLoading(false);setError('文件访问权限已变更，请重新连接后打开。');};setContent(null);setError('');setLoading(true);access.addEventListener('abort',revoke,{once:true});if(access.aborted)revoke();
  setSource(false);
  void readPreviewText(doc,preview,()=>cancelled)
   .then(value=>{if(!cancelled)setContent(value);})
   .catch(cause=>{if(!cancelled)setError(errorText(cause));})
   .finally(()=>{if(!cancelled)setLoading(false);});
  return()=>{cancelled=true;epoch.current++;access.removeEventListener('abort',revoke);};
 },[doc.threadId,doc.id,doc.revision,doc.textKind,preview,retry]);
 const loadMore=async()=>{
  if(!content||content.nextOffset===undefined||moreBusy.current)return;const start=content.nextOffset,generation=epoch.current,access=getAccessSignal();if(access.aborted)return;moreBusy.current=true;setReadingMore(true);setError('');
  try{const chunk=await readTextPart(doc,preview,start);if(epoch.current===generation&&!access.aborted)setContent(current=>current?.nextOffset===start?{...chunk,text:current.text+chunk.text}:current);}
  catch(cause){if(epoch.current===generation&&!access.aborted)setError(errorText(cause));}
  finally{if(epoch.current===generation){moreBusy.current=false;setReadingMore(false);}}
 };
 const paged=!!content&&(content.nextOffset!==undefined||(content.totalBytes??new TextEncoder().encode(content.text).length)>MAX_TEXT_BYTES);
 return <MarkdownFigureScope.Provider value={`${documentReadBase(doc,preview)}/markdown-image?revision=${doc.revision}`}><section className="file-preview-text" aria-label={uiText('文本文件只读预览')}>
  {loading&&<p className="file-preview-state" role="status">{uiText('正在读取文本…')}</p>}
  {error&&!content&&<div className="file-preview-state" role="alert"><p>{uiText('文本预览未能打开：')}{uiText(error)}</p><button type="button" onClick={()=>setRetry(value=>value+1)}>{uiText('重试读取文本')}</button><p>{uiText('也可以下载原文件查看。')}</p></div>}
  {error&&content&&<p className="text-file-error" role="alert">{uiText('继续读取失败：')}{uiText(error)}{uiText('，已读取的内容保留。')}</p>}
  {html&&content&&<nav className="html-file-tabs" aria-label={uiText('HTML 查看方式')}>
   <button type="button" aria-pressed={!source} onClick={()=>setSource(false)}>{uiText('网页')}</button>
   <button type="button" aria-pressed={source} onClick={()=>setSource(true)}>{uiText('源码')}</button>
  </nav>}
  {content&&(html&&!source?<HtmlFilePreview html={content.text}/>:doc.textKind==='md'&&paged?<MarkdownFileReader controls={controls} key={`${doc.id}:${doc.revision}`} name={doc.name} text={content.text} hasMore={content.nextOffset!==undefined} readingMore={readingMore} onLoadMore={()=>void loadMore()}/>:textFileKind(doc.name)&&!paged?<TextFilePreview text={content.text} markdown={doc.textKind==='md'}/>:<CodeViewerBoundary key={`${doc.id}:${doc.revision}`} text={content.text}><Suspense fallback={<p role="status">{uiText('正在加载代码查看器…')}</p>}><CodeFileViewer name={doc.name} text={content.text} hasMore={content.nextOffset!==undefined} readingMore={readingMore} onLoadMore={()=>void loadMore()} highlight={(content.totalBytes??0)<=1024*1024}/></Suspense></CodeViewerBoundary>)}
 </section></MarkdownFigureScope.Provider>;
}
