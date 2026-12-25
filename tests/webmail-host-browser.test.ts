import {webArchiveSchema} from '../src/shared/remote/mail';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {chromium,type Browser,type Page} from 'playwright-core';
import {OwnedBrowserSource} from '../src/server/browser/standalone/source-core';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

let browser:Browser;
beforeAll(async()=>{
 browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();},30000);

const providers=[
 {id:'qq',name:'QQ 邮箱',origin:'https://mail.qq.com',width:390},
 {id:'gmail',name:'Gmail',origin:'https://mail.google.com',width:1280},
] as const;
type Provider=typeof providers[number];

// The disposable host only gets these documents. No real provider or login request is made.
function mailbox(provider:Provider){
 const gmail=provider.id==='gmail';
 const address=provider.id+'@example.test';
 const subject=gmail?'[example/desktop] Run failed · GitHub Actions on feature/improveMailNotificationsAcrossDesktopAndMobileBrowsers (Gmail 测试来信)':provider.name+' 测试来信';
 const header=gmail
  ?'<header id="gb"><a aria-label="Google Account: Demo ('+address+')">'+address+'</a></header>'
  :'<header id="useraddr">'+address+'</header>';
 const list=gmail
  ?`<div role="main"><table class="zt"><tr class="zA zE" id="thread" style="cursor:pointer">
     <td class="yW"><span class="zF" email="sender@example.test">测试发件人</span></td>
     <td><div class="y6"><span class="bog" data-legacy-thread-id="fixture-thread">${subject}</span><span class="y2"> - 测试摘要</span></div></td>
     <td class="xW"><span title="周一">周一</span></td>
    </tr></table></div>`
  :`<div class="mail-list"><div class="mail-list-item is-unread" data-mail-id="fixture-thread" id="thread">
     <div class="mail-list-item__sender">测试发件人</div><div class="mail-list-item__subject">${subject}</div>
     <div class="mail-list-item__summary">测试摘要</div><time>周一</time>
    </div></div>`;
 const message=gmail
  ?`<div role="main"><h2 class="hP" data-legacy-thread-id="fixture-thread">${subject}</h2>
    <div class="adn"><span class="gD" email="sender@example.test">测试发件人</span><span class="g3">周一</span>
    <div class="a3s">
     <div>${'&nbsp;&#8203;&#8204;'.repeat(80)}</div>
     <p>只在打开后出现的正文</p>
     ${'<div><br>&nbsp;&#8203;&#8288;</div>'.repeat(20)}
     <p>Failed job · desktopAndMobileBrowserNotificationRegressionChecks</p>
    </div></div></div>`
  :`<div class="mail-detail" data-mail-id="fixture-thread"><h2 class="mail-detail-subject">${subject}</h2>
    <span class="mail-detail-sender">测试发件人</span><time>周一</time>
    <div id="mailContentContainer">只在打开后出现的正文</div></div>`;
 const html=`<!doctype html><meta charset="utf-8"><title>${provider.name} · 离线测试</title>
  <style>main [role="main"]{min-height:321px;background-color:rgb(232,240,254)}</style>
  <nav role="navigation" hidden><a id="inbox" aria-current="page" href="#inbox">收件箱</a></nav>
  <main><input aria-label="测试账号"><input type="password" aria-label="测试密码">
   <button id="confirm" type="button">模拟登录成功</button></main>
  <button id="send" type="button">发送</button>
  <script>
   window.actions=[];
   const pane=document.querySelector('main');
   document.addEventListener('input',()=>actions.push('input'));
   document.addEventListener('submit',e=>{e.preventDefault();actions.push('submit')});
   document.querySelector('#send').onclick=()=>actions.push('send');
   function signedIn(){
    document.querySelector('nav').hidden=false;
    document.querySelector('#inbox').onclick=e=>{
     e.preventDefault();
     actions.push('inbox');
     pane.innerHTML=${JSON.stringify(header+list)};
     if(actions.includes('read')){
      document.querySelector('#thread').classList.replace('zE','yO');
      document.querySelector('.zF')?.classList.replace('zF','yP');
     }
    };
    pane.innerHTML=${JSON.stringify(header+list)};
    document.querySelector('#thread').onclick=()=>{
     actions.push('read');
     pane.innerHTML=${JSON.stringify(header+message)};
     const workflow=pane.querySelector('.a3s a');
     if(workflow)workflow.onclick=e=>{e.preventDefault();actions.push('workflow');};
    };
   }
   document.querySelector('#confirm').onclick=()=>{
    actions.push('login');localStorage.setItem('fixture.authenticated','yes');signedIn();
   };
   if(localStorage.getItem('fixture.authenticated')==='yes')signedIn();
  </script>`;
 return {address,subject,html};
}

