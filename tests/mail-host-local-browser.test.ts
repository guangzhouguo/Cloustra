import sharp from 'sharp';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {bindWorkspaceLive} from '../src/server/workspace-live-socket';
import {expect,it,beforeAll,afterAll,vi} from 'vitest';
import {chromium,type Browser,type Page} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer,type ViteDevServer} from 'vite';
import {MailService} from '../src/server/mail/service';
import type {InboxSink,MailTransport} from '../src/server/mail/types';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {createMailHandlers} from '../src/server/remote/mail';
import {executableHandlers} from '../src/server/remote/domain';
import {matchRemoteCall} from '../src/shared/remote/registry';

let browser:Browser,vite:ViteDevServer,origin:string;
beforeAll(async()=>{
 vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});
 await vite.listen();
 origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
// Chrome can take longer to reap its renderer processes on a busy host.
afterAll(async()=>{await Promise.all([browser?.close(),vite?.close()]);},90000);

async function withHost(test:(f:{service:MailService;client:(width:number,town?:boolean)=>Promise<Page>;requests:string[];inbox:()=>InboxSink;remote:ReturnType<typeof vi.fn>})=>Promise<void>){
 const dir=await mkdtemp(join(tmpdir(),'mail-local-browser-'));
 const remote=vi.fn(async()=>{throw Error('Provider offline');});
 let sink:InboxSink;
 const transport:MailTransport={verify:async()=>{},folders:remote,messages:remote,message:remote,send:remote,flags:async()=>{},attachment:remote,close:async()=>{},
  async watchInbox(_,value){sink=value;await new Promise<void>(done=>value.signal.addEventListener('abort',()=>done(),{once:true}));},
 };
 const service=new MailService({dataDir:dir,transport,vault:{available:async()=>true,put:async()=>{},replace:async()=>{},get:async()=>({password:'synthetic'}),remove:async()=>{}}});
 const dispatch=createRemoteDispatcher(executableHandlers(createMailHandlers(service)));
 const requests:string[]=[],pages:Page[]=[];
 const client=async(width:number,town=false)=>{
  const page=await browser.newPage({viewport:{width,height:850}});pages.push(page);
  page.setDefaultTimeout(5500);
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin!==origin)return route.abort();
   if(!url.pathname.startsWith('/api/'))return route.continue();
   const path=url.pathname+url.search;
   requests.push(path);
   if(town&&url.pathname.startsWith('/api/workspace/town-'))return route.fulfill({json:{revision:0,layout:path.includes('room')?{}:null}});
   if(town&&url.pathname==='/api/workspace/directory')return route.fulfill({json:{projects:[],sessions:[],observedAt:'now',sync:{available:true}}});
   const call=matchRemoteCall(req.method(),path,req.postData()?req.postDataJSON():undefined);
   if(!call)return route.fulfill({status:404,body:'{}'});
   const result=await dispatch(call,{accessMode:'public',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});
   await route.fulfill({status:result.status,json:result.kind==='json'?result.body:{}});
  });
  await page.goto(origin+(town?'/tests/fixtures/town-post-office.html':'/tests/fixtures/mail-workspace.html'),{timeout:20000});
  // Modern hosts open the prepared inbox directly. There is no archive toggle.
  return page;
 };
 try{await test({service,requests,client,inbox:()=>sink,remote});}
 finally{await Promise.all(pages.map(p=>p.close()));await service.close();await rm(dir,{recursive:true,force:true});}
}

