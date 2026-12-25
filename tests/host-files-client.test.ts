import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {apiHostFile,setToken,cancelRemoteTransfers} from '../src/client/api';
import {documentReadCache} from '../src/client/document-read-cache';
beforeEach(()=>{vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('window',{location:{pathname:'/'}});});
afterEach(async()=>{await documentReadCache.clear();vi.unstubAllGlobals();setToken('');});
it('reuses the selected file revision but downloads changed content and rejects cancelled readers',async()=>{
  const fetcher=vi.fn(async()=>new Response('image-'+fetcher.mock.calls.length,{headers:{'Content-Type':'image/png'}}));vi.stubGlobal('fetch',fetcher);
  const path='/tmp/photo.png',revision='b'.repeat(64);
  expect(await(await apiHostFile(path,revision)).text()).toBe('image-1');
  expect(await(await apiHostFile(path,revision)).text()).toBe('image-1');expect(fetcher).toHaveBeenCalledTimes(1);
  expect(await(await apiHostFile(path,'c'.repeat(64))).text()).toBe('image-2');
  await expect(apiHostFile(path,revision,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});expect(fetcher).toHaveBeenCalledTimes(2);
});
it('does not return an in-flight file after connection access is cancelled',async()=>{
  let release!:(value:Response)=>void;const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{release=resolve;}));vi.stubGlobal('fetch',fetcher);
  const pending=apiHostFile('/tmp/pending.png','d'.repeat(64)).then(()=>undefined,error=>error);
  await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(1));cancelRemoteTransfers();release(new Response('private picture'));
  expect(await pending).toMatchObject({name:'AbortError'});
});
it('downloads the selected host file through the current computer and preserves bytes',async()=>{
  const base='/computers/11111111-1111-4111-8111-111111111111';
  vi.stubGlobal('window',{location:{pathname:base+'/'}});
  const fetcher=vi.fn(async()=>new Response(new Uint8Array([0,1,255]),{headers:{'Content-Type':'application/octet-stream'}}));
  vi.stubGlobal('fetch',fetcher);setToken('paired-token');
  const path='/Users/me/Documents/文件 & notes.txt',revision='a'.repeat(64);
  expect(new Uint8Array(await(await apiHostFile(path,revision)).arrayBuffer())).toEqual(new Uint8Array([0,1,255]));
  expect(fetcher).toHaveBeenCalledWith(base+'/api/host/files/download?path='+encodeURIComponent(path)+'&revision='+revision,expect.objectContaining({credentials:'same-origin',headers:{'X-Butler-Token':'paired-token'}}));
});
it('rejects arbitrary URLs, malformed paths and revisions before fetching',async()=>{
  const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
  for(const path of ['https://evil.test/file','relative','//evil.test/file','/tmp/file\u0000'])await expect(apiHostFile(path,'a'.repeat(64))).rejects.toThrow('文件地址无效');
  await expect(apiHostFile('/Users/me/file','invalid')).rejects.toThrow('文件地址无效');
  expect(fetcher).not.toHaveBeenCalled();
});