async function checkGmailLayout(page:Page,subject:string){
 const initial=page.viewportSize()!;
 const reader=page.locator('.mail-reader');
 expect((await reader.locator('.mail-plain').innerText()).split(/\n{1,2}/)).toEqual([
  '只在打开后出现的正文','Failed job · desktopAndMobileBrowserNotificationRegressionChecks',
 ]);
 for(const width of [initial.width,390]){
  if(width!==initial.width)await page.setViewportSize({...initial,width});
  await reader.getByRole('heading',{name:subject,exact:true}).waitFor();
  const layout=await reader.evaluate(node=>{
   const title=node.querySelector('.mail-reader-heading h2')!,body=node.querySelector('.mail-plain')!;
   return {
    titleSize:parseFloat(getComputedStyle(title).fontSize),
    bodyLines:body.getBoundingClientRect().height/parseFloat(getComputedStyle(body).lineHeight),
    overflow:[document.documentElement,node,title,body].some(el=>el.scrollWidth>el.clientWidth),
   };
  });
  expect(layout.titleSize,`heading at ${width}px`).toBeLessThanOrEqual(20);
  // Allow the job name to wrap on mobile, plus one line of paragraph spacing.
  expect(layout.bodyLines,`body at ${width}px`).toBeLessThanOrEqual(width===390?5:4);
  expect(layout.overflow,`overflow at ${width}px`).toBe(false);
 }
 await page.setViewportSize(initial);
}

function modernQQ(total:number,read:number[]=[],unknownReadState?:number){
 const address='fixture@qq.com',subject='第 2 封测试来信';
 const inbox=`<header>QQ邮箱 <span>${address}</span></header>
  <nav><button type="button">写信</button><button id="inbox" type="button" aria-current="page">收件箱 ${total}</button></nav>
  <main><h1>收件箱</h1><span>共 ${total} 封</span>
   <div class="mail-list virtual-list" role="list" style="height:200px;overflow-y:auto;overflow-anchor:none">
    <div style="height:${total*40}px;position:relative"><div id="batch" style="position:absolute;width:100%"></div></div>
   </div>
  </main>`;
 // Only five messages exist in the DOM at a time. A 160px scroll recycles
 // them, keeping one overlapping summary for the following batch.
 const html=`<!doctype html><meta charset="utf-8"><title>QQ 邮箱 · 离线测试</title>
  <div id="app"><input aria-label="测试账号"><input type="password" aria-label="测试密码">
   <button id="confirm" type="button">模拟登录成功</button></div>
  <script>
   window.actions=[];window.batches=[];
   document.addEventListener('input',()=>actions.push('input'));
   document.addEventListener('submit',e=>{e.preventDefault();actions.push('submit')});
   const read=new Set(${JSON.stringify(read)});
   function showInbox(){
    document.querySelector('#app').innerHTML=${JSON.stringify(inbox)};
    const list=document.querySelector('.mail-list'),batch=document.querySelector('#batch');
    function render(){
     const start=Math.floor(list.scrollTop/40);
     if(batch.childElementCount&&batches.at(-1)===start)return;
     batches.push(start);
     batch.style.top=start*40+'px';
     batch.innerHTML=Array.from({length:5},(_,i)=>{
      const n=start+i+1;
      const marker=n===${unknownReadState}?'':read.has(n)?'is-read':'is-unread';
      return '<div id="thread-'+n+'" class="mail-list-item '+marker+'" style="height:40px">'+
       '<input type="checkbox"><span class="mail-list-item-sender">图书馆</span>'+
       '<strong class="mail-list-item-subject" title="已读">第 '+n+' 封测试来信</strong>'+
       '<span class="mail-list-item-summary">本月推荐</span><time>09:05</time></div>';
     }).join('');
    }
    list.addEventListener('scroll',render);
    render();
   }
   document.querySelector('#confirm').onclick=()=>{
    actions.push('login');
    showInbox();
    document.addEventListener('click',event=>{
     if(event.target.closest('#inbox')){actions.push('inbox');showInbox();return;}
     const row=event.target.closest('.mail-list-item');
     if(!row||event.target.tagName==='INPUT'){actions.push('unexpected');return;}
     actions.push(row.id);
     const main=document.querySelector('main');
     if(!${!!unknownReadState})main.replaceChildren();
     main.insertAdjacentHTML('beforeend','<div class="mail-detail">'+
      '<h2 class="mail-detail-subject">'+row.querySelector('strong').textContent+'</h2>'+
      '<span class="mail-detail-sender">图书馆</span><div id="mailContentContainer">仅按需读取 '+row.id+'</div></div>');
    },true);
   };
  </script>`;
 return {html,address,subject};
}

// Stored keys for the modern QQ fixture, in inbox order.
const qqArchiveRows=[
 'qq-1lw778v-1wr9fll','qq-1r3qp5c-ylsfbu','qq-v5ljs5-d89szf','qq-whbwpq-16crk2k','qq-b93nzv-173atvh',
 'qq-rzajmk-1dom61q','qq-1b250tt-1n9vfjz','qq-1gl2i3e-1hz3pw0','qq-jg4yfr-gm4vn5','qq-ymkat1-5kmx49',
 'qq-p0qc4g-1dqsfd4','qq-1qvn2kf-1jfyoyz','qq-euqp1e-ophc3u','qq-1lfsuip-1ltqb3h','qq-e796uk-tyzdjg',
 'qq-lz1fyj-zxdffz','qq-f4fe6-vrq0b2','qq-1d46s2l-1x5zdwh','qq-8i8mzs-9aw5vk','qq-veh5uk-eturl6','qq-9uyq29-15so7bf',
].map((key,i)=>({
 key,from:'图书馆',subject:'第 '+(i+1)+' 封测试来信',preview:'本月推荐',date:'09:05',
 unread:![2,3,4,6,20,21].includes(i+1),hasAttachments:false,
}));

