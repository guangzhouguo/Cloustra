import type {BrowserLabOpenResult} from '../../shared/browser-lab';
type Popup={opener:unknown;location:{replace(url:string):void};close():void};
export type LabOpenOutcome={kind:'opened'}|({kind:'blocked'}&BrowserLabOpenResult);
export function validLaunch(value:BrowserLabOpenResult,now=Date.now()):boolean{
 try{const url=new URL(value.url);return url.origin==='https://124.222.223.85:8449'&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&/^#launch=[A-Za-z0-9_-]{43}$/.test(url.hash)&&Number.isFinite(Date.parse(value.expiresAt))&&Date.parse(value.expiresAt)>now+1000;}catch{return false;}
}
export async function openBrowserLab({post,openWindow,now=Date.now}:{post:(path:string,body:unknown)=>Promise<BrowserLabOpenResult>;openWindow:()=>Popup|null;now?:()=>number}):Promise<LabOpenOutcome>{
 let popup:Popup|null=null;
 try{popup=openWindow();if(popup)popup.opener=null;}catch{try{popup?.close();}catch{}popup=null;}
 try{const result=await post('/api/browser-lab/open',{});if(!validLaunch(result,now()))throw Error('打开链接已失效，请重新打开。');
  if(popup){try{popup.location.replace(result.url);return {kind:'opened'};}catch{try{popup.close();}catch{}}}
  return {kind:'blocked',...result};
 }catch(error){try{popup?.close();}catch{}throw error;}
}
