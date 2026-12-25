import {join,dirname} from 'node:path';
import {readFile,unlink} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {readConfig,armUpdate,launchWorker,withUpdateLock} from '../generated/windows-update-transaction.mjs';
import {exists,privateJSON,updateDirectory,atomicJSON,samePath} from '../generated/windows-update-files.mjs';

export async function pendingWindowsUpdate(host){
 const path=join(updateDirectory(host.dataDir),'ready.json');
 if(!await exists(path))return;
 const pending=await privateJSON(path),config=await readConfig(pending.configPath);
 if((config.channel??'development')!==host.channel||pending.id!==config.id||!samePath(config.install,dirname(dirname(host.root))))throw Error('待更新应用与当前安装不匹配。');
 return config;
}

export async function recoverWindowsUpdate({app,host,validationToken}){
 const path=join(updateDirectory(host.dataDir),'active.json');
 if(!await exists(path))return;
 const active=await privateJSON(path),config=await readConfig(join(active.directory,'config.json'));
 if((config.channel??'development')!==host.channel||!samePath(config.install,dirname(dirname(host.root))))throw Error('恢复事务与当前安装不匹配。');
 if(validationToken===config.validationToken&&active.phase==='validating')return config;
 await launchWorker(config,'recover');app.quit();return false;
}

export async function showValidatedWindow({app,browser,config}){
 const release=JSON.parse(await readFile(join(config.install,'resources/host/dist/server/release-info.json'),'utf8'));
 await atomicJSON(join(config.directory,'ui-ready.json'),{pid:process.pid,version:app.getVersion(),buildId:release.buildId});
 const activePath=join(updateDirectory(config.dataDir),'active.json');
 const deadline=Date.now()+120000;
 while(await exists(activePath)){
  const active=await privateJSON(activePath);
  if(active.phase==='restoring'){app.quit();return;}
  if(Date.now()>deadline){await launchWorker(config,'recover');app.quit();return;}
  await delay(300);
 }
 const result=await privateJSON(join(updateDirectory(config.dataDir),'last-result.json'));
 if(result.id!==config.id||result.phase!=='committed'){app.quit();return;}
 for(const tab of browser.tabs.items)if(tab.home&&tab.view&&!tab.view.webContents.isDestroyed())tab.view.webContents.reload();
 browser.window.show();browser.window.focus();
}

const localText=getBrowser=>(zh,en)=>getBrowser()?.language==='en'?en:zh;

function assertDocumentsSaved(getBrowser){
 const browser=getBrowser(),text=localText(getBrowser);
 if(!browser)throw Error(text('请等待云舱窗口准备就绪。','Wait for Cloustra to finish opening.'));
 const dirty=browser.tabs.items.flatMap(tab=>tab.documentTabs?.tabs??[]).filter(tab=>tab.dirty);
 if(dirty.length)throw Error(text('请先保存或关闭正在编辑的文档。','Save or close your edited documents first.'));
 if(browser.tabs.items.some(tab=>tab.taskId))throw Error(text('请先完成并关闭正在使用的任务浏览器。','Finish your tasks and close their browser tabs first.'));
}

// Both the online and prepared-file paths reach this point after confirmation.
export async function startPreparedWindowsUpdate({app,dialog,getBrowser,window,config}){
 const text=localText(getBrowser);
 assertDocumentsSaved(getBrowser);
 window.setEnabled(false);
 try{
  try{await armUpdate(config);}catch(error){
   if(error.code!=='UPDATE_BUSY')throw error;
   await launchWorker(config,'wait');
   await dialog.showMessageBox(window,{type:'info',
    message:text('更新助手正在等待任务完成。','Waiting for tasks to finish.'),
    detail:text('任务完成后将自动安装并重启，可从菜单取消待安装更新。','Cloustra will update and restart when tasks finish. You can cancel the pending update from the menu.')});
   return;
  }
  try{await launchWorker(config);}catch(error){await unlink(join(updateDirectory(config.dataDir),'active.json'));throw error;}
  app.quit();
 }finally{if(!window.isDestroyed())window.setEnabled(true);}
}

export function createWindowsUpdateActions({app,host,dialog,getBrowser}){
 let installing=false,timer;
 const root=updateDirectory(host.dataDir),text=localText(getBrowser);
 const label=()=>text('更新并重启…','Update and restart…');
 return {
  label:label(),
  watch(item){
   const refresh=async()=>{
    try{
     const pending=await pendingWindowsUpdate(host);
     item.label=!pending?label():await exists(join(pending.directory,'waiting.json'))
      ?text('等待任务完成后更新…','Waiting for tasks to finish…')
      :text('更新到 '+pending.version+' 并重启…','Update to '+pending.version+' and restart…');
    }catch{item.label=text('检查待安装更新…','Check pending update…');}
   };
   void refresh();timer=setInterval(()=>void refresh(),10000);timer.unref();
  },
  close(){clearInterval(timer);},
  async install(window){
   if(installing)return;installing=true;
   try{
    const config=await pendingWindowsUpdate(host);
    if(!config){
     const resultPath=join(root,'last-result.json');
     const result=await exists(resultPath)?await privateJSON(resultPath):undefined;
     const detail=result
      ?text('上次更新'+(result.phase==='committed'?'已完成':result.phase==='restored'?'已恢复原版本':'已取消')+'。'+(result.error??''),
       result.phase==='committed'?'The last update succeeded.':result.phase==='restored'?'The previous version was restored.':'The last update was canceled.')
      :host.channel==='stable'?text('请从应用菜单检查更新。','Check for updates from the app menu.')
       :text('本机构建和验证完成后，运行准备更新命令即可在此安装。','Prepare a verified local build to install it here.');
     await dialog.showMessageBox(window,{type:'info',title:text('云舱更新','Cloustra update'),message:text('当前没有已准备好的 Windows 更新。','No Windows update is ready to install.'),detail});return;
    }
    assertDocumentsSaved(getBrowser);
    const choice=await dialog.showMessageBox(window,{type:'question',title:text('更新云舱','Update Cloustra'),
     message:text('更新到 '+config.version,'Update to '+config.version),
     detail:text('请保存网页中正在填写的内容。云舱将自动备份、退出并安装，完成后重新打开。有后台任务时会等待其完成，校验失败时恢复之前的版本。','Save your web forms. Cloustra will wait for tasks to finish, back up your data, install the update and restart. If verification fails, it will restore the previous version.'),
     buttons:[text('更新并重启','Update and restart'),text('稍后','Later')],defaultId:0,cancelId:1,noLink:true});
    if(choice.response===0)await startPreparedWindowsUpdate({app,dialog,getBrowser,window,config});
   }catch(error){await dialog.showMessageBox(window,{type:'error',title:text('更新暂未开始','Update did not start'),message:text(error.message,'Save your work and try the pending update again.')});}
   finally{installing=false;}
  },
  async cancel(window){
   if(installing)return;
   try{
    await withUpdateLock(root,async()=>{
     if(await exists(join(root,'active.json')))throw Error('安装已经开始，请等待更新完成。');
     const path=join(root,'ready.json');if(await exists(path))await unlink(path);
    });
    await dialog.showMessageBox(window,{message:text('已取消待安装更新。','Pending update canceled.'),detail:text('暂存文件和验证记录保留在本机。','Staged files and verification records remain on this computer.')});
   }catch(error){await dialog.showMessageBox(window,{type:'error',message:text(error.message,'Unable to cancel. The update may already be running.')});}
  },
 };
}
