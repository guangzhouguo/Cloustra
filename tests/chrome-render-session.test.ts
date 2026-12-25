import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {ChromeRenderFrames} from '../src/server/browser/chrome/render-session.js';
import {CHROME_RENDER_LIMITS,type ChromeRenderFrame} from '../src/shared/chrome-render.js';
const viewportId=randomUUID();
function sample(text:string){const bytes=Buffer.from(text),frame:ChromeRenderFrame={frameId:randomUUID(),viewportId,width:320,height:480,scrollX:0,scrollY:0,size:bytes.length,mime:'image/jpeg'};return {bytes,frame};}
it('retains two delivered frames and only the newest unsent candidate without mutating delivered bytes',async()=>{
 const frames=new ChromeRenderFrames(),abort=new AbortController(),a=sample('first'),b=sample('second'),c=sample('third'),d=sample('latest');
 frames.offer(a.frame,a.bytes);expect(await frames.next(undefined,abort.signal,0)).toEqual(a.frame);a.bytes.fill(0);
 expect(Buffer.from(frames.chunk(a.frame.frameId,0).data,'base64').toString()).toBe('first');
 frames.offer(b.frame,b.bytes);expect(await frames.next(a.frame.frameId,abort.signal,0)).toEqual(b.frame);
 frames.offer(c.frame,c.bytes);frames.offer(d.frame,d.bytes);
 expect(frames.stats()).toMatchObject({delivered:2,pending:1,bytes:5+6+6});
 expect(await frames.next(b.frame.frameId,abort.signal,0)).toBeUndefined();
 frames.presented(a.frame.frameId);expect(frames.reference(a.frame.frameId)).toEqual(a.frame);
 expect(await frames.next(b.frame.frameId,abort.signal,0)).toEqual(d.frame);
 expect(()=>frames.chunk(c.frame.frameId,0)).toThrow();
 frames.presented(d.frame.frameId);expect(frames.stats()).toMatchObject({delivered:0,pending:0});
 frames.presented(a.frame.frameId);expect(frames.reference(d.frame.frameId)).toEqual(d.frame);frames.dispose();
});
it('cancels waiting readers, invalidates old view references and closes without retained listeners',async()=>{
 const frames=new ChromeRenderFrames(),abort=new AbortController(),a=sample('pixels');frames.offer(a.frame,a.bytes);
 await frames.next(undefined,abort.signal,0);frames.presented(a.frame.frameId);
 const waiting=frames.next(a.frame.frameId,abort.signal,20000);expect(frames.stats().listeners).toBe(1);abort.abort();
 await expect(waiting).rejects.toBeDefined();expect(frames.stats().listeners).toBe(0);
 const stale=frames.next(a.frame.frameId,new AbortController().signal,20000);frames.invalidate();await expect(stale).rejects.toMatchObject({status:409});
 expect(()=>frames.reference(a.frame.frameId)).toThrow();
 const closing=frames.next(undefined,new AbortController().signal,20000);frames.dispose();await expect(closing).rejects.toMatchObject({status:410});
 expect(frames.stats()).toMatchObject({delivered:0,pending:0,listeners:0,bytes:0});
});
it('enforces JPEG budgets and chunk boundaries without retaining an oversized candidate',async()=>{
 const frames=new ChromeRenderFrames(),a=sample('x'),bytes=Buffer.alloc(CHROME_RENDER_LIMITS.frameBytes+1);
 expect(()=>frames.offer({...a.frame,size:bytes.length},bytes)).toThrow();expect(frames.stats().bytes).toBe(0);
 const large=Buffer.alloc(CHROME_RENDER_LIMITS.chunkBytes+7,9);frames.offer({...a.frame,size:large.length},large);
 await frames.next(undefined,new AbortController().signal,0);
 const first=frames.chunk(a.frame.frameId,0);expect(Buffer.from(first.data,'base64')).toHaveLength(CHROME_RENDER_LIMITS.chunkBytes);expect(first.nextOffset).toBe(CHROME_RENDER_LIMITS.chunkBytes);
 const last=frames.chunk(a.frame.frameId,first.nextOffset!);expect(last.offset).toBe(CHROME_RENDER_LIMITS.chunkBytes);expect(last.nextOffset).toBeUndefined();expect(Buffer.from(last.data,'base64')).toHaveLength(7);
 expect(()=>frames.chunk(a.frame.frameId,1)).toThrow();frames.dispose();
});
