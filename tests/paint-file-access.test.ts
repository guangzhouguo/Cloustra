import {afterEach,expect,it,vi} from 'vitest';
import {apiFile,setToken} from '../src/client/api';
const path='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/22222222-2222-4222-8222-222222222222/original/download';
afterEach(()=>{vi.unstubAllGlobals();setToken('');});
it('downloads exact bytes through the selected computer and authentication boundary',async()=>{
  vi.stubGlobal('window',{location:{pathname:'/computers/33333333-3333-4333-8333-333333333333/'}});setToken('fixture-token');
  let request:unknown;vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{request={url,token:(init.headers as Record<string,string>)['X-Butler-Token']};return new Response(new Uint8Array([56,66,80,83]),{headers:{'Content-Type':'application/octet-stream'}});});
  expect(new Uint8Array(await(await apiFile(path)).arrayBuffer())).toEqual(new Uint8Array([56,66,80,83]));
  expect(request).toEqual({url:'/computers/33333333-3333-4333-8333-333333333333'+path,token:'fixture-token'});
});
it('rejects external, cross-computer, non-document and oversized downloads',async()=>{
  const fetcher=vi.fn(async()=>new Response('bad',{headers:{'Content-Length':String(50*1024*1024+1)}}));vi.stubGlobal('fetch',fetcher);
  for(const url of ['https://evil.test/file','/api/secrets','/computers/33333333-3333-4333-8333-333333333333'+path,path+'/../../other'])await expect(apiFile(url)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();await expect(apiFile(path)).rejects.toThrow();
});
it('downloads selected computer files through the same scoped and revocable connection',async()=>{
 const {apiPaintFile}=await import('../src/client/api');
 vi.stubGlobal('window',{location:{pathname:'/computers/33333333-3333-4333-8333-333333333333/'}});
 let requested='';vi.stubGlobal('fetch',async(url:string)=>{requested=url;return new Response(new Uint8Array([1,2,3]));});
 expect(new Uint8Array(await(await apiPaintFile('/Users/test/Pictures/图 #1.png')).arrayBuffer())).toEqual(new Uint8Array([1,2,3]));
 expect(requested).toBe('/computers/33333333-3333-4333-8333-333333333333/api/paint/file?path=%2FUsers%2Ftest%2FPictures%2F%E5%9B%BE%20%231.png');
});
it('reads only a versioned PS master inside the selected computer boundary',async()=>{
 const file='/api/paint/library/22222222-2222-4222-8222-222222222222/file?revision='+'a'.repeat(64);
 const fetcher=vi.fn(async()=>new Response('native pixels'));vi.stubGlobal('fetch',fetcher);
 expect(await (await apiFile(file)).text()).toBe('native pixels');
 for(const invalid of [file+'&path=/etc/passwd',file.replace('/file?','/../file?'),file.replace('revision=','old='),file.replace('a'.repeat(64),'bad')])await expect(apiFile(invalid)).rejects.toThrow('文件地址无效');
 expect(fetcher).toHaveBeenCalledTimes(1);
});
