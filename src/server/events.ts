import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { MobileAccess } from './mobile-access.js';
import { PublicAccess, isPublicRequest } from './public-access.js';
import { tokenMatches } from './app.js';

type EventAccess = {allowed: true; sessionId?: string; publicSessionId?: string} | {allowed: false; missingSession?: true};

export function eventRejection(access: Extract<EventAccess, {allowed: false}>) {
  const status = access.missingSession ? '401 Unauthorized' : '403 Forbidden';
  return `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`;
}

export function authorizeEvents(request:IncomingMessage,access:MobileAccess,token:string,publicAccess?:PublicAccess,previewEnabled:()=>boolean=()=>false):EventAccess {
  try {
  if(request.headers['x-butler-preview']==='1'&&!previewEnabled())return {allowed:false};
  const url=new URL(request.url??'/', 'http://127.0.0.1');
  if(isPublicRequest(request)) {
    if(!publicAccess||url.pathname!=='/events'||url.search)return {allowed:false};
    const mode=publicAccess.classify({host:request.headers.host,origin:request.headers.origin,remoteAddress:request.socket.remoteAddress,headers:request.headers,method:'GET',websocket:true});
    if(mode!=='public')return {allowed:false};
    const session=publicAccess.getSession(request.headers.cookie);
    return session?{allowed:true,publicSessionId:session.id}:{allowed:false,missingSession:true};
  }
  const mode=access.classify({host:request.headers.host,origin:request.headers.origin,remoteAddress:request.socket.remoteAddress,headers:request.headers,method:'GET',websocket:true});
  if(url.pathname!=='/events'||mode==='denied'||!tokenMatches(url.searchParams.get('token')??undefined,token))return {allowed:false};
  if(mode==='local')return {allowed:true};
  const session=access.getSession(request.headers.cookie);
  return session?{allowed:true,sessionId:session.id}:{allowed:false};
  } catch { return {allowed:false}; }
}
export function previewSocketRegistry(sockets:WebSocketServer,enabled:()=>boolean) {
 const previews=new WeakSet<WebSocket>();
 return {
  track(ws:WebSocket,request:IncomingMessage){if(request.headers['x-butler-preview']==='1')previews.add(ws);},
  closeInvalid(){if(enabled())return;for(const ws of sockets.clients)if(previews.has(ws)){ws.close(4001,'Preview disabled');ws.terminate();}},
 };
}
export function mobileSocketRegistry(sockets:WebSocketServer,access:Pick<MobileAccess,'isSessionValid'>) {
  const sessions=new WeakMap<WebSocket,string>();
  return {
    track(socket:WebSocket,sessionId?:string){if(sessionId)sessions.set(socket,sessionId);},
    closeInvalid(){for(const ws of sockets.clients){const id=sessions.get(ws);if(id){let valid=false;try{valid=access.isSessionValid(id);}catch{/* Fail closed if private state is unavailable. */}if(!valid){ws.close(4001,'Pairing expired');ws.terminate();}}}},
  };
}