it('opens prepared SQL messages on phone and desktop without opening provider messages or per-letter reads',()=>withHost(async({service,client,remote,requests})=>{
 const row={key:'qq-test-ab',subject:'归档测试',from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false};
 const address='library@qq.com';
 service.webArchive.save({address,provider:'qq',folder:'收件箱',total:1220,rows:[row],message:{key:row.key,subject:row.subject,from:row.from,date:row.date,text:'主机数据库中的完整正文',attachments:[]}});
 for(const width of [390,1280]){
  const page=await client(width);
  await page.getByText(row.subject,{exact:true}).click();
  await page.getByText('主机数据库中的完整正文',{exact:true}).waitFor();
  expect(await page.locator('.mail-host-site').count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole('button',{name:'返回邮件列表'}).click();
  await page.context().setOffline(true);
  await page.getByText(row.subject,{exact:true}).click();
  await page.getByText('主机数据库中的完整正文',{exact:true}).waitFor();
  expect(await page.evaluate(()=>[localStorage,sessionStorage].some(store=>Object.values(store).some(s=>s.includes('归档测试')||s.includes('library@qq.com'))))).toBe(false);
 }
 expect(remote).not.toHaveBeenCalled();
 expect(requests.filter(x=>x.includes('/tabs/open')||x.includes('/messages/'))).toEqual([]);
 expect(requests.filter(x=>x.endsWith('?prepared=true'))).toHaveLength(2);
}),30000);

it('keeps the inbox readable when the host login expires and offers the selected host for recovery',()=>withHost(async({service,client,requests})=>{
 const row={key:'qq-saved-test',subject:'已保存的来信',from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false};
 service.webArchive.save({address:'library@qq.com',provider:'qq',folder:'收件箱',rows:[row],
  message:{...row,text:'上次同步的完整正文',attachments:[]}});
 let status:'login'|'mismatch'|'ready'|'offline'='login';
 service.webInbox={state:()=>status,recheck:()=>{}};
 const page=await client(390,true);
 await page.getByRole('button',{name:'进入 邮局',exact:true}).click({timeout:15000});
 const notice=page.locator('.mail-host-recovery');
 const refresh=page.getByRole('button',{name:'刷新邮箱',exact:true});
 await notice.getByText('主机上的邮箱需要登录。当前显示已保存的邮件。').waitFor();
 await page.getByText(row.subject,{exact:true}).click();
 await page.getByText('上次同步的完整正文',{exact:true}).waitFor();
 await page.getByRole('button',{name:'返回邮件列表'}).click();
 status='ready';await refresh.click();
 await notice.waitFor({state:'detached'});
 status='offline';await refresh.click();
 await notice.getByText('主机暂时无法同步，当前显示已保存的邮件。').waitFor();
 status='mismatch';await refresh.click();
 await notice.getByText('主机登录的邮箱与当前账号不符。当前显示已保存的邮件。').waitFor();
 expect(requests.filter(x=>x.includes('/tabs/open'))).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.evaluate('window.changeInterfaceLanguage("en")');
 await notice.getByRole('button',{name:'Sign in on the selected host'}).click();
 await page.locator('.mail-host-site').waitFor();
}),30000);

it('shows saved QQ body counts and never loads an unread summary through the web browser',()=>withHost(async({service,client,requests})=>{
 const rows=Array.from({length:20},(_,i)=>({key:'qq-backlog-'+i,subject:'未读测试 '+i,from:'图书馆',date:'周三',preview:'摘要',unread:true,hasAttachments:false}));
 service.webArchive.save({address:'library@qq.com',provider:'qq',folder:'收件箱',total:42,rows,
  message:{...rows[0],text:'已保存正文',attachments:[]}});
 const page=await client(390);
 await page.getByText('未读测试 0',{exact:true}).click();
 await page.locator('.mail-reader').getByText('已保存正文',{exact:true}).waitFor();
 await vi.waitFor(()=>expect(service.webArchive.read(service.webArchive.list()[0].id).rows[0].unread).toBe(false));
 await page.getByRole('button',{name:'返回邮件列表'}).click();
 await page.getByText('未读测试 1',{exact:true}).click();
 await page.locator('.mail-reader').getByText(/保留未读状态/).waitFor({timeout:3000});
 expect(service.webArchive.read(service.webArchive.list()[0].id).rows[1].unread).toBe(true);
 expect(await page.getByRole('button',{name:'重试读取正文'}).count()).toBe(0);
 await page.getByRole('button',{name:'返回邮件列表'}).click();
 await page.getByText(/主机已存正文 1\/20/).waitFor({timeout:3000});
 expect(requests.filter(x=>x.includes('/tabs/open'))).toEqual([]);
}),30000);

for(const source of ['protocol','web'])it('reads committed '+source+' inbox changes on the live event and keeps the chosen letter open on two clients without a provider fetch',()=>withHost(async({service,client,remote,inbox,requests})=>{
 const web=source==='web';
 if(!web)await service.connect({requestId:randomUUID(),input:{provider:'qq',address:'library@qq.com'},password:'synthetic'});
 const listen=new WebSocketServer({host:'127.0.0.1',port:0});
 const listeners=new Set<ReturnType<typeof bindWorkspaceLive>>();
 listen.on('connection',socket=>{
  const notify=bindWorkspaceLive(socket,{
   channel:'state',authorize:()=>({accessMode:'public',csrfToken:'fixture'}),
   readDirectory:async()=>({type:'unchanged',cursor:''}),nativeThread:()=>undefined,
   execute:async()=>{throw Error('No RPC expected');},
  });
  listeners.add(notify);socket.on('close',()=>listeners.delete(notify));
 });
 try{
 await once(listen,'listening');
 const address=listen.address();
 if(typeof address!=='object'||!address)throw Error('Expected a local socket');
 const notify=()=>{for(const send of listeners)send({type:'workspace.resource',resource:'mail'});};
 service.startInboxSync(notify);
 if(!web)await vi.waitFor(()=>expect(inbox()).toBeDefined());
 const arrive=(n:number)=>{
  if(web){
   const rows=Array.from({length:n},(_,k)=>({key:'gmail-push-'+(n-k),subject:'来信 '+(n-k),from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false}));
   const input={provider:'gmail',address:'library@gmail.com',folder:'收件箱',rows,total:n} as const;
   service.webArchive.save(input);
   service.webArchive.save({...input,message:{...rows[0],text:'测试正文 '+n,attachments:[]}});
   service.mailboxChanged();
   return;
  }
  const items=Array.from({length:n},(_,k)=>({id:'m'+(n-k),folderId:'inbox',from:[],to:[],date:null,subject:'来信 '+(n-k),unread:false,flagged:false,hasAttachments:false,size:30}));
  inbox().save({folders:[{id:'inbox',name:'收件箱',path:'INBOX',role:'inbox',unread:0}],folderId:'inbox',page:{items,cursor:null,source:'server',syncedAt:new Date().toISOString()}});
  inbox().body({...items[0],text:'测试正文 '+n,attachments:[]});
 };
 arrive(1);
 const page=await client(1280);
 await page.getByText('来信 1',{exact:true}).click();
 await page.locator('.mail-reader').getByText('测试正文 1').waitFor();
 // Run the import in the page, outside Vitest's SSR transformer.
 const phone=await client(390);
 await phone.getByText('来信 1',{exact:true}).waitFor();
 await Promise.all([page,phone].map(client=>client.evaluate(`(async()=>{
  const port=${address.port};
  const path='/src/client/workspace-live-client.ts';
  const {attachWorkspaceLive,resourcePushAvailable}=await import(/* @vite-ignore */ path);
  const socket=new WebSocket('ws://127.0.0.1:'+port);
  attachWorkspaceLive(socket,()=> 'fixture');
  await new Promise((resolve,reject)=>{
   socket.onmessage=()=>{if(resourcePushAvailable())resolve();};
   socket.onerror=()=>reject(Error('Loopback WebSocket failed'));
  });
 })()`)));
 await Promise.all([page,phone].map(client=>client.waitForLoadState('networkidle')));
 const listReads=()=>requests.filter(p=>web?p.endsWith('?prepared=true'):p.includes('/messages?')).length;
 const directoryReads=()=>requests.filter(p=>p==='/api/mail/accounts').length;
 const before=listReads(),dirs=directoryReads();
 for(let i=0;i<6;i++)notify();
 await page.waitForTimeout(450);
 expect(listReads()).toBe(before);
 expect(directoryReads()-dirs).toBe(2);
 arrive(2);
 await phone.getByText('来信 2',{exact:true}).waitFor();
 await page.getByText('来信 2',{exact:true}).waitFor({state:web?'attached':'visible'});
 expect(await page.locator('.mail-reader').getByText('测试正文 1').isVisible()).toBe(true);
 if(web)await page.getByRole('button',{name:'返回邮件列表'}).click();
 await page.getByText('来信 2',{exact:true}).click();
 await page.locator('.mail-reader').getByText('测试正文 2').waitFor();
 await phone.getByText('来信 2',{exact:true}).click();
 await phone.locator('.mail-reader').getByText('测试正文 2').waitFor();
 expect(listReads()).toBe(before+2);
 expect(remote).not.toHaveBeenCalled();
 }finally{
  for(const client of listen.clients)client.terminate();
  await new Promise<void>(resolve=>listen.close(()=>resolve()));
 }
}),30000);


it('discards stale bodies when a refreshed archive reuses a summary key',()=>withHost(async({service,client})=>{
 const row={key:'qq-test-ab',subject:'测试归档',from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false};
 const inbox={address:'library@qq.com',provider:'qq',folder:'收件箱',total:1} as const;
 service.webArchive.save({...inbox,rows:[row],message:{key:row.key,subject:row.subject,from:row.from,date:row.date,text:'旧正文',attachments:[]}});
 const page=await client(1280);
 await page.getByText(row.subject,{exact:true}).click();
 await page.getByText('旧正文',{exact:true}).waitFor();
 service.webArchive.save({...inbox,rows:[{...row,preview:'新摘要'}]});
 await page.getByRole('button',{name:'刷新邮箱',exact:true}).click();
 await page.locator('.mail-messages').getByText(/新摘要/).waitFor();
 expect(await page.getByText('旧正文',{exact:true}).count()).toBe(0);
 await page.getByText(row.subject,{exact:true}).click();
 await page.locator('.mail-reader').getByText(/这封信目前只有摘要/).waitFor({timeout:12000});
 await page.locator('.mail-reader').getByText(/新摘要/).waitFor();
 expect(await page.locator('.mail-reader .mail-plain').count()).toBe(0);
 expect(await page.getByRole('button',{name:'重试读取正文'}).isVisible()).toBe(true);
}),30000);

it('opens a prepared message while the next SQL page is pending on a narrow screen',()=>withHost(async({service,client,requests})=>{
 const rows=Array.from({length:21},(_,i)=>({key:'gmail-scroll-'+i,subject:'已存邮件 '+i,from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false}));
 const folder={address:'library@gmail.com',provider:'gmail',folder:'Inbox',rows,total:rows.length} as const;
 for(const row of rows)service.webArchive.save({...folder,message:{...row,text:'完整正文 '+row.key,attachments:[]}});
 const page=await client(390);
 const list=page.locator('.prepared-inbox .mail-list');
 await list.getByText('已存邮件 19',{exact:true}).waitFor();
 const cursor=/\/api\/mail\/web-rooms\/[^?]+\?cursor=/;
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(cursor,async route=>{await held;await route.fallback();});
 const sent=page.waitForRequest(cursor);
 const body=page.locator('.mail-reader').getByText('完整正文 gmail-scroll-19',{exact:true});
 try{
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight});
  await sent;
  await list.getByText('已存邮件 19',{exact:true}).click({timeout:2000});
  await body.waitFor();
 }finally{release();}
 await list.getByText('已存邮件 20',{exact:true}).waitFor({state:'attached'});
 expect(await body.isVisible()).toBe(true);
 await page.getByRole('button',{name:'返回邮件列表'}).click();
 await list.getByText('已存邮件 20',{exact:true}).waitFor();
 expect(requests.filter(path=>cursor.test(path))).toHaveLength(1);
 expect(requests.filter(path=>path.includes('/messages/'))).toEqual([]);
}),30000);

