import {beforeEach,it,expect,vi} from 'vitest';
import {createChromeSession} from '../src/client/chrome-browser/session';
import {RESIDENT_TABS} from '../src/client/chrome-browser/resident-tabs';
import {documentReadCache} from '../src/client/document-read-cache';
beforeEach(()=>documentReadCache.clear());
function fixture(ids=['a','b'],textSize=0){
 let tabs=ids.map(id=>({tabId:id,documentId:id+'-doc',leaseId:id+'-lease',title:id,url:'https://fixture.test/'+id,loading:false,view:{mode:'local' as const,viewId:id+'-view',documentId:id+'-doc',leaseId:id+'-lease',lastSeq:0}})),held=false,denied=false,release=()=>{},snapshots=0,writes=0;
 const session=createChromeSession({get:async()=>{if(held)await new Promise<void>(r=>release=r);if(denied)throw Object.assign(Error('revoked'),{status:403});return {available:true,renderProtocol:1,tabs} as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){snapshots++;const text=JSON.stringify({documentId:body.documentId,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:body.documentId+'x'.repeat(textSize)}]}]}),chunk=128*1024,index=body.cursor??0,pageCount=Math.ceil(text.length/chunk);return {snapshotId:'snapshot',documentId:body.documentId,revision:0,pageCount,data:btoa(text.slice(index*chunk,(index+1)*chunk)),...(index+1<pageCount?{cursor:index+1}:{})} as any;}
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));
  if(path.endsWith('/command')){writes++;return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}throw Error(path);
 }});
 return {session,hold(){held=true;},deny(){denied=true;},release(){held=false;release();},replace(){tabs=tabs.map(t=>t.tabId==='a'?{...t,documentId:'new-doc',view:{...t.view,documentId:'new-doc'}}:t);},get snapshots(){return snapshots;},get writes(){return writes;}};
}
it('shows a resident tab immediately while its status check is delayed, without rebuilding its snapshot',async()=>{
 const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');const original=s.getSnapshot().snapshot;await s.selectTab('b');f.hold();const pending=s.selectTab('a');await Promise.resolve();expect(s.getSnapshot().selected).toBe('a');expect(s.getSnapshot().snapshot).toBe(original);expect(s.getSnapshot().busy).toBe(true);expect(s.dispatch({kind:'click',nodeId:2})).toBeUndefined();expect(f.writes).toBe(0);f.release();await pending;expect(s.getSnapshot().snapshot).toBe(original);expect(f.snapshots).toBe(2);expect(s.getSnapshot().status).toBe('ready');}finally{f.release();s.dispose();}
});
it('replaces an immediately shown old tab only when the Mac reports a new document',async()=>{
 const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');await s.selectTab('b');f.hold();const pending=s.selectTab('a');await Promise.resolve();expect(s.getSnapshot().snapshot?.documentId).toBe('a-doc');f.replace();f.release();await pending;expect(s.getSnapshot().snapshot?.documentId).toBe('new-doc');expect(f.snapshots).toBe(3);expect(s.getSnapshot().status).toBe('ready');}finally{f.release();s.dispose();}
});
it('evicts the oldest resident page and keeps the recent pages when the resident budget is exceeded',async()=>{
 const f=fixture(['a','b','c','d']),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');await s.selectTab('b');await s.selectTab('c');await s.selectTab('d');f.hold();const oldest=s.selectTab('a');await Promise.resolve();expect(s.getSnapshot().snapshot).toBeNull();f.release();await oldest;f.hold();const recent=s.selectTab('d');await Promise.resolve();expect(s.getSnapshot().snapshot?.documentId).toBe('d-doc');f.release();await recent;}finally{f.release();s.dispose();}
});
it('drops the immediate resident preview after authorization is explicitly denied',async()=>{
 const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');await s.selectTab('b');f.hold();const pending=s.selectTab('a');void pending.catch(()=>{});expect(s.getSnapshot().snapshot?.documentId).toBe('a-doc');f.deny();f.release();await expect(pending).rejects.toMatchObject({status:403});expect(s.getSnapshot().snapshot).toBeNull();expect(s.getSnapshot().busy).toBe(false);expect(f.writes).toBe(0);}finally{f.release();s.dispose();}
});
it('expires long-idle resident pages while preserving the disk replica fallback',async()=>{
 vi.useFakeTimers({toFake:['Date']});const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');await s.selectTab('b');vi.setSystemTime(Date.now()+11*60*1000);f.hold();const pending=s.selectTab('a');await Promise.resolve();expect(s.getSnapshot().snapshot).toBeNull();f.release();await pending;expect(s.getSnapshot().snapshot?.documentId).toBe('a-doc');expect(s.getSnapshot().status).toBe('ready');}finally{f.release();s.dispose();vi.useRealTimers();}
});

