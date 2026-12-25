import {WebSocket} from 'ws';
import type {BrowserService} from './service.js';
import {bindVerificationSession} from './verification-session.js';
/** Called only after /events cookie/origin/preview authorization. */
export function bindVerificationSocket(socket:WebSocket,service:BrowserService,isAuthorized:()=>boolean){
 return bindVerificationSession({
  send:value=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(value));},
  bufferedBytes:()=>socket.bufferedAmount,
  close:(code,reason)=>socket.close(code,reason),
  onClose:listener=>{socket.on('close',listener);socket.on('error',listener);return()=>{socket.off('close',listener);socket.off('error',listener);};},
  onMessage:listener=>{const receive=(data:import('ws').RawData,binary:boolean)=>{if(binary||(data instanceof ArrayBuffer?data.byteLength:Array.isArray(data)?data.reduce((n,b)=>n+b.length,0):data.length)>16384){socket.close(1008,'Invalid control');return;}try{listener(JSON.parse(data.toString()));}catch{socket.close(1008,'Invalid control');}};socket.on('message',receive);return()=>{socket.off('message',receive);};},
 },service,isAuthorized);
}
