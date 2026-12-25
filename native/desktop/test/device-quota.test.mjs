import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {createDeviceQuotaReader,deviceQuotaSource} from '../device-quota.mjs';

const sample=percent=>({
 account:{type:'chatgpt',email:'fixture@example.com'},accountKey:'fixture-account',subscriptionActiveUntil:'2027-01-15T09:30:00Z',observedAt:'2026-11-23T12:00:00Z',usageError:null,
 limits:[{id:'codex',name:'Codex',windows:[{durationMins:300,usedPercent:percent,resetsAt:'2026-11-24T00:00:00Z'}],
  individualLimit:{remainingPercent:100,resetsAt:null}}],
});

test('binds quota to the open picker and the selected computer, including a handset’s host',async()=>{
 const local={id:'local',local:true,available:true,name:'Local'},target={id:'https://host.example/computers/host/',url:'https://preview.example/',accountId:'owner'};
 const remote={id:target.id,available:true,name:'Remote',target:{...target,url:target.id},developmentTarget:target};
 const accounts={origin:'https://host.example',data:{account:{id:'owner'}}};
 const workspaces={selected:local,localWorkspace:true,devicesOpen:false,tabs:{current:()=>({context:{target}})}};
 const catalog={get:id=>id===remote.id?remote:null};
 const source=()=>deviceQuotaSource(workspaces,catalog,accounts);
 const pending=[];
 const reader=createDeviceQuotaReader({source,connection:async host=>({entry:new URL(host.local?'http://127.0.0.1/':host.target.url),
  session:{fetch:(url,init)=>new Promise(resolve=>pending.push({url,init,resolve}))}})});
 assert.equal(reader.state(),null);assert.equal((await reader.read('local')).status,403);assert.equal(pending.length,0);
 workspaces.devicesOpen=true;
 const first=reader.read(reader.state().key);await new Promise(setImmediate);
 assert.equal(pending[0].url,'http://127.0.0.1/api/apps/codex/account');
 assert.equal(pending[0].init.method,'GET');assert.equal(pending[0].init.cache,'no-store');
 workspaces.activePhone={hostId:'host'};const phoneHost=reader.state();
 assert.equal(phoneHost.name,'Remote');assert.equal(pending[0].init.signal.aborted,true);
 pending[0].resolve(Response.json(sample(11)));assert.ok((await first).status);
 const second=reader.read(phoneHost.key);await new Promise(setImmediate);
 assert.equal(pending[1].url,'https://preview.example/api/apps/codex/account');
 pending[1].resolve(Response.json(sample(60)));const {view}=await second;
 assert.equal(view.limits[0].windows[0].usedPercent,60);assert.deepEqual(view.account,{type:'chatgpt'});
 assert.equal('subscriptionActiveUntil' in view,false);
 const forbidden=reader.read(phoneHost.key);await new Promise(setImmediate);
 pending[2].resolve(new Response('Forbidden',{status:403}));assert.equal((await forbidden).status,403);
 accounts.data.account.id='someone-else';assert.equal(reader.state(),null);assert.equal((await reader.read(phoneHost.key)).status,403);
});

const local={id:'local',local:true,name:'Local',available:true};
const remote={id:'remote',name:'Remote',available:true,target:{id:'remote',url:'https://fixture.example/',accountId:'owner'}};

