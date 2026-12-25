import {HEARTBEAT_INTERVAL_MS,HEARTBEAT_QUIET_MS,HEARTBEAT_PROBE_MS,healthReadySchema,hostHealthFrame,type ConnectionHealth} from '../shared/connection-health';

interface Socket {url?:string;readyState:number;bufferedAmount?:number;send?(value:string):void}
/** One supervisor per page-to-host connection, never per business request or Session. */
export function createConnectionHealth(options:{token:string;onState?:(state:ConnectionHealth)=>void;onUnreachable:()=>void;onResuming?:()=>void;onRoundTrip?:(elapsedMs:number)=>void}){
 let socket:Socket|undefined,negotiated=false,state:ConnectionHealth='connecting',lastProof=Date.now(),nextBeat=0;
 let local=false;
 let lastTick=Date.now();
 let probeAt:number|undefined,probeId:string|undefined;
 const pending=new Map<string,number>();
 const setState=(next:ConnectionHealth)=>{if(state!==next){state=next;options.onState?.(next);}};
 options.onState?.(state);
 const send=(type:'health.ping'|'health.pong',id:string)=>{
  if(!socket?.send||socket.readyState!==1||(socket.bufferedAmount??0)>262144)return false;
  try{socket.send(JSON.stringify({type,id,csrfToken:options.token}));return true;}catch{return false;}
 };
 const ping=()=>{const id=crypto.randomUUID();if(!send('health.ping',id))return;pending.set(id,performance.now());while(pending.size>4)pending.delete(pending.keys().next().value!);return id;};
 const confirm=()=>{lastProof=Date.now();probeAt=undefined;probeId=undefined;pending.clear();setState('healthy');};
 const tick=()=>{
  const now=Date.now(),paused=now-lastTick>=HEARTBEAT_QUIET_MS;lastTick=now;
  if(state==='suspended')return;
  // A sleeping/frozen event loop cannot observe network health. Verify again
  // instead of treating time spent suspended as an observed foreground outage.
  if(paused){lastProof=now;probeAt=undefined;probeId=undefined;pending.clear();nextBeat=0;setState('connecting');options.onResuming?.();return;}
  if(probeAt===undefined&&now-lastProof>=HEARTBEAT_QUIET_MS){probeAt=now;probeId=negotiated?ping():undefined;setState('probing');}
  // Keep the warning through retries, but give each replacement a fresh probe
  // deadline. Losing its first pong must never disable all future recovery.
  if(probeAt!==undefined&&now-probeAt>=HEARTBEAT_PROBE_MS){probeAt=now;probeId=undefined;setState('unreachable');options.onUnreachable();}
  if(probeAt===undefined&&negotiated&&now>=nextBeat){nextBeat=now+HEARTBEAT_INTERVAL_MS;ping();}
 };
 const timer=setInterval(tick,1000);
 return {
  get negotiated(){return negotiated;},
  attach(next:Socket|undefined){socket=next;local=/^wss?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//i.test(next?.url??'');negotiated=false;pending.clear();probeId=undefined;if(state==='healthy'&&!next)setState('connecting');},
  receive(raw:unknown):boolean{
   if(state==='suspended')return false;
   if(healthReadySchema.safeParse(raw).success){
    if(!negotiated){negotiated=true;nextBeat=Date.now()+HEARTBEAT_INTERVAL_MS;const id=ping();if(probeAt!==undefined)probeId=id;}
    return true;
   }
   const result=hostHealthFrame.safeParse(raw);
   if(result.success&&negotiated){const frame=result.data;if(frame.type==='health.ping')send('health.pong',frame.id);
    else if(pending.has(frame.id)&&(!probeId||probeId===frame.id)){const elapsedMs=Math.min(86400000,Math.max(0,Math.round(performance.now()-pending.get(frame.id)!)));confirm();try{options.onRoundTrip?.(elapsedMs);}catch{/* Telemetry cannot invalidate a matching pong. */}}return true;}
   // On loopback only, defer routine pings while real messages arrive.
   // Ordinary traffic can never acknowledge a handshake or an outstanding probe.
   if(local&&negotiated&&state==='healthy'&&!pending.size&&raw&&typeof raw==='object'&&'type' in raw
     &&typeof raw.type==='string'&&/^(workspace\.(native|update|resource)|session\.changed|directory\.changed|state\.changed)$/.test(raw.type)){
    lastProof=Date.now();nextBeat=lastProof+HEARTBEAT_INTERVAL_MS;
   }
   if(!negotiated&&raw&&typeof raw==='object'&&'type'in raw&&raw.type==='heartbeat')confirm();
   return false;
  },
  suspend(){pending.clear();probeAt=undefined;probeId=undefined;setState('suspended');},
  resume(){if(state!=='suspended')return;lastTick=lastProof=Date.now();setState('connecting');},
  stop(){clearInterval(timer);pending.clear();socket=undefined;},
 };
}
