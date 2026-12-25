import {setTimeout as wait} from 'node:timers/promises';
import {createHash,timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {CODEX_QUESTION_IGNORE_CAPABILITY} from '../shared/codex-interactions.js';
import type {RemoteCall} from '../shared/remote/contracts.js';
import {watchFrame,targetChannel,type WorkspaceResource,type WorkspaceChannel,type WorkspaceLiveTarget} from '../shared/workspace-live.js';
import {townSnapshotForClient} from '../shared/town-layout-compat.js';
import type {TownLayoutSnapshot} from '../shared/town-layout.js';
import type {RoomLayoutSnapshot} from '../shared/town-room-layout.js';
import {SYNC_CHUNK_CHARS,SYNC_RESULT_BYTES} from '../shared/session-sync-socket.js';
import type {ServerEvent} from '../shared/session-sync.js';
import type {ExecuteRemote,RemoteContext} from './remote/types.js';
import {isAllowedPublicRequest} from './public-policy.js';

import type {NativeBodyFeed} from './native-body-feed.js';
import type {NativeCursor} from '../shared/native-body.js';

interface Options {
  watchManaged?:(id:string,signal:AbortSignal)=>void;
  nativeFeed?:NativeBodyFeed;
  resumeNative?:(operation:string,id:string,limit:number,cursor:string)=>{type:'unchanged';cursor:string;observedAt:string}|undefined;
  hasNativeBaseline?:(operation:string,id:string,limit:number,cursor:string)=>boolean;
  channel?:WorkspaceChannel;
  authorize():{accessMode:RemoteContext['accessMode'];csrfToken:string}|null;
  execute:ExecuteRemote;
  readDirectory(after:string):Promise<{type:string;cursor:string}>;
  nativeThread(id:string):string|undefined;
}
interface Watch {
  managedStarted?:boolean;
  native?:{after?:NativeCursor};stopNative?:()=>void;readTimedOut?:boolean;quiet?:ReturnType<typeof setTimeout>;quietLimit?:number;
  textAppends?:boolean;
  layout?:TownLayoutSnapshot|RoomLayoutSnapshot;
  id:string;target:WorkspaceLiveTarget;cursor:string;controller:AbortController;
  authorize:()=>void;accessMode:RemoteContext['accessMode'];csrfToken:string;
  sourceId?:string;running:boolean;dirty:boolean;timer?:ReturnType<typeof setTimeout>;
}
function sameToken(left:string,right:string){
  const a=Buffer.from(left),b=Buffer.from(right);
  return a.length===b.length&&timingSafeEqual(a,b);
}
export type WorkspaceSignal=ServerEvent|{type:'workspace.resource';resource:WorkspaceResource}|{type:'controls.changed'|'queue.changed'|'deliveries.changed';threadId?:string}
  |{type:'layout.changed';name:'town'|'rooms';snapshot:TownLayoutSnapshot|RoomLayoutSnapshot};
type ResourceTarget=Exclude<WorkspaceLiveTarget,{kind:'directory'|'session'|'layout'}>;
function resourceCall(target:ResourceTarget):RemoteCall {
  const query:Record<string,string>={};
  if(target.kind==='interactions'){
    query.capabilities=CODEX_QUESTION_IGNORE_CAPABILITY;
    if(target.source)query.source=target.source;
  }
  if(target.kind==='deliveries'&&target.requestIds)query.requestIds=target.requestIds.join(',');
  return {operation:'codex.'+target.kind,params:{id:target.id},query};
}
function publicPath(target:WorkspaceLiveTarget){
  if(target.kind==='directory')return '/api/workspace/directory';
  if(target.kind==='layout')return target.name==='town'?'/api/workspace/town-layout':'/api/workspace/town-room-layout';
  if(target.kind!=='session')return '/api/apps/codex/sessions/'+target.id+'/'+target.kind;
  return (target.operation==='codex.sync'?'/api/apps/codex/sessions/':'/api/workspace/sessions/')+target.id+'/sync';
}

/** Each peer receives only the directory or session it explicitly watches. The
 * old broadcast channel continues to carry ID-only notifications for old peers. */
export function bindWorkspaceLive(socket:WebSocket,options:Options){
  const watches=new Map<string,Watch>();
  // An unversioned client can still subscribe to all five original resources on /events.
  const targets:WorkspaceLiveTarget['kind'][]=['directory','session','interactions','queue','deliveries'];
  if(options.channel==='state')targets.push('layout');
  const supportedTargets=targets.filter(kind=>!options.channel||options.channel==='state'||targetChannel(kind)===options.channel);
  const send=(frame:unknown)=>socket.send(JSON.stringify(frame));
  function forget(id:string){
    const watch=watches.get(id);if(!watch)return;
    watches.delete(id);watch.stopNative?.();clearTimeout(watch.quiet);clearTimeout(watch.timer);watch.controller.abort();
  }
  function end(id:string){
    forget(id);
    if(socket.readyState===WebSocket.OPEN)send({type:'workspace.lost',id});
  }
  // A producer enqueues its next chunk only after the previous write drains.
  // Serialise writes, never the reads or complete messages of unrelated sessions.
  let writeTail=Promise.resolve();
  function writeChunk(watch:Watch,frame:unknown){
    const sendChunk=async()=>{
      // Only wait on real backpressure. The watch deadline also aborts a stalled drain.
      if(watch.target.kind==='session'){
        while(socket.bufferedAmount>524288)await wait(12,undefined,{signal:watch.controller.signal});
      }else if(socket.bufferedAmount>524288)throw Error('Subscriber busy');
      watch.authorize();
      return new Promise<void>((resolve,reject)=>socket.send(JSON.stringify(frame),error=>error?reject(error):resolve()));
    };
    if(watch.target.kind!=='session')return sendChunk();
    const sent=writeTail.then(sendChunk);
    writeTail=sent.catch(()=>{});
    return sent;
  }
  function startNative(watch:Watch){
    const {target,id,native}=watch;
    if(target.kind!=='session'||!native||watch.stopNative||!options.nativeFeed)return;
    const threadId=target.operation==='workspace.sync'?watch.sourceId:target.id;
    if(!threadId||options.hasNativeBaseline&&!options.hasNativeBaseline(target.operation,threadId,target.limit,watch.cursor))return;
    let continued=!!native.after;
    const reconcile=()=>{
      clearTimeout(watch.quiet);watch.quiet=undefined;watch.quietLimit=undefined;
      schedule(watch);
    };
    const stop=options.nativeFeed.watch(threadId,native.after,value=>{
      if(watches.get(id)!==watch)return;
      try{
        watch.authorize();
        if(socket.readyState!==WebSocket.OPEN||socket.bufferedAmount>524288)throw Error('Slow consumer');
        send({type:'workspace.native',id,value});
        if(value.kind!=='reset')watch.readTimedOut=false;
        else continued=false;
        if((value.kind==='turn'&&value.status!=='inProgress')||(value.kind==='reset'&&watch.stopNative)){
          reconcile();
        }else if(value.kind!=='reset'&&watch.stopNative){
          // A native burst can generate many writes to the same WAL. Wait
          // for a pause instead of rereading history once per second. Cap
          // deferral of independent edits; this timer never initiates a read
          // unless a real invalidation arrived.
          const now=Date.now();
          watch.quietLimit??=now+10_000;
          clearTimeout(watch.quiet);
          watch.quiet=setTimeout(()=>{
            watch.quiet=undefined;watch.quietLimit=undefined;
            if(watch.dirty)schedule(watch);
          },Math.min(1000,Math.max(0,watch.quietLimit-now)));
        }
      }catch{end(id);}
    },reconcile);
    if(watches.get(id)===watch){
      watch.stopNative=stop;
      send({type:'workspace.native.ready',id});
      if(continued&&!watch.dirty)return options.resumeNative?.(target.operation,threadId,target.limit,watch.cursor);
    }else stop();
  }
  async function pump(watch:Watch,resumed?:ReturnType<typeof startNative>){
    if(watch.running||watch.controller.signal.aborted)return;
    clearTimeout(watch.timer);watch.timer=undefined;
    watch.running=true;watch.dirty=false;
    const {id,target,controller}=watch;
    // A stalled background snapshot may be cancelled independently. A stuck
    // write, failed authorization or a second timeout with no live traffic
    // still uses the existing lost-watch recovery path.
    const read=watch.stopNative?new AbortController():undefined;
    let reading=true;
    const deadline=setTimeout(()=>{
      if(watches.get(id)!==watch)return;
      if(read&&reading&&!watch.readTimedOut){watch.readTimedOut=true;read.abort();}
      else end(id);
    },15000);
    try{
      watch.authorize();
      let result:unknown;
      if(resumed)result=resumed;
      else if(target.kind==='directory')result=await options.readDirectory(watch.cursor);
      else if(target.kind==='layout'){
        let snapshot:unknown=watch.layout;
        watch.layout=undefined;
        if(!snapshot){
          const call:RemoteCall=target.name==='town'
            ?{operation:'workspace.townLayout',params:{},query:{buildings:'true',postOffice:'true',...(target.marketPosition?{marketPosition:'true'}:{}),...(target.hiddenBuildings?{hiddenBuildings:'true'}:{})}}
            :{operation:'workspace.townRoomLayout',params:{},query:{buildings:'true',postOffice:'true',anchors:'true'}};
          const response=await options.execute(call,{accessMode:watch.accessMode,csrfToken:watch.csrfToken,signal:controller.signal,assertAuthorized:watch.authorize});
          if(response.kind!=='json'||response.status!==200)throw Error('Layout unavailable');
          snapshot=response.body;
        }
        if(!snapshot||typeof snapshot!=='object'||!('revision' in snapshot))throw Error('Missing layout revision');
        const cursor=String(snapshot.revision);
        if(cursor===watch.cursor)return;
        result={cursor,value:snapshot};
      }
      else{
        const call=target.kind==='session'
          ?{operation:target.operation,params:{id:target.id},query:{limit:String(target.limit),cursor:watch.cursor}}
          :resourceCall(target);
        const signal=read?AbortSignal.any([read.signal,controller.signal]):controller.signal;
        const response=await options.execute(call,{textAppends:watch.textAppends,accessMode:watch.accessMode,csrfToken:watch.csrfToken,signal,assertAuthorized:watch.authorize});
        signal.throwIfAborted();reading=false;watch.readTimedOut=false;
        if(response.kind!=='json'||response.status!==200)throw Error('Session unavailable');
        if(target.kind==='session')result=response.body;
        else{
          let value=response.body;
          if(target.kind==='deliveries'&&target.requestIds){
            const ids=new Set(target.requestIds);
            if(!Array.isArray(value))throw Error('Invalid delivery response');
            value=value.filter(entry=>entry?.threadId===target.id&&ids.has(entry.requestId));
          }
          const cursor=createHash('sha256').update(JSON.stringify(value)).digest('base64url');
          result=cursor===watch.cursor?{type:'unchanged',cursor}:{cursor,value};
        }
      }
      watch.authorize();
      if(!result||typeof result!=='object'||!('cursor' in result)||typeof result.cursor!=='string')throw Error('Missing sync cursor');
      // An asynchronous read can finish after an archive or rebind. Check
      // the mapping before emitting any history, never on every text delta.
      if(!resumed&&watch.native&&target.kind==='session'&&target.operation==='workspace.sync'&&
         watch.sourceId!==options.nativeThread(target.id)){end(id);return;}
      // Only attach after the first scoped read succeeded and authorization
      // was rechecked. All teardown paths abort this watch's controller.
      if(!watch.managedStarted&&!watch.sourceId&&target.kind==='session'&&target.operation==='workspace.sync'){
        options.watchManaged?.(target.id,controller.signal);
        watch.managedStarted=true;
      }
      const data=JSON.stringify(result);
      if(Buffer.byteLength(data)>SYNC_RESULT_BYTES)throw Error('Use snapshot');
      for(let offset=0;offset<data.length;offset+=SYNC_CHUNK_CHARS){
        const frame={type:'workspace.update',id,index:offset/SYNC_CHUNK_CHARS,done:offset+SYNC_CHUNK_CHARS>=data.length,data:data.slice(offset,offset+SYNC_CHUNK_CHARS)};
        await writeChunk(watch,frame);
      }
      watch.cursor=result.cursor;
      if(watch.native&&target.kind==='session'){
        startNative(watch);
      }
    }catch{
      if(watches.get(id)===watch){
        if(read?.signal.aborted)watch.dirty=true;
        else end(id);
      }
    }
    finally{
      clearTimeout(deadline);watch.running=false;
      if(watch.dirty&&watches.get(id)===watch)schedule(watch);
    }
  }
  function schedule(watch:Watch){
    watch.dirty=true;
    if(watch.running||watch.timer||watch.quiet)return;
    watch.timer=setTimeout(()=>{watch.timer=undefined;void pump(watch);},60);
  }
  function receive(raw:RawData,binary:boolean){
    if(binary)return;
    let value;try{value=JSON.parse(raw.toString());}catch{return;}
    if(value?.type==='workspace.unwatch'&&typeof value.id==='string'){forget(value.id);return;}
    if(value?.type!=='workspace.watch')return;
    const frame=watchFrame.safeParse(value);if(!frame.success){socket.close(1008,'Invalid subscription');return;}
    const {id,target,cursor,csrfToken}=frame.data;
    if(!supportedTargets.includes(target.kind)){send({type:'workspace.lost',id});return;}
    if(watches.has(id)){end(id);return;}
    const initial=options.authorize();
    if(!initial||!sameToken(initial.csrfToken,csrfToken)){end(id);return;}
    const controller=new AbortController();
    const path=publicPath(target);
    function authorize(){
      controller.signal.throwIfAborted();
      const auth=options.authorize();
      if(!auth||auth.accessMode!==initial!.accessMode||!sameToken(auth.csrfToken,csrfToken)||auth.accessMode==='public'&&!isAllowedPublicRequest('GET',path))throw Error('Scope expired');
    }
    try{authorize();}catch{end(id);return;}
    const sourceId=target.kind==='session'&&target.operation==='workspace.sync'?options.nativeThread(target.id):undefined;
    const watch:Watch={id,target,cursor,textAppends:target.kind==='session'&&frame.data.textAppends,controller,authorize,accessMode:initial.accessMode,csrfToken,sourceId,running:false,dirty:false};
    if(options.channel==='body'&&target.kind==='session'&&frame.data.native)watch.native=frame.data.native;
    watches.set(id,watch);
    // Only a cursor from a previous authorized native read may skip the first read barrier.
    const resumed=options.hasNativeBaseline?startNative(watch):undefined;
    void pump(watch,resumed);
  }
  socket.on('message',receive);
  socket.once('close',()=>{for(const id of watches.keys())forget(id);socket.off('message',receive);});
  send({type:'workspace.live',version:1,native:options.channel==='body'&&!!options.nativeFeed||undefined,supportedTargets,marketPosition:options.channel==='state'||undefined,hiddenBuildings:options.channel==='state'||undefined,channel:options.channel,textAppends:options.channel==='body'||undefined,resources:options.channel==='state'||undefined,taskWake:options.channel==='state'&&options.authorize()?.accessMode==='local'||undefined,controlSnapshot:options.channel==='control'||undefined});
  return (event:WorkspaceSignal)=>{
    if(event.type==='workspace.resource'){
      if(options.channel!=='state')return;
      const auth=options.authorize();
      if(event.resource==='task-ready'){
        if(auth?.accessMode==='local'&&socket.readyState===WebSocket.OPEN)send(event);
        return;
      }
      const path={mail:'/api/mail/accounts',friends:'/api/friends',human:'/api/browser/human',reads:'/api/workspace/session-reads'}[event.resource];
      if(auth&&(auth.accessMode!=='public'||isAllowedPublicRequest('GET',path)))send(event);
      return;
    }
    for(const watch of watches.values()){
      const t=watch.target;
      if(t.kind==='layout'){
        if(event.type==='layout.changed'&&event.name===t.name){
          watch.layout=t.name==='town'
            ?townSnapshotForClient(event.snapshot as TownLayoutSnapshot,true,true,t.marketPosition,t.hiddenBuildings)
            :event.snapshot;
          schedule(watch);
        }
        continue;
      }
      if(t.kind==='directory'){if(event.type==='directory.changed')schedule(watch);continue;}
      if(t.kind!=='session'){
        const signal=t.kind==='interactions'?'controls.changed':t.kind==='queue'?'queue.changed':'deliveries.changed';
        if(event.type===signal&&(!event.threadId||event.threadId===t.id))schedule(watch);
        continue;
      }
      if(event.type==='session.deleted'&&(event.threadId===watch.sourceId||event.threadId===t.id)){end(watch.id);continue;}
      if((event.type==='session.changed'||event.type==='session.deleted')&&(!event.threadId||event.threadId===t.id||event.threadId===watch.sourceId)){
        // A workspace edit can invalidate the binding even while the old
        // native thread is actively generating. Do not wait for it to pause.
        if(watch.stopNative&&t.operation==='workspace.sync'&&(!event.threadId||event.threadId===t.id)){
          try{if(options.nativeThread(t.id)!==watch.sourceId){end(watch.id);continue;}}
          catch{end(watch.id);continue;}
        }
        schedule(watch);
      }
    }
  };
}
