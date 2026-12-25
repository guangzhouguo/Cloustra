import {storeExtensionId} from './store.mjs';

// The action belongs to the trusted browser shell. Websites receive no bridge.
export function storeInstallTarget(tab){
 if(!tab?.context?.session||tab.context.outdated||tab.home||tab.gateway||tab.workspace||tab.management||tab.taskId||tab.hostBrowser||tab.loginPending||tab.handoffPrepared)return null;
 const wc=tab.view?.webContents;
 if(!wc||wc.isDestroyed()||wc.session!==tab.context.session||wc.isLoadingMainFrame?.())return null;
 try{const url=wc.getURL();return {tabId:tab.id,url,id:storeExtensionId(url)};}catch{return null;}
}

export class StoreExtensionInstaller {
 constructor({manager,tabs,onChange=()=>{},assertAccount=()=>{}}){Object.assign(this,{manager,tabs,onChange,assertAccount});this.pending=new WeakMap();this.messages=new WeakMap();this.closed=false;}
 status(tab=this.tabs.current()){
  if(this.closed)return null;
  const target=storeInstallTarget(tab);if(!target)return null;
  const ses=tab.context.session,item=this.manager.states.get(ses)?.items.find(item=>item.id===target.id);
  const active=!!ses.extensions.getExtension(target.id),pending=this.pending.get(ses)?.get(target.id),message=this.messages.get(tab);
  return {...target,mode:active?'installed':item?item.enabled?'retry':'enable':'install',busy:!!pending,message:message?.url===target.url?message.text:''};
 }
 async installCurrent(expected){
  const tab=this.tabs.current(),target=this.status(tab);
  if(!target||expected?.tabId!==target.tabId||expected?.url!==target.url)throw Error('扩展页面已变化，请在当前商店详情页重新点击安装。');
  this.assertAccount(tab.context);
  const context=tab.context,ses=context.session;
  let pending=this.pending.get(ses);if(!pending){pending=new Map();this.pending.set(ses,pending);}
  if(pending.has(target.id))return false;
  const token={};pending.set(target.id,token);this.messages.delete(tab);this.onChange();
  const assertCurrent=()=>{
   const current=storeInstallTarget(tab);
   if(this.closed||this.tabs.current()!==tab||!this.tabs.items.includes(tab)||tab.context!==context||!current||current.url!==target.url||current.id!==target.id)throw Error('扩展页面或浏览器连接已变化，本次安装已停止。');
   this.assertAccount(context);
  };
  try{
   assertCurrent();
   // Refresh inventory under the same session lock before deciding to install
   // or re-enable; another tab may have changed the extension in the meantime.
   const inventory=await this.manager.run(ses,{action:'list'},{assertCurrent});assertCurrent();
   if(inventory.error)throw Error(inventory.error);
   const installed=inventory.items.find(item=>item.id===target.id);
   const result=installed?.active?inventory:await this.manager.run(ses,installed?{action:'enable',id:target.id,enabled:true}:{action:'install',id:target.id},{assertCurrent});
   assertCurrent();
   this.messages.set(tab,{url:target.url,text:result.cancelled?'已取消安装。':'扩展已加载到当前云舱浏览器。请刷新需要使用扩展的网页。'});
   return !result.cancelled;
  }catch(error){this.messages.set(tab,{url:target.url,text:error.message||'安装失败，请重试。'});throw error;}
  finally{if(pending.get(target.id)===token)pending.delete(target.id);this.onChange();}
 }
 close(){this.closed=true;}
}
