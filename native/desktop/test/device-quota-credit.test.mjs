import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';

const now='2026-12-23T10:00:00Z',accountKey='a'.repeat(64);
const credit=(id,title,expiresAt)=>({id,title,description:null,resetType:'codexRateLimits',status:'available',grantedAt:null,expiresAt});
const early=credit('early','本周到期卡','2026-12-25T10:00:00Z');
const later=credit('later','下月到期卡','2027-01-25T10:00:00Z');
const expired=credit('expired','过期卡','2026-12-22T10:00:00Z');
const completed={result:{status:'completed',outcome:'reset',message:'额度已重置。'}};
function quota(credits,usedPercent=95,availableCount=credits.length){
 return {account:{type:'chatgpt'},accountKey,observedAt:now,usageError:null,canUseResetCredits:true,
  resetCredits:{availableCount,credits},
  limits:[{id:'codex',name:'Codex',windows:[{durationMins:300,usedPercent,resetsAt:null}],individualLimit:null}]};
}

async function fixture(t,views,consume){
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:520,height:740}});
 page.setDefaultTimeout(7500);
 await page.clock.setFixedTime(new Date(now));
 await page.route(/^https?:\/\//,route=>route.abort());
 const writes=[];
 await page.exposeFunction('fixtureRead',key=>({view:views[key]}));
 await page.exposeFunction('fixtureConsume',(key,body)=>{
  writes.push({key,body});
  return consume?.(writes.length)??{status:403};
 });
 await page.addInitScript(()=>{
  const listeners=[];
  window.butlerBrowser={onState:fn=>listeners.push(fn),onAddress(){},action:async()=>true,
   readDeviceQuota:window.fixtureRead,consumeDeviceResetCredit:window.fixtureConsume};
  window.showDeviceQuota=(key,language='zh-CN')=>{
   const device={id:key,local:key==='a',available:true,name:'Host '+key};
   for(const notify of listeners)notify({language,devicesOpen:true,devicesEnabled:true,selectedDevice:device,devices:[device],
    deviceQuotaHost:{key,name:device.name},hasLocalHost:true,workspaceStatus:'ready',downloads:[],tabs:[],
    account:{origin:'https://fixture.example',profile:{id:'owner'}}});
  };
 });
 await page.goto(new URL('../shell.html',import.meta.url).href);
 const region=page.getByRole('region',{name:'Codex 剩余额度'});
 const show=async key=>{
  await page.evaluate(key=>window.showDeviceQuota(key),key);
  await region.getByText('Host '+key,{exact:true}).waitFor();
 };
 await show('a');
 const button=name=>region.getByRole('button',{name});
 return {page,region,show,writes,use:button(/使用充值卡/),confirm:button('确认使用并重置'),cancel:button('取消'),retry:button('核对本次重置')};
}

