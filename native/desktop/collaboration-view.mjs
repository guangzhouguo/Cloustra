import {toolWindowId,guardToolWindow} from './tool-windows.mjs';
import {storeConsoleDownloads,consoleDownloadRows} from './console-downloads.mjs';

/** One target control document, attached to its caller, not to the global workspace selection. */
export class CollaborationView {
 constructor({container,createView,onOpenURL=()=>{},onDownloadProgress=()=>{}}){Object.assign(this,{container,createView,onOpenURL,onDownloadProgress});this.entries=new Map();}
 reserve(owner,lease,parent,guard){this.clear(owner);const entry={owner,lease,parent,container:this.container??parent,guard};this.entries.set(owner,entry);const close=()=>this.close(owner,lease),resize=()=>this.render(entry);owner.once?.('destroyed',close);const navigate=(_event,_url,_inPlace,main)=>{if(main)close();};owner.on?.('did-start-navigation',navigate);parent.on?.('bounds-changed',resize);entry.cleanup=()=>{owner.removeListener?.('destroyed',close);owner.removeListener?.('did-start-navigation',navigate);parent.removeListener?.('bounds-changed',resize);};return entry;}
 current(owner,lease){const entry=this.entries.get(owner);if(!entry||entry.lease!==lease)throw Error('协作页面已关闭。');try{entry.guard();}catch(error){this.close(owner,lease);throw error;}return entry;}
 async open(owner,lease,{url,session}){
  const entry=this.current(owner,lease),view=this.createView(session,url),wc=view.webContents;entry.view=view;entry.url=url;view.setVisible(false);entry.container.addChildView(view);
  const valid=value=>{try{const target=new URL(url),u=new URL(value);return u.origin===target.origin&&u.pathname===target.pathname&&u.search===target.search;}catch{return false;}};
  const navigate=(event,value)=>{if(valid(value))return;event.preventDefault();};wc.on('will-navigate',navigate);wc.on('will-redirect',navigate);
  wc.setWindowOpenHandler(details=>{this.current(owner,lease);if(toolWindowId(url,details))return {action:'allow',overrideBrowserWindowOptions:{webPreferences:{session,preload:'',nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}}};try{const u=new URL(details.url);if(['https:','http:'].includes(u.protocol))this.onOpenURL(entry,u.href);}catch{}return {action:'deny'};});
  wc.on('did-create-window',(child,details)=>{const id=toolWindowId(url,details);if(id)guardToolWindow(child,wc,id,details.url,value=>this.onOpenURL(entry,value));});
  try{await wc.loadURL(url);this.current(owner,lease);}catch(error){this.close(owner,lease);throw error;}
 }
 reportDownloads(event,source,rows){
  if(event.senderFrame!==event.sender.mainFrame)return false;
  const entry=[...this.entries.values()].find(item=>item.view?.webContents===event.sender);
  if(!entry||event.senderFrame?.url!==entry.url)return false;
  this.current(entry.owner,entry.lease);
  if(storeConsoleDownloads(entry,source,rows)&&entry.visible)this.onDownloadProgress();
  return true;
 }
 downloadProgress(owner){const entry=this.entries.get(owner);return entry?.visible?consoleDownloadRows(entry):[];}
 layout(owner,lease,bounds){const entry=this.current(owner,lease);
  if(bounds===null){entry.bounds=null;this.render(entry);return;}
  if(!bounds||Object.keys(bounds).sort().join(',')!=='height,width,x,y'||Object.values(bounds).some(v=>typeof v!=='number'||!Number.isFinite(v)||Math.abs(v)>100000))throw Error('协作区域无效。');
  entry.bounds={...bounds};this.render(entry);
 }
 refresh(){for(const entry of [...this.entries.values()]){try{entry.guard();this.render(entry);}catch{this.close(entry.owner,entry.lease);}}}
 render(entry){const {view,bounds,parent,owner,container}=entry;if(!view)return;
  if(!bounds||parent.getVisible?.()===false){this.setVisible(entry,false);return;}
  const scale=owner.getZoomFactor?.()??1,p=parent.getBounds();const x=Math.max(0,Math.round(bounds.x*scale)),y=Math.max(0,Math.round(bounds.y*scale)),right=Math.min(p.width,Math.round((bounds.x+bounds.width)*scale)),bottom=Math.min(p.height,Math.round((bounds.y+bounds.height)*scale));
  const width=Math.max(0,right-x),height=Math.max(0,bottom-y),offset=container===parent?{x:0,y:0}:p;
  // macOS paints a WebContentsView's web surface over nested native views.
  // Attach as a sibling above it, using the caller's clipped window coordinates.
  view.setBounds({x:x+(offset.x??0),y:y+(offset.y??0),width,height});
  if(width>0&&height>0&&container!==parent&&container.children.at(-1)!==view)container.addChildView(view);
  this.setVisible(entry,width>0&&height>0);
 }
 setVisible(entry,visible){const changed=entry.visible!==visible;entry.visible=visible;entry.view.setVisible(visible);if(changed&&entry.consoleDownloads?.size)this.onDownloadProgress();}
 close(owner,lease){const entry=this.entries.get(owner);if(!entry||entry.lease!==lease)return;this.entries.delete(owner);entry.cleanup?.();if(entry.view){entry.container.removeChildView(entry.view);if(!entry.view.webContents.isDestroyed())entry.view.webContents.close({waitForBeforeUnload:false});}if(entry.visible&&entry.consoleDownloads?.size)this.onDownloadProgress();}
 clear(owner){if(owner){const entry=this.entries.get(owner);if(entry)this.close(owner,entry.lease);}else for(const entry of [...this.entries.values()])this.close(entry.owner,entry.lease);}
}
