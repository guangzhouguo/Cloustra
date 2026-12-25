import type {BrowserPluginOpenResult} from '../../shared/browser-plugin';
type Popup={opener:unknown;location:{replace(url:string):void};close():void};
export type PluginOpenOutcome={kind:'opened'}|({kind:'blocked'}&BrowserPluginOpenResult);
export function validLaunch(value:BrowserPluginOpenResult,origin:string,now=Date.now()):boolean{
 try{const url=new URL(value.url);return url.origin===origin&&url.protocol==='https:'&&new URL(origin).hostname.startsWith('browser.')&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&/^#launch=[A-Za-z0-9_-]{43}$/.test(url.hash)&&Number.isFinite(Date.parse(value.expiresAt))&&Date.parse(value.expiresAt)>now+1000;}catch{return false;}
}
export async function openBrowserPlugin({origin,post,openWindow,now=Date.now}:{origin:string;post:(path:string,body:unknown)=>Promise<BrowserPluginOpenResult>;openWindow:()=>Popup|null;now?:()=>number}):Promise<PluginOpenOutcome>{
 let popup:Popup|null=null;
 try{popup=openWindow();if(popup)popup.opener=null;}catch{try{popup?.close();}catch{}popup=null;}
 try{const result=await post('/api/browser-plugin/open',{});if(!validLaunch(result,origin,now()))throw Error('打开链接已失效，请重新打开。');
  if(popup){try{popup.location.replace(result.url);return {kind:'opened'};}catch{try{popup.close();}catch{}}}
  return {kind:'blocked',...result};
 }catch(error){try{popup?.close();}catch{}throw error;}
}
