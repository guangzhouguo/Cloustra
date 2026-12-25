import type {NativePort} from './api';
import type {DailyChromeMessage,DailyChromePacket} from '../../src/shared/daily-chrome';
import {packDailyChromeMessage} from '../../src/shared/daily-chrome-wire';

interface Job {packets:DailyChromePacket[];at:number;bytes:number;priority:number;sourceId?:string;eventKind?:string;resolve:()=>void;reject:(error:Error)=>void}
/** Separate response/lifecycle, main bytes, styles, canonical and image lanes.
 * A logical canonical message stays ahead of subsequent deltas. Yield after a
 * bounded batch instead of imposing a nested timer delay on every 64 KiB. */
export class NativePacketSender {
 private jobs:Job[]=[];private bytes=0;private fragmented=new Set<Job>();private timer?:ReturnType<typeof setTimeout>;private closed=false;private turn=0;
 private main=new Map<string,string>();private requestPriority=new Map<string,number>();
 constructor(private port:NativePort){}
 private priority(message:DailyChromeMessage){
  if(message.type!=='event')return 0;
  const e=message.event,key=(id:string)=>message.sourceId+'\0'+id;
  if(e.kind==='network.response'){
   if(e.mainDocument){const identity=JSON.stringify([e.requestId,e.url,e.loaderId]);if(this.main.get(message.sourceId)!==identity){this.forgetSource(message.sourceId);this.main.set(message.sourceId,identity);}this.requestPriority.set(key(e.requestId),2);return 1;}
   const priority=/^(text\/css|font\/|application\/font)/.test(e.mime)?3:5;this.requestPriority.set(key(e.requestId),priority);return priority;
  }
  if(e.kind==='network.chunk'||e.kind==='network.end'||e.kind==='network.failed'){const priority=this.requestPriority.get(key(e.requestId))??5;if(e.kind!=='network.chunk')this.requestPriority.delete(key(e.requestId));return priority;}
  if(['source.navigation','source.metadata','source.error','source.closed','source.child','source.childClosed'].includes(e.kind))return 1;
  return 4;
 }
 send(message:DailyChromeMessage):Promise<void>{
  if(this.closed)return Promise.reject(Error('Native sender closed'));
  const priority=this.priority(message);let packets:DailyChromePacket[];try{packets=packDailyChromeMessage(message);}catch(error){return Promise.reject(error);}
  const bytes=packets.reduce((n,p)=>n+new TextEncoder().encode(JSON.stringify(p)).length,0);if(this.bytes+bytes>33554432)return Promise.reject(Error('Native send budget exceeded'));this.bytes+=bytes;
  return new Promise((resolve,reject)=>{this.jobs.push({packets,at:0,bytes,priority,...(message.type==='event'?{sourceId:message.sourceId,eventKind:message.event.kind}:{}),resolve,reject});if(!this.timer)this.timer=setTimeout(this.pump,0);});
 }
 /** Retire only unsent events. Started fragments must finish so the receiver's
  * two assembly slots remain valid. Their document ids fence late delivery. */
 forgetSource(sourceId:string){
  this.main.delete(sourceId);for(const key of this.requestPriority.keys())if(key.startsWith(sourceId+'\0'))this.requestPriority.delete(key);
  this.jobs=this.jobs.filter(job=>{if(job.sourceId!==sourceId||job.at||job.eventKind==='source.closed')return true;this.bytes-=job.bytes;job.resolve();return false;});
 }
 private pump=()=>{
  this.timer=undefined;if(this.closed)return;
  for(let n=0;n<8&&this.jobs.length;n++){
   const eligible=(job:Job)=>job.packets.length===1||job.at>0||this.fragmented.size<2;
   // Give old resources and active fragments progress even during continuous
   // HTML/control traffic. Other turns select the oldest highest-priority job.
   let index=-1;if(++this.turn%4===0)index=this.jobs.findIndex(job=>this.fragmented.has(job));
   if(index<0&&this.turn%8===0)index=this.jobs.findIndex(job=>job.priority===5&&eligible(job));
   if(index<0){let priority=Infinity;for(let i=0;i<this.jobs.length;i++){const job=this.jobs[i];if(job.priority<priority&&eligible(job)){priority=job.priority;index=i;}}}
   if(index<0)break;const job=this.jobs[index];if(job.packets.length>1)this.fragmented.add(job);
   try{this.port.postMessage(job.packets[job.at++]);if(job.at===job.packets.length){this.jobs.splice(index,1);this.fragmented.delete(job);this.bytes-=job.bytes;job.resolve();}}
   catch{job.reject(Error('Native send failed'));this.jobs.splice(index,1);this.bytes-=job.bytes;this.dispose();return;}
  }
  if(this.jobs.length)this.timer=setTimeout(this.pump,0);
 };
 dispose(){if(this.closed)return;this.closed=true;clearTimeout(this.timer);for(const job of this.jobs)job.reject(Error('Native sender closed'));this.jobs=[];this.fragmented.clear();this.main.clear();this.requestPriority.clear();this.bytes=0;}
}
