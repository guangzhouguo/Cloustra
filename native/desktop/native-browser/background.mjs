import {BrowserWindow} from 'electron';
import {websitePreferences} from '../engine.mjs';
const allowed=value=>{try{const url=new URL(value);return value==='about:blank'||['http:','https:'].includes(url.protocol)&&!url.username&&!url.password;}catch{return false;}};
/** A private Chromium target, never a desktop tab or a picture transport. */
export function backgroundWebsite(session,onPopup){
 const preferences={...websitePreferences(session),offscreen:true,backgroundThrottling:false};
 const own=(window,initialURL)=>{
  window.webContents.setAudioMuted(true);window.webContents.setBackgroundThrottling(false);
  const value={view:window,initialURL,close:()=>{if(!window.isDestroyed())window.destroy();}};
  window.webContents.setWindowOpenHandler(details=>allowed(details.url)?{action:'allow',overrideBrowserWindowOptions:{show:false,frame:false,webPreferences:preferences}}:{action:'deny'});
  window.webContents.on('did-create-window',(child,details)=>onPopup(value,own(child,details.url)));
  return value;
 };
 return own(new BrowserWindow({show:false,frame:false,width:1280,height:900,webPreferences:preferences}));
}
