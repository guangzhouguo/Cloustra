import {afterEach,expect,it,vi} from 'vitest';
import {LiveDocumentInk} from '../src/client/document-ink-live';
afterEach(()=>vi.unstubAllGlobals());
it('draws 1200 input points in linear work across frames and releases the bitmap',()=>{
 vi.stubGlobal('window',{devicePixelRatio:2});
 const context={setTransform:vi.fn(),beginPath:vi.fn(),arc:vi.fn(),fill:vi.fn(),moveTo:vi.fn(),lineTo:vi.fn(),closePath:vi.fn(),fillStyle:''};
 const canvas={width:0,height:0,getContext:()=>context} as unknown as HTMLCanvasElement;
 const live=new LiveDocumentInk(canvas,{width:600,height:800});live.begin({width:600,height:800},'#123456');
 for(let start=0;start<1200;start+=40)live.append(Array.from({length:40},(_,i)=>({x:(start+i)/1200,y:.5,width:2})),2);
 expect(context.arc).toHaveBeenCalledTimes(1200);expect(context.moveTo).toHaveBeenCalledTimes(1199);expect(context.fillStyle).toBe('#123456');
 expect(canvas.width*canvas.height).toBeLessThanOrEqual(4_000_000);live.clear();expect(canvas.width).toBe(0);expect(canvas.height).toBe(0);
});
