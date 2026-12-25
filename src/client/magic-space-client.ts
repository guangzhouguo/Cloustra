import { computerBasePath } from './computer-scope';
import { isHtmlFile,type UwDocument } from '../shared/uw-documents';
import { validateDocument,type UwDocumentSource } from './uw-document-client';
import { apiPost } from './api';
import { documentBase } from './uw-document-client';
import {remoteFileUrl} from '../shared/remote-file-links';

export const MAGIC_SPACE_ADD='butler-magic-space-add';
export const MAGIC_SPACE_OPEN='butler-magic-space-open';
export const MAGIC_SPACE_CHANGED='butler-magic-space-changed';
export const MAGIC_SPACE_DRAG_TYPE='application/x-butler-magic-space';
export interface MagicSpaceTransfer {computer?:string;threadId:string;source:Exclude<UwDocumentSource,null>;open?:boolean;edit?:boolean}

export function addToMagicSpace(threadId:string,source:Exclude<UwDocumentSource,null>,options:{open?:boolean;edit?:boolean}={}) {
  window.dispatchEvent(new CustomEvent(MAGIC_SPACE_ADD,{detail:{computer:computerBasePath(),threadId,source,...options}}));
}
export function openMagicSpace(threadId:string) {window.dispatchEvent(new CustomEvent(MAGIC_SPACE_OPEN,{detail:{threadId}}));}
/** A drag is scoped to its originating conversation, including on shared desktop windows. */
export function readMagicSpaceTransfer(raw:string,threadId:string,remotePreview=false):MagicSpaceTransfer|null {
  try {
    const value:unknown=JSON.parse(raw);if(!value||typeof value!=='object')return null;
    const item=value as MagicSpaceTransfer;if((item.computer??'')!==computerBasePath()||item.threadId!==threadId||!item.source||typeof item.source!=='object')return null;
    const entries=Object.entries(item.source);if(entries.length!==1)return null;
    const [kind,text]=entries[0];if(typeof text!=='string'||!text.trim()||text.length>8192||/[\u0000-\u001f]/u.test(text))return null;
    if(kind==='url'&&!text.startsWith('/api/')&&!(remotePreview&&remoteFileUrl(text)))return null;
    if(!['path','url','documentId'].includes(kind))return null;
    return {threadId,source:item.source,open:item.open!==false,edit:item.edit===true};
  }catch{return null;}
}
export function validateMagicSpace(value:unknown,threadId:string):UwDocument[] {
  const items=(value as {items?:unknown}|null)?.items;
  if(!Array.isArray(items))throw new Error('Magic Space 文件列表暂不可用。');
  const ids=new Set<string>();return items.map(item=>{const doc=validateDocument(item,threadId);if(ids.has(doc.id))throw new Error('文件列表重复，请刷新。');ids.add(doc.id);return doc;});
}
export async function changeMagicSpaceMembership(threadId:string,document:UwDocument,member:boolean,post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,15000)):Promise<UwDocument[]> {
  validateDocument(document,threadId);
  return validateMagicSpace(await post(`${documentBase(threadId,document.id)}/membership?pages=true`,{member}),threadId);
}
// The host orders cards before paging. Keep that position when an upload or
// repeated admission returns a newer descriptor for an already visible file.
export function mergeMagicSpaceAdmission(items:UwDocument[],doc:UwDocument):UwDocument[] {
  const key=doc.sourceKey??doc.id;
  const index=items.findIndex(item=>(item.sourceKey??item.id)===key);
  if(index<0)return [doc,...items];
  return [...items.slice(0,index),doc,...items.slice(index).filter(item=>item.id!==doc.id)];
}
export interface MagicSpaceGroup {key:string;latest:UwDocument;history:UwDocument[]}
export function groupMagicSpace(items:UwDocument[]):MagicSpaceGroup[] {
  const groups=new Map<string,UwDocument[]>();
  for(const item of items){const key=item.sourceKey||item.id;groups.set(key,[...(groups.get(key)??[]),item]);}
  return [...groups].map(([key,values])=>{
    const ordered=[...values].sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??''));
    const latestId=ordered.find(item=>item.latestSourceId)?.latestSourceId;
    const latest=ordered.find(item=>item.id===latestId)??ordered[0];
    return {key,latest,history:ordered.filter(item=>item.id!==latest.id)};
  });
}
export function magicDocumentKind(doc:UwDocument):string {return doc.notabilityFormat?'Notability':doc.textKind==='md'?'Markdown':doc.textKind==='txt'?(isHtmlFile(doc.name)?'HTML':'文本'):doc.originalKind==='doc'||doc.originalKind==='docx'?'Word':doc.originalKind==='ppt'||doc.originalKind==='pptx'?'PowerPoint':doc.originalKind==='xlsx'?'Excel':doc.kind==='pdf'?'PDF':doc.kind==='file'?'文件':'图片';}
export function magicLatestDocument(current:UwDocument,items:UwDocument[]):UwDocument|null {
  const same=items.find(item=>item.id===current.id&&item.threadId===current.threadId);
  const sourceKey=same?.sourceKey??current.sourceKey;
  const group=sourceKey?groupMagicSpace(items.filter(item=>item.threadId===current.threadId)).find(value=>value.key===sourceKey):null;
  const latest=group?.latest??same;
  return latest&&(latest.id!==current.id||latest.revision>current.revision)?latest:null;
}