it('loads older SQL pages on scroll without an open website and reads a body on page three',()=>withHost(async({service,client,requests})=>{
 const rows=Array.from({length:47},(_,i)=>({key:'qq-sql-'+i,subject:'已存来信 '+i,from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false}));
 const input={address:'library@qq.com',provider:'qq',folder:'收件箱',total:47} as const;
 service.webArchive.save({...input,rows,message:{...rows[46],text:'末封的正文',attachments:[]}});
 for(const width of [390,1280]){
  const page=await client(width);
  const list=page.locator('.mail-list'),status=list.getByRole('status');
  await status.filter({hasText:'20 / 47'}).waitFor();
  const pageQueries=()=>requests.filter(path=>path.includes('/web-rooms/')&&path.includes('?cursor=')).length;
  const start=pageQueries();
  for(const [i,n] of [40,47].entries()){
   await list.evaluate(el=>{el.scrollTop=el.scrollHeight});
   await status.filter({hasText:n+' / 47'}).waitFor();
   expect(pageQueries()).toBe(start+i+1);
  }
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight});
  await list.getByText('已存来信 46',{exact:true}).click();
  await page.locator('.mail-reader').getByText('末封的正文').waitFor();
  expect(await page.locator('.mail-host-site').count()).toBe(0);
  const before=requests.length;
  service.webArchive.save({...input,rows,message:{...rows[0],text:'刚同步的正文',attachments:[]}});
  await page.getByRole('button',{name:'刷新邮箱',exact:true}).click();
  await vi.waitFor(()=>expect(pageQueries()).toBe(start+4),{timeout:4000});
  expect(requests.slice(before).filter(x=>x.includes('cursor=')&&x.includes('prepared=true'))).toEqual([]);
  expect(await page.locator('.mail-reader').getByText('末封的正文').isVisible()).toBe(true);
 }
}),30000);

