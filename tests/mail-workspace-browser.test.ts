import {mkdirSync,writeFileSync} from 'node:fs';
import {afterAll,beforeAll,it,expect} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
let vite:ViteDevServer,browser:Browser,url:string;
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const native='33333333-3333-4333-8333-333333333333',serverSession='44444444-4444-4444-8444-444444444444';
const account=(id:string)=>({id,address:id===a?'alice@example.test':'bob@example.test',label:id===a?'Alice':'Bob',provider:'qq',agentEnabled:false,status:'ready',authMethod:'password',revision:1});
const message=(id:string)=>({id:'message:1',folderId:'INBOX',subject:id===a?'Alice private':'Bob message',from:[{address:'friend@example.test'}],to:[],date:null,unread:true,flagged:false,hasAttachments:true,size:100,text:'Safe text',html:'<p>Safe HTML</p><script>parent.hacked=1</script><img src="https://tracker.invalid/pixel"><a href="javascript:alert(1)">bad</a><a href="https://example.test/verify">Verify account</a><a href="https://user:pass@example.test/private">Credential URL</a>',attachments:[{id:'attachment:1',name:'notes.txt',size:10,mimeType:'text/plain'}]});
async function fixture(page:Page,options:{pages?:URLSearchParams[];late?:boolean;uncertain?:boolean;missing?:boolean;wrongBody?:boolean;flags?:'hold'|'fail';viewport?:boolean;oauth?:boolean;serverTargets?:boolean}={}){
 page.setDefaultTimeout(8000);
 if(options.viewport)await page.addInitScript(()=>Object.defineProperty(window,'visualViewport',{configurable:true,value:Object.assign(new EventTarget(),{height:innerHeight,width:innerWidth,offsetTop:0,offsetLeft:0,scale:1})}));
 const messages:Record<string,ReturnType<typeof message>>={[a]:message(a),[b]:message(b)};
 let releaseFlags=()=>{},flagStartedResolve=()=>{};const flagStarted=new Promise<void>(r=>flagStartedResolve=r),flagGate=new Promise<void>(r=>releaseFlags=r);
 const posts:Array<{path:string;body:any}>=[];let release:()=>void=()=>{},draft:any,startedResolve:()=>void=()=>{};const started=new Promise<void>(r=>startedResolve=r);
 await page.route('**/api/**',async route=>{const req=route.request(),u=new URL(req.url()),path=u.pathname,id=path.includes(a)?a:b;
  if(req.method()==='POST'&&path==='/api/upload-transfers')return route.fulfill({status:404,json:{error:'fixture legacy upload'}});
  if(req.method()==='POST'&&path==='/api/attachments')return route.fulfill({json:{id:serverSession,name:'notes.txt',size:10,mimeType:'text/plain',url:'/api/attachments/'+serverSession}});
  if(req.method()==='POST'){const body=req.postDataJSON();posts.push({path,body});
   if(path.endsWith('/flags')){flagStartedResolve();if(options.flags==='hold')await flagGate;if(options.flags==='fail')return route.fulfill({status:503,json:{error:'标记未保存'}});messages[id]={...messages[id],...body};return route.fulfill({json:{ok:true}});}
   if(path==='/api/mail/accounts')return route.fulfill({json:account(a)});
   if(path==='/api/mail/oauth/start')return route.fulfill({json:{flowId:'synthetic-flow',authorizationUrl:'https://accounts.google.com/o/oauth2/v2/auth',expiresAt:'2099-01-01T00:00:00Z'}});
   if(path==='/api/mail/drafts'){draft={...body,id:'draft',revision:(draft?.revision??0)+1,cc:body.cc??'',bcc:body.bcc??'',attachmentIds:body.attachmentIds??[],updatedAt:'now'};return route.fulfill({json:draft});}
   if(path.endsWith('/import'))return [native,serverSession].includes(body.threadId)?route.fulfill({json:{threadId:body.threadId}}):route.fulfill({status:409,json:{error:'Not a native M destination'}});
   if(path.endsWith('/preview'))return route.fulfill({json:{draft,account:account(a),confirmationHash:'frozen',attachments:[]}});
   if(path.endsWith('/send'))return options.uncertain||(options.missing&&posts.filter(p=>p.path.endsWith('/send')).length===1)?route.abort('failed'):route.fulfill({json:{requestId:body.requestId,accountId:a,draftId:'draft',status:'sent'}});
   return route.fulfill({json:{ok:true}});
  }
  if(path==='/api/mail/oauth/status')return route.fulfill({json:{flowId:'synthetic-flow',status:'connected',account:account(a)}});
  if(path==='/api/codex-server')return options.serverTargets?route.fulfill({json:{sessions:[{id:serverSession,title:'Server destination'}]}}):route.fulfill({status:404,json:{error:'old host'}});
  if(path==='/api/mail/capabilities')return route.fulfill({json:{available:true,canConfigure:true,providers:[{id:'qq',name:'QQ 邮箱',help:'使用授权码'},{id:'gmail',name:'Gmail',oauth:'google',help:'应用专用密码'},{id:'outlook',name:'Outlook',oauth:'microsoft'},{id:'custom',name:'学校 / 其他'}],oauth:{google:!!options.oauth,microsoft:false},note:''}});
  if(path==='/api/mail/accounts')return route.fulfill({json:{accounts:[account(a),account(b)]}});
  if(path.startsWith('/api/mail/sends/')&&options.missing&&posts.filter(p=>p.path.endsWith('/send')).length===1)return route.fulfill({status:404,json:{error:'未找到回执'}});
  if(path.startsWith('/api/mail/sends/'))return route.fulfill({json:{requestId:path.split('/').at(-1),accountId:a,draftId:'draft',status:'uncertain',error:'核对已发送文件夹'}});
  if(path==='/api/mail/drafts'||path==='/api/mail/sends')return route.fulfill({json:{items:path.endsWith('drafts')&&draft?[draft]:options.uncertain&&draft?[{requestId:posts.find(p=>p.path.endsWith('/send'))?.body.requestId,draftId:'draft',accountId:a,status:'uncertain'}]:[],total:draft?1:0,nextOffset:null}});
  if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:b,name:'Project',roots:[],nativeProjectId:null}],sessions:[{id:a,projectId:b,title:'Selected Session',cwd:'',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now'},{id:'55555555-5555-4555-8555-555555555555',projectId:b,cwd:'',collaboration:'no_execute',updatedAt:'now',title:'Unsupported draft',nativeThreadId:null,agent:'codex',archived:false},{id:'66666666-6666-4666-8666-666666666666',projectId:b,cwd:'',collaboration:'no_execute',updatedAt:'now',title:'Unsupported ZCode',nativeThreadId:'88888888-8888-4888-8888-888888888888',agent:'zcode',archived:false},{id:'77777777-7777-4777-8777-777777777777',projectId:b,cwd:'',collaboration:'no_execute',updatedAt:'now',title:'Archived session',nativeThreadId:'99999999-9999-4999-8999-999999999999',agent:'codex',archived:true}],sync:{available:true,note:''},observedAt:'now'}});
  if(path.includes('/attachments/'))return route.fulfill({body:'safe attachment',contentType:'text/plain',headers:{'content-disposition':'attachment; filename=notes.txt'}});
  if(path.endsWith('/folders'))return route.fulfill({json:{items:[{id:'INBOX',name:'收件箱',role:'inbox',unread:messages[id].unread?1:0},{id:'Sent',name:'已发送',role:'sent'}]}});
  if(path.endsWith('/messages')&&options.pages){
   const cursor=u.searchParams.get('cursor');
   const start=cursor==='older'?19:cursor==='last'?39:options.pages.length?-1:0;
   options.pages.push(u.searchParams);
   const items=Array.from({length:cursor==='last'?1:20},(_,i)=>({...messages[id],id:'mail-'+(start+i),subject:'Letter '+(start+i)}));
   return route.fulfill({json:{items,cursor:!cursor?'older':cursor==='older'?'last':null,source:'cache',hostStored:true,syncedAt:'2026-11-08T00:00:00Z'}});
  }
  if(path.endsWith('/messages')){if(options.late&&id===a){startedResolve();await new Promise<void>(r=>release=r);}return route.fulfill({json:{items:[messages[id]],cursor:null,source:'server',syncedAt:'2026-11-08T00:00:00Z'}});}
  if(path.includes('/messages/'))return route.fulfill({json:options.wrongBody?{...messages[id],id:'different-id'}:messages[id]});
  return route.fulfill({status:404,json:{error:'fixture unsupported'}});
 });
 await page.goto(url);await page.getByLabel('邮箱账号').waitFor();if(options.late)await started;return {posts,release:()=>release(),flagStarted,releaseFlags};
}
beforeAll(async()=>{mkdirSync('.local/mail-20261108',{recursive:true});vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();url=`http://127.0.0.1:${(vite.httpServer!.address() as any).port}/tests/fixtures/mail-workspace.html`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
it('scrolls into older protocol mail 20 at a time, merges incoming rows and keeps manual loading',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const pages:URLSearchParams[]=[];
 try{
  await fixture(page,{pages});
  const rows=page.locator('.mail-messages li strong');
  await rows.nth(19).waitFor();
  expect(pages.map(p=>p.get('limit'))).toEqual(['20']);
  await page.locator('.mail-list').evaluate(el=>{
   el.scrollTop=el.scrollHeight;
   el.dispatchEvent(new Event('scroll'));
   el.dispatchEvent(new Event('scroll'));
  });
  await rows.nth(38).waitFor();
  expect(pages.map(p=>p.get('cursor'))).toEqual([null,'older']);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.getByText('Letter -1',{exact:true}).waitFor();
  expect(await rows.count()).toBe(40);
  await page.getByRole('button',{name:'加载更多邮件'}).click();
  await rows.nth(40).waitFor();
  expect(await rows.allTextContents()).toEqual(Array.from({length:41},(_,i)=>'Letter '+(i-1)));
  expect(pages.map(p=>[p.get('limit'),p.get('cursor')])).toEqual([['20',null],['20','older'],['20',null],['20','last']]);
 }finally{await page.close();}
},20000);
it('does not display a late response from the previously selected account',async()=>{const page=await browser.newPage();try{const f=await fixture(page,{late:true});await page.getByLabel('邮箱账号').selectOption(b);await page.getByText('Bob message',{exact:true}).waitFor();f.release();await expect.poll(()=>page.getByText('Alice private',{exact:true}).count()).toBe(0);}finally{await page.close();}},25000);
it('requires preview confirmation and preserves uncertain request identity without sending again',async()=>{const page=await browser.newPage();try{const f=await fixture(page,{uncertain:true});await page.getByRole('button',{name:'写邮件',exact:true}).click();await page.getByLabel('收件人', {exact:true}).fill('friend@example.test');await page.getByLabel('主题',{exact:true}).fill('Hello');await page.getByLabel('正文',{exact:true}).fill('Draft text');await page.getByRole('button',{name:'预览发送',exact:true}).click();await page.getByRole('heading',{name:'确认发送'}).waitFor();expect(f.posts.some(p=>p.path.endsWith('/send'))).toBe(false);await page.getByRole('button',{name:'确认发送',exact:true}).click();await page.getByText('发送结果待核对',{exact:true}).waitFor();await page.getByRole('button',{name:'核对回执'}).click();expect(f.posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(1);expect(f.posts.find(p=>p.path.endsWith('/send'))?.body.requestId).toMatch(/^[a-f0-9-]{36}$/);await page.evaluate(()=>sessionStorage.clear());await page.reload();await page.getByRole('button',{name:'主机草稿与回执'}).click();await page.getByText('Hello',{exact:true}).click();await page.getByText('发送结果待核对',{exact:true}).waitFor();expect(await page.getByRole('button',{name:'预览发送',exact:true}).isDisabled()).toBe(true);expect(f.posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(1);}finally{await page.close();}},25000);
it('isolates HTML, blocks tracking and uses list-to-reader navigation on a phone',async()=>{const page=await browser.newPage({viewport:{width:390,height:844}});const leaks:string[]=[];page.on('request',r=>{if(r.url().includes('tracker.invalid'))leaks.push(r.url());});try{await fixture(page,{viewport:true});await page.getByText('Alice private',{exact:true}).click();const frame=page.frameLocator('iframe[title="邮件正文"]');await frame.getByText('Safe HTML').waitFor();await page.screenshot({path:'.local/mail-20261108/ui-phone.png',fullPage:true});expect(await page.locator('iframe').getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');expect(await frame.locator('script,img,[onclick]').count()).toBe(0);expect(leaks).toEqual([]);expect(await page.locator('body').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);await page.getByRole('button',{name:'返回邮件列表'}).click();await page.getByRole('button',{name:'写邮件',exact:true}).click();await page.getByLabel('正文',{exact:true}).fill('Phone draft');expect(await page.getByLabel('正文',{exact:true}).inputValue()).toBe('Phone draft');await page.evaluate(()=>{Object.assign(window.visualViewport!,{offsetTop:40,height:400});window.visualViewport!.dispatchEvent(new Event('resize'));window.visualViewport!.dispatchEvent(new Event('scroll'));});await page.getByLabel('正文',{exact:true}).scrollIntoViewIfNeeded();await expect.poll(async()=>{const box=await page.locator('.mail-overlay').boundingBox();return [box?.y,box?.height];}).toEqual([40,400]);await page.waitForTimeout(400);const overlay=await page.locator('.mail-overlay').boundingBox();expect([overlay?.y,overlay?.height]).toEqual([40,400]);expect(await page.getByLabel('正文',{exact:true}).evaluate(el=>el===document.activeElement)).toBe(true);}finally{await page.close();}},25000);

it('renders formatted mail links in place and only opens external images on an explicit click',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const requests:string[]=[];
  await page.context().route('https://**/*',route=>{
   requests.push(route.request().url());
   return route.fulfill({contentType:'text/html',body:'Opened'});
  });
  await fixture(page);
  const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const html=`<table width="920"><tr><th colspan="2">Build</th></tr><tr><td>Status</td>
   <td style="text-align:right;color:#114477;position:fixed;background-image:url(https://track.invalid/style)">
    <p>Finished <a target="_top" ping="https://track.invalid/ping" onclick="alert(1)" href="https://ci.invalid/run">View workflow</a></p>
   </td></tr></table>
   <img alt="Local chart" src="${pixel}">
   <a href="https://ci.invalid/report"><img alt="Report" src="https://images.invalid/chart" srcset="https://track.invalid/set"></a>
   <img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E"><img src="http://unsafe.invalid/chart">
   <a href="https://user:pass@unsafe.invalid/">private</a><a href="javascript:alert(1)">bad</a>
   <iframe src="https://track.invalid/frame"></iframe><meta http-equiv="refresh" content="0;url=https://track.invalid/refresh">`;
  await page.route('**/messages/*',route=>route.fulfill({json:{...message(a),html}}));
  await page.getByText('Alice private',{exact:true}).click();
  const frame=page.frameLocator('iframe[title="邮件正文"]');
  await frame.getByText('Build',{exact:true}).waitFor();
  const link=frame.locator('td p a');
  expect(await link.getAttribute('href')).toBe('https://ci.invalid/run');
  expect(await link.getAttribute('target')).toBe('_blank');
  expect(await link.getAttribute('rel')).toContain('noopener');
  expect(await frame.locator('th').getAttribute('colspan')).toBe('2');
  expect(await frame.locator('td').last().evaluate(el=>getComputedStyle(el).textAlign)).toBe('right');
  expect(await frame.locator('td').last().evaluate(el=>getComputedStyle(el).position)).toBe('static');
  expect(await frame.locator('html').evaluate(el=>el.scrollWidth<=innerWidth)).toBe(true);
  expect(await frame.locator('iframe,script,[onclick],[ping],[srcset],meta[http-equiv="refresh"]').count()).toBe(0);
  expect(await frame.locator('img').count()).toBe(1);
  await expect.poll(()=>frame.getByAltText('Local chart').evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(1);
  expect(await frame.locator('a[href]').evaluateAll(nodes=>nodes.map(x=>x.getAttribute('href'))))
   .toEqual(['https://ci.invalid/run','https://ci.invalid/report','https://images.invalid/chart']);
  expect(await frame.getByRole('link',{name:'Report',exact:true}).getAttribute('href')).toBe('https://ci.invalid/report');
  expect(requests).toEqual([]);
  const [opened]=await Promise.all([page.context().waitForEvent('page'),frame.getByRole('link',{name:/images.invalid/}).click()]);
  await opened.waitForLoadState();
  expect(await opened.evaluate(()=>[window.opener===null,document.referrer])).toEqual([true,'']);
  expect(requests).toEqual(['https://images.invalid/chart']);
  await opened.close();
 }finally{await page.close();}
},20000);

it('checks cached inline mail images against type, size, count and total budgets without losing text or links',async()=>{
 const {default:sharp}=await import('sharp');
 const raster=(width:number,height:number)=>sharp({create:{width,height,channels:3,background:'#4681ce'}});
 const data=(type:string,bytes:Buffer)=>'data:image/'+type+';base64,'+bytes.toString('base64');
 const png=await raster(2,2).png().toBuffer();
 const logo=data('png',png);
 // Two tiny frames on a 5 MP canvas must count as 10 MP, without decoding it.
 const animated=await sharp({create:{width:2,height:4,pageHeight:2,channels:3,background:'#4681ce'}})
  .gif({keepDuplicateFrames:true}).toBuffer();
 animated.writeUInt16LE(2500,6);
 animated.writeUInt16LE(2000,8);
 const check=async(images:Record<string,string>,accepted:string[])=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try{
   await fixture(page);
   const html='<p>Report details</p>'+Object.entries(images).map(([alt,src])=>`<img alt="${alt}" src="${src}">`).join('')+
    '<a href="https://ci.invalid/report">Full report</a>';
   await page.route('**/messages/*',route=>route.fulfill({json:{...message(a),html}}));
   await page.getByText('Alice private',{exact:true}).click();
   const frame=page.frameLocator('iframe[title="邮件正文"]');
   await frame.getByText('Report details',{exact:true}).waitFor();
   expect(await frame.getByRole('link',{name:'Full report'}).getAttribute('href')).toBe('https://ci.invalid/report');
   expect(await frame.locator('img').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('alt')))).toEqual(accepted);
   const text=await frame.locator('body').textContent();
   for(const key of Object.keys(images))if(!accepted.includes(key))expect(text).toContain(key);
  }finally{await page.close();}
 };
 await check({
  animation:data('gif',animated),truncated:data('png',png.subarray(0,16)),
  mismatch:data('jpeg',png),invalid:'data:image/png;base64,AAAA',oversize:data('png',Buffer.concat([png,Buffer.alloc(128*1024)])),
  png:logo,gif:data('gif',await raster(3,3).gif().toBuffer()),jpeg:data('jpeg',await raster(4,4).jpeg().toBuffer()),
  webp:data('webp',await raster(5,5).webp().toBuffer()),fifth:data('png',await raster(6,6).png().toBuffer()),
 },['png','gif','jpeg','webp']);
 await check({
  first:data('png',await raster(2500,2000).png().toBuffer()),
  second:data('jpeg',await raster(2000,1600).jpeg().toBuffer()),small:logo,
 },['first','small']);
 const padded=data('png',Buffer.concat([png,Buffer.alloc(100*1024)]));
 await check({first:padded,repeated:padded,small:logo},['first','small']);
},30000);
it('preserves safe mail links as explicit actions without making remote requests',async()=>{const page=await browser.newPage();const remote:string[]=[];page.on('request',r=>{if(r.url().startsWith('https://example.test/'))remote.push(r.url());});try{await fixture(page);await page.getByText('Alice private',{exact:true}).click();await page.getByText('邮件链接 · 1',{exact:true}).click();await page.getByRole('link',{name:'Verify account'}).waitFor();expect(await page.getByRole('link',{name:'Verify account'}).getAttribute('href')).toBe('https://example.test/verify');expect(await page.getByRole('link',{name:'Verify account'}).getAttribute('rel')).toContain('noreferrer');expect(await page.getByRole('link',{name:'Credential URL'}).count()).toBe(0);expect(remote).toEqual([]);}finally{await page.close();}},20000);

it('shows honest OAuth readiness and submits custom school settings only on explicit connection',async()=>{const page=await browser.newPage();try{const f=await fixture(page);await page.getByRole('button',{name:'连接邮箱',exact:true}).click();await page.getByRole('button',{name:'Outlook',exact:true}).click();expect(await page.getByRole('button',{name:'使用 Microsoft 登录'}).isDisabled()).toBe(true);expect(await page.locator('input[type=password]').count()).toBe(0);await page.getByRole('button',{name:'学校 / 其他',exact:true}).click();await page.getByLabel('邮箱地址',{exact:true}).fill('student@example.test');await page.getByLabel('IMAP 服务器',{exact:true}).fill('imap.example.test');await page.getByLabel('SMTP 服务器',{exact:true}).fill('smtp.example.test');await page.getByLabel('客户端授权码 / 密码',{exact:true}).fill('synthetic-secret');await page.getByLabel('允许 Agent 读取邮件、整理附件和建立草稿（发送仍需本人确认）').check();expect(f.posts).toEqual([]);await page.getByRole('button',{name:'连接账号',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body.input).toMatchObject({provider:'custom',address:'student@example.test',agentEnabled:true,imap:{host:'imap.example.test',port:993,security:'tls'}});expect(f.posts[0].body.password).toBe('synthetic-secret');await expect.poll(()=>page.getByRole('dialog',{name:'连接邮箱',exact:true}).count()).toBe(0);}finally{await page.close();}},20000);
it('pages search within the selected folder and creates a reply draft with an explicit M import destination',async()=>{const page=await browser.newPage();try{const f=await fixture(page);const queries:URLSearchParams[]=[];await page.route('**/api/mail/accounts/*/messages?*',route=>{const u=new URL(route.request().url());queries.push(u.searchParams);return route.fulfill({json:{items:[{...message(a),id:u.searchParams.get('cursor')?'older':'newer',subject:u.searchParams.get('cursor')?'Older match':'Search match'}],cursor:u.searchParams.get('cursor')?null:'next-page',source:'server',syncedAt:'2026-11-08T00:00:00Z'}});});await page.getByLabel('搜索邮件').fill('annual report');await page.getByRole('button',{name:'搜索',exact:true}).click();await page.getByText('Search match',{exact:true}).waitFor();await page.getByRole('button',{name:'加载更多邮件'}).click();await page.getByText('Older match',{exact:true}).waitFor();expect(queries.at(-1)?.get('query')).toBe('annual report');expect(queries.at(-1)?.get('cursor')).toBe('next-page');await page.unroute('**/api/mail/accounts/*/messages?*');await page.getByRole('button',{name:'刷新邮件'}).click();await page.getByText('Alice private',{exact:true}).click();await page.getByRole('button',{name:'回复',exact:true}).waitFor();await page.screenshot({path:'.local/mail-20261108/ui-desktop.png',fullPage:true});await page.getByRole('button',{name:'回复',exact:true}).click();expect(await page.getByLabel('收件人',{exact:true}).inputValue()).toBe('friend@example.test');expect(await page.getByLabel('主题',{exact:true}).inputValue()).toBe('Re: Alice private');await page.getByRole('button',{name:'保存草稿',exact:true}).click();await page.getByText('草稿已保存在主机。',{exact:true}).waitFor();expect(f.posts.find(p=>p.path==='/api/mail/drafts')?.body.reply).toEqual({folderId:'INBOX',messageId:'message:1'});await page.getByRole('button',{name:'关闭草稿'}).click();const download=page.waitForEvent('download');await page.getByRole('button',{name:'下载',exact:true}).click();expect((await download).suggestedFilename()).toBe('notes.txt');await page.getByRole('button',{name:'存入 M',exact:true}).click();expect(await page.getByRole('button',{name:'确认存入所选会话'}).isDisabled()).toBe(true);await page.getByLabel('目标会话').selectOption(native);await page.getByRole('button',{name:'确认存入所选会话'}).click();await page.getByText('附件已保存在所选会话的 M 空间。').waitFor();expect(f.posts.find(p=>p.path.endsWith('/import'))?.body).toMatchObject({threadId:native,folderId:'INBOX',messageId:'message:1'});}finally{await page.close();}},25000);
it('loads mailbox and sanitizer modules only after opening the lazy mail surface',async()=>{const page=await browser.newPage();const modules:string[]=[];page.on('request',r=>{if(/MailWorkspace|MailBody|dompurify/.test(r.url()))modules.push(r.url());});try{await page.route('**/api/**',r=>r.fulfill({status:503,json:{error:'old host unavailable'}}));await page.goto(url+'?lazy');expect(modules).toEqual([]);await page.getByRole('button',{name:'打开邮箱'}).click();await page.getByRole('alert').waitFor();expect(modules.some(u=>u.includes('MailWorkspace'))).toBe(true);expect(modules.some(u=>u.includes('dompurify'))).toBe(true);writeFileSync('.local/mail-20261108/lazy-modules.json',JSON.stringify(modules.map(u=>new URL(u).pathname),null,2));expect(await page.getByRole('button',{name:'连接邮箱',exact:true}).isEnabled()).toBe(true);await page.getByRole('button',{name:'连接邮箱',exact:true}).click();await page.getByRole('button',{name:'网页登录',exact:true}).waitFor();expect(await page.locator('input[type=password]').count()).toBe(0);}finally{await page.close();}},20000);

it('allows only explicit same-ID resubmission after a missing receipt and unchanged confirmation',async()=>{const page=await browser.newPage();try{const f=await fixture(page,{missing:true});await page.getByRole('button',{name:'写邮件',exact:true}).click();await page.getByLabel('收件人',{exact:true}).fill('friend@example.test');await page.getByLabel('正文',{exact:true}).fill('One intended message');await page.getByRole('button',{name:'预览发送'}).click();await page.getByRole('button',{name:'确认发送',exact:true}).click();await page.getByRole('button',{name:'重新核对原发送预览'}).waitFor();expect(f.posts.filter(p=>p.path.endsWith('/send'))).toHaveLength(1);await page.getByRole('button',{name:'重新核对原发送预览'}).click();await page.getByRole('button',{name:'用原编号重新提交'}).click();await page.getByText('邮件服务器已接受',{exact:true}).waitFor();const writes=f.posts.filter(p=>p.path.endsWith('/send'));expect(writes).toHaveLength(2);expect(writes[1].body).toEqual(writes[0].body);expect(f.posts.filter(p=>p.path==='/api/mail/drafts')).toHaveLength(1);}finally{await page.close();}},20000);


it('marks a message read only after its matching body loads, including a successful retry',async()=>{
 const page=await browser.newPage();
 try{
  const options={wrongBody:true};
  const f=await fixture(page,options);
  const row=page.locator('.mail-messages button').filter({hasText:'Alice private'});
  await row.click();
  const retry=page.getByRole('button',{name:'重试读取正文'});
  await retry.waitFor();
  expect(await row.getAttribute('class')).toContain('unread');
  expect(f.posts).toEqual([]);
  options.wrongBody=false;
  await retry.click();
  await page.frameLocator('iframe[title="邮件正文"]').getByText('Safe HTML').waitFor();
  await expect.poll(()=>f.posts,{timeout:2500}).toEqual([{path:`/api/mail/accounts/${a}/messages/message%3A1/flags`,body:{folderId:'INBOX',unread:false}}]);
  await expect.poll(()=>row.getAttribute('class')).not.toContain('unread');
 }finally{await page.close();}
},20000);

it('projects successful read and star flags into the phone list and folder count without closing the reader',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const f=await fixture(page);const row=page.locator('.mail-messages button').filter({hasText:'Alice private'}),inbox=page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:/收件箱/});
  expect(await row.getAttribute('class')).toContain('unread');expect(await inbox.locator('small').textContent()).toBe('1');
  await row.click();
  await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();
  await page.getByRole('button',{name:'星标',exact:true}).click();await page.getByRole('button',{name:'取消星标',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回邮件列表'}).click();
  expect(await row.getAttribute('class')).not.toContain('unread');expect(await row.locator('.mail-message-from svg').count()).toBe(1);expect(await inbox.locator('small').count()).toBe(0);
  await row.click();await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();await page.getByRole('button',{name:'取消星标',exact:true}).click();
  await page.getByRole('button',{name:'星标',exact:true}).waitFor();await page.getByRole('button',{name:'标为未读',exact:true}).click();await page.getByRole('button',{name:'标为已读',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回邮件列表'}).click();expect(await row.getAttribute('class')).toContain('unread');expect(await row.locator('.mail-message-from svg').count()).toBe(0);expect(await inbox.locator('small').textContent()).toBe('1');
  expect(f.posts.map(p=>p.body.unread)).toEqual([false,undefined,undefined,true]);
  await row.click();
  await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();
  expect(f.posts.at(-1)?.body).toEqual({folderId:'INBOX',unread:false});
 }finally{await page.close();}
},20000);

it('leaves reader flags, list indicators and unread counts unchanged when flag writes fail',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const f=await fixture(page,{flags:'fail'});await page.getByText('Alice private',{exact:true}).click();
  await page.getByRole('alert').filter({hasText:'标记未保存'}).waitFor();
  expect(f.posts).toHaveLength(1);
  await page.getByRole('button',{name:'标为已读',exact:true}).click();await page.getByRole('alert').filter({hasText:'标记未保存'}).waitFor();
  expect(f.posts.map(p=>p.body.unread)).toEqual([false,false]);
  expect(await page.getByRole('button',{name:'标为已读',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'星标',exact:true}).click();await page.getByRole('alert').filter({hasText:'标记未保存'}).waitFor();
  expect(await page.getByRole('button',{name:'星标',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'返回邮件列表'}).click();const row=page.locator('.mail-messages button').filter({hasText:'Alice private'});
  expect(await row.getAttribute('class')).toContain('unread');expect(await row.locator('.mail-message-from svg').count()).toBe(0);expect(await page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:/收件箱/}).locator('small').textContent()).toBe('1');
 }finally{await page.close();}
},20000);

it('serializes pending flag changes across closing and reopening the same reader',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const f=await fixture(page,{flags:'hold'});await page.getByText('Alice private',{exact:true}).click();await f.flagStarted;
  await page.getByRole('button',{name:'返回邮件列表'}).click();await page.getByText('Alice private',{exact:true}).click();
  await page.getByRole('button',{name:'星标',exact:true}).waitFor();expect(await page.getByRole('button',{name:'标为已读',exact:true}).isDisabled()).toBe(true);expect(await page.getByRole('button',{name:'星标',exact:true}).isDisabled()).toBe(true);
  f.releaseFlags();await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();await page.getByRole('button',{name:'星标',exact:true}).click();await page.getByRole('button',{name:'取消星标',exact:true}).waitFor();
  expect(f.posts.filter(p=>p.path.endsWith('/flags')).map(p=>p.body)).toEqual([{folderId:'INBOX',unread:false},{folderId:'INBOX',flagged:true}]);
  await page.getByRole('button',{name:'返回邮件列表'}).click();expect(await page.locator('.mail-messages button').getAttribute('class')).not.toContain('unread');expect(await page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:/收件箱/}).locator('small').count()).toBe(0);
 }finally{await page.close();}
},20000);

