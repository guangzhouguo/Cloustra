import {WebSocket} from 'ws';
import type {BrowserOwner} from '../../../shared/chrome-browser.js';
import type {ChromeBrowserBackend} from '../chrome/source.js';
import {bindBrowserStream} from './session.js';

/** Called only after the /events origin/cookie/preview authorization. */
export function bindBrowserSocket(socket:WebSocket,service:ChromeBrowserBackend,owner:BrowserOwner,isAuthorized:()=>boolean){
 if(!service.stream)return()=>{};
 return bindBrowserStream({
  send:(frame)=>new Promise<void>((resolve,reject)=>{if(socket.readyState!==WebSocket.OPEN){reject(Error('Browser socket closed'));return;}socket.send(frame,{binary:true},error=>error?reject(error):resolve());}),
  bufferedBytes:()=>socket.bufferedAmount,
  close:(code,reason)=>socket.close(code,reason),
  onClose:fn=>{socket.on('close',fn);socket.on('error',fn);return()=>{socket.off('close',fn);socket.off('error',fn);};},
  onMessage:fn=>{const receive=(bytes:import('ws').RawData,binary:boolean)=>{if(binary)return;const length=bytes instanceof ArrayBuffer?bytes.byteLength:Array.isArray(bytes)?bytes.reduce((n,b)=>n+b.length,0):bytes.length;if(length>16384){socket.close(1008,'Invalid browser control');return;}try{fn(JSON.parse(bytes.toString()));}catch{socket.close(1008,'Invalid browser control');}};socket.on('message',receive);return()=>socket.off('message',receive);},
 },{open:(scope,guard)=>service.stream!(owner,scope,guard)},isAuthorized);
}
