import {legacyUploadFetch} from '../../tests/legacy-upload-fixture';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiTransportError, clearAccess, setToken, uploadAttachment, uploadCodexImage, uploadUwDocument } from './api';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setToken(''); });

const paths = [
  { label: 'Codex image', path: '/api/codex-images', upload: uploadCodexImage, name: '手机照片.HEIC', type: 'image/heic', sentType: 'image/heic' },
  { label: 'Butler attachment', path: '/api/attachments', upload: uploadAttachment, name: '截图.png', type: 'image/png', sentType: 'image/png' },
  { label: 'draft document', path: '/api/uw/codex/sessions/thread-a/documents/upload?membership=deferred', upload: (file: File) => uploadUwDocument('thread-a', file, undefined, undefined, 'deferred'), name: 'notes.txt', type: 'text/plain', sentType: 'application/octet-stream' },
  { label: 'UW document', path: '/api/uw/codex/sessions/thread-a/documents/upload', upload: (file: File) => uploadUwDocument('thread-a', file), name: '原稿.PDF', type: '', sentType: 'application/pdf' },
];

it.each(paths)('uploads $label bytes when the browser cannot send a native file handle', async ({ path, upload, name, type, sentType }) => {
  const bytes = new Uint8Array([0, 255, 1, 128, 13, 10]);
  const file = new File([bytes], name, { type });
  let sent: Request | undefined;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    // WebKit may read a picked File in-page while its networking process cannot
    // access that native file. Reproduce that boundary, not a general outage.
    if (init.body === file) throw new TypeError('Native file unavailable to networking process');
    sent = new Request(`https://butler.example${url}`, init);
    return Response.json({ id: 'uploaded-fixture' });
  });
  vi.stubGlobal('fetch',legacyUploadFetch( fetcher)); setToken('test-token');
  await expect(upload(file)).resolves.toEqual({ id: 'uploaded-fixture' });
  expect(sent!.url).toBe(`https://butler.example${path}`);
  expect(sent!.headers.get('Content-Type')).toBe(sentType);
  expect(sent!.headers.get('X-File-Name')).toBe(encodeURIComponent(name));
  expect(sent!.headers.get('X-Butler-Token')).toBe('test-token');
  expect(sent!.credentials).toBe('same-origin');
  expect(new Uint8Array(await sent!.arrayBuffer())).toEqual(bytes);
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each(['unreadable', 'truncated'])('reports an %s selected file before any network upload', async (kind) => {
  const file = new File(['full image'], 'photo.png', { type: 'image/png' });
  vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
    if (kind === 'unreadable') throw new DOMException('File provider unavailable', 'NotReadableError');
    return new Uint8Array([1]).buffer;
  });
  const fetcher = vi.fn(async () => { throw new TypeError('Native file unavailable'); });
  vi.stubGlobal('fetch',legacyUploadFetch( fetcher)); setToken('test-token');
  const error = await uploadCodexImage(file).catch(error => error);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(ApiTransportError);
  expect(error.message).toMatch(/读取/);
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not upload a file after its pairing is cleared while reading', async () => {
  const file = new File(['fixture'], 'photo.png', { type: 'image/png' });
  let finish!: (bytes: ArrayBuffer) => void;
  vi.spyOn(file, 'arrayBuffer').mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const fetcher = vi.fn(async () => Response.json({ id: 'unexpected' }));
  vi.stubGlobal('fetch',legacyUploadFetch( fetcher)); setToken('test-token');
  const pending = uploadCodexImage(file);
  clearAccess(); setToken('new-pairing-token');
  finish(new TextEncoder().encode('fixture').buffer);
  await expect(pending).rejects.toThrow(/连接/);
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([
  { upload: uploadCodexImage, type: 'image/png', size: 20 * 1024 * 1024 + 1 },
  { upload: uploadAttachment, type: 'image/png', size: 20 * 1024 * 1024 + 1 },
  { upload: uploadAttachment, type: 'application/octet-stream', size: 100 * 1024 * 1024 + 1 },
  { upload: (file: File) => uploadUwDocument('thread-a', file), type: 'application/pdf', size: 50 * 1024 * 1024 + 1 },
])('rejects a $size-byte $type file before allocating its body', async ({ upload, type, size }) => {
  const file = new File(['fixture'], 'file.png', { type });
  Object.defineProperty(file, 'size', { value: size });
  const read = vi.spyOn(file, 'arrayBuffer');
  const fetcher = vi.fn(async () => Response.json({ id: 'unexpected' }));
  vi.stubGlobal('fetch',legacyUploadFetch( fetcher)); setToken('test-token');
  await expect(upload(file)).rejects.toThrow(/超过/);
  expect(read).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

const receiptAttachment = {
  id:'10000000-0000-4000-8000-000000000001',name:'photo.png',mimeType:'image/png',size:7,
  url:'/api/attachments/10000000-0000-4000-8000-000000000001',
};
const imageFile=()=>new File(['fixture'],'photo.png',{type:'image/png'});

it.each([
  {path:'/api/codex-images',kind:'codex-images',upload:uploadCodexImage},
  {path:'/api/attachments',kind:'attachments',upload:uploadAttachment},
])('recovers a saved $kind attachment after its upload response is lost without sending its bytes again',async({path,kind,upload})=>{
  let uploadId='';
  const requests:Array<{path:string;method:string|undefined}>=[];
  vi.stubGlobal('fetch',legacyUploadFetch(async(url:string,init:RequestInit)=>{
    requests.push({path:url,method:init.method});
    if(url===path){uploadId=new Headers(init.headers).get('X-Butler-Upload-Id')!;throw new TypeError('Lost response');}
    expect(url).toBe(`/api/upload-receipts/${uploadId}?kind=${kind}`);
    expect(init.credentials).toBe('same-origin');
    return Response.json({status:'complete',attachment:{...receiptAttachment,path:'/private/server/path'}});
  }));setToken('test-token');
  await expect(upload(imageFile())).resolves.toEqual(receiptAttachment);
  expect(requests).toEqual([{path,method:'POST'},{path:`/api/upload-receipts/${uploadId}?kind=${kind}`,method:'GET'}]);
});

it.each(['unknown','network-error','stalled-body'])('bounds receipt recovery after %s without retrying the upload',async(failure)=>{
  vi.useFakeTimers();
  let uploads=0,lookups=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{
    if(path==='/api/codex-images'){uploads++;throw new TypeError('Connection lost');}
    lookups++;
    if(failure==='network-error')throw new TypeError('Still offline');
    if(failure==='stalled-body')return {ok:true,status:200,json:()=>new Promise(()=>{})};
    return Response.json({status:'unknown'},{status:404});
  }));setToken('test-token');
  const result=uploadCodexImage(imageFile()).catch(error=>error);
  await vi.advanceTimersByTimeAsync(47001);
  expect(await result).toMatchObject({code:'NETWORK'});
  expect(uploads).toBe(1);expect(lookups).toBe(3);
});