it('does not project a late flag acknowledgement into another account with the same message ID',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  const f=await fixture(page,{flags:'hold'});await page.getByText('Alice private',{exact:true}).click();await f.flagStarted;
  await page.getByLabel('邮箱账号').selectOption(b);await page.getByText('Bob message',{exact:true}).waitFor();
  const acknowledgement=page.waitForResponse(r=>r.url().includes(a)&&r.url().endsWith('/flags'));f.releaseFlags();await acknowledgement;
  expect(await page.locator('.mail-messages button').getAttribute('class')).toContain('unread');expect(await page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:/收件箱/}).locator('small').textContent()).toBe('1');expect(f.posts.filter(p=>p.path.endsWith('/flags')).map(p=>p.path)).toEqual([`/api/mail/accounts/${a}/messages/message%3A1/flags`]);
  await page.getByText('Bob message',{exact:true}).click();await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();
  expect(f.posts.at(-1)?.path).toBe(`/api/mail/accounts/${b}/messages/message%3A1/flags`);
 }finally{await page.close();}
},20000);

it.each(['stale','error','pagination','pagination-error'] as const)('ignores pre-flag %s reads including errors/loading and keeps reader and back-navigation current',async kind=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  await fixture(page);await page.getByText('Alice private',{exact:true}).waitFor();
  let release!:()=>void,releaseFresh!:()=>void,held=0,mutated=false,freshStarted=false;const gate=new Promise<void>(r=>release=r),freshGate=new Promise<void>(r=>releaseFresh=r),pagination=kind.startsWith('pagination');
  const current=()=>({...message(a),unread:!mutated,flagged:mutated});
  await page.route('**/api/mail/accounts/**/flags',async route=>{mutated=true;await route.fulfill({json:{ok:true}});});
  await page.route('**/api/mail/accounts/*/folders?*',async route=>{const before=!mutated;if(before){held++;await gate;}await route.fulfill({json:{items:[{id:'INBOX',name:'收件箱',role:'inbox',unread:before?1:0}]}});});
  await page.route('**/api/mail/accounts/*/messages?*',async route=>{
   const query=new URL(route.request().url()).searchParams,old=current(),hold=!mutated&&(pagination?query.has('cursor'):query.has('refresh'));
   if(hold){held++;await gate;if(kind==='error'||kind==='pagination-error')return route.fulfill({status:409,json:{error:'过期读取不可覆盖新标记'}});}
   if(mutated&&kind==='pagination-error'){freshStarted=true;await freshGate;}
   return route.fulfill({json:{items:[old],cursor:pagination?'next':null,source:!mutated&&!pagination&&!hold?'cache':'server',syncedAt:'2026-11-08T00:00:00Z'}});
  });
  await page.getByRole('button',{name:'刷新邮件',exact:true}).click();await page.getByText('Alice private',{exact:true}).waitFor();
  if(pagination)await page.getByRole('button',{name:'加载更多邮件'}).click();
  await expect.poll(()=>held).toBe(2);
  await page.getByText('Alice private',{exact:true}).click();await page.getByRole('button',{name:'标为未读',exact:true}).waitFor();
  const lateError=kind==='pagination-error'?page.waitForResponse(r=>r.url().includes('cursor=')&&r.status()===409):null;
  if(lateError)await expect.poll(()=>freshStarted).toBe(true);
  release();if(lateError)await lateError;await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  if(lateError){expect(await page.getByText('正在同步邮件…',{exact:true}).count()).toBe(1);expect(await page.getByRole('button',{name:'加载更多邮件',includeHidden:true}).isDisabled()).toBe(true);releaseFresh();}
  expect(await page.getByRole('alert').count()).toBe(0);expect(await page.getByRole('button',{name:'标为未读',exact:true}).isVisible()).toBe(true);
  await page.getByRole('button',{name:'返回邮件列表'}).click();
  await expect.poll(()=>page.locator('.mail-messages button').getAttribute('class')).not.toContain('unread');
  expect(await page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:/收件箱/}).locator('small').count()).toBe(0);
  await expect.poll(()=>page.getByText('正在同步邮件…',{exact:true}).count()).toBe(0);
  if(pagination)expect(await page.getByRole('button',{name:'加载更多邮件'}).isEnabled()).toBe(true);
 }finally{await page.close();}
},20000);

