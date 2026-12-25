import {IDBFactory,IDBObjectStore} from 'fake-indexeddb';
import {IndexedDbRoutingJournal} from '../src/client/routing-journal';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {apiGet,apiPost,apiNotifications,clearAccess,getDirectController,setAccessMode,setToken} from '../src/client/api';
import {dispatchCloudSessionMessage} from '../src/client/cloud-session';
let serial=0;
beforeEach(()=>{vi.stubGlobal('indexedDB',new IDBFactory());const values=new Map<string,string>();vi.stubGlobal('window',{dispatchEvent:()=>true,location:{origin:`https://routing-${serial++}.invalid`,pathname:'/'},localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}});vi.stubGlobal('navigator',{locks:{request:async(_name:string,run:()=>unknown)=>run()}});});
const thread='10000000-0000-4000-8000-000000000001',id='10000000-0000-4000-8000-000000000002';
afterEach(()=>{getDirectController().setPreference('cloud');clearAccess();setAccessMode('local');vi.restoreAllMocks();vi.unstubAllGlobals();});
it('selected not-ready direct blocks every business request before HTTP',async()=>{
 const fetch=vi.fn(async()=>new Response(JSON.stringify({ok:true}),{status:200}));vi.stubGlobal('fetch',fetch);setAccessMode('public');setToken('synthetic');getDirectController().setPreference('direct');
 await expect(apiGet('/api/apps/codex/sessions')).rejects.toThrow('重试');expect(fetch).not.toHaveBeenCalled();
 await expect(apiGet('/api/apps/zcode/sessions')).rejects.toThrow('重试');expect(fetch).not.toHaveBeenCalled();
});
it('keeps narrowly scoped notification controls on authenticated HTTPS while direct business is selected',async()=>{const fetch=vi.fn(async(_path:string,_init:RequestInit)=>Response.json({scope:'all'}));vi.stubGlobal('fetch',fetch);setAccessMode('public');setToken('synthetic');getDirectController().setPreference('direct');expect(await apiNotifications('status',thread)).toEqual({scope:'all'});expect(fetch.mock.calls[0][0]).toBe('/api/notifications?deviceId='+thread);expect(new Headers(fetch.mock.calls[0][1].headers).get('X-Butler-Token')).toBe('synthetic');await expect(apiNotifications('admin' as any,thread)).rejects.toThrow();expect(fetch).toHaveBeenCalledOnce();await expect(apiGet('/api/apps/codex/sessions')).rejects.toThrow('重试');expect(fetch).toHaveBeenCalledOnce();});
it('cloud queued before switch never goes to host, including original request ID reconciliation',async()=>{
 const submission={threadId:thread,requestId:id,text:'synthetic',revision:0};
 const post=vi.fn(async()=>({requestId:id,threadId:thread,text:'synthetic',status:'waiting',createdAt:1,updatedAt:1,detail:null}));
 await dispatchCloudSessionMessage(submission,post);setAccessMode('public');setToken('synthetic');getDirectController().setPreference('direct');
 const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId:id,text:'synthetic'})).rejects.toThrow('云端');expect(fetch).not.toHaveBeenCalled();
});
it('reconciles an uncertain host write on the explicitly selected cloud transport without a second POST',async()=>{
 setAccessMode('public');
 const tid='20000000-0000-4000-8000-000000000001',rid='20000000-0000-4000-8000-000000000002';setToken('synthetic');
 const fetch=vi.fn().mockRejectedValueOnce(Error('lost')).mockResolvedValueOnce(new Response(JSON.stringify([{threadId:tid,requestId:rid,text:'fixture'}]),{status:200}));vi.stubGlobal('fetch',fetch);
 await expect(apiPost(`/api/apps/codex/sessions/${tid}/messages`,{requestId:rid,text:'fixture'})).rejects.toThrow();
 expect(await apiPost(`/api/apps/codex/sessions/${tid}/messages`,{requestId:rid,text:'fixture'})).toMatchObject({requestId:rid});
 expect(fetch.mock.calls.map(call=>call[1].method)).toEqual(['POST','GET']);expect(fetch.mock.calls[1][0]).toContain(`requestIds=${rid}`);
});
it('retries the original host submission when its first request never reached the host',async()=>{
 setAccessMode('public');
 setToken('synthetic');
 const body={requestId:id,text:'保留原编号重试'},requests:{method:string;body:unknown}[]=[];
 let lost=true;
 vi.stubGlobal('fetch',async(_path:string,init:RequestInit)=>{
  requests.push({method:init.method!,body:init.body?JSON.parse(String(init.body)):null});
  if(init.method==='GET')return Response.json([]);
  if(lost){lost=false;throw Error('connection lost before host storage');}
  return Response.json({id:'saved',threadId:thread,...body,status:'submitting',turnId:null,queueId:null,createdAt:'2026-11-11T00:00:00Z',updatedAt:'2026-11-11T00:00:00Z',error:null});
 });
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,body)).rejects.toThrow();
 expect(await apiPost(`/api/apps/codex/sessions/${thread}/messages`,body)).toMatchObject({...body,status:'submitting'});
 expect(requests).toEqual([{method:'POST',body},{method:'GET',body:null},{method:'POST',body}]);
});
it('does not retry a host submission when receipt lookup itself is unavailable',async()=>{
 setAccessMode('public');
 setToken('synthetic');let writes=0;
 vi.stubGlobal('fetch',async(_path:string,init:RequestInit)=>{if(init.method==='POST')writes++;throw Error('offline');});
 const body={requestId:id,text:'等待恢复连接'};
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,body)).rejects.toThrow();
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,body)).rejects.toThrow();
 expect(writes).toBe(1);
});
it('an uncertain cloud write is reconciled through cloud state after a switch, never posted again',async()=>{
 const threadId='30000000-0000-4000-8000-000000000001',requestId='30000000-0000-4000-8000-000000000002',submission={threadId,requestId,text:'cloud fixture',revision:0};
 const post=vi.fn(async()=>{throw Error('lost cloud receipt');});await expect(dispatchCloudSessionMessage(submission,post)).rejects.toThrow();
 const fetch=vi.fn(async(_path:string)=>new Response(JSON.stringify({messages:[{threadId,requestId,text:'cloud fixture',status:'waiting',createdAt:1,updatedAt:1,detail:null}]})));vi.stubGlobal('fetch',fetch);setAccessMode('public');setToken('fixture');getDirectController().setPreference('direct');
 await expect(dispatchCloudSessionMessage(submission,post)).rejects.toThrow('云端');expect(post).toHaveBeenCalledOnce();expect(fetch).not.toHaveBeenCalled();
});
it('records cloud queue ownership discovered from a snapshot before a direct retry',async()=>{
 const tid='40000000-0000-4000-8000-000000000001',rid='40000000-0000-4000-8000-000000000002';
 const {rememberCloudMessageOwners}=await import('../src/client/cloud-session');await rememberCloudMessageOwners([{threadId:tid,requestId:rid,text:'synthetic only',status:'waiting',createdAt:1,updatedAt:1,detail:null}]);
 setAccessMode('public');setToken('fixture');getDirectController().setPreference('direct');const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 await expect(apiPost(`/api/apps/codex/sessions/${tid}/messages`,{requestId:rid,text:'synthetic only'})).rejects.toThrow('云端');expect(fetch).not.toHaveBeenCalled();
});
it('authorization reset cannot turn a selected direct session read into HTTP, while initial bootstrap stays HTTP',async()=>{
 setAccessMode('public');getDirectController().setPreference('direct');clearAccess();const fetch=vi.fn(async()=>new Response(JSON.stringify({csrfToken:'fixture'})));vi.stubGlobal('fetch',fetch);
 await expect(apiGet('/api/apps/codex/sessions')).rejects.toThrow('重试');expect(fetch).not.toHaveBeenCalled();expect(await apiGet('/api/bootstrap')).toEqual({csrfToken:'fixture'});expect(fetch).toHaveBeenCalledOnce();
});
it('identifies direct transport failures separately from Mac HTTP reachability',async()=>{
 setAccessMode('public');setToken('fixture');getDirectController().setPreference('direct');await expect(apiGet('/api/apps/codex/sessions')).rejects.toMatchObject({scope:'direct'});
});

