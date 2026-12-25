import {readMagicSpaceTransfer} from '../src/client/magic-space-client';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {computerAssetUrl,computerBasePath,computerUrl,computerStorageKey} from '../src/client/computer-scope';
import {apiGet,serviceEventsUrl} from '../src/client/api';
const id='11111111-1111-4111-8111-111111111111';
const base=`/computers/${id}`;
afterEach(()=>vi.unstubAllGlobals());
describe('computer request boundaries',()=>{
 it('pins editors to the preview build while keeping the daily URL and API scope fixed',()=>{
  const preview='/_developer-preview/r/build-one';
  for(const path of ['/office.html','/tools/direct-download/1/']){
   for(const entry of ['/','/_developer-preview/'])expect(computerAssetUrl(path,entry,preview)).toBe(preview+path);
   expect(computerAssetUrl(path,base+'/',preview)).toBe(base+path);
   for(const invalid of ['https://evil.test'+preview,preview+'/../two',preview+'/'])expect(computerAssetUrl(path,'/',invalid)).toBe(path);
  }
  expect(computerAssetUrl('/api/bootstrap','/',preview)).toBe('/api/bootstrap');
  expect(computerAssetUrl('/tools/direct-download/1/','/','')).toBe('/tools/direct-download/1/');
 });
 it('pins runtime tools to the loaded personal build and rejects another computer asset base',()=>{
  const tool='/tools/photocraft/0.7.0-butler.4/index.html';
  expect(computerAssetUrl(tool,base+'/',base+'/_client/guo-one')).toBe(base+'/_client/guo-one'+tool);
  expect(computerAssetUrl(tool,base+'/','/computers/22222222-2222-4222-8222-222222222222/_client/other')).toBe(base+tool);
  expect(computerAssetUrl(tool,base+'/','https://evil.test/')).toBe(base+tool);
  expect(computerAssetUrl(tool,'/','')).toBe(tool);
  expect(computerAssetUrl('/api/bootstrap',base+'/',base+'/_client/guo-one')).toBe('/api/bootstrap');
 });
 it('uses explicit page path and keeps legacy root unchanged',()=>{
  expect(computerBasePath(`${base}/?app=codex`)).toBe(base);
  expect(computerUrl('/api/bootstrap',`${base}/`)).toBe(`${base}/api/bootstrap`);
  expect(computerUrl('/api/bootstrap','/')).toBe('/api/bootstrap');
  expect(computerUrl('blob:local',`${base}/`)).toBe('blob:local');
  expect(computerUrl(`${base}/api/bootstrap`,`${base}/`)).toBe(`${base}/api/bootstrap`);
 });
 it('does not accept a hostname or path traversal as computer scope',()=>{
  for(const path of ['/computers/../../','//evil.test/',`/computers/${id}x/`])expect(computerBasePath(path)).toBe('');
 });
 it('separates browser caches for identical session IDs',()=>{
  expect(computerStorageKey('history','/')).toBe('history');
  expect(computerStorageKey('history',`${base}/`)).toBe(`${base}:history`);
 });
 it('rejects cross-computer file drag even for equal thread IDs',()=>{
  vi.stubGlobal('window',{location:{pathname:base+'/'} });
  const input={threadId:id,source:{path:'/tmp/shared.pdf'}};
  expect(readMagicSpaceTransfer(JSON.stringify(input),id)).toBeNull();
  expect(readMagicSpaceTransfer(JSON.stringify({...input,computer:'/computers/22222222-2222-4222-8222-222222222222'}),id)).toBeNull();
  expect(readMagicSpaceTransfer(JSON.stringify({...input,computer:base}),id)).not.toBeNull();
 });
 it('scopes real API and websocket transport',async()=>{
  vi.stubGlobal('window',{location:{pathname:base+'/'}});
  const fetcher=vi.fn(async(_input:string,_init?:RequestInit)=>new Response('{}'));vi.stubGlobal('fetch',fetcher);
  await apiGet('/api/bootstrap');
  expect(fetcher.mock.calls[0]?.[0]).toBe(`${base}/api/bootstrap`);
  expect(serviceEventsUrl('https://example.com'+base+'/','abc').pathname).toBe(`${base}/events`);
 });
});
