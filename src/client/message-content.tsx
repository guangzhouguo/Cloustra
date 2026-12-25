import {uiText, useInterfaceLanguage} from './language';
import { createContext, memo, useContext, useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {createMessageMath,MessageMathContext} from './message-math-cache';
import type { SessionImage } from '../shared/types';
import { GeneratedArtwork, ImageMessageScope, SyncedImages, syncedImageUrl } from './SyncedImages';
import { normalizeMessageMath } from './normalize-message-math';
import 'katex/dist/katex.min.css';
import './message-content.css';
import { localArtifactReference, extractArtifactReferences, markdownImageDestinations, normalizeArtifactLinks } from '../shared/artifact-references';
import { UwDocumentScope } from './uw-document-client';
import {FileReferenceLink} from './FileReferenceLink';
import {looksLikeRemoteFile,pdfLinkedPage,remoteFileUrl} from '../shared/remote-file-links';
import { MessageDiagram } from './MessageDiagram';
import {FilePreviewCard} from './FilePreviewCard';
import {officePreviewLabel} from './file-preview-client';
import type {UwPdfPreview} from '../shared/uw';
import {splitMessageVisualizations} from '../shared/message-visualization';
import {MessageVisualization} from './MessageVisualization';

const emptyImages: SessionImage[] = [];
const MessageImages = createContext<SessionImage[]>(emptyImages);
const emptyFiles:UwPdfPreview[]=[];
const MessageFiles=createContext<ReadonlyMap<string,UwPdfPreview>>(new Map());
export const MessageWorkingDirectory=createContext('');
const MessageTable=createContext(false);
/** Metadata is optional; ambiguous names never change which source a card opens. */
function fileMetadata(text:string,files:UwPdfPreview[]):Map<string,UwPdfPreview>{
  const result=new Map<string,UwPdfPreview>();
  if(!files.length)return result;
  const references=extractArtifactReferences(text);
  for(const file of files){
    const paths=[...new Set(references.filter(ref=>ref.name===file.name).map(ref=>ref.path))];
    if(paths.length===1&&files.filter(other=>other.name===file.name).length===1)result.set(paths[0],file);
  }
  return result;
}

function recognizedImage(images: SessionImage[], source: string | undefined): SessionImage | undefined {
  if (!source||!images.length) return undefined;
  const path=messageArtifactPath(source);
  return images.find(image => {
    if (!image.sourceUrl) return false;
    if (image.sourceUrl === source) return true;
    if (path && path === messageArtifactPath(image.sourceUrl)) return true;
    try { return decodeURI(image.sourceUrl) === decodeURI(source); } catch { return false; }
  });
}

// Synced messages are untrusted. Local paths must not become requests to Butler's API.
function readableLink(value: string): string {
  if (!/^(https?:\/\/|mailto:)/i.test(value)) return '';
  try {
    const url = new URL(value);
    if (url.protocol === 'mailto:') return url.href;
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

/** A local file remains an explicit action, never an automatic browser fetch. */
export function messageArtifactPath(value: string | undefined): string | null {
  return value ? localArtifactReference(value)?.path ?? null : null;
}

const components: Components = {
  pre({ node, children }) {
    const code = node?.children[0];
    if (code?.type === 'element' && code.tagName === 'code'
      && Array.isArray(code.properties.className) && code.properties.className.includes('language-mermaid')) {
      return <MessageDiagram source={code.children.map(child => child.type === 'text' ? child.value : '').join('').replace(/\n$/, '')}/>;
    }
    return <pre>{children}</pre>;
  },
  span({ node: _node, className, children, ...props }) {
    const displayMath = className?.split(/\s+/).includes('katex-display');
    return <span {...props} className={className} {...(displayMath ? { tabIndex: 0, role: 'region', 'aria-label': '数学公式，可左右滚动' } : {})}>{children}</span>;
  },
  a({ href, children, title }) {
    const threadId=useContext(UwDocumentScope),files=useContext(MessageFiles),inTable=useContext(MessageTable),reference=href?localArtifactReference(href):undefined;
    if(reference){
      const {path,page}=reference;
      if(inTable||page)return <FileReferenceLink source={{path}} page={page}>{children}</FileReferenceLink>;
      if(reference.kind==='image'||/\.svg$/i.test(reference.name)){
        const suffix=reference.name.lastIndexOf('.');
        return <FileReferenceLink source={{path}} label={children===reference.name?uiText('阅读 {0}',reference.name):undefined}>{children===reference.name
          ? <span className="message-image-filename" title={uiText('图片 文件：{0}',reference.name)}><span>{reference.name.slice(0,suffix)}</span>{reference.name.slice(suffix)}</span>
          : children}</FileReferenceLink>;
      }
      const metadata=files.get(path);
      const item=metadata??{id:path,sourceItemId:'',name:reference.name,sourceLabel:'',pageCount:null,pages:[],...(reference.kind==='file'?{}:{kind:reference.kind})};
      const kindLabel=reference.kind==='file'?officePreviewLabel(reference.name)??(/\.(note|ntb)$/i.test(reference.name)?'Notability':'file'):undefined;
      return <FilePreviewCard inline item={item} threadId={threadId??undefined} source={{path}} kindLabel={kindLabel}/>;
    }
    const remote=href&&remoteFileUrl(href);
    if(remote&&href&&threadId&&looksLikeRemoteFile(href)){
      return <FileReferenceLink source={{url:remote}} page={pdfLinkedPage(href)}>{children}</FileReferenceLink>;
    }
    return href
      ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
      : <span title={title}>{children}</span>;
  },
  img({ src, alt }) {
    const images = useContext(MessageImages);
    const threadId=useContext(UwDocumentScope);
    const image = recognizedImage(images, typeof src === 'string' ? src : undefined);
    if (image) return <SyncedImages images={[image]} inline/>;
    const path=messageArtifactPath(typeof src === 'string' ? src : undefined);
    if(path)return <FileReferenceLink source={{path}}>{alt || uiText('查看原图')}</FileReferenceLink>;
    const remote=typeof src==='string'&&remoteFileUrl(src);
    if(remote&&threadId)return <FileReferenceLink source={{url:remote}}>{alt || uiText('查看原图')}</FileReferenceLink>;
    // Even a lazy image can contact a remote server when history scrolls into view.
    const href = typeof src === 'string' ? readableLink(src) : '';
    const label = uiText('图片：{0}',alt || uiText('查看原图'));
    return href
      ? <a className="message-image-link" href={href} target="_blank" rel="noopener noreferrer">{label}<span aria-hidden="true"> ↗</span></a>
      : <span className="message-image-link">{label}</span>;
  },
  table({ children }) {
    return <MessageTable.Provider value={true}><div className="message-table-scroll" tabIndex={0} role="region" aria-label={uiText('消息表格')}><table>{children}</table></div></MessageTable.Provider>;
  },
};

export const MessageContent = memo(function MessageContent({ text, images = emptyImages, filePreviews=emptyFiles }: { text: string; images?: SessionImage[]; filePreviews?:UwPdfPreview[] }) {
  useInterfaceLanguage();
  const directory=useContext(MessageWorkingDirectory);
  const origin=useContext(ImageMessageScope);
  const linked=useMemo(()=>{
    if(!images.some(image=>image.sourceUrl&&image.thumbnail)||!text.includes(']('))return [];
    const photos:SessionImage[]=[];
    for(const href of markdownImageDestinations(text,true).values()){
      const image=recognizedImage(images,href);
      if(image?.thumbnail&&!image.unavailable&&syncedImageUrl(image.url))photos.push(image);
    }
    return photos;
  },[images,text]);
  const files=useMemo(()=>fileMetadata(text,filePreviews),[text,filePreviews]);
  const parts=useMemo(()=>splitMessageVisualizations(text),[text]);
  const sharedMath=useContext(MessageMathContext);
  const math=useMemo(()=>sharedMath??createMessageMath(),[sharedMath]);
  return <MessageFiles.Provider value={files}><MessageImages.Provider value={images}><div className="message-text markdown-body">{parts.map((part,index)=>part.kind==='visualization'?<MessageVisualization key={index+':'+part.path} path={part.path}/>:<Markdown key={index} remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[math]} components={components} urlTransform={(value, key, node) => {
    // File references become explicit preview actions; only separately verified
    // session images may load automatically while rendering history.
    const image=key==='src'&&node.tagName==='img';
    if(image&&recognizedImage(images,value))return value;
    const path=(key==='href'||image)&&messageArtifactPath(value);
    if(!path)return readableLink(value);
    // An explicit link to the working directory or an ancestor is descriptive.
    // Never probe the host or guess from the absence of a filename extension.
    return path===directory||directory.startsWith(path+'/')?'':value;
  }} skipHtml>{normalizeMessageMath(normalizeArtifactLinks(part.text))}</Markdown>)}<SyncedImages images={images.filter(image => !image.sourceUrl)}/>
    {linked.length>0&&<GeneratedArtwork items={[{id:origin?.id??'',turnId:origin?.turnId,images:linked}]}/>}
  </div></MessageImages.Provider></MessageFiles.Provider>;
});
