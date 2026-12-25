import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {randomUUID} from 'node:crypto';
import {PageRegistry} from '../src/server/native-browser/page-registry.js';
const page=(id:string)=>({id,title:id,url:'https://example.test/'+id,kind:'native',profile:'daily',revision:1});
function fixture(){const registry=new PageRegistry(),events:string[]=[];let failed='',allowed=true;
 const endpoint=(id:string,host=false)=>registry.connect(id,{name:id,host,authorized:()=>allowed,call:async(command:any)=>{events.push(id+':'+command.kind);if(command.kind===failed)throw Error('lost');if(command.kind==='export')return {url:'https://example.test/a',revision:1,entries:[{url:'https://example.test/a',title:'A'}],index:0};if(command.kind==='prepare-local')return {id:'local-copy',revision:1,local:true};if(command.kind==='prepare')return {id:'received',revision:1};if(command.kind==='release')return {closed:true};if(command.kind==='prepared')return{ready:true,local:true};return {};}});
 const host=endpoint('host',true),air=endpoint('air');registry.register(host,[page('a')]);registry.register(air,[page('b')]);return {registry,host,air,events,fail:(kind:string)=>failed=kind,revoke:()=>allowed=false};}
describe('native page registry',()=>{
 it.each(['viewer','host'] as const)('rechecks %s authorization before and after a receiver connection',async side=>{
  const {registry,host,air}=fixture(),before=registry.overview().pages;
  const request={destinationId:host.publicId,hostId:randomUUID(),epoch:randomUUID()};
  const call=vi.fn(async()=>({connected:true}));
  host.receiverConnect=true;host.call=call;
  let allowed=false;
  (side==='viewer'?air:host).authorized=()=>allowed;
  await expect(registry.connectReceiver(air,request)).rejects.toThrow('原网页已保留');
  expect(call).not.toHaveBeenCalled();
  allowed=true;
  const pending=registry.connectReceiver(air,request);
  allowed=false;
  await expect(pending).rejects.toThrow('原网页已保留');
  expect(call).toHaveBeenCalledTimes(1);
  allowed=true;
  call.mockResolvedValueOnce({connected:false});
  await expect(registry.connectReceiver(air,request)).rejects.toThrow('原网页已保留');
  expect(registry.overview().pages).toEqual(before);
 });
 it('lists host and other devices without confusing source ownership',()=>{const f=fixture();expect(f.registry.list(f.air).pages.map((x:any)=>[x.group,x.title])).toEqual([['current','b'],['host','a']]);});
 it('prepares destination then closes source and can hand the same page back',async()=>{const f=fixture(),id=f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id;expect((await f.registry.take(f.air,id)).state).toBe('committed');expect(f.events).toEqual(['host:export','air:prepare','host:release','air:activate']);expect(f.registry.list(f.air).pages.find((x:any)=>x.id===id)?.group).toBe('current');await f.registry.take(f.host,id);expect(f.registry.list(f.air).pages.find((x:any)=>x.id===id)?.group).toBe('host');});
 it('never closes the source when destination preparation fails',async()=>{const f=fixture();f.fail('prepare');await expect(f.registry.take(f.air,f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id)).rejects.toThrow();expect(f.events).not.toContain('host:release');});
 it('retains destination and reports uncertainty when release acknowledgment is lost',async()=>{const f=fixture();f.fail('release');const result=await f.registry.take(f.air,f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id);expect(result.state).toBe('uncertain');expect(f.events).not.toContain('air:discard');expect(f.registry.list(f.air).pages.some((x:any)=>x.transferring)).toBe(true);});
 it('rejects concurrent transfers and offline sources',async()=>{const f=fixture(),id=f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id;const first=f.registry.take(f.air,id);await expect(f.registry.take(f.air,id)).rejects.toThrow(/接管/);await first;f.registry.disconnect(f.air);expect(f.registry.list(f.host).pages.find((x:any)=>x.id===id)?.online).toBe(false);await expect(f.registry.take(f.host,id)).rejects.toThrow(/离线/);});
 it('rechecks authority before closing an original page',async()=>{const f=fixture(),id=f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id;const taking=f.registry.take(f.air,id);f.revoke();await expect(taking).rejects.toThrow();expect(f.events).not.toContain('host:release');});
});
it('a native page that prevents unloading stays separate while the ordinary takeover commits',async()=>{
 const {registry,host,air,events}=fixture(),id=registry.homePage('a')!.id,call=host.call;
 host.call=async c=>c.kind==='release'?{closed:false}:call(c);
 expect((await registry.take(air,id)).state).toBe('committed');
 expect(events).toContain('air:activate');
 expect(events).not.toContain('air:discard');
 expect(registry.homePage('a')).toMatchObject({id,away:true});
 expect(registry.list(host).pages.find(p=>p.localId==='a')!.id).not.toBe(id);
});

