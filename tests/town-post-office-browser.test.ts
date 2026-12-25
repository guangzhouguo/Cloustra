import {afterAll,beforeAll,it,expect} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {join} from 'node:path';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const account=(id:string)=>({id,address:id===a?'alice@example.test':'bob@example.test',label:id===a?'Alice':'Bob',provider:'qq',agentEnabled:false,status:'ready',authMethod:'password',revision:1});
const message=(id:string)=>({id:'message:1',folderId:'INBOX',subject:id===a?'Alice only':'Bob only',from:[{address:'sender@example.test'}],to:[],date:null,unread:true,flagged:false,hasAttachments:false,size:10,text:id===a?'Alice late body':'Bob body',attachments:[]});
let vite:ViteDevServer,browser:Browser,url:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();url=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/town-post-office.html`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
async function fixture(page:Page,empty=false,oldHost=false){
 page.setDefaultTimeout(7000);const state={accounts:empty?[]:[account(a),account(b)],hold:false};const requests:string[]=[],writes:string[]=[];let release=()=>{},started=()=>{};const gate=new Promise<void>(r=>release=r),bodyStarted=new Promise<void>(r=>started=r);
 await page.route('**/api/**',async route=>{const req=route.request(),u=new URL(req.url()),path=u.pathname;requests.push(path);if(req.method()!=='GET')writes.push(path);
  if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[],sessions:[],observedAt:'now',sync:{available:true}}});
  if(path==='/api/workspace/town-layout'){if(oldHost&&u.searchParams.has('postOffice'))return route.fulfill({status:400,json:{error:'Unknown query'}});return route.fulfill({json:{revision:0,layout:null}});}
  if(path==='/api/workspace/town-room-layout'){if(oldHost&&u.searchParams.has('postOffice'))return route.fulfill({status:400,json:{error:'Unknown query'}});return route.fulfill({json:{revision:0,layout:{}}});}
  if(path==='/api/mail/capabilities')return route.fulfill({json:{available:true,canConfigure:true,oauth:{google:false,microsoft:false},providers:[{id:'qq',name:'QQ 邮箱',help:'合成测试',imap:{},smtp:{}}]}});
  if(path==='/api/mail/accounts'){if(req.method()==='POST'){state.accounts=[account(a)];return route.fulfill({json:account(a)});}return route.fulfill({json:{accounts:state.accounts}});}
  if(path===`/api/mail/accounts/${a}`&&req.method()==='DELETE'){state.accounts=state.accounts.filter(v=>v.id!==a);return route.fulfill({json:{ok:true}});}
  const id=path.includes(a)?a:b;
  if(path.endsWith('/flags'))return route.fulfill({json:{ok:true}});
  if(path.endsWith('/folders'))return route.fulfill({json:{items:[{id:'INBOX',name:'收件箱',role:'inbox',unread:1}]}});
  if(path.endsWith('/messages'))return route.fulfill({json:{items:[message(id)],cursor:null,source:'server',syncedAt:'2026-11-08T00:00:00Z'}});
  if(path.includes('/messages/')){if(id===a&&state.hold){started();await gate;}return route.fulfill({json:message(id)});}
  return route.fulfill({status:404,json:{error:'synthetic route not implemented'}});
 });return {state,requests,writes,release,bodyStarted};
}
it.each([1440,390])('uses the town toolbar space for mail and keeps the way back at %spx',async width=>{
 const page=await browser.newPage({viewport:{width,height:800}});
 try{
  await fixture(page);await page.goto(url);
  // The workbench gives the town the space below the desktop or phone header.
  await page.addStyleTag({content:'#root{height:calc(100dvh - 54px)}'});
  await page.getByRole('button',{name:'进入 邮局',exact:true}).click();
  await page.getByText('Alice only',{exact:true}).waitFor();
  for(const english of [false,true]){
   if(english)await page.evaluate(()=>(window as unknown as {changeInterfaceLanguage:(lang:string)=>Promise<void>}).changeInterfaceLanguage('en'));
   const back=page.getByRole('button',{name:english?'Back to Town':'返回小镇',exact:true});
   await back.waitFor();
   if(process.env.BUTLER_MAIL_QA_DIR)await page.screenshot({path:join(process.env.BUTLER_MAIL_QA_DIR,`compact-${width}-${english?'en':'zh'}.png`)});
   expect(await page.getByRole('navigation',{name:english?'Town view':'城镇视图'}).count()).toBe(0);
   expect(await page.getByRole('button',{name:english?'Refresh town directory':'刷新城镇目录'}).count()).toBe(0);
   expect(await page.getByRole('button',{name:english?'Refresh mail':'刷新邮箱',exact:true}).isVisible()).toBe(true);
   const space=await page.locator('.town-post-office').evaluate(el=>{
    const area=el.parentElement!,town=area.getBoundingClientRect(),mail=el.getBoundingClientRect();
    return {top:mail.top-town.top,bottom:town.bottom-mail.bottom,overflow:area.scrollWidth-area.clientWidth};
   });
   if(width>700)expect(space.top).toBeLessThanOrEqual(10);
   expect(space.bottom).toBeGreaterThanOrEqual(0);
   expect(space.bottom).toBeLessThanOrEqual(12);
   expect(space.overflow).toBe(0);
   if(english)await back.click();
  }
  await page.getByRole('button',{name:'My Office',exact:true}).first().waitFor();
 }finally{await page.close();}
},30000);
it.each([1440,390])('enters the post office and isolates account rooms at %spx, including late responses and removal',async width=>{
 const page=await browser.newPage({viewport:{width,height:900}});try{const f=await fixture(page);await page.goto(url);await page.getByRole('button',{name:'进入 邮局',exact:true}).click();
 await page.getByRole('heading',{name:'邮局',exact:true}).waitFor();
 const mailboxes=page.getByRole('combobox',{name:'邮箱账号'}),list=page.getByRole('region',{name:'邮件列表'});
 await list.getByText('Alice only',{exact:true}).waitFor();
 expect(await mailboxes.inputValue()).toBe(a);
 expect(await page.getByRole('button',{name:'安排已有项目'}).count()).toBe(0);
 expect(f.requests.filter(p=>p.includes('/messages/'))).toEqual([]);
 expect(await page.getByText('Bob only',{exact:true}).count()).toBe(0);
 if(process.env.BUTLER_MAIL_QA_DIR)await page.screenshot({path:join(process.env.BUTLER_MAIL_QA_DIR,`post-office-${width}.png`)});
 f.state.hold=true;await list.getByText('Alice only',{exact:true}).click();await f.bodyStarted;
 await mailboxes.selectOption(b);await list.getByText('Bob only',{exact:true}).waitFor();f.release();
 await list.getByText('Bob only',{exact:true}).click();await page.getByText('Bob body',{exact:true}).waitFor();
 await expect.poll(()=>f.writes).toContain(`/api/mail/accounts/${b}/messages/message%3A1/flags`);
 expect(await page.getByText('Alice late body',{exact:true}).count()).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByRole('button',{name:'返回小镇',exact:true}).click();
 await page.getByRole('button',{name:'进入 邮局',exact:true}).click();
 await list.getByText('Bob only',{exact:true}).waitFor();
 expect(await page.evaluate(()=>[sessionStorage,localStorage].some(s=>Object.values(s).some(x=>/example.test|Bob body|Alice only/.test(x))))).toBe(false);
 await mailboxes.selectOption(a);await list.getByText('Alice only',{exact:true}).waitFor();
 await page.getByRole('button',{name:'账号设置',exact:true}).click();page.once('dialog',d=>d.accept());
 await page.getByRole('button',{name:'移除邮箱连接',exact:true}).click();await list.getByText('Bob only',{exact:true}).waitFor();
 expect(await mailboxes.locator('option').count()).toBe(1);expect(await mailboxes.inputValue()).toBe(b);
 await page.getByRole('button',{name:'返回小镇',exact:true}).click();await page.getByRole('button',{name:'进入 邮局',exact:true}).waitFor();expect(f.writes).toEqual([`/api/mail/accounts/${b}/messages/message%3A1/flags`,`/api/mail/accounts/${a}`]);
 }finally{await page.close();}
},30000);
it('offers account creation from the empty post office without creating any project',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});try{const f=await fixture(page,true);await page.goto(url);await page.getByRole('button',{name:'进入 邮局',exact:true}).click();await page.getByText('邮局还没有邮箱房间',{exact:true}).waitFor();await page.getByRole('button',{name:'添加邮箱',exact:true}).click();await page.getByRole('dialog',{name:'连接邮箱',exact:true}).waitFor();
  await page.getByText('高级设置 · 连接邮件客户端',{exact:true}).click();
  await page.getByLabel('邮箱地址',{exact:true}).fill('alice@example.test');await page.getByLabel('客户端授权码',{exact:true}).fill('abcdefghijklmnop');await page.getByRole('button',{name:'连接账号',exact:true}).click();await page.getByText('Alice only',{exact:true}).waitFor();expect(await page.getByRole('combobox',{name:'邮箱账号'}).inputValue()).toBe(a);expect(f.writes).toEqual(['/api/mail/accounts']);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},20000);
it('keeps ordinary building controls enabled and postal layout controls disabled on an older host',async()=>{
 const page=await browser.newPage();try{
  const f=await fixture(page,false,true);await page.goto(url);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('编辑建筑').click();
  await expect.poll(()=>button('移动建筑 AI中心').isEnabled(),{timeout:7000}).toBe(true);
  expect(await button('修改建筑名称 AI中心').isEnabled()).toBe(true);
  expect(await button('移动建筑 邮局').isDisabled()).toBe(true);
  expect(await button('修改建筑名称 邮局').count()).toBe(0);
  await button('完成编辑').click();
  await button('进入 邮局').click();
  await page.getByRole('heading',{name:'邮局',exact:true}).waitFor();
  expect(f.writes).not.toContain('/api/workspace/town-layout');
 }finally{await page.close();}
},20000);
it('honors a controlled account change while the previous reader response is pending',async()=>{
 const page=await browser.newPage();try{const f=await fixture(page);await page.goto(url+'?controlled');await page.getByText('Alice only',{exact:true}).waitFor();f.state.hold=true;await page.getByText('Alice only',{exact:true}).click();await f.bodyStarted;await page.getByRole('button',{name:'测试换到 Bob',exact:true}).click();await page.getByText('Bob only',{exact:true}).waitFor();f.release();await page.getByText('Bob only',{exact:true}).click();await page.getByText('Bob body',{exact:true}).waitFor();expect(await page.getByText('Alice late body',{exact:true}).count()).toBe(0);
 }finally{await page.close();}
},20000);
