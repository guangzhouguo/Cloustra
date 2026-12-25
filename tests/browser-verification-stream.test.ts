import sharp from 'sharp';
import {EventEmitter} from 'node:events';
import {it,expect,vi,afterEach} from 'vitest';
import {streamVerificationPage} from '../src/server/browser/verification-stream';

afterEach(()=>vi.useRealTimers());
async function fixture(){
  const cdp=new EventEmitter() as any;let y=0;const main={};
  cdp.send=vi.fn(async(method:string)=>method==='Page.getLayoutMetrics'?{cssVisualViewport:{pageX:0,pageY:y,clientWidth:480,clientHeight:800}}:{});
  cdp.detach=vi.fn(async()=>{});
  const page=new EventEmitter() as any;
  page.context=()=>({newCDPSession:async()=>cdp});page.url=()=> 'https://www.google.com/sorry/index';page.mainFrame=()=>main;
  page.mouse={click:vi.fn(async()=>{}),wheel:vi.fn(async(_x:number,dy:number)=>{y+=dy;})};page.keyboard={press:vi.fn(async()=>{y+=100;}),insertText:vi.fn(async()=>{})};
  const jpeg=await sharp({create:{width:480,height:800,channels:3,background:'white'}}).jpeg().toBuffer();
  const initial={id:'initial',width:480,height:800,image:'data:image/jpeg;base64,'+jpeg.toString('base64')};
  const frames:any[]=[];const capture=vi.fn(async()=>initial);
  const stream=await streamVerificationPage({page,initial,capture,kind:()=> 'challenge',onFrame:frame=>frames.push(frame),onError:()=>{},hide:()=>{}});
  const emit=(data:string,scrollY=y)=>cdp.emit('Page.screencastFrame',{data:Buffer.concat([jpeg,Buffer.from(data)]).toString('base64'),sessionId:1,metadata:{deviceWidth:480,deviceHeight:800,scrollOffsetX:0,scrollOffsetY:scrollY,timestamp:Date.now()/1000}});
  return {page,stream,frames,capture,emit,cdp,scroll:(value:number)=>{y=value;}};
}
it('discards a throttled pre-scroll frame instead of registering it as a new receipt',async()=>{
  vi.useFakeTimers();const f=await fixture();
  try{
    f.emit('first');f.emit('stale-pending');
    await f.stream.input({frameId:f.frames.at(-1).id,action:{kind:'scroll',deltaY:500}});
    const count=f.frames.length;await vi.advanceTimersByTimeAsync(100);
    expect(f.frames.length).toBe(count);
  }finally{await f.stream.close();}
});
it('rejects an old viewport after a script or keyboard scroll before dispatching a click',async()=>{
  const f=await fixture();
  try{
    const old=f.frames.at(-1).id;f.scroll(500);
    await expect(f.stream.input({frameId:old,action:{kind:'click',x:20,y:20}})).rejects.toMatchObject({status:409});
    expect(f.page.mouse.click).not.toHaveBeenCalled();
    f.emit('scrolled');await f.stream.input({frameId:f.frames.at(-1).id,action:{kind:'key',key:'Tab'}});
    await expect(f.stream.input({frameId:f.frames.at(-1).id,action:{kind:'click',x:20,y:20}})).rejects.toMatchObject({status:409});
    expect(f.page.mouse.click).not.toHaveBeenCalled();
  }finally{await f.stream.close();}
});
it('does not publish an asynchronous screenshot started before a scroll',async()=>{
  const f=await fixture();let resolve!:(value:any)=>void;
  try{
    f.capture.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const refresh=f.stream.refresh();await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));
    await f.stream.input({frameId:f.frames.at(-1).id,action:{kind:'scroll',deltaY:500}});
    const count=f.frames.length;resolve({id:'late',width:480,height:800,image:'data:image/jpeg;base64,b2xk'});await refresh;
    expect(f.frames.length).toBe(count);
  }finally{await f.stream.close();}
});
it('does not replace a newer painted frame with an older same-viewport refresh',async()=>{
  const f=await fixture();let resolve!:(value:any)=>void;
  try{
    f.capture.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const refresh=f.stream.refresh();await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));
    f.emit('new-painted-state');const latest=f.frames.at(-1).id;
    resolve({id:'old',width:480,height:800,image:'data:image/jpeg;base64,b2xk'});await refresh;
    expect(f.frames.at(-1).id).toBe(latest);
  }finally{await f.stream.close();}
});

it('never publishes a resized surface as viewport pixels and replaces it with a correctly clipped capture',async()=>{
 const f=await fixture();try{
  const mismatched=await sharp({create:{width:480,height:305,channels:3,background:'blue'}}).jpeg().toBuffer();
  f.cdp.emit('Page.screencastFrame',{data:mismatched.toString('base64'),sessionId:2,metadata:{deviceWidth:480,deviceHeight:800,scrollOffsetX:0,scrollOffsetY:0,timestamp:Date.now()/1000}});
  await vi.waitFor(()=>expect(f.capture).toHaveBeenCalledTimes(1));
  expect(f.frames.every(frame=>!frame.image.endsWith(mismatched.toString('base64')))).toBe(true);
 }finally{await f.stream.close();}
});
it('publishes a valid fallback despite repeated unusable screencast frames',async()=>{
 const f=await fixture();let resolve!:(value:any)=>void;
 try{
  const bad=(await sharp({create:{width:480,height:305,channels:3,background:'blue'}}).jpeg().toBuffer()).toString('base64');
  const good=(await sharp({create:{width:480,height:800,channels:3,background:'blue'}}).jpeg().toBuffer()).toString('base64');
  f.capture.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  const emit=()=>f.cdp.emit('Page.screencastFrame',{data:bad,sessionId:2,metadata:{deviceWidth:480,deviceHeight:800,scrollOffsetX:0,scrollOffsetY:0,timestamp:Date.now()/1000}});
  emit();await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));emit();
  resolve({id:'correct',width:480,height:800,image:'data:image/jpeg;base64,'+good});
  await vi.waitFor(()=>expect(f.frames.at(-1).image).toBe('data:image/jpeg;base64,'+good));
 }finally{await f.stream.close();}
});
