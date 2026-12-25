import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createChromeSession} from '../src/client/chrome-browser/session';
import {documentReadCache} from '../src/client/document-read-cache';
import {browserAssetDigest} from '../src/client/chrome-browser/asset-cache';
import type {ChromeTabView,ChromeSnapshot} from '../src/shared/chrome-browser';
import type {BrowserStreamData,BrowserStreamPayload} from '../src/shared/browser-stream';
const cleanup:Array<()=>void>=[];beforeEach(()=>documentReadCache.clear());afterEach(()=>cleanup.splice(0).forEach(f=>f()));
const tab=():ChromeTabView=>{const documentId=randomUUID(),leaseId=randomUUID();return {tabId:randomUUID(),documentId,leaseId,url:'https://fixture.test/',title:'page',loading:false,view:{mode:'local',viewId:randomUUID(),documentId,leaseId,lastSeq:0}};};
const snapshot=(t:ChromeTabView):ChromeSnapshot=>({documentId:t.documentId,url:t.url,title:t.title,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',text:t.title}]}]});
function fixture(tabs=[tab()],websiteApp=false){
 const streams:Array<{scope:any;resume:any;signal:AbortSignal;drop:()=>void;send:(payload:BrowserStreamPayload,current?:ChromeTabView)=>void}>=[],get=vi.fn(async()=>({available:true,source:'standalone-chromium',streamProtocol:1,networkProtocol:1,localScroll:true,tabs})),post=vi.fn(async(path:string,body:any)=>{if(path.endsWith('/command'))return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'};throw Error('Unexpected polling '+path);});
 const stream=vi.fn((scope:any,_resume:any,handlers:any,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{let seq=0;streams.push({scope,resume:_resume,signal,drop:()=>reject({status:502}),send:(payload,current=tabs.find(t=>t.tabId===scope.tabId)!)=>handlers.onData({type:'browser.data',scope:{...scope,documentId:current.documentId},seq:++seq,subscriptionId:randomUUID(),payload} satisfies BrowserStreamData)});signal.addEventListener('abort',()=>resolve(),{once:true});}));
 const session=createChromeSession({get:get as any,post:post as any,stream,websiteApp});cleanup.push(()=>session.dispose());session.setVisible(true);return {session,tabs,streams,get,post};
}
test('a pending website click permits only display validation against the latest leased tree',async()=>{
 const t=tab(),f=fixture([t],true);
 await expect.poll(()=>f.streams.length).toBe(1);
 const s=f.streams[0];
 s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 f.session.dispatch({kind:'click',nodeId:2});
 s.send({kind:'delta',version:1,changes:[{documentId:t.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'changed identity'}]}]});
 expect(f.session.getSnapshot().status).toBe('syncing');
 expect(()=>f.session.readDocument()).toThrow();
 expect(f.session.readDocument({renderOnly:true}).nodes[0].children?.[0].text).toBe('changed identity');
 s.send({kind:'state',tabs:[{...t,leaseId:undefined}]});
 expect(()=>f.session.readDocument({renderOnly:true})).toThrow();
});
test('production session consumes a continuous stream without snapshot, update or network RPCs',async()=>{
 const f=fixture();await expect.poll(()=>f.streams.length).toBe(1);const t=f.tabs[0],s=f.streams[0];s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});expect(f.session.getSnapshot()).toMatchObject({status:'ready',sourceLabel:'云舱浏览器'});
 const pages:any[]=[];f.session.streamNetwork(p=>pages.push(p));s.send({kind:'preview',cursor:1,event:{kind:'html',tokens:[{kind:'text',text:'first prefix'}]}} as any);expect(pages).toHaveLength(1);
 s.send({kind:'delta',version:1,changes:[{documentId:t.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'changed'}]}]});expect(f.session.getSnapshot().deltas[0]?.revision).toBe(1);expect(f.post).not.toHaveBeenCalled();
});
test('only an explicit mail list scroll crosses a local-scroll session and keeps the current lease',async()=>{
 const t={...tab(),url:'https://wx.mail.qq.com/'},f=fixture([t]);
 await expect.poll(()=>f.streams.length).toBe(1);
 f.streams[0].send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 const scroll={kind:'scroll',nodeId:2,top:160,left:0} as const;
 expect(f.session.dispatch(scroll)).toBeUndefined();
 expect(f.session.dispatch({kind:'viewport',width:600,height:480})).toBeUndefined();
 const action={...scroll,mailList:true} as const;
 expect(f.session.dispatch(action)).toEqual({leaseId:t.leaseId,seq:1});
 await f.session.settle();
 expect(f.post).toHaveBeenCalledTimes(1);
 expect(f.post.mock.calls[0][1]).toMatchObject({action,tabId:t.tabId,documentId:t.documentId,leaseId:t.leaseId,seq:1});
});
test('navigation keeps the connection and fences old writes; new document accepts input immediately',async()=>{
 const f=fixture();await expect.poll(()=>f.streams.length).toBe(1);const t=f.tabs[0],s=f.streams[0];s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 let release:(v:any)=>void=()=>{};f.post.mockImplementationOnce((_p,b)=>new Promise(r=>release=()=>r({requestId:b.requestId,leaseId:b.leaseId,seq:b.seq,phase:'dispatched'})) as any);f.session.dispatch({kind:'click',nodeId:2});await expect.poll(()=>f.post.mock.calls.length).toBe(1);
 const next={...t,documentId:randomUUID(),url:'https://fixture.test/next',view:{...t.view!,documentId:randomUUID(),lastSeq:1}};next.view.documentId=next.documentId;f.tabs[0]=next;s.send({kind:'navigation',tabs:[next]},next);s.send({kind:'snapshot',version:1,snapshot:snapshot(next)},next);
 expect(f.session.getSnapshot()).toMatchObject({snapshot:{documentId:next.documentId},pending:0,busy:false});expect(s.signal.aborted).toBe(false);f.session.dispatch({kind:'edit',nodeId:2,value:'new draft'});await expect.poll(()=>f.post.mock.calls.length).toBe(2);release(undefined);await f.session.settle();expect(f.streams).toHaveLength(1);expect(f.get).toHaveBeenCalledTimes(1);expect(f.post.mock.calls[1][1]).toMatchObject({documentId:next.documentId,action:{value:'new draft'}});
});
test('switching retained tabs restores immediately and stale stream callbacks cannot change selection',async()=>{
 const f=fixture([tab(),tab()]);await expect.poll(()=>f.streams.length).toBe(1);const a=f.tabs[0],b=f.tabs[1];f.streams[0].send({kind:'snapshot',version:1,snapshot:snapshot(a)});await f.session.selectTab(b.tabId);f.streams[1].send({kind:'snapshot',version:1,snapshot:snapshot(b)});
 const switching=f.session.selectTab(a.tabId);expect(f.session.getSnapshot().snapshot?.documentId).toBe(a.documentId);f.streams[1].send({kind:'snapshot',version:9,snapshot:snapshot(b)});expect(f.session.getSnapshot().selected).toBe(a.tabId);await switching;expect(f.post).not.toHaveBeenCalled();
});
test('a PDF document assembles bounded verified bytes from the same stream',async()=>{
 const f=fixture();await expect.poll(()=>f.streams.length).toBe(1);const t=f.tabs[0],bytes=new TextEncoder().encode('%PDF-1.7\nfixture'),asset={kind:'pdf' as const,id:randomUUID(),url:t.url,mime:'application/pdf' as const,size:bytes.length,sha256:browserAssetDigest(bytes)};f.streams[0].send({kind:'snapshot',version:1,snapshot:{...snapshot(t),asset}});const {kind,...ref}=asset;f.streams[0].send({kind:'preview',cursor:1,event:{...ref,kind:'resource',offset:0,data:btoa(String.fromCharCode(...bytes))}});expect(f.session.getSnapshot().pdf?.blob?.size).toBe(bytes.length);expect(f.post).not.toHaveBeenCalled();
});

