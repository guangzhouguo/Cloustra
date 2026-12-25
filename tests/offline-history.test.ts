import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory,IDBObjectStore,IDBIndex} from 'fake-indexeddb';
import {offlineSession} from '../src/client/cloud-session';
import {rememberOfflineSession,readOfflineSessions,readOfflineSessionsPersistent,clearOfflineSessions,forgetOfflineSession,isOfflineSessionDeleted} from '../src/client/offline-sessions';
import {computerStorageKey} from '../src/client/computer-scope';
function memory(){const values=new Map<string,string>();return {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
const a='/computers/11111111-1111-4111-8111-111111111111/';
let durable:ReturnType<typeof memory>,tab:ReturnType<typeof memory>;
const detail=(id:string,text='already read')=>({...offlineSession({id,title:id}),session:{...offlineSession({id,title:id}).session,stateSource:'native'},items:[{id:'reply',role:'assistant' as const,kind:'message',text,timestamp:null}]});
beforeEach(()=>{durable=memory();tab=memory();vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('window',{location:{pathname:a},localStorage:durable,sessionStorage:tab});});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
it('upgrades old history in place and keeps revoked snapshots inaccessible',async()=>{
 const scope=computerStorageKey('butler:offline-sessions:v2');
 const db=await new Promise<IDBDatabase>(resolve=>{const request=indexedDB.open('butler-read-history-v1',2);request.onupgradeneeded=()=>{request.result.createObjectStore('sessions',{keyPath:'key'}).createIndex('scope','scope');request.result.createObjectStore('revocations',{keyPath:'scope'});};request.onsuccess=()=>resolve(request.result);});
 await new Promise<void>(resolve=>{const tx=db.transaction(['sessions','revocations'],'readwrite');tx.objectStore('revocations').put({scope,at:2000});
  for(const [id,at] of [['old',1000],['new',3000]] as const){const saved=detail(id);tx.objectStore('sessions').put({key:`${scope}:${id}`,scope,at,bytes:JSON.stringify(saved).length*2,detail:saved});}tx.oncomplete=()=>resolve();
 });db.close();
 expect(Object.keys(await readOfflineSessionsPersistent())).toEqual(['new']);
 const {readOfflineSessionPersistent}=await import('../src/client/offline-sessions');
 expect(await readOfflineSessionPersistent('old')).toBeUndefined();expect((await readOfflineSessionPersistent('new'))?.items[0].text).toBe('already read');
});
it('keeps a large loaded conversation after closing its tab rather than deleting the entire snapshot',async()=>{
 const large=detail('session','long '.repeat(240000));
 await rememberOfflineSession(large);
 window.sessionStorage=memory() as Storage;
 const loaded=await readOfflineSessionsPersistent();
 expect(loaded.session.items[0].text).toBe(large.items[0].text);
 expect(readOfflineSessions().session.items.length).toBeGreaterThan(0);
});
it('restores more than four sessions and can switch between them without contacting the host',async()=>{
 for(let i=0;i<12;i++)await rememberOfflineSession(detail('session-'+i));
 const loaded=await readOfflineSessionsPersistent();expect(Object.keys(loaded)).toHaveLength(12);expect(loaded['session-0'].items[0].text).toBe('already read');
});
it('retains more than thirty conversations on disk without loading every body at startup',async()=>{
 for(let i=0;i<40;i++)await rememberOfflineSession(detail('session-'+i,'x'.repeat(200000)));
 const loaded=await readOfflineSessionsPersistent();
 expect(Object.keys(loaded)).toHaveLength(40);
 const total=Object.values(loaded).reduce((n,row)=>n+JSON.stringify(row).length*2,0);
 expect(total).toBeLessThan(13*1024*1024);
 const {readOfflineSessionPersistent}=await import('../src/client/offline-sessions');
 expect((await readOfflineSessionPersistent('session-0'))?.items[0].text).toHaveLength(200000);
});
it('shares the disk allowance between computer namespaces without clearing unrelated storage',async()=>{
 await rememberOfflineSession(detail('older','computer A'));
 window.location.pathname='/computers/22222222-2222-4222-8222-222222222222/';
 await rememberOfflineSession(detail('newer','computer B'));
 // Simulate existing, large serialized snapshots without allocating 160 MiB.
 const db=await new Promise<IDBDatabase>(resolve=>{const request=indexedDB.open('butler-read-history-v1');request.onsuccess=()=>resolve(request.result);});
 await new Promise<void>(resolve=>{const tx=db.transaction(['sessions','directory'],'readwrite'),request=tx.objectStore('sessions').openCursor();request.onsuccess=()=>{const cursor=request.result;if(cursor){const at=cursor.value.detail.session.id==='older'?1:2;cursor.update({...cursor.value,bytes:80*1024*1024,at});const index=tx.objectStore('directory').get(cursor.primaryKey);index.onsuccess=()=>tx.objectStore('directory').put({...index.result,bytes:80*1024*1024,at,usedAt:at});cursor.continue();}};tx.oncomplete=()=>resolve();});db.close();
 durable.setItem('draft','keep me');
 await rememberOfflineSession(detail('latest'));
 expect((await readOfflineSessionsPersistent()).newer.items[0].text).toBe('computer B');
 window.location.pathname=a;
 const {readOfflineSessionPersistent}=await import('../src/client/offline-sessions');
 expect(await readOfflineSessionPersistent('older')).toBeUndefined();
 expect(durable.getItem('draft')).toBe('keep me');
});
it('restores selected history even when an asynchronous quota error rejects its recency update',async()=>{
 await rememberOfflineSession(detail('saved'));
 const put=IDBObjectStore.prototype.put;let limited=true;
 vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,value,...rest){
  if(value.key?.endsWith(':saved')&&limited){limited=false;const raw=(this as unknown as {_rawObjectStore:{storeRecord:(...args:unknown[])=>unknown}})._rawObjectStore;vi.spyOn(raw,'storeRecord').mockImplementationOnce(()=>{throw new DOMException('Full','QuotaExceededError');});}
  return put.call(this,value,...rest);
 });
 const {readOfflineSessionPersistent}=await import('../src/client/offline-sessions');
 expect((await readOfflineSessionPersistent('saved'))?.items[0].text).toBe('already read');
});
it('uses metadata for the startup directory and pruning without scanning all history bodies',async()=>{
 for(let i=0;i<40;i++)await rememberOfflineSession(detail('session-'+i,'x'.repeat(200000)));
 window.localStorage=memory() as Storage;
 const cursor=IDBIndex.prototype.openCursor;
 vi.spyOn(IDBIndex.prototype,'openCursor').mockImplementation(function(this:IDBIndex,...args){
   if(this.objectStore.name==='sessions')throw Error('History body scan exceeds the startup budget');
   return cursor.apply(this,args);
 });
 expect(Object.keys(await readOfflineSessionsPersistent())).toHaveLength(40);
 await rememberOfflineSession(detail('last'));window.localStorage=memory() as Storage;
 const {readOfflineSessionPersistent}=await import('../src/client/offline-sessions');
 expect((await readOfflineSessionPersistent('last'))?.items[0].text).toBe('already read');
});
it('never shares history between computer paths and clears only a revoked computers history',async()=>{
 await rememberOfflineSession(detail('same','computer A'));
 window.location.pathname='/computers/22222222-2222-4222-8222-222222222222/';
 expect(await readOfflineSessionsPersistent()).toEqual({});await rememberOfflineSession(detail('same','computer B'));
 await clearOfflineSessions();expect(await readOfflineSessionsPersistent()).toEqual({});
 window.location.pathname=a;expect((await readOfflineSessionsPersistent()).same.items[0].text).toBe('computer A');
});
it('retains readable recent content if IndexedDB is unavailable or denied',async()=>{
 vi.stubGlobal('indexedDB',undefined);await rememberOfflineSession(detail('large','a'.repeat(1000000)));
 const fallback=readOfflineSessions();expect(fallback.large.items[0].text.length).toBeGreaterThan(0);expect(fallback.large.coverage).toBe('partial');
});
it('does not overwrite cached history with an empty cloud directory placeholder',async()=>{
 await rememberOfflineSession(detail('same'));await rememberOfflineSession(offlineSession({id:'same',title:'same'}));
 expect((await readOfflineSessionsPersistent()).same.items[0].text).toBe('already read');
});

it('removes only the deleted chat, rejects late snapshots and persists the deletion across browser instances',async()=>{
 const removed='deleted-chat-'+crypto.randomUUID();await rememberOfflineSession(detail(removed));await rememberOfflineSession(detail('kept-chat'));
 const late=rememberOfflineSession(detail(removed,'late response'));await forgetOfflineSession(removed);await late;
 await rememberOfflineSession(detail(removed,'another late response'));expect(readOfflineSessions()[removed]).toBeUndefined();expect(isOfflineSessionDeleted(removed)).toBe(true);
 expect((await readOfflineSessionsPersistent())['kept-chat']).toBeDefined();
 window.localStorage=memory() as Storage;window.sessionStorage=memory() as Storage;
 const fresh=await readOfflineSessionsPersistent();expect(fresh[removed]).toBeUndefined();expect(fresh['kept-chat']).toBeDefined();
 window.location.pathname='/computers/33333333-3333-4333-8333-333333333333/';await rememberOfflineSession(detail(removed,'other computer'));expect((await readOfflineSessionsPersistent())[removed]).toBeDefined();
});
