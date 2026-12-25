import {legacyUploadFetch} from '../../tests/legacy-upload-fixture';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiTransportError, apiGet, clearAccess, setToken, uploadAttachment, uploadCodexImage } from './api';

const file = () => new File(['original bytes'], '照片.heic', { type: 'image/heic' });
const attachment = {id:'10000000-0000-4000-8000-000000000001',name:'photo.png',mimeType:'image/png',size:7,url:'/api/attachments/10000000-0000-4000-8000-000000000001'};
beforeEach(() => { clearAccess(); setToken('test-token'); });
afterEach(() => { clearAccess(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const flush = async () => { for(let i=0;i<40;i++) await Promise.resolve(); };

it('bounds uploads across surfaces while allowing ordinary reads and cancelling only the selected upload', async () => {
  const requests: Array<{path:string;signal:AbortSignal;finish:(value:Response)=>void}> = [];
  vi.stubGlobal('fetch',legacyUploadFetch( (path:string,init:RequestInit) => {
    if(init.method==='GET')return Promise.resolve(Response.json({online:true}));
    return new Promise<Response>((resolve,reject)=>{
      requests.push({path,signal:init.signal!,finish:resolve});
      init.signal!.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});
    });
  }));
  const cancelled=new AbortController(), waiting=new AbortController();
  const first=uploadCodexImage(file(),cancelled.signal).catch(error=>error);
  const second=uploadAttachment(file());
  const queuedFile=file(), read=vi.spyOn(queuedFile,'arrayBuffer');
  const third=uploadCodexImage(queuedFile,waiting.signal).catch(error=>error);
  await flush();
  expect(requests).toHaveLength(2); expect(read).not.toHaveBeenCalled();
  await expect(apiGet('/api/bootstrap')).resolves.toEqual({online:true});
  waiting.abort(); await expect(third).resolves.toMatchObject({name:'AbortError'});
  expect(read).not.toHaveBeenCalled();
  cancelled.abort(); await expect(first).resolves.toMatchObject({name:'AbortError'});
  expect(requests[0].signal.aborted).toBe(true); expect(requests[1].signal.aborted).toBe(false);
  requests[1].finish(Response.json(attachment)); await expect(second).resolves.toEqual(attachment);
});

it('cancels a queued file on pairing change before allocating or sending its bytes', async () => {
  vi.stubGlobal('fetch',legacyUploadFetch(()=>new Promise<Response>(()=>{})));
  const running=[uploadCodexImage(file()).catch(error=>error),uploadCodexImage(file()).catch(error=>error)];
  const queuedFile=file(), read=vi.spyOn(queuedFile,'arrayBuffer');
  const queued=uploadCodexImage(queuedFile).catch(error=>error);
  await flush(); clearAccess(); setToken('replacement-token');
  await expect(queued).resolves.toMatchObject({message:expect.stringMatching(/连接/)});
  expect(read).not.toHaveBeenCalled();
  for(const pending of running) await expect(pending).resolves.toBeInstanceOf(Error);
});

it('bounds a stalled POST and checks its receipt without resending or aborting ordinary reads', async () => {
  vi.useFakeTimers(); let posts=0; let uploadSignal!:AbortSignal; let readSignal!:AbortSignal;
  vi.stubGlobal('fetch',legacyUploadFetch((path:string,init:RequestInit)=>{
    if(init.method==='POST'){posts++;uploadSignal=init.signal!;return new Promise<Response>(()=>{});}
    if(path.startsWith('/api/upload-receipts/'))return Promise.resolve(Response.json({status:'complete',attachment}));
    readSignal=init.signal!;return Promise.resolve(Response.json({online:true}));
  }));
  const pending=uploadCodexImage(file()); await vi.advanceTimersByTimeAsync(1);
  await expect(apiGet('/api/sessions')).resolves.toEqual({online:true});
  await vi.advanceTimersByTimeAsync(120001);
  await expect(pending).resolves.toEqual(attachment);
  expect(posts).toBe(1); expect(uploadSignal.aborted).toBe(true); expect(readSignal.aborted).toBe(false);
});

class FakeXhr {
  static instances:FakeXhr[]=[];
  upload:{onprogress:((event:{lengthComputable:boolean;loaded:number;total:number})=>void)|null;onload:(()=>void)|null}={onprogress:null,onload:null};
  onload:(()=>void)|null=null; onerror:(()=>void)|null=null; onabort:(()=>void)|null=null; ontimeout:(()=>void)|null=null;
  status=200; responseText=''; responseType=''; withCredentials=false; headers:Record<string,string>={}; body?:Blob; aborted=false;
  constructor(){FakeXhr.instances.push(this);}
  open(_method:string,_path:string){}
  setRequestHeader(name:string,value:string){this.headers[name]=value;}
  send(body:Blob){this.body=body;}
  abort(){this.aborted=true;this.onabort?.();}
  acknowledge(value:unknown){this.responseText=JSON.stringify(value);this.onload?.();}
}

it('reports real browser byte progress but waits for the server acknowledgement at 100 percent',async()=>{
  FakeXhr.instances=[]; vi.stubGlobal('XMLHttpRequest',FakeXhr);
  const fetcher=vi.fn();vi.stubGlobal('fetch',legacyUploadFetch(fetcher));
  const states:Array<{phase:string;loaded:number;total:number}>=[];let complete=false;
  const selected=file();
  const pending=uploadCodexImage(selected,undefined,progress=>states.push(progress)).then(value=>{complete=true;return value;});
  await flush(); const xhr=FakeXhr.instances[0];
  expect(xhr).toBeDefined();expect(xhr.body).toBeInstanceOf(Blob);expect(xhr.body).not.toBe(selected);
  expect(await xhr.body!.text()).toBe('original bytes');expect(xhr.headers['X-File-Name']).toBe(encodeURIComponent(selected.name));
  xhr.upload.onprogress?.({lengthComputable:true,loaded:7,total:14});
  expect(states.at(-1)).toEqual({phase:'uploading',loaded:7,total:14});
  xhr.upload.onprogress?.({lengthComputable:true,loaded:14,total:14});xhr.upload.onload?.();await flush();
  expect(states.at(-1)).toEqual({phase:'processing',loaded:14,total:14});expect(complete).toBe(false);
  xhr.acknowledge(attachment);await expect(pending).resolves.toEqual(attachment);expect(fetcher).not.toHaveBeenCalled();
});

it('marks upload-only failures separately from the service connection',async()=>{
  vi.useFakeTimers();vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{
    if(path.startsWith('/api/upload-receipts/'))return Response.json({status:'unknown'},{status:404});
    throw new TypeError('Upload failed');
  }));
  const pending=uploadCodexImage(file()).catch(error=>error);await vi.advanceTimersByTimeAsync(2100);
  const error=await pending;expect(error).toBeInstanceOf(ApiTransportError);expect(error).toMatchObject({scope:'upload',code:'NETWORK'});
});