it.each([false,true])('returns to the host when a legacy browser keeps its tab, lost receipt = %s',async lost=>{
 const {registry,host,air,events}=fixture(),id=registry.homePage('a')!.id;
 await registry.take(air,id);
 registry.register(air,[page('received')]);
 const call=air.call;
 let lose=lost;
 air.call=async c=>{
  if(c.kind!=='release')return call(c);
  if(lose){lose=false;throw Error('lost');}
  return {closed:false};
 };
 const send=()=>registry.send(air,id,air.publicId,'origin');
 if(lost)expect((await send()).state).toBe('uncertain');
 expect((await send()).state).toBe('committed');
 expect(events.filter(e=>e==='host:prepare')).toHaveLength(1);
 expect(events.filter(e=>e==='host:activate')).toHaveLength(1);
 expect(events).not.toContain('host:discard');
 expect(registry.homePage('a')).toEqual({id,away:false,transferring:false,lastReturn:1});
 registry.register(air,[page('received')]);
 const rows=registry.list(air).pages;
 expect(rows).toHaveLength(2);
 expect(rows.find(p=>p.id===id)).toMatchObject({deviceId:host.publicId,moved:false});
 expect(rows.find(p=>p.localId==='received')).toMatchObject({group:'current',moved:false,canReturn:false});
 registry.register(air,[]);
 expect(registry.list(host).pages.map(p=>p.id)).toEqual([id]);
});

it('keeps a prepared page pending on an unrecognizable release receipt',async()=>{
 const {registry,host,air,events}=fixture(),id=registry.homePage('a')!.id,call=host.call;
 host.call=async c=>c.kind==='release'?{}:call(c);
 expect((await registry.take(air,id)).state).toBe('uncertain');
 expect(events).not.toContain('air:activate');
 expect(events).not.toContain('air:discard');
 expect(registry.homePage('a')).toMatchObject({id,transferring:true,lastReturn:undefined});
});
it('retries an uncertain release idempotently without preparing a second page',async()=>{const f=fixture(),id=f.registry.list(f.air).pages.find((x:any)=>x.title==='a')!.id;f.fail('release');await f.registry.take(f.air,id);f.fail('');expect((await f.registry.take(f.air,id)).state).toBe('committed');expect(f.events.filter(x=>x==='air:prepare')).toHaveLength(1);});
it('host background pages remain classified as background and promote into a native tab on the same device',async()=>{const f=fixture();f.registry.register(f.host,[{...page('background'),kind:'background'}]);const p=f.registry.list(f.host).pages.find((x:any)=>x.title==='background')!;expect(p.group).toBe('background');await f.registry.take(f.host,p.id);expect(f.events).toContain('host:prepare');expect(f.registry.list(f.host).pages.find((x:any)=>x.id===p.id)?.group).toBe('current');});
it('lost activation acknowledgments do not accumulate a permanent transfer quota',async()=>{const f=fixture();f.fail('activate');for(let i=0;i<140;i++){f.registry.register(f.host,[page('p'+i)]);const id=f.registry.list(f.air).pages.find((x:any)=>x.title==='p'+i)!.id;expect((await f.registry.take(f.air,id)).state).toBe('uncertain');}});

