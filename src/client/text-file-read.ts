import {isHtmlFile,type UwDocument,type UwTextContent} from '../shared/uw-documents';
import {apiGet,getAccessSignal} from './api';
import {documentReadCache} from './document-read-cache';
import {validateTextContent} from './text-content-client';
import {documentReadBase} from './uw-document-client';

export async function readTextPart(doc:UwDocument,preview:boolean,offset:number){
 const path=`${documentReadBase(doc,preview)}/text?revision=${doc.revision}`;
 const url=offset?path+'&offset='+offset:path;
 const chunk=await documentReadCache.read(url,async()=>validateTextContent(await apiGet<UwTextContent>(url,getAccessSignal()),doc,offset));
 return validateTextContent(chunk,doc,offset);
}

export async function readPreviewText(doc:UwDocument,preview:boolean,cancelled:()=>boolean){
 let content=await readTextPart(doc,preview,0);
 // Other text viewers paginate on demand. An HTML script must never see a partial page.
 if(!isHtmlFile(doc.name)||content.nextOffset===undefined)return content;
 const parts=[content.text];
 while(content.nextOffset!==undefined){
  if(cancelled())throw new DOMException('Preview closed','AbortError');
  content=await readTextPart(doc,preview,content.nextOffset);
  parts.push(content.text);
 }
 return {...content,offset:0,text:parts.join('')};
}
