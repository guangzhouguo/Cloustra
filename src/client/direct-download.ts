import {uiText} from './language';
import {computerAssetUrl,computerBasePath} from './computer-scope';
import type {RemoteFile} from './remote-transport-types';
const SMALL_FILE_BYTES=1024*1024, BLOCK_BYTES=65536;
function downloadLink(url:string,name:string){const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();}
/** Resolves only this computer's immutable build, never a root-scoped worker. */
function downloadScope():URL {
 const path=computerAssetUrl('/tools/direct-download/1/');
 if(computerBasePath()&&!path.includes('/_client/'))throw Error('当前界面缺少固定构建号，请刷新后重试。');
 return new URL(path,location.origin);
}
async function activeWorker(scope:URL):Promise<ServiceWorker> {
 if(!navigator.serviceWorker)throw Error('此浏览器不支持流式保存，请使用支持的浏览器。');
 const registration=await navigator.serviceWorker.register(new URL('worker.js',scope),{scope:scope.href,updateViaCache:'none'});
 const worker=registration.active??registration.installing??registration.waiting;
 if(!worker)throw Error('下载服务未能启动。');
 if(worker.state==='activated')return worker;
 return new Promise((resolve,reject)=>{
  const check=()=>{if(worker.state==='activated'){cleanup();resolve(worker);}else if(worker.state==='redundant'){cleanup();reject(Error('下载服务启动失败。'));}};
  const timeout=setTimeout(()=>{cleanup();reject(Error('下载服务启动超时。'));},15000);
  const cleanup=()=>{clearTimeout(timeout);worker.removeEventListener('statechange',check);};worker.addEventListener('statechange',check);check();
 });
}
/** Completion means all verified bytes reached the browser's native download sink.
 * The browser owns its final save UI/disk commit; failures never switch transport. */
export async function saveRemoteFile(file:RemoteFile,signal:AbortSignal):Promise<void>{
 const reader=file.stream.getReader();let iframe:HTMLIFrameElement|undefined,port:MessagePort|undefined,timer:ReturnType<typeof setTimeout>|undefined,pulse:ReturnType<typeof setInterval>|undefined;
 let fail:(error:unknown)=>void=()=>{},aborted=false,cleanupStarted=false;
 // Remote snapshot release may outlive a disconnected peer. Start it once,
 // handle late rejection, and never hold local cancellation/cleanup behind it.
 const cleanup=(reason?:unknown)=>{if(cleanupStarted)return;cleanupStarted=true;void reader.cancel(reason).catch(()=>{});void file.cancel(reason).catch(()=>{});};
 const cancel=()=>{aborted=true;const reason=signal.reason??new DOMException('下载已取消。','AbortError');port?.postMessage({type:'cancel'});cleanup(reason);fail(reason);};
 const onPageHide=()=>cancel();
 signal.addEventListener('abort',cancel,{once:true});window.addEventListener('pagehide',onPageHide);
 let onMessage:(event:MessageEvent)=>void=()=>{};
 try{
  signal.throwIfAborted();
  if(!Number.isSafeInteger(file.size)||file.size<0)throw Error('文件长度无效。');
  if(file.size<=SMALL_FILE_BYTES){
   const chunks:Uint8Array<ArrayBuffer>[]=[];let total=0;
   for(;;){const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;if(!(value instanceof Uint8Array)||value.byteLength>BLOCK_BYTES||total+value.byteLength>file.size)throw Error('文件长度或接收块无效。');chunks.push(new Uint8Array(value));total+=value.byteLength;}
   if(total!==file.size)throw Error('文件长度不符。');
   const url=URL.createObjectURL(new Blob(chunks,{type:file.mime}));downloadLink(url,file.name.replace(/[\/\\\x00-\x1f\x7f]/g,'_'));setTimeout(()=>URL.revokeObjectURL(url),60000);return;
  }
  const scope=downloadScope(),worker=await activeWorker(scope);signal.throwIfAborted();
  const channel=new MessageChannel();port=channel.port1;const id=crypto.randomUUID();iframe=document.createElement('iframe');iframe.hidden=true;iframe.title=uiText('文件下载');
  await new Promise<void>((resolve,reject)=>{
   fail=reject;let bridgeReady=false,ownerId='',reading=false;
   const refresh=()=>{clearTimeout(timer);timer=setTimeout(()=>reject(Error('下载传输超时。')),30000);};
   const claim=()=>{if(bridgeReady&&ownerId)iframe!.contentWindow!.postMessage({type:'download',id,ownerId},location.origin);};
   onMessage=event=>{if(event.origin!==location.origin||event.source!==iframe!.contentWindow)return;if(event.data?.type==='bridge-ready'){bridgeReady=true;claim();}else if(event.data?.type==='bridge-error')reject(Error('下载桥接页面无法启动。'));};
   window.addEventListener('message',onMessage);
   port!.onmessageerror=()=>reject(Error('下载消息无效。'));
   port!.onmessage=async event=>{
    const message=event.data;refresh();
    if(message?.type==='ready'){ownerId=message.ownerId;claim();return;}
    if(message?.type==='complete'){resolve();return;}
    if(message?.type==='error'){reject(Error(message.message));return;}
    if(message?.type!=='pull'||message.bytes!==BLOCK_BYTES||reading){reject(Error('下载接收窗口无效。'));return;}
    reading=true;
    try{
     const {done,value}=await reader.read();signal.throwIfAborted();if(aborted)return;
     if(done)port!.postMessage({type:'end'});
     else{if(!(value instanceof Uint8Array)||!value.byteLength||value.byteLength>BLOCK_BYTES)throw Error('下载块超过接收窗口。');const bytes=new Uint8Array(value);port!.postMessage({type:'chunk',bytes},[bytes.buffer]);}
    }catch(error){reject(error);}finally{reading=false;}
   };
   port!.start();refresh();worker.postMessage({type:'open',id,scope:scope.href,name:file.name,mime:file.mime,size:file.size},[channel.port2]);
   pulse=setInterval(()=>worker.postMessage({type:'pulse',id}),10000);
   iframe!.src=new URL('bridge.html',scope).href;document.body.append(iframe!);
  });
 }catch(error){aborted=true;port?.postMessage({type:'cancel'});cleanup(error);throw error;}
 finally{clearTimeout(timer);clearInterval(pulse);signal.removeEventListener('abort',cancel);window.removeEventListener('pagehide',onPageHide);window.removeEventListener('message',onMessage);if(port){port.onmessage=null;port.onmessageerror=null;port.close();}iframe?.remove();cleanup();reader.releaseLock();}
}
