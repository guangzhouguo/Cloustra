import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {EditorState} from '@codemirror/state';
import {EditorView,lineNumbers} from '@codemirror/view';
import {defaultHighlightStyle,syntaxHighlighting} from '@codemirror/language';
import {python} from '@codemirror/lang-python';
import {javascript} from '@codemirror/lang-javascript';
import {SearchQuery,search,setSearchQuery,findNext,findPrevious} from '@codemirror/search';
import './code-file-viewer.css';

/** A view of authenticated text bytes: no execution, save or document mutations. */
export function CodeFileViewer({name,text,hasMore=false,readingMore=false,onLoadMore,highlight=true}:{name:string;text:string;hasMore?:boolean;readingMore?:boolean;onLoadMore?:()=>void;highlight?:boolean}){
 const callbacks=useRef({hasMore,readingMore,onLoadMore});callbacks.current={hasMore,readingMore,onLoadMore};const previous=useRef(text);
 const host=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null);
 const [searching,setSearching]=useState(false),[query,setQuery]=useState(''),[notice,setNotice]=useState('');
 const extension=name.split('.').at(-1)?.toLowerCase(),language=extension==='py'?'Python':/^[cm]?[jt]sx?$/.test(extension??'')?(extension?.includes('t')?'TypeScript':'JavaScript'):'源码';
 useEffect(()=>{
  if(!host.current)return;
  const grammar=!highlight?[]:extension==='py'?python():/^[cm]?[jt]sx?$/.test(extension??'')?javascript({typescript:extension?.includes('t'),jsx:extension?.endsWith('x')}):[];
  const current=new EditorView({parent:host.current,state:EditorState.create({doc:text,extensions:[
   EditorState.readOnly.of(true),EditorView.editable.of(false),EditorView.contentAttributes.of({tabindex:'0','aria-label':'脚本内容','aria-readonly':'true'}),
   lineNumbers(),syntaxHighlighting(defaultHighlightStyle),grammar,search(),
  ]})});view.current=current;previous.current=text;
  const scroll=()=>{const {hasMore,readingMore,onLoadMore}=callbacks.current,element=current.scrollDOM;if(hasMore&&!readingMore&&element.scrollTop>0&&element.scrollTop+element.clientHeight>=element.scrollHeight-200)onLoadMore?.();};current.scrollDOM.addEventListener('scroll',scroll,{passive:true});
  return()=>{view.current=null;current.scrollDOM.removeEventListener('scroll',scroll);current.destroy();};
 },[extension,highlight]);
 useEffect(()=>{const current=view.current;if(!current||text===previous.current)return;const append=text.startsWith(previous.current);current.dispatch({changes:append?{from:current.state.doc.length,insert:text.slice(previous.current.length)}:{from:0,to:current.state.doc.length,insert:text}});previous.current=text;},[text]);
 const find=(previous=false)=>{const current=view.current;if(!current||!query)return;current.dispatch({effects:setSearchQuery.of(new SearchQuery({search:query,literal:true}))});setNotice((previous?findPrevious:findNext)(current)?'':hasMore?'已加载部分未找到匹配，可继续读取后查找。':'未找到匹配内容');};
 const copy=async()=>{try{if(!navigator.clipboard?.writeText)throw Error();await navigator.clipboard.writeText(text);setNotice('已复制');}catch{setNotice('无法访问剪贴板，可长按或选择代码复制。');}};
 return <section className="code-file-viewer" aria-label={uiText('代码查看器')}>
  <nav aria-label={uiText('代码查看工具')}><small>{language}{uiText(' · 只读 · ')}{hasMore?uiText('已加载 '):''}{text.split('\n').length}{uiText(' 行')}</small><button type="button" aria-expanded={searching} onClick={()=>setSearching(value=>!value)}>{uiText('查找')}</button><button type="button" onClick={()=>void copy()}>{hasMore?uiText('复制已加载部分'):uiText('复制全文')}</button></nav>
  {hasMore?<div className="code-file-loading"><small>{uiText('文件按需读取')}</small><button type="button" disabled={readingMore} onClick={onLoadMore}>{readingMore?uiText('正在读取…'):uiText('继续读取')}</button></div>:<small className="code-file-notice">{uiText('已读取全部')}</small>}
  {searching&&<form className="code-file-search" onSubmit={event=>{event.preventDefault();find();}}><input aria-label={uiText('查找代码')} placeholder={uiText('查找')} value={query} onChange={event=>setQuery(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false}/><button type="button" onClick={()=>find(true)}>{uiText('上一个')}</button><button type="submit">{uiText('下一个')}</button></form>}
  {notice&&<small className="code-file-notice" role="status">{uiText(notice)}</small>}
  <div className="code-file-host" ref={host}/>
 </section>;
}
