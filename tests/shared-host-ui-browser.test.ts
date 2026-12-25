import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('selects a contributing account, displays the shared host as a pool and returns to local',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const account=crypto.randomUUID(),donor=crypto.randomUUID(),device=crypto.randomUUID(),head=crypto.randomUUID(),pool=crypto.randomUUID();
  let policy:any={mode:'personal',brainId:null,deviceId:device,state:'active',revision:0};const writes:any[]=[];
  const group={id:pool,poolId:pool,name:'Shared host',chatPool:true,ownerAccountId:donor,threadId:pool,members:[{id:account,name:'Consumer'},{id:donor,name:'Contributor'}]};
  await page.route('**/api/account/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;let json:unknown;
   if(path.endsWith('/session'))json={account:{id:account,username:'fixture',brainId:device,activation:'active'},csrfToken:'fixture',hosts:[{id:device,name:'Consumer device'}]};
   else if(path.endsWith('/social/state'))json={me:{id:account,name:'Consumer',code:'fixture'},friends:[],requests:[],invitations:[],conversations:[],blocked:[],version:1};
   else if(path.endsWith('/fuel/groups'))json=[group];
   else if(path.endsWith('/fuel/resources'))json={hosts:[{id:device,name:'Consumer device'}],resources:[]};
   else if(path.endsWith('/fuel/account'))json={account:null,limits:[],usageError:null};
   else if(path.endsWith('/requests'))json=[];
   else if(path.endsWith('/fuel/pools/'+pool))json={resources:[{resource:{id:crypto.randomUUID(),ownerAccountId:donor,hostId:head,kind:'owner-subscription',memberAccess:true,revision:1},grant:{state:'enabled',revision:1},status:'verification-required',models:[],capacity:0}],source:{policy,deviceId:device,inherited:false,application:'applied',sharedHostRouting:true,targets:[{providerAccountId:donor,brainId:head,ready:true}],ready:true,selectable:true}};
   else if(path.endsWith('/inference-policy')&&req.method()==='POST'){
    const input=req.postDataJSON();writes.push(input);
    policy={mode:input.mode==='group-pool'?'owner-brain':input.mode,deviceId:device,brainId:input.mode==='group-pool'?head:null,state:'active',revision:policy.revision+1,...input.mode==='group-pool'?{sharedHost:{poolId:pool,providerAccountId:donor,authorizationId:crypto.randomUUID(),consumerEpoch:'one',providerEpoch:'two'}}:{}};json=policy;
   }else return route.fulfill({status:404,json:{error:'fixture route absent'}});
   await route.fulfill({json});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/account-social.html?device='+device+'#fuel');
  await page.getByLabel('群聊或共享额度池',{exact:true}).selectOption(pool);
  const region=page.getByRole('region',{name:'Shared host共享资源'});
  await region.getByRole('button',{name:'使用此成员额度',exact:true}).click();
  await expect.poll(()=>writes.at(-1)?.providerAccountId).toBe(donor);
  await expect.poll(()=>region.getByRole('button',{name:'群聊额度池',exact:true}).getAttribute('aria-pressed')).toBe('true');
  expect(await region.getByRole('button',{name:'主机额度',exact:true}).getAttribute('aria-pressed')).toBe('false');
  await region.getByRole('button',{name:'本机额度',exact:true}).click();
  await expect.poll(()=>writes.at(-1)?.mode).toBe('personal');
  await expect.poll(()=>region.getByRole('button',{name:'本机额度',exact:true}).getAttribute('aria-pressed')).toBe('true');
 }finally{await browser.close();await vite.close();}
},20000);
