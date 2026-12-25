import {SurfaceController} from '../../src/client/chrome-browser/surface-frame';
import {readBrowserStream} from '../../src/client/chrome-browser/live-stream';
import type {BrowserStreamScope} from '../../src/shared/browser-stream';
import {NativeDirectBusinessPeer} from '../../src/client/direct-business-peer';

let scope=(window as any).__standaloneScope as BrowserStreamScope,abort=new AbortController();
const events:string[]=[];(window as any).__streamEvents=events;
let peer:NativeDirectBusinessPeer|undefined;
if((window as any).__standaloneDirect){peer=new NativeDirectBusinessPeer({signal:async(path,method,body)=>{const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return response.status===204?undefined:response.json();},onFailure:error=>{(window as any).__streamError=String(error);},onEvent:()=>{}});await peer.start();}
const surface=new SurfaceController({onAction:()=>{},onResync:()=>events.push('resync'),onResource:()=>{}});
await surface.mount(document.querySelector('iframe')!);
surface.snapshot({documentId:scope.documentId,revision:0,url:'about:blank',title:'loading',nodes:[{id:1,tag:'body'}],projection:{localScroll:true,canonical:false}});
void readBrowserStream(scope,{afterRevision:0,cursor:0},{onData:({payload,scope:nextScope})=>{
 events.push(payload.kind);
 if(payload.kind==='navigation'){scope=nextScope;surface.snapshot({documentId:scope.documentId,revision:0,url:'about:blank',title:'loading',nodes:[{id:1,tag:'body'}],projection:{localScroll:true,canonical:false}});}
 else if(payload.kind==='snapshot')surface.snapshot(payload.snapshot);
 else if(payload.kind==='delta')for(const delta of payload.changes)surface.patch(delta);
 else if(payload.kind==='preview')surface.network({version:1,documentId:scope.documentId,cursor:payload.cursor,events:[payload.event],more:false});
},onMetrics:value=>{(window as any).__streamMetrics=value;}},abort.signal,peer?()=>Object.assign(peer!.openBrowser(()=>{}),{transport:'direct'}):undefined).catch(error=>{(window as any).__streamError=String(error);});
window.addEventListener('pagehide',()=>{abort.abort();peer?.close();surface.dispose();});
