import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {IDBFactory,IDBObjectStore} from 'fake-indexeddb';
import {DocumentReadCache} from '../src/client/document-read-cache';
import {computerStorageKey} from '../src/client/computer-scope';

const values=new Map<string,string>();
const surface={location:{pathname:'/'},localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}}};
beforeEach(()=>{values.clear();surface.location.pathname='/';vi.stubGlobal('window',surface);vi.stubGlobal('indexedDB',new IDBFactory());});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
const path='/api/uw/codex/sessions/thread/documents/doc/pages/1?revision=0';

describe('versioned document read cache',()=>{
  it('persists image bytes on stores that reject Blob values and restores MIME after reopening',async()=>{
    const put=IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,...rest){
      if(this.name==='reads'&&value.value instanceof Blob)throw new DOMException('Blob cannot be cloned','DataCloneError');
      return put.call(this,value,...rest);
    });
    await new DocumentReadCache({memoryBytes:0}).remember(path,new Blob(['saved picture'],{type:'image/png'}));
    const restored=await new DocumentReadCache().read<Blob>(path);
    expect(restored).toBeInstanceOf(Blob);expect(restored?.type).toBe('image/png');expect(await restored?.text()).toBe('saved picture');
  });
  it('reports file bytes across computers without reading bodies and clears only the selected computer',async()=>{
    const cache=new DocumentReadCache();await cache.remember('a',new Blob(['1234']));
    surface.location.pathname='/computers/11111111-1111-4111-8111-111111111111/';
    await cache.remember('b',new Blob(['567890']));
    const getAll=IDBObjectStore.prototype.getAll;
    vi.spyOn(IDBObjectStore.prototype,'getAll').mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name==='reads')throw Error('Do not materialize file bodies for accounting');
      return getAll.apply(this,args);
    });
    expect(await cache.stats()).toEqual({bytes:10,entries:2,scopeBytes:6,scopeEntries:1,limit:2147483648,available:true});
    values.set('draft','keep');await cache.clear();
    expect(await cache.stats()).toMatchObject({bytes:4,entries:1,scopeBytes:0,scopeEntries:0});
    expect(values.get('draft')).toBe('keep');surface.location.pathname='/';expect(await new DocumentReadCache().read('a')).toBeInstanceOf(Blob);
  });
  it('reports unavailable persistence while reads still work in memory',async()=>{
    vi.stubGlobal('indexedDB',undefined);const cache=new DocumentReadCache();await cache.remember('a','saved');
    expect(await cache.stats()).toMatchObject({available:false,bytes:0,scopeBytes:0});expect(await cache.read('a')).toBe('saved');
  });
  it.each(['clear','invalidate'] as const)('does not repopulate a file when %s runs during binary serialization',async action=>{
    let release!:(value:ArrayBuffer)=>void;
    const serialize=vi.spyOn(Blob.prototype,'arrayBuffer').mockImplementation(()=>new Promise<ArrayBuffer>(resolve=>{release=resolve;}));
    const cache=new DocumentReadCache(),pending=cache.remember(path,new Blob(['picture'])).then(()=>undefined,error=>error);
    await vi.waitFor(()=>expect(serialize).toHaveBeenCalledTimes(1));
    if(action==='clear')await cache.clear();else await cache.invalidate([path]);
    release(new ArrayBuffer(7));expect(await pending).toMatchObject({name:'AbortError'});expect(await new DocumentReadCache().read(path)).toBeUndefined();expect(cache.peek(path)).toBeUndefined();
  });
  it('counts persisted binary ranges by byte length and evicts within the disk budget',async()=>{
    const options={memoryBytes:0,diskBytes:8},cache=new DocumentReadCache(options);
    await cache.remember('a',new Uint8Array([1,2,3,4]).buffer);await cache.remember('b',new Uint8Array([5,6,7,8]).buffer);await cache.remember('c',new Uint8Array([9,10,11,12]).buffer);
    const reopened=new DocumentReadCache(options);expect(await reopened.read('a')).toBeUndefined();expect(new Uint8Array((await reopened.read<ArrayBuffer>('b'))!)).toEqual(new Uint8Array([5,6,7,8]));await reopened.clear();expect(await reopened.read('b')).toBeUndefined();
  });
  it('upgrades existing saved reads and revocation markers without losing or restoring protected data',async()=>{
    const scope=computerStorageKey('butler:document-reads:v1');
    const db=await new Promise<IDBDatabase>(resolve=>{
      const request=indexedDB.open('butler-document-reads-v1',1);
      request.onupgradeneeded=()=>{request.result.createObjectStore('reads',{keyPath:'key'}).createIndex('scope','scope');request.result.createObjectStore('epochs',{keyPath:'scope'});};
      request.onsuccess=()=>resolve(request.result);
    });
    await new Promise<void>(resolve=>{const tx=db.transaction(['reads','epochs'],'readwrite');
      tx.objectStore('epochs').put({scope,stamp:'current'});
      for(const [name,stamp] of [['saved','current'],['revoked','old']])tx.objectStore('reads').put({key:`${scope}:${name}`,scope,stamp,at:1,bytes:10,value:name});
      tx.oncomplete=()=>resolve();
    });db.close();
    const cache=new DocumentReadCache();expect(await cache.read('saved')).toBe('saved');expect(await cache.read('revoked')).toBeUndefined();
    await cache.remember('new','after upgrade');expect(await new DocumentReadCache().read('new')).toBe('after upgrade');
  });
  it('keeps more than the old 128 MiB of saved images across page instances',async()=>{
    const image=new Blob([new Uint8Array(8*1024*1024)]),cache=new DocumentReadCache();
    for(let i=0;i<18;i++)await cache.remember('large-'+i,image);
    const saved=await new DocumentReadCache().read<Blob>('large-0');
    expect(saved?.size).toBe(8*1024*1024);
  });
  it('uses disk access order when evicting and keeps its memory allowance separate',async()=>{
    let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now++);
    const options={memoryBytes:0,diskBytes:8};const cache=new DocumentReadCache(options);
    await cache.remember('a',new Blob(['1234']));await cache.remember('b',new Blob(['5678']));
    await cache.read('a');await cache.remember('c',new Blob(['abcd']));
    expect(await new DocumentReadCache(options).read('a')).toBeInstanceOf(Blob);
    expect(await new DocumentReadCache(options).read('b')).toBeUndefined();
    expect(cache.peek('c')).toBeUndefined();
  });
  it('trims disposable reads and retries a quota-limited write without removing drafts',async()=>{
    const cache=new DocumentReadCache();await cache.remember('old','saved');values.set('draft','unsaved work');
    const put=IDBObjectStore.prototype.put;let limited=true;
    vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,...rest){
      if(this.name==='reads'&&value.key.endsWith(':new')&&limited){limited=false;throw new DOMException('Storage is full','QuotaExceededError');}
      return put.call(this,value,...rest);
    });
    await cache.remember('new','fresh');
    expect(await new DocumentReadCache().read('new')).toBe('fresh');
    expect(values.get('draft')).toBe('unsaved work');
  });
  it('recovers when quota failure is reported asynchronously by the browser',async()=>{
    const cache=new DocumentReadCache();await cache.remember('old','saved');
    const put=IDBObjectStore.prototype.put;let limited=true;
    vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,...rest){
      if(this.name==='reads'&&value.key.endsWith(':new')&&limited){
        limited=false;
        // Fail the queued storage operation, not the synchronous put call.
        const raw=(this as unknown as {_rawObjectStore:{storeRecord:(...args:unknown[])=>unknown}})._rawObjectStore;
        vi.spyOn(raw,'storeRecord').mockImplementationOnce(()=>{throw new DOMException('Storage is full','QuotaExceededError');});
      }
      return put.call(this,value,...rest);
    });
    await cache.remember('new','fresh');expect(await new DocumentReadCache().read('new')).toBe('fresh');
  });
  it('prunes using a metadata index rather than materializing every saved document',async()=>{
    const getAll=IDBObjectStore.prototype.getAll;
    vi.spyOn(IDBObjectStore.prototype,'getAll').mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name==='reads')throw Error('Reading all document bodies would exceed the page memory budget');
      return getAll.apply(this,args);
    });
    const cache=new DocumentReadCache();await cache.remember('one','first');await cache.remember('two','second');
    expect(await new DocumentReadCache().read('one')).toBe('first');
    expect(await new DocumentReadCache().read('two')).toBe('second');
  });
  it('rejects a warm read invalidated while its disk access marker is suspended',async()=>{
    const cache=new DocumentReadCache();await cache.remember('head','old');
    const factory=indexedDB;let release:(()=>void)|undefined,hold=true;
    vi.stubGlobal('indexedDB',{open:(...args:Parameters<IDBFactory['open']>)=>{
      const request=factory.open(...args);return new Proxy(request,{
        get:(target,key)=>Reflect.get(target,key,target),
        set:(target,key,value)=>{if(key==='onsuccess'&&hold){hold=false;target.onsuccess=()=>{release=()=>value.call(target);};}else Reflect.set(target,key,value,target);return true;},
      });
    }});
    const pending=cache.read('head'),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
    await cache.invalidate(['head']);await cache.remember('head','new');release!();await rejected;
    expect(await cache.read('head')).toBe('new');
  });
  it('does not let a cache-only miss swallow a concurrent required download',async()=>{
    const cache=new DocumentReadCache(),load=vi.fn(async()=>({page:1}));
    const probe=cache.read(path),required=cache.read(path,load);
    expect(await probe).toBeUndefined();expect(await required).toEqual({page:1});expect(load).toHaveBeenCalledTimes(1);
  });
  it('loads a page once, coalesces simultaneous readers and survives a new page instance',async()=>{
    const cache=new DocumentReadCache(),load=vi.fn(async()=>({page:1,blocks:[]}));
    const [a,b]=await Promise.all([cache.read(path,load),cache.read(path,load)]);
    expect(a).toEqual(b);expect(load).toHaveBeenCalledTimes(1);
    expect(await cache.read(path,load)).toEqual(a);
    expect(await new DocumentReadCache().read(path,load)).toEqual(a);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('never mixes computers, sessions, documents, previews or revisions',async()=>{
    const cache=new DocumentReadCache(),load=vi.fn(async()=>({content:load.mock.calls.length}));
    for(const key of [path,path.replace('thread/','other/'),path.replace('/doc/','/second/'),path.replace('/doc/','/previews/doc/'),path.replace('revision=0','revision=1')])await cache.read(key,load);
    surface.location.pathname='/computers/11111111-1111-4111-8111-111111111111/';
    await cache.read(path,load);expect(load).toHaveBeenCalledTimes(6);
    surface.location.pathname='/';expect(await cache.read(path,load)).toEqual({content:1});
  });
  it('retains image bytes and immutable metadata without retaining draft mutations',async()=>{
    const cache=new DocumentReadCache();await cache.remember(path,{marks:[{id:'saved'}]});
    cache.peek<any>(path)!.marks.push({id:'draft'});
    expect((await cache.read<any>(path))!.marks).toEqual([{id:'saved'}]);
    await cache.remember(path+'/image',new Blob(['image-bytes'],{type:'image/png'}));
    const image=await new DocumentReadCache().read<Blob>(path+'/image');
    expect(await image!.text()).toBe('image-bytes');expect(image!.type).toBe('image/png');
  });
  it('does not cache errors and still works when persistent storage is unavailable',async()=>{
    vi.stubGlobal('indexedDB',undefined);const cache=new DocumentReadCache();
    const load=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue('ok');
    await expect(cache.read(path,load)).rejects.toThrow('offline');
    expect(await cache.read(path,load)).toBe('ok');expect(await cache.read(path,load)).toBe('ok');expect(load).toHaveBeenCalledTimes(2);
  });
  it('bounds retained bytes and evicts old pages instead of growing indefinitely',async()=>{
    const options={memoryBytes:8,diskBytes:8,maxEntries:2};const cache=new DocumentReadCache(options);
    await cache.remember('old',new Blob(['1234']));await cache.remember('new',new Blob(['5678']));await cache.remember('last',new Blob(['abcd']));
    expect(cache.peek('old')).toBeUndefined();expect(await new DocumentReadCache(options).read('old')).toBeUndefined();
    expect(await (await new DocumentReadCache(options).read<Blob>('last'))!.text()).toBe('abcd');
  });
  it('revocation clears this computer and rejects an in-flight response from another tab',async()=>{
    const a=new DocumentReadCache(),b=new DocumentReadCache();await a.remember(path,'saved');
    let release!:(value:string)=>void;const load=vi.fn(()=>new Promise<string>(resolve=>{release=resolve;}));
    const pending=b.read('pending',load);const rejected=expect(pending).rejects.toThrow();
    await vi.waitFor(()=>expect(load).toHaveBeenCalledTimes(1));
    surface.location.pathname='/computers/11111111-1111-4111-8111-111111111111/';await a.remember(path,'other computer');surface.location.pathname='/';
    await a.clear();release('old response');await rejected;
    expect(await b.read(path)).toBeUndefined();expect(await new DocumentReadCache().read('pending')).toBeUndefined();
    surface.location.pathname='/computers/11111111-1111-4111-8111-111111111111/';expect(await b.read(path)).toBe('other computer');
  });
});

