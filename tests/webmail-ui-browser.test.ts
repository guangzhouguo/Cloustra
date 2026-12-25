import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import type {WebmailAccount,WebmailRequest} from '../src/client/webmail-bridge';

let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
 vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await vite.listen();
 origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});

type Probe={calls:WebmailRequest[];finishHistory:()=>void;startHistory:()=>void;completeBatch:()=>void;inbox:()=>void;message:()=>void;logout:()=>void;reset:()=>void;render:(account?:WebmailAccount)=>void;request:(input:WebmailRequest)=>Promise<void>};
declare global {interface Window {webmailProbe:Probe}}

async function fixture(page:Page,mode:'reader'|'restored'|'desktop'|'browser'|'qq'|'gmail'|'new',vault=true){
 page.setDefaultTimeout(12000);
 const writes:string[]=[];
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname;
  if(url.origin!==origin||req.method()!=='GET'){writes.push(req.url());return route.abort();}
  // Exercise the legacy view in isolation. The actual post office must never read the desktop bridge.
  if(path==='/reader-test.html')return route.fulfill({contentType:'text/html',body:await vite.transformIndexHtml(path,`
   <meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>
   <script type="module">
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import '/src/client/styles.css';
    import '/src/client/mail/mail.css';
    import {WebmailMailbox} from '/src/client/mail/WebmailMailbox';
    const h=React.createElement,root=createRoot(document.getElementById('root')),probe=window.webmailProbe;
    probe.render=account=>root.render(account?h('div',{className:'mail-workspace'},
      h(WebmailMailbox,{account,request:probe.request})):null);
    probe.reset();
   </script>`)});
  if(path==='/mail-connect-test.html')return route.fulfill({contentType:'text/html',body:await vite.transformIndexHtml(path,`
   <div id="root"></div>
   <script type="module">
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {MailConnect} from '/src/client/mail/MailConnect';
    import '/src/client/mail/mail.css';
    const provider=new URLSearchParams(location.search).get('account');
    const capabilities=await fetch('/api/mail/capabilities').then(r=>r.json());
    const requests=[];
    createRoot(document.getElementById('root')).render(React.createElement(MailConnect,{
     capabilities,initial:provider?{provider,address:'example@'+provider+'.com'}:undefined,
     connectWeb:async(...args)=>{requests.push(args);return 'host-webmail:'+args[0];},
     onClose(){},onConnected(account,webId){document.body.dataset.login=JSON.stringify({requests,webId});}
    }));
   </script>`)});
  if(!path.startsWith('/api/'))return route.continue();
  if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[],sessions:[],observedAt:'now',sync:{available:true}}});
  if(path.startsWith('/api/workspace/town-'))return route.fulfill({json:{revision:0,layout:path.includes('room')?{}:null}});
  if(path==='/api/mail/capabilities')return route.fulfill({json:{available:vault,canConfigure:true,providers:[{id:'qq',name:'QQ 邮箱'},{id:'gmail',name:'Gmail'}],oauth:{google:true,microsoft:false}}});
  if(path==='/api/mail/accounts')return route.fulfill({json:{accounts:[]}});
  return route.fulfill({status:404,json:{error:'Unexpected route'}});
 });
 if(mode==='qq'||mode==='gmail'||mode==='new'){
  await page.goto(origin+'/mail-connect-test.html'+(mode==='new'?'':'?account='+mode));
  return writes;
 }
 if(mode==='desktop'||mode==='browser'){
  if(mode==='desktop')await page.addInitScript(()=>{
   const actions:string[]=[];
   Object.assign(window,{localMailCalls:actions});
   window.cloustraWebmail={
    subscribe:()=>{actions.push('subscribe');return ()=>{};},
    request:async req=>{actions.push(req.action);return {accounts:[]};},
   };
  });
  await page.goto(origin+'/tests/fixtures/mail-workspace.html');
  return writes;
 }
 await page.addInitScript((restored:boolean)=>{
  const calls:WebmailRequest[]=[];
  const row={key:'m1',from:'来信人',subject:'合成邮件',date:'12 月 20 日',preview:'仅测试',unread:true,hasAttachments:true};
  const summaries=(count:number)=>Array.from({length:count},(_,i)=>({...row,key:'mail-'+(i+1),subject:'第 '+(i+1)+' 封',preview:'合成测试摘要'.repeat(40)}));
  let account:WebmailAccount=restored?
   {id:'saved-qq',provider:'qq',address:'saved@example.test',state:'offline',note:'',updatedAt:1,rows:summaries(5),next:false,previous:false,folder:'收件箱'}:
   {id:'qq',provider:'qq',address:'',state:'login',note:'等待官网确认',updatedAt:0,rows:[],next:false,previous:false,folder:'收件箱'};
  function change(patch:Partial<WebmailAccount>){account={...account,...patch};window.webmailProbe.render(account);}
  let attempts=0;
  window.webmailProbe={calls,render:()=>{},
   finishHistory:()=>change({collecting:false,rows:summaries(1220)}),
   startHistory:()=>change({state:'list',total:45,collecting:false,hasMore:true,rows:summaries(20)}),
   completeBatch:()=>change({collecting:false,rows:summaries(40)}),
   reset:()=>change({}),
   logout:()=>change({state:'login',note:'请重新登录',address:'',rows:[],message:undefined}),
   inbox:()=>change({address:'test@example.test',state:'list',note:'',rows:[row],next:true,message:undefined}),
   message:()=>change({state:'message',message:{...row,text:'<img src="https://example.test/track">',attachments:['<b>文档.pdf</b>']}}),
   request:async input=>{
    calls.push(input);
    switch(input.action){
     case 'resume':change({state:'list',collecting:true,total:1220,rows:summaries(25)});break;
     case 'older':
      if(++attempts===1)change({collecting:true});
      else if(attempts===2)throw Error('temporary error');
      else change({collecting:false,hasMore:false,rows:summaries(45)});
      break;
     case 'open':{
      if(!restored){change({state:'syncing'});break;}
      const selected=account.rows.find(item=>item.key===input.key);
      if(!selected)throw Error('unknown test message');
      change({state:'message',message:{...selected,text:'正文 '+selected.key,attachments:[]}});
      break;
     }
     case 'inbox':case 'previous':window.webmailProbe.inbox();break;
     case 'next':change({state:'list',rows:[{...row,key:'older',subject:'上一周'}],previous:true,next:false});break;
     case 'remove':window.webmailProbe.render();break;
    }
   }
  };
 },mode==='restored');
 await page.goto(origin+'/reader-test.html');
 return writes;
}
const calls=(page:Page)=>page.evaluate(()=>window.webmailProbe.calls);
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});

