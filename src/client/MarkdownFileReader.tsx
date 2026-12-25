import {uiText} from './language';
import {lazy,memo,Suspense,useMemo,useRef,useState} from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import {MarkdownFileContent} from './MarkdownFileContent';
import {markdownPreviewSections} from './markdown-preview-sections';
import './markdown-file-reader.css';

const CodeFileViewer=lazy(()=>import('./CodeFileViewer').then(module=>({default:module.CodeFileViewer})));
const Section=memo(function Section({text}:{text:string}){return <MarkdownFileContent text={text}/>;});
export function MarkdownFileReader({name,text,hasMore,readingMore,onLoadMore,controls=true}:{name:string;text:string;hasMore:boolean;readingMore:boolean;onLoadMore:()=>void;controls?:boolean}){
 const [mode,setMode]=useState<'rich'|'source'>('rich'),viewport=useRef<HTMLDivElement>(null);
 const sections=useMemo(()=>markdownPreviewSections(text),[text]);
 const virtual=useVirtualizer({count:sections.length,getScrollElement:()=>viewport.current,estimateSize:index=>sections[index].estimatedHeight,getItemKey:index=>sections[index].from,overscan:2});
 return <section className="markdown-file-reader" aria-label={uiText('Markdown 阅读器')}>
  {controls&&<nav aria-label={uiText('Markdown 查看方式')}><button type="button" aria-pressed={mode==='rich'} onClick={()=>setMode('rich')}>{uiText('正文')}</button><button type="button" aria-pressed={mode==='source'} onClick={()=>setMode('source')}>{uiText('源码')}</button><small>{uiText('Markdown · 只读')}{hasMore?uiText(' · 已加载部分'):''}</small></nav>}
  {mode==='source'?<Suspense fallback={<p role="status">{uiText('正在加载源码…')}</p>}><CodeFileViewer name={name} text={text} hasMore={hasMore} readingMore={readingMore} onLoadMore={onLoadMore} highlight={false}/></Suspense>:<>
   <div className="markdown-file-scroll" ref={viewport} role="region" aria-label={uiText('Markdown 正文')} tabIndex={0}>
    <div className="markdown-file-pages" style={{height:virtual.getTotalSize()}}>
     {virtual.getVirtualItems().map(item=><div className="markdown-file-section" key={item.key} data-index={item.index} ref={virtual.measureElement} style={{transform:`translateY(${item.start}px)`}}><Section text={sections[item.index].text}/></div>)}
    </div>
   </div>
   <div className="markdown-file-loading">{hasMore?<><small>{uiText('文件按需读取，后续内容将继续排版。')}</small><button type="button" disabled={readingMore} onClick={onLoadMore}>{readingMore?uiText('正在读取…'):uiText('继续读取')}</button></>:<small>{uiText('已读取全部')}</small>}</div>
  </>}
 </section>;
}