it('treats a legacy QQ advertisement collection as a group instead of offering to read a missing body',()=>withHost(async({service,client,requests})=>{
 const row={key:'qq-test-ab',subject:'图书馆, 交通, 取件通知',from:'广告邮件 12',date:'12/5',preview:'',unread:true,hasAttachments:false};
 service.webArchive.save({address:'library@qq.com',provider:'qq',folder:'收件箱',total:1220,rows:[row]});
 const page=await client(1280);
 await page.locator('.mail-messages').getByText(row.from).waitFor();
 expect(await page.locator('.mail-messages').getByText(/邮件分组/).count()).toBe(1);
 expect(await page.locator('.mail-messages').getByText(/仅摘要/).count()).toBe(0);
 expect(requests.some(path=>path.includes('/messages/'))).toBe(false);
}),20000);

it('offers a pinned QQ IMAP setup only in settings and opens the linked inbox on a second client',()=>withHost(async({service,client,requests})=>{
 const address='library@qq.com';
 const row={key:'qq-test-ab',subject:'同名提醒',from:'资料室',date:'10/31',preview:'摘要',unread:true,hasAttachments:false};
 const room=service.webArchive.save({address,provider:'qq',folder:'收件箱',total:1,rows:[row]});
 const page=await client(390);
 const manage=page.locator('.mail-manage');
 await manage.waitFor();
 expect(await page.getByText('配置 QQ 邮箱 IMAP').count()).toBe(0);
 await manage.click();
 await page.getByRole('button',{name:'配置 QQ 邮箱 IMAP'}).click();
 const dialog=page.getByRole('dialog',{name:'连接邮箱'});
 const email=dialog.getByLabel('邮箱地址',{exact:true});
 expect(await email.inputValue()).toBe(address);
 expect(await email.isEditable()).toBe(false);
 expect(await dialog.getByRole('checkbox').isChecked()).toBe(false);
 await dialog.getByLabel('客户端授权码',{exact:true}).fill('abcd efgh ijkl mnop');
 await dialog.getByRole('button',{name:'连接账号'}).click();
 await vi.waitFor(async()=>expect(await service.accounts()).toMatchObject([{provider:'qq',address,agentEnabled:false}]));
 await dialog.waitFor({state:'hidden'});
 const next=await client(1280);
 const select=next.locator('.mail-accountbar select');
 await select.selectOption({value:'archive:'+room.id});
 await next.evaluate("import('/src/client/language.ts').then(m=>m.applyViewLanguage('en'))");
 await next.locator('.mail-manage').click();
 await next.getByRole('button',{name:'Open IMAP inbox'}).click();
 expect(await select.inputValue()).toBe((await service.accounts())[0].id);
 expect(await service.accounts()).toHaveLength(1);
 expect(requests.some(path=>path.includes('/tabs/open'))).toBe(false);
}),30000);

