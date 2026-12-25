import {uiText} from './language';
import {sessionFileTarget} from './session-file-target';
import {useContext,type ReactNode} from 'react';
import {computerBasePath} from './computer-scope';
import {openFilePreview,type FilePreviewSource} from './file-preview-client';
import {Icon} from './icons';
import {MAGIC_SPACE_DRAG_TYPE} from './magic-space-client';
import {UwDocumentScope} from './uw-document-client';
import './message-content.css';

export function FileReferenceLink({source,children,page,location,label}:{label?:string;source:FilePreviewSource;children:ReactNode;page?:number;location?:FilePreviewSource}){
 const threadId=useContext(UwDocumentScope);
 if(!threadId)return <span {...sessionFileTarget(threadId,location??source)} className="message-artifact-link">{children}</span>;
 return <button type="button" className="message-artifact-link" {...sessionFileTarget(threadId,location??source)} title={uiText('打开文件预览')} aria-label={label} draggable={'path' in source} onDragStart={event=>{
  event.dataTransfer.setData(MAGIC_SPACE_DRAG_TYPE,JSON.stringify({computer:computerBasePath(),threadId,source}));
  event.dataTransfer.effectAllowed='copy';
 }} onClick={()=>openFilePreview(threadId,source,page)}><Icon name="file" size={15}/>{children}<span aria-hidden="true"> ↗</span></button>;
}
