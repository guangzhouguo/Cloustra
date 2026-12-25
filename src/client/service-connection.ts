import type {DirectController} from './direct-controller';
import {createConnectionHealth} from './connection-health';
import type {ConnectionDiagnostic} from '../shared/connection-diagnostic';
import type {ConnectionHealth} from '../shared/connection-health';
export const SERVICE_RECONNECT_EVENT='butler-service-reconnect';
export const serviceRetryDelay=(attempt:number)=>[250,500,1000,2000,4000,5000][Math.max(0,Math.min(5,attempt))];
/** Transport lifecycle independent of React, so sleep/wake and stale sockets
 * can be exercised without a browser or any real requests. */
export interface ServiceSocket {
  readyState:number;
  onopen:(()=>void)|null;
  onmessage:((event:{data:string})=>void)|null;
  onclose:(()=>void)|null;
  onerror:(()=>void)|null;
  close():void;
  send?(value:string):void;
  bufferedAmount?:number;
}
interface Options {
  window:EventTarget; document:EventTarget&{hidden:boolean}; isOnline:()=>boolean;
  isForeground?:()=>boolean; foregroundEvent?:string; canReconnect?:()=>boolean;
  createSocket:()=>ServiceSocket; refresh:(recovering?:boolean)=>void; onConnected:(connected:boolean)=>void;
  onDiagnostic?:(record:ConnectionDiagnostic)=>void;
  csrfToken?:string;onHealth?:(state:ConnectionHealth)=>void;
  direct?:DirectController;
  subscribeDirect?:(listener:(event:unknown)=>void)=>(()=>void);
  acceptEvent?:(event:unknown)=>boolean;
  onEvent?:(event:unknown)=>void; onReconnect?:()=>void;
}
export function watchServiceConnection(options:Options):()=>void {
  let disposed=false,epoch=0,retries=0,socket:ServiceSocket|undefined;
  let reconnect:ReturnType<typeof setTimeout>|undefined,deadline:ReturnType<typeof setTimeout>|undefined,notification:ReturnType<typeof setTimeout>|undefined,stable:ReturnType<typeof setTimeout>|undefined;
  let confirmConnection=()=>{};
  const selected=()=>options.direct?.snapshot.preference==='direct';
  const active=()=>!disposed&&(options.isForeground?.()??!options.document.hidden)&&options.isOnline()&&(options.canReconnect?.()??true);
  const diagnose=(record:ConnectionDiagnostic)=>{try{options.onDiagnostic?.(record);}catch{}};
  const health=options.csrfToken?createConnectionHealth({token:options.csrfToken,onRoundTrip:elapsedMs=>diagnose({event:'heartbeat-rtt',elapsedMs,transport:'websocket'}),onState:state=>{options.onHealth?.(state);if(state==='healthy')confirmConnection();},onUnreachable:()=>{diagnose({event:'heartbeat-timeout'});if(active()&&!selected())retry();},onResuming:()=>{if(active()&&!selected())connect();}}):undefined;
  const clear=()=>{clearTimeout(reconnect);clearTimeout(deadline);clearTimeout(notification);clearTimeout(stable);stable=undefined;reconnect=undefined;deadline=undefined;notification=undefined;};
  const disconnect=()=>{
    ++epoch;clear();confirmConnection=()=>{};const previous=socket;socket=undefined;health?.attach(undefined);
    if(previous){previous.onopen=previous.onmessage=previous.onclose=previous.onerror=null;previous.close();}
    options.onConnected(false);
  };
  const retry=()=>{disconnect();if(active()){reconnect=setTimeout(connect,serviceRetryDelay(retries++));options.refresh(true);}};
  const connect=()=>{
    disconnect();if(!active()){if(!(options.isForeground?.()??!options.document.hidden))health?.suspend();return;}
    if(selected()){health?.suspend();options.onConnected(options.direct!.snapshot.state==='ready');return;}
    health?.resume();
    const current=epoch;
    let opened:ServiceSocket;
    try {opened=options.createSocket();socket=opened;} catch {retry();return;}
    const valid=()=>!disposed&&current===epoch&&socket===opened;
    let caughtUp=false;
    confirmConnection=()=>{if(!valid()||!active()||caughtUp)return;caughtUp=true;options.refresh();options.onReconnect?.();};
    const heartbeat=()=>{clearTimeout(deadline);if(health?.negotiated)return;deadline=setTimeout(()=>{if(valid()){diagnose({event:'heartbeat-timeout'});retry();}},25000);};
    deadline=setTimeout(()=>{if(valid()){diagnose({event:'handshake-timeout'});retry();}},5000);
    opened.onopen=()=>{if(!valid())return;if(!active()){disconnect();return;}health?.attach(opened);stable=setTimeout(()=>{if(valid()&&active())retries=0;},5000);options.onConnected(true);heartbeat();if(!health)confirmConnection();};
    opened.onmessage=event=>{
      if(!valid())return;
      try {
        const message:unknown=JSON.parse(event.data);
        const consumed=health?.receive(message);heartbeat();if(consumed)return;
        // Confirmation triggers a full catch-up. Do not let early capability
        // or change notifications start competing reads before that proof.
        // Deletions perform local cleanup which reconnect reads cannot replay.
        const deletion=message&&typeof message==='object'&&'type'in message&&message.type==='session.deleted';
        if(health&&!caughtUp&&!deletion)return;
        if(options.acceptEvent&&!options.acceptEvent(message))return;
        options.onEvent?.(message);
        if(message && typeof message==='object' && 'type' in message && message.type==='state.changed'&&!notification){
          notification=setTimeout(()=>{notification=undefined;if(valid())options.refresh();},180);
        }
      }catch{/* A malformed notification cannot disable connection recovery. */}
    };
    opened.onclose=opened.onerror=()=>{if(valid())retry();};
  };
  const receiveDirect=options.subscribeDirect?.(message=>{if(!active()||!selected()||options.direct!.snapshot.state!=='ready')return;options.onEvent?.(message);if(message&&typeof message==='object'&&'type'in message&&message.type==='state.changed'&&!notification){const current=epoch;notification=setTimeout(()=>{notification=undefined;if(active()&&current===epoch&&selected())options.refresh();},180);}});
  let previous=options.direct?.snapshot;
  const changed=options.direct?.subscribe(()=>{const next=options.direct!.snapshot;if(next.preference!==previous?.preference||next.preference==='direct'&&(next.state!==previous?.state||next.generation!==previous?.generation)){previous=next;connect();if(active()&&next.preference==='direct'&&next.state==='ready'){options.refresh();options.onReconnect?.();}}});
  const wake=(event:Event)=>{
    if(!active()){if(!(options.isForeground?.()??!options.document.hidden))health?.suspend();disconnect();return;}
    health?.resume();
    // A BFCache restore can revive an OPEN-looking but obsolete transport even
    // if the page never delivered its preceding hidden/offline transition.
    const restored=event.type==='pageshow'&&'persisted' in event&&event.persisted===true;
    if(restored){health?.suspend();health?.resume();}
    // visibilitychange, pageshow and online may arrive together. The hidden
    // or offline transition already closed an obsolete socket; preserve a
    // healthy connection or the handshake started by the first wake event.
    if(restored||!socket||socket.readyState>1){retries=0;connect();}
  };
  const manual=()=>{retries=0;connect();};
  const offline=(event:Event)=>{if(event.type==='pagehide')health?.suspend();disconnect();};
  options.window.addEventListener(SERVICE_RECONNECT_EVENT,manual);
  options.window.addEventListener('online',wake);
  options.window.addEventListener('offline',offline);options.window.addEventListener('pagehide',offline);
  options.window.addEventListener('pageshow',wake);
  options.document.addEventListener('visibilitychange',wake);
  if(options.foregroundEvent)options.window.addEventListener(options.foregroundEvent,wake);
  connect();
  // Local watchdog: recover a missing transport/timer; never issue HTTP health polls.
  const poll=setInterval(()=>{if(active()&&!selected()&&(!socket||socket.readyState>1)&&!reconnect)connect();},5000);
  return ()=>{
    disposed=true;changed?.();receiveDirect?.();health?.stop();disconnect();clearInterval(poll);
    options.window.removeEventListener(SERVICE_RECONNECT_EVENT,manual);
    options.window.removeEventListener('online',wake);options.window.removeEventListener('offline',offline);options.window.removeEventListener('pagehide',offline);
    options.window.removeEventListener('pageshow',wake);options.document.removeEventListener('visibilitychange',wake);
    if(options.foregroundEvent)options.window.removeEventListener(options.foregroundEvent,wake);
  };
}

/** All global business notifications have the selected transport owner. */
export function acceptCloudServiceEvent(value:unknown,direct:boolean):boolean {
  if(direct)return false;
  const type=(value as {type?:unknown}|null)?.type;
  return typeof type!=='string'||!type.startsWith('workspace.');
}