test.each(['visibility','transport','tabs'] as const)('retains document version when resuming via %s',async mode=>{
 const f=fixture([tab(),tab()]);await expect.poll(()=>f.streams.length).toBe(1);const t=f.tabs[0];f.streams[0].send({kind:'snapshot',version:7,snapshot:{...snapshot(t),revision:3}});
 if(mode==='visibility'){f.session.setVisible(false);f.session.setVisible(true);}else if(mode==='transport')f.session.transportChanged();else{await f.session.selectTab(f.tabs[1].tabId);f.streams[1].send({kind:'snapshot',version:2,snapshot:snapshot(f.tabs[1])});await f.session.selectTab(t.tabId);}
 await expect.poll(()=>f.streams.length).toBe(mode==='tabs'?3:2);expect(f.streams.at(-1)?.resume).toMatchObject({afterRevision:3,version:7});
});

test('an order reader can use the leased document snapshot on a streaming host',async()=>{
 const current=tab(),body=snapshot(current),stream=vi.fn();
 const get=vi.fn(async()=>({available:true,streamProtocol:1,localScroll:true,sourceViewProtocol:1,tabs:[current]}));
 const post=vi.fn(async(path:string,request:Record<string,unknown>,_timeout:number,signal:AbortSignal)=>{
  if(path.endsWith('/snapshot')){
   expect(request).toMatchObject({tabId:current.tabId,leaseId:current.leaseId,documentId:current.documentId});
   return {snapshotId:'sample',documentId:current.documentId,revision:0,data:Buffer.from(JSON.stringify(body)).toString('base64')};
  }
  if(path.endsWith('/updates'))return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));
  throw Error('Unexpected path '+path);
 });
 const session=createChromeSession({preferDocumentSnapshots:true,startOnHomepage:true,get:get as never,post:post as never,stream});
 try{
  session.setVisible(true);await expect.poll(()=>session.getSnapshot().tabs.length).toBe(1);
  await session.selectTab(current.tabId);
  expect(session.readDocument().nodes).toEqual(body.nodes);
  expect(stream).not.toHaveBeenCalled();
 }finally{session.dispose();}
});

