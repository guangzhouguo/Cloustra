import {expect,it} from 'vitest';
import type {UwDocumentPoint} from '../src/shared/uw-documents';
import {inkPoint,taperedInk,smoothInkPoint} from '../src/client/document-ink';
import {DocumentDrawing} from '../src/client/uw-document-client';
import {documentSaveSchema} from '../src/server/uw/documents';
const pen={width:8,style:'pressure' as const};
it('keeps pressure, tapered ends and chosen width through commit, with no pressure required',()=>{
 const drawing=new DocumentDrawing();
 drawing.begin(1,1,'ink','#000000',inkPoint({x:.1,y:.2},pen,.2,'pen'),pen,{width:600,height:800});
 drawing.move(1,inkPoint({x:.2,y:.2},pen,.2,'pen'));
 drawing.move(1,inkPoint({x:.3,y:.2},pen,.9,'pen'));
 const edit=drawing.finish(1,inkPoint({x:.4,y:.2},pen,.9,'pen'),1)!;
 expect(edit.strokeWidth).toBe(8);const widths=edit.points!.map(p=>p.width!);
 expect(widths[2]).toBeGreaterThan(widths[1]*2);expect(widths[0]).toBeLessThan(widths[1]);expect(widths[3]).toBeLessThan(widths[2]);
 expect(inkPoint({x:0,y:0},pen,0,'pen').width).toBeGreaterThan(0);
 expect(inkPoint({x:0,y:0},{width:3,style:'uniform'},1,'pen').width).toBe(3);
 expect(documentSaveSchema.parse({requestId:'11111111-1111-4111-8111-111111111111',revision:0,edits:[edit]}).edits[0]).toEqual(edit);
});

it('reduces small alternating jitter without losing the release endpoint',()=>{
 const size={width:600,height:800},pen={width:4,style:'uniform' as const,smoothing:.6};
 let previous:UwDocumentPoint={x:.1,y:.5,width:4};
 const drawing=new DocumentDrawing();drawing.begin(1,1,'ink','#000000',previous,pen,size);
 const ys:number[]=[];
 for(let i=1;i<=40;i++){
  const point={x:.1+i/2000,y:.5+(i%2?1:-1)/800,width:4};
  previous=smoothInkPoint(previous,point,size,pen);ys.push(previous.y);
  drawing.sample(1,point);
 }
 expect(Math.max(...ys)-Math.min(...ys)).toBeLessThan(1.5/800);
 const endpoint={x:.2,y:.5,width:4};
 expect(drawing.finish(1,endpoint,1)?.points?.at(-1)).toEqual(endpoint);
 expect(smoothInkPoint({x:0,y:0,width:1},endpoint,size,{...pen,smoothing:0})).toEqual(endpoint);
});

it('retains the whole long stroke while collecting samples without preview renders',()=>{
 const drawing=new DocumentDrawing();
 drawing.begin(1,1,'ink','#000000',{x:0,y:.5,width:2},{width:2,style:'uniform'}, {width:600,height:800});
 for(let i=1;i<=5000;i++)drawing.sample(1,{x:i/5000,y:.5+Math.sin(i/100)*.1,width:2});
 const points=drawing.finish(1,{x:1,y:.5,width:2},1)!.points!;
 expect(points.length).toBeLessThanOrEqual(2000);expect(points[0].x).toBe(0);expect(points.at(-1)!.x).toBe(1);
 expect(Math.max(...points.slice(1).map((p,i)=>p.x-points[i].x))).toBeLessThan(.01);
 drawing.begin(2,1,'ink','#000000',{x:0,y:0});drawing.sample(2,{x:1,y:1});drawing.cancel();
 expect(drawing.preview(2)).toBeNull();
});
it('keeps taps as dots, bounds long strokes, and retains legacy payloads',()=>{
 const d=new DocumentDrawing();d.begin(1,1,'ink','#000000',{x:.2,y:.2,width:2},pen,{width:600,height:800});
 expect(d.finish(1,{x:.2,y:.2,width:2},1)?.points).toHaveLength(2);
 d.begin(2,1,'ink','#000000',{x:0,y:0});for(let i=1;i<2200;i++)d.move(2,{x:i/3000,y:.5});
 const edit=d.finish(2,{x:1,y:.5},1)!;expect(edit.points).toHaveLength(2000);expect(edit.strokeWidth).toBeUndefined();
 for(const width of [-1,0,13,NaN,Infinity])expect(documentSaveSchema.safeParse({requestId:'11111111-1111-4111-8111-111111111111',revision:0,edits:[{...edit,points:[{x:0,y:0,width},{x:1,y:1}]}]}).success).toBe(false);
 expect(taperedInk([{x:0,y:0,width:2},{x:1,y:0,width:2}],600,800,{width:2,style:'uniform'}).map(p=>p.width)).toEqual([2,2]);
});
