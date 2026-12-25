import {randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {HEARTBEAT_QUIET_MS,HEARTBEAT_PROBE_MS,clientHealthFrame} from '../shared/connection-health.js';

const negotiated=new WeakSet<WebSocket>();
export const usesConnectionHealth=(socket:WebSocket)=>negotiated.has(socket);
/** Old clients remain on the legacy broadcast until their first authenticated heartbeat. */
export function bindConnectionHealth(socket:WebSocket,authorize:()=>{csrfToken:string}|null){
 let lastSeen=Date.now(),probe:{id:string;at:number}|undefined,stopped=false;
 const authorized=(token?:string)=>{try{const auth=authorize();if(!auth)return false;if(token===undefined)return true;const a=Buffer.from(token),b=Buffer.from(auth.csrfToken);return a.length===b.length&&timingSafeEqual(a,b);}catch{return false;}};
 const send=(type:'health.ping'|'health.pong',id:string)=>{if(socket.readyState===WebSocket.OPEN&&socket.bufferedAmount<=262144)socket.send(JSON.stringify({type,id}));};
 const stop=()=>{if(stopped)return;stopped=true;clearInterval(timer);negotiated.delete(socket);socket.off('message',receive);socket.off('close',stop);socket.off('error',stop);};
 const receive=(data:RawData,binary:boolean)=>{
  if(binary)return;const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.from(data as ArrayBuffer);if(bytes.length>1024)return;
  let raw:unknown;try{raw=JSON.parse(bytes.toString());}catch{return;}
  const result=clientHealthFrame.safeParse(raw);if(!result.success)return;
  const frame=result.data;if(!authorized(frame.csrfToken)){socket.close(1008,'Connection authorization expired');stop();return;}
  if(frame.type==='health.ping'){negotiated.add(socket);lastSeen=Date.now();probe=undefined;send('health.pong',frame.id);}
  else if(probe?.id===frame.id){lastSeen=Date.now();probe=undefined;}
 };
 const timer=setInterval(()=>{
  if(!negotiated.has(socket))return;
  if(!authorized()){socket.close(1008,'Connection authorization expired');stop();return;}
  const now=Date.now();
  if(!probe&&now-lastSeen>=HEARTBEAT_QUIET_MS){probe={id:randomUUID(),at:now};send('health.ping',probe.id);}
  else if(probe&&now-probe.at>=HEARTBEAT_PROBE_MS){socket.close(4000,'Connection heartbeat expired');stop();}
 },1000);timer.unref?.();
 socket.on('message',receive);socket.on('close',stop);socket.on('error',stop);
 if(authorized())socket.send(JSON.stringify({type:'health.ready',version:1}));else{socket.close(1008,'Connection authorization expired');stop();}
 return stop;
}