it('upgrades one QQ web room to automatic delivery and reads same-title messages from SQL on a second device',()=>withHost(async({service,client,remote,inbox,requests})=>{
 const address='library@qq.com';
 const row={key:'qq-test-ab',subject:'同名提醒',from:'资料室',date:'10/31',preview:'摘要',unread:true,hasAttachments:false};
 service.webArchive.save({address,provider:'qq',folder:'收件箱',total:3,rows:[row]});
 service.startInboxSync(vi.fn());
 const page=await client(390);
 expect(await page.getByRole('button',{name:'开启自动收信'}).count()).toBe(0);
 await page.getByRole('button',{name:'连接邮箱'}).click();
 const dialog=page.getByRole('dialog',{name:'连接邮箱'});
 await dialog.getByText('高级设置 · 连接邮件客户端').click();
 await dialog.getByLabel('邮箱地址',{exact:true}).fill(address);
 await dialog.getByLabel('客户端授权码',{exact:true}).fill('abcd efgh ijkl mnop');
 await dialog.getByRole('button',{name:'连接账号'}).click();
 await vi.waitFor(()=>expect(inbox()).toBeDefined(),{timeout:4000});
 const items=Array.from({length:3},(_,i)=>({id:'m'+i,folderId:'inbox',from:[],to:[],date:null,subject:'同名提醒',unread:true,flagged:false,hasAttachments:false,size:30}));
 inbox().save({folders:[{id:'inbox',name:'收件箱',path:'INBOX',role:'inbox',unread:3}],folderId:'inbox',page:{items,cursor:null,source:'server',syncedAt:new Date().toISOString()}});
 items.forEach((item,i)=>inbox().body({...item,text:'完整内容 '+i,attachments:[]}));
 await page.locator('.mail-messages button').nth(1).waitFor();
 expect(await dialog.count()).toBe(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.close();
 const next=await client(1280);
 expect(await service.accounts()).toMatchObject([{provider:'qq',agentEnabled:false,sync:{state:'ready'}}]);
 const messages=next.locator('.mail-messages button');
 await messages.nth(1).click();
 await next.locator('.mail-reader').getByText('完整内容 1',{exact:true}).waitFor();
 expect(await next.locator('.mail-accountbar option').count()).toBe(2);
 expect(await next.locator('.mail-accountbar option').allTextContents()).toContain(address+' · 主机浏览器');
 expect(await next.locator('.mail-accountbar small').textContent()).toContain('自动收信已开启');
 await vi.waitFor(()=>expect(requests.filter(p=>p.endsWith('/m1/flags'))).toHaveLength(1));
 await vi.waitFor(async()=>expect(await service.accounts()).toMatchObject([{inboxSummary:{unread:2}}]));
 expect(requests.some(p=>p.includes('/tabs/open'))).toBe(false);
 expect(remote).not.toHaveBeenCalled();
}),30000);

it('fills the selected archived summary in place after a body arrives from the host',()=>withHost(async({service,client,requests})=>{
 const row={key:'qq-test-ab',subject:'待同步',from:'图书馆',date:'周三',preview:'新摘要',unread:true,hasAttachments:false};
 const input={address:'library@qq.com',provider:'qq',folder:'收件箱',total:1,rows:[row]} as const;
 service.webArchive.save({...input,rows:[row]});
 const page=await client(390);
 await page.getByText(row.subject,{exact:true}).click();
 await page.locator('.mail-reader').getByText(/新摘要/).waitFor();
 service.webArchive.save({...input,rows:[row],message:{...row,text:'主机自动补齐的正文',attachments:[]}});
 await page.getByRole('button',{name:'刷新邮箱',exact:true}).click();
 await page.locator('.mail-reader').getByText('主机自动补齐的正文',{exact:true}).waitFor();
 expect(requests.filter(x=>x.includes('/tabs/open'))).toEqual([]);
 expect(requests.filter(x=>x.includes('/messages/'))).toHaveLength(0);
}),25000);

it('restores Gmail rich content from the host when the open message failed before its body was saved',()=>withHost(async({service,client,remote,inbox,requests})=>{
 await service.connect({requestId:randomUUID(),input:{provider:'gmail',address:'library@gmail.com'},password:'abcdefghijklmnop'});
 service.startInboxSync(()=>{});
 await vi.waitFor(()=>expect(inbox()).toBeDefined());
 const item={id:'gm1',folderId:'inbox',from:[],to:[],date:null,subject:'阅读报告',unread:true,flagged:false,hasAttachments:false,size:30};
 inbox().save({folders:[{id:'inbox',name:'收件箱',path:'INBOX',role:'inbox',unread:1}],folderId:'inbox',page:{items:[item],cursor:null,source:'server',syncedAt:new Date().toISOString()}});
 const page=await client(1280);
 await page.route('**/messages/gm1?*',r=>r.fulfill({status:409,json:{error:'正在保存'}}));
 await page.getByText(item.subject,{exact:true}).click();
 const reader=page.locator('.mail-reader');
 await reader.getByRole('alert').waitFor();
 await page.unroute('**/messages/gm1?*');
 expect(remote).not.toHaveBeenCalled();
 const reads=requests.filter(x=>x.includes('/messages?')).length;
 inbox().body({...item,text:'已同步',html:'<p>已同步</p><a href="https://example.test/report">打开报告</a>',attachments:[]});
 await page.getByRole('button',{name:'刷新邮箱',exact:true}).click();
 const link=reader.frameLocator('iframe').getByRole('link',{name:'打开报告'});
 await link.waitFor();
 expect(await link.getAttribute('href')).toBe('https://example.test/report');
 // A successful flag mutation refreshes the host list once.
 await vi.waitFor(()=>expect(requests.filter(path=>path.endsWith('/flags'))).toHaveLength(1));
 await vi.waitFor(()=>expect(requests.filter(x=>x.includes('/messages?'))).toHaveLength(reads+1));
 expect(remote).not.toHaveBeenCalled();
}),25000);

for(const provider of ['qq','gmail'] as const)it('opens '+provider+' from town with the host and provider offline after warmup',()=>withHost(async({service,client,requests,remote})=>{
 const rows=Array.from({length:20},(_,i)=>({key:provider+'-warm-'+i,subject:'构建通知 '+i,from:'构建服务',date:'周三',preview:'点击查看报告',unread:i===3,hasAttachments:i===5}));
 const address='library@'+provider+'.com';
 const data='data:image/webp;base64,'+(await sharp({create:{width:24,height:24,channels:3,background:'#4976e5'}}).webp().toBuffer()).toString('base64');
 const href='https://github.com/example/project/actions/runs/12345';
 for(const row of rows)service.webArchive.save({address,provider,folder:'收件箱',total:20,rows,
  message:{...row,text:'主机中的构建详情',attachments:[],rich:[
   {kind:'p',children:['主机中的构建详情']},{kind:'link',href,children:['查看构建报告']},
   {kind:'table',children:[{kind:'tbody',children:[{kind:'tr',children:[{kind:'td',children:['全部通过']}]}]}]},
   {kind:'image',alt:'状态图',data},
  ]}});
 const room=service.webArchive.list()[0];
 const page=await client(provider==='qq'?390:1280,true);
 const enter=page.getByRole('button',{name:'进入 邮局',exact:true});
 await enter.waitFor({timeout:15000});
 await page.waitForFunction(`async room=>!!(await import('/src/client/mail/prepared-inbox.ts')).preparedHead(room)`,room,{timeout:7500});
 expect(service.webArchive.read(room.id).rows[3].unread).toBe(true);
 const attempts:string[]=[];
 await page.route('**/api/mail/**',route=>{
  attempts.push(route.request().url());
  return route.fulfill({status:503,json:{}});
 });
 await page.evaluate(()=>document.addEventListener('click',()=>performance.mark('mail-start'),{capture:true,once:true}));
 await enter.click();
 const list=page.locator('.prepared-inbox');
 await list.waitFor();
 const listMs=await page.evaluate(()=>performance.measure('mail-list','mail-start').duration);
 expect(await list.locator('[data-letter]').count()).toBe(20);
 const search=list.getByRole('searchbox');
 await search.fill('构建通知 18');
 expect(await list.locator('[data-letter]').count()).toBe(1);
 await page.evaluate(()=>document.addEventListener('click',()=>performance.mark('body-start'),{capture:true,once:true}));
 await list.getByText('构建通知 18',{exact:true}).click();
 const reader=page.locator('.mail-reader');
 await reader.getByText('全部通过',{exact:true}).waitFor();
 const bodyMs=await page.evaluate(()=>performance.measure('mail-body','body-start').duration);
 expect(await reader.getByRole('link',{name:'查看构建报告'}).getAttribute('href')).toBe(href);
 await expect.poll(()=>reader.getByAltText('状态图').evaluate(e=>(e as HTMLImageElement).naturalWidth)).toBe(24);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await page.getByText('开启自动收信',{exact:true}).count()).toBe(0);
 expect(requests.filter(x=>x.endsWith('?prepared=true'))).toHaveLength(1);
 expect(attempts.filter(x=>x.includes('web-rooms')||x.includes('/messages/'))).toEqual([]);
 await page.evaluate('window.changeInterfaceLanguage("en")');
 await reader.getByRole('button',{name:'Return to the email list'}).click();
 await list.getByPlaceholder('Search loaded messages').waitFor();
 expect(await list.locator('[data-letter]').count()).toBe(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.evaluate('window.changeInterfaceLanguage("zh-CN")');
 await list.getByPlaceholder('搜索已加载的邮件').waitFor();
 expect(await page.locator('.mail-error').count()).toBe(0);
 await page.evaluate(`import('/src/client/api.ts').then(api=>api.clearAccess())`);
 await list.waitFor({state:'detached'});
 expect(await page.evaluate(`import('/src/client/mail/prepared-inbox.ts').then(m=>!!m.preparedRooms())`)).toBe(false);
 expect(remote).not.toHaveBeenCalled();
 console.log(provider+' town click to cached list '+Math.round(listMs)+'ms, cached body '+Math.round(bodyMs)+'ms');
}),35000);

it('switches both prepared inboxes without a provider view or a second trip to the host',()=>withHost(async({service,client,requests})=>{
 for(const provider of ['qq','gmail'] as const){
  const row={key:provider+'-letter',subject:provider+' 通知',from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false};
  service.webArchive.save({address:'library@'+provider+'.com',provider,folder:'收件箱',rows:[row],message:{...row,text:provider+' 已存正文',attachments:[]}});
 }
 const rooms=service.webArchive.list();
 const page=await client(1280,true);
 const enter=page.getByRole('button',{name:'进入 邮局',exact:true});
 await enter.waitFor({timeout:15000});
 const preview=page.locator('.town-post-office[inert] .prepared-inbox [data-letter] button');
 await preview.waitFor({state:'attached',timeout:10000});
 const row=await preview.elementHandle();
 expect(await preview.isVisible()).toBe(false);
 await page.evaluate("import('/src/client/mail/prepared-inbox.ts').then(m=>{window.hasMailHead=room=>!!m.preparedHead(room)})");
 await page.waitForFunction(rooms=>rooms.every((window as unknown as {hasMailHead:(r:unknown)=>boolean}).hasMailHead),rooms,{timeout:6000});
 const attempts:string[]=[];
 await page.route('**/api/**',route=>{
  attempts.push(new URL(route.request().url()).pathname);
  return route.fulfill({status:503,json:{}});
 });
 await enter.click();
 const list=page.locator('.prepared-inbox');
 await list.waitFor();
 expect(await row!.evaluate(el=>el.isConnected&&!el.closest('[inert]'))).toBe(true);
 for(const room of [...rooms,rooms[0]]){
  await page.getByRole('combobox',{name:'邮箱账号'}).selectOption('archive:'+room.id);
  await list.getByText(room.provider+' 通知',{exact:true}).click();
  await page.getByText(room.provider+' 已存正文',{exact:true}).waitFor();
  await page.getByRole('button',{name:'返回邮件列表'}).click();
 }
 expect(await page.locator('.mail-host-site').count()).toBe(0);
 expect(requests.filter(x=>x.endsWith('?prepared=true'))).toHaveLength(2);
 expect(attempts.filter(x=>x.includes('/browser/')||x.includes('/web-rooms/'))).toEqual([]);
}),35000);

for(const action of ['view','older','body','refresh'])it('discards prepared mail after a denied '+action+' without retrying the room',()=>withHost(async({service,client,requests})=>{
 const rows=Array.from({length:21},(_,i)=>({key:'qq-revoke-'+i,subject:'访问测试 '+i,from:'图书馆',date:'周三',preview:'摘要',unread:true,hasAttachments:false}));
 const folder={address:'library@qq.com',provider:'qq',folder:'收件箱',total:21,rows} as const;
 service.webArchive.save({...folder,message:{...rows[0],text:'只允许当前授权查看',attachments:[]}});
 // Fill the page budget to exercise a per-letter read outside the bundle.
 if(action==='body')for(const row of rows.slice(1,4)){
  service.webArchive.save({...folder,message:{...row,text:'字'.repeat(95000),attachments:[]}});
 }
 const page=await client(1280);
 const list=page.locator('.prepared-inbox');
 await list.waitFor();
 const before=requests.filter(x=>x.endsWith('/accounts')).length;
 const denied=page.waitForResponse(r=>r.status()===403);
 await page.route('**/api/mail/web-rooms**',route=>route.fulfill({status:403,json:{}}));
 if(action==='view'||action==='body')await page.getByText(action==='view'?'访问测试 0':'访问测试 3',{exact:true}).click();
 else if(action==='refresh'){
  service.webArchive.save({...folder,rows});
  await page.getByRole('button',{name:'刷新邮箱',exact:true}).click();
 }
 else {
  // Keep the button in view. Scrolling it into view would start pagination
  // and unmount the denied room before the pointer can reach the button.
  await list.getByRole('searchbox').fill('访问测试 19');
  await page.getByRole('button',{name:'加载旧邮件'}).click();
 }
 await denied;
 await list.waitFor({state:'detached'});
 expect(await page.locator('.mail-reader').count()).toBe(0);
 expect(await page.evaluate(`import('/src/client/mail/prepared-inbox.ts').then(m=>!!m.preparedRooms())`)).toBe(false);
 expect(requests.filter(x=>x.endsWith('/accounts'))).toHaveLength(before+(action==='refresh'?1:0));
}),20000);

it('keeps the verified inbox usable while a replacement is in flight and discards it on denial',()=>withHost(async({service,client})=>{
 const row={key:'gmail-saved',subject:'上次已同步',from:'图书馆',date:'周三',preview:'摘要',unread:false,hasAttachments:false};
 const room=service.webArchive.save({provider:'gmail',address:'reader@example.test',folder:'Inbox',rows:[row],message:{...row,text:'可立即阅读',attachments:[]}});
 const page=await client(1280,true);
 const selector='.town-post-office[inert] .prepared-inbox [data-letter] button';
 await page.locator(selector).waitFor({state:'attached'});
 let finish!:()=>void;
 const pending=new Promise<void>(done=>{finish=done;});
 const response=page.waitForRequest(r=>r.url().endsWith('?prepared=true'));
 await page.route('**/api/mail/web-rooms/**',async route=>{await pending;await route.fulfill({status:403,json:{}});});
 try{
  await page.evaluate(`import('/src/client/mail/prepared-inbox.ts').then(m=>m.rememberMailRooms({accounts:[],webRooms:[{...m.preparedRooms()[0],updatedAt:${room.updatedAt+1}}]},true))`);
  await response;
  await page.getByRole('button',{name:'进入 邮局',exact:true}).click();
  await page.getByText('上次已同步',{exact:true}).click({timeout:2500});
  await page.locator('.mail-reader').getByText('可立即阅读',{exact:true}).waitFor({timeout:2500});
 }finally{finish();}
 await page.locator('.mail-reader').waitFor({state:'detached'});
 expect(await page.evaluate(`import('/src/client/mail/prepared-inbox.ts').then(m=>!!m.preparedRooms())`)).toBe(false);
}),30000);

const explicitRows=Array.from({length:2},(_,i)=>({key:'gmail-user-'+i,subject:'点开来信 '+i,from:'发件方',date:'周三',preview:'摘要',unread:true,hasAttachments:false}));
const explicitInbox={provider:'gmail',address:'mailbox@example.test',folder:'Inbox',rows:explicitRows} as const;
const explicitBody=(index:number)=>{
 const {key,subject,from,date}=explicitRows[index];
 return {key,subject,from,date,text:'完整来信 '+index,attachments:[]};
};
function advertisedReader(open=vi.fn(async(_id:string,_row:typeof explicitRows[number])=>explicitBody(0))){
 return {state:()=> 'ready' as const,recheck(){},open};
}
const openRoute='**/api/mail/web-rooms/*/messages/*/open';

it.each(['lost response','503','timeout'])('reads the exact host copy once after %s without repeating the website open',scenario=>withHost(async({service,client,requests})=>{
 const room=service.webArchive.save(explicitInbox);
 service.webInbox=advertisedReader();
 const page=await client(390);
 const path='/api/mail/web-rooms/'+room.id+'/messages/'+explicitRows[0].key;
 const calls:string[]=[];
 await page.route(openRoute,async route=>{
  calls.push(route.request().method()+' '+new URL(route.request().url()).pathname);
  service.webArchive.save({...explicitInbox,message:explicitBody(0)});
  if(scenario==='lost response')return route.abort('connectionreset');
  if(scenario==='timeout')return;
  await route.fulfill({status:503,json:{}});
 });
 await page.getByText(explicitRows[0].subject,{exact:true}).waitFor();
 if(scenario==='timeout'){
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+1000));
 }
 await page.getByText(explicitRows[0].subject,{exact:true}).click();
 if(scenario==='timeout'){
  await vi.waitFor(()=>expect(calls).toHaveLength(1));
  await page.clock.fastForward(30001);
  await page.clock.resume();
 }
 await page.locator('.mail-reader').getByText('完整来信 0').waitFor();
 await vi.waitFor(()=>expect(service.webArchive.read(room.id).rows.map(r=>r.unread)).toEqual([false,true]));
 expect(calls).toEqual(['POST '+path+'/open']);
 expect(requests.filter(p=>p.includes('/messages/'))).toEqual([path]);
}),25000);

