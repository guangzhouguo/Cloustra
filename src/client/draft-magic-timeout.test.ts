import {afterEach,expect,it,vi} from 'vitest';
import {addDraftAttachmentToMagicSpace} from './ComposerMagicFiles';
import {resolveMagicSpaceDocument} from './file-preview-client';
import {ApiTransportError,setToken} from './api';
import {CodexDrafts} from './codex-sync';
import type {UwDocument} from '../shared/uw-documents';

const doc:UwDocument={id:'doc',threadId:'thread',name:'notes.txt',kind:'file',pageCount:0,revision:0,sourcePath:'/private/notes.txt',downloadUrl:'/api/uw/codex/sessions/thread/documents/doc/download?revision=0'};
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();setToken('');});
it.each(['headers','body'])('bounds a stalled M membership lookup %s so the preview can offer a status check',async stage=>{
  vi.useFakeTimers();setToken('fixture-token');let settled=false,signal:AbortSignal|undefined;
  const never=new Promise(()=>{}),fetcher=vi.fn(async(_url:string,init:RequestInit)=>{signal=init.signal!;return stage==='headers'?never:{ok:true,status:200,json:()=>never};});
  vi.stubGlobal('fetch',fetcher);
  const result=resolveMagicSpaceDocument('thread',{path:doc.sourcePath}).catch(error=>{settled=true;return error;});
  await vi.advanceTimersByTimeAsync(16000);
  expect(settled).toBe(true);expect(signal?.aborted).toBe(true);expect(await result).toBeInstanceOf(ApiTransportError);expect(fetcher).toHaveBeenCalledOnce();
});
it.each(['file','image'] as const)('reconciles a stalled %s add using only a membership lookup and preserves the draft',async kind=>{
  vi.useFakeTimers();setToken('fixture-token');vi.stubGlobal('window',new EventTarget());
  const drafts=new CodexDrafts();drafts.edit('thread','Keep this message');drafts.beginFileUpload('thread',{id:'draft',name:doc.name});drafts.completeFileUpload('thread','draft',doc);const before=drafts.get('thread');
  let settled=false;const requests:string[]=[],signals:AbortSignal[]=[];
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
    requests.push(url);if(init.signal)signals.push(init.signal);
    return url.endsWith('/resolve')?Response.json({document:doc}):{ok:true,status:200,json:()=>new Promise(()=>{})};
  });
  const result=addDraftAttachmentToMagicSpace('thread',kind==='file'?{document:doc}:{url:'/api/attachments/photo'}).then(value=>{settled=true;return value;});
  await vi.advanceTimersByTimeAsync(31000);
  expect(settled).toBe(true);expect(await result).toEqual(doc);expect(signals[0].aborted).toBe(true);
  expect(requests).toEqual([kind==='file'?'/api/uw/codex/sessions/thread/documents/doc/membership?pages=true':'/api/uw/codex/sessions/thread/documents/open','/api/uw/codex/sessions/thread/documents/resolve']);
  expect(drafts.get('thread')).toBe(before);expect(before.pending).toBe(false);
});
it('returns an uncertain result after a stalled add and stalled reconciliation without sending again',async()=>{
  vi.useFakeTimers();setToken('fixture-token');let settled=false;const requests:string[]=[];
  vi.stubGlobal('fetch',async(url:string)=>{requests.push(url);return new Promise(()=>{});});
  const result=addDraftAttachmentToMagicSpace('thread',{document:doc}).catch(error=>{settled=true;return error;});
  await vi.advanceTimersByTimeAsync(61000);
  expect(settled).toBe(true);expect(await result).toBeInstanceOf(ApiTransportError);
  expect(requests).toEqual(['/api/uw/codex/sessions/thread/documents/doc/membership?pages=true','/api/uw/codex/sessions/thread/documents/resolve']);
});
it('does not recover a stalled add against a different computer selected while it was pending',async()=>{
  vi.useFakeTimers();setToken('fixture-token');
  const first='/computers/11111111-1111-4111-8111-111111111111',second='/computers/22222222-2222-4222-8222-222222222222';
  const browser=Object.assign(new EventTarget(),{location:{pathname:first}});vi.stubGlobal('window',browser);
  const requests:string[]=[];vi.stubGlobal('fetch',async(url:string)=>{requests.push(url);return new Promise(()=>{});});
  const result=addDraftAttachmentToMagicSpace('thread',{document:doc}).catch(error=>error);
  browser.location.pathname=second;
  await vi.advanceTimersByTimeAsync(16000);
  expect(await result).toBeInstanceOf(ApiTransportError);
  expect(requests).toEqual([first+'/api/uw/codex/sessions/thread/documents/doc/membership?pages=true']);
});
