/** One service/connection identity stays active while any of its display windows is visible. */
export const APP_SURFACE_CHANGE='butler-app-surface-change';
const displays=new Set<()=>boolean>();
let embeddedActive=true;
export function setAppSurfaceActive(active:boolean){if(active===embeddedActive)return;embeddedActive=active;if(typeof window!=='undefined')window.dispatchEvent(new Event(APP_SURFACE_CHANGE));}
export function appIsForeground(){return typeof document==='undefined'||embeddedActive&&!document.hidden||[...displays].some(visible=>visible());}
/** A detached viewer follows its own document. An embedded page also follows its host's selection. */
export function documentSurfaceVisible(owner:Document){
 return !owner.hidden&&(owner!==globalThis.document||embeddedActive);
}
export function watchDocumentSurface(owner:Document,changed:(visible:boolean)=>void){
 const view=owner.defaultView;
 let visible=documentSurfaceVisible(owner);
 const publish=(next:boolean)=>{if(next!==visible){visible=next;changed(next);}};
 const update=()=>publish(documentSurfaceVisible(owner)),hide=()=>publish(false);
 owner.addEventListener('visibilitychange',update);
 view?.addEventListener(APP_SURFACE_CHANGE,update);
 view?.addEventListener('pageshow',update);
 view?.addEventListener('pagehide',hide);
 return ()=>{
  owner.removeEventListener('visibilitychange',update);
  view?.removeEventListener(APP_SURFACE_CHANGE,update);
  view?.removeEventListener('pageshow',update);
  view?.removeEventListener('pagehide',hide);
 };
}
export function registerToolSurface(source:Window,popup:Window){
 const visible=()=>{try{return !popup.closed&&!popup.document.hidden;}catch{return false;}};
 const notify=()=>source.dispatchEvent(new Event(APP_SURFACE_CHANGE));let current:Document|undefined;
 const refresh=()=>{try{current?.removeEventListener('visibilitychange',notify);current=popup.document;current.addEventListener('visibilitychange',notify);}catch{/* An inaccessible display is never counted as visible. */}notify();};
 displays.add(visible);refresh();
 return {refresh,dispose(){displays.delete(visible);try{current?.removeEventListener('visibilitychange',notify);}catch{}notify();}};
}
