import {BrowserWindow,ipcMain} from 'electron';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {NativeNetworkMux} from '../generated/direct-mux.mjs';
import {streamFromWire} from './cloud.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const signalHandlers=new Map();
const dispatchSignal=(event,payload)=>{const handler=signalHandlers.get(event.sender.id);if(!handler)throw Error('Invalid signal caller');return handler(event,payload);};

export async function startDirect({home,homeSession,accountAuthorization=false,onFailure,onAvailability=()=>{},signal}){
 if(signal?.aborted)throw Error('直连已取消');
 const window=new BrowserWindow({show:false,webPreferences:{preload:join(root,'transport-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,partition:'butler-native-direct-control'}});
 const pending=new Map();let next=0,closed=false,ready=false,csrf='',mux;
 const trusted=event=>!closed&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&event.senderFrame.url===pathToFileURL(join(root,'transport.html')).href;
 const send=(type,bytes)=>new Promise((resolve,reject)=>{if(closed||pending.size>=128)return reject(Error('直连已断开或繁忙'));const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('直连传输超时'));},30000);pending.set(id,{resolve,reject,timer});window.webContents.send('direct:command',{id,type,bytes,accountAuthorization});});
 const senderId=window.webContents.id;
 const stop=()=>{if(closed)return;closed=true;ready=false;signal?.removeEventListener('abort',stop);mux?.close();for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('直连已断开'));}pending.clear();signalHandlers.delete(senderId);if(!signalHandlers.size)ipcMain.removeHandler('direct:signal');ipcMain.removeListener('direct:result',result);ipcMain.removeListener('direct:packet',packet);ipcMain.removeListener('direct:state',state);if(!window.isDestroyed())window.destroy();};
 const failed=message=>{stop();onFailure(message);};
 const result=(event,value)=>{if(!trusted(event)||!Number.isSafeInteger(value?.id))return;const entry=pending.get(value.id);if(!entry)return;clearTimeout(entry.timer);pending.delete(value.id);value.error?entry.reject(Error(String(value.error))):entry.resolve();};
 const packet=(event,bytes)=>{if(!trusted(event)||!ready||!(bytes instanceof Uint8Array)||bytes.length>16389)return;try{mux.receive(bytes);}catch{failed('直连数据无效');}};
 const state=(event,value)=>{if(!trusted(event))return;if(value?.type==='failed')failed(String(value.message));else if(value?.type==='availability')onAvailability(!!value.available);};
 ipcMain.on('direct:result',result);ipcMain.on('direct:packet',packet);ipcMain.on('direct:state',state);
 if(!signalHandlers.size)ipcMain.handle('direct:signal',dispatchSignal);
 signalHandlers.set(senderId,async(event,{path,method,body})=>{
  if(!trusted(event)||typeof path!=='string'||!(/^\/api\/direct\/(capabilities|peers)$|^\/api\/direct\/peers\/[0-9a-f-]{36}(\/signal)?$/.test(path))||!['GET','POST','DELETE'].includes(method)||JSON.stringify(body??null).length>131072)throw Error('Invalid signal request');
  const url=new URL(path.slice(1),home),response=await homeSession.fetch(url.href,{method,credentials:'include',redirect:'error',headers:{Origin:home.origin,'Content-Type':'application/json','X-Butler-Token':csrf},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('直连信令未获授权或不可用');return response.json();
 });
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',event=>event.preventDefault());window.webContents.on('render-process-gone',()=>failed('直连传输进程已退出'));
 try{
  signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted){stop();throw Error('直连已取消');}
  const response=await homeSession.fetch(new URL('api/bootstrap',home).href,{credentials:'include',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('请先在云舱页完成连接');const bootstrap=await response.json();if(typeof bootstrap.csrfToken!=='string')throw Error('云舱未返回授权');csrf=bootstrap.csrfToken;
  if(closed)throw Error('直连已取消');await window.loadFile(join(root,'transport.html'));mux=new NativeNetworkMux('client',bytes=>send('send',bytes));
  await send('start');ready=true;
  return {open:(host,port,signal)=>{if(!ready)throw Error('直连未就绪');return streamFromWire(mux.open(),host,port,signal);},close:stop};
 }catch(error){stop();throw error;}
}
