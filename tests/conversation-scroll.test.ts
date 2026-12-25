import { describe,expect,it } from 'vitest';
import { installConversationScroll } from '../src/client/conversation-scroll';

function fixture(height=300,onUserTop?:()=>void) {
  const viewport=Object.assign(new EventTarget(),{scrollTop:0,scrollHeight:1200,clientHeight:height});
  const content=new EventTarget();
  const window=new EventTarget();
  let resized=()=>{};let disconnected=false;
  const observed:unknown[]=[];const states:boolean[]=[];
  const observer={observe:(target:unknown)=>observed.push(target),disconnect:()=>{disconnected=true;}};
  const control=installConversationScroll(viewport as unknown as HTMLElement,content as unknown as HTMLElement,{window:window as Window,resizeObserver:callback=>{resized=callback;return observer;},onPaused:paused=>states.push(paused),onUserTop});
  return {viewport,content,control,observed,states,resize:()=>resized(),disconnected:()=>disconnected,scroll:(top:number)=>{viewport.scrollTop=top;viewport.dispatchEvent(new Event('scroll'));}};
}
describe('conversation scroll following',()=>{
  it('opens at latest and observes both late content growth and viewport resizing',()=>{
    const f=fixture();expect(f.viewport.scrollTop).toBe(900);expect(f.observed).toEqual([f.viewport,f.content]);
    f.viewport.scrollHeight=1700;f.resize();expect(f.viewport.scrollTop).toBe(1400);
    f.viewport.clientHeight=180;f.resize();expect(f.viewport.scrollTop).toBe(1520);
  });
  it('keeps same-count streamed updates and late PDF/image layouts pinned',()=>{
    const f=fixture();f.viewport.scrollHeight=1240;f.control.sync();expect(f.viewport.scrollTop).toBe(940);
    f.viewport.scrollHeight=2300;f.content.dispatchEvent(new Event('load'));expect(f.viewport.scrollTop).toBe(2000);
  });
  it('does not consume initial following while a hidden or loading viewport has no size',()=>{
    const f=fixture(0);expect(f.viewport.scrollTop).toBe(0);
    f.viewport.clientHeight=300;f.resize();expect(f.viewport.scrollTop).toBe(900);
  });
  it('preserves manual upward reading across polls, new messages and image growth',()=>{
    const f=fixture();f.scroll(450);expect(f.states.at(-1)).toBe(true);
    f.viewport.scrollHeight=1800;f.control.sync();f.resize();expect(f.viewport.scrollTop).toBe(450);
    f.content.dispatchEvent(new Event('load'));expect(f.viewport.scrollTop).toBe(450);
  });
  it('honors manual scrolling before a concurrent content resize or render can pull it down',()=>{
    const f=fixture();f.viewport.scrollHeight=1700;f.scroll(450);expect(f.viewport.scrollTop).toBe(450);expect(f.states.at(-1)).toBe(true);
    const racing=fixture();racing.viewport.scrollHeight=1800;racing.viewport.scrollTop=440;racing.control.sync();
    expect(racing.viewport.scrollTop).toBe(440);expect(racing.states.at(-1)).toBe(true);
  });
  it('pauses even a small upward scroll and continues only after returning to the bottom',()=>{
    const f=fixture();f.scroll(880);f.viewport.scrollHeight=1500;f.resize();expect(f.viewport.scrollTop).toBe(880);expect(f.states.at(-1)).toBe(true);
  });
  it('resumes when the user reaches the bottom and on explicit refresh/jump',()=>{
    const f=fixture();f.scroll(300);f.scroll(900);expect(f.states.at(-1)).toBe(false);
    f.viewport.scrollHeight=1500;f.resize();expect(f.viewport.scrollTop).toBe(1200);
    f.scroll(100);f.control.reset();expect(f.viewport.scrollTop).toBe(1200);expect(f.states.at(-1)).toBe(false);
  });
  it('does not confuse content shrink or keyboard layout adjustment with manual upward scrolling',()=>{
    const f=fixture();f.viewport.scrollHeight=800;f.scroll(500);expect(f.states.at(-1)).not.toBe(true);
    f.viewport.clientHeight=180;f.resize();expect(f.viewport.scrollTop).toBe(620);
  });
  it('stops all layout following after session switch or panel close',()=>{
    const f=fixture();f.control.destroy();expect(f.disconnected()).toBe(true);
    f.viewport.scrollHeight=1800;f.resize();f.content.dispatchEvent(new Event('load'));f.control.sync();expect(f.viewport.scrollTop).toBe(900);
    const reopened=installConversationScroll(f.viewport as unknown as HTMLElement,f.content as unknown as HTMLElement,{window:new EventTarget() as Window,resizeObserver:()=>({observe(){},disconnect(){}})});
    expect(f.viewport.scrollTop).toBe(1500);reopened.destroy();
  });
  it('restores a paused reading position and keeps it after later layout growth',()=>{
    const f=fixture();f.control.destroy();
    const control=installConversationScroll(f.viewport as unknown as HTMLElement,f.content as unknown as HTMLElement,{window:new EventTarget() as Window,initial:{top:440,following:false}});
    expect(f.viewport.scrollTop).toBe(440);
    f.viewport.scrollHeight=1800;control.sync();expect(f.viewport.scrollTop).toBe(440);
    expect(control.snapshot()).toEqual({top:440,following:false});control.destroy();
  });
  it('restores a following conversation at its current bottom rather than its old offset',()=>{
    const f=fixture();f.control.destroy();
    const control=installConversationScroll(f.viewport as unknown as HTMLElement,f.content as unknown as HTMLElement,{window:new EventTarget() as Window,initial:{top:200,following:true}});
    expect(f.viewport.scrollTop).toBe(900);expect(control.snapshot()).toEqual({top:900,following:true});control.destroy();
  });
});