it('opens a missing body only on explicit selection and acknowledges only the displayed message',()=>withHost(async({service,client,requests})=>{
 const room=service.webArchive.save(explicitInbox);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>release=resolve);
 const host=advertisedReader();
 host.open.mockImplementation(async()=>{
  await gate;
  service.webArchive.save({...explicitInbox,message:explicitBody(0)});
  return explicitBody(0);
 });
 service.webInbox=host;
 const page=await client(390);
 const reader=page.locator('.mail-reader');
 const click=()=>page.getByText(explicitRows[0].subject,{exact:true}).click();
 try{
  await page.getByText(explicitRows[0].subject,{exact:true}).waitFor();
  expect(host.open).not.toHaveBeenCalled();
  await click();
  await reader.getByRole('heading',{name:explicitRows[0].subject}).waitFor();
  await reader.getByText('正在取回正文…').waitFor();
  expect(requests.filter(p=>p==='/api/mail/web-rooms')).toEqual([]);
 }finally{release();}
 await reader.getByText('完整来信 0').waitFor();
 await vi.waitFor(()=>expect(service.webArchive.read(room.id).rows.map(row=>row.unread)).toEqual([false,true]));
 await page.getByRole('button',{name:'返回邮件列表'}).click();
 await click();
 await reader.getByText('完整来信 0').waitFor();
 expect(host.open).toHaveBeenCalledTimes(1);
 expect(host.open.mock.calls[0].slice(0,2)).toEqual([room.id,explicitRows[0]]);
 expect(requests.filter(p=>p.includes('/messages/')||p.includes('/tabs/open'))).toEqual([
  '/api/mail/web-rooms/'+room.id+'/messages/'+explicitRows[0].key+'/open',
 ]);
}),25000);