test('a verified website can reattach without losing its stylesheet or acknowledged changes',async()=>{
 const t=tab(),f=fixture([t],true);
 await expect.poll(()=>f.streams.length).toBe(1);
 const s=f.streams[0];
 s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 const preview={kind:'inline-styles' as const,styles:[{id:'theme',text:'body{color:blue}',url:t.url}]};
 s.send({kind:'preview',cursor:1,event:preview});
 const first=vi.fn(),stop=f.session.streamNetwork(first);
 expect(first).toHaveBeenCalledOnce();
 s.send({kind:'delta',version:1,changes:[{documentId:t.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'verified inbox'}]}]});
 f.session.rendered(t.documentId,1);
 stop();
 const mounted=vi.fn();f.session.streamNetwork(mounted);
 expect(mounted).toHaveBeenCalledWith(expect.objectContaining({documentId:t.documentId,events:[preview]}));
 expect(f.session.getSnapshot().residentViews[0].deltas.at(-1)?.revision).toBe(1);
 const resumed=vi.fn();f.session.streamNetwork(resumed,1);
 expect(resumed).not.toHaveBeenCalled();
 const next={...t,documentId:randomUUID()};f.tabs[0]=next;
 s.send({kind:'navigation',tabs:[next]},next);
 s.send({kind:'snapshot',version:1,snapshot:snapshot(next)},next);
 const fresh=vi.fn();f.session.streamNetwork(fresh);
 expect(fresh).not.toHaveBeenCalled();
 expect(f.session.getSnapshot().residentViews.at(-1)?.deltas).toEqual([]);
 expect(f.post).not.toHaveBeenCalled();
});

test('a website replay over budget keeps streaming and reattaches only to its current host lease',async()=>{
 const t=tab(),f=fixture([t],true);
 await expect.poll(()=>f.streams.length).toBe(1);
 const s=f.streams[0];
 s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 const live=vi.fn(),stop=f.session.streamNetwork(live);
 const event={kind:'inline-styles' as const,styles:[{id:'theme',text:' '.repeat(100000),url:t.url}]};
 for(let cursor=1;cursor<=86;cursor++)s.send({kind:'preview',cursor,event});
 expect(live).toHaveBeenCalledTimes(86);
 expect(f.post).not.toHaveBeenCalled();
 stop();
 const replay=vi.fn();
 f.post.mockImplementationOnce(()=>new Promise(()=>{}));
 const detach=f.session.streamNetwork(replay,86);
 expect(replay).not.toHaveBeenCalled();
 expect(f.post).toHaveBeenCalledWith('/api/browser/chrome/network',expect.objectContaining({
  tabId:t.tabId,documentId:t.documentId,leaseId:t.leaseId,cursor:0,
 }),expect.any(Number),expect.any(AbortSignal));
 detach();
});

test('a reconnected website requests an authoritative tree even for an idle inbox',async()=>{
 const t=tab(),f=fixture([t],true);
 await expect.poll(()=>f.streams.length).toBe(1);
 f.streams[0].send({kind:'snapshot',version:5,snapshot:{...snapshot(t),revision:7}});
 f.streams[0].drop();
 await expect.poll(()=>f.streams.length).toBe(2);
 expect(f.streams[1].resume).toMatchObject({afterRevision:0,version:undefined});
 f.streams[1].send({kind:'snapshot',version:5,snapshot:{...snapshot(t),revision:7}});
 expect(f.session.readDocument().revision).toBe(7);
 expect(f.post).not.toHaveBeenCalled();
});

test('long-running website remains verifiable after acknowledged changes exceed history budget',async()=>{
 const t=tab(),f=fixture([t],true);
 await expect.poll(()=>f.streams.length).toBe(1);
 const s=f.streams[0];
 s.send({kind:'snapshot',version:1,snapshot:snapshot(t)});
 for(let revision=1;revision<=24;revision++){
  s.send({kind:'delta',version:1,changes:[{documentId:t.documentId,revision,appliedLeaseId:null,appliedSeq:0,
   ops:[{kind:'text',id:2,text:revision===24?'latest':'x'.repeat(100000)}]}]});
  f.session.rendered(t.documentId,revision);
 }
 const doc=f.session.readDocument();
 expect(doc.revision).toBe(24);
 expect(doc.nodes[0].children?.[0].text).toBe('latest');
 expect(f.post).not.toHaveBeenCalled();
});
