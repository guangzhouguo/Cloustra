import {afterEach,expect,it,vi} from 'vitest';
import {capturePaintSaves,PAINT_ENGINE_URL} from '../src/client/paint-engine';
afterEach(()=>vi.unstubAllGlobals());
it('keeps the original download but cancels delayed capture after disposal',async()=>{
  let resolve!:(response:Response)=>void;const delayed=new Promise<Response>(done=>{resolve=done;});
  const original=vi.fn();class Anchor {download='private.psd';href='blob:https://fixture.test/file';click(){original();}}
  vi.stubGlobal('location',new URL('https://fixture.test/'));
  const frame={contentWindow:{location:new URL('https://fixture.test'+PAINT_ENGINE_URL),HTMLAnchorElement:Anchor,fetch:()=>delayed,document:{querySelector:()=>({}),getElementById:()=>null}}} as unknown as HTMLIFrameElement;
  const saved=vi.fn(),error=vi.fn(),dispose=capturePaintSaves(frame,saved,error);
  new Anchor().click();dispose();resolve(new Response('PSD bytes'));
  await new Promise(done=>setTimeout(done,10));
  expect(original).toHaveBeenCalledTimes(1);expect(saved).not.toHaveBeenCalled();expect(error).not.toHaveBeenCalled();
  new Anchor().click();expect(original).toHaveBeenCalledTimes(2);
});