it.each(['get','set','quota','missing','read'] as const)('blocks both cloud and host new sends on %s admission failure without phantom ownership',async failure=>{
 const {getMessageRoutes}=await import('../src/client/message-route');const original=window.localStorage,originalDB=indexedDB;
 if(failure==='missing')vi.stubGlobal('indexedDB',undefined);
 else if(failure==='get')(window as any).localStorage={getItem:()=>{throw Error('legacy read denied');}};
 else if(failure==='read')vi.spyOn(IDBObjectStore.prototype,'get').mockImplementation(()=>{throw new DOMException('denied','SecurityError');});
 else vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(()=>{throw new DOMException('denied',failure==='quota'?'QuotaExceededError':'SecurityError');});
 const requestId='60000000-0000-4000-8000-000000000001',post=vi.fn(),fetch=vi.fn();vi.stubGlobal('fetch',fetch);setToken('fixture');
 await expect(dispatchCloudSessionMessage({threadId:thread,requestId,text:'fixture',revision:0},post)).rejects.toThrow('存储');
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId,text:'fixture'})).rejects.toThrow('存储');
 expect(post).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();expect(getMessageRoutes().owner(thread,requestId)).toBeUndefined();
 setAccessMode('public');const direct=getDirectController();direct.setPreference('direct');direct.snapshot={...direct.snapshot,state:'ready'};const native=vi.spyOn(direct,'request').mockResolvedValue({status:202,body:{}});
 await expect(apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId,text:'fixture'})).rejects.toThrow('存储');expect(native).not.toHaveBeenCalled();direct.setPreference('cloud');
 (window as any).localStorage=original;vi.stubGlobal('indexedDB',originalDB);vi.restoreAllMocks();vi.stubGlobal('navigator',{locks:{request:async(_name:string,run:()=>unknown)=>run()}});
 const receipt={requestId,threadId:thread,text:'fixture',status:'waiting',createdAt:1,updatedAt:1,detail:null};post.mockResolvedValueOnce(receipt);expect(await dispatchCloudSessionMessage({threadId:thread,requestId,text:'fixture',revision:0},post)).toMatchObject({requestId});expect(post).toHaveBeenCalledOnce();
});
it.each(['host','cloud'] as const)('does not dispatch %s after access reset while waiting for atomic admission',async owner=>{
 let enter!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>enter=r),gate=new Promise<void>(r=>release=r);
 const transact=IndexedDbRoutingJournal.prototype.transact;vi.spyOn(IndexedDbRoutingJournal.prototype,'transact').mockImplementation(async function(this:IndexedDbRoutingJournal,key:string,change:any){enter();await gate;return transact.call(this,key,change);});setToken('fixture');
 const post=vi.fn(),fetch=vi.fn();vi.stubGlobal('fetch',fetch);const requestId='70000000-0000-4000-8000-000000000001';
 const sending=owner==='host'?apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId,text:'fixture'}):dispatchCloudSessionMessage({threadId:thread,requestId,text:'fixture',revision:0},post);
 const failure=expect(sending).rejects.toThrow('失效');await waiting;clearAccess();setToken('new pairing fixture');release();await failure;expect(fetch).not.toHaveBeenCalled();expect(post).not.toHaveBeenCalled();
});
it.each(['abort','scope'] as const)('does not dispatch a host write after %s changes during admission',async change=>{
 let enter!:()=>void,release!:()=>void;const waiting=new Promise<void>(r=>enter=r),gate=new Promise<void>(r=>release=r),controller=new AbortController();
 const transact=IndexedDbRoutingJournal.prototype.transact;vi.spyOn(IndexedDbRoutingJournal.prototype,'transact').mockImplementation(async function(this:IndexedDbRoutingJournal,key:string,change:any){enter();await gate;return transact.call(this,key,change);});setToken('fixture');const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
 const sending=apiPost(`/api/apps/codex/sessions/${thread}/messages`,{requestId:'80000000-0000-4000-8000-000000000001',text:'fixture'},undefined,controller.signal);const failure=expect(sending).rejects.toThrow();await waiting;
 if(change==='abort')controller.abort();else (window as any).location.pathname='/computers/90000000-0000-4000-8000-000000000001/';release();await failure;expect(fetch).not.toHaveBeenCalled();
});
it('blocks global Butler bootstrap and chat when the selected direct connection is unavailable',async()=>{
 const {apiServiceBootstrap}=await import('../src/client/api');setAccessMode('public');setToken('fixture');getDirectController().setPreference('direct');
 const fetch=vi.fn(async(path:string)=>new Response(JSON.stringify(path==='/api/chat'?{accepted:true}:{csrfToken:'fixture',messages:[{id:'synthetic-message'}],tasks:[{id:'synthetic-task'}]})));vi.stubGlobal('fetch',fetch);
 await expect(apiPost('/api/chat',{text:'synthetic Butler only'})).rejects.toThrow();await expect(apiServiceBootstrap()).rejects.toMatchObject({scope:'direct'});
 await expect(apiGet('/api/apps/codex/sessions')).rejects.toMatchObject({scope:'direct'});expect(fetch).not.toHaveBeenCalled();
});
it('preserves the explicit oversized write diagnostic and uncertain original delivery semantics',async()=>{
 const {codexSendFailure}=await import('../src/client/codex-sync'),{ApiResponseError}=await import('../src/client/api');const message='发送回执超过直连 8 MiB 上限，发送结果待核对，请手动切换云端核对，勿重复发送。';expect(codexSendFailure(new ApiResponseError(message,502,'DIRECT_RESPONSE_TOO_LARGE'))).toEqual({uncertain:true,message});
});