it('applies uploaded attachments and unlocks save/preview after the StrictMode setup replay',async()=>{
 const page=await browser.newPage();try{
  const f=await fixture(page);await page.getByRole('button',{name:'写邮件',exact:true}).click();
  await page.locator('input[type=file]').setInputFiles({name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('attachment')});
  await page.getByText('已添加 1 个附件',{exact:false}).waitFor();
  await page.getByLabel('收件人',{exact:true}).fill('reader@example.test');await page.getByRole('button',{name:'保存草稿',exact:true}).click();await page.getByText('草稿已保存在主机。',{exact:true}).waitFor();
  expect(f.posts.find(p=>p.path==='/api/mail/drafts')?.body.attachmentIds).toEqual([serverSession]);
  expect(await page.getByRole('button',{name:'保存草稿',exact:true}).isEnabled()).toBe(true);
  await page.getByRole('button',{name:'预览发送',exact:true}).click();await page.getByRole('heading',{name:'确认发送'}).waitFor();
 }finally{await page.close();}
},20000);
it('handles a synthetic OAuth start and account result after StrictMode replay without closing its popup',async()=>{
 const page=await browser.newPage();try{
  await page.addInitScript(()=>{const state={closed:false,url:''};(window as any).mailPopup=state;window.open=(()=>({opener:null,close:()=>{state.closed=true;},location:{set href(value:string){state.url=value;}}})) as any;});
  const f=await fixture(page,{oauth:true});await page.getByRole('button',{name:'连接邮箱',exact:true}).click();await page.getByRole('button',{name:'Gmail',exact:true}).click();
  await page.getByText('高级设置 · 连接邮件客户端',{exact:true}).click();
  await page.getByRole('button',{name:'使用 Google 登录'}).click();
  await expect.poll(()=>page.getByRole('dialog',{name:'连接邮箱',exact:true}).count()).toBe(0);
  expect(await page.evaluate(()=>(window as any).mailPopup)).toEqual({closed:false,url:'https://accounts.google.com/o/oauth2/v2/auth'});
  expect(f.posts.filter(p=>p.path==='/api/mail/oauth/start')).toHaveLength(1);
 }finally{await page.close();}
},20000);
it.each([false,true])('offers only supported M file owners including Codex Server and verifies response identity (wrong destination: %s)',async mismatch=>{
 const page=await browser.newPage();try{
  const f=await fixture(page,{serverTargets:true});await page.getByText('Alice private',{exact:true}).click();await page.getByRole('button',{name:'存入 M',exact:true}).click();
  await expect.poll(()=>page.getByLabel('目标会话').locator('option').count()).toBe(3);
  expect(await page.getByLabel('目标会话').locator('option').allTextContents()).toEqual(['请选择会话','Selected Session','Server destination · Codex Server']);
  await page.getByLabel('目标会话').selectOption(serverSession);
  if(mismatch)await page.route('**/api/mail/accounts/**/import',r=>r.fulfill({json:{threadId:native}}));
  await page.getByRole('button',{name:'确认存入所选会话'}).click();
  if(mismatch){await page.getByRole('alert').filter({hasText:'附件保存位置不匹配'}).waitFor();expect(await page.getByText('附件已保存在所选会话的 M 空间。').count()).toBe(0);}
  else{await page.getByText('附件已保存在所选会话的 M 空间。').waitFor();expect(f.posts.find(p=>p.path.endsWith('/import'))?.body.threadId).toBe(serverSession);}
 }finally{await page.close();}
},20000);

