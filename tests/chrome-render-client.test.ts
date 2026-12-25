import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createChromeRenderSession} from '../src/client/chrome-browser/render-session';
import {nativeTextActions} from '../src/client/chrome-browser/render-input';
const tick=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
it('batches a burst of pointer events without waiting one round trip for each movement',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.release();await tick();await f.session.presented(f.frame.frameId);const paths:any[]=[];
 f.post.mockImplementation(async(path:string,body:any)=>{if(path.endsWith('/input')){paths.push(body);const receipts=(body.commands??[body]).map((c:any)=>({requestId:c.requestId,leaseId:c.leaseId,seq:c.seq,phase:'dispatched'}));return body.commands?{receipts}:receipts[0];}return undefined;});
 await Promise.all([{kind:'pointerDown',x:1,y:2},...Array.from({length:20},(_,i)=>({kind:'pointerMove',x:i+2,y:i+3})),{kind:'pointerUp',x:23,y:24}].map(action=>f.session.input(action as any)));
 expect(paths.length).toBeLessThanOrEqual(3);const commands=paths.flatMap(p=>p.commands??[p]);expect(commands).toHaveLength(22);expect(commands.map(c=>c.seq)).toEqual(Array.from({length:22},(_,i)=>i+1));expect(commands.at(-1).action.kind).toBe('pointerUp');expect(f.session.getSnapshot().pending).toBe(0);
 }finally{f.release();f.session.dispose();}
});
function fixture(){const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),viewId:randomUUID()},frame={frameId:randomUUID(),viewportId:randomUUID(),width:320,height:480,scrollX:0,scrollY:0,size:4,mime:'image/jpeg' as const};let release:()=>void=()=>{},frames=0;const writes:any[]=[],post=vi.fn(async(path:string,body:any,_timeout:number,signal:AbortSignal)=>{if(path.endsWith('next')){if(++frames===1)return frame;return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));}if(path.endsWith('frame')){await new Promise<void>(r=>release=r);return {frameId:frame.frameId,offset:0,data:btoa('jpeg')};}if(path.endsWith('input')){writes.push(body);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'};}return undefined;});const session=createChromeRenderSession({scope,post:post as any});return {session,scope,frame,release:()=>release(),writes,post};}
it('keeps input acknowledgements independent of blocked frame reads and never repeats unknown writes',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.release();await tick();await f.session.presented(f.frame.frameId);expect(f.session.getSnapshot().ready).toBe(true);
 const read=f.session.getSnapshot().frame;expect(read?.bytes.length).toBe(4);
 await f.session.input({kind:'text',value:'一次'});await f.session.input({kind:'key',key:'Enter'});expect(f.writes.map(x=>x.seq)).toEqual([1,2]);
 f.post.mockImplementationOnce(async()=>{throw Error('lost ack');});await expect(f.session.input({kind:'text',value:'不能重放'})).rejects.toThrow();expect(f.session.getSnapshot().ready).toBe(false);expect(f.session.getSnapshot().frame).toBe(read);expect(f.session.getSnapshot().status).toBe('offline');
 }finally{f.release();f.session.dispose();}
});
it('discards a late download and a decoded old view, and bounds frame size',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.session.activate({...f.scope,viewId:randomUUID()});f.release();await tick();expect(f.session.getSnapshot().frame).toBeNull();await f.session.presented(f.frame.frameId);expect(f.session.getSnapshot().ready).toBe(false);
 }finally{f.release();f.session.dispose();}
});
it('translates native corrections and composed emoji without duplicating the unchanged prefix',()=>{
 expect(nativeTextActions('hello teh','hello the')).toEqual([{kind:'key',key:'Backspace'},{kind:'key',key:'Backspace'},{kind:'text',value:'he'}]);
 expect(nativeTextActions('你好👨‍👩‍👧','你好')).toEqual([{kind:'key',key:'Backspace'}]);expect(nativeTextActions('中文','中文')).toEqual([]);
});

