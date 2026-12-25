import {legacyUploadFetch} from '../../tests/legacy-upload-fixture';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiTransportError, setToken, uploadCodexImage } from './api';
import {uploadTrace,uploadFailureDiagnostic,type UploadDiagnostic} from './upload-diagnostics';

const token = 'secret-browser-csrf';
beforeEach(() => {
  vi.stubGlobal('document', {hidden:false});
  vi.stubGlobal('navigator', {onLine:true});
  setToken(token);
});
afterEach(async () => {
  // Let the settled diagnostic queue finish before restoring browser globals.
  await new Promise<void>(resolve => setImmediate(resolve));
  vi.restoreAllMocks(); vi.unstubAllGlobals(); setToken('');
});
it('records the selected file transport instead of inferring it from XHR availability',async()=>{
 const events:UploadDiagnostic[]=[];vi.stubGlobal('XMLHttpRequest',class {});
 vi.stubGlobal('fetch',async(_path:string,init:RequestInit)=>{events.push(JSON.parse(String(init.body)));return new Response(null,{status:204});});
 const trace=uploadTrace(new File(['pixels'],'private.png',{type:'image/png'}),token,{deferTransport:true});
 trace.record('read-start');trace.useTransport('websocket');trace.record('upload-failed',uploadFailureDiagnostic(Object.assign(Error('server reason'),{status:429})));
 await expect.poll(()=>events.length).toBe(2);expect(events[0]).not.toHaveProperty('transport');
 expect(events[1]).toMatchObject({transport:'websocket',code:'HTTP',httpStatus:429});
 expect(uploadFailureDiagnostic(Object.assign(Error('forbidden'),{status:403}))).toEqual({code:'AUTH',httpStatus:403});
 expect(uploadFailureDiagnostic(Object.assign(Error('timed out'),{code:'TIMEOUT'}))).toEqual({code:'TIMEOUT'});
});

it('serializes upload stages with the actual upload ID and only private-safe metadata', async () => {
  const events: UploadDiagnostic[] = [];
  const file = new File(['private-photo-pixels'], 'private-filename.png', {type:'image/png'});
  let sent: Request | undefined;
  let release!: () => void;
  const firstReport = new Promise<void>(resolve => {release=resolve;});
  vi.stubGlobal('fetch',legacyUploadFetch( async (path:string, init:RequestInit) => {
    if (path === '/api/upload-diagnostics') {
      events.push(JSON.parse(String(init.body)));
      if (events.length === 1) await firstReport;
      return new Response(null, {status:204});
    }
    if (path !== '/api/codex-images') throw Error('Unexpected route');
    sent = new Request('https://butler.example' + path, init);
    return Response.json({id:'uploaded-image'});
  }));
  try {
    // Upload completion is independent of the still-pending first diagnostic.
    await expect(uploadCodexImage(file)).resolves.toEqual({id:'uploaded-image'});
    expect(events.map(event => event.stage)).toEqual(['read-start']);
    expect(await sent!.text()).toBe('private-photo-pixels');
  } finally { release(); }
  await expect.poll(() => events.length).toBe(4);
  expect(events.map(event => event.stage)).toEqual(['read-start','read-complete','upload-start','upload-complete']);
  const id = sent!.headers.get('X-Butler-Upload-Id');
  expect(sent!.headers.get('X-Butler-Upload-Transport')).toBe('fetch');
  expect(sent!.headers.get('X-Butler-Upload-Build')).toBe(events[0].clientBuild);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  for (const event of events) {
    expect(event).toEqual({id, stage:expect.any(String), bytes:20, mime:'image/png', elapsedMs:expect.any(Number),
      clientBuild:expect.stringMatching(/^[a-zA-Z0-9._-]{1,80}$/), transport:'fetch', online:true, visibility:'visible',
      ...(event.stage==='upload-complete'?{phase:'processing',lastLoaded:20}:{})});
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(event.elapsedMs).toBeLessThanOrEqual(86400000);
  }
  for (const secret of [file.name, 'private-photo-pixels', token, 'X-File-Name']) expect(JSON.stringify(events)).not.toContain(secret);
});

it.each(['network','cancel'])('records the last actual XHR byte progress for %s termination',async(reason)=>{
  const events:UploadDiagnostic[]=[];
  let current:any;
  class Xhr {
    upload:any={};onerror?:()=>void;onabort?:()=>void;onload?:()=>void;ontimeout?:()=>void;
    constructor(){current=this;}
    open(){} setRequestHeader(){} send(){} abort(){this.onabort?.();}
  }
  vi.stubGlobal('XMLHttpRequest',Xhr);
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string,init:RequestInit)=>{
    if(path==='/api/upload-diagnostics'){events.push(JSON.parse(String(init.body)));return new Response(null,{status:204});}
    if(path.startsWith('/api/upload-receipts/'))return Response.json({error:'not saved'},{status:404});
    throw Error('Unexpected route');
  }));
  const controller=new AbortController();
  const pending=uploadCodexImage(new File(['pixels'],'private-name.png',{type:'image/png'}),controller.signal).catch(error=>error);
  await expect.poll(()=>!!current).toBe(true);
  current.upload.onprogress({lengthComputable:true,loaded:3,total:6});
  if(reason==='network')current.onerror();else controller.abort();
  await pending;
  await expect.poll(()=>events.some(event=>event.stage==='upload-failed')).toBe(true);
  expect(events.find(event=>event.stage==='upload-failed')).toMatchObject({
    transport:'xhr',phase:'uploading',lastLoaded:3,bytes:6,code:reason==='network'?'NETWORK':'CANCELLED',
  });
  expect(JSON.stringify(events)).not.toContain('private-name');
});

