import {expect,it} from 'vitest';
import {MemoryOrder,memoryEvidenceOrder,type MemoryChronology} from '../src/server/session-memory-order';

const closure=(edges:boolean[][])=>{
 const reached=edges.map((row,i)=>row.map((value,j)=>value||i===j));
 for(let k=0;k<reached.length;k++)for(let i=0;i<reached.length;i++)for(let j=0;j<reached.length;j++)reached[i]![j] ||= reached[i]![k]!&&reached[k]![j]!;
 return reached;
};
const relation=(reached:boolean[][],i:number,j:number)=>i===j?0:reached[i]![j]&&reached[j]![i]?NaN:reached[i]![j]?-1:reached[j]![i]?1:0;

it('matches an independent closure oracle for every three-node graph and clock assignment',()=>{
 const keys=['a','b','c'],pairs=keys.flatMap((_,i)=>keys.flatMap((_,j)=>i===j?[]:[[i,j] as const]));
 let checks=0;
 for(let mask=0;mask<64;mask++)for(let clocks=0;clocks<64;clocks++){
  const edges=keys.map(()=>keys.map(()=>false)),times=keys.map((_,i)=>Math.floor(clocks/4**i)%4-1);
  pairs.forEach(([i,j],bit)=>{edges[i]![j]=Boolean(mask&(1<<bit));});
  const native=closure(edges);
  // This oracle uses only all-pairs reachability, independently of production
  // SCCs, DAG propagation, bucket nodes and linear-chain optimization.
  const eligible=times.map((time,i)=>time>=0&&!times.some((other,j)=>other>=0&&((native[i]![j]&&time>other)||(native[j]![i]&&other>time))));
  const temporal=closure(edges.map((row,i)=>row.map((edge,j)=>edge||eligible[i]!&&eligible[j]!&&times[i]!<times[j]!)));
  const proof:MemoryChronology={version:2,nodes:keys,edges:pairs.filter(([i,j])=>edges[i]![j]).map(([i,j])=>[keys[i]!,keys[j]!]),timestamps:times.flatMap((time,i)=>time<0?[]:[[keys[i]!,time]])};
  const actual=memoryEvidenceOrder([proof],[]);
  for(let i=0;i<3;i++)for(let j=0;j<3;j++){
   expect(actual.native.compare(keys[i]!,keys[j]!),`native: graph=${mask}, clocks=${clocks}, ${i}/${j}`).toBe(relation(native,i,j));
   expect(actual.temporal.compare(keys[i]!,keys[j]!),`time: graph=${mask}, clocks=${clocks}, ${i}/${j}`).toBe(relation(temporal,i,j));checks++;
  }
 }
 expect(checks).toBe(36864);
});

it('isolates migrated uncertainty from other chains and from timestamp bridges',()=>{
 const old:MemoryChronology={version:1,nodes:['a','b','c','d'],edges:[['a','b'],['b','a'],['b','c']]};
 const current:MemoryChronology={version:2,nodes:['a','b','c','d','x','y'],edges:[['a','c'],['c','d']],timestamps:[['a',0],['b',4],['x',1],['y',2]]};
 for(const proofs of [[old,current],[current,old]]){
  const {native,temporal}=memoryEvidenceOrder(proofs,[]);
  expect(native.compare('a','c')).toBeNaN();expect(native.compare('c','d')).toBe(-1);
  expect(temporal.compare('x','y')).toBe(-1);expect(temporal.compare('x','c')).toBe(0);
  expect(new MemoryOrder([JSON.parse(JSON.stringify(native.serialize()))]).compare('a','b')).toBeNaN();
 }
});

it('handles long inverted chains without recursion or losing their native order',()=>{
 const keys=Array.from({length:12000},(_,i)=>String(i));
 const proof:MemoryChronology={version:2,nodes:keys,edges:keys.slice(1).map((key,i)=>[keys[i]!,key]),timestamps:keys.map((key,i)=>[key,keys.length-i])};
 const {native,temporal}=memoryEvidenceOrder([proof],[]);
 expect(native.compare(keys[0]!,keys.at(-1)!)).toBe(-1);
 expect(temporal.compare(keys[0]!,keys.at(-1)!)).toBe(-1);
 expect(temporal.serialize().nodes.some(key=>key.startsWith('time-'))).toBe(false);
});
