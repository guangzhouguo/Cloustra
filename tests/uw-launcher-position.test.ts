import { describe,expect,it } from 'vitest';
import { clampLauncher,restoreLauncherPosition,launcherFraction,installLauncherDrag } from '../src/client/uw-launcher-position';

const bounds={left:12,top:12,right:378,bottom:690};
describe('movable UW launcher',()=>{
  it('clamps the whole launcher inside keyboard-constrained and safe visible bounds',()=>{
    expect(clampLauncher({x:-40,y:900},bounds,{width:110,height:44})).toEqual({x:12,y:646});
    expect(clampLauncher({x:360,y:600},{...bounds,bottom:330},{width:110,height:44})).toEqual({x:268,y:286});
  });
  it('stores only relative per-device position and restores it across viewport changes',()=>{
    const fraction=launcherFraction({x:268,y:646},bounds,{width:110,height:44});expect(fraction).toEqual({x:1,y:1});
    expect(restoreLauncherPosition(JSON.stringify(fraction),{...bounds,right:768,bottom:900},{width:110,height:44})).toEqual({x:658,y:856});
    for(const raw of ['bad','null','{"x":3,"y":0}','{"x":0,"y":"1"}'])expect(restoreLauncherPosition(raw,bounds,{width:110,height:44})).toBeNull();
  });
  it('preserves a dragged top anchor through keyboard clipping and restores it on close',()=>{
    const saved=JSON.stringify({...launcherFraction({x:200,y:500},bounds,{width:46,height:46}),top:500,width:366});
    expect(restoreLauncherPosition(saved,{...bounds,bottom:330},{width:46,height:46})).toEqual({x:200,y:284});
    expect(restoreLauncherPosition(saved,bounds,{width:46,height:46})).toEqual({x:200,y:500});
    expect(restoreLauncherPosition(saved,{...bounds,right:768},{width:46,height:46})?.x).toBeGreaterThan(200);
  });
  it('keeps taps clickable, persists a drag, suppresses its accidental click, and allows the next tap',()=>{
    const handle=Object.assign(new EventTarget(),{setPointerCapture(){},releasePointerCapture(){}});
    let point={x:250,y:550};let saves=0;
    const drag=installLauncherDrag(handle as unknown as HTMLElement,{position:()=>point,bounds:()=>bounds,size:()=>({width:110,height:44}),onMove:next=>{point=next;},onPersist:()=>{saves++;}});
    const pointer=(type:string,x:number,y:number)=>{const event=new Event(type,{cancelable:true});Object.assign(event,{pointerId:1,isPrimary:true,button:0,clientX:x,clientY:y});handle.dispatchEvent(event);};
    const click=()=>{const event=new Event('click',{cancelable:true});Object.assign(event,{detail:1});handle.dispatchEvent(event);return event.defaultPrevented;};
    pointer('pointerdown',280,565);pointer('pointerup',280,565);expect(click()).toBe(false);expect(saves).toBe(0);
    pointer('pointerdown',280,565);pointer('pointermove',50,100);pointer('pointerup',50,100);expect(point).toEqual({x:20,y:85});expect(saves).toBe(1);expect(click()).toBe(true);
    pointer('pointerdown',40,100);pointer('pointerup',40,100);expect(click()).toBe(false);
    drag.destroy();pointer('pointerdown',40,100);pointer('pointermove',150,200);expect(saves).toBe(1);expect(point).toEqual({x:20,y:85});
  });
  it('ignores secondary touches and clamps moved position on viewport resize',()=>{
    const handle=Object.assign(new EventTarget(),{setPointerCapture(){},releasePointerCapture(){}});let point={x:250,y:550};let current=bounds;
    const drag=installLauncherDrag(handle as unknown as HTMLElement,{position:()=>point,bounds:()=>current,size:()=>({width:110,height:44}),onMove:next=>{point=next;},onPersist(){}});
    const event=new Event('pointerdown');Object.assign(event,{pointerId:2,isPrimary:false,button:0,clientX:0,clientY:0});handle.dispatchEvent(event);
    current={...bounds,bottom:320};drag.clamp();expect(point).toEqual({x:250,y:276});drag.destroy();
  });
});
