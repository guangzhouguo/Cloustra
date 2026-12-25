import {NativeBrowserContext} from './context.mjs';
import {OwnedBrowserSource} from '../generated/owned-browser.mjs';
import {startNativeBrowserConnection} from './connection.mjs';
import {backgroundWebsite} from './background.mjs';
import {startHostSessionSync} from '../session-sync/transport.mjs';
import {observePageChanges} from '../page-handoff/lifecycle.mjs';
import {NativeHostPages} from './host-pages.mjs';
/** Native local pages remain direct website views. Only explicitly opened host
 * sources enter the document bridge; both use the same host website session. */
export async function createNativeBrowserRuntime({tabs,context,configPath,onChange=()=>{},macConfirmation,checkDeviceSsh}){
 const pages=new Map();
 const hostPages=new NativeHostPages({tabs,context,session:context.session,background:()=>pages});
 const sessionSync=await startHostSessionSync({cookies:context.session.cookies,configPath,handlePageCommand:command=>{
  if(macConfirmation&&(command?.type==='mac-auth-request'||command?.type==='mac-auth-status'))return macConfirmation(command);
  if(checkDeviceSsh&&command?.type==='device-ssh-check')return checkDeviceSsh(command);
  return hostPages.handle(command);
 }}).catch(()=>{console.warn('Native website session synchronization is unavailable.');return null;});
 const browserContext=new NativeBrowserContext({createView:()=>backgroundWebsite(context.session,(parent,child)=>{const page=browserContext.pages().find(page=>page.wc===parent.view.webContents);if(page)void browserContext.adoptPopup(child,page).catch(()=>child.close());else child.close();})});
 // Prepare a private blank renderer without opening a site or claiming a source ID.
 void browserContext.primeBlankPage();
 const source=new OwnedBrowserSource({openContext:async()=>browserContext,clearStartupPages:false,popupTarget:page=>page.owned.initialURL,onPage:(id,page)=>{pages.set(id,page);observePageChanges(page.wc,onChange);onChange();}});
 source.onEvent((id,event)=>{if(event.kind==='source.closed'){pages.delete(id);onChange();}});await source.start();const connection=startNativeBrowserConnection({source,configPath});
 return{
  source,connection,hostPages,pageSources:()=>pages,
  open(url,{context:requested,deviceId='local',newTab=false}={}){
   if(requested!==context)throw Error('本机浏览器会话已变化');let tab=tabs.current();
   if(newTab||!tab||tab.home||tab.gateway||tab.workspace||tab.management||tab.taskId||tab.nativeSourceId||tab.context!==context||tab.deviceId!==deviceId){tab=tabs.add(url,{context,deviceId});tabs.select(tab.id);}
   else{if(tab.hostBrowser){tabs.replaceWebsiteView(tab);Object.assign(tab,{hostBrowser:false,hostHome:undefined,hostSession:undefined,hostState:undefined,hostReady:false,hostTabId:undefined,hostRequestId:undefined,url});tabs.materialize(tab);}else{tab.url=url;void tab.view.webContents.loadURL(url).catch(()=>{});}tabs.select(tab.id);}
   onChange();return tab;
  },
  restore(url,_entry,options){return tabs.add(url,{...options,hostBrowser:false});},
  popup(){/* Local native popups stay local; source popups are private targets. */},
  async close(){await sessionSync?.close();await connection.close();await source.close();},
 };
}
