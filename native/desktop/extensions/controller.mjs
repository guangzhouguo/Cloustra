import {BrowserExtensionManager} from './manager.mjs';
import {permittedStoreURL} from './store.mjs';
import {documentTabCaller} from '../document-tabs.mjs';
import {StoreExtensionInstaller} from './store-install.mjs';
import {bindExtensionPopup} from './popup.mjs';
export function registerBrowserExtensions({ipc,tabs,home,profile,dialog,window,BrowserWindow,netRequest,assertAccount=()=>{},openWebsite,onChange=()=>{}}){
 const manager=new BrowserExtensionManager({profile,request:netRequest,confirm:async(kind,item)=>{
  const install=kind!=='uninstall',verb=kind==='update'?'更新':kind==='rollback'?'恢复':install?'安装':'卸载';const result=await dialog.showMessageBox(window,{type:'question',title:verb+'浏览器扩展',message:verb+' '+item.name+' '+item.version,
   detail:install?`扩展 ID：${item.id}\n申请权限与网站范围：\n${item.permissions.join('\n')||'未声明额外权限'}\n可选权限与网站范围：\n${item.optionalPermissions?.join('\n')||'无'}\n\n${item.warnings.join('\n')}\n仅在当前桌面客户端的网页会话中生效；Electron 不能保证兼容所有扩展。`:'将从当前网页会话移除此扩展。',buttons:['取消',verb+'扩展'],defaultId:0,cancelId:0,noLink:true});return result.response===1;
 }});
 const storeInstaller=new StoreExtensionInstaller({manager,tabs,assertAccount,onChange});
 ipc.handle('browser-extensions:action',async(event,request)=>{
  const tab=documentTabCaller(event,tabs,home()),context=tab.context;assertAccount(context);
  const assertCurrent=()=>{if(documentTabCaller(event,tabs,home())!==tab||tab.context!==context||context?.outdated)throw Error('浏览器连接已变化，请重新打开插件中心。');assertAccount(context);};
  if(!context?.session||!request||typeof request!=='object'||Array.isArray(request))throw Error('扩展操作无效。');
  if(request.action==='store'){if(!permittedStoreURL(request.url))throw Error('仅允许打开 Chrome 官方扩展商店。');await openWebsite(request.url,tab);return true;}
  if(['popup','options'].includes(request.action)){
   const url=await manager.page(context.session,request.id,request.action);assertCurrent();
   const popup=new BrowserWindow({parent:window,width:480,height:640,title:'浏览器扩展',webPreferences:{session:context.session,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
   bindExtensionPopup(popup.webContents,url,href=>{
    try{
     assertCurrent();
     if(!context.session.extensions.getExtension(request.id))throw Error('此扩展已停用。');
     openWebsite(href,tab);
     if(request.action==='popup')setImmediate(()=>{if(!popup.isDestroyed())popup.close();});
     window.focus();
    }catch(error){dialog.showErrorBox('无法打开扩展链接',error.message);}
   });
   await popup.loadURL(url);return true;
  }
  const result=await manager.run(context.session,request,{assertCurrent});assertCurrent();onChange();return {...result,scope:context.mode==='connected'?'当前客户端 · '+(context.target?.name||'连接设备网页会话'):'当前客户端 · 本机网页会话'};
 });
 return {storeStatus:tab=>storeInstaller.status(tab),installCurrent:request=>storeInstaller.installCurrent(request),initialize:ses=>manager.serialized(ses,()=>manager.initialize(ses)),close:()=>{storeInstaller.close();ipc.removeHandler('browser-extensions:action');}};
}
