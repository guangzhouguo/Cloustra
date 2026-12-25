export class SocialError extends Error {constructor(message:string,public status:number,public code?:string){super(message);}}
export async function socialFetch<T>(path:string,options:{body?:unknown;csrf?:string;signal?:AbortSignal}={}):Promise<T>{
 const {body,csrf,signal}=options;
 const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:signal??AbortSignal.timeout(15000),headers:body===undefined?{}:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':csrf??''},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const value=await response.json().catch(()=>null);
 if(!response.ok){
  const fallback=response.status===404?'当前云端尚未启用账号消息，请更新云端服务。':'消息服务暂时无法连接。';
  throw new SocialError(value?.error??fallback,response.status,value?.code);
 }
 return value as T;
}
export const socialPath='/api/account/social';
/** Notifications are hints. Every reconnect refreshes durable HTTP state. */
export function socialNotifications(invalidate:()=>void,status:(online:boolean)=>void){
 let stopped=false,socket:WebSocket|undefined,timer:ReturnType<typeof setTimeout>|undefined,delay=1000;
 const connect=()=>{if(stopped)return;const url=new URL(socialPath+'/events',location.origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';socket=new WebSocket(url);socket.onopen=()=>{delay=1000;status(true);invalidate();};socket.onmessage=()=>invalidate();socket.onerror=()=>status(false);socket.onclose=()=>{status(false);invalidate();if(!stopped){timer=setTimeout(connect,delay);delay=Math.min(30000,delay*2);}};};
 const online=()=>{invalidate();if(socket?.readyState===WebSocket.CLOSED){clearTimeout(timer);connect();}};window.addEventListener('online',online);connect();
 return()=>{stopped=true;clearTimeout(timer);window.removeEventListener('online',online);if(socket){socket.onclose=null;socket.close();}};
}
