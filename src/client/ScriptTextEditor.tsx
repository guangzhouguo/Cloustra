import {uiText} from './language';
import {MarkdownFigureScope} from './MarkdownFigure';
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Compartment,EditorState} from '@codemirror/state';
import {EditorView,keymap,lineNumbers,drawSelection} from '@codemirror/view';
import {defaultHighlightStyle,syntaxHighlighting,indentUnit} from '@codemirror/language';
import {python} from '@codemirror/lang-python';
import {javascript} from '@codemirror/lang-javascript';
import {history,historyKeymap,defaultKeymap,indentWithTab,undo,redo,indentMore,indentLess} from '@codemirror/commands';
import {SearchQuery,search,setSearchQuery,findNext,findPrevious,replaceAll} from '@codemirror/search';
import './script-text-editor.css';
import {markdownPresentation} from './markdown-editor';
import {useToolWindowEnvironment} from './tool-window-environment';

export interface ScriptTextEditorProps {name:string;text:string;readOnly:boolean;onChange:(text:string)=>void;onSave:()=>void;markdownMode?:'rich'|'source';toolbar?:HTMLElement|null;onToggleSearch?:()=>void}
/** A stable local editor. Site/file contents are data and are never evaluated. */
export function ScriptTextEditor(props:ScriptTextEditorProps){
 const figureBase=useContext(MarkdownFigureScope);
 const host=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null),callbacks=useRef(props);callbacks.current=props;
 const {document:ownerDocument}=useToolWindowEnvironment();
 const [editable]=useState(()=>new Compartment()),[markdown]=useState(()=>new Compartment()),[searching,setSearching]=useState(false),[query,setQuery]=useState(''),[replacement,setReplacement]=useState(''),[notice,setNotice]=useState('');
 const suffix=props.name.split('.').at(-1)?.toLowerCase(),extension=suffix==='markdown'?'md':suffix,language=extension==='py'?'Python':/^[cm]?[jt]sx?$/.test(extension??'')?(extension?.includes('t')?'TypeScript':'JavaScript'):extension==='md'?'Markdown':'文本';
 useEffect(()=>{
  if(!host.current)return;
  const grammar=extension==='py'?python():/^[cm]?[jt]sx?$/.test(extension??'')?javascript({typescript:extension?.includes('t'),jsx:extension?.endsWith('x')}):[];
  const current=new EditorView({parent:host.current,root:host.current.ownerDocument,state:EditorState.create({doc:callbacks.current.text,extensions:[
   lineNumbers(),history(),drawSelection(),syntaxHighlighting(defaultHighlightStyle),grammar,search(),indentUnit.of('    '),EditorState.tabSize.of(4),markdown.of(extension==='md'?markdownPresentation(callbacks.current.markdownMode??'source',figureBase):[]),
   EditorView.contentAttributes.of({'aria-label':'文件文本内容',spellcheck:'false',autocapitalize:'off',autocorrect:'off'}),
   editable.of([EditorState.readOnly.of(callbacks.current.readOnly),EditorView.editable.of(!callbacks.current.readOnly)]),
   keymap.of([{key:'Mod-s',run:()=>{callbacks.current.onSave();return true;}},...defaultKeymap,...historyKeymap,indentWithTab]),
   EditorView.updateListener.of(update=>{if(update.docChanged)callbacks.current.onChange(update.state.doc.toString());}),
  ]})});view.current=current;
  return()=>{view.current=null;current.destroy();};
 },[extension,editable,markdown]);
 useLayoutEffect(()=>{const current=view.current;if(current&&current.root!==ownerDocument){current.setRoot(ownerDocument);current.requestMeasure();}},[ownerDocument]);
 useEffect(()=>{const current=view.current;if(current&&current.state.doc.toString()!==props.text)current.dispatch({changes:{from:0,to:current.state.doc.length,insert:props.text}});},[props.text]);
 useEffect(()=>{view.current?.dispatch({effects:editable.reconfigure([EditorState.readOnly.of(props.readOnly),EditorView.editable.of(!props.readOnly)])});},[props.readOnly,editable]);
 useEffect(()=>{if(extension==='md')view.current?.dispatch({effects:markdown.reconfigure(markdownPresentation(props.markdownMode??'source',figureBase))});},[props.markdownMode,extension,markdown,figureBase]);
 const command=(run:(target:EditorView)=>boolean)=>{const current=view.current;if(current&&!props.readOnly){run(current);current.focus();}};
 const find=(back=false,replace=false)=>{const current=view.current;if(!current||!query)return;current.dispatch({effects:setSearchQuery.of(new SearchQuery({search:query,replace:replacement,literal:true}))});setNotice((replace?replaceAll(current):(back?findPrevious:findNext)(current))?'':'未找到匹配内容');};
 const tools=<><button type="button" disabled={props.readOnly} onClick={()=>command(undo)}>{uiText('撤销')}</button><button type="button" disabled={props.readOnly} onClick={()=>command(redo)}>{uiText('重做')}</button><button type="button" disabled={props.readOnly} onClick={()=>command(indentMore)}>{uiText('缩进')}</button><button type="button" disabled={props.readOnly} onClick={()=>command(indentLess)}>{uiText('减少缩进')}</button><button type="button" aria-expanded={searching} onClick={()=>{setSearching(value=>!value);props.onToggleSearch?.();}}>{uiText('查找替换')}</button></>;
 return <section className="script-text-editor" aria-label={extension==='md'?uiText('Markdown 编辑器'):uiText('脚本编辑器')}>
  {props.toolbar===undefined?<nav aria-label={extension==='md'?uiText('Markdown 编辑工具'):uiText('代码编辑工具')}><small>{language} · {props.text.split('\n').length}{uiText(' 行')}{props.readOnly?uiText(' · 只读'):''}</small>{tools}</nav>:props.toolbar&&createPortal(tools,props.toolbar)}
  {searching&&<form className="script-text-search" onSubmit={event=>{event.preventDefault();find();}}><input aria-label={uiText('查找文本')} value={query} onChange={event=>setQuery(event.target.value)} placeholder={uiText('查找')} autoCapitalize="off" autoCorrect="off" spellCheck={false}/><input aria-label={uiText('替换为')} value={replacement} onChange={event=>setReplacement(event.target.value)} placeholder={uiText('替换为')} autoCapitalize="off" autoCorrect="off" spellCheck={false}/><button type="button" onClick={()=>find(true)}>{uiText('上一个')}</button><button type="submit">{uiText('下一个')}</button><button type="button" disabled={props.readOnly||!query} onClick={()=>find(false,true)}>{uiText('全部替换')}</button></form>}
  {notice&&<small role="status">{uiText(notice)}</small>}<div ref={host} className="script-text-host"/>
 </section>;
}
