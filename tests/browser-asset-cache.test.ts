import {beforeEach,afterEach,expect,test,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {createHash} from 'node:crypto';
import {DocumentReadCache} from '../src/client/document-read-cache';
import {BrowserAssetCache} from '../src/client/chrome-browser/asset-cache';
import type {DailyPreviewData} from '../src/shared/daily-chrome-preview';
const values=new Map<string,string>(),surface={location:{pathname:'/'},localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}};
beforeEach(()=>{values.clear();surface.location.pathname='/';vi.stubGlobal('window',surface);vi.stubGlobal('indexedDB',new IDBFactory());});afterEach(()=>vi.unstubAllGlobals());
const bytes=Buffer.from('a full private font resource'),hash=createHash('sha256').update(bytes).digest('hex');
const resource:Extract<DailyPreviewData,{kind:'resource'}>={kind:'resource',id:'asset',url:'https://example.org/font.woff',mime:'font/woff',size:bytes.length,offset:0,data:bytes.toString('base64'),sha256:hash};
test('persists one content-addressed Blob under the shared disk budget and restores it after a new cache instance',async()=>{
 const cache=new BrowserAssetCache(()=>{},new DocumentReadCache({memoryBytes:0}));await cache.accept(resource);
 const next=new BrowserAssetCache(()=>{},new DocumentReadCache({memoryBytes:0}));expect(await next.hashes()).toEqual([hash]);
 const chunks=await next.read({id:'fresh-source-id',url:resource.url,mime:resource.mime,size:resource.size,sha256:hash});expect(chunks?.map(c=>Buffer.from(c.data,'base64')).reduce((a,b)=>Buffer.concat([a,b]),Buffer.alloc(0))).toEqual(bytes);expect(chunks?.[0].id).toBe('fresh-source-id');
 surface.location.pathname='/computers/00000000-0000-4000-8000-000000000001/';expect(await new BrowserAssetCache(()=>{},new DocumentReadCache()).hashes()).toEqual([]);
});
test('a stale hash index returns a cache miss so the owner can request bytes from its live stream',async()=>{
 const store=new DocumentReadCache({memoryBytes:0}),cache=new BrowserAssetCache(()=>{},store);await cache.accept(resource);await store.clear();expect(await cache.read({id:'asset',url:resource.url,mime:resource.mime,size:resource.size,sha256:hash})).toBeUndefined();
});
test('rejects mismatched content and never persists a queued resource after access was revoked',async()=>{
 const store=new DocumentReadCache(),cache=new BrowserAssetCache(()=>{},store);await expect(cache.accept({...resource,sha256:'0'.repeat(64)})).rejects.toThrow();expect(await cache.hashes()).toEqual([]);
 let allowed=true;const privateCache=new BrowserAssetCache(()=>{if(!allowed)throw Error('revoked');},store);
 await privateCache.accept({...resource,data:bytes.subarray(0,3).toString('base64')});allowed=false;await expect(privateCache.accept({...resource,offset:3,data:bytes.subarray(3).toString('base64')})).rejects.toThrow('revoked');expect(await cache.hashes()).toEqual([]);
});

test('optional disk failure becomes a miss while authorization revocation still fails closed',async()=>{
 const broken={read:async()=>{throw new DOMException('Cache reset','AbortError');},remember:async()=>{throw Error('quota');}} as any;let allowed=true;const cache=new BrowserAssetCache(()=>{if(!allowed)throw Error('revoked');},broken);
 expect(await cache.hashes()).toEqual([]);expect(await cache.read({id:'asset',url:resource.url,mime:resource.mime,size:resource.size,sha256:hash})).toBeUndefined();expect(await cache.accept(resource)).toBe(false);allowed=false;await expect(cache.hashes()).rejects.toThrow('revoked');
});