describe('older-page scroll behavior',()=>{
  it('requests older records only after an upward user gesture reaches the top',()=>{
    let requests=0;const f=fixture(300,()=>requests++);
    f.scroll(0);f.resize();expect(requests).toBe(0);
    f.control.reset();f.viewport.scrollHeight=500;f.scroll(0);expect(requests).toBe(0);
    f.viewport.scrollHeight=1200;f.control.reset();
    f.viewport.dispatchEvent(Object.assign(new Event('wheel'),{deltaY:-80}));f.scroll(20);expect(requests).toBe(1);
    f.scroll(0);f.resize();expect(requests).toBe(1);
    f.control.destroy();f.viewport.dispatchEvent(Object.assign(new Event('wheel'),{deltaY:-80}));f.scroll(0);expect(requests).toBe(1);
  });
  it('keeps a visible item at the same viewport offset even when newer content grows during prepend',()=>{
    const f=fixture();f.scroll(200);let offset=220;
    const node={getAttribute:()=> 'turn:item',hasAttribute:()=>false,closest:()=>null,getBoundingClientRect:()=>({top:offset-f.viewport.scrollTop,bottom:offset-f.viewport.scrollTop+100,height:100})};
    Object.assign(f.viewport,{getBoundingClientRect:()=>({top:0,bottom:300})});
    Object.assign(f.content,{querySelectorAll:()=>[node]});
    f.control.preparePrepend();offset+=400;f.viewport.scrollHeight+=900;f.resize();
    f.control.restorePrepend();expect(f.viewport.scrollTop).toBe(600);expect(node.getBoundingClientRect().top).toBe(20);
    expect(f.control.snapshot()).toEqual({top:600,following:false});
    f.resize();expect(f.viewport.scrollTop).toBe(600);
  });
  it('does not restore a pending prepend after switching away and destroying the viewport',()=>{
    const f=fixture();f.scroll(200);
    Object.assign(f.viewport,{getBoundingClientRect:()=>({top:0,bottom:300})});Object.assign(f.content,{querySelectorAll:()=>[]});
    f.control.preparePrepend();f.control.destroy();f.viewport.scrollHeight+=600;f.control.restorePrepend();expect(f.viewport.scrollTop).toBe(200);
  });
});


