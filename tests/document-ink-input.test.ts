import {expect,it} from 'vitest';
import {inkSamples,type InkSample} from '../src/client/document-ink-input';
import {DocumentInkFilter,simplifyInk} from '../src/client/document-ink';
import {DocumentDrawing} from '../src/client/uw-document-client';
const sample=(timeStamp:number,extra:Partial<InkSample>={}):InkSample=>({pointerId:1,pointerType:'pen',clientX:100,clientY:200,pressure:.5,timeStamp,...extra});
it('orders, deduplicates, caps and expires coalesced batches, retaining the dispatched event',()=>{
 const points=Array.from({length:200},(_,i)=>sample(i));
 const result=inkSamples(sample(200,{clientX:200}),[...points.reverse(),sample(190),sample(200,{clientX:99})],50);
 expect(result).toHaveLength(64);expect(result[0].timeStamp).toBe(137);expect(result.at(-1)?.clientX).toBe(200);
 expect(inkSamples(sample(201),[sample(0),sample(180),sample(202)],195).map(p=>p.timeStamp)).toEqual([201]);
});
it('rejects nonfinite samples, invalid pressures and other pointers without rejecting the real origin',()=>{
 const invalid=[sample(1,{clientX:NaN}),sample(2,{clientY:Infinity}),sample(3,{pressure:2}),sample(4,{pressure:-1}),sample(5,{pointerId:2}),sample(6,{pointerType:'touch'})];
 expect(inkSamples(sample(7,{clientX:0,clientY:0}),invalid)).toEqual([sample(7,{clientX:0,clientY:0})]);
});
it.each([60,120,240])('filters stationary noise at %i Hz while bounding fast-motion lag',hz=>{
 const pen={width:4,style:'uniform' as const,smoothing:.6},size={width:600,height:800};
 const f=new DocumentInkFilter({x:.1,y:.5,width:4},size,pen,0);const ys:number[]=[];
 for(let i=1;i<=hz;i++)ys.push(f.sample({x:.1,y:.5+(i%2?1:-1)/800,width:4},i*1000/hz).y);
 expect((Math.max(...ys)-Math.min(...ys))*800).toBeLessThan(1.2);
 let latest={x:.1,y:.5,width:4};
 for(let i=1;i<=hz;i++)latest=f.sample({x:.1+.5*i/hz,y:.5,width:4},1000+i*1000/hz) as typeof latest;
 expect((.6-latest.x)*600).toBeLessThan(12);
});
it('smooths pressure separately, preserves uniform width, and does not snap to a raw release point',()=>{
 const size={width:600,height:800},pen={width:8,style:'pressure' as const,smoothing:.6};
 const f=new DocumentInkFilter({x:0,y:0,width:2},size,pen,0);let previous=2;
 for(let i=1;i<50;i++){const next=f.sample({x:i/100,y:0,width:i%2?7:2},i*1000/120);expect(Math.abs(next.width!-previous)).toBeLessThanOrEqual(.641);previous=next.width!;}
 const d=new DocumentDrawing();d.begin(1,1,'ink','#000',{x:.1,y:.2,width:2},pen,size,0);
 d.sample(1,{x:.11,y:.2,width:2},false,8);
 const end=d.finish(1,{x:.15,y:.2,width:2},1,16)!.points!.at(-1)!;
 expect(end.x).toBeGreaterThan(.1);expect(end.x).toBeLessThan(.15);
 const plain=new DocumentInkFilter({x:0,y:0,width:4},size,{width:4,style:'uniform',smoothing:0},0);
 expect(plain.sample({x:1,y:.5,width:4},8)).toEqual({x:1,y:.5,width:4});
});
it('simplifies a long stroke without losing endpoints or a pressure peak',()=>{
 const points=Array.from({length:2000},(_,i)=>({x:i/1999,y:.5,width:i===1000?7:2}));
 const result=simplifyInk(points,{width:600,height:800},8);
 expect(result.length).toBeLessThan(600);expect(result[0]).toEqual(points[0]);expect(result.at(-1)).toEqual(points.at(-1));expect(result.some(p=>p.width===7)).toBe(true);
});
it('never commits invalid coordinates, including invalid starting points',()=>{
 const d=new DocumentDrawing();expect(d.begin(1,1,'ink','#000',{x:NaN,y:0})).toBeNull();
 d.begin(1,1,'ink','#000',{x:0,y:0,width:2},{width:2,style:'uniform'},{width:600,height:800},0);
 d.sample(1,{x:Infinity,y:0},false,8);expect(d.finishAtLast(1,1)?.points?.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))).toBe(true);
});
