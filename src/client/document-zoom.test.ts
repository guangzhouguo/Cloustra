import {describe,expect,it} from 'vitest';
import {installDocumentZoom} from './document-zoom';

type Contact={identifier:number;clientX:number;clientY:number};
const contact=(identifier:number,clientX:number,clientY:number):Contact=>({identifier,clientX,clientY});
function fixture(initialZoom=100,touchPan=false) {
  let zoom=initialZoom;
  const requested:number[]=[];
  let cancelled=0;
  const root=Object.assign(new EventTarget(),{
    scrollLeft:0,scrollTop:0,clientWidth:320,clientHeight:500,
    getBoundingClientRect:()=>({left:20,top:40,width:320,height:500}),
  });
  const pages=[0,1].map(index=>({
    getBoundingClientRect:()=>({left:30+Math.max(0,300-3*zoom)/2-root.scrollLeft,top:70+(index?4*zoom+48:0)-root.scrollTop,width:3*zoom,height:(index?4.5:4)*zoom}),
  }));
  Object.assign(root,{querySelectorAll:(selector:string)=>selector==='.uw-document-page'?pages:[]});
  const control=installDocumentZoom(root as unknown as HTMLElement,{getZoom:()=>zoom,onZoom:value=>requested.push(value),cancelDrawing:()=>{cancelled++;},touchPan:()=>touchPan});
  const touch=(type:string,contacts:Contact[])=>{
    const event=Object.assign(new Event(type,{cancelable:true}),{touches:Object.assign(contacts,{item:(index:number)=>contacts[index]??null})});
    root.dispatchEvent(event);return event;
  };
  const pointer=()=>{const event=Object.assign(new Event('pointerdown',{cancelable:true}),{pointerType:'touch',isPrimary:true});root.dispatchEvent(event);return event;};
  const wheel=(deltaY:number,extra:Record<string,unknown>={})=>{
    const event=Object.assign(new Event('wheel',{cancelable:true}),{deltaY,deltaMode:0,clientX:180,clientY:270,ctrlKey:false,metaKey:false,...extra});root.dispatchEvent(event);return event;
  };
  return {root,pages,requested,control,touch,pointer,wheel,cancelled:()=>cancelled,zoom:()=>zoom,
    commit:()=>{zoom=requested.at(-1)??zoom;control.applyZoom();},
    gesture:(type:string,extra:Record<string,unknown>={})=>{const event=Object.assign(new Event(type,{cancelable:true}),{scale:1,clientX:180,clientY:270,...extra});root.dispatchEvent(event);return event;},
  };
}

