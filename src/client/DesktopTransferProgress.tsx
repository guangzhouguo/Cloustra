import {useEffect} from 'react';
import {directBrowserScope} from './message-route';
import {getRemoteTransfers,subscribeRemoteTransfers} from './remote-transport';

interface ConsoleTransferProgress {name:string;percent:number|null;kind?:'upload'}

declare global {
 interface Window {
  cloustraConsoleDownloads?:{uploads?:true;report(source:string,rows:ConsoleTransferProgress[]):Promise<void>};
 }
}

export function consoleDownloadBridge(){
 if(typeof window==='undefined')return;
 try{return window.top?.cloustraConsoleDownloads;}catch{return;}
}

export function transferPercent(loaded:number,total:number){
 return total>0?Math.max(0,Math.min(100,Math.floor(loaded/total*100))):null;
}

export function DesktopTransferProgress(){
 useEffect(()=>{
  const bridge=consoleDownloadBridge();
  if(!bridge)return;
  const source=crypto.randomUUID();
  let timer:number|undefined,previous='[]';
  const clear=()=>{window.clearTimeout(timer);timer=undefined;if(previous==='[]')return;previous='[]';void bridge.report(source,[]).catch(()=>{});};
  const report=()=>{
   timer=undefined;
   const scope=directBrowserScope();
   const rows=getRemoteTransfers().filter(row=>row.scope===scope&&(row.kind==='download'||bridge.uploads&&!row.threadId)).slice(-10)
    .map((row):ConsoleTransferProgress=>{
     const name=row.name.slice(0,240),percent=transferPercent(row.loaded,row.total);
     if(row.kind==='download')return {name,percent};
     return {name,percent:row.loaded>0&&percent!==null?Math.min(99,percent):null,kind:'upload'};
    });
   const next=JSON.stringify(rows);
   if(next===previous)return;
   previous=next;
   void bridge.report(source,rows).catch(()=>{if(previous===next)previous='';});
  };
  const unsubscribe=subscribeRemoteTransfers(()=>{
   if(timer===undefined)timer=window.setTimeout(report,250);
  });
  report();
  window.addEventListener('pagehide',clear);
  window.addEventListener('pageshow',report);
  return ()=>{
   unsubscribe();
   window.removeEventListener('pagehide',clear);
   window.removeEventListener('pageshow',report);
   clear();
  };
 },[]);
 return null;
}