test('quota is read only for the current open, owned device, dropping late switch/logout/close results',async()=>{
 const accounts={origin:'https://fixture.example',data:{account:{id:'owner'}},generation:1};
 const workspaces={selected:local,localWorkspace:true,devicesOpen:false,status:'ready'};
 const requests=[];
 const reader=createDeviceQuotaReader({source:()=>deviceQuotaSource(workspaces,null,accounts),connection:async host=>({entry:new URL(host.local?'http://127.0.0.1/':host.target.url),session:{fetch:(url,init)=>new Promise(resolve=>requests.push({url,init,resolve}))}})});
 assert.equal(reader.state(),null);assert.equal((await reader.read('invalid')).status,403);assert.equal(requests.length,0);
 workspaces.devicesOpen=true;const first=reader.read(reader.state().key);await new Promise(setImmediate);
 assert.equal(requests[0].url,'http://127.0.0.1/api/apps/codex/account');assert.equal(requests[0].init.method,'GET');
 workspaces.selected=remote;workspaces.localWorkspace=false;const secondHost=reader.state();assert.equal(requests[0].init.signal.aborted,true);
 requests[0].resolve(Response.json({account:{type:'chatgpt'},limits:[]}));assert.ok((await first).status);
 const second=reader.read(secondHost.key);await new Promise(setImmediate);
 requests[1].resolve(Response.json({account:{type:'chatgpt',email:'private@example.test'},limits:[],accountKey:'a',observedAt:'2026-12-11T00:00:00Z',usageError:null,secret:'private'}));
 const result=await second;assert.deepEqual(result.view.account,{type:'chatgpt'});assert.equal('secret' in result.view,false);
 const rejected=reader.read(secondHost.key);await new Promise(setImmediate);requests[2].resolve(new Response('Forbidden',{status:403}));assert.equal((await rejected).status,403);
 const closed=reader.read(secondHost.key);await new Promise(setImmediate);workspaces.devicesOpen=false;reader.state();requests[3].resolve(Response.json({limits:[]}));assert.ok((await closed).status);
 workspaces.devicesOpen=true;accounts.data.account.id='other';assert.equal(reader.state(),null);assert.equal((await reader.read(secondHost.key)).status,403);
 accounts.data.account.id='owner';const loggedOut=reader.read(reader.state().key);await new Promise(setImmediate);accounts.generation++;requests[4].resolve(Response.json({limits:[]}));assert.equal((await loggedOut).status,403);
 workspaces.status='switching';assert.equal(reader.state(),null);
 workspaces.status='ready';const key=reader.state().key;reader.close();assert.equal(reader.state(),null);assert.equal((await reader.read(key)).status,403);
});

test('a host switch while establishing quota access performs no fetch or fallback',async()=>{
 let host={key:'one',generation:1,name:'One'},resolveConnection;let reads=0;
 const reader=createDeviceQuotaReader({source:()=>host,connection:()=>new Promise(resolve=>{resolveConnection=resolve;})});
 const pending=reader.read('one');host={key:'two',generation:1,name:'Two'};
 resolveConnection({entry:new URL('https://fixture.example/'),session:{fetch:async()=>{reads++;return Response.json({});}}});
 assert.equal((await pending).status,403);assert.equal(reads,0);
});

const accountKey='a'.repeat(64);
const credit={id:'card',title:'Reset',description:null,resetType:'codexRateLimits',status:'available',grantedAt:null,expiresAt:null};
const confirmation={requestId:'11111111-1111-4111-8111-111111111111',accountKey,creditId:credit.id,confirmed:true};
const reset={status:'completed',outcome:'reset',message:'Done'};
function resetFixture(){
 const calls=[],host={key:'host',name:'Host',generation:1};
 const entry=new URL('https://fixture.example/computers/host/');
 const fixture={host,calls,entry,account:{...sample(90),accountKey,canUseResetCredits:true,resetCredits:{availableCount:1,credits:[credit]}},
  bootstrap:()=>Response.json({csrfToken:'fixture'}),submit:()=>Response.json({...reset,privateData:'private'})};
 const session={fetch:async(url,init)=>{
  calls.push({url,init});
  if(url===entry.href+'api/apps/codex/account')return Response.json(fixture.account);
  if(url===entry.href+'api/bootstrap')return fixture.bootstrap();
  return fixture.submit();
 }};
 fixture.reader=createDeviceQuotaReader({source:()=>fixture.host,connection:async()=>({session,entry})});
 return fixture;
}

test('shows only reset-card fields and treats missing or malformed quota data as unavailable',async()=>{
 const f=resetFixture();
 f.account.resetCredits={availableCount:1,internal:'private',credits:[{...credit,internal:'private'}]};
 const {view}=await f.reader.read('host');
 assert.deepEqual(view.account,{type:'chatgpt'});
 assert.deepEqual(view.resetCredits,{availableCount:1,credits:[credit]});
 assert.equal(view.canUseResetCredits,true);
 f.account.resetCredits={availableCount:1,credits:null};
 assert.deepEqual((await f.reader.read('host')).view.resetCredits,f.account.resetCredits);
 f.account.resetCredits.credits=[{...credit,expiresAt:'invalid'}];
 assert.equal((await f.reader.read('host')).view.resetCredits.credits[0].status,'unknown');
 f.account=sample(90);
 const legacy=await f.reader.read('host');
 assert.equal(legacy.view.resetCredits,null);assert.equal(legacy.view.canUseResetCredits,false);
});

