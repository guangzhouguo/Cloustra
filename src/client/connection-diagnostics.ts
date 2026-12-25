import {createConnectionProbe} from './connection-probe';
import {connectionDiagnosticSchema,type ConnectionDiagnostic} from '../shared/connection-diagnostic';
let current:{socket:WebSocket;check:()=>void;token:string;connectionId:string;dispose:()=>void}|undefined;
let buffered:ConnectionDiagnostic[]=[],clientId:string|undefined,lastRtt=-Infinity;
let probe:ReturnType<typeof createConnectionProbe>|undefined;
function identity():Pick<ConnectionDiagnostic,'clientId'|'connectionId'|'clientKind'>{
 clientId??=crypto.randomUUID();
 const ua=typeof navigator==='undefined'?'':navigator.userAgent??'',platform=typeof navigator==='undefined'?'':navigator.platform??'';
 const clientKind=/iPhone|iPod|Android.*Mobile/i.test(ua)?'phone':/iPad|Tablet|Android/i.test(ua)||platform==='MacIntel'&&navigator.maxTouchPoints>1?'tablet':/Windows|Macintosh|X11|Linux/i.test(ua)?'computer':'unknown';
 return {clientId,connectionId:current?.connectionId,clientKind};
}
function flush(){
 const owner=current;if(!owner||owner.socket.readyState!==1||owner.socket.bufferedAmount>65536||!buffered.length)return;
 try{owner.check();const records=buffered.slice(0,16);owner.socket.send(JSON.stringify({type:'connection.diagnostic',csrfToken:owner.token,records}));buffered.splice(0,records.length);}catch{/* Wait for the same owner to reconnect; telemetry never affects business. */}
}
export function recordConnectionDiagnostic(value:ConnectionDiagnostic){
 const parsed=connectionDiagnosticSchema.safeParse(value);if(!parsed.success)return;
 if(value.event==='heartbeat-rtt'){if(performance.now()-lastRtt<60000&&(value.elapsedMs??0)<2000)return;lastRtt=performance.now();}
 const context=identity();buffered.push({...context,...parsed.data,observedAt:new Date().toISOString(),...(typeof navigator!=='undefined'?{online:navigator.onLine!==false}:{}),...(typeof document!=='undefined'?{visibility:document.hidden?'hidden' as const:'visible' as const}:{})});
 if(buffered.length>32)buffered.shift();flush();
 if(['socket-close','read-timeout','heartbeat-timeout','handshake-timeout'].includes(value.event)&&(typeof document==='undefined'||!document.hidden)&&(typeof navigator==='undefined'||navigator.onLine!==false))void probe?.run(context);
}
/** Retain only coarse failure metadata, in memory, until this same login reconnects. */
export function attachConnectionDiagnostics(socket:WebSocket,check:()=>void,token:string){
 let changed=current&&current.token!==token;try{current?.check();}catch{changed=true;}
 if(changed){buffered=[];probe?.close();probe=undefined;clientId=undefined;lastRtt=-Infinity;}
 current?.dispose();const started=performance.now();
 const elapsedMs=()=>Math.min(86400000,Math.max(0,Math.round(performance.now()-started)));
 const opened=()=>recordConnectionDiagnostic({event:'socket-open',elapsedMs:elapsedMs()});
 const closed=(event:CloseEvent)=>recordConnectionDiagnostic({event:'socket-close',code:event.code,elapsedMs:elapsedMs()});
 const dispose=()=>{socket.removeEventListener('open',opened);socket.removeEventListener('close',closed);};
 if(!probe&&typeof window!=='undefined'&&window.location&&typeof fetch!=='undefined')probe=createConnectionProbe({origin:window.location.origin,fetch,check,record:recordConnectionDiagnostic});
 current={socket,check,token,connectionId:crypto.randomUUID(),dispose};socket.addEventListener('open',opened);socket.addEventListener('close',closed);
 return dispose;
}
