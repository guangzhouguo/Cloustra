import {useState,useEffect,useSyncExternalStore} from 'react';
import info from './application-center/packages/paint-package.json';
import {computerAssetUrl,computerBasePath,getAccountScope} from './computer-scope';
import {activeWorker} from './scoped-worker';

export const paintPackageInfo=info;
export const PAINT_ENGINE_URL='/tools/photocraft/'+info.version+'/index.html';
const base='/tools/paint-plugin/1/';
const archive='/tools/paint-plugin/ps-'+info.version+'.zip';
export const paintEnginePath=()=>computerAssetUrl(base+(getAccountScope()??'device')+'/'+info.version+'/index.html');
const scope=()=>(computerBasePath().split('/')[2]??'local')+'/'+(getAccountScope()??'device');
async function prepareWorker(){await activeWorker(new URL(computerAssetUrl(base),location.origin),true);}

declare global {
 interface Window {cloustraPaintPackage?:{
  read(digest:string):Promise<Uint8Array|null>;save(bytes:Uint8Array,digest:string):Promise<void>;remove():Promise<void>;
 }}
}
type PackageRecord={version:string;initializer:string;files:Record<string,Blob>};
async function store(key:string,write?:PackageRecord|null):Promise<PackageRecord|undefined>{
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{
  const req=indexedDB.open('cloustra-paint-install-v1',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('packages');
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
 try{return await new Promise<PackageRecord|undefined>((resolve,reject)=>{
  const tx=db.transaction('packages',write===undefined?'readonly':'readwrite'),entries=tx.objectStore('packages');
  const req=write===undefined?entries.get(key):write?entries.put(write,key):entries.delete(key);
  tx.oncomplete=()=>resolve(write===undefined?req.result:undefined);tx.onabort=()=>reject(tx.error??Error('无法保存 PS 安装状态。'));
 });}finally{db.close();}
}
async function decode(bytes:Uint8Array<ArrayBuffer>):Promise<PackageRecord>{
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 if(bytes.length!==info.size||Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')!==info.sha256)throw Error('PS 安装包校验失败，请重试。');
 const {unzipSync}=await import('fflate');
 const files:Record<string,Blob>={};
 for(const [name,data] of Object.entries(unzipSync(bytes))){
  const type=name.endsWith('.html')?'text/html':name.endsWith('.js')?'application/javascript':name.endsWith('.wasm')?'application/wasm':name.endsWith('.json')?'application/json':'text/plain';
  files[name]=new Blob([new Uint8Array(data)],{type});
 }
 const release=JSON.parse(await files['release.json'].text());
 if(release.version!==info.version||!/^[A-Za-z0-9+/]{43}=$/.test(release.initializerSha256))throw Error('PS 插件版本或入口校验失败。');
 return {version:info.version,initializer:release.initializerSha256,files};
}
async function download(onProgress:(bytes:number)=>void){
 const response=await fetch(computerAssetUrl(archive),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(300000)});
 if(!response.ok||!response.body)throw Error('未能从主机下载安装包，请检查连接后重试。');
 const reader=response.body.getReader(),bytes=new Uint8Array(info.size);let received=0;
 try{for(;;){
  const item=await reader.read();if(item.done)break;
  if(received+item.value.length>bytes.length)throw Error('安装包大小不正确。');
  bytes.set(item.value,received);received+=item.value.length;onProgress(received);
 }}catch(e){await reader.cancel().catch(()=>{});throw e;}
 if(received!==bytes.length)throw Error('安装包下载不完整，请重试。');
 return bytes;
}
const eventName='cloustra-paint-package-changed';
type State='checking'|'missing'|'installed';
const states=new Map<string,State>();
const listeners=new Set<()=>void>();
function update(key:string,state:State){
 if(states.get(key)===state)return;
 states.set(key,state);for(const listener of listeners)listener();
}
function notify(key:string,state:State){
 update(key,state);
 try{localStorage.setItem(eventName,JSON.stringify([key,crypto.randomUUID()]));}catch{}
}
function locked<T>(key:string,action:()=>Promise<T>){
 return navigator.locks.request('cloustra-ps:'+key,action);
}
function current(key:string){if(key!==scope())throw Error('主机或帐号已切换，请重新打开应用管理。');}
async function inspect(key:string){
 const existing=await store(key);
 if(existing?.version===info.version)return true;
 // Account control windows have ephemeral browser storage. Updated desktops keep
 // the verified archive in their device profile and restore it after a restart.
 const copy=await window.cloustraPaintPackage?.read(info.sha256);
 if(!copy)return false;
 const record=await decode(new Uint8Array(copy));current(key);await store(key,record);return true;
}
const pendingChecks=new Map<string,Promise<void>>();
function refresh(key:string){
 if(pendingChecks.has(key))return;
 const check=locked(key,async()=>{const installed=await inspect(key);update(key,installed?'installed':'missing');})
  .catch(()=>update(key,'missing')).finally(()=>pendingChecks.delete(key));
 pendingChecks.set(key,check);
}
function subscribe(callback:()=>void){listeners.add(callback);return ()=>{listeners.delete(callback);};}
export function paintInstalled(){return states.get(scope())==='installed';}
export function usePaintInstallation(){
 const key=scope();
 useEffect(()=>{
  if(!navigator.locks||!globalThis.indexedDB){update(key,'missing');return;}
  refresh(key);
  const changed=(e:StorageEvent)=>{if(e.key===eventName)refresh(key);};
  window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed);
 },[key]);
 return useSyncExternalStore(subscribe,()=>states.get(key)??'checking',()=>'checking' as State);
}
export async function installPaint(onProgress:(bytes:number)=>void){
 if(!navigator.serviceWorker||!navigator.locks||!globalThis.indexedDB)throw Error('此客户端不支持本地插件存储，请使用 HTTPS 工作台或更新桌面客户端。');
 const key=scope();
 await locked(key,async()=>{
  current(key);await prepareWorker();
  if(!await inspect(key)){
   const bytes=await download(onProgress),record=await decode(bytes);current(key);
   await window.cloustraPaintPackage?.save(bytes,info.sha256);
   try{await store(key,record);}catch(e){await window.cloustraPaintPackage?.remove();throw e;}
  }
  notify(key,'installed');
 });
}
export async function uninstallPaint(){
 const key=scope();
 await locked(key,async()=>{
  current(key);await window.cloustraPaintPackage?.remove();await store(key,null);notify(key,'missing');
 });
}
export {prepareWorker as preparePaintWorker};

export function isPaintEnginePath(path:string){
 return path===computerAssetUrl(PAINT_ENGINE_URL)||path===paintEnginePath();
}
// Keep the engine URL fixed for an open canvas, even if a different window
// installs or removes the offline package while this one has unsaved edits.
export function usePaintCanvas(active=true){
 const installation=usePaintInstallation();
 const [path,setPath]=useState('');
 useEffect(()=>{
  if(!active||path||installation==='checking')return;
  const fallback=computerAssetUrl(PAINT_ENGINE_URL);
  if(installation==='missing'){setPath(fallback);return;}
  let live=true;
  const url=paintEnginePath();
  void prepareWorker().then(()=>{if(live)setPath(url);},()=>{if(live)setPath(fallback);});
  return ()=>{live=false;};
 },[active,path,installation]);
 return path;
}