it.each(['search','folder'] as const)('revalidates the current %s after a flag mutation invalidates its pending read',async destination=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});try{
  const f=await fixture(page,{flags:'hold'});await page.getByText('Alice private',{exact:true}).click();await f.flagStarted;
  let committed=false,reads=0;
  await page.route('**/api/mail/accounts/*/messages?*',route=>{const query=new URL(route.request().url()).searchParams;
   expect(destination==='search'?query.get('query'):query.get('folderId')).toBe(destination==='search'?'new-query':'Sent');reads++;
   return committed?route.fulfill({json:{items:[{...message(a),subject:'Current view result',folderId:query.get('folderId'),unread:false}],cursor:null,source:'server',syncedAt:'2026-11-08T00:00:00Z'}}):route.fulfill({status:409,json:{error:'pre-mutation query was invalidated'}});
  });
  await page.getByRole('button',{name:'返回邮件列表'}).click();
  if(destination==='search'){await page.getByLabel('搜索邮件').fill('new-query');await page.getByRole('button',{name:'搜索',exact:true}).click();}
  else await page.getByRole('navigation',{name:'邮箱文件夹'}).getByRole('button',{name:'已发送',exact:true}).click();
  await expect.poll(()=>reads).toBe(1);committed=true;f.releaseFlags();
  await page.getByText('Current view result',{exact:true}).waitFor();expect(reads).toBeGreaterThan(1);
  expect(await page.getByText('Alice private',{exact:true}).count()).toBe(0);expect(await page.getByRole('alert').count()).toBe(0);
  await expect.poll(()=>page.getByText('正在同步邮件…',{exact:true}).count()).toBe(0);
 }finally{await page.close();}
},20000);

it('keeps Chen mail drafts within the phone viewport with accessible touch targets',async()=>{
 const page=await browser.newPage({viewport:{width:360,height:680},hasTouch:true});
 try{
  await fixture(page);
  await page.addStyleTag({path:'src/client/chen-appearance.css'});
  await page.evaluate(()=>{document.documentElement.dataset.interfaceTheme='navigator';document.documentElement.dataset.theme='dark';});
  const write=page.getByRole('button',{name:'写邮件',exact:true});
  expect((await write.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await write.click();
  const draft=page.getByRole('dialog',{name:'邮件草稿'}),close=draft.getByRole('button',{name:'关闭草稿'});
  await close.waitFor();
  const box=(await draft.boundingBox())!;
  expect(box.y+box.height).toBeCloseTo(680,0);
  expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await draft.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await close.click();
  await draft.waitFor({state:'hidden'});
 }finally{await page.close();}
},20000);