test('rejects unverified, invalid, unconfirmed and mismatched credit use before any write',async()=>{
 const f=resetFixture();
 const consume=body=>f.reader.consume('host',body);
 assert.equal((await consume(confirmation)).status,403);
 assert.equal(f.calls.length,0);
 await f.reader.read('host');
 for(const body of [null,{}, {...confirmation,confirmed:false},{...confirmation,confirmed:1},{...confirmation,requestId:'bad'},
  {...confirmation,accountKey:'invalid'},{...confirmation,creditId:'bad\ncard'},{...confirmation,path:'elsewhere'}]){
  assert.deepEqual(await consume(body),{status:400,notSent:true});
 }
 assert.equal((await f.reader.consume('other',confirmation)).status,403);
 assert.equal((await consume({...confirmation,accountKey:'b'.repeat(64)})).status,403);
 f.account.usageError='unavailable';await f.reader.read('host');
 assert.equal((await consume(confirmation)).status,403);
 f.account.usageError=null;f.account.account={type:'apiKey'};await f.reader.read('host');
 assert.equal((await consume(confirmation)).status,403);
 assert.ok(f.calls.every(call=>call.init.method==='GET'));
});

test('sends one confirmed reset to the selected host with its own CSRF token and drops extra response fields',async()=>{
 const f=resetFixture();await f.reader.read('host');
 const first=f.reader.consume('host',confirmation);
 assert.equal((await f.reader.consume('host',confirmation)).status,409);
 assert.deepEqual(await first,{result:reset});
 assert.equal(f.calls.length,3);
 const {url,init}=f.calls[2];
 assert.equal(url,f.entry.href+'api/apps/codex/account/reset-credits/consume');
 assert.equal(init.method,'POST');assert.equal(init.credentials,'include');assert.equal(init.redirect,'error');
 assert.equal(init.headers.Origin,f.entry.origin);assert.equal(init.headers['X-Butler-Token'],'fixture');
 assert.deepEqual(JSON.parse(init.body),confirmation);
 assert.equal((await f.reader.consume('host',confirmation)).status,403);
 assert.equal(f.calls.length,3);
});

test('rejects a late credit operation after closing, switching host or signing out, including during bootstrap',async()=>{
 for(const change of ['close','switch','sign-out','reopen','after-post']){
  const f=resetFixture(),pending=Promise.withResolvers();
  await f.reader.read('host');
  if(change==='after-post')f.submit=()=>pending.promise;
  else f.bootstrap=()=>pending.promise;
  const request=f.reader.consume('host',confirmation);await new Promise(setImmediate);
  if(change==='close')f.reader.close();
  else{
   const previous=f.host;
   f.host=change==='sign-out'?{...previous,generation:2}:change==='switch'?{...previous,key:'other'}:null;
   f.reader.state();
   if(change==='reopen')f.host=previous;
  }
  assert.equal(f.calls.at(-1).init.signal.aborted,true);
  pending.resolve(Response.json(change==='after-post'?reset:{csrfToken:'fixture'}));
  assert.deepEqual(await request,change==='after-post'?{status:403}:{status:403,notSent:true});
  assert.equal(f.calls.filter(call=>call.init.method==='POST').length,change==='after-post'?1:0);
 }
 const f=resetFixture(),pending=Promise.withResolvers();
 await f.reader.read('host');
 f.bootstrap=()=>pending.promise;
 const request=f.reader.consume('host',confirmation);await new Promise(setImmediate);
 f.account.accountKey='b'.repeat(64);await f.reader.read('host');
 pending.resolve(Response.json({csrfToken:'fixture'}));
 assert.deepEqual(await request,{status:403,notSent:true});
 assert.ok(f.calls.every(call=>call.init.method!=='POST'));
});

test('rechecks an uncertain reset with its original ID after the card disappears and preserves only authoritative non-submission errors',async()=>{
 const f=resetFixture();await f.reader.read('host');
 f.bootstrap=()=>Response.json({code:'CODEX_RESET_NOT_SUBMITTED'},{status:401});
 assert.deepEqual(await f.reader.consume('host',confirmation),{status:401,notSent:true});
 f.bootstrap=()=>Response.json({csrfToken:'fixture'});
 f.submit=()=>Response.json({code:'CODEX_RESET_NOT_SUBMITTED',error:'private'},{status:409});
 assert.deepEqual(await f.reader.consume('host',confirmation),{status:409,code:'CODEX_RESET_NOT_SUBMITTED'});
 const body={...confirmation,requestId:'22222222-2222-4222-8222-222222222222'};
 f.submit=()=>Response.json({code:'OTHER',error:'private'},{status:502});
 assert.deepEqual(await f.reader.consume('host',body),{status:502});
 f.account.resetCredits={availableCount:0,credits:[]};f.account.canUseResetCredits=false;
 f.host=null;f.reader.state();f.host={key:'host',generation:1};await f.reader.read('host');
 f.submit=()=>Response.json(reset);
 assert.deepEqual(await f.reader.consume('host',body),{result:reset});
 assert.deepEqual(f.calls.filter(call=>call.init.method==='POST').map(call=>JSON.parse(call.init.body)),[confirmation,body,body]);
});

