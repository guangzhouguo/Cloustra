import {afterAll,beforeAll,expect,it} from 'vitest';
import {chromium,type Browser} from 'playwright-core';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {randomUUID} from 'node:crypto';
import {PhoneDevices} from '../src/server/phone-devices';
import {phoneRoutes} from '../src/server/phone-routes';
import type {PublicAccess} from '../src/server/public-access';
let server:Server,browser:Browser,url:string;
const phone={id:randomUUID(),name:'测试 Android',proof:'ab'.repeat(32)},account=randomUUID(),phoneSession=randomUUID();
const db=new PhoneDevices(':memory:',async()=>({action:'status',reply:''}));
beforeAll(async()=>{
 const app=express();
 app.use((req,res,next)=>{
  res.locals.accessMode='public';res.locals.publicSession={id:req.header('x-fixture-login')||'desktop',csrfToken:'fixture-token'};
  if(req.method==='POST'&&req.header('X-Butler-Token')!=='fixture-token')return res.sendStatus(403);
  next();
 });
 const access={accountIdentity:(id:string)=>id==='legacy'?null:{accountId:id==='other'?'other':account,sessionId:id}} as PublicAccess;
 app.use('/api/phone-devices',phoneRoutes(db,access));
 app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>{res.status(error.status??400).json({error:error.message});});
 server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/phone-devices';
 browser=await chromium.launch({channel:'chrome',headless:true});
});
afterAll(async()=>{await browser?.close();server?.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));db.close();});
it('takes a chat command through the signed-in phone queue and displays its actual receipt',async()=>{
 const page=await browser.newPage();
 const post=(path:string,body:unknown)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token','x-fixture-login':phoneSession},body:JSON.stringify(body)});
 try{
  expect((await fetch(url,{headers:{'x-fixture-login':'legacy'}})).status).toBe(403);
  expect((await post('/enroll',phone)).status).toBe(200);
  expect(await (await fetch(url,{headers:{'x-fixture-login':'other'}})).json()).toMatchObject({phones:[]});
  await page.goto(url+'/'+phone.id+'/conversation');
  await page.getByRole('heading',{name:phone.name}).waitFor();
  const rename='/'+phone.id+'/name';
  expect((await fetch(url+rename,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Denied'})})).status).toBe(403);
  expect((await post(rename,{name:'工作手机'})).status).toBe(200);
  await page.getByRole('heading',{name:'工作手机'}).waitFor();
  expect((await post(rename,{name:null})).status).toBe(200);
  await page.getByRole('heading',{name:phone.name}).waitFor();
  await page.getByRole('button',{name:'查手机电量'}).click();
  await page.getByText('等待手机执行…').waitFor();
  const task=(await (await post('/'+phone.id+'/poll',{proof:phone.proof})).json()).task;
  expect(task.action).toBe('status');
  const reply='手机电量 73%，使用电池。';expect((await post('/'+phone.id+'/receipt',{proof:phone.proof,requestId:task.id,ok:true,text:reply})).status).toBe(200);
  await page.getByText(reply).waitFor();await page.reload();await page.getByText(reply).waitFor();
 }finally{await page.close();}
},15000);

it('uses live app grants, summaries and a confirmed calendar draft without touching other phones',async()=>{
 const page=await browser.newPage({viewport:{width:1100,height:750}});
 const handset={...phone,id:randomUUID(),name:'安卓工作手机'};
 const rail={id:'com.MobileTicket',name:'铁路 12306',stamp:'1',version:'8'};
 const calendar={...rail,id:'example.agenda',name:'手机日历',calendar:true};
 const path='/'+handset.id;
 const post=(route:string,body:unknown,session:string=phoneSession)=>fetch(url+route,{method:'POST',headers:{
  'Content-Type':'application/json','X-Butler-Token':'fixture-token','x-fixture-login':session},body:JSON.stringify(body)});
 const catalog={proof:phone.proof,catalog:{summaries:true,rail:true,apps:[rail,calendar,{...rail,id:'test.fake',name:'<b>恶意标签</b>'}]}};
 const poll=async()=>(await (await post(path+'/poll',{proof:phone.proof})).json()).task;
 const click=(name:string)=>page.getByRole('button',{name,exact:true}).first().click();
 const errors:string[]=[];page.on('pageerror',err=>errors.push(err.message));
 try{
  expect((await post('/enroll',handset)).status).toBe(200);
  expect((await post(path+'/catalog',catalog,'desktop')).status).toBe(403);
  expect((await post(path+'/catalog',catalog)).status).toBe(200);
  await page.goto(url+path+'/conversation');
  await page.getByRole('heading',{name:handset.name}).waitFor();
  await click('手机应用');
  expect(await page.locator('#list b b').count()).toBe(0);
  expect(await page.locator('#list .row').count()).toBe(3);
  await click('应用授权');
  for(const [target,permission] of [[rail,'summary'],[calendar,'open']] as const){
   const reply=page.waitForResponse(r=>r.url().endsWith('/desk'));
   await page.getByLabel(target.name+' · '+target.id+' 授权').selectOption(permission);
   expect((await reply).ok()).toBe(true);
   await page.waitForFunction(()=>!document.querySelector('select[data-permission]:disabled'));
  }
  await click('新任务');await click('查明天的高铁');
  await page.getByText('等待手机执行…',{exact:true}).waitFor();
  const task=await poll();
  expect(task).toMatchObject({action:'app_train',targets:[rail]});
  const event={train:'D215',departure:Date.now()+86400000,origin:'上海虹桥',destination:'杭州东'};
  expect((await post(path+'/receipt',{proof:phone.proof,requestId:task.id,ok:true,text:JSON.stringify(event)})).ok).toBe(true);
  await page.getByText('上海虹桥',{exact:true}).waitFor();
  await page.getByLabel('提前时间').selectOption('30');
  expect(await poll()).toBeNull();
  await page.setViewportSize({width:360,height:760});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await click('确认预填日历');
  await page.getByText('等待手机执行…',{exact:true}).waitFor();
  const next=await poll();
  expect(next).toMatchObject({action:'app_calendar',event,source:task.id,lead:30,targets:[calendar]});
  await page.getByText('待手机确认',{exact:true}).waitFor();
  await click('执行步骤');
  await page.locator('#flow').getByText(/等待本机确认/).waitFor();
  await click('暂停接收任务');
  await page.getByText('继续接收',{exact:true}).waitFor();
  expect(await poll()).toBeNull();
  await click('任务记录');
  expect(await page.locator('#records button').count()).toBe(2);
  expect(errors).toEqual([]);
 }finally{await page.close();}
},30000);
