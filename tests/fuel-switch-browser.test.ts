import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import type {FuelResourceGrant,FuelResourceView} from '../src/shared/fuel-resources';
import type {OwnerInferencePolicy} from '../src/shared/brain-inference';

it.each(['chromium','webkit'] as const)('shows account contributions and changes only the selected device [%s]',async engine=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await(engine==='chromium'?chromium.launch({channel:'chrome',headless:true}):webkit.launch({headless:true}));
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
  const account=crypto.randomUUID(),pool=crypto.randomUUID(),otherPool=crypto.randomUUID(),air=crypto.randomUUID(),mini=crypto.randomUUID();
  const personal:OwnerInferencePolicy={mode:'personal',brainId:null,revision:0,state:'active'};
  let airPolicy=personal,resource:any=null,grant=false,ready=false,hold=false,release:(()=>void)|undefined;
  let rejectHost=false;
  const peer=crypto.randomUUID();
  type GrantState=FuelResourceGrant['state'];
  type ContributionWrite={state:GrantState;grants:Array<{resourceId:string;revision:number}>};
  const contributionWrites:ContributionWrite[]=[];
  const chatView=(id:string,ownerAccountId:string,kind:'team'|'owner-subscription',status:FuelResourceView['status'],priority:number):FuelResourceView=>({
   resource:{id,kind,ownerAccountId,hostId:mini,label:kind==='team'?'Guo · Mac mini':'Guo Codex 订阅',revision:1,concurrency:1,createdAt:0},
   grant:{poolId:otherPool,resourceId:id,state:'enabled',revision:1,updatedAt:0},status,priority,reason:'',capacity:1,models:[],
  });
  const myViews=[chatView('supply-team',account,'team','verification-required',1),chatView('supply-personal',account,'owner-subscription','available',1)];
  const peerView=chatView('supply-peer',peer,'team','verification-required',2);
  let chatViews=[myViews[0],myViews[1],peerView];
  let pauseBeforeNextWrite=false,holdChatRead=false,finishChatRead:(()=>void)|undefined;
  let includeDevice=true,removed=false,miniPolicy=personal;
  let holdSelectedRead=false,finishSelectedRead:(()=>void)|undefined;
  const writes:any[]=[],usage={requests:0,inputTokens:0,outputTokens:0,cachedInputTokens:0,unknown:0};
  const hosts=[{id:air,name:'MacBook Air'},{id:mini,name:'Mac mini'}],groups=[['Other GPT',otherPool],['Shared GPT',pool]].map(([name,id])=>({id,poolId:id,name,chatPool:id===otherPool,ownerAccountId:account,threadId:id,members:[{id:account,name:'Fixture'},{id:peer,name:'Member Two'}]}));
  const waitPreferences=new Map<string,boolean>();
  await page.route('**/api/account/**',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;let json:unknown;
   if(req.method()==='POST'&&!path.endsWith('/contribution'))writes.push(req.postDataJSON());
   if(path.endsWith('/session'))json={account:{id:account,username:'fixture',brainId:mini,activation:'active'},csrfToken:'fixture',hosts};
   else if(path.endsWith('/social/state'))json={me:{id:account,code:'fixture',name:'Fixture'},friends:[],requests:[],invitations:[],conversations:[],blocked:[],version:1};
   else if(path.endsWith('/fuel/groups'))json=removed?[]:groups;
   else if(path.endsWith('/requests'))json=[];
   else if(path.endsWith('/fuel/account'))json={account:null,limits:[],usageError:null};
   else if(path.endsWith('/fuel/resources')&&req.method()==='POST'){resource={...req.postDataJSON(),ownerAccountId:account,revision:1,createdAt:0};json=resource;}
   else if(path.endsWith('/fuel/resources/supply-personal/manage')){myViews[1].resource.memberAccess=req.postDataJSON().memberAccess;json={};}
   else if(path.endsWith('/fuel/resources'))json={hosts,resources:resource?[resource]:[]};
   else if(path.endsWith('/fuel/pools/'+pool+'/grant')){grant=true;json={};}
   else if(path.endsWith('/fuel/pools/'+otherPool+'/contribution')&&req.method()==='POST'){
    const change=req.postDataJSON() as ContributionWrite;contributionWrites.push(change);
    if(pauseBeforeNextWrite){
     pauseBeforeNextWrite=false;
     chatViews=chatViews.map(v=>v.resource.ownerAccountId===account?{...v,status:'paused',grant:{...v.grant,state:'paused',revision:v.grant.revision+1}}:v);
    }
    const own=chatViews.filter(v=>v.resource.ownerAccountId===account);
    if(change.grants.length!==own.length||own.some(v=>!change.grants.some(g=>g.resourceId===v.resource.id&&g.revision===v.grant.revision)))
     return route.fulfill({status:409,json:{error:'贡献状态已变化，请刷新。'}});
    const headViews=own.filter(v=>v.resource.hostId===mini);
    const needsHead=change.state==='enabled'&&!headViews.length;
    const targets=change.state==='enabled'?headViews:own;
    const updated=chatViews.map(v=>!targets.includes(v)?v:{...v,
     requiresReauthorization:undefined,grant:{...v.grant,state:change.state,revision:v.grant.revision+1},
     status:change.state==='enabled'?(v.resource.kind==='team'?'verification-required':'available'):change.state,
    } satisfies FuelResourceView);
    if(needsHead){
     const added=myViews.map(v=>chatView(own.length?v.resource.id+'-new-head':v.resource.id,account,v.resource.kind!,v.status,1));
     chatViews=[...added,...updated];
    }else chatViews=updated;
    json={state:change.state};
   }
   else if(path.endsWith('/wait-preference')){
    const {deviceId,wait}=req.postDataJSON();
    waitPreferences.set(deviceId,wait);json={waitForSupply:wait};
   }
   else if(path.includes('/fuel/pools/')){
    const deviceId=url.searchParams.get('device'),selected=path.endsWith(pool);
    const policy=deviceId===air?airPolicy:miniPolicy;
    json={resources:grant&&selected?[{resource,grant:{resourceId:resource.id,poolId:pool,state:'enabled',revision:1},status:ready?'available':'verification-required',reason:ready?'':'主机供给等待核验',models:[],capacity:ready?1:0}]:[],usage:{used:usage,contributed:usage},source:{...!selected&&deviceId?{waitForSupply:waitPreferences.get(deviceId)??false}:{},deviceId:includeDevice?deviceId:undefined,policy:structuredClone(policy),brainId:grant&&selected?mini:undefined,selectable:!selected||ready,ready:ready&&policy.state==='active',reason:policy.state==='draining'?'等待原轮次完成。':ready?'':'主机供给等待核验'}};
    if(!selected){
     (json as {resources:FuelResourceView[]}).resources=structuredClone(chatViews);
     if(holdChatRead){holdChatRead=false;await new Promise<void>(resolve=>finishChatRead=resolve);}
    }
    if(holdSelectedRead&&deviceId===mini&&policy.mode==='group-pool'){
     holdSelectedRead=false;
     await new Promise<void>(resolve=>finishSelectedRead=resolve);
    }
    if(hold&&selected&&deviceId===air){hold=false;await new Promise<void>(r=>release=r);}
   }else if(path.endsWith('/inference-policy')&&req.method()==='GET'){
    const deviceId=url.searchParams.get('device');json={deviceId,policy:deviceId===mini?miniPolicy:airPolicy};
   }else if(path.endsWith('/inference-policy')){
    if(rejectHost&&req.postDataJSON().mode==='owner-brain')return route.fulfill({status:409,json:{error:'主机供给尚未完成验收。'}});
    if(req.postDataJSON().deviceId===mini){const {mode}=req.postDataJSON();miniPolicy={mode,...mode==='group-pool'?{poolId:otherPool}:{},brainId:null,revision:miniPolicy.revision+1,state:'active'};json=miniPolicy;}else{airPolicy={...personal,state:'draining',revision:1,servingRevision:0,pending:{mode:'group-pool',poolId:pool,brainId:mini}};json=airPolicy;}
   }else return route.fulfill({status:404,json:{error:'fixture route absent'}});
   await route.fulfill({json});
  });
  const query=engine==='webkit'?'?device='+air:'?device='+crypto.randomUUID();
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/account-social.html'+query+'#fuel');
  const device=page.getByLabel('使用额度的设备',{exact:true});
  await device.waitFor();
  if(engine==='chromium'){expect(await device.inputValue()).toBe('');await device.selectOption(air);}
  else await expect.poll(()=>device.inputValue()).toBe(air);
  await page.getByLabel('群聊或共享额度池',{exact:true}).selectOption(otherPool);
  const chatGroup=page.getByRole('region',{name:'Other GPT共享资源'});
  const contributorList=chatGroup.getByRole('list',{name:'贡献账号'});
  await contributorList.getByText('Fixture（我）',{exact:true}).waitFor();
  const rows=contributorList.getByRole('listitem'),own=rows.filter({hasText:'Fixture（我）'}),other=rows.filter({hasText:'Member Two'});
  expect(await rows.count()).toBe(2);
  expect(await rows.locator('strong').allTextContents()).toEqual(['Fixture（我）','Member Two']);
  expect(await own.getByText('可用',{exact:true}).count()).toBe(1);
  expect(await other.getByText('暂不可用',{exact:true}).count()).toBe(1);
  expect(await other.getByRole('button').count()).toBe(0);
  expect(await chatGroup.innerText()).not.toMatch(/Guo Codex 订阅|Mac mini|我的供给主机|团队供给|主机订阅|并发|\b1\. /);
  expect(await chatGroup.innerText()).not.toContain(mini);
  expect(await chatGroup.getByRole('combobox').count()).toBe(0);
  expect(await chatGroup.getByRole('button',{name:'登记我的主机订阅'}).count()).toBe(0);

  // A member on a consumer device can see the account status and use the pool.
  expect(await own.getByRole('button').count()).toBe(0);
  expect(await own.getByRole('checkbox').count()).toBe(0);
  expect(await chatGroup.getByRole('button',{name:'群聊额度池',exact:true}).isEnabled()).toBe(true);
  if(engine==='chromium'){
   await device.selectOption(mini);
   await own.getByText('可用',{exact:true}).waitFor();
   expect(await own.getByRole('button').count()).toBe(0);
  }

  // The previous head's paused subscription keeps its old setting in storage.
  const retired=chatView('old-subscription',account,'owner-subscription','paused',3);
  retired.resource.hostId=air;
  retired.resource.memberAccess=true;
  retired.grant.state='paused';
  chatViews.push(retired);
  const oldLogin=chatView('old-login-on-head',account,'owner-subscription','offline',4);
  oldLogin.resource.memberAccess=true;
  chatViews.push(oldLogin);
  const nonHeadUrl=page.url();
  const headUrl=new URL(nonHeadUrl);headUrl.searchParams.set('device',mini);
  await page.goto(headUrl.href);
  await own.getByRole('button',{name:'暂停我的供给'}).waitFor();
  const permission=own.getByRole('checkbox');
  expect(await permission.count()).toBe(1);
  expect(await permission.isChecked()).toBe(false);
  const saved=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname.endsWith('/fuel/resources/supply-personal/manage'));
  await permission.click();
  expect((await saved).postDataJSON()).toMatchObject({memberAccess:true,revision:1});
  await expect.poll(()=>permission.isChecked()).toBe(true);
  expect(writes.length).toBe(1);
  writes.length=0;
  chatViews=chatViews.filter(v=>v!==retired&&v!==oldLogin);
  await chatGroup.getByRole('button',{name:'刷新共享状态'}).click();

  const snapshot=(revision:number)=>myViews.map(v=>({resourceId:v.resource.id,revision}));
  const refresh=chatGroup.getByRole('button',{name:'刷新共享状态'});
  holdChatRead=true;await refresh.click();await expect.poll(()=>!!finishChatRead).toBe(true);
  await own.getByRole('button',{name:'暂停我的供给'}).click();
  await own.getByText('已暂停',{exact:true}).waitFor();
  finishChatRead!();
  await own.getByRole('button',{name:'开启我的供给'}).click();
  await own.getByText('可用',{exact:true}).waitFor();
  expect(contributionWrites).toEqual([{state:'paused',grants:snapshot(1)},{state:'enabled',grants:snapshot(2)}]);

  await own.getByRole('button',{name:'撤回我的供给'}).click();
  await own.getByText('已撤回',{exact:true}).waitFor();
  expect(contributionWrites.at(-1)).toEqual({state:'revoked',grants:snapshot(3)});
  // Re-entry invalidates the existing membership authorization, even with enabled grants.
  chatViews=chatViews.map(v=>v.resource.ownerAccountId===account?{...v,requiresReauthorization:true,status:'verification-required',grant:{...v.grant,state:'enabled'}}:v);
  await refresh.click();await own.getByText('暂不可用',{exact:true}).waitFor();
  await own.getByRole('button',{name:'重新加入供给顺序'}).click();
  await own.getByText('可用',{exact:true}).waitFor();
  expect(await own.getByRole('button',{name:'重新加入供给顺序'}).count()).toBe(0);
  expect(contributionWrites.at(-1)).toEqual({state:'enabled',grants:snapshot(4)});
  // The chosen device belongs to the consumer. A new head is joined in one account action.
  chatViews=chatViews.map(v=>v.resource.ownerAccountId===account?{...v,resource:{...v.resource,hostId:air},grant:{...v.grant,state:'enabled'},status:'offline'}:v);
  await refresh.click();await own.getByText('暂不可用',{exact:true}).waitFor();
  await own.getByRole('button',{name:'加入供给顺序'}).click();
  await own.getByText('可用',{exact:true}).waitFor();
  expect(contributionWrites.at(-1)).toEqual({state:'enabled',grants:snapshot(5)});

  chatViews=[peerView];await refresh.click();await own.waitFor({state:'detached'});
  await chatGroup.getByRole('button',{name:'加入供给顺序'}).click();
  await own.getByText('可用',{exact:true}).waitFor();
  expect(contributionWrites.at(-1)).toEqual({state:'enabled',grants:[]});
  // Another device paused the account after this browser read its grants.
  pauseBeforeNextWrite=true;
  await own.getByRole('button',{name:'撤回我的供给'}).click();
  await chatGroup.getByRole('alert').filter({hasText:'贡献状态已变化'}).waitFor();
  await own.getByText('已暂停',{exact:true}).waitFor();
  await own.getByRole('button',{name:'开启我的供给'}).click();
  await own.getByText('可用',{exact:true}).waitFor();
  expect(contributionWrites.slice(-2)).toEqual([{state:'revoked',grants:snapshot(1)},{state:'enabled',grants:snapshot(2)}]);
  expect(writes).toEqual([]);
  chatViews=[];
  resource={id:crypto.randomUUID(),kind:'owner-subscription',hostId:mini,ownerAccountId:account,label:'Account contribution',concurrency:1,revision:1,createdAt:0};grant=true;
  await page.goto(nonHeadUrl);
  if(engine==='chromium')await device.selectOption(air);
  await page.getByLabel('群聊或共享额度池',{exact:true}).selectOption(pool);
  const group=page.getByRole('region',{name:'Shared GPT共享资源'}),choose=group.getByRole('button',{name:'群聊额度池',exact:true});
  expect(await group.getByRole('button',{name:'登记我的主机订阅'}).count()).toBe(0);
  expect(writes).toEqual([]);
  expect(await choose.isDisabled()).toBe(true);
  ready=true;
  await expect.poll(()=>choose.isEnabled(),{timeout:18000}).toBe(true);
  hold=true;await group.getByRole('button',{name:'刷新共享状态'}).click();await expect.poll(()=>!!release).toBe(true);
  await choose.click();const switching=group.getByRole('button',{name:'群聊额度池',exact:true});await group.getByRole('status').filter({hasText:'正在切换到'}).waitFor();expect(await switching.isDisabled()).toBe(true);
  expect(await switching.locator('small').textContent()).toBe('Shared GPT');
  release!();
  expect(writes.at(-1)).toEqual({mode:'group-pool',deviceId:air,poolId:pool,brainId:mini,revision:0});
  airPolicy={mode:'group-pool',poolId:pool,brainId:mini,revision:2,state:'active'};
  await expect.poll(()=>group.getByRole('button',{name:'群聊额度池',exact:true}).getAttribute('aria-pressed'),{timeout:10000}).toBe('true');
  ready=false;await group.getByRole('button',{name:'刷新共享状态'}).click();
  await group.getByRole('status').filter({hasText:/暂不可用/}).waitFor();
  await choose.getByText('已选择',{exact:true}).waitFor();
  if(engine==='webkit'){
   expect(await device.isDisabled()).toBe(true);
   const miniUrl=new URL(page.url());miniUrl.searchParams.set('device',mini);await page.goto(miniUrl.href);
   await page.getByLabel('群聊或共享额度池',{exact:true}).selectOption(pool);
  }else await device.selectOption(mini);
  await group.getByRole('button',{name:'群聊额度池',exact:true}).waitFor();
  expect(writes).toHaveLength(1);
  includeDevice=false;await page.getByLabel('群聊或共享额度池',{exact:true}).selectOption(otherPool);
  const team=page.getByRole('region',{name:'Other GPT共享资源'}),useTeam=team.getByRole('button',{name:'群聊额度池',exact:true});
  await team.getByRole('status').filter({hasText:'当前网关尚未提供此设备的额度池状态。'}).waitFor();
  expect(await useTeam.isDisabled()).toBe(true);
  includeDevice=true;await team.getByRole('button',{name:'刷新共享状态'}).click();await useTeam.getByText(/等待成员贡献额度/).waitFor();holdSelectedRead=true;await useTeam.click();
  await team.getByRole('button',{name:'群聊额度池',exact:true}).waitFor();
  expect(writes.at(-1)).toEqual({mode:'group-pool',deviceId:mini,poolId:otherPool,revision:0});
  await expect.poll(()=>!!finishSelectedRead).toBe(true);
  expect(await useTeam.getAttribute('aria-pressed')).toBe('true');
  expect(await team.getByRole('button',{name:'本机额度'}).isEnabled()).toBe(true);
  await team.getByRole('button',{name:'本机额度'}).click();
  finishSelectedRead!();
  await team.getByRole('button',{name:'群聊额度池',exact:true}).waitFor();
  expect(writes.at(-1)).toEqual({mode:'personal',deviceId:mini,revision:1});
  const host=team.getByRole('button',{name:'主机额度',exact:true});
  rejectHost=true;
  await host.click();
  await team.getByRole('alert').filter({hasText:'主机供给尚未完成验收'}).waitFor();
  expect(await useTeam.isEnabled()).toBe(true);
  await useTeam.click();
  await expect.poll(()=>useTeam.getAttribute('aria-pressed')).toBe('true');
  const waitOption=team.getByRole('checkbox',{name:/无可用供给就排队等待/});
  expect(await waitOption.count()).toBe(0);
  expect(waitPreferences.size).toBe(0);
  await team.getByRole('button',{name:'本机额度'}).click();
  await expect.poll(()=>team.getByRole('button',{name:'本机额度'}).getAttribute('aria-pressed')).toBe('true');
  rejectHost=false;
  await host.click();
  expect(writes.at(-1)).toEqual({mode:'owner-brain',deviceId:mini,revision:4});
  removed=true;miniPolicy={mode:'group-pool',poolId:otherPool,brainId:null,revision:8,state:'active'};
  const detachedUrl=new URL(page.url());detachedUrl.searchParams.set('device',mini);await page.goto(detachedUrl.href);
  await page.getByRole('button',{name:'本机额度'}).click();
  expect(writes.at(-1)).toEqual({mode:'personal',deviceId:mini,revision:8});
  await page.getByRole('status').filter({hasText:'本机额度'}).waitFor();
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth+2)).toBe(true);
 }finally{await browser.close();await vite.close();}
},50000);