it('preserves the network host across a three-way takeover, refresh, reconnect and return',async()=>{
 const {registry,host,air}=fixture();
 const third=registry.connect('third',{name:'air',host:false,authorized:()=>true,call:air.call});
 const id=registry.list(host).pages[0].id;
 const snapshot=()=>registry.list(air).pages.find(p=>p.id===id)!;
 const first=snapshot().deviceId;
 const targets=registry.list(host).devices;
 expect(targets).toHaveLength(3);
 expect(new Set(targets.map(d=>d.id)).size).toBe(3);
 await registry.take(air,id);
 registry.register(air,[page('b'),page('received')]);
 expect(snapshot()).toMatchObject({originId:first,originName:'host',deviceName:'air',canReturn:true});
 await expect(registry.send(host,id,first,registry.list(third).viewerId)).rejects.toThrow();
 await registry.take(third,id);
 expect(snapshot().originId).toBe(first);
 registry.disconnect(host);
 expect(snapshot().canReturn).toBe(false);
 await expect(registry.send(air,id,snapshot().deviceId,'origin')).rejects.toThrow();
 const back=registry.connect('host',{name:'Mini',host:true,authorized:()=>true,call:host.call});
 await registry.send(air,id,snapshot().deviceId,'origin');
 expect(snapshot()).toMatchObject({deviceId:first,originId:first,originName:'Mini',canReturn:false});
 expect(registry.list(back).pages[0].group).toBe('current');
});
it('never sends isolated login tabs, pending input, unknown targets or stale page references',async()=>{
 const {registry,host,air,events}=fixture();
 registry.register(host,[{...page('a'),profile:'isolated',kind:'task'},{...page('x'),blocked:'待保存'}]);
 const view=registry.list(host),to=registry.list(air).viewerId;
 for(const p of view.pages.filter(p=>p.group==='current'))await expect(registry.send(host,p.id,p.deviceId,to)).rejects.toThrow();
 const normal=view.pages.find(p=>p.title==='b')!;
 await expect(registry.send(host,normal.id,normal.deviceId,'missing')).rejects.toThrow();
 expect(events).toEqual([]);
});
it('reconciles a lost release response without opening twice or retaining a stale record in the old network',async()=>{
 const f=fixture(),view=f.registry.list(f.host),page=view.pages[0],to=f.registry.list(f.air).viewerId;
 f.fail('release');
 expect((await f.registry.send(f.host,page.id,page.deviceId,to)).state).toBe('uncertain');
 f.fail('');
 await f.registry.send(f.host,page.id,page.deviceId,to);
 expect(f.events.filter(e=>e.endsWith(':prepare-local'))).toHaveLength(1);
 expect(f.registry.list(f.host).pages.some(p=>p.id===page.id)).toBe(false);
});

it('attributes a remote tab to its network host and sending it to that host ends takeover',async()=>{
 const {registry,host,air}=fixture();
 const row=registry.list(air).pages.find(p=>p.title==='b')!;
 expect(row).toMatchObject({originId:host.publicId,deviceId:air.publicId,moved:false,canReturn:false});
 await registry.send(air,row.id,row.deviceId,host.publicId);
 expect(registry.list(host).pages.find(p=>p.id===row.id)).toMatchObject({originId:host.publicId,deviceId:host.publicId,moved:false,canReturn:false});
});

it('never releases a page to an older destination that does not confirm a local network',async()=>{
 const {registry,host,events}=fixture();
 const old=registry.connect('previous',{host:false,name:'Old',authorized:()=>true,call:async()=>({id:'wrong-network',revision:1})});
 const row=registry.list(host).pages[0];
 await expect(registry.send(host,row.id,row.deviceId,old.publicId)).rejects.toThrow();
 expect(events).not.toContain('host:release');
 expect(registry.list(host).pages[0].id).toBe(row.id);
});

it('an uncertain local delivery never repeats a release after activation loses its acknowledgment',async()=>{
 const f=fixture(),source=f.registry.list(f.host).pages[0];
 const send=()=>f.registry.send(f.host,source.id,source.deviceId,f.air.publicId);
 f.fail('release');expect((await send()).state).toBe('uncertain');
 f.fail('activate');expect((await send()).state).toBe('uncertain');
 expect(f.registry.overview().pages.some(p=>p.id===source.id)).toBe(false);
 await expect(send()).rejects.toThrow();
 expect(f.events.filter(e=>e.endsWith(':prepare-local'))).toHaveLength(1);
 expect(f.events.filter(e=>e.endsWith(':release'))).toHaveLength(2);
});

