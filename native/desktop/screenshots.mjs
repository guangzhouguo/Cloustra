import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const previewURL=new URL('./screenshot.html',import.meta.url);
const preload=fileURLToPath(new URL('./screenshot-preload.cjs',import.meta.url));
const filename=()=>{
 const now=new Date(),pad=value=>String(value).padStart(2,'0');
 return `云舱截图-${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`;
};

/** Screenshot bytes remain on this computer; previews alone receive the private IPC. */
export class ScreenshotController {
 constructor({language=()=>'zh-CN',window,tabs,BrowserWindow,ipc,dialog,writeClipboardPNG,downloadsPath,imageFromPNG,desktopSources,blocked=()=>false,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),onChange=()=>{}}){
  Object.assign(this,{language,window,tabs,BrowserWindow,ipc,dialog,writeClipboardPNG,downloadsPath,imageFromPNG,desktopSources,blocked,wait,onChange});
  ipc.handle('screenshot:action',async(event,action)=>{
   const contents=this.preview?.webContents;
   if(!contents||contents.isDestroyed()||event.sender!==contents||event.senderFrame!==contents.mainFrame||event.senderFrame.url!==previewURL.href)throw Error('Untrusted screenshot caller');
   try{return await this.perform(action);}catch(error){return {error:error.message};}
  });
 }
 get opened(){return !!(this.capturing||this.preview&&!this.preview.isDestroyed());}
 get systemAvailable(){return !this.blocked()&&!!this.desktopSources&&!this.closed&&!this.capturing&&!this.window.isDestroyed();}
 beginSystem(){
  if(!this.systemSession)this.systemSession={visible:this.window.isVisible(),focused:this.window.isFocused(),minimized:this.window.isMinimized()};
 }
 restoreOwner(){
  const previous=this.systemSession;this.systemSession=null;
  if(!previous||this.window.isDestroyed()||this.closed)return;
  if(previous.visible&&!previous.minimized){if(previous.focused)this.window.show();else if(!this.window.isVisible())this.window.showInactive();}
 }
 disposePreview(preview){
  if(this.preview!==preview)return;
  this.preview=null;this.capture=null;this.restoreOwner();this.onChange();
 }
 async showSystemWindow(capture){
  this.capture=capture;
  const bounds=capture?.bounds,overlay=!!bounds;
  const fullscreen=overlay&&process.platform==='linux';
  const preview=new this.BrowserWindow({show:false,title:this.language()==='en'?'Screen capture · Cloustra':'系统截图 · 云舱',...(overlay?{...bounds,frame:false,resizable:fullscreen,movable:false,fullscreenable:fullscreen,alwaysOnTop:true,skipTaskbar:true,hasShadow:false,enableLargerThanScreen:true}:{width:1000,height:760,minWidth:520,minHeight:360}),backgroundColor:'#f5f7f4',autoHideMenuBar:true,webPreferences:{preload,additionalArguments:['--cloustra-language='+this.language()],nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
  this.preview=preview;
  preview.webContents.setWindowOpenHandler(()=>({action:'deny'}));preview.webContents.on('will-navigate',event=>event.preventDefault());
  preview.once('closed',()=>this.disposePreview(preview));
  if(overlay){preview.setAlwaysOnTop(true,'screen-saver');preview.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});}
  try{await preview.loadFile(fileURLToPath(previewURL));if(!this.closed&&!preview.isDestroyed()){preview.show();if(fullscreen)preview.setFullScreen(true);preview.focus();}}
  catch(error){if(!preview.isDestroyed())preview.destroy();throw error;}
 }
 captureResult(result){
  const png=result.image.toPNG();
  if(!png.length||png.length>64*1024*1024)throw Error('系统截图图像过大或不可用，请重新选择。');
  return {...result,png,name:filename()};
 }
 async openSystem(){
  if(this.closed)return;
  if(this.capturing)return;
  if(this.preview&&!this.preview.isDestroyed()){this.preview.show();this.preview.focus();return;}
  this.checkLogin();
  if(!this.systemAvailable)throw Error('此版本暂不支持系统截图，请更新云舱桌面端。');
  this.capturing=true;this.beginSystem();this.onChange();
  try{
   const display=this.desktopSources.displayAtPointer();
   // Let the invoking menu close before freezing the visible desktop.
   await this.wait(180);
   if(this.closed)return;
   this.checkLogin();
   const result=await this.desktopSources.currentScreen(display);
   this.checkLogin();
   if(!this.closed)await this.showSystemWindow(this.captureResult(result));
  }catch(error){this.restoreOwner();if(!this.closed)throw error;}
  finally{this.capturing=false;this.onChange();}
 }
 checkLogin(){
  if(this.blocked())throw Error('请先关闭密码串，再截取屏幕。');
  if(this.tabs.current?.()?.taskLogin)throw Error('请先离开代填登录页，再截取屏幕。');
 }
 get available(){
  const tab=this.tabs.current(),contents=tab?.view?.webContents;
  return !this.blocked()&&!this.closed&&!this.capturing&&!this.window.isDestroyed()&&!this.tabs.hidden&&!tab?.taskLogin&&!!tab?.view?.getVisible()&&!!contents&&!contents.isDestroyed();
 }
 async open(){
  if(this.closed)return;
  if(this.preview&&!this.preview.isDestroyed()){this.preview.show();this.preview.focus();return;}
  if(this.capturing)return;
  if(!this.available)throw Error('请先打开并显示要截图的页面。');
  const tab=this.tabs.current(),view=tab.view,contents=view.webContents,url=contents.getURL();
  this.capturing=true;this.onChange();
  let preview;
  try{
   let image;
   try{image=await contents.capturePage();}catch{throw Error('截图失败，请确认页面正常显示后重试。');}
   if(this.closed||this.window.isDestroyed())return;
   if(this.blocked()||tab.taskLogin||this.tabs.current()!==tab||tab.view!==view||contents.isDestroyed()||contents.getURL()!==url||this.tabs.hidden||!view.getVisible())throw Error('当前页面已变化，请重新截图。');
   if(image.isEmpty())throw Error('未能取得页面图像，请等待页面显示后重试。');
   const png=image.toPNG();
   if(!png.length||png.length>64*1024*1024)throw Error('页面图像过大或不可用，请缩小窗口后重试。');
   this.capture={image,png,title:contents.getTitle()||'当前页面',name:filename()};
   preview=new this.BrowserWindow({parent:this.window,modal:true,show:false,width:920,height:720,minWidth:520,minHeight:360,title:this.language()==='en'?'Screenshot preview · Cloustra':'截图预览 · 云舱',autoHideMenuBar:true,backgroundColor:'#f5f7f4',webPreferences:{preload,additionalArguments:['--cloustra-language='+this.language()],nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
   this.preview=preview;
   preview.webContents.setWindowOpenHandler(()=>({action:'deny'}));
   preview.webContents.on('will-navigate',event=>event.preventDefault());
   preview.once('closed',()=>this.disposePreview(preview));
   await preview.loadFile(fileURLToPath(previewURL));
   if(!this.closed&&!preview.isDestroyed())preview.show();
  }catch(error){
   if(preview&&!preview.isDestroyed())preview.destroy();
   this.capture=null;
   if(!this.closed)throw error;
  }finally{this.capturing=false;this.onChange();}
 }
 selectedImage(capture,rect){
  if(rect===undefined)return capture;
  // Decode the PNG at scale 1: capturePage images can otherwise use Retina DIPs.
  const source=capture.pixelImage??=this.imageFromPNG(capture.png),size=source.getSize();
  if(!rect||typeof rect!=='object'||Array.isArray(rect)||Object.keys(rect).length!==4||!['x','y','width','height'].every(key=>Number.isSafeInteger(rect[key]))||rect.x<0||rect.y<0||rect.width<1||rect.height<1||rect.x+rect.width>size.width||rect.y+rect.height>size.height)throw Error('截图区域无效，请重新框选。');
  const image=source.crop(rect);
  if(image.isEmpty())throw Error('截图区域为空，请重新框选。');
  return {image,png:image.toPNG()};
 }
 async perform(request){
  const action=typeof request==='string'?request:request?.action;
  const preview=this.preview,capture=this.capture;
  if(!preview||preview.isDestroyed())throw Error('截图预览已关闭，请重新截图。');
  if(action==='state')return {phase:'crop',system:!!this.systemSession,overlay:!!capture?.bounds,selectAll:!!this.systemSession,canSelectRegion:true,dataURL:'data:image/png;base64,'+capture.png.toString('base64'),title:capture.title,...capture.image.getSize()};
  if(action==='close'){preview.close();return {};}
  if((action==='copy'||action==='save')&&typeof request==='object'&&request.rect===undefined)throw Error('截图区域无效，请重新框选。');
  if(action==='copy'){
   const selected=this.selectedImage(capture,typeof request==='object'?request.rect:undefined);
   try{await this.writeClipboardPNG(selected.png);}catch{throw Error('无法复制图片，请重试或保存为 PNG。');}
   return {message:'已复制图片，可粘贴到聊天或其他应用。'};
  }
  if(action!=='save')throw Error('不支持的截图操作。');
  if(this.saving)throw Error('正在保存截图，请稍候。');
  const selected=this.selectedImage(capture,typeof request==='object'?request.rect:undefined);
  this.saving=true;
  try{
   const result=await this.dialog.showSaveDialog(preview,{title:this.language()==='en'?'Save screenshot':'保存截图',defaultPath:join(this.downloadsPath(),capture.name),buttonLabel:this.language()==='en'?'Save PNG':'保存 PNG',filters:[{name:'PNG 图片',extensions:['png']}],properties:['showOverwriteConfirmation','createDirectory']});
   if(result.canceled||!result.filePath||this.closed||this.preview!==preview||preview.isDestroyed())return {canceled:true};
   try{await writeFile(result.filePath,selected.png,{mode:0o600});}catch{throw Error('保存失败，请检查目标位置的写入权限后重试。');}
   return {message:'已保存到 '+result.filePath};
  }finally{this.saving=false;}
 }
 close(){
  if(this.closed)return;
  this.closed=true;this.ipc.removeHandler('screenshot:action');
  if(this.preview&&!this.preview.isDestroyed())this.preview.destroy();
  this.preview=null;this.capture=null;this.desktopSources?.close?.();this.systemSession=null;
 }
}
