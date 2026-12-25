import {afterEach,expect,it,vi} from 'vitest';
import {PAINT_ENGINE_URL,savePaintFile} from '../src/client/paint-engine';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function fixture(){
 const saves:Array<{resolve:(r:Response)=>void}>=[];
 class Anchor {download='part--region-11111111-1111-4111-8111-111111111111.psd';href='blob:https://fixture.test/a';click(){}}
 const original=Anchor.prototype.click;
 const canvas={focus(){},dispatchEvent(e:{type:string;key:string}){if(e.type==='keydown'&&e.key==='s')new Anchor().click();return true;}};
 const win={location:new URL('https://fixture.test'+PAINT_ENGINE_URL),HTMLAnchorElement:Anchor,KeyboardEvent:class {type:string;key:string;constructor(type:string,options:{key:string}){this.type=type;this.key=options.key;}},requestAnimationFrame:(f:()=>void)=>{f();return 1;},fetch:()=>new Promise<Response>(resolve=>saves.push({resolve})),document:{querySelector:()=>canvas,getElementById:()=>null}};
 vi.stubGlobal('location',new URL('https://fixture.test/'));
 return {frame:{contentWindow:win} as unknown as HTMLIFrameElement,saves,Anchor,original};
}
it('uses newly exported bytes, restores the save listener, and never reuses a previous save',async()=>{
 const {frame,saves,Anchor,original}=fixture();const first=savePaintFile(frame);saves[0].resolve(new Response('first'));expect(await(await first).text()).toBe('first');expect(Anchor.prototype.click).toBe(original);
 const second=savePaintFile(frame);saves[1].resolve(new Response('new stroke'));expect(await(await second).text()).toBe('new stroke');expect(Anchor.prototype.click).toBe(original);
});
it('aborting a region switch cannot inject the old export into a later switch',async()=>{
 const {frame,saves,Anchor,original}=fixture(),ctrl=new AbortController();const first=savePaintFile(frame,ctrl.signal),rejected=expect(first).rejects.toThrow('取消');ctrl.abort();await rejected;expect(Anchor.prototype.click).toBe(original);
 const next=savePaintFile(frame);saves[0].resolve(new Response('stale'));saves[1].resolve(new Response('current'));expect(await(await next).text()).toBe('current');expect(Anchor.prototype.click).toBe(original);
});
it('does not wait forever or leave an active capture when the editor does not export',async()=>{
 vi.useFakeTimers();const {frame,Anchor,original}=fixture(),pending=savePaintFile(frame),rejected=expect(pending).rejects.toThrow('未收到');await vi.advanceTimersByTimeAsync(20001);await rejected;expect(Anchor.prototype.click).toBe(original);
});
it('internal exports do not trigger browser downloads or the artwork save listener underneath',async()=>{
 const {frame,saves,Anchor,original}=fixture();
 const captured=vi.fn();const {capturePaintSaves}=await import('../src/client/paint-engine');
 const dispose=capturePaintSaves(frame,captured,vi.fn());const pending=savePaintFile(frame);
 expect(saves).toHaveLength(1);saves[0].resolve(new Response('region bytes'));await pending;
 expect(captured).not.toHaveBeenCalled();dispose();expect(Anchor.prototype.click).toBe(original);
});
