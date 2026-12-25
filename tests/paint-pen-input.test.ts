import {afterEach,expect,it,vi} from 'vitest';
import * as paint from '../src/client/paint-engine';
afterEach(()=>vi.unstubAllGlobals());
function fixture(){
 class Input extends Event{clientX=0;clientY=0;pointerId=7;pointerType='pen';buttons=1;button=0;pressure=.35;isPrimary=true;stopped=false;constructor(type:string,options:object={}){super(type,{cancelable:true});for(const [key,value] of Object.entries(options))if(key!=='bubbles'&&key!=='cancelable')Object.defineProperty(this,key,{value,writable:true,configurable:true});}override stopImmediatePropagation(){this.stopped=true;super.stopImmediatePropagation();}}
 const listeners=new Map<string,Set<(e:Input)=>void>>(),seen:Input[]=[],pressure: number[]=[];
 const canvas={style:{touchAction:''},focus:vi.fn(),setPointerCapture:vi.fn(),dispatchEvent(event:Input){Object.defineProperty(event,'target',{value:canvas,configurable:true});for(const f of listeners.get(event.type)??[]) {f(event);if(event.stopped)return false;}seen.push(event);if(event.type.startsWith('pointer')&&event.pointerType==='pen')pressure.push(event.pressure);return true;}};
 const win={location:new URL('https://fixture.test'+paint.PAINT_ENGINE_URL),document:{querySelector:()=>canvas,getElementById:()=>null},MouseEvent:Input,PointerEvent:Input,Event,dispatchEvent:vi.fn(),addEventListener:(type:string,f:(e:Input)=>void)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type)!.add(f);},removeEventListener:(type:string,f:(e:Input)=>void)=>listeners.get(type)?.delete(f)};
 vi.stubGlobal('location',new URL('https://fixture.test/'));
 const bridge=(paint as typeof paint&{bridgePaintPen:(f:HTMLIFrameElement)=>()=>void}).bridgePaintPen;
 expect(bridge).toBeTypeOf('function');
 const viewport={scrollLeft:0,scrollTop:0,clientWidth:390,clientHeight:800,addEventListener:vi.fn(),removeEventListener:vi.fn()},frame={contentWindow:win,parentElement:viewport} as unknown as HTMLIFrameElement;
 const dispose=bridge(frame);
 const send=(type:string,options:object={})=>{const event=new Input(type,options);canvas.dispatchEvent(event);return event;};
 return {send,seen,pressure,dispose,listeners,frame,viewport,win};
}
it('delivers pen movement immediately without compatibility mouse events, retaining real pressure',()=>{
 const {send,seen,pressure}=fixture();send('pointerdown',{clientX:10});send('pointermove',{clientX:50,pressure:.8});
 expect(seen.filter(e=>e.type==='mousemove').map(e=>e.clientX)).toEqual([10,50]);expect(pressure).toEqual([.35,.8]);
 send('pointerup',{clientX:60,buttons:0,pressure:0});expect(seen.filter(e=>e.type==='pointerup')).toHaveLength(1);
});
it('forwards coalesced pen positions and pressure in order without repeating the endpoint',()=>{
 const {send,seen,pressure}=fixture();send('pointerdown',{clientX:10});
 send('pointermove',{clientX:40,pressure:.8,getCoalescedEvents:()=>[
  {clientX:20,clientY:0,pressure:.4},{clientX:30,clientY:0,pressure:.6},{clientX:40,clientY:0,pressure:.8},
 ]});
 expect(seen.filter(e=>e.type==='mousemove').map(e=>e.clientX)).toEqual([10,20,30,40]);
 expect(pressure).toEqual([.35,.4,.6,.8]);
});
it('bounds a stalled pen batch and falls back when coalesced samples are unavailable',()=>{
 const {send,seen}=fixture();send('pointerdown');
 send('pointermove',{clientX:1000,getCoalescedEvents:()=>Array.from({length:1000},(_,i)=>({clientX:i,clientY:0,pressure:.5}))});
 expect(seen.filter(e=>e.type==='mousemove').length).toBeLessThanOrEqual(66);
 send('pointermove',{clientX:1001,getCoalescedEvents:()=>{throw Error('not available');}});
 expect(seen.filter(e=>e.type==='mousemove').at(-1)?.clientX).toBe(1001);
});
it('does not deliver duplicate compatibility movement or palm touch while drawing, and releases on cancel',()=>{
 const {send,seen}=fixture();send('pointerdown');send('mousemove',{pointerType:'',clientX:20});send('touchstart',{changedTouches:[{touchType:'stylus'}]});send('pointerdown',{pointerType:'touch',pointerId:20});send('pointercancel');
 expect(seen.filter(e=>e.type==='mousemove'&&e.clientX===20)).toHaveLength(0);expect(seen.filter(e=>e.type==='touchstart')).toHaveLength(0);expect(seen.filter(e=>e.pointerType==='touch')).toHaveLength(0);expect(seen.filter(e=>e.type==='pointerup')).toHaveLength(1);
});
it('leaves finger and real mouse input intact after pen use and removes its listeners',()=>{
 const {send,seen,dispose,listeners}=fixture();send('pointerdown');send('pointerup',{buttons:0});send('pointermove',{pointerType:'mouse',buttons:0});send('mousemove',{pointerType:'',clientX:99});send('touchstart',{changedTouches:[{touchType:'direct'}]});
 expect(seen.some(e=>e.type==='mousemove'&&e.clientX===99)).toBe(true);expect(seen.some(e=>e.type==='touchstart')).toBe(true);dispose();expect([...listeners.values()].every(s=>!s.size)).toBe(true);
});
it('scrolls the menu with a finger without activating it or painting, accounting for the moving iframe',()=>{
 const {send,seen,frame,viewport}=fixture();const dispose=paint.bridgePaintToolTouch(frame);
 send('pointerdown',{pointerType:'touch',clientX:600,clientY:15});
 send('pointermove',{pointerType:'touch',clientX:500,clientY:15});expect(viewport.scrollLeft).toBe(100);
 send('pointermove',{pointerType:'touch',clientX:500,clientY:15});expect(viewport.scrollLeft).toBe(200);
 send('pointerup',{pointerType:'touch',clientX:500,clientY:15,buttons:0});
 expect(seen).toHaveLength(0);dispose();
});
it('keeps a menu tap working and ignores a cancelled or vertical swipe',()=>{
 const {send,seen,frame}=fixture();const dispose=paint.bridgePaintToolTouch(frame);
 send('pointerdown',{pointerType:'touch',clientX:50,clientY:15});expect(seen).toHaveLength(0);
 send('pointerup',{pointerType:'touch',clientX:50,clientY:15,buttons:0});
 expect(seen.map(e=>e.type)).toEqual(['mousemove','pointerdown','pointerup']);seen.length=0;
 send('pointerdown',{pointerType:'touch',clientX:50,clientY:15});send('pointercancel',{pointerType:'touch'});
 send('pointerdown',{pointerType:'touch',clientX:50,clientY:15});send('pointermove',{pointerType:'touch',clientX:50,clientY:70});send('pointerup',{pointerType:'touch',clientX:50,clientY:70,buttons:0});
 expect(seen).toHaveLength(0);dispose();
});

it('updates native popup bounds when the visible tools slice resizes or scrolls and disconnects',()=>{
 const {frame,viewport,win}=fixture();let onResize=()=>{};const disconnect=vi.fn();
 vi.stubGlobal('ResizeObserver',class{constructor(callback:()=>void){onResize=callback;}observe(){}disconnect=disconnect;});
 const stop=paint.bridgePaintVisibleArea(frame);
 const bounds=()=>JSON.parse((win as typeof win&{macButlerVisibleRect:string}).macButlerVisibleRect);
 expect(bounds()).toEqual([0,0,390,800]);
 viewport.scrollLeft=710;viewport.scrollTop=40;viewport.clientWidth=820;onResize();
 expect(bounds()).toEqual([710,40,820,800]);
 expect(win.dispatchEvent).toHaveBeenCalled();stop();expect(disconnect).toHaveBeenCalled();expect(viewport.removeEventListener).toHaveBeenCalledWith('scroll',expect.any(Function));
});
