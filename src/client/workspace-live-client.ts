import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';
import {directSelected,isPairedRoomAccess} from './api';
import {targetChannel,type WorkspaceResource,type WorkspaceChannel,type WorkspaceLiveTarget} from '../shared/workspace-live';
import {SYNC_RESULT_BYTES} from '../shared/session-sync-socket';

import type {NativeWatch} from '../shared/native-body';
interface Listener {native?:NativeWatch;parts:string[];size:number;update:(value:unknown)=>void;lost:(reason?:'disconnect')=>void;deadline?:ReturnType<typeof setTimeout>}
interface LiveConnection {native?:boolean;marketPosition?:boolean;hiddenBuildings?:boolean;textAppends?:boolean;resources?:boolean;taskWake?:boolean;controlSnapshot?:boolean;socket:WebSocket;token:()=>string;ready:boolean;supported:Set<string>;listeners:Map<string,Listener>;detach:()=>void}
const connections=new Map<WorkspaceChannel,LiveConnection>();
const readyCallbacks=new Set<(channel?:WorkspaceChannel)=>void>();
function localReady(callback:()=>void,channel?:WorkspaceChannel){
  const ready=(opened?:WorkspaceChannel)=>{if(!opened||!channel||opened===channel)callback();};
  readyCallbacks.add(ready);
  return ()=>{readyCallbacks.delete(ready);};
}
type ResourceListener=(resource?:WorkspaceResource)=>void;
const resources={
  listeners:new Set<ResourceListener>(),
  available:()=>!!connections.get('state')?.resources,
  notify(resource?:WorkspaceResource){for(const listener of [...this.listeners])listener(resource);},
};
export function hostTaskPushAvailable(){return connections.get('state')?.taskWake===true;}
export function resourcePushAvailable(){return (parent()?.resources??resources).available();}
export function onResourceChange(listener:ResourceListener){
  const owner=parent();
  const subscribe=()=>{
    const callbacks=(parent()?.resources??resources).listeners;
    callbacks.add(listener);
    return ()=>{callbacks.delete(listener);};
  };
  return owner?subscribeWorkspaceOwner(subscribe,listener):subscribe();
}
const controlSnapshot=()=>!!connections.get('control')?.controlSnapshot;
export function canStartLiveControl(){return (parent()?.controlSnapshot??controlSnapshot)();}
type Owner={controlSnapshot:typeof controlSnapshot;resources:typeof resources;watch:typeof localWatch;ready:typeof localReady};
const parent=()=>typeof window!=='undefined'&&!isPairedRoomAccess()&&!directSelected()?parentWorkspaceValue<Owner>('workspace-live'):undefined;
export function onWorkspaceLiveReady(callback:()=>void,channel?:WorkspaceChannel){
  const owner=parent();
  if(!owner)return localReady(callback,channel);
  const stop=owner.ready(callback,channel);
  window.addEventListener('pagehide',stop,{once:true});
  return ()=>{stop();window.removeEventListener('pagehide',stop);};
}

