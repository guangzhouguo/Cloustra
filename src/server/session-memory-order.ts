import {createHash} from 'node:crypto';
import type {SessionDialogueSnapshot} from '../shared/session-dialogue.js';
import type {MemoryChannel,MemorySource} from './session-memory.js';

/** Observed message order, independent of semantic labels and calculated status.
 * Endpoints are message identities, not hashes of editable message contents. */
// v1 could contain edges manufactured by the legacy-position migration. Only
// v2 edges are proof; older indexes are rebuilt from actual window positions.
// A v1 cycle remains negative evidence even when its windows cannot be rebuilt.
export interface MemoryChronology {version:1|2;nodes:string[];edges:[string,string][];timestamps?:[string,number][];uncertain?:string[]}
export const memoryMessageKey=(source:Pick<MemorySource,'sessionId'|'channel'|'messageId'>)=>
 createHash('sha256').update(JSON.stringify([source.sessionId,source.channel,source.messageId])).digest('hex');

export class MemoryOrder {
 private edges=new Map<string,Set<string>>();
 private reachable=new Map<string,Set<string>>();
 private chains?:Map<string,{head:string;index:number}>|null;
 private uncertain:Set<string>;
 constructor(proofs:MemoryChronology[]=[]){
  this.uncertain=new Set(proofs.flatMap(proof=>proof.uncertain??[]));
  for(const key of this.uncertain)this.addNode(key);
  for(const proof of proofs){for(const key of proof.nodes)this.addNode(key);for(const [from,to] of proof.edges)this.link(from,to);}
 }
 has(key:string){return this.edges.has(key);}
 isUncertain(key:string){return this.uncertain.has(key);}
 addNode(key:string){if(!this.edges.has(key)){this.edges.set(key,new Set());this.chains=undefined;}}
 private link(from:string,to:string){this.addNode(from);this.addNode(to);if(this.isUncertain(from)||this.isUncertain(to))return;if(!this.edges.get(from)!.has(to)){this.edges.get(from)!.add(to);this.reachable.clear();this.chains=undefined;}}
 private reaches(from:string,to:string){
  if(from===to)return true;
  if(this.edges.get(from)?.has(to))return true;
  let visited=this.reachable.get(from);
  if(!visited){
   visited=new Set<string>();const pending=[from];
   while(pending.length){const current=pending.pop()!;if(visited.has(current))continue;visited.add(current);
    for(const next of this.edges.get(current)??[])if(!visited.has(next))pending.push(next);
   }
   this.reachable.set(from,visited);
  }
  return visited.has(to);
 }
 private linearChains(){
  if(this.chains!==undefined)return this.chains;
  const incoming=new Map([...this.edges.keys()].map(key=>[key,0]));
  for(const targets of this.edges.values()){
   if(targets.size>1)return this.chains=null;
   for(const next of targets){const count=incoming.get(next)!+1;if(count>1)return this.chains=null;incoming.set(next,count);}
  }
  const chains=new Map<string,{head:string;index:number}>();
  for(const [head,count] of incoming){
   if(count)continue;
   let current:string|undefined=head,index=0;
   while(current!==undefined){chains.set(current,{head,index:index++});current=this.edges.get(current)!.values().next().value;}
  }
  return this.chains=chains;
 }
 compare(from:string,to:string){
  if(from===to)return 0;
  if(this.isUncertain(from)||this.isUncertain(to))return Number.NaN;
  // Complete windows and ordinary overlap chains have a linear proof. Avoid
  // materializing quadratic transitive closure for this common case.
  const chains=this.linearChains(),a=chains?.get(from),b=chains?.get(to);
  if(a&&b)return a.head===b.head?Math.sign(a.index-b.index):0;
  const forward=this.reaches(from,to),backward=this.reaches(to,from);
  return forward&&backward?Number.NaN:forward?-1:backward?1:0;
 }
 observe(sequence:string[]){
  sequence.forEach(key=>this.addNode(key));
  for(let i=1;i<sequence.length;i++){
   const from=sequence[i-1]!,to=sequence[i]!;
   // Do not accumulate redundant shortcuts when windows overlap or repeat.
   if(from!==to&&!this.reaches(from,to))this.link(from,to);
  }
 }
 serialize():MemoryChronology{return {version:2,nodes:[...this.edges.keys()],edges:[...this.edges].flatMap(([from,to])=>[...to].map(next=>[from,next] as [string,string])),...(this.uncertain.size?{uncertain:[...this.uncertain]}:{})};}
}

