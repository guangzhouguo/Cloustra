import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {documentReadCache} from '../src/client/document-read-cache';
import {cachedDocument,documentVersionPath,readDocumentPage,readDocumentSizes,rememberDocument} from '../src/client/document-reads';
import {apiGet,apiImage,MAC_REACHABILITY_EVENT,setAccessMode} from '../src/client/api';
import type {UwDocument} from '../src/shared/uw-documents';
const doc:UwDocument={id:'doc',threadId:'thread',name:'test.pdf',kind:'pdf',pageCount:1,revision:0,sourcePath:'',downloadUrl:'/api/uw/codex/sessions/thread/documents/doc/download?revision=0'};
const base='/api/uw/codex/sessions/thread/documents/doc';
const response=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
beforeEach(async()=>{
  const storage=new Map<string,string>();
  vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('window',Object.assign(new EventTarget(),{location:{pathname:'/'},localStorage:{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value)}}));
  await documentReadCache.clear();setAccessMode('local');
});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();setAccessMode('local');});
it('opens an image background with its already loaded dimensions when the page metadata endpoint is unavailable',async()=>{
 const image:UwDocument={...doc,kind:'image',name:'image.png',documentFormat:'ink-v1',revision:3,backgroundRevision:2};
 vi.stubGlobal('fetch',async()=>{throw Error('Page metadata must not delay the image');});
 // The page-sizes response already supplies everything an image background needs.
 await documentReadCache.remember(`${base}/background/page-sizes?revision=2`,[{page:1,width:1536,height:1024}]);
 expect(await readDocumentPage(image,1,false,true)).toEqual({page:1,width:1536,height:1024,blocks:[],imageUrl:`${base}/background/pages/1/image?revision=2`});
});
it('reopens already-read PDF pages without another transfer and loads saved revisions separately',async()=>{
  const fetch=vi.fn(async(path:string)=>path.includes('page-sizes')?response({pages:[{page:1,width:600,height:800}]}):response({page:1,width:600,height:800,blocks:[],imageUrl:`${base}/pages/1/image?revision=${path.endsWith('=1')?1:0}`}));vi.stubGlobal('fetch',fetch);
  await readDocumentSizes(doc);await readDocumentPage(doc,1);
  await readDocumentSizes(doc);await readDocumentPage(doc,1);expect(fetch).toHaveBeenCalledTimes(2);
  expect((await readDocumentPage({...doc,revision:1},1)).imageUrl).toContain('revision=1');expect(fetch).toHaveBeenCalledTimes(3);
  expect((await readDocumentPage(doc,1)).imageUrl).toContain('revision=0');expect(fetch).toHaveBeenCalledTimes(3);
});
it('a saved revision wins over an older gallery list and annotations remain intact',async()=>{
  await documentReadCache.remember('/api/uw/codex/sessions/thread/documents',[doc]);
  const saved={...doc,revision:1,comments:[{id:'comment',text:'edit this',markIds:['region']}]};rememberDocument(saved);
  await vi.waitFor(()=>expect(documentReadCache.peek(documentVersionPath(saved))).toEqual(saved));
  expect(await cachedDocument('thread','doc')).toEqual(saved);
});
it('only accepts complete image responses and propagates offline evidence independently of a stale cloud heartbeat',async()=>{
  setAccessMode('public');const events:boolean[]=[];window.addEventListener(MAC_REACHABILITY_EVENT,event=>events.push((event as CustomEvent).detail.reachable));
  const fetch=vi.fn().mockResolvedValueOnce(response({error:'offline',code:'MAC_OFFLINE'}));
  fetch.mockReset().mockResolvedValueOnce(new Response(JSON.stringify({error:'offline',code:'MAC_OFFLINE'}),{status:503,headers:{'Content-Type':'application/json'}}))
    .mockResolvedValueOnce(response({macOnline:true})).mockResolvedValueOnce(new Response('png',{headers:{'Content-Type':'image/png'}}))
    .mockResolvedValueOnce(new Response('<html>login</html>',{headers:{'Content-Type':'text/html'}}));vi.stubGlobal('fetch',fetch);
  await expect(apiImage(`${base}/pages/1/image?revision=0`)).rejects.toMatchObject({status:503,code:'MAC_OFFLINE'});
  await apiGet('/api/cloud/state');expect(events).toEqual([false]);
  expect(await (await apiImage(`${base}/pages/1/image?revision=0`)).text()).toBe('png');expect(events).toEqual([false,true]);
  await expect(apiImage(`${base}/pages/1/image?revision=0`)).rejects.toThrow();
});

it('deduplicates native Office downloads and keeps saved versions in separate cache entries',async()=>{
  const {readOfficeFile}=await import('../src/client/document-reads');
  const native={...doc,id:'11111111-1111-4111-8111-111111111111',threadId:'22222222-2222-4222-8222-222222222222',originalKind:'docx' as const};
  const fetch=vi.fn(async(_path:string)=>new Response('docx-bytes',{headers:{'Content-Type':'application/octet-stream'}}));vi.stubGlobal('fetch',fetch);
  const [a,b]=await Promise.all([readOfficeFile(native),readOfficeFile(native)]);
  expect(await a.text()).toBe('docx-bytes');expect(await b.text()).toBe('docx-bytes');
  await readOfficeFile(native);expect(fetch).toHaveBeenCalledTimes(1);
  await readOfficeFile({...native,revision:1});expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[0][0]).toContain('/native/download?revision=0');
});

it('keeps a complete editable snapshot when a later source response omits its layer',async()=>{
 const saved:UwDocument={...doc,revision:1,documentFormat:'ink-v1',ink:{version:1,objects:[{id:'stroke',page:1,type:'ink',points:[{x:.1,y:.1},{x:.2,y:.2}]}]}};
 rememberDocument(saved);await vi.waitFor(()=>expect(documentReadCache.peek(documentVersionPath(saved))).toEqual(saved));
 const {ink,...metadata}=saved;rememberDocument(metadata);
 expect(await cachedDocument(doc.threadId,doc.id)).toEqual(saved);
});
it('does not restore incomplete layer metadata as an editable offline document',async()=>{
 const metadata:UwDocument={...doc,documentFormat:'ink-v1'};
 await documentReadCache.remember(base,metadata);await documentReadCache.remember(documentVersionPath(metadata),metadata);
 expect(await cachedDocument(doc.threadId,doc.id)).toBeUndefined();
});