export function attachWorkspaceLive(socket:WebSocket,token:()=>string,channel:WorkspaceChannel='state',negotiated?:(split:boolean)=>void):()=>void {
  if(typeof window!=='undefined'&&!directSelected()&&!isPairedRoomAccess())
    ownWorkspaceValue<Owner>('workspace-live',()=>({controlSnapshot,resources,watch:localWatch,ready:localReady}));
  connections.get(channel)?.detach();
  const listeners=new Map<string,Listener>();
  const connection:LiveConnection={socket,token,ready:false,supported:new Set(),listeners,detach};
  connections.set(channel,connection);
  function lost(id:string,unwatch=false,reason?:'disconnect'){
    const listener=listeners.get(id);if(!listener)return;
    clearTimeout(listener.deadline);listeners.delete(id);
    if(unwatch&&socket.readyState===1)socket.send(JSON.stringify({type:'workspace.unwatch',id}));
    if(reason)listener.lost(reason);else listener.lost();
  }
  function detach(){
    if(connections.get(channel)===connection)connections.delete(channel);
    if(connection.resources){connection.resources=false;resources.notify();}
    connection.ready=false;socket.removeEventListener('message',receive);socket.removeEventListener('close',detach);
    for(const id of [...listeners.keys()])lost(id,false,'disconnect');
  }
  function receive(event:MessageEvent){
    let msg;try{msg=JSON.parse(String(event.data));}catch{return;}
    if(typeof msg?.type!=='string'||!msg.type.startsWith('workspace.'))return;
    try{token();}catch{detach();return;}
    if(msg.type==='workspace.live'&&msg.version===1){
      if(connection.ready)return;
      const split=msg.channel===channel;
      if(!split&&channel!=='state'){socket.close();return;}
      const targets:WorkspaceLiveTarget['kind'][]=Array.isArray(msg.supportedTargets)?msg.supportedTargets:['directory','session'];
      connection.supported=new Set(targets.filter(kind=>!split||targetChannel(kind)===channel));
      connection.hiddenBuildings=channel==='state'&&msg.hiddenBuildings===true;
      connection.marketPosition=channel==='state'&&msg.marketPosition===true;
      connection.ready=true;
      connection.native=channel==='body'&&msg.native===true;
      connection.textAppends=channel==='body'&&msg.textAppends===true;
      connection.controlSnapshot=channel==='control'&&msg.controlSnapshot===true;
      if(channel==='state'&&msg.resources===true){connection.resources=true;connection.taskWake=msg.taskWake===true;resources.notify();}
      negotiated?.(split);
      for(const callback of [...readyCallbacks])callback(split?channel:undefined);
      return;
    }
    if(msg.type==='workspace.resource'&&connection.resources){
      if(['friends','human','reads','mail'].includes(msg.resource)||msg.resource==='task-ready'&&connection.taskWake)resources.notify(msg.resource);
      return;
    }
    const listener=listeners.get(msg.id);if(!listener)return;
    if(msg.type==='workspace.lost'){lost(msg.id);return;}
    if(msg.type==='workspace.native.ready'&&listener.native){clearTimeout(listener.deadline);return;}
    if(msg.type==='workspace.native'&&listener.native){
      try{listener.native.receive(msg.value);}catch{lost(msg.id,true);}
      return;
    }
    if(msg.type!=='workspace.update')return;
    if(typeof msg.data!=='string'||typeof msg.done!=='boolean'||msg.index!==listener.parts.length){lost(msg.id,true);return;}
    listener.size+=new TextEncoder().encode(msg.data).length;
    if(listener.size>SYNC_RESULT_BYTES){lost(msg.id,true);return;}
    listener.parts.push(msg.data);
    if(msg.done){
      const data=listener.parts.join('');listener.parts=[];listener.size=0;clearTimeout(listener.deadline);
      try{listener.update(JSON.parse(data));}catch{lost(msg.id,true);}
    }
  }
  socket.addEventListener('message',receive);socket.addEventListener('close',detach);return detach;
}
export function supportsHiddenBuildingsPush(){
  return supportsLayoutPush()&&connections.get('state')?.hiddenBuildings===true;
}
export function supportsMarketPositionPush(){
  return supportsLayoutPush()&&connections.get('state')?.marketPosition===true;
}
export function supportsLayoutPush(){
  const state=connections.get('state');
  return !!state?.ready&&state.socket.readyState===1&&state.supported.has('layout');
}

function localWatch(target:WorkspaceLiveTarget,cursor:string,onUpdate:(value:unknown)=>void,onLost:(reason?:'disconnect')=>void,native?:NativeWatch):(()=>void)|undefined{
  const conn=connections.get(targetChannel(target.kind))??connections.get('state');
  if(!conn?.ready||!conn.supported.has(target.kind)||conn.socket.readyState!==1||!cursor)return;
  let token:string;try{token=conn.token();}catch{return;}
  const id=crypto.randomUUID(),listener:Listener={native:conn.native&&target.kind==='session'?native:undefined,parts:[],size:0,update:onUpdate,lost:onLost};
  const stop=()=>{
    if(!conn.listeners.delete(id))return;
    clearTimeout(listener.deadline);
    if(conn.socket.readyState===1)conn.socket.send(JSON.stringify({type:'workspace.unwatch',id}));
  };
  conn.listeners.set(id,listener);
  try{conn.socket.send(JSON.stringify({type:'workspace.watch',id,csrfToken:token,target,cursor,native:listener.native?{after:listener.native.after}:undefined,textAppends:conn.textAppends||undefined}));}
  catch{conn.listeners.delete(id);return;}
  listener.deadline=setTimeout(()=>{stop();onLost();},15000);
  return stop;
}

export function watchWorkspaceLive(...args:Parameters<typeof localWatch>){
  const owner=parent();
  if(!owner)return localWatch(...args);
  const stop=owner.watch(...args);
  if(!stop)return;
  window.addEventListener('pagehide',stop,{once:true});
  return ()=>{stop();window.removeEventListener('pagehide',stop);};
}
