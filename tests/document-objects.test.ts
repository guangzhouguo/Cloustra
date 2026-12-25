import {expect,it} from 'vitest';
import type {UwDocument,UwDocumentObject} from '../src/shared/uw-documents';
import {DocumentEdits} from '../src/client/uw-document-client';
import {eraseHits,moveObjects,objectInPolygon,rectanglePolygon} from '../src/client/document-objects';
const size={width:600,height:800};
const stroke:UwDocumentObject={id:'11111111-1111-4111-8111-111111111111',page:1,type:'ink',color:'#ff0000',strokeWidth:4,points:[{x:.1,y:.1,width:1},{x:.4,y:.4,width:6}]};
function document():UwDocument{return {id:'22222222-2222-4222-8222-222222222222',threadId:'33333333-3333-4333-8333-333333333333',name:'note.pdf',kind:'pdf',revision:1,pageCount:1,sourcePath:'/fixture.pdf',downloadUrl:'',documentFormat:'ink-v1',ink:{version:1,objects:[structuredClone(stroke)]},marks:[{id:stroke.id,page:1,type:'ink',rect:{x:.1,y:.1,width:.3,height:.3}}],comments:[{id:'44444444-4444-4444-8444-444444444444',text:'move this',markIds:[stroke.id]}]};}

it('hits thin strokes precisely, including crossings between pointer samples, without erasing their entire bounding box',()=>{
 expect(eraseHits(stroke,{x:.1,y:.4},{x:.15,y:.4},size,4)).toBe(false);
 expect(eraseHits(stroke,{x:.05,y:.3},{x:.4,y:.05},size,4)).toBe(true);
 expect(eraseHits(stroke,{x:.4,y:.405},{x:.4,y:.405},size,2)).toBe(true);
 const dot={...stroke,points:[{x:.2,y:.2},{x:.2,y:.2}]};
 expect(eraseHits(dot,{x:.2,y:.2},{x:.2,y:.2},size,2)).toBe(true);
});
it('selects strokes crossing a lasso boundary but excludes empty corners of their bounding boxes',()=>{
 expect(objectInPolygon(stroke,rectanglePolygon({x:.1,y:.3,width:.05,height:.05}),size)).toBe(false);
 expect(objectInPolygon(stroke,[{x:.2,y:.1},{x:.35,y:.25},{x:.2,y:.4},{x:.1,y:.25}],size)).toBe(true);
 const highlight:UwDocumentObject={id:'h',page:1,type:'highlight',rect:{x:.1,y:.1,width:.5,height:.5}};
 expect(objectInPolygon(highlight,rectanglePolygon({x:.2,y:.2,width:.05,height:.05}),size)).toBe(true);
});
it('clamps a selected group as a whole while preserving relative positions and pressure widths',()=>{
 const other={...stroke,id:'second',points:stroke.points!.map(point=>({...point,x:point.x+.2}))};
 const moved=moveObjects([stroke,other],1,-1,size);
 expect(moved[1].points![0].x-moved[0].points![0].x).toBeCloseTo(.2);
 expect(moved[0].points!.map(point=>point.width)).toEqual([1,6]);
 expect(moved.flatMap(object=>object.points!).every(point=>point.x>=0&&point.x<=1&&point.y>=0&&point.y<=1)).toBe(true);
 expect(stroke.points![0]).toEqual({x:.1,y:.1,width:1});
});
it('reopens persisted objects, moves comment regions, erases linked comments and restores the whole operation with undo/redo',()=>{
 const draft=new DocumentEdits(document());expect(draft.dirty).toBe(false);
 const moved=moveObjects(draft.objects,.1,.1,size);draft.updateObjects(moved);
 expect(draft.marks[0].rect.x).toBeGreaterThan(.19);expect(draft.comments[0].markIds).toEqual([stroke.id]);
 draft.updateObjects([],[stroke.id]);expect(draft.objects).toEqual([]);expect(draft.comments).toEqual([]);expect(draft.marks).toEqual([]);
 draft.undo();expect(draft.comments).toHaveLength(1);expect(draft.objects).toEqual(moved);
 draft.redo();expect(draft.objects).toEqual([]);
 draft.undo();draft.updateObjects([{...moved[0],color:'#0000ff'}]);expect(draft.canRedo).toBe(false);
});
it('reuses exact full-state save requests and keeps a draft when the server does not acknowledge its objects',()=>{
 const draft=new DocumentEdits(document());draft.updateObjects([],[stroke.id]);
 const request=draft.saveRequest('request-a');expect(draft.saveRequest('request-b')).toBe(request);expect(request.edits).toEqual([]);expect(request.ink?.objects).toEqual([]);
 expect(()=>draft.saved({...document(),revision:2},request)).toThrow(/未确认/);expect(draft.dirty).toBe(true);
 const saved={...document(),revision:2,ink:request.ink,marks:[],comments:[]};draft.saved(saved,request);
 expect(draft.dirty).toBe(false);expect(draft.canUndo).toBe(false);expect(new DocumentEdits(saved).objects).toEqual([]);
});

it('accepts a server acknowledgement that normalizes object property order without changing the stroke',()=>{
 const draft=new DocumentEdits(document());draft.updateObjects([{...stroke,color:'#0000ff'}]);const request=draft.saveRequest('save');
 const reordered=Object.fromEntries(Object.entries(request.ink!.objects[0]).reverse()) as UwDocumentObject;
 draft.saved({...document(),revision:2,ink:{version:1,objects:[reordered]}},request);expect(draft.dirty).toBe(false);
});
