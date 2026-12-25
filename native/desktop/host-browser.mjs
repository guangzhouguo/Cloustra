import {isNewTabURL,NEW_TAB_URL} from './new-tab-url.mjs';
import {randomUUID} from 'node:crypto';
import {requestLocalJSON} from './local-request.mjs';
const fail=()=>Error('此浏览器窗口未获授权');
function siteURL(value){try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||value.length>16384)throw fail();return u.href;}catch{throw Error('请输入 HTTP 或 HTTPS 网页地址');}}
export function hostBrowserTarget(context,homeURL,homeSession){
 if(context?.mode==='local'){if(!homeURL||!homeSession)throw Error('本机浏览器后台尚未就绪');return {home:new URL(homeURL).href,session:homeSession};}
 if(context?.mode!=='connected'||!context.target?.url||!context.controlSession||context.outdated)throw Error('请重新连接目标设备');
 return {home:new URL(context.target.url).href,session:context.controlSession};
}
export class HostBrowserController {
 constructor({tabs,homeURL,homeSession,nativeLocal,onChange=()=>{}}){Object.assign(this,{tabs,homeURL,homeSession,nativeLocal,onChange});this.reads=new Map();}
 trusted(event){const tab=this.tabs.items.find(t=>t.hostBrowser&&t.view?.webContents===event.sender);if(!tab||event.senderFrame!==event.sender.mainFrame||tab.context?.outdated)throw fail();
  let actual,home;try{actual=new URL(event.senderFrame.url);home=new URL(tab.hostHome);}catch{throw fail();}
  if(actual.origin!==home.origin||actual.pathname!==home.pathname||actual.searchParams.get('hostBrowser')!=='1')throw fail();return tab;
 }
 register(ipc){this.ipc=ipc;
  ipc.handle('host-browser:ready',(event)=>{const tab=this.trusted(event);tab.hostReady=true;if(tab.hostManagePending){tab.hostManagePending=false;this.send(tab,{kind:'manage'});}if(!isNewTabURL(tab.url))this.send(tab,{kind:'open',url:tab.url,requestId:tab.hostRequestId,tabId:tab.hostTabId});return true;});
  ipc.handle('host-browser:state',(event,value)=>{const tab=this.trusted(event);if(!value||typeof value!=='object'||Array.isArray(value))throw fail();let url=tab.url;if(typeof value.url==='string'&&/^https?:\/\//.test(value.url))url=siteURL(value.url);
   tab.url=url;if(typeof value.tabId==='string'&&/^[a-f0-9-]{36}$/i.test(value.tabId))tab.hostTabId=value.tabId;tab.hostState={url,title:typeof value.title==='string'?value.title.slice(0,200):'网页',loading:value.loading===true,selected:value.selected===true,route:['local','cloud','direct'].includes(value.route)?value.route:undefined,error:typeof value.error==='string'?value.error.slice(0,400):''};this.onChange();return true;});
  ipc.handle('host-browser:read',(event,value)=>{const tab=this.trusted(event),pending=value&&this.reads.get(value.requestId);if(!pending||pending.tab!==tab)return false;this.reads.delete(value.requestId);clearTimeout(pending.timer);if(typeof value.error==='string'){pending.reject(Error(value.error.slice(0,400)));return true;}pending.resolve({source:'untrusted-website',url:tab.url,title:tab.hostState?.title??'',text:typeof value.text==='string'?value.text.slice(0,40000):'',truncated:value.truncated===true,links:[]});return true;});
 }
 open(value,{context,deviceId,newTab=false,manage=false}={}){
  const url=isNewTabURL(value)?NEW_TAB_URL:siteURL(value);
  if(manage)throw Error('请使用原生网页目录打开后台网页');
  if(context?.mode==='local'&&this.nativeLocal)return this.nativeLocal.open(url,{context,deviceId,newTab});
  if(!['local','connected'].includes(context?.mode)||context.outdated||!context.session)throw Error('请重新连接目标设备');
  let tab=this.tabs.current();
  if(!newTab&&tab&&!tab.home&&!tab.gateway&&!tab.workspace&&!tab.management&&!tab.taskId&&!tab.hostBrowser&&tab.context===context&&tab.deviceId===deviceId){
   tab.url=url;tab.view.webContents.loadURL(url).catch(()=>{});
  }else tab=this.tabs.add(url,{context,deviceId});
  this.tabs.select(tab.id);return tab;
 }
 restore(value,_entry,options){if(options.context?.mode==='local'&&this.nativeLocal)return this.nativeLocal.restore(siteURL(value),_entry,options);if(!['local','connected'].includes(options.context?.mode))throw Error('请重新连接目标设备');return this.tabs.add(value,{...options,hostBrowser:false});}

 async closeTab(tab){
  for(const [id,p]of this.reads)if(p.tab===tab){clearTimeout(p.timer);p.reject(Error('标签已关闭'));this.reads.delete(id);}
  if(tab.context?.outdated)throw Error('连接身份已变化，请重新连接后关闭网页');
  if(tab.hostRequestId){const result=await requestLocalJSON(tab.hostSession,new URL(tab.hostHome),'api/browser/chrome/interactions/close-window',{windowId:tab.hostRequestId,requestId:randomUUID()});if(result?.closed===false||result?.matched===true)return;}
  // Older portals have no lifetime binding. Claim only an unheld/own page;
  // another device's controller must never be displaced by closing this tab.
  if(tab.hostTabId)try{await requestLocalJSON(tab.hostSession,new URL(tab.hostHome),'api/browser/chrome/tabs/takeover',{tabId:tab.hostTabId,requestId:randomUUID()});await requestLocalJSON(tab.hostSession,new URL(tab.hostHome),'api/browser/chrome/tabs/close',{tabId:tab.hostTabId,requestId:randomUUID()});}catch(error){if(error.status!==410)throw error;}
 }

 send(tab,command){if(tab.view?.webContents&&!tab.view.webContents.isDestroyed())tab.view.webContents.send('host-browser:command',command);}
 reconnect(tab){if(!tab?.hostBrowser||tab.context?.outdated)throw fail();tab.hostReady=false;tab.view?.webContents.reload();}
 command(tab,kind,extra={}){if(!tab?.hostBrowser||tab.context?.outdated)throw fail();if(kind==='reload'&&(!tab.hostReady||tab.hostState?.error||!tab.hostState?.selected)){this.reconnect(tab);return;}if(!tab.hostReady){if(kind==='manage')tab.hostManagePending=true;else if(kind==='navigate')tab.url=siteURL(extra.url);else if(kind==='reload')tab.view?.webContents.reload();return;}this.send(tab,{kind,...extra});}
 read(tab){if(!tab?.hostReady)return Promise.reject(Error('网页尚未就绪，请稍后读取'));return new Promise((resolve,reject)=>{const requestId=randomUUID(),timer=setTimeout(()=>{this.reads.delete(requestId);reject(Error('网页读取超时，请重试'));},8000);this.reads.set(requestId,{tab,timer,resolve,reject});this.send(tab,{kind:'read',requestId});});}
 close(){for(const p of this.reads.values()){clearTimeout(p.timer);p.reject(Error('浏览器连接已关闭'));}this.reads.clear();for(const name of ['ready','state','read'])this.ipc?.removeHandler('host-browser:'+name);}
}
