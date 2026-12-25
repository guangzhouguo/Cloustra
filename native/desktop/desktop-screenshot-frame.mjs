import {fileURLToPath} from 'node:url';

const frameURL=new URL('./desktop-screenshot-frame.html',import.meta.url);
/** A one-frame stream keeps native window dimensions instead of enlarging thumbnails. */
export class DesktopScreenshotFrame {
 constructor({BrowserWindow,session,imageFromPNG,timeoutMs=0}){Object.assign(this,{BrowserWindow,session,imageFromPNG,timeoutMs});}
 async capture(source){
  if(this.closed||this.active)throw Error('系统截图正在处理中，请稍候。');
  const session=this.session.fromPartition('cloustra-private-screenshot-frame');
  const window=new this.BrowserWindow({show:false,width:1,height:1,skipTaskbar:true,webPreferences:{session,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false}});
  this.active=window;const contents=window.webContents;let timer;
  const owns=frame=>!this.closed&&!window.isDestroyed()&&frame===contents.mainFrame&&frame.url===frameURL.href;
  session.setDisplayMediaRequestHandler((request,callback)=>callback(owns(request.frame)&&request.videoRequested&&!request.audioRequested?{video:source}:null));
  session.setPermissionCheckHandler((caller,permission)=>caller===contents&&permission==='display-capture');
  session.setPermissionRequestHandler((caller,permission,callback)=>callback(caller===contents&&permission==='display-capture'));
  contents.setWindowOpenHandler(()=>({action:'deny'}));contents.on('will-navigate',event=>event.preventDefault());
  try{
   await window.loadFile(fileURLToPath(frameURL));
   // System consent belongs to the user; the renderer times only frame delivery after consent.
   const frame=contents.executeJavaScript('window.captureDesktopFrame()',true);
   const data=await (this.timeoutMs>0?Promise.race([frame,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('读取窗口画面超时，请显示该窗口后重试。')),this.timeoutMs);})]):frame);
   if(typeof data!=='string'||!data.startsWith('data:image/png;base64,')||data.length>90*1024*1024)throw Error('系统没有返回有效的截图画面。');
   const image=this.imageFromPNG(Buffer.from(data.slice('data:image/png;base64,'.length),'base64'));
   if(image.isEmpty())throw Error('窗口画面为空，请显示该窗口后重试。');
   return image;
  }catch(error){throw Error('无法读取系统画面，请确认屏幕捕获权限，并显示目标窗口后重试。',{cause:error});
  }finally{
   clearTimeout(timer);session.setDisplayMediaRequestHandler(null);session.setPermissionCheckHandler(()=>false);session.setPermissionRequestHandler((_caller,_permission,callback)=>callback(false));
   if(!window.isDestroyed())window.destroy();if(this.active===window)this.active=null;
  }
 }
 close(){this.closed=true;if(this.active&&!this.active.isDestroyed())this.active.destroy();}
}