const qqLoginUrl='https://graph.qq.com/fixture-login';
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
it.each(providers)('opens $name through the paired host, syncs the inbox and reads only the chosen message',
 provider=>checkMailbox(provider,false),45000);
it('defaults to the host on desktop and restores the selected QQ row after collecting 17 virtualized messages',
 ()=>checkMailbox(providers[0],true),45000);
it('pauses the hidden QQ host at 20, then 40 until the user scrolls and still opens the second of 47 messages',
 ()=>checkMailbox(providers[0],true,47),45000);

type DesktopProbe=Window&{localMailActions?:string[]};
it('renders the QQ sign-in panel in a dynamically attached cross-origin iframe after the loading shell',
 ()=>checkMailbox(providers[0],false,17,'loginFrame'),45000);
it('recovers an unresponsive Gmail surface without opening a second host page',
 ()=>checkMailbox(providers[1],false,17,'bridge'),45000);
it('distinguishes an empty Gmail document from a ready inbox and shows the later login page',
 ()=>checkMailbox(providers[1],false,17,'blank'),45000);
it('blocks a different signed-in QQ account when opening a saved room on another device',
 ()=>checkMailbox(providers[0],true,17,'foreign'),45000);
it('defaults to the verified live website on an archived device, reuses it and can view the archive',
 ()=>checkMailbox(providers[0],true,17,'archive'),45000);
it.each([1280,390])('keeps Gmail links and images interactive and syncs read status after a click at %i px',
 width=>checkMailbox(providers[1],true,17,'liveGmail',width),45000);
it('fills only missing, confirmed-read QQ bodies in the first 20 archived messages in one hidden tab',
 ()=>checkMailbox(providers[0],true,21,'recent'),45000);
it('shows a summary immediately, reads the website only on request and reopens from SQL',()=>checkMailbox(providers[0],true,17,'pickup'),45000);
it('releases a temporary host tab when leaving the room during a read',()=>checkMailbox(providers[0],true,17,'cancel'),45000);
it('uses a desktop QQ reader for a missing body on a phone without widening the visible list',
 ()=>checkMailbox(providers[0],true,17,'pickup',390),45000);