describe('explicit native smooth jump',()=>{
  it('lets the browser animate a requested jump without layout sync snapping it to the end',()=>{
    const f=fixture();f.scroll(200);
    const requests:ScrollToOptions[]=[];
    Object.assign(f.viewport,{scrollTo:(options:ScrollToOptions)=>requests.push(options)});
    f.control.reset('smooth');
    expect(requests).toEqual([{top:900,behavior:'smooth'}]);
    expect(f.viewport.scrollTop).toBe(200);
    f.scroll(400);f.control.sync();expect(f.viewport.scrollTop).toBe(400);
    f.scroll(900);f.viewport.scrollHeight=1500;f.resize();expect(f.viewport.scrollTop).toBe(1200);
  });
  it('allows upward reading to interrupt a requested jump and keeps later updates paused',()=>{
    const f=fixture();f.scroll(200);Object.assign(f.viewport,{scrollTo:()=>{}});
    f.control.reset('smooth');f.scroll(500);f.scroll(350);f.viewport.scrollHeight=1800;f.resize();
    expect(f.viewport.scrollTop).toBe(350);expect(f.states.at(-1)).toBe(true);
  });
  it('finishes at the latest content when the document grew during the jump',()=>{
    const f=fixture();f.scroll(200);Object.assign(f.viewport,{scrollTo:()=>{}});
    f.control.reset('smooth');f.viewport.scrollHeight=1500;f.resize();expect(f.viewport.scrollTop).toBe(200);
    f.scroll(900);expect(f.viewport.scrollTop).toBe(1200);
  });
});

it('uses the current following state when an automatic history request completes',()=>{
  const f=fixture();
  Object.assign(f.viewport,{getBoundingClientRect:()=>({top:0,bottom:300})});
  Object.assign(f.content,{querySelectorAll:()=>[]});
  f.scroll(200);expect(f.control.snapshot().following).toBe(false);
  // The user returned to latest while a history page was in flight.
  f.control.reset();f.control.preparePrepend(true);
  expect(f.control.snapshot().following).toBe(true);
  f.viewport.scrollHeight=1500;f.control.sync();expect(f.viewport.scrollTop).toBe(1200);
  // Conversely, reading older content after the request started must stay paused.
  f.scroll(500);f.control.preparePrepend(true);f.viewport.scrollHeight=1800;f.control.restorePrepend();
  expect(f.control.snapshot().following).toBe(false);expect(f.viewport.scrollTop).toBe(800);
  f.control.destroy();
});

it('anchors automatic history when the native upward scroll event has not arrived yet',()=>{
  const f=fixture();f.viewport.scrollTop=450;let offset=470;
  const node={getAttribute:()=> 'turn:item',hasAttribute:()=>false,closest:()=>null,getBoundingClientRect:()=>({top:offset-f.viewport.scrollTop,bottom:offset-f.viewport.scrollTop+100,height:100})};
  Object.assign(f.viewport,{getBoundingClientRect:()=>({top:0,bottom:300})});
  Object.assign(f.content,{querySelectorAll:()=>[node]});
  f.control.preparePrepend(true);offset+=400;f.viewport.scrollHeight+=400;
  f.control.restorePrepend();f.control.sync();
  expect(node.getBoundingClientRect().top).toBe(20);expect(f.control.snapshot().following).toBe(false);
  f.control.destroy();
});

it('keeps a paused position through a short placeholder and later cached layout on a session switch',()=>{
 const f=fixture();f.control.destroy();
 f.viewport.scrollHeight=300;f.viewport.scrollTop=0;
 const control=installConversationScroll(f.viewport as unknown as HTMLElement,f.content as unknown as HTMLElement,{window:new EventTarget() as Window,initial:{top:455,following:false}});
 f.scroll(0);
 f.viewport.scrollHeight=600;control.sync();f.scroll(300);
 f.viewport.scrollHeight=1600;control.sync();
 expect(f.viewport.scrollTop).toBe(455);
 expect(control.snapshot().following).toBe(false);
 control.destroy();
});

it('lets an upward gesture or explicit jump cancel a pending restoration',()=>{
 for(const jump of [false,true]){
  const f=fixture();f.control.destroy();f.viewport.scrollHeight=600;f.viewport.scrollTop=0;
  const control=installConversationScroll(f.viewport as unknown as HTMLElement,f.content as unknown as HTMLElement,{window:new EventTarget() as Window,initial:{top:455,following:false}});
  if(jump)control.reset();
  else {f.viewport.dispatchEvent(Object.assign(new Event('wheel'),{deltaY:-30}));f.scroll(100);}
  f.viewport.scrollHeight=1600;control.sync();
  expect(f.viewport.scrollTop).toBe(jump?1300:100);control.destroy();
 }
});
