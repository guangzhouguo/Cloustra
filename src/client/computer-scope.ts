let accountScope:string|null=null;
let pairedRoom=false;
export function setPairedRoomScope(enabled:boolean){pairedRoom=enabled;}
export function isPairedRoomAccess(){return pairedRoom;}
export function setAccountScope(id:string|null){if(id!==null&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))throw Error('Invalid account scope');accountScope=id;}
export const getAccountScope=()=>accountScope;
/** Machine selection is in the URL, so two tabs cannot change each other's target. */
export function computerBasePath(pathname=typeof window==='undefined'?'/':window.location?.pathname??'/'):string {
  return pathname.match(/^\/computers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?=\/|$)/i)?.[0]??'';
}
export function mobileWorkspaceBase(pathname=typeof window==='undefined'?'/':window.location?.pathname??'/'):string {
  const base=computerBasePath(pathname)+'/_cloustra/mobile-ui';
  return pathname.startsWith(base+'/')?base:'';
}
export function computerUrl(path:string,pathname?:string):string {
  return /^\/(?:api(?:\/|$)|events(?:\?|$))/.test(path)?computerBasePath(pathname)+path:path;
}
export function computerStorageKey(key:string,pathname?:string):string {
  const base=computerBasePath(pathname),prefix=accountScope?`account:${accountScope}:`:'';return (pairedRoom?'paired-room:':'')+prefix+(base?`${base}:${key}`:key);
}
/** Static editor files follow the page's immutable release; API scope stays separate. */
export function computerAssetUrl(path:string,pathname?:string,clientBase=typeof document==='undefined'?'':document.querySelector?.('meta[name="butler-client-base"]')?.getAttribute('content')??''):string {
  const speechAsset=/^\/assets\/tools\/dictation(?:-engine)?\//.test(path);
  if(!speechAsset&&!path.startsWith('/tools/')&&path!=='/office.html')return path;
  const mobile=mobileWorkspaceBase(pathname);
  if(mobile)return mobile+path;
  const base=computerBasePath(pathname);
  if(!base&&(speechAsset||path==='/office.html'||path==='/tools/direct-download/1/'||path==='/tools/visualization/1/index.html')&&/^\/_developer-preview\/r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(clientBase))return clientBase+path;
  if(base&&clientBase.startsWith(base+'/_client/')&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(clientBase.slice((base+'/_client/').length)))return clientBase+path;
  return base+path;
}
