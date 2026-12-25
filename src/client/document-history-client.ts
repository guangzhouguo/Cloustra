import type {UwDocument} from '../shared/uw-documents';
import {DOCUMENT_HISTORY_LIMIT,MAX_DOCUMENT_REVISION,type UwDocumentHistory} from '../shared/document-history';
import {apiGet,apiPost} from './api';
import {documentBase,validateDocument} from './uw-document-client';
import {rememberDocument} from './document-reads';
import {documentReadCache} from './document-read-cache';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validateDocumentHistory(value:unknown):UwDocumentHistory {
 const h=value as UwDocumentHistory;
 if(!h||h.limit!==DOCUMENT_HISTORY_LIMIT||!Array.isArray(h.versions)||!h.versions.length||h.versions.length>5||h.currentVersionId!==h.versions[0]?.versionId)throw Error('文件版本历史暂不可用。');
 const ids=new Set<string>(),sequences=new Set<number>();
 for(const [index,v] of h.versions.entries()){
  if(!v||!uuid.test(v.versionId)||!uuid.test(v.documentId)||!Number.isSafeInteger(v.sequence)||v.sequence<0||v.sequence>MAX_DOCUMENT_REVISION||!Number.isSafeInteger(v.revision)||v.revision<0||v.revision>MAX_DOCUMENT_REVISION||ids.has(v.versionId)||sequences.has(v.sequence)||index>0&&v.sequence>=h.versions[index-1].sequence||!['original','manual','codex','external','restore'].includes(v.cause)||!Number.isFinite(Date.parse(v.createdAt))||typeof v.name!=='string'||!['image','pdf','file'].includes(v.kind)||!Number.isSafeInteger(v.pageCount)||v.pageCount<(v.kind==='file'?0:1))throw Error('文件版本历史暂不可用。');
  ids.add(v.versionId);sequences.add(v.sequence);
 }
 return h;
}
export async function readDocumentHistory(doc:UwDocument){return validateDocumentHistory(await apiGet(`${documentBase(doc.threadId,doc.id)}/history`));}
export async function initializeDocumentHistory(doc:UwDocument):Promise<UwDocument>{
 if(!doc.historyCapability||doc.historyVersionId)return doc;
 const h=await readDocumentHistory(doc);return validateDocument(await apiGet<UwDocument>(`${documentBase(doc.threadId,doc.id)}/history/${h.currentVersionId}`),doc.threadId);
}
export async function readHistoryVersion(doc:UwDocument,versionId:string):Promise<UwDocument>{
 if(!uuid.test(versionId))throw Error('版本标识无效。');
 const value=validateDocument(await apiGet<UwDocument>(`${documentBase(doc.threadId,doc.id)}/history/${versionId}`),doc.threadId);
 if(value.historyVersionId!==versionId)throw Error('版本内容与请求不匹配。');return value;
}
export async function acceptHistoryMutation(doc:UwDocument):Promise<UwDocument>{
 // Mutable heads/listings are replaced; immutable background pixels keep their cache keys.
 await documentReadCache.invalidate([documentBase(doc.threadId),documentBase(doc.threadId,doc.id)]);
 rememberDocument(doc);if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('butler-document-history-changed',{detail:{threadId:doc.threadId,document:doc}}));return doc;
}
export async function restoreDocumentVersion(doc:UwDocument,history:UwDocumentHistory,targetVersionId:string,requestId:string):Promise<UwDocument>{
 if(!history.versions.some(v=>v.versionId===targetVersionId))throw Error('此版本已淘汰');
 const value=validateDocument(await apiPost<UwDocument>(`${documentBase(doc.threadId,doc.id)}/history/restore`,{requestId,expectedVersionId:history.currentVersionId,targetVersionId,writeSource:doc.historyCapability?.writeSource===true}),doc.threadId);
 return acceptHistoryMutation(value);
}