it('keeps the previous listing visible while concurrent refreshes share one load',async()=>{
  const cache=new DocumentReadCache();await cache.remember(path,{items:['old']});
  let finish!:(value:{items:string[]})=>void;
  const load=vi.fn(()=>new Promise<{items:string[]}>(resolve=>{finish=resolve;}));
  const first=cache.refresh(path,load),second=cache.refresh(path,load);
  await vi.waitFor(()=>expect(load).toHaveBeenCalledTimes(1));
  expect(cache.peek(path)).toEqual({items:['old']});finish({items:['new']});
  expect(await first).toEqual({items:['new']});expect(await second).toEqual({items:['new']});
  expect(await new DocumentReadCache().read(path)).toEqual({items:['new']});
});
it('does not replace a usable listing on refresh failure or repopulate it after revocation',async()=>{
  const cache=new DocumentReadCache();await cache.remember(path,'old');
  await expect(cache.refresh(path,async()=>{throw Error('offline');})).rejects.toThrow('offline');expect(cache.peek(path)).toBe('old');
  let finish!:(value:string)=>void;
  const load=vi.fn(()=>new Promise<string>(resolve=>{finish=resolve;})),request=cache.refresh(path,load);
  const rejected=expect(request).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(()=>expect(load).toHaveBeenCalledOnce());await cache.clear();finish('late');await rejected;
  expect(cache.peek(path)).toBeUndefined();expect(await new DocumentReadCache().read(path)).toBeUndefined();
});
it('rejects a late read when the active computer changes before its response arrives',async()=>{
 const cache=new DocumentReadCache();let resolve!:(value:string)=>void,started!:(value?:unknown)=>void;const began=new Promise(r=>started=r);
 const pending=cache.read(path,()=>{started();return new Promise<string>(done=>resolve=done);});await began;
 surface.location.pathname='/computers/11111111-1111-4111-8111-111111111111/';resolve('old computer bytes');await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(cache.peek(path)).toBeUndefined();
});

