import {computerStorageKey} from './computer-scope';

import {isPaintFilename} from '../shared/paint';
export {PAINT_ACCEPT,isPaintFilename} from '../shared/paint';
export interface PaintWork {id:string;name:string;size:number;type:string;savedAt:number;regionId?:string}
interface StoredWork extends PaintWork {key:string;scope:string;blob:Blob}
export function validatePaintFile(file:{name:string;size:number}):void {
  if(!file.name||file.name.length>240||/[\/\\\u0000-\u001f]/u.test(file.name)||!isPaintFilename(file.name))throw Error('请选择图片、PSD 或 PhotoCraft 文件。');
  if(file.size<1||file.size>50*1024*1024)throw Error('请打开不超过 50 MB 的文件。');
}
function open():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{
  if(typeof indexedDB==='undefined'){reject(Error('此浏览器无法保留作品，请保留下载的文件。'));return;}
  const req=indexedDB.open('butler-paint-works-v1',1);
  req.onupgradeneeded=()=>{req.result.createObjectStore('works',{keyPath:'key'}).createIndex('scope','scope');};
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('作品存储暂时不可用，请保留下载的文件。'));
});}
const epochs=new Map<string,number>();
function stamp(scope:string):string {try{return window.localStorage.getItem(`${scope}:revoked`)??'';}catch{return '';}}
function generation(scope:string):string{return `${epochs.get(scope)??0}:${stamp(scope)}`;}
export class PaintLibrary {
  private readonly generation:string;
  constructor(readonly scope=computerStorageKey('butler:paint')){this.generation=generation(scope);}
  private assertCurrent(expected=this.generation):void {if(expected!==generation(this.scope))throw Error('连接已更改，请重新打开作品。');}
  private async transaction<T>(mode:IDBTransactionMode,run:(store:IDBObjectStore,result:(value:T)=>void)=>void,expected=this.generation):Promise<T>{
    this.assertCurrent(expected);const db=await open();
    try{return await new Promise<T>((resolve,reject)=>{
      this.assertCurrent(expected);
      const tx=db.transaction('works',mode);let value:T;
      tx.oncomplete=()=>{try{this.assertCurrent(expected);resolve(value);}catch(e){reject(e);}};tx.onerror=tx.onabort=()=>reject(tx.error??Error('作品未保存，请保留下载的文件。'));
      try{run(tx.objectStore('works'),result=>{value=result;});}catch(e){tx.abort();reject(e);}
    });}finally{db.close();}
  }
  async save(file:File,regionId?:string,workId?:string):Promise<PaintWork>{
    validatePaintFile(file);
    if(regionId&&(!/^[a-f0-9-]{36}$/.test(regionId)||!file.name.includes(`--region-${regionId}.`)))throw Error('局部作品与原图不匹配。');
    if(workId&&!/^[a-f0-9-]{36}$/i.test(workId))throw Error('本机作品标识无效。');
    const row:StoredWork={id:workId??crypto.randomUUID(),name:file.name,size:file.size,type:file.type,savedAt:Date.now(),scope:this.scope,key:'',blob:file,...(regionId?{regionId}:{})};row.key=`${this.scope}:${row.id}`;
    return this.transaction('readwrite',(s,result)=>{s.put(row);result(this.metadata(row));});
  }
  async list():Promise<PaintWork[]>{return this.transaction('readonly',(s,result)=>{
    const req=s.index('scope').getAll(this.scope);req.onsuccess=()=>result((req.result as StoredWork[]).sort((a,b)=>b.savedAt-a.savedAt).map(row=>this.metadata(row)));
  });}
  async file(id:string):Promise<File|undefined>{return this.transaction('readonly',(s,result)=>{
    const req=s.get(`${this.scope}:${id}`);req.onsuccess=()=>{const row=req.result as StoredWork|undefined;result(row?new File([row.blob],row.name,{type:row.type}):undefined);};
  });}
  async remove(id:string):Promise<void>{return this.transaction('readwrite',s=>{s.delete(`${this.scope}:${id}`);});}
  async clear():Promise<void>{
    epochs.set(this.scope,(epochs.get(this.scope)??0)+1);
    try{window.localStorage.setItem(`${this.scope}:revoked`,crypto.randomUUID());}catch{/* In-memory generation still protects this tab. */}
    return this.transaction('readwrite',s=>{
    const req=s.index('scope').openKeyCursor(this.scope);req.onsuccess=()=>{const cursor=req.result;if(cursor){s.delete(cursor.primaryKey);cursor.continue();}};
  },generation(this.scope));}
  private metadata({id,name,size,type,savedAt,regionId}:StoredWork):PaintWork{return{id,name,size,type,savedAt,...(regionId?{regionId}:{})};}
}
