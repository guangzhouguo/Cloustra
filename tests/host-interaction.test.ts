import {expect,test,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {chromeOwnerKey} from '../src/server/browser/chrome/source';
import {HostInteractionBackend} from '../src/server/browser/host-interaction';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';
const local={kind:'local'} as const;
const air={kind:'paired',computerId:'host',sessionId:'air',origin:'https://host.test'} as const;
const phone={...air,sessionId:'phone'};

test('backend recovery republishes only explicitly shared rooms without inheriting an old controller',async()=>{
 const f=await dailyChromeFixture(),engine=new DailyChromeBrowserService(new DailyChromeHost(f.bridge)),original=new HostInteractionBackend(new LocalBrowserBackend(engine),(owner,input,guard)=>engine.transferControl(owner,input,guard));let recovered:HostInteractionBackend|undefined;
 try{await original.open(local,{requestId:randomUUID(),url:'https://private.test/'});const shared=await original.interactionOpen(local,{requestId:randomUUID(),url:'https://fixture.test/'});await original.takeover(local,{tabId:shared.tabId,requestId:randomUUID()});
  recovered=new HostInteractionBackend(new LocalBrowserBackend(engine),(owner,input,guard)=>engine.transferControl(owner,input,guard),()=>engine.interactionOwners());await recovered.restore();const tabs=recovered.list(phone).tabs;expect(tabs.map(tab=>tab.tabId)).toEqual([shared.tabId]);expect(tabs[0].leaseId).toBeUndefined();expect(tabs[0].interaction?.controlled).toBe(false);expect((await recovered.takeover(phone,{tabId:shared.tabId,requestId:randomUUID()})).leaseId).toBeTruthy();
 }finally{await(recovered??original).close();await f.close();}
});
async function fixture(){const f=await dailyChromeFixture(),engine=new DailyChromeBrowserService(new DailyChromeHost(f.bridge)),service=new HostInteractionBackend(new LocalBrowserBackend(engine),(owner,input,guard)=>engine.transferControl(owner,input,guard));return {f,engine,service,close:async()=>{await service.close();await f.close();}};}

test('closing a portal before its delayed open reaches the host cannot create an orphan',async()=>{
 const {service,close}=await fixture();try{
  const windowId=randomUUID();await service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});
  await expect(service.interactionOpen(air,{windowId,requestId:randomUUID()})).rejects.toMatchObject({status:410});
  expect(service.list(air).tabs).toHaveLength(0);
 }finally{await close();}
});

test('closing an opening portal frees its source and repeated close does not recreate it',async()=>{
 const {service,engine,f,close}=await fixture();let resume=()=>{};const gate=new Promise<void>(r=>resume=r);const open=engine.open.bind(engine);let entered=false;
 vi.spyOn(engine,'open').mockImplementation(async(...args)=>{entered=true;await gate;return open(...args);});
 try{
  const windowId=randomUUID(),opening=service.interactionOpen(air,{windowId,requestId:randomUUID()});const failed=expect(opening).rejects.toMatchObject({status:410});
  await expect.poll(()=>entered).toBe(true);const closing=service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});resume();await closing;await failed;
  expect(service.list(air).tabs).toHaveLength(0);expect(f.tabs.size).toBe(1);
  await service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});expect(f.tabs.size).toBe(1);
 }finally{resume();vi.restoreAllMocks();await close();}
});

test('a portal lifetime survives backend recovery and is scoped to its paired owner',async()=>{
 const {service,engine,f,close}=await fixture();try{
  const windowId=randomUUID(),tab=await service.interactionOpen(air,{windowId,requestId:randomUUID()});
  const recovered=new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g),()=>engine.interactionOwners());
  expect((await recovered.interactionOpen(air,{windowId,requestId:randomUUID()})).tabId).toBe(tab.tabId);
  await recovered.interactionCloseWindow(phone,{windowId,requestId:randomUUID()});expect(recovered.list(air).tabs.map(t=>t.tabId)).toEqual([tab.tabId]);
  await recovered.interactionCloseWindow(air,{windowId,requestId:randomUUID()});expect(recovered.list(air).tabs).toHaveLength(0);expect(f.tabs.size).toBe(1);
 }finally{await close();}
});

test('closing the original portal preserves a page explicitly handed to another controller',async()=>{
 const {service,close}=await fixture();try{
  const windowId=randomUUID(),tab=await service.interactionOpen(air,{windowId,requestId:randomUUID()});await service.takeover(phone,{tabId:tab.tabId,requestId:randomUUID()});
  await service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});expect(service.list(phone).tabs[0].interaction?.isController).toBe(true);
 }finally{await close();}
});