/** Iterative SCC decomposition: long histories must not exhaust the call stack. */
function components(proof:MemoryChronology){
 const next=new Map<string,string[]>(),prior=new Map<string,string[]>();
 for(const key of [...proof.nodes,...proof.edges.flat()]){if(!next.has(key)){next.set(key,[]);prior.set(key,[]);}}
 for(const [a,b] of proof.edges){next.get(a)!.push(b);prior.get(b)!.push(a);}
 const visited=new Set<string>(),finished:string[]=[];
 for(const key of next.keys()){
  if(visited.has(key))continue;
  visited.add(key);const stack=[{key,index:0}];
  while(stack.length){
   const frame=stack.at(-1)!,targets=next.get(frame.key)!;
   if(frame.index===targets.length){finished.push(frame.key);stack.pop();continue;}
   const target=targets[frame.index++]!;
   if(!visited.has(target)){visited.add(target);stack.push({key:target,index:0});}
  }
 }
 const ids=new Map<string,number>(),groups:string[][]=[];
 for(const key of finished.reverse()){
  if(ids.has(key))continue;
  const id=groups.length,group:string[]=[],pending=[key];ids.set(key,id);
  while(pending.length){const current=pending.pop()!;group.push(current);
   for(const before of prior.get(current)!)if(!ids.has(before)){ids.set(before,id);pending.push(before);}
  }
  groups.push(group);
 }
 const edges=groups.map(()=>new Set<number>()),incoming=groups.map(()=>0);
 for(const [a,b] of proof.edges){const from=ids.get(a)!,to=ids.get(b)!;if(from!==to&&!edges[from]!.has(to)){edges[from]!.add(to);incoming[to]!++;}}
 const sorted=groups.flatMap((_,i)=>incoming[i]===0?[i]:[]);
 for(let i=0;i<sorted.length;i++)for(const to of edges[sorted[i]!]!){incoming[to]=incoming[to]!-1;if(incoming[to]===0)sorted.push(to);}
 return {ids,groups,edges,sorted};
}
function legacyUncertainty(proofs:MemoryChronology[]):MemoryChronology {
 const uncertain=new Set<string>();
 for(const proof of proofs){
  for(const key of proof.uncertain??[])uncertain.add(key);
  if(proof.version!==1)continue;
  for(const group of components(proof).groups)if(group.length>1)for(const key of group)uncertain.add(key);
  for(const [from,to] of proof.edges)if(from===to)uncertain.add(from);
 }
 return {version:2,nodes:[],edges:[],uncertain:[...uncertain]};
}

/** Native order is stronger than timestamps. Disqualify both endpoints of
 * every clock inversion, including inversions through untimed intermediates. */
function consistentTimes(native:MemoryOrder,times:Map<string,Set<number>>){
 const {ids,groups,edges,sorted}=components(native.serialize()),values=new Map<string,number>();
 const high=groups.map(()=>-Infinity),low=groups.map(()=>Infinity);
 for(const [key,candidates] of times){
  if(candidates.size!==1||native.isUncertain(key))continue;
  const time=[...candidates][0]!,id=ids.get(key)!;values.set(key,time);
  high[id]=Math.max(high[id]!,time);low[id]=Math.min(low[id]!,time);
 }
 for(const id of sorted)for(const to of edges[id]!)high[to]=Math.max(high[to]!,high[id]!);
 for(const id of [...sorted].reverse())for(const to of edges[id]!)low[id]=Math.min(low[id]!,low[to]!);
 return [...values].filter(([key,time])=>high[ids.get(key)!]!<=time&&low[ids.get(key)!]!>=time);
}

