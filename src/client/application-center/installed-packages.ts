import {apiGet,getAccessSignal} from '../api';
import {useEffect,useSyncExternalStore} from 'react';
import {computerStorageKey} from '../computer-scope';
import {APPLICATION_PLUGIN_PACKAGE_LIMIT,comparePackageVersions,parseApplicationPluginPackage,type ApplicationPluginPackage} from '../../shared/application-plugin-package';
import bundledManifest from './packages/onlyoffice.cloustra-plugin.json';

export const bundledOnlyOffice=parseApplicationPluginPackage(bundledManifest);
const key=()=>computerStorageKey('application-center:installed:onlyoffice:v1');
const changeEvent='cloustra-application-packages-changed';

function inventoryValue():string|null {
  try{return localStorage.getItem(key());}catch{return null;}
}
function validate(raw:string):ApplicationPluginPackage {
  if(raw.length>APPLICATION_PLUGIN_PACKAGE_LIMIT)throw Error('插件清单超过 16 KiB。');
  let value:unknown;
  try{value=JSON.parse(raw);}catch{throw Error('无法读取 JSON 插件清单。');}
  return parseApplicationPluginPackage(value);
}
let cachedRaw:string|null|undefined;
let cachedPackage:ApplicationPluginPackage|null=null;
let cachedHistory:ApplicationPluginPackage[]=[];
function parseInventory(raw:string|null){if(raw&&raw.length>128*1024)throw Error('插件安装记录过大。');if(raw===null)return {current:bundledOnlyOffice,history:[] as ApplicationPluginPackage[]};const value=JSON.parse(raw);if(value?.format==='cloustra.plugin-inventory.v2'){if(!Array.isArray(value.history)||value.history.length>5)throw Error('插件历史记录无效。');return {current:value.current===null?null:validate(JSON.stringify(value.current)),history:value.history.map((v:unknown)=>validate(JSON.stringify(v)))};}return {current:raw==='null'?null:validate(raw),history:[] as ApplicationPluginPackage[]};}
export function installedOnlyOffice():ApplicationPluginPackage|null {
  const raw=inventoryValue();
  // The previous UI shipped this application to everyone. A missing inventory
  // preserves that installation; an explicit null records an uninstall.
  if(raw===null){cachedRaw=null;cachedPackage=bundledOnlyOffice;cachedHistory=[];return bundledOnlyOffice;}
  if(cachedRaw!==raw){
    cachedRaw=raw;
    try{const value=parseInventory(raw);cachedPackage=value.current;cachedHistory=value.history;}catch{cachedPackage=null;cachedHistory=[];}
  }
  return cachedPackage;
}
function subscribe(notify:()=>void){
  window.addEventListener(changeEvent,notify);
  window.addEventListener('storage',notify);
  return ()=>{
    window.removeEventListener(changeEvent,notify);
    window.removeEventListener('storage',notify);
  };
}
// The bundled manifest describes a client plugin. Only the selected host
// can establish whether the corresponding document service is configured.
let hostCheck:{scope:string;signal:AbortSignal;configured:boolean;checkedAt?:number;pending?:Promise<void>}|undefined;
export function onlyOfficeConfigured(){
  return hostCheck?.scope===key()&&!hostCheck.signal.aborted&&hostCheck.configured;
}
function checkHost(event?:Event){
  const scope=key(),signal=getAccessSignal();
  if(hostCheck?.scope!==scope||hostCheck.signal!==signal)hostCheck={scope,signal,configured:false};
  const host=hostCheck;
  if(host.pending||(!event&&host.checkedAt&&Date.now()-host.checkedAt<30000))return;
  host.pending=apiGet<{configured:boolean}>('/api/onlyoffice/status',signal)
    .then(status=>{
      if(host!==hostCheck||signal.aborted||scope!==key())return;
      host.checkedAt=Date.now();
      host.configured=status.configured===true;
      window.dispatchEvent(new Event(changeEvent));
    })
    .catch(()=>{/* Keep the last verified configuration during a connection outage. */})
    .finally(()=>{host.pending=undefined;});
}
let observers=0;
export function useOnlyOfficeConfigured(){
  const scope=key(),signal=getAccessSignal();
  useEffect(()=>{
    checkHost();
    if(++observers===1)window.addEventListener('online',checkHost);
    return ()=>{if(--observers===0)window.removeEventListener('online',checkHost);};
  },[scope,signal]);
  return useSyncExternalStore(subscribe,onlyOfficeConfigured,()=>false);
}
export function useInstalledOnlyOffice(){
  return useSyncExternalStore(subscribe,installedOnlyOffice,()=>bundledOnlyOffice);
}
// Serialize changes made by multiple tabs for the same account and computer.
async function changeInventory(scope:string,change:(current:ApplicationPluginPackage|null)=>ApplicationPluginPackage|null){
  const commit=()=>{
    if(key()!==scope)throw Error('当前帐号或主机已经切换，请重新选择插件。');
    const prior=parseInventory(inventoryValue()),next=change(prior.current),same=(a:ApplicationPluginPackage,b:ApplicationPluginPackage)=>JSON.stringify(a)===JSON.stringify(b);
    const history=[...(prior.current&&(!next||!same(prior.current,next))?[prior.current]:[]),...prior.history].filter((v,index,all)=>(!next||!same(v,next))&&all.findIndex(other=>same(v,other))===index).slice(0,5);
    try{localStorage.setItem(scope,JSON.stringify({format:'cloustra.plugin-inventory.v2',current:next,history}));}catch{throw Error('无法保存插件安装记录，请检查此浏览器的存储设置。');}
    window.dispatchEvent(new Event(changeEvent));
  };
  if(typeof navigator!=='undefined'&&navigator.locks)await navigator.locks.request(scope,commit);
  else commit();
}
export function packageScope(){return key();}
export async function installPluginPackage(raw:string,scope=key()):Promise<ApplicationPluginPackage> {
  const next=validate(raw);
  await changeInventory(scope,current=>{
    if(!current)return next;
    const order=comparePackageVersions(next.version,current.version);
    if(order<0)throw Error(`已安装 ${current.version}。如需降级，请先卸载再安装 ${next.version}。`);
    if(order===0&&JSON.stringify(next)!==JSON.stringify(current))throw Error('同一版本的插件清单内容不同。请核对安装包或使用新的版本号。');
    return next;
  });
  return next;
}
export async function uninstallPluginPackage(expected:ApplicationPluginPackage,scope=key()){
  await changeInventory(scope,current=>{
    if(current&&JSON.stringify(current)!==JSON.stringify(expected))throw Error('插件已更新，请核对当前版本后再卸载。');
    return null;
  });
}

export function previousPluginPackage(){installedOnlyOffice();return cachedHistory[0]??null;}
export async function rollbackPluginPackage(expected:ApplicationPluginPackage|null,previous:ApplicationPluginPackage,scope=key()){
 await changeInventory(scope,current=>{if(JSON.stringify(current)!==JSON.stringify(expected))throw Error('插件已变化，请重新核对版本。');const saved=previousPluginPackage();if(JSON.stringify(saved)!==JSON.stringify(previous))throw Error('上一版本已变化，请重新读取。');return previous;});
}