it('keeps the original page link for 25 trips through the ordinary directory with no login checks',async()=>{
 const {registry,host,air}=fixture();
 const id=registry.homePage('a')!.id,received:unknown[]=[];
 const call=host.call;
 host.call=async command=>{if(command.kind==='prepare')received.push(command.homePageId);return call(command);};
 for(let i=0;i<25;i++){
  await registry.take(air,id);
  expect(registry.homePage('a')).toMatchObject({id,away:true,transferring:false});
  const row=registry.list(air).pages.find(p=>p.id===id)!;
  await registry.send(air,id,row.deviceId,'origin');
  expect(registry.homePage('a')).toEqual({id,away:false,transferring:false,lastReturn:i+1});
 }
 expect(received).toEqual(Array(25).fill('a'));
 registry.register(host,[]);
 expect(registry.homePage('a')).toBeUndefined();
});

it('keeps offline and not yet republished tabs out of session shortcuts',()=>{
 const {registry,host,revoke}=fixture();
 const original=registry.homePage('a');
 registry.disconnect(host);
 expect(registry.homePage('a')).toBeUndefined();
 const restored=registry.connect('host',{name:'host',host:true,authorized:host.authorized,call:host.call});
 expect(registry.homePage('a')).toBeUndefined();
 registry.register(restored,[page('a')]);
 expect(registry.homePage('a')).toEqual(original);
 revoke();
 expect(registry.homePage('a')).toBeUndefined();
});

it('keeps a source draft separate from the travelling shortcut, including a lost receipt',async()=>{
 const {registry,host,air}=fixture(),link=registry.homePage('a')!,normal=host.call;
 let first=true;
 host.call=async c=>{
  if(c.kind!=='release')return normal(c);
  expect(c.allowRetention).toBe(true);
  if(first){first=false;throw Error('lost');}
  return {closed:false,retained:true};
 };
 expect((await registry.take(air,link.id)).state).toBe('uncertain');
 expect((await registry.take(air,link.id)).state).toBe('committed');
 registry.register(host,[page('a')]);
 expect(registry.homePage('a')).toMatchObject({id:link.id,away:true});
 const draft=registry.list(host).pages.find(p=>p.localId==='a')!;
 expect(draft.id).not.toBe(link.id);
 expect(draft.canReturn).toBe(false);
 await registry.take(host,link.id);
 expect(registry.homePage('a')).toMatchObject({id:link.id,away:false,lastReturn:1});
 registry.register(host,[page('a')]);
 expect(registry.homePage('a')).toBeUndefined();
 expect(registry.list(host).pages.find(p=>p.localId==='a')?.id).toBe(draft.id);
});

