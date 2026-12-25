import {afterEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {offlineSession} from '../src/client/cloud-session';

const machine='/computers/11111111-1111-4111-8111-111111111111/';
const otherMachine='/computers/22222222-2222-4222-8222-222222222222/';
function memory(){
  const values=new Map<string,string>();
  return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
}
const detail=(id:string,text:string)=>({...offlineSession({id,title:id}),session:{...offlineSession({id,title:id}).session,stateSource:'native'},
  items:[{id:'reply',role:'assistant' as const,kind:'message',text,timestamp:null}]});

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.resetModules();});

it.each([false,true])('cannot restore revoked history from another tabs suspended pre-revoke write (localStorage denied: %s)',async denied=>{
  const durable=memory(),factory=new IDBFactory();
  const surface={location:{pathname:machine},sessionStorage:memory(),get localStorage(){if(denied)throw Error('Storage denied');return durable;}};
  vi.stubGlobal('window',surface);vi.stubGlobal('indexedDB',factory);
  let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
  // Reset only the module registry: two live module instances model separate
  // tabs with independent in-memory epochs but shared browser databases.
  vi.resetModules();const tabA=await import('../src/client/offline-sessions');
  vi.resetModules();const tabB=await import('../src/client/offline-sessions');
  await tabA.rememberOfflineSession(detail('retained','existing history'));
  surface.location.pathname=otherMachine;
  await tabA.rememberOfflineSession(detail('other','other computers history'));
  surface.location.pathname=machine;

  let release:(()=>void)|undefined,holdNext=true;
  vi.stubGlobal('indexedDB',{open:(...args:Parameters<IDBFactory['open']>)=>{
    const request=factory.open(...args);
    return new Proxy(request,{
      get:(target,key)=>Reflect.get(target,key,target),
      set:(target,key,value)=>{
        if(key==='onsuccess'&&holdNext){holdNext=false;target.onsuccess=()=>{release=()=>value.call(target);};}
        else Reflect.set(target,key,value,target);
        return true;
      },
    });
  }});
  now=2000;
  const suspendedWrite=tabB.rememberOfflineSession(detail('stale','old response still in flight'));
  try{
    await expect.poll(()=>typeof release).toBe('function');
    now=3000;await tabA.clearOfflineSessions();
    expect(await tabA.readOfflineSessionsPersistent()).toEqual({});
  }finally{release?.();await suspendedWrite;}

  expect(await tabA.readOfflineSessionsPersistent()).toEqual({});
  // The revocation is scoped and must not prevent a new authorized snapshot.
  surface.location.pathname=otherMachine;
  expect((await tabA.readOfflineSessionsPersistent()).other.items[0].text).toBe('other computers history');
  surface.location.pathname=machine;now=4000;
  await tabA.rememberOfflineSession(detail('fresh','new authorized history'));
  expect(Object.keys(await tabA.readOfflineSessionsPersistent())).toEqual(['fresh']);
});

it('does not return a captured quick snapshot after another tab revokes during a persistent read',async()=>{
  const factory=new IDBFactory();
  vi.stubGlobal('indexedDB',factory);
  vi.stubGlobal('window',{location:{pathname:machine},localStorage:memory(),sessionStorage:memory()});
  let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
  vi.resetModules();const tabA=await import('../src/client/offline-sessions');
  vi.resetModules();const tabB=await import('../src/client/offline-sessions');
  await tabA.rememberOfflineSession(detail('retained','existing history'));
  let release:(()=>void)|undefined,holdNext=true;
  vi.stubGlobal('indexedDB',{open:(...args:Parameters<IDBFactory['open']>)=>{
    const request=factory.open(...args);
    return new Proxy(request,{
      get:(target,key)=>Reflect.get(target,key,target),
      set:(target,key,value)=>{
        if(key==='onsuccess'&&holdNext){holdNext=false;target.onsuccess=()=>{release=()=>value.call(target);};}
        else Reflect.set(target,key,value,target);
        return true;
      },
    });
  }});
  now=2000;const suspendedRead=tabB.readOfflineSessionsPersistent();
  try{
    await expect.poll(()=>typeof release).toBe('function');
    now=3000;await tabA.clearOfflineSessions();
    expect(await tabA.readOfflineSessionsPersistent()).toEqual({});
  }finally{release?.();}
  expect(await suspendedRead).toEqual({});
});

it('does not expose an old quick write interleaved with another tabs revocation',async()=>{
  const durable=memory();
  vi.stubGlobal('indexedDB',new IDBFactory());
  vi.stubGlobal('window',{location:{pathname:machine},localStorage:durable,sessionStorage:memory()});
  let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
  vi.resetModules();const tabA=await import('../src/client/offline-sessions');
  vi.resetModules();const tabB=await import('../src/client/offline-sessions');
  await tabA.rememberOfflineSession(detail('retained','existing history'));
  const write=durable.setItem;
  let interleave=true,cleared:Promise<void>|undefined;
  durable.setItem=(key,value)=>{
    // Different tabs run independently. Model A clearing between B preparing
    // its quick snapshot and committing that snapshot to shared localStorage.
    if(interleave&&key.endsWith('butler:offline-sessions:v2')){
      interleave=false;now=3000;cleared=tabA.clearOfflineSessions();
    }
    write(key,value);
  };
  now=2000;await tabB.rememberOfflineSession(detail('stale','old response still in flight'));
  await cleared;now=4000;
  expect(tabA.readOfflineSessions()).toEqual({});
  expect(await tabA.readOfflineSessionsPersistent()).toEqual({});
});

it('cannot make an old snapshot survive logout by selecting it while cleanup is suspended',async()=>{
 const factory=new IDBFactory();vi.stubGlobal('indexedDB',factory);
 vi.stubGlobal('window',{location:{pathname:machine},localStorage:memory(),sessionStorage:memory()});
 let now=1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
 vi.resetModules();const a=await import('../src/client/offline-sessions');vi.resetModules();const b=await import('../src/client/offline-sessions');
 await a.rememberOfflineSession(detail('saved','private history'));
 let release:(()=>void)|undefined,hold=true;
 vi.stubGlobal('indexedDB',{open:(...args:Parameters<IDBFactory['open']>)=>{const request=factory.open(...args);return new Proxy(request,{
  get:(target,key)=>Reflect.get(target,key,target),
  set:(target,key,value)=>{if(key==='onsuccess'&&hold){hold=false;target.onsuccess=()=>{release=()=>value.call(target);};}else Reflect.set(target,key,value,target);return true;},
 });}});
 now=2000;const clearing=a.clearOfflineSessions();
 try{await vi.waitFor(()=>expect(release).toBeTypeOf('function'));now=3000;expect(await b.readOfflineSessionPersistent('saved')).toBeUndefined();}
 finally{release?.();await clearing;}
 now=4000;expect(await b.readOfflineSessionPersistent('saved')).toBeUndefined();expect(await b.readOfflineSessionsPersistent()).toEqual({});
});