test('device quota lets the user choose a valid card, cancel or confirm, then refreshes both cards and quota',async t=>{
 const views={a:quota([later,expired,early],95,2)};
 const {region,writes,use,confirm,cancel}=await fixture(t,views,()=>{views.a=quota([early],0);return completed;});
 await use.click();
 const picker=region.getByRole('combobox',{name:'选择充值卡'});
 await picker.waitFor();
 assert.equal(await picker.locator('option').count(),2);
 assert.match(await picker.locator('option:checked').innerText(),/本周到期卡/);
 assert.equal(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 await cancel.click();
 await confirm.waitFor({state:'hidden'});
 assert.deepEqual(writes,[]);
 await use.click();
 await picker.selectOption({index:1});
 assert.match(await picker.locator('option:checked').innerText(),/下月到期卡/);
 assert.deepEqual(writes,[]);
 await confirm.click();
 await region.getByText('100%',{exact:true}).waitFor();
 assert.equal(writes.length,1);
 const {requestId}=writes[0].body;
 assert.match(requestId,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
 assert.deepEqual(writes[0],{key:'a',body:{accountKey,requestId,creditId:later.id,confirmed:true}});
 await use.click();
 await confirm.waitFor();
 assert.equal(await picker.count(),0);
 assert.match(await region.innerText(),/本周到期卡/);
 assert.doesNotMatch(await region.innerText(),/下月到期卡/);
});

test('no available cards and expired cards never offer an actionable reset, including after switching hosts',async t=>{
 const {region,show,writes,use,confirm}=await fixture(t,{a:quota([early]),b:quota([]),c:quota([expired])});
 await use.click();
 await confirm.waitFor();
 await show('b');
 await region.getByText('充值卡 · 0 张可用',{exact:true}).waitFor();
 assert.equal(await use.count(),0);
 assert.equal(await confirm.count(),0);
 await show('c');
 await region.getByText('5%',{exact:true}).waitFor();
 assert.equal(await use.count()===0||await use.isDisabled(),true);
 await show('a');
 await use.waitFor();
 assert.equal(await confirm.count(),0);
 assert.deepEqual(writes,[]);
});

test('an unknown reset stays with its original device and verification reuses the exact confirmation',async t=>{
 // Both hosts use the same Codex account and card. An unresolved operation belongs to one host only.
 const views={a:quota([early]),b:quota([early])};
 const {region,show,writes,use,confirm,retry,cancel}=await fixture(t,views,n=>{
  if(n===1)return {result:{status:'unknown',outcome:null,message:'结果待核对'}};
  if(n===2)return {status:503,notSent:true};
  views.a=quota([],0);
  return completed;
 });
 await use.click();
 await confirm.click();
 await retry.waitFor();
 await show('b');
 await use.click();
 await confirm.waitFor();
 assert.equal(await retry.count(),0);
 await cancel.click();
 await show('a');
 await retry.waitFor();
 assert.equal(writes.length,1);
 await retry.click();
 await retry.waitFor();
 await retry.click();
 await region.getByText('100%',{exact:true}).waitFor();
 await region.getByText('充值卡 · 0 张可用',{exact:true}).waitFor();
 assert.equal(writes.length,3);
 assert.deepEqual(writes[2],writes[0]);
 assert.equal(writes[0].key,'a');
 assert.equal(writes[0].body.creditId,early.id);
 assert.deepEqual(writes[1],writes[0]);
 assert.equal(await retry.count(),0);
});

test('a definitive rejection before submission releases the pending receipt for a fresh selection',async t=>{
 const views={a:quota([early])};
 const {region,writes,use,confirm,retry}=await fixture(t,views,n=>{
  if(n===1){views.a=quota([later],88);return {status:409,code:'CODEX_RESET_NOT_SUBMITTED'};}
  views.a=quota([],0);
  return completed;
 });
 await use.click();
 await confirm.click();
 await region.getByText('12%',{exact:true}).waitFor();
 assert.equal(await retry.count(),0);
 await use.click();
 await confirm.click();
 await region.getByText('100%',{exact:true}).waitFor();
 assert.deepEqual(writes.map(entry=>entry.body.creditId),[early.id,later.id]);
 assert.notEqual(writes[0].body.requestId,writes[1].body.requestId);
});

test('switching languages updates the quota period while keeping the selected card unsubmitted',async t=>{
 const view=quota([early,later]);
 view.limits[0].windows.push({durationMins:10080,usedPercent:20,resetsAt:null});
 const {page,region,use,writes,confirm}=await fixture(t,{a:view});
 await use.click();
 await region.getByRole('combobox').selectOption({index:1});
 await page.evaluate(()=>window.showDeviceQuota('a','en'));
 const en=page.getByRole('region',{name:'Remaining Codex quota'});
 await en.getByRole('button',{name:'Confirm and reset'}).waitFor();
 await en.getByText('5h',{exact:true}).waitFor();
 assert.equal(await en.getByRole('combobox',{name:'Choose a reset card'}).inputValue(),later.id);
 await page.evaluate(()=>window.showDeviceQuota('a','zh-CN'));
 await confirm.waitFor();
 await region.getByText('5 小时',{exact:true}).waitFor();
 assert.equal(await region.getByRole('combobox').inputValue(),later.id);
 assert.deepEqual(writes,[]);
});