it('keeps stalled receipt recovery inside the upload concurrency budget while ordinary reads remain available',async()=>{
  const receipts:Array<{signal:AbortSignal;finish:(value:Response)=>void}>=[];
  let posts=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string,init:RequestInit)=>{
    if(path==='/api/codex-images'){posts++;throw new TypeError('Lost upload response');}
    if(path.startsWith('/api/upload-receipts/'))return new Promise<Response>(finish=>receipts.push({signal:init.signal!,finish}));
    return Response.json({online:true});
  }));
  const pending=Array.from({length:8},()=>uploadCodexImage(file()).catch(error=>error));
  try {
    for(let i=0;i<4;i++)await flush();
    expect(posts).toBe(8);expect(receipts).toHaveLength(2);
    await expect(apiGet('/api/bootstrap')).resolves.toEqual({online:true});
    receipts[0].finish(Response.json({status:'complete',attachment}));
    for(let i=0;i<3;i++)await flush();
    expect(receipts).toHaveLength(3);
    expect(posts).toBe(8);
  } finally {clearAccess();await Promise.all(pending);}
});

it('starts the next queued upload when a slot finishes, preserving its exact bytes',async()=>{
  const requests:Array<{body:Blob;finish:(value:Response)=>void}>=[];
  vi.stubGlobal('fetch',legacyUploadFetch((_path:string,init:RequestInit)=>new Promise<Response>(resolve=>requests.push({body:init.body as Blob,finish:resolve}))));
  const first=uploadCodexImage(file()),second=uploadAttachment(file());
  const thirdFile=new File(['third original'],'third.png',{type:'image/png'}),thirdRead=vi.spyOn(thirdFile,'arrayBuffer');
  const phases:string[]=[];
  const third=uploadCodexImage(thirdFile,undefined,progress=>phases.push(progress.phase));
  await flush();expect(requests).toHaveLength(2);expect(phases).toEqual(['queued']);expect(thirdRead).not.toHaveBeenCalled();
  requests[0].finish(Response.json(attachment));await first;await flush();
  expect(requests).toHaveLength(3);expect(await requests[2].body.text()).toBe('third original');expect(phases).toContain('reading');
  requests[1].finish(Response.json(attachment));requests[2].finish(Response.json(attachment));await Promise.all([second,third]);
});

it('aborts only the removed browser upload while its neighbour remains usable',async()=>{
  FakeXhr.instances=[];vi.stubGlobal('XMLHttpRequest',FakeXhr);
  vi.stubGlobal('fetch',legacyUploadFetch(vi.fn()));
  const firstController=new AbortController();
  const first=uploadCodexImage(file(),firstController.signal).catch(error=>error),second=uploadCodexImage(file());
  await flush();firstController.abort();
  await expect(first).resolves.toMatchObject({name:'AbortError'});
  expect(FakeXhr.instances[0].aborted).toBe(true);expect(FakeXhr.instances[1].aborted).toBe(false);
  FakeXhr.instances[1].acknowledge(attachment);await expect(second).resolves.toEqual(attachment);
});