async function checkMailbox(provider:Provider,desktop:boolean,total=17,fault?:'liveGmail'|'loginFrame'|'bridge'|'blank'|'foreign'|'archive'|'pickup'|'cancel'|'recent',width:number=desktop?1280:provider.width){
 const pickup=fault==='pickup'||fault==='cancel';
 // #3 is now unread on QQ, #4 is already stored, #5 is unread in the
 // archive, #6 has no read marker on QQ, and #21 is on the next page.
 // Only #2 and #20 are eligible.
 const read=fault==='recent'?[2,4,5,20,21]:pickup?[2]:[];
 const {html,subject,address}=desktop&&provider.id==='qq'?modernQQ(total,read,fault==='recent'?6:undefined):mailbox(provider);
 const archived=fault==='liveGmail'||fault==='foreign'||fault==='archive'||pickup||fault==='recent'?{
  id:'11111111-1111-4111-8111-111111111111',address:fault==='foreign'?'expected@qq.com':address,provider:provider.id,updatedAt:10,
 }:null;
 const blocked:string[]=[],documents:string[]=[];
 const saves:ReturnType<typeof webArchiveSchema.parse>[]=[];
 const requests:string[]=[];
 let acknowledge!:()=>void;
 const lastSave=new Promise<void>(resolve=>{acknowledge=resolve;});
 let surfaces=0;
 const host=await browser.newContext({serviceWorkers:'block'});
 await host.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(fault==='loginFrame'&&url.href===qqLoginUrl&&req.method()==='GET'&&req.resourceType()==='document'){
   documents.push(url.origin);
   return route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <!doctype html><meta charset="utf-8">
    <main>正在准备扫码登录…</main>`});
  }
  if(url.origin===provider.origin&&req.method()==='GET'&&req.resourceType()==='document'){
   requests.push('website');
   documents.push(url.origin);
   const body=fault==='blank'?'<html><body></body></html>':
    fault==='loginFrame'?'<!doctype html><meta charset="utf-8"><main>正在加载登录组件…</main>':
    fault==='recent'?html+`<script>
     // A slow mailbox can paint the app shell before its account identity.
     const confirmInbox=document.querySelector("#confirm");
     document.querySelector("#app").textContent="正在打开收件箱";
     setTimeout(()=>confirmInbox.click(),3600);
    </script>`:
    (fault==='liveGmail'?html.replace('只在打开后出现的正文','只在打开后出现的正文<a href=#workflow>Workflow</a><img alt=Build src=data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw+jQwAAAABJRU5ErkJggg==>'):html)+(archived?'<script>document.querySelector("#confirm").click()</script>':'');
   return route.fulfill({contentType:'text/html; charset=utf-8',body});
  }
  blocked.push('host: '+url.origin+' '+req.method());
  return route.abort();
 });
 const source=new OwnedBrowserSource({openContext:async()=>host});
 await source.start();
 const backend=new LocalBrowserBackend(new DailyChromeBrowserService(new DailyChromeHost(source),{source:'native-browser'}));
 const owner={kind:'paired' as const,computerId:randomUUID(),sessionId:randomUUID(),origin:'https://client.example.test'};
 const ui=await dailyChromeUi(backend,{owner});
 const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
 try{
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==ui.origin){
    blocked.push('client: '+url.origin+' '+req.method());
    return route.abort();
   }
   if(path.startsWith('/tools/chrome-surface/')&&path.endsWith('/bridge.html')&&++surfaces===1&&fault==='bridge'){
    return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
   }
   if(path==='/api/browser/chrome/snapshot')requests.push('snapshot');
   if(path.startsWith('/api/browser/chrome/')&&!path.endsWith('/website-fill')&&!path.includes('/interactions/'))return route.continue();
   if(desktop&&path==='/api/mail/web-rooms'&&req.method()==='POST'){
    const verified=webArchiveSchema.safeParse(req.postDataJSON());
    if(!verified.success)return route.fulfill({status:400,json:{}});
    saves.push(verified.data);
    if(fault==='recent'&&verified.data.message&&saves.filter(s=>s.message).length===2)await lastSave;
    return route.fulfill({json:{address,provider:provider.id,id:'11111111-1111-4111-8111-111111111111',updatedAt:Date.now()}});
   }
   if(req.method()!=='GET'){
    blocked.push('client: '+path+' '+req.method());
    return route.abort();
   }
   if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[],sessions:[],observedAt:'now',sync:{available:true}}});
   if(path.startsWith('/api/workspace/town-'))return route.fulfill({json:{revision:0,layout:path.includes('room')?{}:null}});
   if(path==='/api/mail/capabilities')return route.fulfill({json:{
    available:true,canConfigure:true,providers:providers.map(({id,name})=>({id,name})),oauth:{google:true,microsoft:false},
   }});
   if(archived&&(pickup||fault==='recent')&&path.startsWith('/api/mail/web-rooms/')){
    const base='/api/mail/web-rooms/'+archived.id;
    const messages=saves.flatMap(s=>s.message?[s.message]:[]);
    if(!pickup){
     const {key,subject,from,date}=qqArchiveRows[3];
     messages.push({key,subject,from,date,text:'已存的第 4 封正文',attachments:[]});
    }
    if(path===base){
     requests.push(url.search?'older':'archive');
     const rows=pickup?[qqArchiveRows[1]]:url.search?qqArchiveRows.slice(20):qqArchiveRows.slice(0,20);
     return route.fulfill({json:{
      rows,folder:'收件箱',stored:pickup?1:21,total,updatedAt:10,
      saved:messages.filter(m=>rows.some(row=>row.key===m.key)).map(m=>m.key),
      ...(!pickup&&!url.search?{nextCursor:'a'.repeat(32)}:{}),
     }});
    }
    const letter=messages.find(m=>path===base+'/messages/'+m.key);
    if(letter)return route.fulfill({json:letter});
   }
   if(archived&&path==='/api/mail/accounts')return route.fulfill({json:{accounts:[],webRooms:[archived]}});
   if(archived&&path==='/api/mail/web-rooms/'+archived.id)return route.fulfill({json:{
    rows:[{key:'qq-run-test',from:'图书馆',subject:'归档测试',preview:'摘要',date:'周一',unread:false,hasAttachments:false}],
    folder:'收件箱',total:1,saved:[],updatedAt:10,
   }});
   if(path==='/api/mail/accounts')return route.fulfill({json:desktop?{accounts:[],webRooms:[]}:{accounts:[]}});
   return route.continue();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  if(desktop)await page.addInitScript(()=>{
   const calls:string[]=[];
   (window as DesktopProbe).localMailActions=calls;
   window.cloustraWebmail={
    subscribe:()=>()=>{},
    request:async input=>{calls.push(input.action);return {accounts:[]};},
   };
  });
  if(pickup||fault==='recent')await page.route('**/api/browser/chrome/**',async route=>{
   // A user can switch to the SQL archive while the real browser starts.
   // Do not let a speculative tab overtake that click in these archive cases.
   if(!requests.includes('archive')&&route.request().method()==='GET')await new Promise(r=>setTimeout(r,300));
   return route.fallback();
  });
  await page.goto(ui.origin+'/tests/fixtures/town-post-office.html',{timeout:30000});
  expect(await page.evaluate(()=>'cloustraWebmail' in window)).toBe(desktop);
  await button(page,'进入 邮局').click();
  if(archived){
   if(fault==='recent')await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});});
   expect(await button(page,'开启自动收信').count()).toBe(0);
   if(pickup||fault==='recent'){
    await button(page,'查看主机邮件库').click();
    await page.getByRole('region',{name:'邮件列表'}).waitFor();
   }
   if(fault==='recent'){
    const list=page.getByRole('region',{name:'邮件列表'}),reader=page.locator('.mail-reader');
    const choice=list.locator('button').filter({hasText:subject});
    await list.getByRole('status').filter({hasText:'20 / 21 封'}).waitFor();
    // Backgrounded during the initial idle delay. Resume without a refresh.
    await page.waitForTimeout(1000);
    expect(documents).toHaveLength(0);
    await page.evaluate(()=>{
     Reflect.deleteProperty(document,'hidden');
     document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(()=>documents,{timeout:8000}).toEqual([provider.origin]);
    expect(requests[0]).toBe('archive');
    await expect.poll(()=>saves.flatMap(s=>s.message?[s.message.text]:[]),{timeout:16000})
     .toEqual(['仅按需读取 thread-2','仅按需读取 thread-20']);
    // Keep the last response pending to inspect the real provider before
    // the temporary tab goes away. The client must still be on the archive.
    expect(host.pages()).toHaveLength(1);
    expect(await host.pages()[0].evaluate(()=>(window as Window&{actions?:string[]}).actions))
     .toEqual(['login','thread-2','inbox','thread-20']);
    expect(await page.locator('.mail-host-site').isVisible()).toBe(false);
    expect(await list.isVisible()).toBe(true);
    expect(await reader.locator('.mail-reader-heading').count()).toBe(0);
    await button(page,'账号设置').click();
    expect(await button(page,'移除邮箱连接').isDisabled()).toBe(true);
    await button(page,'关闭账号设置').click();
    acknowledge();
    await expect.poll(()=>backend.list(owner).tabs.length).toBe(0);
    await expect.poll(()=>host.pages().length).toBe(0);
    await choice.getByText(/正文已存/).waitFor();
    expect(await reader.locator('.mail-reader-heading').count()).toBe(0);
    await list.getByText('第 1 封测试来信',{exact:true}).click();
    await reader.getByRole('status').filter({hasText:/未读/}).waitFor();
    await button(page,'返回邮件列表').click();
    await choice.click();
    await reader.getByText('仅按需读取 thread-2',{exact:true}).waitFor();
    expect(saves.flatMap(s=>s.message?[s.message.key]:[])).toEqual(['qq-1r3qp5c-ylsfbu','qq-veh5uk-eturl6']);
    expect(requests).not.toContain('older');
    expect(documents).toEqual([provider.origin]);
    expect(blocked).toEqual([]);
    return;
   }
   if(pickup){
    const choice=page.locator('.mail-messages').getByText(subject,{exact:true});
    await choice.click();
    await page.locator('.mail-reader').getByText(/这封信目前只有摘要/).waitFor();
    expect(host.pages()).toHaveLength(0);
    await button(page,'重试读取正文').click();
    if(width===390){
     const view=page.locator('.mail-host-site .chrome-viewport').first();
     await view.waitFor({state:'attached'});
     expect(await view.evaluate(node=>node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(1024);
     expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
    if(fault==='cancel'){
     await expect.poll(()=>host.pages().length,{timeout:10000}).toBe(1);
     await expect.poll(async()=>host.pages()[0]?.evaluate(()=>(window as Window&{batches?:number[]}).batches?.length)).toBeGreaterThan(1);
     await button(page,'返回小镇').click();
     await expect.poll(()=>backend.list(owner).tabs.length).toBe(0);
     await expect.poll(()=>host.pages().length).toBe(0);
     expect(saves).toEqual([]);
     return;
    }
    await page.locator('.mail-reader').getByText('仅按需读取 thread-2',{exact:true}).waitFor();
    await expect.poll(()=>host.pages().length).toBe(0);
    await expect.poll(()=>saves.filter(s=>s.message).length).toBe(1);
    await expect.poll(()=>page.locator('.mail-host-site').count()).toBe(0);
    await button(page,'返回邮件列表').click();
    await choice.click();
    await page.locator('.mail-reader').getByText('仅按需读取 thread-2',{exact:true}).waitFor();
    expect(documents).toHaveLength(1);
    expect(blocked).toEqual([]);
    return;
   }
   if(fault==='liveGmail'){
    const screen=page.frameLocator('iframe[title="主机 Chrome 网页"]');
    const change=async(lang:string)=>page.evaluate(async lang=>{
     await (window as unknown as Window&{changeInterfaceLanguage:(v:string)=>Promise<void>}).changeInterfaceLanguage(lang);
    },lang);
    const flags=()=>saves.filter(s=>!s.message).map(s=>s.rows[0]?.unread);
    await screen.getByText(subject,{exact:true}).waitFor();
    // This sheet is sent once, separately from the canonical mailbox tree.
    // Losing the surface on a pending command can leave a clickable, unstyled inbox.
    const surface=await page.locator('iframe[title="主机 Chrome 网页"]').elementHandle();
    const checkSurface=async()=>{
     await expect.poll(()=>screen.locator('main [role="main"]').evaluate(node=>{
      const style=getComputedStyle(node);
      return [style.backgroundColor,node.getBoundingClientRect().height>=321];
     })).toEqual(['rgb(232, 240, 254)',true]);
     expect(await surface.evaluate(node=>node.isConnected)).toBe(true);
    };
    await checkSurface();
    expect(requests).not.toContain('snapshot');
    await expect.poll(()=>flags(),{timeout:6000}).toContain(true);
    await change('en');
    const toggle=button(page,'View saved mail');
    await toggle.waitFor();
    expect(await toggle.evaluate(el=>el.getBoundingClientRect().right<=innerWidth)).toBe(true);
    await change('zh-CN');
    await button(page,'查看主机邮件库').waitFor();
    expect(flags()).not.toContain(false);
    await screen.getByText(subject,{exact:true}).click();
    const actions=()=>host.pages()[0].evaluate(()=>(window as Window&{actions?:string[]}).actions);
    await expect.poll(actions,{timeout:5000}).toEqual(['login','read']);
    await screen.getByText('Workflow',{exact:true}).waitFor();
    await checkSurface();
    await screen.locator('a').filter({hasText:'Workflow'}).click();
    await expect.poll(actions,{timeout:5000}).toEqual(['login','read','workflow']);
    await screen.locator('img[alt="Build"]').waitFor();
    await expect.poll(()=>saves.some(s=>s.message?.text.includes('只在打开后出现的正文')),{timeout:6000}).toBe(true);
    await screen.getByText('收件箱',{exact:true}).click();
    await expect.poll(()=>flags().at(-1),{timeout:6000}).toBe(false);
    await screen.getByText(subject,{exact:true}).waitFor();
    await checkSurface();
    expect(documents).toEqual([provider.origin]);
    expect(blocked).toEqual([]);
    return;
   }
   if(fault==='foreign'){
    await page.getByText(/主机网页当前账号与这个邮箱不一致/).waitFor({timeout:5000});
    expect(saves).toEqual([]);
    expect(await page.locator('.mail-messages').getByText(subject).count()).toBe(0);
    expect(await page.locator('.mail-host-site iframe').isVisible()).toBe(false);
    expect(await host.pages()[0].evaluate(()=>(window as Window&{actions?:string[]}).actions)).toEqual(['login']);
    expect(await host.pages()[0].evaluate(()=>(window as Window&{batches?:number[]}).batches)).toEqual([0]);
   }else{
    await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByText(subject,{exact:true}).waitFor({timeout:5000});
    expect(await page.locator('.mail-panels').count()).toBe(0);
    expect(await page.locator('.mail-host-site').evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThan(300);
    await button(page,'返回小镇').click();
    await button(page,'进入 邮局').click();
    await page.frameLocator('iframe[title="主机 Chrome 网页"]').getByText(subject,{exact:true}).waitFor({timeout:5000});
    expect(documents).toEqual([provider.origin]);
   }
   await button(page,'查看主机邮件库').click();
   await page.getByText('归档测试',{exact:true}).waitFor();
   expect(blocked).toEqual([]);
   return;
  }
  await button(page,'添加邮箱').click();
  await button(page,provider.name).click();
  const dialog=page.getByRole('dialog',{name:'连接邮箱'});
  expect(await dialog.locator('input[type=password]').isVisible()).toBe(false);
  expect(await button(page,'仅在本机登录').count()).toBe(0);
  expect(await dialog.getByRole('checkbox',{name:'登录后自动收信'}).count()).toBe(0);
  expect(documents).toEqual([]);
  await button(page,'网页登录').click();
  const screen=page.frameLocator('iframe[title="主机 Chrome 网页"]');
  const login=screen.getByRole('button',{name:'模拟登录成功'});
  if(fault==='loginFrame'){
   // Only attach the child after the client has painted the initial shell.
   const loading=screen.getByText('正在加载登录组件…',{exact:true});
   await loading.waitFor();
   const website=host.pages()[0];
   await website.evaluate(url=>{
    const frame=document.createElement('iframe');
    frame.name=frame.id='login_frame';frame.width='260';frame.height='200';frame.src=url;
    document.querySelector('main')!.replaceChildren(frame);
   },qqLoginUrl);
   const child=screen.frameLocator('iframe'),spinner=child.getByText('正在准备扫码登录…',{exact:true});
   await spinner.waitFor();
   await loading.waitFor({state:'hidden'});
   // Updating the provider child must reach the already mounted nested surface.
   const label='QQ 扫码登录演示区';
   const sourceFrame=website.frameLocator('iframe');
   // An uncompressed solid square exercises a long inline PNG without
   // copying a real sign-in image or requiring any external request.
   const png=await sharp({create:{width:186,height:186,channels:3,background:'#1767be'}})
    .png({compressionLevel:0}).toBuffer();
   const background='url("data:image/png;base64,'+png.toString('base64')+'")';
   expect(background.length).toBeGreaterThan(32*1024);
   expect(background.length).toBeLessThan(200*1024);
   await sourceFrame.locator('main').evaluate((node,background)=>{
    const panel=document.createElement('section');
    panel.textContent='QQ 扫码登录演示区';
    Object.assign(panel.style,{width:'180px',height:'160px',backgroundImage:background});
    node.replaceChildren(panel);
   },background);
   await sourceFrame.getByText(label,{exact:true}).waitFor();
   await spinner.waitFor({state:'hidden'});
   const panel=child.getByText(label,{exact:true});
   await panel.waitFor({state:'visible'});
   await expect.poll(()=>panel.evaluate(async node=>{
    const url=/^url\("(blob:[^"]+)"\)$/.exec(getComputedStyle(node).backgroundImage)?.[1];
    if(!url)return 'missing local image';
    const image=new Image();image.src=url;
    await image.decode();
    return [image.naturalWidth,image.naturalHeight];
   }),{timeout:5000}).toEqual([186,186]);
   const box=await panel.boundingBox();
   expect(box).not.toBeNull();
   const viewport=page.viewportSize()!;
   expect(Math.min(viewport.width,box!.x+box!.width)-Math.max(0,box!.x)).toBeGreaterThan(100);
   expect(Math.min(viewport.height,box!.y+box!.height)-Math.max(0,box!.y)).toBeGreaterThan(100);
   await page.locator('.mail-host-status').filter({hasText:/请在官网验证/}).waitFor();
   expect(await page.getByText(/网页未能加载|此邮箱网页已关闭|主机的浏览器暂不可用/).count()).toBe(0);
   expect(documents).toEqual([provider.origin,new URL(qqLoginUrl).origin]);
   expect(backend.list(owner).tabs).toHaveLength(1);
   expect(blocked).toEqual([]);
   return;
  }
  if(fault==='blank'){
   await page.getByText(/正在加载 Gmail 网页/).waitFor({timeout:8000});
   // A healthy host can remain on the loading shell before sign-in appears.
   await page.waitForTimeout(11500);
   expect(await page.getByText(/网页未能加载/).count()).toBe(0);
   expect(backend.list(owner).tabs).toHaveLength(1);
   expect(await page.getByText(/写信和回复请在官网完成/).count()).toBe(0);
   await button(page,'简洁视图').click();
   await host.pages()[0].evaluate(()=>{document.body.innerHTML='<input type="password"><button>模拟登录成功</button>';});
   // Late updates must not take the user back into the dismissed website.
   await page.getByText('请在 Gmail 官网完成登录').waitFor({timeout:4000});
   expect(await page.locator('.mail-host-site iframe').isVisible()).toBe(false);
   await button(page,'继续网页登录').click();
  }
  if(fault){
   await login.waitFor({timeout:14000});
   await page.getByText(/请在官网验证/).waitFor({timeout:3000});
   expect(documents).toEqual([provider.origin]);
   expect(backend.list(owner).tabs).toHaveLength(1);
   if(fault==='bridge')expect(surfaces).toBe(2);
   expect(blocked).toEqual([]);
   return;
  }
  await login.waitFor();
  expect(documents).toEqual([provider.origin]);
  const actions=()=>host.pages()[0].evaluate(()=>(window as Window&{actions?:string[]}).actions);
  expect(await actions()).toEqual([]);
  expect(await host.pages()[0].locator('input').evaluateAll(nodes=>nodes.map(n=>(n as HTMLInputElement).value.length))).toEqual([0,0]);
  const official=page.getByRole('region',{name:provider.name+'官网'});
  if(desktop)await official.waitFor();
  await login.click();
  await screen.getByText(subject,{exact:true}).waitFor();
  expect(await dialog.count()).toBe(0);
  expect(await official.isVisible()).toBe(true);
  expect(await page.locator('.mail-panels').count()).toBe(0);
  expect(await button(page,'开启自动收信').count()).toBe(0);
  // The alternative lightweight reader remains opt-in. It shares the
  // website's existing tab, not a second login or the desktop's webview.
  await button(page,'简洁视图').click();
  if(desktop){
   await official.waitFor({state:'hidden'});
   expect(await dialog.count()).toBe(0);
   const items=page.locator('.mail-messages button');
   const hostPage=host.pages()[0];
   const batches=()=>hostPage.evaluate(()=>(window as Window&{batches?:number[]}).batches);
   if(total===17){
    await items.filter({hasText:'第 17 封测试来信'}).waitFor();
    expect(await items.locator('strong').allTextContents()).toEqual(Array.from({length:17},(_,i)=>'第 '+(i+1)+' 封测试来信'));
    expect(await page.locator('.mail-messages button.unread').count()).toBe(17);
    expect(await batches()).toEqual([0,4,8,12]);
   }else{
    const list=page.getByRole('region',{name:'邮件列表'});
    const bottom=()=>list.evaluate(el=>{el.scrollTop=el.scrollHeight;});
    for(const count of [20,40,47]){
     if(count>20)await bottom();
     await list.getByRole('status').filter({hasText:count+' / 47 封'}).waitFor();
     await list.getByRole('progressbar').waitFor({state:'detached'});
     if(count<47)await button(page,'加载旧邮件').waitFor();
     else expect(await button(page,'加载旧邮件').count()).toBe(0);
     // Measure the actual provider, so masking a fully prefetched list in
     // the client would still fail this check.
     const starts=Array.from({length:Math.floor(count/4)},(_,i)=>i*4);
     if(count===47)starts.push(42);
     expect(await batches()).toEqual(starts);
     expect(await actions()).toEqual(['login']);
    }
    await bottom();
    await items.filter({hasText:'第 47 封测试来信'}).waitFor();
    await list.evaluate(el=>{el.scrollTop=0;});
   }
   expect(await page.getByText(address,{exact:true}).isVisible()).toBe(true);
   expect(await page.locator('.mail-reader .mail-plain').count()).toBe(0);
   expect(await actions()).toEqual(['login']);
   expect(await hostPage.locator('#thread-2').count()).toBe(0);
   await items.filter({hasText:subject}).click();
   const reader=page.locator('.mail-reader');
   await reader.getByText('仅按需读取 thread-2',{exact:true}).waitFor();
   expect(await reader.getByRole('heading',{name:subject,exact:true}).isVisible()).toBe(true);
   await expect.poll(()=>saves.some(snapshot=>snapshot.message?.text==='仅按需读取 thread-2')).toBe(true);
   const saved=saves.find(snapshot=>snapshot.message);
   expect(saved?.message?.key).toBe(saved?.rows.find(row=>row.subject===subject)?.key);
   expect(saved?.address).toBe(address);
   expect(await actions()).toEqual(['login','thread-2']);
   expect((await batches())?.at(-1)).toBe(0);
   expect(await official.isVisible()).toBe(false);
   const calls=await page.evaluate(()=>(window as DesktopProbe).localMailActions);
   expect(calls).toEqual([]);
   expect(calls?.filter(action=>action!=='list')).toEqual([]);
   expect(context.pages()).toHaveLength(1);
   expect(backend.list(owner).tabs).toHaveLength(1);
   expect(documents).toEqual([provider.origin]);
   expect(blocked).toEqual([]);
   return;
  }
  const row=page.locator('.mail-messages button').filter({hasText:subject});
  await row.waitFor();
  const surface=page.locator('.mail-host-site iframe[title="主机 Chrome 网页"]');
  if(provider.id==='gmail'){
   await button(page,'打开官网').click();
   await official.waitFor();
   await screen.getByText(subject,{exact:true}).waitFor({timeout:3000});
   await button(page,'简洁视图').click();
   await row.waitFor();
   expect(await surface.count()).toBe(1);
   expect(await surface.isVisible()).toBe(false);
   expect(documents).toEqual([provider.origin]);
  }
  expect(await page.getByText(address,{exact:true}).isVisible()).toBe(true);
  expect(await actions()).toEqual(['login']);
  expect(await page.locator('.mail-reader').getByText('只在打开后出现的正文').count()).toBe(0);
  await row.click();
  await page.locator('.mail-reader').getByText('只在打开后出现的正文').waitFor();
  expect(await actions()).toEqual(['login','read']);
  expect(documents).toEqual([provider.origin]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(provider.id==='gmail')await checkGmailLayout(page,subject);
  await page.getByRole('combobox',{name:'邮箱账号'}).waitFor();
  expect(await page.evaluate(()=>[sessionStorage,localStorage].some(store=>
   Object.values(store).some(value=>/测试来信|只在打开后出现的正文|@example\.test/.test(value))
  ))).toBe(false);
  const tabs=()=>backend.list(owner).tabs.map(t=>t.tabId);
  const before=tabs();
  expect(before).toHaveLength(1);
  await button(page,'返回小镇').click();
  await button(page,'进入 邮局').click();
  await screen.getByText('只在打开后出现的正文',{exact:true}).waitFor();
  await button(page,'简洁视图').click();
  await page.locator('.mail-reader').getByText('只在打开后出现的正文').waitFor();
  await page.getByText(address,{exact:true}).waitFor();
  expect(tabs()).toEqual(before);
  expect(documents).toEqual([provider.origin]);
  expect(await actions()).toEqual(['login','read']);
  await button(page,'返回邮件列表').click();
  await row.waitFor();
  expect(await actions()).toEqual(['login','read','inbox']);
  // An app restart loses the interactive lease. A new top-level client
  // remembers only the provider and reuses the host's authenticated profile.
  await button(page,'返回小镇').click();
  await button(page,'进入 邮局').waitFor();
  await page.evaluate(()=>sessionStorage.clear());
  await page.reload();
  await button(page,'进入 邮局').click();
  await screen.getByText(subject,{exact:true}).waitFor();
  expect(await login.count()).toBe(0);
  await button(page,'简洁视图').click();
  await row.waitFor();
  await official.waitFor({state:'hidden'});
  expect(documents).toEqual([provider.origin,provider.origin]);
  expect(await host.pages().at(-1)!.evaluate(()=>(window as Window&{actions?:string[]}).actions)).toEqual([]);
  await button(page,'账号设置').click();
  page.once('dialog',dialog=>void dialog.accept());
  await button(page,'移除邮箱连接').click();
  await button(page,'添加第一个邮箱').waitFor();
  // The unrelated old client lease was not taken over or revoked.
  expect(tabs()).toEqual(before);
  expect(await page.evaluate(()=>Object.entries(localStorage).some(([key,value])=>key.endsWith('.providers')&&value!=='[]'))).toBe(false);
  expect(await page.getByText(address,{exact:true}).count()).toBe(0);
  expect(blocked).toEqual([]);
 }finally{
  acknowledge();
  await context.close();
  await ui.close();
  await backend.close();
  await source.close();
 }
}
