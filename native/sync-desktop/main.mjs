import {app,BrowserWindow,ipcMain,dialog,session,Tray,Menu} from 'electron';
import {join,dirname,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {FileSyncManager} from './generated/sync-manager.mjs';

const root=dirname(fileURLToPath(import.meta.url));
app.setName('云舱同步助手·开发版');
const explicitProfile=process.argv.find(arg=>arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
if(explicitProfile){if(!isAbsolute(explicitProfile))throw Error('The explicit profile must be an absolute path');app.setPath('userData',explicitProfile);}
let window,manager,tray,closing=false,connection,loginWindow,timer;
function homeURL(value){const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('请输入正常 HTTPS 电脑入口。');if(!url.pathname.endsWith('/'))url.pathname+='/';return url;}
const relevant=cookie=>cookie.httpOnly&&cookie.secure&&/^__Host-(?:butler-(?:public|session)|cloustra-account)$/.test(cookie.name);
async function cookies(context){return (await context.session.cookies.get({url:context.home.href})).filter(relevant).map(cookie=>`${cookie.name}=${cookie.value}`).join('; ');}
function publish(){if(window&&!window.isDestroyed())window.webContents.send('sync:state',{...manager.list(),connected:!!connection?.credentials,home:connection?.home.href??''});}
async function credentials(){
 if(!connection)throw Error('请先打开主机并登录。');const cookie=await cookies(connection);if(!cookie)throw Error('请先在主机页面登录或完成设备配对。');
 const response=await connection.session.fetch(new URL('api/files/sync/session',connection.home).href,{redirect:'error',headers:{Origin:connection.home.origin},signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('主机未确认同步授权，请核对登录和主机版本。');const value=await response.json();if(value.protocol!==1||typeof value.csrfToken!=='string')throw Error('请更新主机的同步服务。');
 connection.credentials={cookie,csrfToken:value.csrfToken};return connection.credentials;
}
async function openLogin(value){
 const home=homeURL(value);if(loginWindow&&!loginWindow.isDestroyed())loginWindow.close();
 const partition='persist:cloustra-sync-'+createHash('sha256').update(home.href).digest('hex').slice(0,20),control=session.fromPartition(partition);connection={home,session:control};
 control.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));control.setPermissionCheckHandler(()=>false);
 control.webRequest.onBeforeSendHeaders((details,callback)=>{const url=new URL(details.url);callback({requestHeaders:{...details.requestHeaders,...(url.origin===home.origin?{'X-Cloustra-Account':'1'}:{})}});});
 loginWindow=new BrowserWindow({parent:window,width:1060,height:820,title:'登录自己的云舱主机',webPreferences:{session:control,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
 loginWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));loginWindow.webContents.on('will-navigate',(event,url)=>{try{if(new URL(url).origin!==home.origin)event.preventDefault();}catch{event.preventDefault();}});
 const own=connection;control.cookies.on('changed',async(_event,cookie)=>{if(!relevant(cookie)||own!==connection||!own.credentials)return;const current=await cookies(own);if(current!==own.credentials.cookie){await manager.lockTarget(own.home.href);own.credentials=undefined;publish();}});
 await loginWindow.loadURL(home.href);publish();return {opened:true};
}
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{window?.show();window?.focus();});
 app.on('window-all-closed',()=>{if(!tray&&!closing)app.quit();});
 app.on('before-quit',event=>{if(closing)return;event.preventDefault();closing=true;clearInterval(timer);void Promise.resolve(manager?.close()).finally(()=>app.exit());});
 void app.whenReady().then(async()=>{app.userAgentFallback=app.userAgentFallback.replace(/[^\x20-\x7e]/g,'');
 manager=new FileSyncManager(app.getPath('userData'));
 window=new BrowserWindow({width:960,height:820,minWidth:640,minHeight:560,title:'云舱同步助手·开发版',webPreferences:{preload:join(root,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());
 const shellURL=pathToFileURL(join(root,'shell.html')).href;
 ipcMain.handle('sync:action',async(event,{action,input})=>{
  if(event.sender!==window.webContents||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==shellURL)throw Error('未授权的同步管理页面。');
  if(action==='state'){publish();return manager.list();}
  if(action==='login')return openLogin(input.home);
  if(action==='connect'){await credentials();const response=await connection.session.fetch(new URL('api/files?view=files',connection.home).href,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('目标文件库不可用。');const value=await response.json();publish();return {home:connection.home.href,folders:value.items.filter(item=>item.kind==='folder').map(({id,name})=>({id,name}))};}
  if(action==='folders'){
   await credentials();const query=new URLSearchParams({view:'files',offset:String(Math.max(0,Math.min(1000000,Number(input?.offset)||0)))});
   if(input?.parentId){if(!/^[a-f0-9-]{36}$/i.test(input.parentId))throw Error('目标目录无效。');query.set('parentId',input.parentId);}
   const response=await connection.session.fetch(new URL('api/files?'+query,connection.home).href,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw Error('目标目录不可用。');const value=await response.json();return {items:value.items.filter(item=>item.kind==='folder').map(({id,name})=>({id,name})),breadcrumbs:value.breadcrumbs,nextOffset:value.nextOffset};
  }
  if(action==='create'){
   const auth=await credentials(),selected=await dialog.showOpenDialog(window,{title:'选择此电脑要备份或同步的文件夹',properties:['openDirectory']});if(selected.canceled)return {cancelled:true};
   const result=await manager.create({requestId:input.requestId,name:input.name,sourcePath:selected.filePaths[0],remoteUrl:connection.home.href,targetName:new URL(connection.home).hostname,credentials:auth,mode:input.mode,source:input.source??'folder',...(input.rootId?{rootId:input.rootId}:{}),history:input.history});publish();return result;
  }
  if(action==='update'){const result=await manager.update(input.id,input.body);publish();return result;}
  if(action==='reauthorize'){const task=manager.list().tasks.find(task=>task.id===input.id);if(!task||task.remoteUrl!==connection?.home.href)throw Error('请先登录原目标主机。');const result=await manager.reauthorize(task.id,{requestId:input.requestId,credentials:await credentials()});publish();return result;}
  throw Error('不支持的同步操作。');
 });
 try{tray=new Tray(join(root,'icon.png'));tray.setToolTip('云舱同步助手');tray.setContextMenu(Menu.buildFromTemplate([{label:'打开同步助手',click:()=>window.show()},{label:'暂停所有任务',click:async()=>{for(const task of manager.list().tasks)await manager.update(task.id,{requestId:randomUUID(),paused:true});publish();}},{label:'退出同步助手',click:()=>app.quit()}]));tray.on('click',()=>window.show());window.on('close',event=>{if(!closing){event.preventDefault();window.hide();}});}catch{/* Without a system tray, closing the window exits and stops this worker. */}
 await window.loadFile(join(root,'shell.html'));timer=setInterval(publish,2000);timer.unref();publish();
 }).catch(error=>{console.error(error);app.exit(1);});
}