it.each(['back','switch','close','switch during recovery'])('discards a late explicit body after %s without an archive read receipt',action=>withHost(async({service,client,requests})=>{
 const other=action.startsWith('switch')?service.webArchive.save({...explicitInbox,address:'other@example.test'}):undefined;
 const room=service.webArchive.save(explicitInbox);
 service.webInbox=advertisedReader();
 const page=await client(1280,true);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>release=resolve);
 const calls:string[]=[];
 const recovering=action==='switch during recovery';
 if(recovering)await page.route(openRoute,route=>route.fulfill({status:503,json:{}}));
 await page.route(recovering?'**/api/mail/web-rooms/*/messages/*':openRoute,async route=>{
  calls.push(new URL(route.request().url()).pathname);
  await gate;
  await route.fulfill({json:explicitBody(0)});
 });
 await page.getByRole('button',{name:'进入 邮局',exact:true}).click({timeout:14000});
 const select=page.getByRole('combobox',{name:'邮箱账号'});
 if(other)await select.selectOption('archive:'+room.id);
 await page.getByText(explicitRows[0].subject,{exact:true}).click();
 await vi.waitFor(()=>expect(calls).toEqual(['/api/mail/web-rooms/'+room.id+'/messages/'+explicitRows[0].key+(recovering?'':'/open')]));
 if(other)await select.selectOption('archive:'+other.id);
 else if(action==='close')await page.getByRole('button',{name:'返回小镇',exact:true}).click();
 else await page.getByRole('button',{name:'返回邮件列表'}).click();
 release();
 if(action==='close')await page.getByRole('button',{name:'进入 邮局',exact:true}).waitFor();
 else await page.locator('.prepared-inbox').getByText(explicitRows[1].subject,{exact:true}).waitFor();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(await page.locator('.mail-reader').getByText('完整来信 0').count()).toBe(0);
 expect(requests.filter(p=>p==='/api/mail/web-rooms')).toEqual([]);
}),25000);

