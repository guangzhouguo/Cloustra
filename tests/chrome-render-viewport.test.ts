import {EventEmitter} from 'node:events';
import {afterEach,expect,it,vi} from 'vitest';
import type {Page} from 'playwright-core';
import {ChromeRenderCapture} from '../src/server/browser/chrome/render-capture.js';
import type {ChromeRenderFrame} from '../src/shared/chrome-render.js';

// Only the JPEG size marker is needed at this protocol boundary; real raster
// decoding, colors and pointer coordinates are covered by the browser tests.
function jpeg(width:number,height:number,paint=0){const bytes=Buffer.from([255,216,255,192,0,8,8,0,0,0,0,paint]);bytes.writeUInt16BE(height,7);bytes.writeUInt16BE(width,9);return bytes;}
async function fixture(){
 vi.useFakeTimers();const frames:{frame:ChromeRenderFrame;bytes:Buffer}[]=[],errors:Error[]=[],cdp=new EventEmitter(),page=new EventEmitter();let paint=0,hold:Promise<void>|undefined;
 Object.assign(cdp,{detach:async()=>{},send:async(method:string,args:any)=>{
  if(method==='Page.getLayoutMetrics')return {cssVisualViewport:{pageX:10,pageY:20}};
  if(method==='Page.captureScreenshot'){const bytes=args.clip?jpeg(args.clip.width,args.clip.height,paint):jpeg(500,393,paint);await hold;return {data:bytes.toString('base64')};}
  return {};
 }});
 Object.assign(page,{context:()=>({newCDPSession:async()=>cdp}),setViewportSize:async()=>{},mainFrame:()=>page});
 const capture=await ChromeRenderCapture.attach(page as unknown as Page,{width:320,height:480,onFrame:(frame,bytes)=>frames.push({frame,bytes}),onInvalidated:()=>{},onError:e=>errors.push(e)});
 return {capture,frames,errors,setHold:(value:Promise<void>|undefined)=>hold=value,paint:()=>cdp.emit('Page.screencastFrame',{sessionId:++paint,data:jpeg(320,252,paint).toString('base64'),metadata:{deviceWidth:500,deviceHeight:393,scrollOffsetX:10,scrollOffsetY:20}})};
}
afterEach(()=>vi.useRealTimers());
it('recovers clamped screencast paints as full CSS viewport pixels and keeps subsequent changes flowing',async()=>{
 const f=await fixture();try{f.paint();await vi.advanceTimersByTimeAsync(0);
  expect(f.frames).toHaveLength(1);expect(f.frames[0].frame).toMatchObject({width:320,height:480,scrollX:10,scrollY:20});expect(f.frames[0].bytes).toEqual(jpeg(320,480,1));
  f.paint();await vi.advanceTimersByTimeAsync(100);expect(f.frames).toHaveLength(2);expect(f.frames[1].bytes).toEqual(jpeg(320,480,2));expect(f.errors).toEqual([]);
 }finally{await f.capture.dispose();}
});
it.each(['resize','dispose'] as const)('fences a delayed viewport sample after %s',async transition=>{
 const f=await fixture();let release=()=>{};try{f.setHold(new Promise<void>(r=>release=r));f.paint();await vi.advanceTimersByTimeAsync(0);
  if(transition==='resize')await f.capture.resize(400,500);else await f.capture.dispose();release();await vi.advanceTimersByTimeAsync(0);expect(f.frames).toEqual([]);
  if(transition==='resize'){f.setHold(undefined);f.paint();await vi.advanceTimersByTimeAsync(0);expect(f.frames).toHaveLength(1);expect(f.frames[0].frame).toMatchObject({width:400,height:500});}
  expect(f.errors).toEqual([]);
 }finally{release();await f.capture.dispose();}
});
