import {uiText} from './language';
import {MarkdownPreviewFigure} from './MarkdownFigure';
import {Children,memo,useContext,type ComponentProps} from 'react';
import Markdown,{defaultUrlTransform,type ExtraProps} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {normalizeMessageMath} from './normalize-message-math';
import 'katex/dist/katex.min.css';
import {scrollDocumentEquation} from './document-equation';
import {localArtifactReference} from '../shared/artifact-references';
import {looksLikeRemoteFile,pdfLinkedPage,remoteFileUrl} from '../shared/remote-file-links';
import {FileReferenceLink} from './FileReferenceLink';
import {UwDocumentScope} from './uw-document-client';
import './document-equation.css';

function FileMarkdownSpan({node,className,children,...props}:ComponentProps<'span'>&ExtraProps){
 if(className==='katex-html'){
  const tag=node?.children.findIndex(child=>child.type==='element'&&Array.isArray(child.properties.className)&&child.properties.className.includes('tag'))??-1;
  if(tag>=0){
   const parts=Children.toArray(children);
   return <span {...props} className="katex-html document-numbered-equation">
    <span className="document-equation-expression">{parts.filter((_,index)=>index!==tag)}</span>
    {parts[tag]}
   </span>;
  }
 }
 const display=className?.split(/\s+/).includes('katex-display');
 return <span {...props} className={className} onKeyDown={display?event=>scrollDocumentEquation(event.nativeEvent,event.currentTarget):undefined} {...(display?{tabIndex:0,role:'region','aria-label':'数学公式，可左右滚动'}:{})}>{children}</span>;
}

function MarkdownLink({href,children}:ComponentProps<'a'>){
 const threadId=useContext(UwDocumentScope),remote=href?remoteFileUrl(href):null;
 if(threadId&&href){
  const local=localArtifactReference(href);
  if(local)return <FileReferenceLink source={{path:local.path}} page={local.page}>{children}</FileReferenceLink>;
  if(remote&&looksLikeRemoteFile(href))return <FileReferenceLink source={{url:remote}} page={pdfLinkedPage(href)}>{children}</FileReferenceLink>;
 }
 return remote?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>;
}

export const MarkdownFileContent=memo(function MarkdownFileContent({text}:{text:string}){
 return <div className="markdown-body"><Markdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[[rehypeKatex,{trust:false,strict:'ignore',maxExpand:1000,maxSize:20}]]} skipHtml urlTransform={(url,key)=>key==='href'&&localArtifactReference(url)?url:defaultUrlTransform(url)} components={{img:({src,alt})=><MarkdownPreviewFigure src={typeof src==='string'?src:undefined} alt={alt}/>,span:FileMarkdownSpan,a:MarkdownLink}}>{normalizeMessageMath(text)||uiText('（空文件）')}</Markdown></div>;
});