it('recovers a receipt that becomes available after the first lookup',async()=>{
  vi.useFakeTimers();let lookups=0,uploads=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{
    if(path==='/api/codex-images'){uploads++;throw new TypeError('Lost response');}
    return ++lookups===1?Response.json({status:'unknown'},{status:404}):Response.json({status:'complete',attachment:receiptAttachment});
  }));setToken('test-token');
  const pending=uploadCodexImage(imageFile()).catch(error=>error);
  await vi.advanceTimersByTimeAsync(999);expect(lookups).toBe(1);
  await vi.advanceTimersByTimeAsync(2);
  expect(await pending).toEqual(receiptAttachment);expect(uploads).toBe(1);expect(lookups).toBe(2);
});

it.each(['lookup','backoff'])('cancels receipt recovery during %s when the image is removed',async(stage)=>{
  vi.useFakeTimers();const controller=new AbortController();let lookupSignal:AbortSignal|undefined,lookups=0,uploads=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string,init:RequestInit)=>{
    if(path==='/api/codex-images'){uploads++;throw new TypeError('Lost response');}
    lookups++;lookupSignal=init.signal!;
    return stage==='lookup'?new Promise<Response>(()=>{}):Response.json({status:'unknown'},{status:404});
  }));setToken('test-token');
  const pending=uploadCodexImage(imageFile(),controller.signal).catch(error=>error);
  await vi.advanceTimersByTimeAsync(1);expect(lookups).toBe(1);
  controller.abort();await vi.advanceTimersByTimeAsync(5000);
  expect(await pending).toMatchObject({name:'AbortError'});
  if(stage==='lookup')expect(lookupSignal!.aborted).toBe(true);
  expect(uploads).toBe(1);expect(lookups).toBe(1);
});

it.each(['before-lookup','during-lookup','during-backoff'])('never returns a receipt after pairing changes %s',async(stage)=>{
  vi.useFakeTimers();let lookups=0;
  let finish:((response:Response)=>void)|undefined;
  const replacePairing=()=>{clearAccess();setToken('different-pairing');};
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{
    if(path==='/api/codex-images'){
      if(stage==='before-lookup')replacePairing();
      throw new TypeError('Lost response');
    }
    lookups++;
    if(stage==='during-lookup')return new Promise<Response>(resolve=>{finish=resolve;});
    return Response.json({status:'unknown'},{status:404});
  }));setToken('test-token');
  const pending=uploadCodexImage(imageFile()).catch(error=>error);
  await vi.advanceTimersByTimeAsync(1);
  expect(lookups).toBe(stage==='before-lookup'?0:1);
  if(stage!=='before-lookup')replacePairing();
  finish?.(Response.json({status:'complete',attachment:receiptAttachment}));
  await vi.advanceTimersByTimeAsync(5000);
  expect(await pending).toBeInstanceOf(Error);
  expect(lookups).toBe(stage==='before-lookup'?0:1);
});

