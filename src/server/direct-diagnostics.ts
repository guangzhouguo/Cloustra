import {DirectWorkerPort,type DirectWorkerCallbacks,type DirectWorkerTransport} from './direct-worker-port.js';
import {constants,openSync,closeSync,fstatSync,lstatSync,readFileSync,writeSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import {directPeerStateSchema,directStateDetailsSchema,type DirectCandidate} from '../shared/direct-protocol.js';
import {iceObservationSchema} from './direct-ice-observation.js';

function candidates(values:DirectCandidate[]){
 const types={host:0,srflx:0,prflx:0,relay:0,unknown:0},families={v4:0,v6:0,mdns:0,unknown:0};
 for(const value of values.slice(0,64)){
  const parts=value.candidate.split(/\s+/),type=parts[parts.indexOf('typ')+1];
  if(type==='host'||type==='srflx'||type==='prflx'||type==='relay')types[type]++;else types.unknown++;
  const address=parts[4]??'',family=isIP(address);
  if(family===4)families.v4++;else if(family===6)families.v6++;else if(address.endsWith('.local'))families.mdns++;else families.unknown++;
 }
 return {count:Math.min(64,values.length),types,families};
}

/** Opt-in, expiring metadata only. No SDP, credentials, identity or content is serialized. */
class DirectDiagnostics {
 private run=randomUUID();private count=0;private peers=new Map<string,{ordinal:number;start:number}>();private next=0;
 constructor(private dir:string,private now:()=>number){}
 enabledUntil():number|undefined {
  let configFd:number|undefined;
  try{
   const directory=lstatSync(this.dir),uid=process.getuid?.();
   if(uid===undefined||!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==uid||(directory.mode&0o7777)!==0o700)return;
   configFd=openSync(join(this.dir,'direct-diagnostics.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const configStat=fstatSync(configFd);
   if(!configStat.isFile()||configStat.nlink!==1||configStat.uid!==uid||(configStat.mode&0o7777)!==0o600||configStat.size>1024)return;
   const config=JSON.parse(readFileSync(configFd,'utf8')),now=this.now();
   if(!config||Object.keys(config).length!==1||typeof config.enabledUntil!=='string')return;
   const until=Date.parse(config.enabledUntil);
   if(!Number.isFinite(until)||until<=now||until-now>2*60*60*1000)return;
   return until;
  }catch{return;}
  finally{if(configFd!==undefined)try{closeSync(configFd);}catch{}}
 }
 record(peer:string|undefined,event:string,fields:Record<string,unknown>={}){
  if(this.count>=512||this.enabledUntil()===undefined)return;
  let logFd:number|undefined;
  try{
   const now=this.now(),uid=process.getuid?.();
   let trace=peer?this.peers.get(peer):undefined;
   if(peer&&!trace){if(this.peers.size>=64)return;trace={ordinal:++this.next,start:now};this.peers.set(peer,trace);}
   const line=JSON.stringify({timestamp:new Date(now).toISOString(),run:this.run,...(trace?{attempt:trace.ordinal,elapsedMs:Math.max(0,now-trace.start)}:{}),event,...fields})+'\n';
   if(Buffer.byteLength(line)>2048)return;
   logFd=openSync(join(this.dir,'direct-diagnostics.jsonl'),constants.O_WRONLY|constants.O_CREAT|constants.O_APPEND|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
   const stat=fstatSync(logFd);
   if(!stat.isFile()||stat.nlink!==1||stat.uid!==uid||(stat.mode&0o7777)!==0o600||stat.size+Buffer.byteLength(line)>256*1024)return;
   writeSync(logFd,line);this.count++;
  }catch{/* Diagnostic failure must never change the transport. */}
  finally{if(logFd!==undefined)try{closeSync(logFd);}catch{}}
 }
 control(peer:string,direction:'in'|'out',channel:string,frame:unknown){
  if(channel!=='control'||typeof frame!=='string'||frame.length>16384)return;
  try{const type=JSON.parse(frame)?.type;if(['authorize','authorized','ready','error','close'].includes(type))this.record(peer,`control-${direction}`,{control:type});}catch{}
 }
}

export function createDiagnosedDirectWorker(dataDir:string,callbacks:DirectWorkerCallbacks,factory:(callbacks:DirectWorkerCallbacks,observation?:{observeUntil?:number})=>DirectWorkerTransport=(callbacks,observation)=>new DirectWorkerPort(callbacks,observation),now:()=>number=Date.now):DirectWorkerTransport {
 const diagnostic=new DirectDiagnostics(dataDir,now);
 const worker=factory({
  onIceObservation:sample=>{const safe=iceObservationSchema.safeParse(sample);if(safe.success)diagnostic.record(undefined,'ice',safe.data);},
  onFrame:(id,channel,frame)=>{diagnostic.control(id,'in',channel,frame);callbacks.onFrame(id,channel,frame);},
  onBusinessFrame:(id,channel,frame)=>{diagnostic.control(id,'in',channel,frame);callbacks.onBusinessFrame?.(id,channel,frame);},
  onState:(id,state,details)=>{const safeState=directPeerStateSchema.safeParse(state),safeDetails=directStateDetailsSchema.safeParse(details??{});if(safeState.success)diagnostic.record(id,'state',{state:safeState.data,...(safeDetails.success?safeDetails.data:{})});callbacks.onState(id,state,details);},
  onExit:()=>{diagnostic.record(undefined,'worker-exit');callbacks.onExit();},
 },{observeUntil:diagnostic.enabledUntil()});
 return {
  open:async options=>{diagnostic.record(options.peerId,'open',{protocol:options.version==='direct-business-v2'?'v2':'v1'});try{const answer=await worker.open(options);diagnostic.record(options.peerId,'answer');return answer;}catch(error){diagnostic.record(options.peerId,'error',{operation:'open'});throw error;}},
  signal:async(id,remote)=>{try{const result=await worker.signal(id,remote);diagnostic.record(id,'signal',{remote:candidates(remote),local:candidates(result.candidates),complete:result.complete});return result;}catch(error){diagnostic.record(id,'error',{operation:'signal'});throw error;}},
  send:async(id,channel,frame)=>{diagnostic.control(id,'out',channel,frame);return worker.send(id,channel,frame);},
  ...(worker.sendBusiness?{sendBusiness:async(...args:Parameters<NonNullable<DirectWorkerTransport['sendBusiness']>>)=>{diagnostic.control(args[0],'out',args[1],args[2]);return worker.sendBusiness!(...args);}}:{}),
  closePeer:id=>{diagnostic.record(id,'close');worker.closePeer(id);},
  close:()=>worker.close(),
 };
}