it.each(['network-error','http-error'])('keeps a successful upload intact when diagnostics return %s', async failure => {
  const events: UploadDiagnostic[] = [];
  let uploads = 0;
  vi.stubGlobal('fetch',legacyUploadFetch( async (path:string, init:RequestInit) => {
    if (path === '/api/upload-diagnostics') {
      events.push(JSON.parse(String(init.body)));
      if (failure === 'network-error') throw new TypeError('private-diagnostic-error');
      return new Response('private-proxy-error', {status:503});
    }
    if (path !== '/api/codex-images') throw Error('Unexpected route');
    uploads++; return Response.json({id:'kept-image'});
  }));
  await expect(uploadCodexImage(new File(['pixels'],'photo.png',{type:'image/png'}))).resolves.toEqual({id:'kept-image'});
  await expect.poll(() => events.length).toBe(4);
  expect(events.map(event => event.stage)).toEqual(['read-start','read-complete','upload-start','upload-complete']);
  expect(uploads).toBe(1);
  expect(JSON.stringify(events)).not.toContain('private-');
});

it('records CANCELLED with the same ID when the actual upload is aborted', async () => {
  const events: UploadDiagnostic[] = [];
  const controller = new AbortController();
  let uploadId:string|null = null;
  let started!:() => void;
  const ready = new Promise<void>(resolve => {started=resolve;});
  vi.stubGlobal('fetch',legacyUploadFetch( (path:string, init:RequestInit) => {
    if (path === '/api/upload-diagnostics') {
      events.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response(null,{status:204}));
    }
    if (path !== '/api/codex-images') throw Error('Unexpected route');
    uploadId = new Headers(init.headers).get('X-Butler-Upload-Id');
    return new Promise<Response>((_resolve,reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('private-cancel-message','AbortError')), {once:true});
      started();
    });
  }));
  const result = uploadCodexImage(new File(['pixels'],'private-photo.png',{type:'image/png'}),controller.signal);
  const rejected = expect(result).rejects.toMatchObject({name:'AbortError'});
  await ready; controller.abort(); await rejected;
  await expect.poll(() => events.length).toBe(4);
  expect(events.map(event => event.stage)).toEqual(['read-start','read-complete','upload-start','upload-failed']);
  expect(events[3]).toMatchObject({id:uploadId,code:'CANCELLED'});
  expect(events.every(event => event.id === uploadId)).toBe(true);
  expect(JSON.stringify(events)).not.toContain('private-');
});

it('records a malformed successful response as RESPONSE instead of a network failure', async () => {
  const events: UploadDiagnostic[] = [];
  let uploads = 0;
  vi.stubGlobal('fetch',legacyUploadFetch( async (path:string, init:RequestInit) => {
    if (path === '/api/upload-diagnostics') {
      events.push(JSON.parse(String(init.body)));
      return new Response(null,{status:204});
    }
    if (path.startsWith('/api/upload-receipts/')) return Response.json({status:'unknown'},{status:404});
    if (path !== '/api/codex-images') throw Error('Unexpected route');
    uploads++;
    return new Response('private-incomplete-response', {status:201,headers:{'Content-Type':'application/json'}});
  }));
  await expect(uploadCodexImage(new File(['pixels'],'photo.png',{type:'image/png'}))).rejects.toBeInstanceOf(ApiTransportError);
  await expect.poll(() => events.length).toBe(4);
  expect(events.map(event => event.stage)).toEqual(['read-start','read-complete','upload-start','upload-failed']);
  expect(events[3]).toMatchObject({code:'RESPONSE'});
  expect(uploads).toBe(1);
  expect(JSON.stringify(events)).not.toContain('private-incomplete-response');
});

it('records completion under the same upload ID when a saved attachment recovers a lost response',async()=>{
  const events:UploadDiagnostic[]=[];
  const attachment={id:'10000000-0000-4000-8000-000000000001',name:'private-photo.png',mimeType:'image/png',size:6,
    url:'/api/attachments/10000000-0000-4000-8000-000000000001'};
  let uploadId:string|null=null,uploads=0,lookups=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string,init:RequestInit)=>{
    if(path==='/api/upload-diagnostics'){
      events.push(JSON.parse(String(init.body)));return new Response(null,{status:204});
    }
    if(path==='/api/codex-images'){
      uploads++;uploadId=new Headers(init.headers).get('X-Butler-Upload-Id');
      return new Response('private-incomplete-response',{status:201});
    }
    expect(path).toBe(`/api/upload-receipts/${uploadId}?kind=codex-images`);
    expect(init.method).toBe('GET');lookups++;
    return Response.json({status:'complete',attachment});
  }));
  await expect(uploadCodexImage(new File(['pixels'],attachment.name,{type:'image/png'}))).resolves.toEqual(attachment);
  await expect.poll(()=>events.length).toBe(5);
  expect(events.map(event=>event.stage)).toEqual(['read-start','read-complete','upload-start','upload-failed','upload-complete']);
  expect(events[3]).toMatchObject({code:'RESPONSE'});
  expect(events.every(event=>event.id===uploadId)).toBe(true);
  expect(uploads).toBe(1);expect(lookups).toBe(1);
  for(const privateValue of [token,attachment.name,'pixels','private-incomplete-response'])expect(JSON.stringify(events)).not.toContain(privateValue);
});
