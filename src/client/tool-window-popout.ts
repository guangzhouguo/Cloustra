import {uiText} from './language';
import {registerToolSurface} from './app-surface-visibility';
import {TOOL_WINDOW_ENVIRONMENT} from './tool-window-environment';
declare const __BUTLER_BUILD__:{buildId:string}|undefined;
export const toolWindowBuild=typeof __BUTLER_BUILD__==='undefined'?'unversioned':__BUTLER_BUILD__.buildId;
export const TOOL_WINDOW_READY='butler-tool-window-ready';
export type PopoutPosition={left:number;top:number};
type Options={position?:PopoutPosition;id:string;container:HTMLElement;sourceWindow:Window;onReturn:()=>void;onFailure:(message:string)=>void};
type Popout={popup:Window;recover:(close?:boolean)=>void};
const windows=new Map<string,Popout>();
const identifier=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function validToolWindowId(id:string|null):id is string{return !!id&&identifier.test(id);}

export function focusToolPopout(id:string){windows.get(id)?.popup.focus();}
export function returnToolPopout(id:string):void {windows.get(id)?.recover();}

/** The original React tree owns the container even while another document displays it. */
export function openToolPopout({id,container,sourceWindow,position,onReturn,onFailure}:Options):void {
 const existing=windows.get(id);
 if(existing){try{if(!existing.popup.closed){existing.popup.focus();return;}}catch{/* Reclaim an inaccessible carrier below. */}existing.recover();}
 if(!validToolWindowId(id)||container.ownerDocument!==sourceWindow.document){onFailure('暂时无法独立打开，原窗口和草稿已保留。');return;}
 const parent=container.parentNode,next=container.nextSibling;
 const url=new URL(sourceWindow.location.pathname,sourceWindow.location.origin);url.searchParams.set('butlerToolWindow',id);
 let popup:Window|null=null;
 const panel=container.querySelector<HTMLElement>('[data-tool-window-frame]'),frame=panel?.getBoundingClientRect();
 let width=frame?Math.ceil(frame.width)+16:1000,height=frame?Math.ceil(frame.height)+16:800;
 if(panel?.hasAttribute('data-file-page')){
  const screen=sourceWindow.screen;
  width=Math.min(width,1080,Math.round(screen.availWidth*.85));
  height=Math.min(height,840,Math.round(screen.availHeight*.85));
 }
 const placement=position?`,left=${Math.round(position.left)},top=${Math.round(position.top)}`:'';
 try{popup=sourceWindow.open(url.href,`butler-tool-${id}`,`popup,width=${width},height=${height}${placement}`);}catch{/* A browser may reject rather than return null. */}
 if(!popup){onFailure('浏览器未允许独立打开，原窗口和草稿已保留。');return;}
 const child=popup,surface=registerToolSurface(sourceWindow,popup);
 let finished=false,ready=false,timeout:number,closedTimer:number,styles:MutationObserver|undefined,theme:MutationObserver|undefined;
 const recover=(close=true)=>{
  if(finished)return;finished=true;
  sourceWindow.clearTimeout(timeout);sourceWindow.clearInterval(closedTimer);sourceWindow.removeEventListener('message',message);sourceWindow.removeEventListener('pagehide',recoverSource);sourceWindow.removeEventListener('butler-native-tool-window-return',recoverNative);
  styles?.disconnect();theme?.disconnect();
  try{child.removeEventListener('pagehide',recoverChild);}catch{/* The carrier may have navigated elsewhere. */}
  if(container.ownerDocument!==sourceWindow.document){
   const destination=parent?.isConnected?parent:sourceWindow.document.body;
   destination.insertBefore(container,next?.parentNode===destination?next:null);
   container.dispatchEvent(new Event(TOOL_WINDOW_ENVIRONMENT));
  }
  windows.delete(id);surface.dispose();onReturn();
  if(close){try{child.close();}catch{/* Source still retains its only editor. */}}
 };
 const fail=()=>{recover();onFailure('无法接续独立窗口，原窗口和草稿已保留。');};
 const recoverChild=()=>recover(false),recoverSource=()=>recover();
 const recoverNative=(event:Event)=>{if((event as CustomEvent).detail?.id===id)recover();};
 const copies=new Map<Element,HTMLElement>();
 const syncTheme=()=>{
  const original=sourceWindow.document.documentElement,target=child.document.documentElement;
  for(const name of ['data-theme','data-interface-theme','data-town-scenery','dir','lang','class']){const value=original.getAttribute(name);if(value===null)target.removeAttribute(name);else target.setAttribute(name,value);}
  target.style.colorScheme=original.style.colorScheme;
 };
 const syncStyles=async()=>{
  const doc=child.document,source=sourceWindow.document;
  let base=doc.querySelector('base');if(!base){base=doc.createElement('base');doc.head.prepend(base);}
  const baseUrl=new URL(source.baseURI);baseUrl.search='';baseUrl.hash='';baseUrl.username='';baseUrl.password='';base.href=baseUrl.href;
  const nodes=[...source.head.querySelectorAll('style,link[rel="stylesheet"]')],pending:Promise<void>[]=[];
  for(const [original,copy]of copies)if(!nodes.includes(original)){copy.remove();copies.delete(original);}
  for(const original of nodes){
   let copy=copies.get(original);
   if(copy){if(original.tagName==='STYLE'&&copy.textContent!==original.textContent)copy.textContent=original.textContent;continue;}
   copy=original.cloneNode(true) as HTMLElement;
   if(original.tagName==='LINK'){
    const link=copy as HTMLLinkElement;link.href=(original as HTMLLinkElement).href;
    pending.push(new Promise<void>((resolve,reject)=>{link.addEventListener('load',()=>resolve(),{once:true});link.addEventListener('error',()=>reject(Error('stylesheet unavailable')),{once:true});}));
   }
   copies.set(original,copy);doc.head.append(copy);
  }
  const clientBase=source.querySelector('meta[name="butler-client-base"]');
  if(clientBase&&!doc.querySelector('meta[name="butler-client-base"]'))doc.head.append(clientBase.cloneNode(true));
  await Promise.all(pending);
 };
 const message=(event:MessageEvent)=>{
  if(finished||ready||event.source!==child||event.origin!==sourceWindow.location.origin||event.data?.type!==TOOL_WINDOW_READY||event.data?.id!==id||event.data?.build!==toolWindowBuild)return;
  ready=true;
  void (async()=>{
   if(child.location.origin!==sourceWindow.location.origin||child.location.pathname!==url.pathname)throw Error('carrier mismatch');
   await syncStyles();if(finished)return;
   syncTheme();surface.refresh();
   styles=new MutationObserver(()=>{void syncStyles().catch(fail);});styles.observe(sourceWindow.document.head,{subtree:true,childList:true,characterData:true});
   theme=new MutationObserver(()=>{try{syncTheme();}catch{fail();}});theme.observe(sourceWindow.document.documentElement,{attributes:true,attributeFilter:['data-theme','data-interface-theme','data-town-scenery','class','dir','lang','style']});
   child.document.body.append(container);child.document.title=container.querySelector('.tool-window-title strong')?.textContent?.trim()||uiText('云舱工具');
   const root=child.document.getElementById('root');if(root)root.hidden=true;
   child.addEventListener('pagehide',recoverChild);
   sourceWindow.clearTimeout(timeout);container.dispatchEvent(new Event(TOOL_WINDOW_ENVIRONMENT));
  })().catch(fail);
 };
 sourceWindow.addEventListener('message',message);sourceWindow.addEventListener('pagehide',recoverSource);sourceWindow.addEventListener('butler-native-tool-window-return',recoverNative);
 timeout=sourceWindow.setTimeout(fail,8000);
 closedTimer=sourceWindow.setInterval(()=>{try{if(child.closed)recover(false);}catch{fail();}},500);
 windows.set(id,{popup:child,recover});
}
