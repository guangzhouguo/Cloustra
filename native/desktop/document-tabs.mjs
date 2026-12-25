import {allowsControlURL} from './browser-target.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only the fixed workbench/connected console can publish its own document labels. */
export function documentTabCaller(event,tabs,home){
 const tab=tabs.items.find(tab=>(tab.home||tab.gateway)&&!tab.management&&tab.view?.webContents===event.sender);
 if(!tab||tab.context?.outdated||event.senderFrame!==event.sender.mainFrame)throw Error('Untrusted document tab caller');
 const actual=new URL(event.senderFrame.url),expected=new URL(tab.gateway?tab.context.target.url:home);
 if(tab.gateway?actual.origin!==expected.origin||actual.pathname!==expected.pathname:!allowsControlURL(expected.href,actual.href))throw Error('Untrusted document tab page');
 return tab;
}
// Electron asks for clipboard-sanitized-write even on a user click. Never
// grant this to arbitrary sites, child frames, or an inactive workspace.
export function allowWorkbenchClipboardWrite(sender,details,tabs,home){
 try{
  if(!details?.isMainFrame||!sender||sender.isDestroyed()||!sender.isFocused()||!tabs||tabs.hidden)return false;
  const frame=sender.mainFrame,tab=documentTabCaller({sender,senderFrame:frame},tabs,home);
  if(tab!==tabs.current()||!tab.view.getVisible())return false;
  const page=new URL(frame.url),requested=new URL(details.requestingUrl);
  const entry=new URL(tab.gateway?tab.context.target.url:home);
  const preview=tab.home&&entry.pathname==='/'&&/^\/(?:_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?)?(?:index\.html)?$/.test(page.pathname);
  return page.origin===entry.origin&&(page.pathname===entry.pathname||preview)&&
   requested.origin===page.origin&&requested.pathname===page.pathname;
 }catch{return false;}
}
export function reportDocumentTabs(tab,value){
 if(!value||value.version!==1||!Array.isArray(value.tabs)||value.tabs.length>100||value.activeId!==null&&(typeof value.activeId!=='string'||!uuid.test(value.activeId)))throw Error('Invalid document tabs');
 const ids=new Set(),tabs=value.tabs.map(item=>{
  if(!item||typeof item.id!=='string'||!uuid.test(item.id)||ids.has(item.id)||typeof item.title!=='string'||!item.title.trim()||item.title.length>512||typeof item.dirty!=='boolean')throw Error('Invalid document tab');
  ids.add(item.id);return {id:item.id,title:item.title,dirty:item.dirty,...(item.session===true?{session:true}:{}),...(item.detachable===true?{detachable:true}:{})};
 });
 if(value.activeId!==null&&!ids.has(value.activeId))throw Error('Unknown active document tab');
 tab.documentTabs={tabs,activeId:value.activeId,...(value.inline===true?{inline:true}:{})};return true;
}
/** Closing goes through the page's save/discard UI; the shell never destroys it. */
export function requestDocumentTab(tab,action,id,position){
 if(!tab?.documentTabs||!['select','close','detach'].includes(action)||id===null&&action!=='select'||id!==null&&!tab.documentTabs.tabs.some(item=>item.id===id))throw Error('文档标签已关闭，请重新选择。');
 if(tab.context?.outdated||!tab.view?.webContents||tab.view.webContents.isDestroyed())throw Error('文档页面已断开，请重新打开项目。');
 if(action==='detach'&&(!tab.documentTabs.tabs.find(item=>item.id===id)?.detachable||!Number.isFinite(position?.left)||!Number.isFinite(position?.top)))throw Error('此文件当前无法拖出。');
 tab.view.webContents.send('document-tabs:command',{action,id,...(action==='detach'?{position:{left:position.left,top:position.top}}:{})});
}

/** Only the fixed workspace can supply the top bar. Editors and browser pages keep native controls. */
export function inlineWorkspaceBar(tab){
 return !!(tab?.workspace&&tab.inlineToolbar&&!tab.management&&!tab.taskId&&!tab.loginHandoffBar&&
  !tab.loadFailed&&!tab.context?.outdated&&(!tab.documentTabs?.activeId||tab.documentTabs.inline===true));
}