it.each([
  {status:'unknown',attachment:receiptAttachment},
  {status:'complete',attachment:{...receiptAttachment,url:'https://other.example/image.png'}},
  {status:'complete',attachment:{...receiptAttachment,url:'/api/attachments/different-id'}},
  {status:'complete',attachment:{...receiptAttachment,id:'../elsewhere'}},
  {status:'complete',attachment:{...receiptAttachment,size:-1}},
  {status:'complete',attachment:{...receiptAttachment,mimeType:undefined}},
])('rejects an invalid receipt without adopting its attachment %#',async(receipt)=>{
  vi.useFakeTimers();let lookups=0;
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{
    if(path==='/api/codex-images')throw new TypeError('Lost response');
    lookups++;return Response.json(receipt);
  }));setToken('test-token');
  const pending=uploadCodexImage(imageFile()).catch(error=>error);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await pending).toBeInstanceOf(ApiTransportError);expect(lookups).toBe(1);
});

it.each([400,401,403,413])('does not look up a receipt after an explicit upload HTTP %i rejection',async(status)=>{
  const requests:string[]=[];
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{requests.push(path);return Response.json({error:'Rejected'},{status});}));setToken('test-token');
  await expect(uploadCodexImage(imageFile())).rejects.toMatchObject({status});
  expect(requests).toEqual(['/api/codex-images']);
});

it('does not use the attachment receipt route for an unsupported UW document upload',async()=>{
  const requests:string[]=[];
  vi.stubGlobal('fetch',legacyUploadFetch(async(path:string)=>{requests.push(path);throw new TypeError('Lost response');}));setToken('test-token');
  await expect(uploadUwDocument('thread-a',imageFile())).rejects.toBeInstanceOf(ApiTransportError);
  expect(requests).toEqual(['/api/uw/codex/sessions/thread-a/documents/upload']);
});

it('cancels a removed image while reading without starting its upload', async () => {
  const file=new File(['fixture'],'photo.png',{type:'image/png'}),controller=new AbortController();
  let finish!:(value:ArrayBuffer)=>void;
  vi.spyOn(file,'arrayBuffer').mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  const fetcher=vi.fn();vi.stubGlobal('fetch',legacyUploadFetch(fetcher));setToken('test-token');
  const result=uploadCodexImage(file,controller.signal);controller.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  finish(new TextEncoder().encode('fixture').buffer);await Promise.resolve();
  expect(fetcher).not.toHaveBeenCalled();
});

it('aborts the actual in-flight request when an image is removed', async () => {
  const controller=new AbortController();let started!:()=>void;
  const ready=new Promise<void>(resolve=>{started=resolve;});
  const fetcher=vi.fn((_path:string,init:RequestInit)=>new Promise<Response>((_resolve,reject)=>{
    init.signal!.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});started();
  }));
  vi.stubGlobal('fetch',legacyUploadFetch(fetcher));setToken('test-token');
  const result=uploadCodexImage(new File(['fixture'],'photo.png',{type:'image/png'}),controller.signal);
  await ready;controller.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  expect(fetcher).toHaveBeenCalledOnce();
});
it('public raw uploads materialize a picked File as a memory-backed Blob and preserve exact bytes',async()=>{
 vi.resetModules();const {IDBFactory}=await import('fake-indexeddb');vi.stubGlobal('indexedDB',new IDBFactory());const api=await import('./api');api.setAccessMode('public');api.setToken('synthetic');const bytes=new Uint8Array([0,255,1,128]),picked=new File([bytes],'original.bin');let body:Blob|undefined;
 vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{if(path==='/api/upload-diagnostics')return new Response(null,{status:204});expect(init.body).not.toBe(picked);expect(init.body).not.toBeInstanceOf(File);body=init.body as Blob;return Response.json({saved:true});});
 try{await expect(api.uploadUwDocument('11111111-1111-4111-8111-111111111111',picked)).resolves.toEqual({saved:true});expect(new Uint8Array(await body!.arrayBuffer())).toEqual(bytes);}finally{api.clearAccess();api.setAccessMode('local');}
});

it('keeps the Session query through legacy image upload and receipt recovery classification',async()=>{
 const thread='11111111-1111-4111-8111-111111111111',file=new File(['exact original'],'photo.png',{type:'image/png'});let savedPath='';
 vi.stubGlobal('fetch',legacyUploadFetch(async(url:string,init?:RequestInit)=>{
  if(url.endsWith('/documents/inputs/capabilities'))return Response.json({sessionFiles:true,preparedInputs:true});
  savedPath=url;return Response.json({id:'bound-image'});
 }));setToken('session-test-token');
 await expect(uploadCodexImage(file,undefined,undefined,thread)).resolves.toEqual({id:'bound-image'});expect(savedPath).toBe('/api/codex-images?threadId='+thread);
});