it('invalidates mutable heads without discarding immutable backgrounds or allowing a late head to return',async()=>{
 const cache=new DocumentReadCache();await cache.remember(path,'background');await cache.remember('head','old');
 let finish!:(value:string)=>void;const load=vi.fn(()=>new Promise<string>(resolve=>{finish=resolve;}));const pending=cache.refresh('head',load);const rejected=expect(pending).rejects.toThrow();await vi.waitFor(()=>expect(load).toHaveBeenCalledTimes(1));
 await cache.invalidate(['head']);await cache.remember('head','new');finish('late');await rejected;
 expect(await cache.read('head')).toBe('new');expect(await new DocumentReadCache().read('head')).toBe('new');expect(await cache.read(path)).toBe('background');
});

it('evicts a newer unpinned original before older previews and thumbnails under the same allowance',async()=>{
 const options={memoryBytes:0,diskBytes:8,maxEntries:2},cache=new DocumentReadCache(options),thumb='/image?quality=thumbnail',preview='/pages/1/image?revision=0',hd='/pages/1/image?revision=0&quality=original';
 await cache.remember(thumb,new Blob(['1234']));await cache.remember(preview,new Blob(['5678']));await cache.remember(hd,new Blob(['abcd']));const reopened=new DocumentReadCache(options);
 expect(await reopened.read(hd)).toBeUndefined();expect(await reopened.read(thumb)).toBeInstanceOf(Blob);expect(await reopened.read(preview)).toBeInstanceOf(Blob);
});
it('protects a visible original until its usage lease ends without exceeding the disk budget',async()=>{
 const options={memoryBytes:0,diskBytes:8,maxEntries:2},cache=new DocumentReadCache(options),thumb='/image?quality=thumbnail',preview='/pages/1/image?revision=0',hd='/pages/1/image?revision=0&quality=original';
 await cache.remember(thumb,new Blob(['1234']));const release=cache.retainUsage(hd);await cache.remember(hd,new Blob(['5678']));await cache.remember(preview,new Blob(['abcd']));expect(await new DocumentReadCache(options).read(hd)).toBeInstanceOf(Blob);expect(await new DocumentReadCache(options).read(preview)).toBeUndefined();release();await cache.remember(preview,new Blob(['abcd']));expect(await new DocumentReadCache(options).read(hd)).toBeUndefined();expect(await new DocumentReadCache(options).read(thumb)).toBeInstanceOf(Blob);
});
it('applies an explicit quality hint when the URL does not describe its image variant',async()=>{
 const options={memoryBytes:8,diskBytes:8,maxEntries:2},cache=new DocumentReadCache(options);await cache.read('icon',async()=>new Blob(['1234']),{quality:'thumbnail'});await cache.read('page',async()=>new Blob(['5678']),{quality:'preview'});expect((await cache.read('opaque',async()=>new Blob(['abcd']),{quality:'original'}))?.size).toBe(4);expect(cache.peek('opaque')).toBeUndefined();expect(await new DocumentReadCache(options).read('icon')).toBeInstanceOf(Blob);
});
it('upgrades the existing v2 metadata index without losing its saved pixels',async()=>{
 const scope=computerStorageKey('butler:document-reads:v1'),hd='/image?quality=original',db=await new Promise<IDBDatabase>(resolve=>{const request=indexedDB.open('butler-document-reads-v1',2);request.onupgradeneeded=()=>{request.result.createObjectStore('reads',{keyPath:'key'}).createIndex('scope','scope');request.result.createObjectStore('epochs',{keyPath:'scope'});request.result.createObjectStore('lru',{keyPath:'key'});};request.onsuccess=()=>resolve(request.result);});await new Promise<void>(resolve=>{const tx=db.transaction(['reads','lru'],'readwrite'),row={key:`${scope}:${hd}`,scope,stamp:'',at:1,bytes:4,value:new Blob(['old!'])};tx.objectStore('reads').put(row);tx.objectStore('lru').put({key:row.key,at:row.at,bytes:4});tx.oncomplete=()=>resolve();});db.close();
 const options={memoryBytes:0,diskBytes:8,maxEntries:2},cache=new DocumentReadCache(options);expect(await(await cache.read<Blob>(hd))!.text()).toBe('old!');await cache.remember('/image?quality=thumbnail',new Blob(['1234']));await cache.remember('/pages/1/image',new Blob(['5678']));expect(await new DocumentReadCache(options).read(hd)).toBeUndefined();
});
it('never serves old disk bytes while revocation is still being committed',async()=>{
 const cache=new DocumentReadCache({memoryBytes:0});await cache.remember(path,'saved');const factory=indexedDB;let release:(()=>void)|undefined,hold=true;vi.stubGlobal('indexedDB',{open:(...args:Parameters<IDBFactory['open']>)=>{const request=factory.open(...args);return new Proxy(request,{get:(target,key)=>Reflect.get(target,key,target),set:(target,key,value)=>{if(key==='onsuccess'&&hold){hold=false;target.onsuccess=()=>{release=()=>value.call(target);};}else Reflect.set(target,key,value,target);return true;}});}});
 const clearing=cache.clear();await vi.waitFor(()=>expect(release).toBeTypeOf('function'));expect(await cache.read(path)).toBeUndefined();release!();await clearing;
});
