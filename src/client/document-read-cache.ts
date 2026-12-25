import {computerStorageKey} from './computer-scope';
import {READ_CACHE_LIMITS} from '../shared/cache-limits';

type Quality='original'|'preview'|'thumbnail'|'metadata';
export interface ReadOptions {quality?:Exclude<Quality,'metadata'>;visible?:boolean}
const quality=(path:string):Quality=>/quality=original/.test(path)?'original':/quality=thumbnail/.test(path)?'thumbnail':/\/pages\/\d+\/image/.test(path)?'preview':'metadata';
const rank:Record<Quality,number>={original:0,preview:1,thumbnail:2,metadata:3};
interface Row {key:string;scope:string;stamp:string;at:number;bytes:number;quality:Quality;value:unknown}
interface StoredRow extends Row {encoding?:'blob';mime?:string}
export interface FileCacheStats {bytes:number;entries:number;scopeBytes:number;scopeEntries:number;limit:number;available:boolean}
type CacheIndex=Pick<Row,'key'|'at'|'bytes'|'quality'>;
interface Context {scope:string;stamp:string;epoch:number}
interface Options {memoryBytes?:number;diskBytes?:number;maxEntries?:number}
const DB='butler-document-reads-v1';
export const DOCUMENT_READ_CACHE_CLEARED='butler-document-read-cache-cleared';
let clock=0;const now=()=>clock=Math.max(Date.now(),clock+1);
const copy=<T>(value:T):T=>value instanceof Blob?value:structuredClone(value);
const revoked=()=>new DOMException('Document access changed','AbortError');
function marker(scope:string):string {try{return window.localStorage.getItem(`${scope}:revoked`)??'';}catch{return '';}}
function open():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
  if(typeof indexedDB==='undefined'){reject(Error('Cache unavailable'));return;}
  const request=indexedDB.open(DB,4);
  request.onupgradeneeded=()=>{
    const db=request.result;
    if(!db.objectStoreNames.contains('reads'))db.createObjectStore('reads',{keyPath:'key'}).createIndex('scope','scope');
    if(!db.objectStoreNames.contains('epochs'))db.createObjectStore('epochs',{keyPath:'scope'});
    const existing=db.objectStoreNames.contains('lru'),lru=existing?request.transaction!.objectStore('lru'):db.createObjectStore('lru',{keyPath:'key'});
    // v2 already has a small metadata index. v1 is upgraded one row at a time.
    const cursor=(existing?lru:request.transaction!.objectStore('reads')).openCursor();
    cursor.onsuccess=()=>{const entry=cursor.result;if(entry){const {key,at,bytes}=entry.value as Row;lru.put({key,at,bytes,quality:entry.value.quality??quality(key)});entry.continue();}};
  };
  let blocked=false;request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();if(blocked)db.close();else resolve(db);};request.onerror=()=>reject(request.error);request.onblocked=()=>{blocked=true;reject(Error('Cache busy'));};
});}

/** Saved, version-addressed reads and explicitly revalidated listings belong here.
 * Drafts and actions never do.
 * Disk survives closing the browser; memory avoids decoding the same metadata.
 * Computer namespaces and revocation epochs also cover suspended tab requests. */