describe('document canvas zoom',()=>{
  it('keeps the remaining finger pan when a pinch renders after the finger has moved',()=>{
    const f=fixture(200,true);f.root.scrollLeft=100;f.root.scrollTop=100;
    f.touch('touchstart',[contact(1,100,200),contact(2,200,200)]);
    f.touch('touchmove',[contact(1,75,200),contact(2,225,200)]);
    f.touch('touchend',[contact(1,75,200)]);
    f.touch('touchmove',[contact(1,55,140)]);f.commit();
    expect(f.root.scrollLeft).toBeCloseTo(230);expect(f.root.scrollTop).toBeCloseTo(275);
    f.control.dispose();
  });
  it('continues panning with the remaining finger after a pinch on a reading surface',()=>{
    const f=fixture(200,true);f.root.scrollLeft=100;f.root.scrollTop=100;
    f.touch('touchstart',[contact(1,100,200),contact(2,200,200)]);
    f.touch('touchmove',[contact(1,75,200),contact(2,225,200)]);f.commit();
    const before={x:f.root.scrollLeft,y:f.root.scrollTop};
    f.touch('touchend',[contact(1,75,200)]);
    f.touch('touchmove',[contact(1,55,140)]);
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([before.x+20,before.y+60]);
    f.control.dispose();
  });
  it('leaves one-finger scrolling native and converts a two-finger pinch into document zoom',()=>{
    const f=fixture();
    expect(f.touch('touchstart',[contact(1,130,270)]).defaultPrevented).toBe(false);
    expect(f.touch('touchmove',[contact(1,130,250)]).defaultPrevented).toBe(false);
    expect(f.cancelled()).toBe(0);
    expect(f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]).defaultPrevented).toBe(true);
    expect(f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]).defaultPrevented).toBe(true);
    expect(f.requested).toEqual([200]);expect(f.cancelled()).toBe(1);
    f.control.dispose();
  });

  it('anchors the page point after rendering without moving any outer viewport',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([0,0]);
    f.commit();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,200]);
    expect(f.root.getBoundingClientRect()).toEqual({left:20,top:40,width:320,height:500});
    f.control.applyZoom();expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,200]);
    f.control.dispose();
  });

  it('uses the selected page geometry so fixed page labels and gaps do not drift',()=>{
    const f=fixture();f.root.scrollTop=400;
    // Page two starts at y=118 and is 450 px tall; y=343 is its midpoint.
    f.touch('touchstart',[contact(1,130,343),contact(2,230,343)]);
    f.touch('touchmove',[contact(1,80,343),contact(2,280,343)]);f.commit();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,1025]);
    f.control.dispose();
  });

  it('pans a two-finger translation even when no zoom state update is necessary',()=>{
    const f=fixture();f.root.scrollLeft=100;f.root.scrollTop=100;
    f.touch('touchstart',[contact(1,30,170),contact(2,130,170)]);
    f.touch('touchmove',[contact(1,50,200),contact(2,150,200)]);
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([80,70]);
    expect(f.requested).toEqual([]);
    f.control.dispose();
  });

  it('retains the final anchor until React commits even after touchend',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,105,270),contact(2,255,270)]);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    f.touch('touchend',[]);f.control.applyZoom();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([0,0]);
    f.commit();expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,200]);
    f.control.dispose();
  });

  it('tracks touch identifiers rather than list order or an unrelated third contact',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchstart',[contact(3,800,100),contact(2,230,270),contact(1,130,270)]);
    f.touch('touchmove',[contact(3,1500,0),contact(2,255,270),contact(1,105,270)]);
    expect(f.requested).toEqual([150]);
    f.control.dispose();
  });

  it('anchors a new pinch against committed geometry when the preceding pinch has not rendered',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    f.touch('touchend',[]);
    f.touch('touchstart',[contact(3,220,400),contact(4,280,400)]);
    f.commit();
    f.touch('touchmove',[contact(3,190,400),contact(4,310,400)]);f.commit();
    expect(f.requested).toEqual([200,400]);
    expect(f.root.scrollLeft).toBeCloseTo(520);expect(f.root.scrollTop).toBeCloseTo(730);
    f.control.dispose();
  });

  it('bounds pinch zoom and produces integer percentages',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,0,270),contact(2,1000,270)]);
    f.touch('touchmove',[contact(1,179,270),contact(2,181,270)]);
    f.touch('touchmove',[contact(1,113.3,270),contact(2,246.7,270)]);
    expect(f.requested).toEqual([400,50,133]);
    f.control.dispose();
  });

  it('does not divide by zero when two contacts initially overlap',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,180,270),contact(2,180,270)]);
    f.touch('touchmove',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    expect(f.requested).toEqual([200]);
    f.control.dispose();
  });

  it('blocks residual drawing until every finger has lifted then restores ordinary input',()=>{
    const f=fixture();let drawings=0;
    f.root.addEventListener('pointerdown',()=>{drawings++;});
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    expect(f.pointer().defaultPrevented).toBe(true);expect(drawings).toBe(0);
    f.touch('touchend',[contact(1,130,270)]);
    expect(f.touch('touchmove',[contact(1,140,270)]).defaultPrevented).toBe(true);
    expect(f.pointer().defaultPrevented).toBe(true);expect(drawings).toBe(0);
    f.touch('touchend',[]);
    expect(f.pointer().defaultPrevented).toBe(false);expect(drawings).toBe(1);
    f.control.dispose();
  });

  it('cancels interrupted gestures without leaving subsequent one-finger input blocked',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchcancel',[]);
    expect(f.touch('touchmove',[contact(4,130,270)]).defaultPrevented).toBe(false);
    expect(f.pointer().defaultPrevented).toBe(false);
    f.touch('touchstart',[contact(4,130,270),contact(5,230,270)]);
    f.touch('touchmove',[contact(4,80,270),contact(5,280,270)]);
    expect(f.requested).toEqual([200]);expect(f.cancelled()).toBe(2);
    f.control.dispose();
  });

  it('suppresses Safari gesture events without driving the same pinch a second time',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    for(const type of ['gesturestart','gesturechange','gestureend'])expect(f.gesture(type).defaultPrevented).toBe(true);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    expect(f.requested).toEqual([200]);
    f.control.dispose();
  });

  it('zooms a Safari trackpad gesture locally and preserves its final anchor after gestureend',()=>{
    const f=fixture();
    expect(f.gesture('gesturestart').defaultPrevented).toBe(true);
    expect(f.gesture('gesturechange',{scale:2}).defaultPrevented).toBe(true);
    f.gesture('gestureend',{scale:2});
    expect(f.requested).toEqual([200]);expect(f.cancelled()).toBe(1);
    f.commit();expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,200]);
    f.control.dispose();
  });

  it('lets the touch stream take ownership when Safari emits gesturestart before the second touch',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270)]);
    f.gesture('gesturestart');
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.gesture('gesturechange',{scale:2});
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    f.touch('touchend',[]);
    f.gesture('gesturechange',{scale:3});
    f.gesture('gestureend',{scale:3});
    expect(f.requested).toEqual([200]);expect(f.cancelled()).toBe(1);
    f.control.dispose();
  });

  it('does not also apply modified-wheel zoom while a Safari gesture is active',()=>{
    const f=fixture();
    f.gesture('gesturestart');f.gesture('gesturechange',{scale:2});
    expect(f.wheel(-Math.log(2)/.002,{ctrlKey:true}).defaultPrevented).toBe(true);
    f.gesture('gestureend',{scale:2});
    expect(f.requested).toEqual([200]);
    f.control.dispose();
  });

  it('leaves ordinary wheel scrolling alone and anchors modified-wheel document zoom',()=>{
    const f=fixture();
    expect(f.wheel(-100).defaultPrevented).toBe(false);expect(f.requested).toEqual([]);
    expect(f.wheel(-Math.log(2)/.002,{ctrlKey:true}).defaultPrevented).toBe(true);
    expect(f.requested).toEqual([200]);f.commit();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([150,200]);
    f.control.dispose();
  });

  it('accumulates modified-wheel changes before the next React render',()=>{
    const f=fixture();
    f.wheel(-Math.log(2)/.002,{metaKey:true});
    f.wheel(-Math.log(2)/.002,{metaKey:true});
    expect(f.requested).toEqual([200,400]);f.commit();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([450,600]);
    f.control.dispose();
  });

  it('removes every listener and abandons pending scroll work when disposed',()=>{
    const f=fixture();
    f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]);
    f.touch('touchmove',[contact(1,80,270),contact(2,280,270)]);
    f.control.dispose();f.control.dispose();f.commit();
    expect([f.root.scrollLeft,f.root.scrollTop]).toEqual([0,0]);
    expect(f.touch('touchstart',[contact(1,130,270),contact(2,230,270)]).defaultPrevented).toBe(false);
    expect(f.touch('touchmove',[contact(1,0,270),contact(2,400,270)]).defaultPrevented).toBe(false);
    expect(f.pointer().defaultPrevented).toBe(false);
    expect(f.wheel(-100,{ctrlKey:true}).defaultPrevented).toBe(false);
    for(const type of ['gesturestart','gesturechange','gestureend'])expect(f.gesture(type).defaultPrevented).toBe(false);
    expect(f.requested).toEqual([200]);expect(f.cancelled()).toBe(1);
  });
});