test('the desktop picker refreshes once per visit and isolates cached and late results',async()=>{
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:900,height:650}}),requests=[];
  await page.clock.install({time:new Date('2026-11-23T12:00:00Z')});
  await page.exposeFunction('readFixtureQuota',key=>new Promise(resolve=>requests.push({key,resolve})));
  await page.addInitScript(()=>{
   const listeners=[];
   window.butlerBrowser={onState:fn=>listeners.push(fn),onAddress(){},action:async()=>true,readDeviceQuota:window.readFixtureQuota};
   window.showDeviceQuota=(host,owner='owner')=>{
    const local={id:'local',local:true,available:true,name:'Local'};
    for(const fn of listeners)fn({deviceQuotaHost:host,devicesOpen:!!host,devicesEnabled:true,selectedDevice:local,devices:[local],
     workspaceStatus:'ready',hasLocalHost:true,downloads:[],tabs:[],account:{profile:{id:owner},origin:'https://example.test'}});
   };
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const show=host=>page.evaluate(host=>window.showDeviceQuota(host),host);
  const card=page.getByRole('region',{name:'Codex 剩余额度'});
  const remaining=card.getByRole('progressbar',{name:'5 小时剩余额度'}),a={key:'a',name:'Local'},b={key:'b',name:'Remote'};
  await show(null);assert.equal(requests.length,0);
  await show(a);await card.getByText('正在查询…').waitFor();
  await page.waitForFunction(()=>document.querySelector('#device-quota section'));
  await show(a);assert.deepEqual(requests.map(r=>r.key),['a']);
  const initial=sample(5);
  initial.limits[0].windows.push({durationMins:10080,usedPercent:100,resetsAt:null});
  requests[0].resolve({view:initial});await card.getByText('95%').waitFor();
  await card.getByText('距重置 12 小时',{exact:true}).waitFor();
  assert.equal(await card.getByText('订阅有效期',{exact:true}).count(),0);
  assert.equal(await card.getByText('重置时间未提供',{exact:true}).count(),2);
  assert.equal(await card.locator('.codex-quota-row time').getAttribute('datetime'),initial.limits[0].windows[0].resetsAt);
  assert.equal(await card.getByText(/上次更新/).count(),0);
  assert.equal(await card.getByRole('status').evaluate(el=>el.getBoundingClientRect().height),0);
  assert.equal(await remaining.getAttribute('value'),'95');
  assert.equal(await card.getByRole('progressbar',{name:'单项额度剩余额度'}).getAttribute('value'),'100');
  assert.equal(await card.getByRole('progressbar',{name:'7 天剩余额度'}).getAttribute('value'),'0');
  await page.clock.fastForward('05:00');
  await card.getByText('距重置 11 小时 55 分钟',{exact:true}).waitFor();
  assert.equal(requests.length,1);
  for(const width of [900,520]){
   await page.setViewportSize({width,height:650});await card.scrollIntoViewIfNeeded();
   assert.equal(await card.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().top>=document.querySelector('.development-settings').getBoundingClientRect().bottom),true);
  }
  await show(null);await card.waitFor({state:'hidden'});
  await page.reload();await show(a);await card.getByText('正在查询…').waitFor();
  assert.equal(await remaining.getAttribute('value'),'95');assert.equal(requests.length,2);
  requests[1].resolve({status:503});await card.getByText('更新失败，显示上次结果').waitFor();
  assert.equal(await remaining.getAttribute('value'),'95');
  assert.equal(await card.getByText(/上次更新/).count(),0);
  await show(b);await card.getByText('Remote',{exact:true}).waitFor();assert.equal(await remaining.count(),0);
  await show(a);await card.getByText('95%').waitFor();
  requests[2].resolve({view:sample(91)});requests[3].resolve({status:401});
  await card.getByText('额度查询失败').waitFor();assert.equal(await card.getByRole('progressbar').count(),0);
  await page.evaluate(()=>window.showDeviceQuota({key:'other',name:'Other'},'other'));
  await card.getByText('Other',{exact:true}).waitFor();assert.equal(await remaining.count(),0);
  requests[4].resolve({view:{...sample(0),limits:[]}});await card.getByText('当前账户未提供额度数据。').waitFor();
  assert.deepEqual(requests.map(r=>r.key),['a','a','b','a','other']);
 }finally{await browser.close();}
});
