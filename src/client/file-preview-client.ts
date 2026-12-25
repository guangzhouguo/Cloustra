import {documentSnapshotLink,textPreviewKind,type UwDocument} from '../shared/uw-documents';
import {ApiResponseError,apiGet,apiPost,captureAccessCheck,getAccessSignal} from './api';
import {computerBasePath} from './computer-scope';
import {documentBase,documentReadBase,validateDocument} from './uw-document-client';
import {documentReadCache} from './document-read-cache';
import {remoteFileUrl} from '../shared/remote-file-links';

export type FilePreviewSource={path:string}|{url:string};
export function officePreviewLabel(name:string):string|undefined {
  if(/\.pptx?$/i.test(name))return 'PowerPoint';
  if(/\.docx?$/i.test(name))return 'Word';
  if(/\.xlsx$/i.test(name))return 'Excel';
}
interface PreviewSnapshot {document:UwDocument;inSpace:boolean;retainedId:string|null;redirect:boolean;savedCopyId?:string;sourceMissing?:boolean}
const previewKey=(threadId:string,source:FilePreviewSource)=>`file-preview:${JSON.stringify([threadId,'path' in source?'path':'url','path' in source?source.path:source.url])}`;
export function captureFilePreviewCheck(threadId:string,source:FilePreviewSource):()=>void {
  const access=captureAccessCheck(),cache=documentReadCache.captureReadCheck(previewKey(threadId,source));
  return()=>{access();cache();};
}
/** This alias is a read-only snapshot, never proof of current membership/access. */
export async function cachedFilePreview(threadId:string,source:FilePreviewSource):Promise<UwDocument|undefined> {
  const check=captureAccessCheck(getAccessSignal()),saved=await documentReadCache.read<PreviewSnapshot>(previewKey(threadId,source));check();
  return saved&&!saved.redirect?validateDocument(saved.document,threadId):undefined;
}
export function forgetFilePreview(threadId:string,source:FilePreviewSource):Promise<void>{return documentReadCache.invalidate([previewKey(threadId,source)]);}
export function revalidateFilePreview(threadId:string,source:FilePreviewSource):Promise<PreviewSnapshot> {
  const check=captureAccessCheck(getAccessSignal());
  return documentReadCache.refresh(previewKey(threadId,source),async()=>{
    check();
    // Room file management already created a scoped, read-only snapshot.
    // Read its descriptor directly. Never send its URL as a new source to resolve.
    if('url' in source){
      const id=/\/previews\/([0-9a-f-]{36})\/download\?revision=0$/i.exec(source.url)?.[1];
      const base=documentBase(threadId)+'/previews/'+id;
      if(id&&source.url===base+'/download?revision=0'){
        const value=await apiGet<UwDocument>(base);check();
        return {document:validateDocument(value,threadId,id),inSpace:false,retainedId:null,redirect:false};
      }
    }
    let received: 'current' | 'separate' | null = null;
    if ('path' in source && /[\\/]\.results[\\/].+[\\/]result\.[a-z0-9]{1,16}$/i.test(source.path)) {
      // An opened result may predate the file watcher. Its adoption uses the authorized write route.
      try {
        const reply=await apiPost<{received:'current'|'separate'|null}>(`${documentBase(threadId)}/open`,{resultPath:source.path});
        received=reply.received;
      } catch (error) {
        if (!(error instanceof ApiResponseError) || error.status!==403) throw error;
      }
      check();
    }
    const {document:existing,retainedDocument,separateSource}=await resolveFilePreviewSource(threadId,source);check();
    const snapshot='url' in source?documentSnapshotLink(source.url):null,remote='url' in source?remoteFileUrl(source.url):null;
    const saved=existing??retainedDocument;
    if('path' in source&&(separateSource||received==='separate')&&saved){
      let value:UwDocument,sourceMissing=false;
      try{value=await apiPost<UwDocument>(`${documentBase(threadId)}/preview`,source);}
      catch(error){
        if(!(error instanceof ApiResponseError)||error.status!==404)throw error;
        check();
        value=await apiPost<UwDocument>(`${documentBase(threadId)}/preview`,{url:saved.downloadUrl});
        sourceMissing=true;
      }
      check();
      return {document:validateDocument(value,threadId),inSpace:!!existing,retainedId:retainedDocument?.id??null,redirect:false,savedCopyId:saved.id,sourceMissing};
    }
    if(existing&&!snapshot&&!(existing.kind==='file'&&!existing.textKind&&textPreviewKind(existing.name)))return {document:existing,inSpace:true,retainedId:null,redirect:true};
    const previewSource=saved&&!snapshot?{url:`${documentReadBase(saved)}/download?revision=${saved.revision}`}:source;
    const value=await apiPost<UwDocument>(`${documentBase(threadId)}/preview`,previewSource,remote?120000:undefined);check();
    return {document:validateDocument(value,threadId),inSpace:!!existing,retainedId:retainedDocument?.id??null,redirect:false};
  });
}
export const FILE_PREVIEW_OPEN='butler-file-preview-open';
export function openFilePreview(threadId:string,source:FilePreviewSource,page?:number) {
  window.dispatchEvent(new CustomEvent(FILE_PREVIEW_OPEN,{detail:{computer:computerBasePath(),threadId,source,page}}));
}
/** A failed lookup is not evidence that the file is absent from this space. */
export async function resolveMagicSpaceDocument(threadId:string,source:FilePreviewSource):Promise<UwDocument|null> {
  return (await resolveFilePreviewSource(threadId,source)).document;
}
export async function resolveFilePreviewSource(threadId:string,source:FilePreviewSource):Promise<{document:UwDocument|null;retainedDocument:UwDocument|null;separateSource:boolean}> {
  type ResolvedDocument=UwDocument & {separateSource?:true};
  const result=await apiPost<{document:ResolvedDocument|null;retainedDocument?:ResolvedDocument}>(`${documentBase(threadId)}/resolve`,source,15000);
  return {separateSource:(result?.document??result?.retainedDocument)?.separateSource===true,document:result?.document===null?null:validateDocument(result?.document,threadId),retainedDocument:result?.retainedDocument===undefined?null:validateDocument(result.retainedDocument,threadId)};
}
