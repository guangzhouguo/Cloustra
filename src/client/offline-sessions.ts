import type {SessionDetail} from '../shared/types';
import {computerStorageKey} from './computer-scope';
import {READ_CACHE_LIMITS} from '../shared/cache-limits';

export const OFFLINE_SESSIONS_KEY='butler:offline-sessions:v1';
const QUICK_KEY='butler:offline-sessions:v2';
const DB_NAME='butler-read-history-v1';
const MAX_SESSIONS=READ_CACHE_LIMITS.historyEntries,MAX_BYTES=READ_CACHE_LIMITS.history;
type Reader=Pick<Storage,'getItem'>;
type Writer=Reader&Pick<Storage,'setItem'>;
interface Row {key:string;scope:string;at:number;bytes:number;detail:SessionDetail}
interface DirectoryEntry {key:string;scope:string;at:number;usedAt:number;bytes:number;header:SessionDetail}
function directoryEntry(row:Row):DirectoryEntry{
 const {items,...meta}=row.detail;
 return {key:row.key,scope:row.scope,at:row.at,usedAt:row.at,bytes:row.bytes,header:{...meta,items:[],coverage:'partial',coverageNote:'选择会话后读取此设备保留的历史。'}};
}
/** A failed durable write can leave a newer quick snapshot than the disk body. */
export function preferOfflineSnapshot(current:SessionDetail|undefined,incoming:SessionDetail):SessionDetail{
 if(!current)return incoming;
 const before=Date.parse(current.observedAt),after=Date.parse(incoming.observedAt);
 if(Number.isFinite(before)&&(!Number.isFinite(after)||before>after))return current;
 if((before===after||!Number.isFinite(before)&&!Number.isFinite(after))&&!incoming.items.length&&current.items.length)return current;
 return incoming;
}
const epochs=new Map<string,number>();
const deletedMemory=new Set<string>();
const deletionKey=(id:string)=>`${computerStorageKey(QUICK_KEY)}:session:${id}`;
export function isOfflineSessionDeleted(id:string,source:Reader|undefined=local()):boolean {const key=deletionKey(id);try{return deletedMemory.has(key)||!!source?.getItem(key);}catch{return deletedMemory.has(key);}}
function local():Storage|undefined{try{return typeof window==='undefined'?undefined:window.localStorage;}catch{return;}}
function tab():Storage|undefined{try{return typeof window==='undefined'?undefined:window.sessionStorage;}catch{return;}}
function valid(value:unknown):value is SessionDetail {
 const d=value as SessionDetail;return !!d&&d.session?.provider==='codex'&&typeof d.session.id==='string'&&Array.isArray(d.items)&&!!d.usage;
}
function revocationKey(){return computerStorageKey(`${QUICK_KEY}:revoked`);}
function revokedAt(source:Reader|undefined=local()):number{try{return Number(source?.getItem(revocationKey())??0)||0;}catch{return 0;}}
function read(source:Reader|undefined,key:string):SessionDetail[]{try{
 const value=JSON.parse(source?.getItem(key)??'[]'),revoked=revokedAt(source);
 const entries=Array.isArray(value)?(revoked?[]:value):value?.at>revoked?value.entries:[];
 return Array.isArray(entries)?entries.filter(valid).filter(d=>!isOfflineSessionDeleted(d.session.id,source)).slice(-MAX_SESSIONS):[];
}catch{return [];}}
export function readOfflineSessions(source:Reader|undefined=local()):Record<string,SessionDetail>{
 const recent=read(source,computerStorageKey(QUICK_KEY));
 const legacy=revokedAt(source)?[]:read(source,computerStorageKey(OFFLINE_SESSIONS_KEY));
 const oldTab=source===local()&&!revokedAt(source)?read(tab(),computerStorageKey(OFFLINE_SESSIONS_KEY)):[];
 return Object.fromEntries([...oldTab,...legacy,...recent].map(d=>[d.session.id,d]));
}
function open():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
 if(typeof indexedDB==='undefined'){reject(Error('History storage unavailable'));return;}
 const request=indexedDB.open(DB_NAME,4);
 request.onupgradeneeded=()=>{
  if(!request.result.objectStoreNames.contains('sessions')){const store=request.result.createObjectStore('sessions',{keyPath:'key'});store.createIndex('scope','scope');}
  if(!request.result.objectStoreNames.contains('revocations'))request.result.createObjectStore('revocations',{keyPath:'scope'});
  const store=request.transaction!.objectStore('sessions');if(!store.indexNames.contains('at'))store.createIndex('at','at');
  const directory=request.result.createObjectStore('directory',{keyPath:'key'});directory.createIndex('scope','scope');directory.createIndex('usedAt','usedAt');
  const cursor=store.openCursor();cursor.onsuccess=()=>{const item=cursor.result;if(item){if(valid(item.value.detail))directory.put(directoryEntry(item.value));item.continue();}};
 };
 request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);request.onblocked=()=>reject(Error('History storage busy'));
});}
function rows(db:IDBDatabase,scope:string,budget:number):Promise<{items:Row[];revoked:number;deleted:string[]}>{return new Promise((resolve,reject)=>{
 const tx=db.transaction(['sessions','revocations','directory'],'readonly'),request=tx.objectStore('directory').index('scope').getAll(scope),revocation=tx.objectStore('revocations').get(scope),deleted=tx.objectStore('revocations').getAll();
 const items:Row[]=[];let remaining=budget;
 request.onsuccess=()=>{for(const entry of (request.result as DirectoryEntry[]).sort((a,b)=>b.usedAt-a.usedAt)){
   const row:Row={key:entry.key,scope:entry.scope,at:entry.at,bytes:entry.bytes,detail:entry.header};items.push(row);
   if(entry.bytes<=remaining){remaining-=entry.bytes;const body=tx.objectStore('sessions').get(entry.key);body.onsuccess=()=>{if(valid(body.result?.detail))row.detail=body.result.detail;};}
 }};
 tx.oncomplete=()=>resolve({items,revoked:revocation.result?.at??0,deleted:deleted.result.map((entry:{scope:string})=>entry.scope).filter((key:string)=>key.startsWith(scope+':session:'))});tx.onabort=()=>reject(tx.error);
});}
export async function readOfflineSessionsPersistent():Promise<Record<string,SessionDetail>>{
 const startedAt=Date.now(),quick=readOfflineSessions(),scope=computerStorageKey(QUICK_KEY),epoch=epochs.get(scope)??0;
 let db:IDBDatabase|undefined;
 try{db=await open();const budget=Math.max(0,READ_CACHE_LIMITS.historyStartupBytes-JSON.stringify(quick).length*2),saved=await rows(db,scope,budget);if((epochs.get(scope)??0)!==epoch||saved.revoked>=startedAt)return {};
  for(const key of saved.deleted){deletedMemory.add(key);delete quick[key.slice((scope+':session:').length)];}
  for(const row of saved.items.sort((a,b)=>a.at-b.at))if(valid(row.detail)&&row.at>Math.max(saved.revoked,revokedAt())&&!isOfflineSessionDeleted(row.detail.session.id)){
    quick[row.detail.session.id]=preferOfflineSnapshot(quick[row.detail.session.id],row.detail);
  }
 }catch{/* The compact local snapshot remains readable if durable storage is denied. */}finally{db?.close();}
 return (epochs.get(scope)??0)===epoch&&revokedAt()<startedAt?quick:{};
}
/** The directory stays small; only the selected conversation needs its full body. */
export async function readOfflineSessionPersistent(id:string):Promise<SessionDetail|undefined>{
 const scope=computerStorageKey(QUICK_KEY),epoch=epochs.get(scope)??0,startedAt=Date.now();let db:IDBDatabase|undefined;
 try{
   db=await open();const saved=await new Promise<Row|undefined>((resolve,reject)=>{
     const tx=db!.transaction(['sessions','revocations','directory'],'readwrite'),store=tx.objectStore('sessions'),row=store.get(`${scope}:${id}`),revocation=tx.objectStore('revocations').get(scope),deleted=tx.objectStore('revocations').get(`${scope}:session:${id}`);let reads=0,value:Row|undefined,cause:unknown;
     const loaded=()=>{if(++reads!==3)return;const entry=row.result as Row|undefined;
       if(entry&&valid(entry.detail)&&entry.detail.session.id===id&&entry.at>Math.max(revocation.result?.at??0,revokedAt())&&!deleted.result&&(epochs.get(scope)??0)===epoch&&!isOfflineSessionDeleted(id)){
         value=entry;const directory=tx.objectStore('directory'),index=directory.get(entry.key);index.onsuccess=()=>{try{if(index.result)directory.put({...index.result,usedAt:startedAt});}catch(error){cause=error;tx.abort();}};
       }
     };
     row.onsuccess=revocation.onsuccess=deleted.onsuccess=()=>{try{loaded();}catch(error){cause=error;tx.abort();}};
     tx.oncomplete=()=>resolve(value);tx.onabort=()=>((cause??tx.error) as DOMException)?.name==='QuotaExceededError'?resolve(value):reject(cause??tx.error);
   });
   if(saved&&(epochs.get(scope)??0)===epoch&&saved.at>revokedAt()&&computerStorageKey(QUICK_KEY)===scope&&!isOfflineSessionDeleted(id))return saved.detail;
 }catch{/* Compact startup content remains available when storage is denied. */}finally{db?.close();}
}
/** Small synchronous startup copy; full loaded history lives in IndexedDB. */
function compact(detail:SessionDetail):SessionDetail{
 let copy={...detail,items:[...detail.items]};let trimmed=false;
 while(copy.items.length>1&&JSON.stringify(copy).length>180000){copy.items.shift();trimmed=true;}
 if(JSON.stringify(copy).length>180000){trimmed=true;copy={...copy,items:copy.items.map(item=>({id:item.id,role:item.role,kind:item.kind,timestamp:item.timestamp,text:item.text.slice(-100000),readWarning:'truncated' as const}))};}
 return trimmed?{...copy,coverage:'partial',coverageNote:'显示此浏览器保留的最近内容；完整缓存可用时自动恢复，更多内容待电脑上线。'}:copy;
}
export async function rememberOfflineSession(detail:SessionDetail,target:Writer|undefined=local()):Promise<void>{
 if(!valid(detail)||detail.session.stateSource==='cloud-directory'||isOfflineSessionDeleted(detail.session.id,target))return;
 const scope=computerStorageKey(QUICK_KEY),deletedKey=`${scope}:session:${detail.session.id}`,epoch=epochs.get(scope)??0,startedAt=Date.now();
 if(target)try{
  const saved=Object.values(readOfflineSessions(target)).filter(d=>d.session.id!==detail.session.id);saved.push(compact(detail));
  while(saved.length>MAX_SESSIONS||saved.length>1&&JSON.stringify(saved).length>1500000)saved.shift();
  // On low quota, shed oldest entries one at a time; never turn the newest
  // oversized conversation into an empty array as the old cache did.
  while(saved.length){try{target.setItem(scope,JSON.stringify({at:startedAt,entries:saved}));break;}catch{saved.shift();}}
 }catch{/* Private browsing can deny storage. The live view remains usable. */}
 let db:IDBDatabase|undefined;
 try{
  db=await open();if((epochs.get(scope)??0)!==epoch)return;
  const bytes=JSON.stringify(detail).length*2,safe=bytes>MAX_BYTES?compact(detail):detail;
  const row:Row={key:`${scope}:${detail.session.id}`,scope,at:startedAt,bytes:bytes>MAX_BYTES?JSON.stringify(safe).length*2:bytes,detail:safe};
  await new Promise<void>((resolve,reject)=>{
   const tx=db!.transaction(['sessions','revocations','directory'],'readwrite'),store=tx.objectStore('sessions'),directory=tx.objectStore('directory');
   const revoked=tx.objectStore('revocations').get(scope),deleted=tx.objectStore('revocations').get(deletedKey);let reads=0;
   revoked.onsuccess=deleted.onsuccess=()=>{
    if(++reads!==2)return;
    // This is shared with all tabs, unlike the fast in-memory epoch. A tab
    // suspended before logout cannot reinsert a pre-revocation snapshot.
    if((revoked.result?.at??-Infinity)>=startedAt||deleted.result||(epochs.get(scope)??0)!==epoch||isOfflineSessionDeleted(detail.session.id))return;
    store.put(row);directory.put(directoryEntry(row));
    // One origin-wide allowance, not another 128 MiB for every computer path.
    let total=row.bytes,count=1;const request=directory.index('usedAt').openCursor(null,'prev');
    request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;const entry=cursor.value as DirectoryEntry;
      if(entry.key!==row.key){if(count+1>MAX_SESSIONS||total+entry.bytes>MAX_BYTES){cursor.delete();store.delete(entry.key);}else{total+=entry.bytes;count++;}}
      cursor.continue();
    };
   };
   tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  });
 }catch{/* A storage failure must not blank a conversation or block sending. */}finally{db?.close();}
}
export async function clearOfflineSessions():Promise<void>{
 const scope=computerStorageKey(QUICK_KEY),clearedAt=Date.now();epochs.set(scope,(epochs.get(scope)??0)+1);
 for(const source of [local(),tab()]){
  try{source?.setItem(revocationKey(),String(Math.max(revokedAt(source),clearedAt)));}catch{}
  for(const key of [QUICK_KEY,OFFLINE_SESSIONS_KEY])try{source?.removeItem(computerStorageKey(key));}catch{}
 }
 let db:IDBDatabase|undefined;
 try{db=await open();await new Promise<void>((resolve,reject)=>{
  const tx=db!.transaction(['sessions','revocations','directory'],'readwrite'),store=tx.objectStore('sessions'),directory=tx.objectStore('directory'),markers=tx.objectStore('revocations'),previous=markers.get(scope);
  previous.onsuccess=()=>{
    const cutoff=Math.max(previous.result?.at??0,clearedAt);markers.put({scope,at:cutoff});
    const request=directory.index('scope').openCursor(scope);
    request.onsuccess=()=>{const cursor=request.result;if(cursor){if((cursor.value as DirectoryEntry).at<=cutoff){cursor.delete();store.delete(cursor.primaryKey);}cursor.continue();}};
  };
  tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
 });}catch{}finally{db?.close();}
}

/** Remove only the deleted chat; durable tombstones reject late snapshots from another tab. */
export async function forgetOfflineSession(id:string):Promise<void>{
 const scope=computerStorageKey(QUICK_KEY),key=deletionKey(id);deletedMemory.add(key);epochs.set(scope,(epochs.get(scope)??0)+1);
 for(const storage of [local(),tab()])try{
  storage?.setItem(key,'1');
  for(const name of [QUICK_KEY,OFFLINE_SESSIONS_KEY]){const cacheKey=computerStorageKey(name);storage?.setItem(cacheKey,JSON.stringify({at:Date.now(),entries:read(storage,cacheKey).filter(d=>d.session.id!==id)}));}
 }catch{}
 let db:IDBDatabase|undefined;
 try{db=await open();await new Promise<void>((resolve,reject)=>{
  const tx=db!.transaction(['sessions','revocations','directory'],'readwrite');tx.objectStore('revocations').put({scope:key,at:Date.now()});tx.objectStore('sessions').delete(`${scope}:${id}`);tx.objectStore('directory').delete(`${scope}:${id}`);
  tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);
 });}catch{}finally{db?.close();}
}
