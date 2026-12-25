import type {UwDocument,UwDocumentPage,UwDocumentPageSize,UwOfficeContent} from '../shared/uw-documents';
import {apiGet,apiFile,ApiTransportError,ApiResponseError,captureAccessCheck} from './api';
import {documentReadCache} from './document-read-cache';
import {documentBase,documentReadBase,documentReadRevision,validateDocument,validateDocumentPage,validateDocumentPageSizes} from './uw-document-client';
import {validateOfficeContent} from './office-content-client';

export const documentVersionPath=(doc:UwDocument)=>`${documentBase(doc.threadId,doc.id)}?revision=${doc.revision}`;
export function rememberDocument(doc:UwDocument):void {
  if(doc.documentFormat==='ink-v1'&&!doc.ink)return; // Source/list metadata must not replace an editable snapshot.
  void documentReadCache.remember(documentVersionPath(doc),doc).catch(()=>{});
  void documentReadCache.remember(documentBase(doc.threadId,doc.id),doc).catch(()=>{});
}
export async function cachedDocument(threadId:string,id:string):Promise<UwDocument|undefined> {
  const collection=await documentReadCache.read<UwDocument[]>(documentBase(threadId));
  const entry=collection?.find(item=>item.id===id);
  const head=await documentReadCache.read<UwDocument>(documentBase(threadId,id));
  const doc=head&&(!entry||head.revision>=entry.revision)?head:entry?await documentReadCache.read<UwDocument>(documentVersionPath(entry)):undefined;
  if(doc?.documentFormat==='ink-v1'&&!doc.ink)return undefined;
  return doc&&!doc.historyCapability?validateDocument(doc,threadId,id):undefined;
}
export async function readDocumentVersion(doc:UwDocument):Promise<UwDocument> {
  const path=documentVersionPath(doc);
  if(doc.historyCapability&&doc.historyVersionId){const value=validateDocument(await apiGet<UwDocument>(`${documentBase(doc.threadId,doc.id)}/history/${doc.historyVersionId}`),doc.threadId,doc.id);await documentReadCache.remember(path,value);return value;}
  const value=await documentReadCache.read(path,async()=>validateDocument(await apiGet<UwDocument>(path),doc.threadId,doc.id));
  if(doc.documentFormat==='ink-v1'&&!value.ink){
    const fresh=validateDocument(await apiGet<UwDocument>(path),doc.threadId,doc.id);
    await documentReadCache.remember(path,fresh);return fresh;
  }
  return value;
}
export async function readDocumentSizes(doc:UwDocument,preview=false,background=false):Promise<UwDocumentPageSize[]> {
  const path=`${documentReadBase(doc,preview)}/${background?'background/':''}page-sizes?revision=${documentReadRevision(doc,background)}`;
  const load=async()=>validateDocumentPageSizes(await apiGet(path),doc);
  if(doc.kind!=='image')return documentReadCache.read(path,load);
  const key=path+'#image-size-v2',check=captureAccessCheck();
  const saved=await documentReadCache.read<UwDocumentPageSize[]>(key)??await documentReadCache.read<UwDocumentPageSize[]>(path);
  check();
  if(!saved)return documentReadCache.read(key,load);
  if(saved.every(page=>page.sourceBytes!==undefined))return saved;
  // A cached canvas can render immediately. Foreground previews also use the
  // source size to select their renderer when the host can supply it.
  if(background)return saved;
  try{return await documentReadCache.refresh(key,load);}
  catch(error){
    check();
    if(error instanceof ApiTransportError||error instanceof ApiResponseError&&error.code==='MAC_OFFLINE')return saved;
    throw error;
  }
}
export function documentPagePath(doc:UwDocument,page:number,preview=false,background=false){return `${documentReadBase(doc,preview)}/${background?'background/':''}pages/${page}?revision=${documentReadRevision(doc,background)}`;}
export function readDocumentPage(doc:UwDocument,page:number,preview=false,background=false,knownSize?:UwDocumentPageSize):Promise<UwDocumentPage> {
  const path=documentPagePath(doc,page,preview,background);
  return documentReadCache.read(path,async()=>{
    // Image backgrounds have no text blocks. The layout read has already
    // supplied their dimensions; another host round trip only delays pixels.
    if(doc.kind==='image'&&background){
      const legacyPath=`${documentReadBase(doc,preview)}/background/page-sizes?revision=${documentReadRevision(doc,true)}`;
      const size=knownSize??(await documentReadCache.read<UwDocumentPageSize[]>(legacyPath+'#image-size-v2')??await documentReadCache.read<UwDocumentPageSize[]>(legacyPath)??await readDocumentSizes(doc,preview,true)).find(value=>value.page===page);
      if(size)return validateDocumentPage({...size,blocks:[],imageUrl:path.replace('?', '/image?')},doc,page,preview,background);
    }
    return validateDocumentPage(await apiGet<UwDocumentPage>(path),doc,page,preview,background);
  });
}
export function readOfficeContent(doc:UwDocument):Promise<UwOfficeContent> {
  const path=`${documentBase(doc.threadId,doc.id)}/content?revision=${doc.revision}`;
  return documentReadCache.read(path,async()=>validateOfficeContent(await apiGet<UwOfficeContent>(path,undefined,25000),doc));
}

/** Immutable native versions share the scoped memory/IndexedDB cache with page previews. */
export function readOfficeFile(doc:UwDocument):Promise<Blob> {
  const path=`${documentBase(doc.threadId,doc.id)}/native/download?revision=${doc.revision}`;
  return documentReadCache.read(path,()=>apiFile(path));
}
