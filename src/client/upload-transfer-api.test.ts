import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {apiGet,clearAccess,setToken,uploadCodexImage,uploadAttachment} from './api';
const attachment={id:'22222222-2222-4222-8222-222222222222',name:'original.heic',mimeType:'image/heic',size:65537,url:'/api/attachments/22222222-2222-4222-8222-222222222222'};
beforeEach(()=>setToken('paired-token'));
afterEach(()=>{clearAccess();vi.restoreAllMocks();vi.unstubAllGlobals();});
it('uses authenticated resumable original bytes and recovers a committed chunk and lost completion response',async()=>{
  const original=Uint8Array.from({length:65537},(_,index)=>index%251),file=new File([original],'original.heic',{type:'image/heic'}),read=vi.spyOn(file,'arrayBuffer');
  const calls:Array<{path:string;method:string|undefined}>=[],chunks:Buffer[]=[];let id='',next=0,complete=false,lostChunk=false;
  const status=()=>({id,status:complete?'complete':'uploading',nextIndex:next,receivedBytes:Math.min(next*65536,file.size),...(complete?{attachment}:{})});
  vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{
    calls.push({path,method:init.method});expect(init.credentials).toBe('same-origin');if(init.method!=='GET')expect(new Headers(init.headers).get('X-Butler-Token')).toBe('paired-token');
    if(path==='/api/upload-transfers'){const metadata=JSON.parse(String(init.body));id=metadata.id;expect(metadata).toMatchObject({kind:'codex-images',name:file.name,mime:file.type,size:file.size});return Response.json(status());}
    if(path.includes('/chunks/')){chunks.push(Buffer.from(await (init.body as Blob).arrayBuffer()));next++;if(!lostChunk){lostChunk=true;throw new TypeError('Lost committed chunk response');}return Response.json(status());}
    if(path.endsWith('/complete')){complete=true;throw new TypeError('Lost final response');}
    if(init.method==='GET'&&path.startsWith('/api/upload-transfers/'))return Response.json(status());
    return Response.json({error:'Unexpected legacy route'},{status:404});
  });
  expect(await uploadCodexImage(file)).toEqual(attachment);expect(read).toHaveBeenCalledOnce();expect(Buffer.concat(chunks)).toEqual(Buffer.from(original));
  expect(calls.filter(call=>call.method==='PUT')).toHaveLength(2);expect(calls.filter(call=>call.path.endsWith('/complete'))).toHaveLength(1);
  expect(calls.some(call=>call.path==='/api/codex-images')).toBe(false);
});
it('keeps status recovery inside the same two upload slots while ordinary reads continue',async()=>{
  const ids:string[]=[],recoveries:Array<{id:string;finish:(value:Response)=>void}>=[];
  vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{
    if(path==='/api/bootstrap')return Response.json({online:true});
    if(path==='/api/upload-transfers'){const id=JSON.parse(String(init.body)).id;ids.push(id);return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}
    if(init.method==='PUT')throw new TypeError('Connection lost');
    return new Promise<Response>(finish=>recoveries.push({id:path.split('/').at(-1)!,finish}));
  });
  const file=()=>new File(['fixture'],'test.png',{type:'image/png'}),third=file(),read=vi.spyOn(third,'arrayBuffer');
  const pending=[uploadCodexImage(file()).catch(error=>error),uploadAttachment(file()).catch(error=>error),uploadCodexImage(third).catch(error=>error)];
  try{
    await expect.poll(()=>recoveries.length).toBe(2);expect(ids).toHaveLength(2);expect(read).not.toHaveBeenCalled();
    expect(await apiGet('/api/bootstrap')).toEqual({online:true});
    recoveries[0].finish(Response.json({id:recoveries[0].id,status:'complete',nextIndex:1,receivedBytes:7,attachment}));
    await expect.poll(()=>recoveries.length).toBe(3);expect(ids).toHaveLength(3);expect(read).toHaveBeenCalledOnce();
  }finally{clearAccess();await Promise.all(pending);}
});
it.each([401,403])('does not resume chunks or fall back after HTTP %i',async status=>{
  let id='';const calls:string[]=[];
  vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{
    calls.push(path);if(path==='/api/upload-transfers'){id=JSON.parse(String(init.body)).id;return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}
    return Response.json({error:'Authorization rejected'},{status});
  });
  await expect(uploadCodexImage(new File(['fixture'],'test.png',{type:'image/png'}))).rejects.toMatchObject({status});expect(calls).toHaveLength(2);
});
it('cancels an in-flight transfer and its recovery when the pairing generation changes',async()=>{
  let id='',signal:AbortSignal|undefined;const calls:string[]=[];
  vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{
    calls.push(path);if(path==='/api/upload-transfers'){id=JSON.parse(String(init.body)).id;return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}
    signal=init.signal!;return new Promise<Response>(()=>{});
  });
  const pending=uploadCodexImage(new File(['fixture'],'test.png',{type:'image/png'})).catch(error=>error);
  await expect.poll(()=>!!signal).toBe(true);clearAccess();setToken('new-pairing');
  expect(await pending).toBeInstanceOf(Error);expect(signal?.aborted).toBe(true);expect(calls).toHaveLength(2);
});
it('allows legacy compatibility only for the initial endpoint 404',async()=>{
  const calls:string[]=[];
  vi.stubGlobal('fetch',async(path:string)=>{calls.push(path);return path==='/api/upload-transfers'?Response.json({error:'Unsupported'},{status:404}):Response.json(attachment);});
  expect(await uploadCodexImage(new File(['fixture'],'test.png',{type:'image/png'}))).toEqual(attachment);expect(calls).toEqual(['/api/upload-transfers','/api/codex-images']);
  calls.length=0;let id='';
  vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{calls.push(path);if(path==='/api/upload-transfers'){id=JSON.parse(String(init.body)).id;return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}return Response.json({error:'Transfer unavailable'},{status:404});});
  await expect(uploadCodexImage(new File(['fixture'],'test.png',{type:'image/png'}))).rejects.toMatchObject({status:404});expect(calls.some(path=>path==='/api/codex-images')).toBe(false);
});
it('public cloud reselect resumes the original durable upload with a status read, never another create',async()=>{
 const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api');api.setAccessMode('public');
 const selected=new File([new Uint8Array(65537)],'original.heic',{type:'image/heic'});let id='',next=0,fail=true;const calls:{path:string;method:string|undefined}[]=[];
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{calls.push({path,method:init.method});if(path==='/api/upload-diagnostics')return new Response(null,{status:204});if(path==='/api/upload-transfers'){id=JSON.parse(String(init.body)).id;return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}if(fail){if(init.method==='PUT')next=1;throw new TypeError('lost connection');}if(path.endsWith('/complete'))return Response.json({id,status:'complete',nextIndex:2,receivedBytes:65537,attachment});if(init.method==='PUT')next=2;return Response.json({id,status:'uploading',nextIndex:next,receivedBytes:Math.min(next*65536,65537)});});
 try{await expect(uploadCodexImage(selected)).rejects.toThrow();fail=false;const before=calls.length;await expect(uploadCodexImage(selected)).resolves.toEqual(attachment);const resumed=calls.slice(before).filter(c=>c.path!=='/api/upload-diagnostics');expect(resumed[0]).toEqual({path:`/api/upload-transfers/${id}`,method:'GET'});expect(resumed.filter(c=>c.method==='PUT').map(c=>c.path)).toEqual([`/api/upload-transfers/${id}/chunks/1`]);expect(calls.filter(c=>c.path==='/api/upload-transfers')).toHaveLength(1);}finally{api.setAccessMode('local');}
},15000);
it.each(['complete','missing','expired','finalizing','uncertain'] as const)('public reload looks up the original upload and handles %s without new bytes or finalization',async(state)=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());let api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');const selected=new File(['test'],'resume.bin');let id='';const calls:string[]=[];
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-diagnostics')return new Response(null,{status:204});id=JSON.parse(String(init.body)).id;throw Error('unknown admission');});await expect(api.uploadAttachment(selected)).rejects.toThrow();api.clearAccess();vi.resetModules();api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-diagnostics')return new Response(null,{status:204});calls.push(`${init.method} ${path}`);expect(init.method).toBe('GET');if(state==='missing'||state==='expired'||state==='uncertain')return Response.json({code:state==='uncertain'?'UPLOAD_FINALIZATION_UNCERTAIN':'UPLOAD_NOT_FOUND'},{status:state==='missing'?404:state==='expired'?410:409});return Response.json({id,status:state,nextIndex:1,receivedBytes:4,...(state==='complete'?{attachment}:{})});});
 try{const result=api.uploadAttachment(selected);if(state==='complete')await expect(result).resolves.toEqual(attachment);else await expect(result).rejects.toThrow();expect(calls).toEqual([`GET /api/upload-transfers/${id}`]);}finally{api.clearAccess();api.setAccessMode('local');}
});
it('public reconciled upload identities only return completed receipts and never resume uploading state',async()=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api'),transport=await import('./remote-transport');api.setAccessMode('public');api.setToken('synthetic');const file=new File(['test'],'reconciled.bin'),call={operation:'core.uploadAttachment',params:{},query:{}},identity=await transport.prepareRemoteUpload(call,file);await transport.reconcileRemoteMutation(identity.requestId);let complete=false;const methods:string[]=[];
 vi.stubGlobal('fetch',async(_path:string,init:RequestInit)=>{methods.push(init.method!);return Response.json({id:identity.requestId,status:complete?'complete':'uploading',nextIndex:1,receivedBytes:4,...(complete?{attachment}:{})});});
 try{await expect(transport.uploadRemote(call,file,{resumeId:identity.requestId})).rejects.toThrow();expect(methods).toEqual(['GET']);complete=true;await expect(transport.uploadRemote(call,file,{resumeId:identity.requestId})).resolves.toMatchObject({body:attachment});expect(methods).toEqual(['GET','GET']);}finally{api.clearAccess();api.setAccessMode('local');}
});