it.each(['network','malformed-body'])('recovers a lost browser %s response with GET only',async(failure)=>{
  FakeXhr.instances=[];vi.stubGlobal('XMLHttpRequest',FakeXhr);
  const lookups:Array<{path:string;method:string|undefined}>=[];
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string,init:RequestInit)=>{lookups.push({path,method:init.method});return Response.json({status:'complete',attachment});}));
  const pending=uploadCodexImage(file());await flush();const xhr=FakeXhr.instances[0];
  if(failure==='network')xhr.onerror?.();else {xhr.responseText='incomplete JSON';xhr.onload?.();}
  await expect(pending).resolves.toEqual(attachment);
  expect(FakeXhr.instances).toHaveLength(1);
  expect(lookups).toEqual([{path:`/api/upload-receipts/${xhr.headers['X-Butler-Upload-Id']}?kind=codex-images`,method:'GET'}]);
});

it('times out a stalled local file read without posting or requesting a nonexistent receipt',async()=>{
  vi.useFakeTimers();const selected=file();vi.spyOn(selected,'arrayBuffer').mockReturnValue(new Promise(()=>{}));
  const fetcher=vi.fn();vi.stubGlobal('fetch',legacyUploadFetch(fetcher));
  const pending=uploadCodexImage(selected).catch(error=>error);await vi.advanceTimersByTimeAsync(120001);
  await expect(pending).resolves.toMatchObject({scope:'upload',code:'TIMEOUT'});expect(fetcher).not.toHaveBeenCalled();
});
it('public uploads keep two active slots, cancel a queued selection before reading, and revoke active work',async()=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');
 const requests:AbortSignal[]=[];vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-diagnostics')return new Response(null,{status:204});if(path==='/api/bootstrap')return Response.json({online:true});requests.push(init.signal!);return new Promise<Response>(()=>{});});
 const pending=[api.uploadCodexImage(new File(['one'],'one.png')),api.uploadCodexImage(new File(['two'],'two.png'))].map(p=>p.catch(e=>e)),queued=new File(['three'],'three.png',{type:'image/png'}),read=vi.spyOn(queued,'arrayBuffer'),abort=new AbortController(),third=api.uploadCodexImage(queued,abort.signal).catch(e=>e);
 try{await expect.poll(()=>requests.length).toBe(2);expect(read).not.toHaveBeenCalled();await expect(api.apiGet('/api/bootstrap')).resolves.toEqual({online:true});abort.abort();expect(await third).toMatchObject({name:'AbortError'});expect(read).not.toHaveBeenCalled();api.clearAccess();expect((await Promise.all(pending)).every(e=>e instanceof Error)).toBe(true);expect(requests.every(s=>s.aborted)).toBe(true);}finally{api.clearAccess();api.setAccessMode('local');}
});
it('public whole-upload deadline releases its slot even while a response body stalls',async()=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');let started=false,signal!:AbortSignal;
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-diagnostics')return new Response(null,{status:204});started=true;signal=init.signal!;return {status:200,json:()=>new Promise(()=>{})} as Response;});
 try{vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});const result=api.uploadUwDocument('11111111-1111-4111-8111-111111111111',new File(['test'],'test.bin')).catch(e=>e);await vi.waitFor(()=>expect(started).toBe(true));await vi.advanceTimersByTimeAsync(120001);expect(await result).toMatchObject({code:'TIMEOUT'});expect(signal.aborted).toBe(true);}finally{api.clearAccess();api.setAccessMode('local');}
});
it('public facade distinguishes transmitted progress from durable confirmed bytes',async()=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api'),{uploadRemote}=await import('./remote-transport');api.setAccessMode('public');api.setToken('synthetic');FakeXhr.instances=[];vi.stubGlobal('XMLHttpRequest',FakeXhr);let id='';const confirmed:number[]=[],sent:number[]=[];
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-transfers'){id=JSON.parse(String(init.body)).id;return Response.json({id,status:'uploading',nextIndex:0,receivedBytes:0});}return Response.json({id,status:'complete',nextIndex:1,receivedBytes:4,attachment});});
 const pending=uploadRemote({operation:'core.uploadAttachment',params:{},query:{}},new File(['test'],'progress.bin'),{onProgress:value=>confirmed.push(value),onUploadProgress:value=>sent.push(value.loaded)});
 try{await expect.poll(()=>FakeXhr.instances.length).toBe(1);const xhr=FakeXhr.instances[0];xhr.upload.onprogress?.({lengthComputable:true,loaded:4,total:4});expect(sent.at(-1)).toBe(4);expect(confirmed).not.toContain(4);xhr.acknowledge({id,status:'uploading',nextIndex:1,receivedBytes:4});await pending;expect(confirmed.at(-1)).toBe(4);}finally{api.clearAccess();api.setAccessMode('local');void pending.catch(()=>{});}
});
