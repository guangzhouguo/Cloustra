import {uiText,useInterfaceLanguage} from './language';
import {sessionFileTarget} from './session-file-target';
import {RemoteDownload} from './RemoteDownload';
import {CachedImage} from './CachedImage';
import {createContext,useContext,useEffect,useRef,useState} from 'react';
import type {UwPdfPreview} from '../shared/uw';
import {computerBasePath} from './computer-scope';
import {MAGIC_SPACE_DRAG_TYPE} from './magic-space-client';
import {openFilePreview,type FilePreviewSource} from './file-preview-client';
import {Icon} from './icons';
import './uw.css';

export const DocumentThumbnailSync=createContext<{
  visibility:(card:Element,visible:boolean)=>void;
  error:string;
  retry:()=>void;
}|null>(null);

export function uwPdfUrl(value:string|undefined):string|null {
  return typeof value==='string'&&/^\/api\/uw\/pdf\/[A-Za-z0-9_-]+\/(?:original|page\/[1-9][0-9]*)$/.test(value)?value:null;
}
function Thumbnail({url,name}:{url:string|null;name:string}) {
  const [unavailable,setUnavailable]=useState(false);
  return <span className="uw-pdf-thumbnail">{url&&!unavailable?<CachedImage src={url} alt={uiText('{0} · PDF 第 1 页', name)} width={72} height={96} loading="lazy" decoding="async" onError={()=>setUnavailable(true)}/>:<Icon name="file" size={28}/>}</span>;
}
/** A session card is a different entrance to the same source, never an import action. */
export function FilePreviewCard({item,threadId,source,onOpen,inline=false,kindLabel}:{item:UwPdfPreview;threadId?:string;source?:FilePreviewSource;onOpen?:(item:UwPdfPreview)=>void;inline?:boolean;kindLabel?:string}) {
  const cardRef=useRef<HTMLElement|null>(null);
  const sync=useContext(DocumentThumbnailSync),visibility=sync?.visibility;
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    const card=cardRef.current;
    if(!card||!visibility||!inline||kindLabel||!card.closest('.message.assistant')){setVisible(false);return;}
    let mounted=true;
    const update=(show:boolean)=>{if(mounted){visibility(card,show);setVisible(show);}};
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{
      const last=entries.at(-1);
      if(last)update(last.isIntersecting);
    });
    if(observer)observer.observe(card);else update(true);
    return ()=>{mounted=false;observer?.disconnect();visibility(card,false);};
  },[visibility,inline,kindLabel]);
  const original=uwPdfUrl(item.originalUrl),thumbnail=uwPdfUrl(item.pages.find(page=>page.page===1)?.url);
  const english=useInterfaceLanguage()==='en';
  const kind=kindLabel==='file'?(english?'File':'文件'):
    kindLabel??(item.kind==='docx'?'Word':item.kind==='pptx'?'PowerPoint':item.kind==='xlsx'?'Excel':'PDF');
  const description=kindLabel==='file'?kind:kind+(english?' file':' 文件');
  const target=source??(original?{url:original}:null);
  const open=threadId&&target?()=>openFilePreview(threadId,target):original&&onOpen?()=>onOpen(item):null;
  const content=<><Thumbnail key={thumbnail??item.id} url={thumbnail} name={item.name}/><span className="uw-pdf-info"><strong title={item.name}>{item.name}</strong><small>{kind}{item.pageCount!==null?uiText(' · {0} 页', item.pageCount):''}</small>{(open||original)&&<span className="uw-pdf-read">{uiText('点击预览')}</span>}</span></>;
  const Container=inline?'span':'section';
  return <Container {...sessionFileTarget(threadId,target,cardRef)} className={`uw-pdf-card${inline?' message-file-preview':''}`} aria-label={description+(english?': ':'：')+item.name} draggable={!!threadId&&!!target} onDragStart={event=>{if(!threadId||!target)return;event.dataTransfer.setData(MAGIC_SPACE_DRAG_TYPE,JSON.stringify({computer:computerBasePath(),threadId,source:target}));event.dataTransfer.effectAllowed='copy';}}>
    {open?<button type="button" className="uw-pdf-open" title={uiText('打开文件预览')} onClick={open} aria-label={uiText('阅读 {0}', item.name)}>{content}</button>:original?<RemoteDownload className="uw-pdf-open" path={original} open aria-label={uiText('阅读 {0}', item.name)}>{content}</RemoteDownload>:<span className="uw-pdf-open">{content}</span>}
    {original&&<RemoteDownload className="uw-pdf-download" path={original} download={item.name} aria-label={uiText('下载原 {0}：{1}', kind, item.name)} title={uiText('下载原 {0}', kind)}><Icon name="arrow" size={16}/></RemoteDownload>}
    {visible&&inline&&!kindLabel&&!thumbnail&&sync?.error&&<span className="uw-pdf-error" title={uiText(sync.error)}>{uiText('缩略图暂不可用 ')}<button type="button" onClick={sync.retry}>{uiText('重试缩略图')}</button></span>}
    {item.error&&(inline?<span className="uw-pdf-error" title={uiText(item.error)}>{uiText('缩略图暂不可用，点击打开文件')}</span>:<details className="uw-pdf-error"><summary>{uiText('预览暂不可用')}</summary><p>{uiText(item.error)}</p></details>)}
  </Container>;
}
export function UwPdfCards({items,onOpen,threadId}:{items:UwPdfPreview[];onOpen?:(item:UwPdfPreview)=>void;threadId?:string}) {
  return <div className="uw-pdf-list">{items.map(item=><FilePreviewCard key={item.id} item={item} threadId={threadId} onOpen={onOpen}/>)}</div>;
}
