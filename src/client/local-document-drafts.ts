import features from '../shared/application-features.json';
import {computerStorageKey} from './computer-scope';
import type {UwDocument} from '../shared/uw-documents';
export type DraftPayload={kind:'word';bytes:Uint8Array}|{kind:'office';changes:unknown[]}|{kind:'text';text:string};
export type LocalDraft={key:string;scope:string;writer:string;document:Pick<UwDocument,'id'|'threadId'|'name'|'revision'|'originalKind'|'textKind'>;updatedAt:number;size:number;payload:DraftPayload};
const eventName='cloustra-local-drafts-changed',epochs=new Map<string,number>(),adopted=new Map<string,Set<string>>();
let tab:string|undefined,opening:Promise<IDBDatabase>|undefined;
export const draftScope=()=>computerStorageKey('document-drafts:v1');
// A fresh writer per page also isolates duplicated tabs (which copy sessionStorage).
function writer(){return tab??=crypto.randomUUID();}
const prefix=(doc:Pick<UwDocument,'threadId'|'id'>,scope=draftScope())=>`${scope}:${doc.threadId}:${doc.id}:`;
export const draftEpoch=(doc:Pick<UwDocument,'threadId'|'id'>)=>epochs.get(prefix(doc))??0;
function database(){if(!opening)opening=new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open('cloustra-document-drafts',1);request.onupgradeneeded=()=>request.result.createObjectStore('drafts',{keyPath:'key'});request.onsuccess=()=>resolve(request.result);request.onerror=()=>{opening=undefined;reject(Error('此浏览器无法保存本机草稿，请及时保存文件。'));};});return opening;}
async function readAll(){const db=await database();return new Promise<LocalDraft[]>((resolve,reject)=>{const request=db.transaction('drafts','readonly').objectStore('drafts').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
export async function listLocalDrafts(){const scope=draftScope();return (await readAll()).filter(d=>d.scope===scope).sort((a,b)=>b.updatedAt-a.updatedAt);}
export async function readLocalDraft(doc:Pick<UwDocument,'threadId'|'id'>){const values=(await listLocalDrafts()).filter(d=>d.key.startsWith(prefix(doc)));return values.find(d=>d.writer===writer())??values[0]??null;}
export async function currentWriterDraft(doc:UwDocument){
 const value=await readLocalDraft(doc);
 return value?.writer===writer()&&value.document.revision===doc.revision?value:null;
}
export async function storeLocalDraft(doc:UwDocument,payload:DraftPayload,epoch=draftEpoch(doc),scope=draftScope()){
 if(scope!==draftScope()||epoch!==draftEpoch(doc))return;
 const size=payload.kind==='word'?payload.bytes.byteLength:new TextEncoder().encode(JSON.stringify(payload)).length;if(size>features.drafts.maxSingleMiB*1024*1024)throw Error('草稿超过 50 MB，请保存文件或下载副本。');
 const key=prefix(doc,scope)+writer(),db=await database();
 if(scope!==draftScope()||epoch!==draftEpoch(doc))return;
 await new Promise<void>((resolve,reject)=>{
  const tx=db.transaction('drafts','readwrite'),entries=tx.objectStore('drafts'),read=entries.getAll();
  read.onsuccess=()=>{
   if(scope!==draftScope()||epoch!==draftEpoch(doc))return;
   const other=(read.result as LocalDraft[]).filter(d=>d.scope===scope&&d.key!==key);
   if(other.reduce((n,d)=>n+d.size,0)+size>features.drafts.maxTotalMiB*1024*1024||other.length>=features.drafts.maxRecords){reject(Error('本机草稿空间已满，请先保存或清理旧草稿。'));tx.abort();return;}
   entries.put({key,scope,writer:writer(),document:{id:doc.id,threadId:doc.threadId,name:doc.name,revision:doc.revision,originalKind:doc.originalKind,textKind:doc.textKind},updatedAt:Date.now(),size,payload} satisfies LocalDraft);
  };
  tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('本机草稿未保存，请重试或保存文件。'));
 });window.dispatchEvent(new Event(eventName));
}
export function adoptLocalDraft(doc:UwDocument,key:string){const p=prefix(doc),keys=adopted.get(p)??new Set();keys.add(key);adopted.set(p,keys);}
export async function discardLocalDraft(doc:Pick<UwDocument,'threadId'|'id'>,specificKey?:string){
 const p=prefix(doc);epochs.set(p,(epochs.get(p)??0)+1);const db=await database(),keys=specificKey?[specificKey]:[p+writer(),...(adopted.get(p)??[])];
 if(keys.some(k=>!k.startsWith(p)))throw Error('草稿不属于当前文件。');
 await new Promise<void>((resolve,reject)=>{const tx=db.transaction('drafts','readwrite');for(const key of keys)tx.objectStore('drafts').delete(key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});adopted.delete(p);window.dispatchEvent(new Event(eventName));
}
export function subscribeLocalDrafts(callback:()=>void){window.addEventListener(eventName,callback);return()=>window.removeEventListener(eventName,callback);}
export function downloadLocalDraft(draft:LocalDraft){const p=draft.payload,blob=new Blob([p.kind==='word'?new Uint8Array(p.bytes):p.kind==='text'?p.text:JSON.stringify(p,null,2)],{type:p.kind==='word'?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':p.kind==='text'?'text/plain;charset=utf-8':'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=p.kind==='word'||p.kind==='text'?draft.document.name.replace(/(\.[^.]+)$/,'-恢复草稿$1'):draft.document.name+'-恢复草稿.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