it('offers retry on a mismatched explicit body, then drops the inbox when the host denies access',()=>withHost(async({service,client,requests})=>{
 service.webArchive.save(explicitInbox);
 service.webInbox=advertisedReader();
 const page=await client(1280);
 let calls=0;
 await page.route(openRoute,route=>++calls===1?route.fulfill({json:explicitBody(1)}):route.fulfill({status:403,json:{}}));
 await page.getByText(explicitRows[0].subject,{exact:true}).click();
 const reader=page.locator('.mail-reader');
 await reader.getByText('未能取回正文。请重试或在主机网页查看原文。').waitFor();
 expect(await reader.getByText('完整来信 1').count()).toBe(0);
 expect(await reader.getByRole('button',{name:'在网页查看原文、回复或下载附件'}).isEnabled()).toBe(true);
 await reader.getByRole('button',{name:'重试读取正文'}).click();
 await page.locator('.prepared-inbox').waitFor({state:'detached'});
 expect(calls).toBe(2);
 expect(requests.filter(p=>p.includes('/messages/'))).toEqual([]);
 expect(requests.filter(p=>p==='/api/mail/web-rooms')).toEqual([]);
}),20000);

it('keeps the summary and webmail action on a failed recovery, never displays another sender and respects a revoked read',()=>withHost(async({service,client,requests})=>{
 const room=service.webArchive.save(explicitInbox);
 service.webInbox=advertisedReader();
 const page=await client(390);
 await page.getByText(explicitRows[0].subject,{exact:true}).waitFor();
 await page.evaluate(`import('/src/client/language.ts').then(m=>m.applyViewLanguage('en'))`);
 const calls:string[]=[];
 await page.route('**/api/mail/web-rooms/*/messages/**',route=>{
  const method=route.request().method();
  calls.push(method);
  if(method==='POST')return route.fulfill({status:503,json:{}});
  if(calls.length===2)return route.fulfill({status:404,json:{}});
  if(calls.length===4)return route.fulfill({json:{...explicitBody(0),from:'other'}});
  return route.fulfill({status:401,json:{}});
 });
 await page.getByText(explicitRows[0].subject,{exact:true}).click();
 const reader=page.locator('.mail-reader');
 for(let i=0;i<2;i++){
  await reader.getByText('Couldn’t load this message. Try again or open it in webmail on the host.').waitFor();
  expect(await reader.getByText('摘要').isVisible()).toBe(true);
  expect(await reader.getByText('完整来信 0').count()).toBe(0);
  expect(await reader.getByRole('button',{name:'Open in webmail to read, reply, or download attachments'}).isEnabled()).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await reader.getByRole('button',{name:'Retry loading message'}).click();
 }
 await page.locator('.prepared-inbox').waitFor({state:'detached'});
 expect(calls).toEqual(['POST','GET','POST','GET','POST','GET']);
 expect(service.webArchive.read(room.id).rows.every(row=>row.unread)).toBe(true);
 expect(requests.filter(p=>p==='/api/mail/web-rooms')).toEqual([]);
}),25000);

it('keeps the Mini inbox in view during a slow website connection and restores clicks on return',()=>withHost(async({service,client,requests})=>{
 service.webArchive.save(explicitInbox);
 service.webInbox=advertisedReader();
 const page=await client(1280);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>release=resolve);
 await page.route('**/api/browser/chrome/**',async route=>{await gate;await route.abort().catch(()=>{});});
 const item=page.getByText(explicitRows[0].subject,{exact:true});
 await item.waitFor();
 try{
  await page.getByRole('button',{name:'打开官网',exact:true}).click();
  const back=page.getByRole('button',{name:'返回邮件列表',exact:true});
  await back.waitFor();
  await page.locator('.mail-host-site').waitFor({state:'attached'});
  expect(await item.isVisible()).toBe(true);
  expect(await item.evaluate(node=>!!node.closest('[inert]'))).toBe(true);
  await back.click();
  await page.locator('.mail-host-site').waitFor({state:'detached'});
  expect(await item.evaluate(node=>!!node.closest('[inert]'))).toBe(false);
  expect(requests.some(path=>path.includes('/messages/'))).toBe(false);
 }finally{release();}
}),20000);