it('shares the mounted views and immediate replicas in one three-page resident set',async()=>{
 const f=fixture(['a','b','c','d']),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');for(const id of ['b','c','d'])await s.selectTab(id);expect(s.getSnapshot().residentViews.map(v=>v.tabId).sort()).toEqual(['b','c','d']);expect(s.getSnapshot().residentViews.find(v=>v.tabId==='d')?.snapshot).toBe(s.getSnapshot().snapshot);}finally{s.dispose();}
});
it('evicts inactive mounted models under the same byte budget as immediate replicas',async()=>{
 const f=fixture(['a','b','c'],Math.floor(RESIDENT_TABS.bytes/4)),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');await s.selectTab('b');expect(s.getSnapshot().residentViews.map(v=>v.tabId)).toEqual(['b']);}finally{s.dispose();}
});
it('releases inactive mounted pages on a timer even when the browser receives no updates',async()=>{
 const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');vi.useFakeTimers();await s.selectTab('b');await vi.advanceTimersByTimeAsync(RESIDENT_TABS.idleMs+1);expect(s.getSnapshot().residentViews.map(v=>v.tabId)).toEqual(['b']);s.setVisible(false);await vi.advanceTimersByTimeAsync(RESIDENT_TABS.idleMs+1);expect(s.getSnapshot().residentViews).toEqual([]);expect(s.getSnapshot().snapshot).toBeNull();}finally{s.dispose();vi.useRealTimers();}
});
it('keeps an unsynced local draft while hidden, then releases its view after the draft is resolved',async()=>{
 const f=fixture(),s=f.session;try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');vi.useFakeTimers();s.setLocalDrafts(1);s.setVisible(false);await vi.advanceTimersByTimeAsync(RESIDENT_TABS.idleMs+1);expect(s.getSnapshot().residentViews).toHaveLength(1);expect(s.getSnapshot().snapshot).not.toBeNull();s.setLocalDrafts(0);await vi.advanceTimersByTimeAsync(1);expect(s.getSnapshot().residentViews).toEqual([]);expect(s.getSnapshot().snapshot).toBeNull();}finally{s.dispose();vi.useRealTimers();}
});

it('continues delivering live patches after the optional replica history fills up',async()=>{
 const current={tabId:'live',documentId:'live-doc',leaseId:'live-lease',title:'live',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'live-view',documentId:'live-doc',leaseId:'live-lease',lastSeq:0}};let deliver:((revision:number)=>void)|undefined;
 const s=createChromeSession({get:async()=>({available:true,renderProtocol:1,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot'))return {snapshotId:'live',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:'initial'}]}]}))} as any;
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>{deliver=revision=>resolve({documentId:current.documentId,fromRevision:body.afterRevision,toRevision:revision,changes:[{documentId:current.documentId,revision,appliedLeaseId:current.leaseId,appliedSeq:0,ops:[{kind:'text',id:2,text:'x'.repeat(100000)}]}]});signal.addEventListener('abort',()=>resolve(undefined),{once:true});});throw Error(path);
 }});try{s.setVisible(true);await expect.poll(()=>s.getSnapshot().status).toBe('ready');for(let revision=1;revision<=30;revision++){deliver!(revision);await expect.poll(()=>s.getSnapshot().deltas.at(-1)?.revision).toBe(revision);expect(s.getSnapshot().residentViews[0].deltas.at(-1)?.revision).toBe(revision);s.rendered(current.documentId,revision);}}finally{s.dispose();}
});
