import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {mkdirSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
it('updates native replies on returning to the phone page without reloading or losing a new draft',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-uw-live-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});let reply='正在形成回答',complete=false,navigations=0;
  page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
  await page.route('**/api/**',route=>route.fulfill({json:{sessionId:a,requests:[{id:'receipt',requestId:'request',sessionId:a,text:'我的问题',reply,status:complete?'completed':'running',source:'native-desktop',createdAt:'2026-10-19T00:00:00Z',contextMode:'incremental',context:{messageCount:1100,includedMessageCount:99,complete:true}}],context:null,connection:{configured:complete,source:'native-desktop'},native:{available:true,choices:[{id:b,title:'固定的讨论'}],threadId:b,title:'固定的讨论',mode:'work',history:[],hasMore:false,busy:!complete,reason:''}}}));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-chatgpt.html`);
  await page.getByText('正在形成回答',{exact:true}).waitFor();await page.getByLabel('向 ChatGPT 提问').fill('下一条未发送草稿');
  await page.clock.install();await page.clock.pauseAt(new Date());
  reply='无需刷新就出现的最终回复';complete=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.getByText(reply,{exact:true}).waitFor({timeout:3000});
  expect(await page.getByLabel('向 ChatGPT 提问').inputValue()).toBe('下一条未发送草稿');expect(navigations).toBe(1);
  expect(await page.locator('.uw-gpt-turn').innerText()).toContain('本次补充 99 条');
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
it('keeps phone discussions scoped across navigation, refresh and unavailable hosts',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-uw-browser-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),requests:Record<string,any[]>={[a]:[],[b]:[]};let unavailable=false,release:(()=>void)|undefined;const posts:string[]=[];
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),id=url.pathname.includes(a)?a:b;
   if(unavailable)return route.fulfill({status:503,json:{error:'当前主机尚未启用 UW ChatGPT，请更新主机服务。'}});
   if(route.request().method()==='POST'){
    posts.push(url.pathname);const input=route.request().postDataJSON();
    const receipt={...input,id:'receipt',sessionId:id,status:'completed',reply:'这是 A 的独立讨论回复',model:'gpt-test',contextMode:'incremental',context:{messageCount:24,complete:false,note:'部分历史',memory:{mainSummarized:20,chatSummarized:0,recentMain:4,recentChat:0}},createdAt:'2026-10-18'};
    requests[id].push(receipt);await new Promise<void>(r=>release=r);return route.fulfill({json:receipt,status:202});
   }
   return route.fulfill({json:{sessionId:id,requests:requests[id],context:requests[id].at(-1)?.context??null,connection:{configured:true,source:'native-desktop',account:null,model:'gpt-test',reasoningEffort:'medium',verifiedAt:null,reason:''}}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-chatgpt.html`);
  const input=page.getByLabel('向 ChatGPT 提问');await expect.poll(()=>page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);
  await input.fill('A 的问题');await page.getByRole('button',{name:'发送',exact:true}).click();await expect.poll(()=>!!release).toBe(true);
  await page.getByRole('button',{name:'会话 B'}).click();await input.fill('B 的草稿');release!();
  await expect.poll(()=>input.inputValue()).toBe('B 的草稿');expect(await page.locator('body').innerText()).not.toContain('这是 A 的独立讨论回复');
  await page.getByRole('button',{name:'会话 A'}).click();await expect.poll(()=>page.locator('body').innerText()).toContain('这是 A 的独立讨论回复');
  expect(await input.inputValue()).toBe('');expect(posts).toEqual([`/api/uw/chatgpt/sessions/${a}/messages`]);
  await page.reload();await expect.poll(()=>page.locator('body').innerText()).toContain('这是 A 的独立讨论回复');
  expect(await page.locator('body').innerText()).toContain('本次使用历史摘要');expect(await page.locator('body').innerText()).toContain('本次仅发送新增消息');
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
  const artifacts=process.env.BUTLER_TEST_ARTIFACTS??'.local';
  mkdirSync(artifacts,{recursive:true});await page.screenshot({path:join(artifacts,'uw-chatgpt-phone.png'),fullPage:true});
  unavailable=true;await page.reload();await expect.poll(()=>page.locator('body').innerText()).toContain('当前主机尚未启用 UW ChatGPT');expect(await page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

it('opens only the selected phone session’s Magic Space for bound and unbound sessions',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-uw-browser-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});page.setDefaultTimeout(5000);
  const documents:string[]=[],chatRequests:string[]=[];
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.startsWith('/api/uw/chatgpt/'))chatRequests.push(path);
   if(path.endsWith('/documents')||path.endsWith('/documents/refresh')){
    if(path.endsWith('/documents'))documents.push(path);
    return route.fulfill({json:{items:[]}});
   }
   const threadId=path.includes(a)?a:b;
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,items:[],activeTurnId:null,canSteer:false}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-chatgpt.html?integrated`,{timeout:15000});
  const launcher=page.getByRole('button',{name:'打开 Mspace',exact:true});
  await launcher.waitFor({timeout:15000});
  const openSpace=async(title:string,threadId:string)=>{
   const before=documents.length;
   expect(await launcher.innerText()).toBe('Mspace');
   await launcher.tap();
   const space=page.getByRole('dialog',{name:'Magic Space · '+title,exact:true});
   await space.getByRole('region',{name:'Magic Space 文件空间',exact:true}).waitFor();
   await expect.poll(()=>documents[before]).toBe('/api/uw/codex/sessions/'+threadId+'/documents');
   expect(await page.getByRole('group',{name:'UW 助手与 Magic Space'}).count()).toBe(0);
   expect(await page.getByRole('dialog',{name:/UW 助手|会话交互/}).count()).toBe(0);
   expect(await page.getByLabel('向 ChatGPT 提问').count()).toBe(0);
   expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
   await space.getByRole('button',{name:'关闭 Magic Space',exact:true}).tap();
   await space.waitFor({state:'hidden'});
  };
  await openSpace('a',a);
  await page.getByRole('button',{name:'会话 B',exact:true}).tap();await openSpace('b',b);
  await page.getByRole('button',{name:'绑定 B',exact:true}).tap();await openSpace('b',b);
  await page.getByRole('button',{name:'会话 A',exact:true}).tap();await openSpace('a',a);
  expect(chatRequests).toEqual([]);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

it('uses the native account without exposing API setup and preserves the draft while selecting a conversation',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-uw-browser-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);const mutations:string[]=[];let selected=false;
  await page.route('**/api/**',route=>{
   if(route.request().method()==='POST'){mutations.push(new URL(route.request().url()).pathname);selected=true;return route.fulfill({json:{selected:true}});}
   return route.fulfill({json:{sessionId:a,requests:[],context:null,connection:{configured:selected,source:'native-desktop',account:null,model:'native',reasoningEffort:'',verifiedAt:null,reason:''},native:{available:true,choices:[{id:b,title:'主机上的讨论'}],mode:selected?'existing':null,threadId:selected?b:null,title:'主机上的讨论',canCreateWork:true,history:[],busy:false,hasMore:false,reason:''}}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-chatgpt.html`);
  await page.getByLabel('原生会话').waitFor();
  expect(await page.getByLabel('OpenAI API 密钥').count()).toBe(0);
  expect(await page.locator('body').innerText()).not.toContain('配置独立 GPT API');
  await page.getByLabel('向 ChatGPT 提问').fill('你好，你是谁');
  expect(await page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);
  await page.getByLabel('原生会话').selectOption(b);
  await expect.poll(()=>page.getByRole('button',{name:'发送',exact:true}).isEnabled()).toBe(true);
  expect(await page.getByLabel('向 ChatGPT 提问').inputValue()).toBe('你好，你是谁');
  expect(mutations).toEqual([`/api/uw/chatgpt/sessions/${a}/native`]);
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

it('shows local Agent discussion provenance without claiming native ChatGPT or enabling API sends',async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-uw-browser-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',route=>route.fulfill({json:{sessionId:a,requests:[{id:'external',requestId:'local-mcp:turn',sessionId:a,text:'讨论一下这个方案',reply:'来自本地工具的讨论结果',source:'local-mcp',status:'completed',model:'external-agent',error:null,context:null,inputTokens:null,outputTokens:null,createdAt:'2026-10-18',updatedAt:'2026-10-18'}],context:null,connection:{configured:false,source:null,account:null,model:'gpt-test',reasoningEffort:'medium',verifiedAt:null,reason:''}}}));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-chatgpt.html`);
  await page.getByText('来自本地工具的讨论结果',{exact:true}).waitFor();
  expect(await page.locator('.uw-gpt-assistant strong').innerText()).toBe('本地 Agent');
  expect(await page.locator('.uw-gpt-assistant').innerText()).toContain('通过本地主机工具写回');
  await page.getByLabel('向 ChatGPT 提问').fill('继续');expect(await page.getByRole('button',{name:'发送',exact:true}).isDisabled()).toBe(true);
  expect(await page.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:'.local/session-mcp-discussion-phone.png',fullPage:true});
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