export class DocumentReadCache {
  private memory=new Map<string,Row>();
  private usage=new Map<string,number>();
  private clearing=new Set<string>();
  private inflight=new Map<string,Promise<unknown>>();
  private epochs=new Map<string,number>();
  private markers=new Map<string,string>();
  private generations=new Map<string,number>();
  private writeFailed=false;
  constructor(private options:Options={}){}
  private context():Context {
    const scope=computerStorageKey('butler:document-reads:v1'),stamp=marker(scope);
    if(this.markers.has(scope)&&this.markers.get(scope)!==stamp)this.forget(scope);
    this.markers.set(scope,stamp);return {scope,stamp,epoch:this.epochs.get(scope)??0};
  }
  private current(context:Context):boolean{return computerStorageKey('butler:document-reads:v1')===context.scope&&(this.epochs.get(context.scope)??0)===context.epoch&&marker(context.scope)===context.stamp;}
  private key(context:Context,path:string):string{return `${context.scope}:${path}`;}
  /** Hold the namespace and revocation epoch across non-cache awaits too. */
  captureReadCheck(path:string):()=>void {
    const context=this.context(),key=this.key(context,path),generation=this.generations.get(key)??0;
    return()=>{if(!this.current(context)||(this.generations.get(key)??0)!==generation)throw revoked();};
  }
  private forget(scope:string):void {
    this.epochs.set(scope,(this.epochs.get(scope)??0)+1);
    for(const key of this.usage.keys())if(key.startsWith(`${scope}:`))this.usage.delete(key);
    for(const [key,row] of this.memory)if(row.scope===scope)this.memory.delete(key);
    for(const key of this.inflight.keys())if(key.startsWith(`${scope}:`))this.inflight.delete(key);
  }
  retainUsage(path:string):()=>void {
    const key=this.key(this.context(),path);this.usage.set(key,(this.usage.get(key)??0)+1);let ended=false;
    return()=>{if(ended)return;ended=true;const count=this.usage.get(key)??0;if(count<=1)this.usage.delete(key);else this.usage.set(key,count-1);};
  }
  private eviction(rows:CacheIndex[]):CacheIndex[]{return rows.sort((a,b)=>Number(this.usage.has(a.key))-Number(this.usage.has(b.key))||rank[a.quality??quality(a.key)]-rank[b.quality??quality(b.key)]||a.at-b.at);}
  private retain(row:Row):void {
    row.quality??=quality(row.key);this.memory.delete(row.key);this.memory.set(row.key,row);
    let bytes=[...this.memory.values()].reduce((total,item)=>total+item.bytes,0);
    for(const item of this.eviction([...this.memory.values()])){
      if(bytes<=(this.options.memoryBytes??32*1024*1024)&&this.memory.size<=(this.options.maxEntries??512))break;
      this.memory.delete(item.key);bytes-=item.bytes;
    }
  }
  peek<T>(path:string):T|undefined {
    const context=this.context(),key=this.key(context,path),row=this.memory.get(key);
    if(!row)return;this.memory.delete(key);this.memory.set(key,row);return copy(row.value as T);
  }
  private async stored(context:Context,path:string):Promise<{row?:Row;stamp:string}> {
    let db:IDBDatabase|undefined;
    try{
      db=await open();return await new Promise((resolve,reject)=>{
        const tx=db!.transaction(['reads','epochs'],'readonly'),item=tx.objectStore('reads').get(this.key(context,path)),epoch=tx.objectStore('epochs').get(context.scope);
        tx.oncomplete=()=>{
          const stamp=epoch.result?.stamp??'',saved=item.result as StoredRow|undefined;
          const valid=saved&&!this.clearing.has(context.scope)&&(!context.stamp||context.stamp===stamp)&&saved.stamp===stamp;
          const row=valid?{...saved,quality:saved.quality??quality(path),value:saved.encoding==='blob'&&saved.value instanceof ArrayBuffer?new Blob([saved.value],{type:saved.mime??''}):saved.value}:undefined;
          resolve({row,stamp});
        };
        tx.onerror=tx.onabort=()=>reject(tx.error);
      });
    }catch{return {stamp:context.stamp};}finally{db?.close();}
  }
  private async touch(context:Context,path:string):Promise<void> {
    let db:IDBDatabase|undefined;
    try{db=await open();await new Promise<void>((resolve,reject)=>{
      const tx=db!.transaction('lru','readwrite'),store=tx.objectStore('lru'),request=store.get(this.key(context,path));
      request.onsuccess=()=>{try{if(request.result&&this.current(context))store.put({...request.result,at:now()});}catch(error){tx.abort();reject(error);}};
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
    });}catch{/* Access remains usable when optional storage is unavailable. */}finally{db?.close();}
  }
  private async shed(db:IDBDatabase):Promise<void> {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['reads','lru'],'readwrite'),index=tx.objectStore('lru'),request=index.getAll();
      request.onsuccess=()=>{const rows=this.eviction(request.result as CacheIndex[]).filter(row=>!this.usage.has(row.key));for(const row of rows.slice(0,Math.ceil(rows.length/2))){index.delete(row.key);tx.objectStore('reads').delete(row.key);}};
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
    });
  }
  private async save(context:Context,path:string,value:unknown,stamp:string,options:ReadOptions={}):Promise<boolean> {
    if(!this.current(context))return false;
    const bytes=value instanceof Blob?value.size:value instanceof ArrayBuffer?value.byteLength:JSON.stringify(value).length*2;
    const row:Row={key:this.key(context,path),scope:context.scope,stamp,at:now(),bytes,quality:options.quality??quality(path),value:copy(value)};
    const generation=this.generations.get(row.key)??0,valid=()=>this.current(context)&&(this.generations.get(row.key)??0)===generation;
    let db:IDBDatabase|undefined,allowed=true;
    try{
      // Some WebKit stores refuse Blob/File structured clones. Persist bytes
      // instead, restoring the MIME-bearing Blob only when this file is read.
      const diskRow:StoredRow=value instanceof Blob?{...row,encoding:'blob',mime:value.type,value:await value.arrayBuffer()}:row;
      if(!valid())return false;
      db=await open();const write=()=>new Promise<boolean>((resolve,reject)=>{
        const tx=db!.transaction(['reads','epochs','lru'],'readwrite'),store=tx.objectStore('reads'),index=tx.objectStore('lru'),epoch=tx.objectStore('epochs').get(context.scope);
        epoch.onsuccess=()=>{
          allowed=!this.clearing.has(context.scope)&&(!context.stamp||context.stamp===stamp)&&(epoch.result?.stamp??'')===stamp&&valid();if(!allowed)return;
          const limit=this.options.diskBytes??READ_CACHE_LIMITS.documents;if(bytes>limit)return;
          const entries=index.getAll();entries.onsuccess=()=>{try{
            if(!valid()){allowed=false;return;}
            // The small index contains no document contents. Schedule eviction
            // before put; physical quota errors retry after committed cleanup.
            const rows=[...(entries.result as CacheIndex[]).filter(entry=>entry.key!==row.key),{key:row.key,at:row.at,bytes:row.bytes,quality:row.quality}];
            let total=rows.reduce((sum,item)=>sum+item.bytes,0),count=rows.length,keep=true;
            for(const entry of this.eviction(rows)){
              if(total<=limit&&count<=(this.options.maxEntries??READ_CACHE_LIMITS.documentEntries))break;
              if(this.usage.has(entry.key)&&entry.key!==row.key)continue;
              total-=entry.bytes;count--;if(entry.key===row.key)keep=false;else{store.delete(entry.key);index.delete(entry.key);}
            }
            if(keep&&total<=limit&&count<=(this.options.maxEntries??READ_CACHE_LIMITS.documentEntries)){store.put(diskRow);index.put({key:row.key,at:row.at,bytes,quality:row.quality});}

          }catch(error){tx.abort();reject(error);}
          };
        };
        // A request error bubbles before the transaction's abort/error has been
        // finalized. Wait for abort so asynchronous QuotaExceededError survives.
        tx.oncomplete=()=>resolve(allowed);tx.onabort=()=>reject(tx.error);
      });
      try{allowed=await write();}catch(error){
        if((error as DOMException)?.name!=='QuotaExceededError')throw error;
        await this.shed(db);allowed=await write();
      }
      this.writeFailed=false;
    }catch{this.writeFailed=true;/* Private mode/quota failure falls back to bounded page memory. */}finally{db?.close();}
    if(!allowed||!valid())return false;
    this.retain(row);return true;
  }
  async remember<T>(path:string,value:T,options:ReadOptions={}):Promise<void> {
    const context=this.context(),{stamp}=await this.stored(context,path);
    if(!await this.save(context,path,value,stamp,options))throw revoked();
  }
  read<T>(path:string,load:()=>Promise<T>,options?:ReadOptions):Promise<T>;
  read<T>(path:string,load?:undefined,options?:ReadOptions):Promise<T|undefined>;
  read<T>(path:string,load?:()=>Promise<T>,options:ReadOptions={}):Promise<T|undefined> {
    const release=options.visible?this.retainUsage(path):()=>{};
    return this.readValue(path,load,options).finally(release);
  }
  private readValue<T>(path:string,load?:()=>Promise<T>,options:ReadOptions={}):Promise<T|undefined> {
    const context=this.context(),key=this.key(context,path),warm=this.peek<T>(path);
    const generation=this.generations.get(key)??0;
    if(warm!==undefined)return this.touch(context,path).then(()=>{if(!this.current(context)||(this.generations.get(key)??0)!==generation)throw revoked();return warm;});
    const previous=this.inflight.get(key);if(previous)return previous.then(value=>{
      if(!this.current(context))throw revoked();
      return value===undefined&&load?this.read(path,load,options):copy(value as T);
    });
    const request=(async()=>{
      const saved=await this.stored(context,path);if(!this.current(context))throw revoked();
      if(saved.row){await this.touch(context,path);if(!this.current(context)||(this.generations.get(key)??0)!==generation)throw revoked();this.retain(saved.row);return saved.row.value as T;}
      if(!load)return;
      const value=await load();if((this.generations.get(key)??0)!==generation||!await this.save(context,path,value,saved.stamp,options))throw revoked();return value;
    })();
    this.inflight.set(key,request);
    void request.finally(()=>{if(this.inflight.get(key)===request)this.inflight.delete(key);}).catch(()=>{});
    return request.then(value=>copy(value));
  }
  /** Revalidate mutable listings without discarding the last usable snapshot.
   * Capture access before loading so a late response cannot repopulate revoked data. */
  refresh<T>(path:string,load:()=>Promise<T>):Promise<T> {
    const context=this.context(),key=this.key(context,path)+'::refresh';
    const previous=this.inflight.get(key);
    if(previous)return previous.then(value=>{if(!this.current(context))throw revoked();return copy(value as T);});
    const generation=this.generations.get(this.key(context,path))??0;
    const request=(async()=>{
      const {stamp}=await this.stored(context,path);if(!this.current(context))throw revoked();
      const value=await load();if((this.generations.get(this.key(context,path))??0)!==generation||!await this.save(context,path,value,stamp))throw revoked();return value;
    })();
    this.inflight.set(key,request);
    void request.finally(()=>{if(this.inflight.get(key)===request)this.inflight.delete(key);}).catch(()=>{});
    return request.then(value=>copy(value));
  }
  async invalidate(paths:string[]):Promise<void> {
    const context=this.context();
    for(const path of paths){const key=this.key(context,path);this.generations.set(key,(this.generations.get(key)??0)+1);this.memory.delete(key);this.inflight.delete(key);this.inflight.delete(key+'::refresh');}
    let db:IDBDatabase|undefined;
    try{db=await open();await new Promise<void>((resolve,reject)=>{const tx=db!.transaction(['reads','lru'],'readwrite');for(const path of paths)for(const name of ['reads','lru'])tx.objectStore(name).delete(this.key(context,path));tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);});}catch{}finally{db?.close();}
  }
  async stats():Promise<FileCacheStats> {
    const context=this.context(),empty:FileCacheStats={bytes:0,entries:0,scopeBytes:0,scopeEntries:0,limit:this.options.diskBytes??READ_CACHE_LIMITS.documents,available:false};
    let db:IDBDatabase|undefined;
    try{
      db=await open();const rows=await new Promise<CacheIndex[]>((resolve,reject)=>{
        const tx=db!.transaction('lru','readonly'),request=tx.objectStore('lru').getAll();
        tx.oncomplete=()=>resolve(request.result);tx.onabort=tx.onerror=()=>reject(tx.error);
      });
      if(!this.current(context))return empty;
      const result={...empty,available:!this.writeFailed};
      for(const row of rows){result.bytes+=row.bytes;result.entries++;if(row.key.startsWith(`${context.scope}:`)){result.scopeBytes+=row.bytes;result.scopeEntries++;}}
      return result;
    }catch{return empty;}finally{db?.close();}
  }
  async clear():Promise<void> {
    const context=this.context(),stamp=crypto.randomUUID();this.forget(context.scope);this.clearing.add(context.scope);
    try{window.localStorage.setItem(`${context.scope}:revoked`,stamp);}catch{}
    this.markers.set(context.scope,marker(context.scope));
    if(typeof window!=='undefined')window.dispatchEvent?.(new Event(DOCUMENT_READ_CACHE_CLEARED));
    let db:IDBDatabase|undefined;
    try{
      db=await open();await new Promise<void>((resolve,reject)=>{
        const tx=db!.transaction(['reads','epochs','lru'],'readwrite'),store=tx.objectStore('reads');
        tx.objectStore('epochs').put({scope:context.scope,stamp});
        const request=store.index('scope').openCursor(context.scope);
        request.onsuccess=()=>{const cursor=request.result;if(cursor){tx.objectStore('lru').delete(cursor.primaryKey);cursor.delete();cursor.continue();}};
        tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error);
      });
    }catch{}finally{db?.close();this.clearing.delete(context.scope);}
  }
}
export const documentReadCache=new DocumentReadCache();
