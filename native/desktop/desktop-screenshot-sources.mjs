/** Native desktop sources are local to this computer, independent of website tabs. */
export class DesktopScreenshotSources {
 constructor({desktopCapturer,screen,systemPreferences,captureFrame,closeCapture,platform=process.platform}){Object.assign(this,{desktopCapturer,screen,systemPreferences,captureFrame,closeCapture,platform});}
 assertPermission(afterCapture=false){
  const status=this.platform==='darwin'?this.systemPreferences.getMediaAccessStatus('screen'):'granted';
  if(this.platform==='darwin'&&(['denied','restricted'].includes(status)||afterCapture&&status!=='granted'))throw Object.assign(Error('请在系统设置 → 隐私与安全性 → 屏幕录制中允许云舱，然后重新打开云舱。'),{code:'SCREEN_PERMISSION'});
 }
 displayAtPointer(){return this.screen.getDisplayNearestPoint(this.screen.getCursorScreenPoint());}
 async currentScreen(display){
  this.assertPermission();
  const thumbnailSize=this.captureFrame?{width:0,height:0}:{width:Math.ceil(display.size.width*display.scaleFactor),height:Math.ceil(display.size.height*display.scaleFactor)};
  let sources;
  try{sources=await this.desktopCapturer.getSources({types:['screen'],thumbnailSize,fetchWindowIcons:false});}
  catch(error){this.assertPermission(true);throw Error('无法读取当前屏幕，请检查屏幕捕获权限后重试。',{cause:error});}
  this.assertPermission(!this.captureFrame);
  const monitors=sources.filter(source=>source.id.startsWith('screen:'));
  const displays=this.screen.getAllDisplays();
  const onlyDisplay=displays.length===1&&displays[0].id===display.id;
  const source=monitors.find(item=>item.display_id===String(display.id))
   ??(onlyDisplay&&monitors.length===1&&!monitors[0].display_id?monitors[0]:undefined);
  if(!source)throw Error('未能识别鼠标所在的屏幕，请确认该显示器已连接并允许屏幕捕获后重试。');
  let image;
  try{image=this.captureFrame?await this.captureFrame(source):source.thumbnail;}
  catch(error){this.assertPermission(true);throw error;}
  this.assertPermission(true);
  if(image.isEmpty())throw Error('当前屏幕画面为空，请重新截图。');
  return {image,title:display.label||source.name||'当前屏幕',bounds:display.bounds};
 }
 close(){this.closeCapture?.();}
}

export const SCREENSHOT_SHORTCUT='CommandOrControl+Alt+A';
export function bindScreenshotShortcut({globalShortcut,run,onError=()=>{}}){
 let registered=false;
 try{registered=globalShortcut.register(SCREENSHOT_SHORTCUT,()=>{void Promise.resolve().then(run).catch(onError);});}catch{}
 return {get registered(){return registered;},close(){if(registered){globalShortcut.unregister(SCREENSHOT_SHORTCUT);registered=false;}}};
}