test('only explicitly published host pages appear on another device, including inside its incremental stream',async()=>{
 const {engine,service,close}=await fixture();try{
  const secret=await service.open(local,{requestId:randomUUID(),url:'https://private.test/'});
  const input={requestId:randomUUID(),url:'https://github.com/login'},published=await service.interactionOpen(local,input);
  expect(await service.interactionOpen(local,input)).toEqual(published);
  expect(service.list(air).tabs.map(t=>t.tabId)).toEqual([published.tabId]);
  expect(service.list(air).tabs[0].leaseId).toBeUndefined();
  const tab=await service.takeover(air,{tabId:published.tabId,requestId:randomUUID()}),scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!};
  const stream=service.stream(air,scope,()=>{});
  expect(stream.read(0,0).tabs.map(t=>t.tabId)).toEqual([published.tabId]);
  expect(()=>service.stream(air,{...scope,tabId:secret.tabId},()=>{})).toThrow();
  expect(engine.list(local).tabs).toHaveLength(1);
  expect(service.list(local).tabs).toHaveLength(2);
  await expect(service.interactionOpen(local,{...input,url:'https://different.test/'})).rejects.toMatchObject({status:409});
 }finally{await close();}
});

test('exclusive claim, return and host reclaim rotate leases and invalidate old stream readers and commands',async()=>{
 const {service,close}=await fixture();try{
  const published=await service.interactionOpen(local,{requestId:randomUUID(),url:'https://github.com/login'}),claim={tabId:published.tabId,requestId:randomUUID()};
  const tab=await service.takeover(air,claim),scope={tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!},reader=service.stream(air,scope,()=>{});
  await expect(service.takeover(phone,{tabId:tab.tabId,requestId:randomUUID()})).rejects.toMatchObject({status:409});
  await expect(service.interactionRelease(phone,{tabId:tab.tabId,requestId:randomUUID(),force:true})).rejects.toMatchObject({status:403});
  const release={tabId:tab.tabId,requestId:randomUUID()};await service.interactionRelease(air,release);
  expect(()=>reader.read(0,0)).toThrow();
  const next=await service.takeover(phone,{tabId:tab.tabId,requestId:randomUUID()});expect(next.leaseId).not.toBe(tab.leaseId);
  await service.interactionRelease(air,release); // An old retry must not release the new controller.
  expect(service.list(phone).tabs[0].leaseId).toBe(next.leaseId);
  expect((await service.takeover(air,claim)).leaseId).toBe(tab.leaseId); // Receipt is not a new claim.
  await expect(service.command(air,{...scope,requestId:randomUUID(),seq:1,action:{kind:'navigate',url:'https://wrong.test/'}})).rejects.toMatchObject({status:403});
  await service.interactionRelease(local,{tabId:tab.tabId,requestId:randomUUID(),force:true});
  expect(service.list(phone).tabs[0].leaseId).toBeUndefined();
 }finally{await close();}
});

test('revocation is checked by retained readers and raster modes remain unavailable',async()=>{
 const {service,close}=await fixture();try{
  const p=await service.interactionOpen(local,{requestId:randomUUID()}),tab=await service.takeover(air,{tabId:p.tabId,requestId:randomUUID()});
  let authorized=true;const guard=()=>{if(!authorized)throw Object.assign(Error('revoked'),{status:403});};
  const reader=service.stream(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!},guard);authorized=false;
  expect(()=>reader.read(0,0)).toThrow('revoked');
  expect(service.list(air).renderProtocol).toBe(0);
  await expect(service.renderMode(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!,viewId:tab.view!.viewId,requestId:randomUUID(),mode:'full',width:800,height:600})).rejects.toMatchObject({status:410});
 }finally{await close();}
});

test('simultaneous devices receive exactly one control grant',async()=>{
 const {service,close}=await fixture();try{
  const page=await service.interactionOpen(local,{requestId:randomUUID()});
  const results=await Promise.allSettled([service.takeover(air,{tabId:page.tabId,requestId:randomUUID()}),service.takeover(phone,{tabId:page.tabId,requestId:randomUUID()})]);
  expect(results.filter(value=>value.status==='fulfilled')).toHaveLength(1);
  expect(results.filter(value=>value.status==='rejected')).toHaveLength(1);
 }finally{await close();}
});

test('ordinary multi-tab use admits fifty sources, then reuses released slots without touching existing pages',async()=>{
 const {service,f,close}=await fixture();try{
  const windows:string[]=[];for(let n=0;n<50;n++){const windowId=randomUUID();windows.push(windowId);await service.interactionOpen(air,{windowId,requestId:randomUUID()});}
  expect(service.list(air).tabs).toHaveLength(50);
  await expect(service.interactionOpen(air,{windowId:randomUUID(),requestId:randomUUID()})).rejects.toMatchObject({status:429});
  for(let n=0;n<12;n++)await service.interactionCloseWindow(air,{windowId:windows[n],requestId:randomUUID()});
  for(let n=0;n<12;n++)await service.interactionOpen(air,{windowId:randomUUID(),requestId:randomUUID()});
  expect(service.list(air).tabs).toHaveLength(50);expect(f.tabs.size).toBe(51);
 }finally{await close();}
});