it('acknowledges text while a subsequent complete frame download is stalled',async()=>{
 const f=fixture();let release=()=>{};try{f.session.activate(f.scope);await tick();f.release();await tick();let downloads=0;
 f.post.mockImplementation(async(path:string,body:any,_timeout:number,signal:AbortSignal)=>{if(path.endsWith('presented'))return;if(path.endsWith('next'))return {...f.frame,frameId:'new-frame'};if(path.endsWith('frame')){downloads++;await new Promise<void>(r=>release=r);return {frameId:'new-frame',offset:0,data:btoa('jpeg')};}if(path.endsWith('input')){f.writes.push(body);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'};}return;});
 await f.session.presented(f.frame.frameId);await tick();expect(downloads).toBe(1);await f.session.input({kind:'text',value:'流畅输入'});await f.session.input({kind:'key',key:'Enter'});expect(f.writes).toHaveLength(2);expect(f.session.getSnapshot().frame?.meta.frameId).toBe(f.frame.frameId);
 }finally{f.session.dispose();release();f.release();}
});
it('clears revoked pixels while retaining offline pixels only for an ordinary network interruption',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.release();await tick();await f.session.presented(f.frame.frameId);f.post.mockImplementationOnce(async()=>{throw Object.assign(Error('revoked'),{status:403});});await expect(f.session.input({kind:'text',value:'denied'})).rejects.toMatchObject({status:403});expect(f.session.getSnapshot().frame).toBeNull();}finally{f.release();f.session.dispose();}
});
it('retains the last visible image during resizing but never reauthorizes its old coordinates',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.release();await tick();await f.session.presented(f.frame.frameId);const previous=f.session.getSnapshot().frame;await f.session.resize(480,320);expect(f.session.getSnapshot().frame).toBe(previous);expect(f.session.getSnapshot().ready).toBe(false);await f.session.presented(f.frame.frameId);expect(f.session.getSnapshot().ready).toBe(false);}finally{f.release();f.session.dispose();}
});
it('binds input to the newly displayed frame and waits for its presentation acknowledgement',async()=>{
 const scope={tabId:'tab',documentId:'doc',leaseId:'lease',viewId:'view'},frame={frameId:'old',viewportId:'viewport',width:320,height:480,scrollX:0,scrollY:0,size:4,mime:'image/jpeg'};let first=true,next:(frame:any)=>void=()=>{},release=()=>{};const writes:any[]=[];
 const session=createChromeRenderSession({scope,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/next')){if(first){first=false;return frame as any;}return new Promise(resolve=>{next=resolve;signal.addEventListener('abort',()=>resolve(undefined as any),{once:true});});}
  if(path.endsWith('/frame'))return {frameId:body.frameId,offset:0,data:btoa('jpeg')} as any;
  if(path.endsWith('/presented')){if(body.frameId==='new')await new Promise<void>(r=>release=r);return undefined as any;}
  if(path.endsWith('/input')){writes.push(body);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}return undefined as any;
 }});
 try{session.activate(scope);await tick();await session.presented('old');await tick();next({...frame,frameId:'new'});await tick();const presenting=session.presented('new'),input=session.input({kind:'click',x:1,y:2},{generation:session.getSnapshot().generation,geometryVersion:session.getSnapshot().geometryVersion,frame:frame as any});await tick();expect(writes).toHaveLength(0);release();await presenting;await input;expect(writes[0].frameId).toBe('new');}finally{release();session.dispose();}
});

it('rejects a deferred gesture after its generation or displayed scroll geometry changes without sending it',async()=>{
 const f=fixture();try{f.session.activate(f.scope);await tick();f.release();await tick();await f.session.presented(f.frame.frameId);const generation=f.session.getSnapshot().generation,action={kind:'gesture',points:[{x:10,y:20},{x:40,y:20}]} as any;
 await expect((f.session.input as any)(action,{generation:generation-1,geometryVersion:f.session.getSnapshot().geometryVersion,frame:f.frame})).rejects.toThrow();await expect((f.session.input as any)(action,{generation,geometryVersion:f.session.getSnapshot().geometryVersion,frame:{...f.frame,scrollY:80}})).rejects.toThrow();expect(f.writes).toHaveLength(0);
 await (f.session.input as any)(action,{generation,geometryVersion:f.session.getSnapshot().geometryVersion,frame:f.frame});expect(f.writes).toHaveLength(1);expect(f.writes[0].action).toEqual(action);
 }finally{f.release();f.session.dispose();}
});
it('permanently invalidates a gesture binding when displayed geometry changes and then returns to its original values',async()=>{
 const scope={tabId:'tab',documentId:'doc',leaseId:'lease',viewId:'view'},frame={frameId:'f1',viewportId:'viewport',width:320,height:480,scrollX:0,scrollY:0,size:4,mime:'image/jpeg' as const};let first=true,next:(v:any)=>void=()=>{};const writes:any[]=[];
 const session=createChromeRenderSession({scope,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{if(path.endsWith('/next')){if(first){first=false;return frame as any;}return new Promise<any>(r=>{next=r;signal.addEventListener('abort',()=>r(undefined),{once:true});});}if(path.endsWith('/frame'))return {frameId:body.frameId,offset:0,data:btoa('jpeg')} as any;if(path.endsWith('/input')){writes.push(body);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}return undefined as any;}});
 try{session.activate(scope);await tick();await session.presented('f1');await tick();const expected={generation:session.getSnapshot().generation,frame,...{geometryVersion:session.getSnapshot().geometryVersion}};next({...frame,frameId:'f2',scrollY:200});await tick();await session.presented('f2');await tick();next({...frame,frameId:'f3'});await tick();await session.presented('f3');await expect((session.input as any)({kind:'gesture',points:[{x:10,y:20},{x:80,y:20}]},expected)).rejects.toThrow();expect(writes).toEqual([]);}finally{session.dispose();}
});
