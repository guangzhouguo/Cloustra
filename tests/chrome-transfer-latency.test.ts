import {beforeEach,it,expect,vi} from 'vitest';
import {createChromeSession} from '../src/client/chrome-browser/session';
import {createChromeRenderSession} from '../src/client/chrome-browser/render-session';
import {documentReadCache} from '../src/client/document-read-cache';
beforeEach(()=>documentReadCache.clear());
const tab={tabId:'transfer-tab',documentId:'transfer-doc',leaseId:'transfer-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'transfer-view',documentId:'transfer-doc',leaseId:'transfer-lease',lastSeq:0}};
const waitForAbort=(signal:AbortSignal)=>new Promise<any>(resolve=>{if(signal.aborted)resolve(undefined);else signal.addEventListener('abort',()=>resolve(undefined),{once:true});});
const snapshot=()=>({snapshotId:'snapshot',documentId:tab.documentId,revision:0,data:btoa(JSON.stringify({documentId:tab.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))});
it('receives later snapshot blocks while an earlier block is delayed and publishes only the complete document',async()=>{
 const content='首屏内容'.repeat(60000),bytes=Buffer.from(JSON.stringify({documentId:tab.documentId,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:content}]}]})),blocks=Array.from({length:Math.ceil(bytes.length/132096)},(_,i)=>bytes.subarray(i*132096,(i+1)*132096).toString('base64'));
 let release=()=>{};const gate=new Promise<void>(r=>release=r),requested:number[]=[];
 const session=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[tab]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){const index=body.cursor??0;requested.push(index);if(index===1)await gate;return {snapshotId:'snapshot',documentId:tab.documentId,revision:0,pageCount:blocks.length,data:blocks[index],...(index+1<blocks.length?{cursor:index+1}:{})} as any;}
  if(path.endsWith('/updates'))return waitForAbort(signal);throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>requested.includes(4),{timeout:1000}).toBe(true);expect(requested).toHaveLength(5);expect(session.getSnapshot().snapshot).toBeNull();release();await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect(session.getSnapshot().snapshot?.nodes[0].children?.[0].text).toBe(content);}finally{release();session.dispose();}
});
it('rejects an invalid snapshot manifest before starting speculative reads',async()=>{
 let reads=0;const session=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[tab]}) as any,post:async(path:string)=>{if(path.endsWith('/snapshot')){reads++;return {...snapshot(),pageCount:1000000,cursor:1} as any;}throw Error(path);}});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('offline');expect(session.getSnapshot().snapshot).toBeNull();expect(reads).toBe(1);}finally{session.dispose();}
});
it('downloads independent resource blocks concurrently without publishing partial image bytes',async()=>{
 const bytes=Buffer.alloc(5*196608+7,91);let release=()=>{};const gate=new Promise<void>(r=>release=r),offsets:number[]=[];
 const session=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[tab]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot'))return snapshot() as any;
  if(path.endsWith('/updates'))return waitForAbort(signal);
  if(path.endsWith('/resource')){offsets.push(body.offset);if(body.offset===196608)await gate;const end=Math.min(bytes.length,body.offset+196608);return {id:body.id,mime:'image/png',size:bytes.length,offset:body.offset,data:bytes.subarray(body.offset,end).toString('base64'),...(end<bytes.length?{nextOffset:end}:{})} as any;}throw Error(path);
 }});
 let reading:ReturnType<typeof session.resource>|undefined;try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');let delivered=false;reading=session.resource('large-image').then(value=>{delivered=true;return value;});void reading.catch(()=>{});await expect.poll(()=>offsets.includes(4*196608),{timeout:1000}).toBe(true);expect(offsets).toHaveLength(5);expect(delivered).toBe(false);release();expect(Buffer.from((await reading)!.bytes).equals(bytes)).toBe(true);}finally{release();session.dispose();await reading?.catch(()=>{});}
});
it.each([false,true])('fetches frame blocks concurrently without publishing partial pixels (cancelled=%s)',async(cancelled)=>{
 const scope={tabId:'tab',documentId:'doc',leaseId:'lease',viewId:'view'},bytes=Buffer.alloc(5*131072+13,77),frame={frameId:'frame',viewportId:'viewport',width:390,height:700,scrollX:0,scrollY:0,size:bytes.length,mime:'image/jpeg'};
 let release=()=>{};const gate=new Promise<void>(r=>release=r),offsets:number[]=[];
 const session=createChromeRenderSession({scope,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/next'))return frame as any;
  if(path.endsWith('/frame')){offsets.push(body.offset);if(!body.offset)await gate;const end=Math.min(bytes.length,body.offset+131072);return {frameId:frame.frameId,offset:body.offset,data:bytes.subarray(body.offset,end).toString('base64'),...(end<bytes.length?{nextOffset:end}:{})} as any;}
  return waitForAbort(signal);
 }});
 try{session.activate(scope);await expect.poll(()=>offsets.length,{timeout:1000}).toBe(4);expect(session.getSnapshot().frame).toBeNull();if(cancelled)session.disconnect();release();if(cancelled){await new Promise(r=>setTimeout(r,20));expect(session.getSnapshot().frame).toBeNull();expect(offsets).toHaveLength(4);}else{await expect.poll(()=>session.getSnapshot().frame?.bytes.length).toBe(bytes.length);expect(Buffer.from(session.getSnapshot().frame!.bytes).equals(bytes)).toBe(true);}}finally{release();session.dispose();}
});
it('opens a capable host at the final phone size without a separate viewport command',async()=>{
 let opened:any,commands=0;const current={...tab,viewport:{width:390,height:700}};
 const session=createChromeSession({getViewport:()=>({width:390,height:700}),get:async()=>({available:true,renderProtocol:1,openViewport:true,tabs:[]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/open')){opened=body;return current as any;}
  if(path.endsWith('/command')){commands++;return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}
  if(path.endsWith('/snapshot'))return snapshot() as any;
  if(path.endsWith('/updates'))return waitForAbort(signal);throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().busy).toBe(false);await session.open(current.url);expect(opened.viewport).toEqual({width:390,height:700});expect(commands).toBe(0);expect(session.getSnapshot().status).toBe('ready');}finally{session.dispose();}
});
it('bounds resource reads across different images so a page cannot flood the connection',async()=>{
 let release=()=>{},inFlight=0,peak=0;const gate=new Promise<void>(r=>release=r);
 const session=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[tab]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot'))return snapshot() as any;if(path.endsWith('/updates'))return waitForAbort(signal);
  if(path.endsWith('/resource')){peak=Math.max(peak,++inFlight);await gate;inFlight--;return {id:body.id,mime:'image/png',size:3,offset:0,data:btoa('png')} as any;}throw Error(path);
 }});
 const reads:Promise<unknown>[]=[];try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');for(let i=0;i<12;i++)reads.push(session.resource('bounded-image-'+i));await expect.poll(()=>inFlight).toBeGreaterThanOrEqual(4);expect(peak).toBe(4);release();await Promise.all(reads);expect(peak).toBe(4);}finally{release();await Promise.allSettled(reads);session.dispose();}
});
it.each(['revision','truncated'])('rejects %s snapshot blocks instead of rendering a mixed document',async(fault)=>{
 const bytes=Buffer.from(JSON.stringify({documentId:tab.documentId,revision:0,nodes:[{id:1,text:'x'.repeat(150000)}]}));
 const session=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[tab]}) as any,post:async(path:string,body:any)=>{if(path.endsWith('/snapshot')){const index=body.cursor??0;return {snapshotId:'snapshot',documentId:tab.documentId,revision:index&&fault==='revision'?1:0,pageCount:2,data:bytes.subarray(index*132096,(index+1)*132096).toString('base64'),...(!index&&fault!=='truncated'?{cursor:1}:{})} as any;}throw Error(path);}});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('offline');expect(session.getSnapshot().snapshot).toBeNull();}finally{session.dispose();}
});
it('cancels sibling frame reads before retrying a partially failed download',async()=>{
 vi.useFakeTimers();let active=0,peak=0,attempts=0;
 const scope={tabId:'tab',documentId:'doc',leaseId:'lease',viewId:'view'},session=createChromeRenderSession({scope,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/next')){attempts++;return {frameId:'frame-'+attempts,viewportId:'viewport',width:390,height:700,scrollX:0,scrollY:0,size:524288,mime:'image/jpeg'} as any;}
  if(path.endsWith('/frame')){if(!body.offset)throw Object.assign(Error('chunk unavailable'),{status:502});peak=Math.max(peak,++active);try{return await waitForAbort(signal);}finally{active--;}}throw Error(path);
 }});
 try{session.activate(scope);await vi.advanceTimersByTimeAsync(3700);expect(attempts).toBe(4);expect(peak).toBeLessThanOrEqual(4);expect(active).toBe(0);expect(session.getSnapshot().status).toBe('offline');}finally{session.dispose();vi.useRealTimers();}
});