describe('ten-minute handoff deadline',()=>{
 beforeEach(()=>{vi.useFakeTimers();});
 afterEach(()=>{vi.useRealTimers();});
 it('restores the exact source and shortcut without an open menu, even after a retry and reconnect',async()=>{
  const {registry,host,air,fail,events}=fixture(),id=registry.homePage('a')!.id;
  fail('release');
  await registry.take(air,id);
  await vi.advanceTimersByTimeAsync(540000);
  registry.disconnect(air);
  const back=registry.connect('air',{name:'Air',host:false,authorized:air.authorized,call:air.call});
  registry.register(back,[page('b')]);
  await expect(registry.take(back,id)).rejects.toThrow('lost');
  registry.register(host,[{...page('a'),title:'updated',revision:2}]);
  await vi.advanceTimersByTimeAsync(59999);
  expect(registry.homePage('a')?.transferring).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(events).toContain('host:cancel-export');
  expect(events).toContain('air:expire');
  expect(registry.homePage('a')).toMatchObject({id,away:false,transferring:false});
  expect(registry.list(back).pages.find(p=>p.id===id)).toMatchObject({deviceId:host.publicId,openable:true,title:'updated'});
  fail('');
  expect((await registry.take(back,id)).state).toBe('committed');
 });
 it('returns to the device that started a return, not necessarily the network host',async()=>{
  const {registry,host,air,fail}=fixture(),id=registry.homePage('a')!.id;
  await registry.take(air,id);
  registry.register(air,[page('received')]);
  fail('release');
  await registry.send(air,id,air.publicId,'origin');
  registry.disconnect(host);
  await vi.advanceTimersByTimeAsync(600000);
  expect(registry.homePage('a')).toEqual({id,away:true,transferring:false,lastReturn:undefined});
  expect(registry.list(air).pages.find(p=>p.id===id)).toMatchObject({deviceId:air.publicId,openable:true});
 });
 it('does not create a phantom when both tabs have disappeared',async()=>{
  const {registry,host,air,fail,events}=fixture(),id=registry.homePage('a')!.id;
  fail('release');
  await registry.take(air,id);
  registry.register(host,[]);
  registry.register(air,[]);
  await vi.advanceTimersByTimeAsync(600000);
  expect(registry.list(host).pages).toEqual([]);
  expect(registry.homePage('a')).toBeUndefined();
  expect(events).not.toContain('air:activate');
 });
 it('reclaims all 128 slots after sleep without relying on the timer queue',async()=>{
  const {registry,host,air,fail}=fixture();
  registry.register(host,Array.from({length:129},(_,i)=>page('tab-'+i)));
  const rows=registry.list(air).pages.filter(p=>p.group==='host');
  fail('release');
  await Promise.all(rows.slice(0,128).map(p=>registry.take(air,p.id)));
  await expect(registry.take(air,rows[128].id)).rejects.toThrow(/待核对/);
  vi.setSystemTime(Date.now()+600001);
  expect(registry.homePage('tab-0')?.transferring).toBe(false);
  expect(registry.list(host).pages.filter(p=>p.transferring)).toHaveLength(0);
  fail('');
  expect((await registry.take(air,rows[128].id)).state).toBe('committed');
 });
 it('never reverses a successful takeover, even if activation acknowledgement is lost',async()=>{
  const {registry,air,fail,events}=fixture(),id=registry.homePage('a')!.id;
  fail('activate');
  await registry.take(air,id);
  await vi.advanceTimersByTimeAsync(1200000);
  expect(registry.homePage('a')).toMatchObject({id,away:true,transferring:false});
  expect(events).not.toContain('air:expire');
 });
 it('a late release cannot move a page after the original transaction expired',async()=>{
  const {registry,host,air,events}=fixture(),id=registry.homePage('a')!.id,call=host.call;
  let resolve!:(value:unknown)=>void;const release=new Promise<unknown>(done=>{resolve=done;});
  host.call=c=>c.kind==='release'?release:call(c);
  const pending=registry.take(air,id);
  await vi.advanceTimersByTimeAsync(600000);
  resolve({closed:true});
  await expect(pending).rejects.toThrow(/超时/);
  expect(registry.homePage('a')).toMatchObject({id,away:false,transferring:false});
  expect(events).not.toContain('air:activate');
 });
 it('does not invent a source after it was closed while the receipt was lost',async()=>{
  const {registry,host,air,fail}=fixture(),id=registry.homePage('a')!.id;
  fail('release');
  await registry.take(air,id);
  registry.register(host,[]);
  registry.register(air,[{...page('received'),blocked:'接管结果待确认，请核对来源设备'}]);
  await vi.advanceTimersByTimeAsync(600000);
  expect(registry.homePage('a')).toMatchObject({id,away:true,transferring:false});
  expect(registry.list(air).pages.filter(p=>p.localId==='received')).toHaveLength(1);
 });
});

it.each([false,true])('opens a separate user tab and keeps the Post Office observer running, send = %s',async send=>{
 const {registry,host,air,events}=fixture();
 registry.isPostOfficeSource=id=>id==='inbox';
 registry.register(host,[{...page('inbox'),kind:'background'}]);
 const inbox=registry.list(air).pages.find(p=>p.postOffice)!;
 const third=registry.connect('third',{name:'Desktop',host:false,authorized:()=>true,call:air.call});
 const result=await (send?registry.send(air,inbox.id,host.publicId,third.publicId):registry.take(air,inbox.id));
 expect(result.state).toBe('committed');
 expect(events).toEqual(['host:export',send?'air:prepare-local':'air:prepare','host:cancel-export','air:activate']);
 const pages=registry.list(host).pages;
 expect(pages.filter(p=>p.postOffice)).toMatchObject([{localId:'inbox',deviceId:host.publicId,transferring:false}]);
 expect(pages.filter(p=>p.title==='inbox'&&!p.postOffice)).toHaveLength(send?0:1);
});