test('the waiting catalogue omits login URL query tokens and fragments',async()=>{
 const {service,f,close}=await fixture();try{
  const page=await service.interactionOpen(local,{requestId:randomUUID(),url:'https://github.com/login'});
  f.emit(page.tabId,{kind:'source.metadata',url:'https://github.com/login?code=synthetic-token#private',title:'Login',loading:false});
  await expect.poll(()=>service.list(air).tabs[0].title).toBe('Login');
  expect(service.list(air).tabs[0].url).toBe('https://github.com/login');
 }finally{await close();}
});

test('a retained queued action rechecks the controller immediately before source dispatch',async()=>{
 const {service,engine,f,close}=await fixture();let resume=()=>{};const gate=new Promise<void>(resolve=>{resume=resolve;});
 try{
  const page=await service.interactionOpen(local,{requestId:randomUUID()}),tab=await service.takeover(air,{tabId:page.tabId,requestId:randomUUID()}),original=engine.command.bind(engine);
  const spy=vi.spyOn(engine,'command').mockImplementation(async(owner,input,guard)=>{await gate;return original(owner,input,guard);});
  const command=service.command(air,{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId!,requestId:randomUUID(),seq:1,action:{kind:'navigate',url:'https://must-not-run.test/'}});
  await service.interactionRelease(air,{tabId:tab.tabId,requestId:randomUUID()});resume();
  await expect(command).rejects.toMatchObject({status:403});
  expect(f.operations.some(operation=>JSON.stringify(operation).includes('must-not-run.test'))).toBe(false);spy.mockRestore();
 }finally{resume();await close();}
});

test('a late-created source stays recoverable when closing it loses the transport',async()=>{
 const {service,engine,f,close}=await fixture();let resume=()=>{},created=false,offline=true;const gate=new Promise<void>(r=>resume=r),create=f.bridge.create.bind(f.bridge),call=f.bridge.call.bind(f.bridge);
 vi.spyOn(f.bridge,'create').mockImplementation(async(...args)=>{const value=await create(...args);created=true;await gate;return value;});
 vi.spyOn(f.bridge,'call').mockImplementation((owner,id,command,options)=>command.kind==='close'&&offline?Promise.reject(Object.assign(Error('offline'),{status:503})):call(owner,id,command,options));
 try{const windowId=randomUUID(),opening=service.interactionOpen(air,{windowId,requestId:randomUUID()}),ended=expect(opening).rejects.toMatchObject({status:410});await expect.poll(()=>created).toBe(true);
  const closing=service.interactionCloseWindow(air,{windowId,requestId:randomUUID()}),failed=expect(closing).rejects.toMatchObject({status:503});resume();await ended;await failed;
  expect(service.list(air).tabs).toHaveLength(1);expect(engine.interactionOwners()).toHaveLength(1);offline=false;await service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});expect(service.list(air).tabs).toHaveLength(0);expect(f.tabs.size).toBe(1);
 }finally{resume();vi.restoreAllMocks();await close();}
});

test('closing a portal releases its pending child as well as its registered page',async()=>{
 const {service,engine,f,close}=await fixture();try{
  const windowId=randomUUID(),parent=await service.interactionOpen(air,{windowId,requestId:randomUUID()}),owner=chromeOwnerKey(engine.interactionOwners()[0]),source=engine.host.get(owner,parent.tabId),documentId=randomUUID(),actionId=randomUUID();
  f.emit(parent.tabId,{kind:'source.navigation',documentId,url:'https://fixture.test/'});await expect.poll(()=>source.nativeDocumentId).toBe(documentId);
  const child=await f.bridge.create(owner);engine.host.beginAction(owner,parent.tabId,actionId);f.emit(parent.tabId,{kind:'source.child',childId:child.sourceId,documentId,actionId,proven:false});await expect.poll(()=>engine.host.pendingTabs(owner).length).toBe(1);
  await service.interactionCloseWindow(air,{windowId,requestId:randomUUID()});expect(service.list(air).tabs).toHaveLength(0);expect(engine.host.pendingTabs(owner)).toHaveLength(0);await expect.poll(()=>f.bridge.sources(owner)).toHaveLength(0);expect(f.tabs.has(1)).toBe(true);
 }finally{await close();}
});