it('requests only the selected webmail provider without a sync setup intent',async()=>{
 const page=await browser.newPage();
 try{
  const writes=await fixture(page,'new');
  const login=button(page,'网页登录');
  await login.click();
  const result=()=>page.locator('body').getAttribute('data-login').then(value=>value&&JSON.parse(value));
  await expect.poll(result).toEqual({requests:[['qq']],webId:'host-webmail:qq'});
  await button(page,'Gmail').click();
  await login.click();
  await expect.poll(result).toEqual({requests:[['qq'],['gmail']],webId:'host-webmail:gmail'});
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it.each(['qq','gmail'] as const)('opens the %s room directly at host sync with its address prefilled',async provider=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const writes=await fixture(page,provider);
  await page.getByRole('dialog').waitFor();
  expect(await button(page,'网页登录').count()).toBe(0);
  expect(await page.getByRole('link',{name:/打开.*官网/}).count()).toBe(0);
  expect(await page.getByLabel('邮箱地址',{exact:true}).inputValue()).toBe('example@'+provider+'.com');
  if(provider==='gmail'){await button(page,'使用 Google 登录').waitFor();await page.locator('summary').click();}
  else expect(await page.getByLabel('客户端授权码',{exact:true}).isVisible()).toBe(true);
  expect(await page.getByRole('checkbox').isChecked()).toBe(false);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it.each([true,false])('never contacts the desktop bridge, even if exposed (host vault %s)',async vault=>{
 const page=await browser.newPage();
 try{
  const writes=await fixture(page,'desktop',vault);
  await button(page,'连接邮箱').click();
  await button(page,'QQ 邮箱').click();
  await button(page,'网页登录').waitFor();
  expect(await button(page,'仅在本机登录').count()).toBe(0);
  await button(page,'Gmail').click();
  expect(await button(page,'网页登录').isVisible()).toBe(true);
  expect(await button(page,'仅在本机登录').count()).toBe(0);
  expect(await page.evaluate(()=>(window as Window & {localMailCalls?:string[]}).localMailCalls)).toEqual([]);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it.each([390,1380])('renders QQ mail as plain text and requires confirmation for removal at %spx',async width=>{
 const page=await browser.newPage({viewport:{width,height:864}});
 try{
  const writes=await fixture(page,'reader');
  await page.getByText('等待官网确认',{exact:true}).waitFor();
  await page.evaluate(()=>window.webmailProbe.inbox());
  await button(page,'下一页').click();
  await page.getByText('上一周',{exact:true}).waitFor();
  await button(page,'上一页').click();
  await page.getByText('合成邮件',{exact:true}).click();
  expect((await calls(page)).at(-1)).toEqual({action:'open',id:'qq',key:'m1'});
  await page.evaluate(()=>window.webmailProbe.message());
  const reader=page.locator('.mail-reader');
  await reader.getByText('<img src="https://example.test/track">',{exact:true}).waitFor();
  await reader.getByText('<b>文档.pdf</b>',{exact:true}).waitFor();
  expect(await reader.locator('img,iframe,b').count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await reader.getByRole('button',{name:/网页.*附件/}).click();
  expect((await calls(page)).at(-1)).toEqual({action:'show',id:'qq'});
  await button(page,'返回邮件列表').click();
  await button(page,'写邮件').click();
  expect((await calls(page)).at(-1)).toEqual({action:'compose',id:'qq'});
  await button(page,'账号设置').click();
  page.once('dialog',d=>d.dismiss());
  await button(page,'移除邮箱连接').click();
  expect((await calls(page)).some(req=>req.action==='remove')).toBe(false);
  page.once('dialog',d=>d.accept());
  await button(page,'移除邮箱连接').click();
  await page.locator('.mail-panels').waitFor({state:'detached'});
  expect((await calls(page)).at(-1)).toEqual({action:'remove',id:'qq'});
  expect(writes).toEqual([]);
 }finally{await page.close();}
},25000);

it('resumes a saved QQ room once and opens the 100th of 1220 virtualized messages without showing the website',async()=>{
 const page=await browser.newPage({viewport:{width:1380,height:864}});
 try{
  const writes=await fixture(page,'restored');
  const list=page.getByRole('region',{name:'邮件列表'});
  const progress=list.getByRole('progressbar',{name:'邮件加载进度'});
  await progress.waitFor();
  expect(await progress.getAttribute('value')).toBe('20');
  expect(await progress.getAttribute('max')).toBe('1220');
  expect(await list.getByRole('status').textContent()).toContain('20 / 1220 封');
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'}]);
  await page.evaluate(()=>window.webmailProbe.finishHistory());
  await progress.waitFor({state:'detached'});
  await list.getByText(/20 \/ 1220 封/).waitFor();
  const items=list.getByRole('listitem'),target=list.locator('[aria-posinset="100"]');
  await items.first().waitFor();
  expect(await items.count()).toBeLessThan(80);
  expect(await target.count()).toBe(0);
  // Scroll the same viewport a reader uses, crossing the first local batch.
  await list.evaluate(async el=>{
   for(let i=0;i<40&&!el.querySelector('[aria-posinset="100"]');i++){
    el.scrollTop+=el.clientHeight*0.85;
    await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
   }
  });
  await target.waitFor();
  expect(await target.getAttribute('aria-setsize')).toBe('1220');
  await target.getByText('第 100 封',{exact:true}).click();
  const reader=page.getByRole('region',{name:'邮件阅读'});
  await reader.getByRole('heading',{name:'第 100 封',exact:true}).waitFor();
  await reader.getByText('正文 mail-100',{exact:true}).waitFor();
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'},{action:'open',id:'saved-qq',key:'mail-100'}]);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it.each([390,1380])('loads one batch of older mail per gesture, preserves the viewport and retries in place at %spx',async width=>{
 const page=await browser.newPage({viewport:{width,height:864}});
 try{
  const writes=await fixture(page,'restored');
  const list=page.getByRole('region',{name:'邮件列表'}),status=list.getByRole('status');
  await list.getByRole('progressbar').waitFor();
  await page.evaluate(()=>window.webmailProbe.startHistory());
  await status.getByText(/20 \/ 45 封/).waitFor();
  const preview=list.locator('li small').first();
  expect(await preview.evaluate(el=>el.clientHeight<=Math.ceil(parseFloat(getComputedStyle(el).lineHeight)*2)&&el.scrollHeight>el.clientHeight)).toBe(true);
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'}]);
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await list.getByRole('progressbar').waitFor();
  const pos=await list.evaluate(el=>{
   el.scrollTop-=8;el.scrollTop+=8;
   return el.scrollTop;
  });
  await page.evaluate(()=>window.webmailProbe.completeBatch());
  await status.getByText(/40 \/ 45 封/).waitFor();
  const older={action:'older',id:'saved-qq'};
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'},older]);
  expect(Math.abs(await list.evaluate(el=>el.scrollTop)-pos)).toBeLessThan(5);
  // A saved room reopens at 20. The second batch is already in memory.
  await page.evaluate(()=>window.webmailProbe.render());
  await list.waitFor({state:'detached'});
  await page.evaluate(()=>window.webmailProbe.reset());
  await status.getByText(/20 \/ 45 封/).waitFor();
  await button(page,'加载旧邮件').evaluate(el=>el.focus({preventScroll:true}));
  await page.keyboard.press('Enter');
  await status.getByText(/40 \/ 45 封/).waitFor();
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'},older]);
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await button(page,'重试加载旧邮件').click();
  await status.getByText(/45 \/ 45 封/).waitFor();
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await list.getByText('第 45 封',{exact:true}).waitFor();
  expect(await list.getByRole('button',{name:/旧邮件/}).count()).toBe(0);
  expect(await calls(page)).toEqual([{action:'resume',id:'saved-qq'},older,older,older]);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it('defaults to host browser login in an ordinary web client while keeping protocol options',async()=>{
 const page=await browser.newPage();
 try{
  const writes=await fixture(page,'browser');
  await button(page,'连接邮箱').click();
  const dialog=page.getByRole('dialog');
  for(const name of ['Gmail','QQ 邮箱']){
   await button(page,name).click();
   expect(await dialog.locator('input[type=password]').isVisible()).toBe(false);
   expect(await dialog.getByRole('checkbox').count()).toBe(0);
   await dialog.locator('.mail-web-login button.mail-primary').waitFor();
   await dialog.getByText(/主机已登录时可直接使用/).waitFor();
   await dialog.getByText('高级设置 · 连接邮件客户端',{exact:true}).click();
   if(name==='Gmail')await button(page,'使用 Google 登录').waitFor();
  }
  await dialog.getByText(/16 位客户端授权码/).waitFor();
  expect(await page.getByLabel('客户端授权码',{exact:true}).isVisible()).toBe(true);
  expect(writes).toEqual([]);
 }finally{await page.close();}
},20000);

it('clears the previous message and list when the provider asks for login',async()=>{
 const page=await browser.newPage();
 try{
  await fixture(page,'reader');
  await page.getByText('等待官网确认',{exact:true}).waitFor();
  await page.evaluate(()=>window.webmailProbe.inbox());
  await page.getByText('合成邮件',{exact:true}).click();
  await page.evaluate(()=>window.webmailProbe.message());
  await page.locator('.mail-plain').waitFor();
  await page.evaluate(()=>window.webmailProbe.logout());
  await page.getByText('请重新登录',{exact:true}).waitFor();
  expect(await page.locator('.mail-plain,.mail-messages').count()).toBe(0);
 }finally{await page.close();}
},20000);