type PriorPosition={source:MemorySource;order:number;timestamp?:string|null;timeline?:string;observedOrder?:{timeline:string;order:number}};
function legacyOrder(legacy:PriorPosition[]){
 const order=new MemoryOrder(),timelines=new Map<string,Map<string,Set<number>>>();
 for(const entry of legacy){
  const key=memoryMessageKey(entry.source);order.addNode(key);
  const synthetic=createHash('sha256').update(JSON.stringify(['legacy',entry.source.sessionId,entry.source.channel])).digest('hex');
  for(const position of [{timeline:entry.timeline,order:entry.order},entry.observedOrder]){
   if(!position?.timeline||position.timeline===synthetic||!Number.isInteger(position.order)||position.order<0)continue;
   const timeline=JSON.stringify([entry.source.sessionId,entry.source.channel,position.timeline]);
   const group=timelines.get(timeline)??new Map<string,Set<number>>(),positions=group.get(key)??new Set<number>();
   positions.add(position.order);group.set(key,positions);timelines.set(timeline,group);
  }
 }
 for(const group of timelines.values()){
  // Conflicting positions or ties between different messages do not establish
  // a window. Never let stable array/Map order break such a tie.
  if([...group.values()].some(values=>values.size!==1))continue;
  const positions=[...group].map(([key,values])=>[key,[...values][0]!] as const);
  if(new Set(positions.map(([,position])=>position)).size!==positions.length)continue;
  order.observe(positions.sort((a,b)=>a[1]-b[1]).map(([key])=>key));
 }
 return order;
}
const entryTimes=(entries:PriorPosition[]):[string,number][]=>entries.flatMap(entry=>{
 const time=Date.parse(entry.timestamp??'');return Number.isFinite(time)?[[memoryMessageKey(entry.source),time]]:[];
});
export function observeMemoryOrder(snapshot:SessionDialogueSnapshot,channel:MemoryChannel,previous?:MemoryChronology,legacy:PriorPosition[]=[]){
 const supported=!snapshot.complete&&previous?.version===2?previous:undefined;
 const order=snapshot.complete?new MemoryOrder():supported?new MemoryOrder([supported]):new MemoryOrder([legacyOrder(legacy).serialize(),legacyUncertainty(previous?[previous]:[])]);
 const times=new Map(snapshot.complete?[]:supported?.timestamps??entryTimes(legacy));
 for(const message of snapshot.messages){
  const key=memoryMessageKey({sessionId:snapshot.sessionId,channel,messageId:message.id}),time=Date.parse(message.timestamp??'');
  if(Number.isFinite(time))times.set(key,time);else times.delete(key);
 }
 order.observe(snapshot.messages.map(m=>memoryMessageKey({sessionId:snapshot.sessionId,channel,messageId:m.id})));
 return {...order.serialize(),timestamps:[...times]};
}

/** Keep temporal anchors even when their text is empty or their semantic layer
 * is excluded from a project view. Equal timestamps never order one another. */
export function memoryEvidenceOrder(proofs:MemoryChronology[],entries:PriorPosition[]){
 const supported=proofs.filter(proof=>proof.version===2),covered=new Set(supported.flatMap(proof=>proof.nodes));
 const legacy=entries.filter(entry=>!covered.has(memoryMessageKey(entry.source)));
 const native=new MemoryOrder([...supported,legacyOrder(legacy).serialize(),legacyUncertainty(proofs)]);
 const times=new Map<string,Set<number>>();
 for(const [key,time] of [...supported.flatMap(proof=>proof.timestamps??[]),...entryTimes(legacy)]){
  if(!native.has(key)||!Number.isFinite(time))continue;
  const values=times.get(key)??new Set<number>();values.add(time);times.set(key,values);
 }
 const buckets=new Map<number,string[]>();
 for(const [key,time] of consistentTimes(native,times)){
  const keys=buckets.get(time)??[];keys.push(key);buckets.set(time,keys);
 }
 const edges:[string,string][]=[];let previous:number|undefined;
 for(const [time,keys] of [...buckets].sort((a,b)=>a[0]-b[0])){
  // Two separate boundary nodes avoid cycles/false ordering within a time tie.
  const before=`time-before:${time}`,after=`time-after:${time}`;
  if(previous!==undefined)edges.push([`time-after:${previous}`,before]);
  for(const key of keys)edges.push([before,key],[key,after]);
  previous=time;
 }
 return {native,temporal:new MemoryOrder([native.serialize(),{version:2,nodes:[],edges}])};
}