it('gives Pencil priority over palms and suppresses pinch until it lifts',()=>{
 const f=fixture();
 const pointer=(type:string,id:number,kind:string)=>{const e=Object.assign(new Event(type,{cancelable:true}),{pointerId:id,pointerType:kind});f.root.dispatchEvent(e);return e;};
 pointer('pointerdown',1,'pen');const cancellations=f.cancelled();
 expect(pointer('pointerdown',2,'touch').defaultPrevented).toBe(true);
 f.touch('touchstart',[contact(2,10,10),contact(3,30,30)]);f.touch('touchmove',[contact(2,0,0),contact(3,100,100)]);
 expect(f.cancelled()).toBe(cancellations);expect(f.requested).toEqual([]);
 pointer('pointerup',1,'pen');expect(pointer('pointerdown',4,'touch').defaultPrevented).toBe(true);
 f.control.dispose();
});
it('cancels a finger stroke as soon as the second hand touches and blocks the remaining finger',()=>{
 const f=fixture();
 const pointer=(type:string,id:number)=>{const e=Object.assign(new Event(type,{cancelable:true}),{pointerId:id,pointerType:'touch'});f.root.dispatchEvent(e);return e;};
 expect(pointer('pointerdown',1).defaultPrevented).toBe(false);
 expect(pointer('pointerdown',2).defaultPrevented).toBe(true);expect(f.cancelled()).toBe(1);
 expect(pointer('pointerup',2).defaultPrevented).toBe(true);expect(pointer('pointerup',1).defaultPrevented).toBe(true);
 expect(pointer('pointerdown',3).defaultPrevented).toBe(false);f.control.dispose();
});

it('pans with one finger on a Pencil surface and cleans up touch handling on dispose',()=>{
 const root=Object.assign(new EventTarget(),{scrollLeft:100,scrollTop:100,querySelectorAll:()=>[]});
 const control=installDocumentZoom(root as unknown as HTMLElement,{getZoom:()=>100,onZoom:()=>{},cancelDrawing:()=>{},touchPan:()=>true});
 const touch=(type:string,x:number,y:number)=>{const event=Object.assign(new Event(type,{cancelable:true}),{touches:type==='touchend'?[]:[contact(1,x,y)]});root.dispatchEvent(event);return event;};
 expect(touch('touchstart',100,100).defaultPrevented).toBe(true);touch('touchmove',80,60);
 expect([root.scrollLeft,root.scrollTop]).toEqual([120,140]);touch('touchend',80,60);control.dispose();
 expect(touch('touchstart',100,100).defaultPrevented).toBe(false);
});
