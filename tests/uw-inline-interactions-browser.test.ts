import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';
import type {CodexInteraction} from '../src/shared/codex-interactions';

for(const [engine,archived] of [['chrome',false],['webkit',false],['chrome',true]] as const)it(`${engine}: Chen ${archived?'keeps archived interaction records read-only':'moves the same pending question and approval between the transcript and session interactions'}`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:engine==='chrome'?{width:1280,height:840}:{width:390,height:760}});
  const threadId='44444444-4444-4444-8444-444444444444',reads={history:0,live:0,queue:0},answers:unknown[]=[];
  const detail=offlineSession({id:threadId,title:'待办测试'});
  detail.session.archived=archived;
  detail.session.capabilities={read:true,send:true,interrupt:true};
  detail.items=[{id:'body',role:'assistant',kind:'agentMessage',timestamp:null,text:'请确认下列请求。'}];
  const question:CodexInteraction={id:'async:address',threadId,sourceItemId:'address',turnId:'t',kind:'question',state:'unanswered',canIgnore:true,title:'登录页',blocking:false,questions:[{id:'url',header:'地址',question:'请提供网址。',isOther:false,isSecret:false,options:[]}]};
  const approval:CodexInteraction={id:'live-permission',threadId,turnId:'t',kind:'approval',title:'允许本次访问？',blocking:true,decisions:[{id:'allow-turn',label:'仅本轮允许'}]};
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[],total:0,loaded:0,partial:false,observedAt:detail.observedAt,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'initial',detail}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
   if(path.endsWith('/interactions/answer')){
    const body=route.request().postDataJSON();answers.push(body);
    return route.fulfill({json:{threadId,requestId:body.requestId,status:'resolved'}});
   }
   if(path.endsWith('/interactions')){
    const source=url.searchParams.get('source') as 'live'|'history';reads[source]++;
    return route.fulfill({json:{threadId,source,submissionReceipts:'question-uuid-v1',items:source==='live'?[approval]:[],questionHistory:source==='history'?[question]:[]}});
   }
   if(path.endsWith('/queue')){
    reads.queue++;
    return route.fulfill({json:{threadId,activeTurnId:'t',canSteer:true,items:[{id:'queued',text:'排队内容',imageCount:0,revision:'r',owned:true,canSteer:true,canDelete:true}]}});
   }
   if(path==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'fixture'}});
   return route.fulfill({json:{threadId,messages:[],tasks:[],canSend:true}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html?modern`);
  page.setDefaultTimeout(4500);
  const main=page.locator('.main-body'),inbox=page.getByRole('region',{name:'当前会话待处理事项'});
  const input='回答：请提供网址。',cards=page.locator('.codex-interaction-card');
  await page.getByRole('button',{name:/^会话交互 · 2 项待处理/}).waitFor();
  const composer=page.locator('.codex-composer textarea');
  await main.getByText('请确认下列请求。',{exact:true}).waitFor();
  if(archived){
   expect(await main.getByRole('button',{name:'仅本轮允许',disabled:false}).count()).toBe(0);
   expect(await main.getByRole('textbox',{name:input,disabled:false}).count()).toBe(0);
   expect(answers).toEqual([]);
   return;
  }
  await expect.poll(()=>main.locator('.codex-interaction-card').count()).toBe(2);
  expect(await main.locator('.codex-question-record').count()).toBe(0);
  expect(await main.getByText('当前会话一键忽略').count()).toBe(0);
  await composer.fill('保留普通草稿');
  await main.getByLabel(input).fill('https://example.test');
  await page.getByRole('button',{name:/^会话交互/}).click();
  expect(await inbox.getByLabel(input).inputValue()).toBe('https://example.test');
  expect(await cards.count()).toBe(2);
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  expect(await main.getByLabel(input).inputValue()).toBe('https://example.test');
  await page.getByRole('button',{name:/^会话交互/}).click();
  expect(await inbox.getByLabel(input).inputValue()).toBe('https://example.test');
  expect(await cards.count()).toBe(2);
  await inbox.getByLabel(input).fill('https://example.test/login');
  await inbox.getByRole('button',{name:'仅本轮允许'}).click();
  await expect.poll(()=>answers).toEqual([{requestId:'live-permission',decision:'allow-turn',clientRequestId:expect.any(String)}]);
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  expect(await main.getByLabel(input).inputValue()).toBe('https://example.test/login');
  await main.getByRole('button',{name:'发送回答'}).click();
  await expect.poll(()=>answers.length).toBe(2);
  expect(answers[1]).toEqual({requestId:'async:address',answers:{url:['https://example.test/login']},clientRequestId:expect.any(String)});
  expect(await cards.count()).toBe(0);
  expect(await composer.inputValue()).toBe('保留普通草稿');
  expect(await page.getByRole('button',{name:'立即发送'}).count()).toBe(1);
  expect(reads).toEqual({history:1,live:1,queue:1});
 }finally{await browser.close();await server.close();}
},30000);

for(const engine of ['chrome','webkit'] as const)it(`${engine}: session shows one question record, answers only in session interactions, and retains queue controls`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try{
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const context=await browser.newContext({viewport}),page=await context.newPage();page.setDefaultTimeout(6000);
   let question:CodexInteraction={id:'async:layout',threadId:'thread-test',turnId:'turn',sourceItemId:'question',kind:'question',state:'unanswered',canIgnore:true,title:'Codex 的问题',blocking:false,questions:[{id:'address',header:'地址',question:'请提供登录页的网址。',isOther:false,isSecret:false,options:[]}]};
   const answers:unknown[]=[],queueActions:unknown[]=[];
   let artifactReads=0;
   let showQueue!:()=>void;
   const queueReady=new Promise<void>(resolve=>{showQueue=resolve;});
   await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;let response:unknown={threadId:'thread-test',messages:[],tasks:[],canSend:false};
    if(path==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
    if(path.endsWith('/interactions/answer')){const body=route.request().postDataJSON();answers.push(body);question={...question,state:'answered',answerSource:'history',answers:body.answers};response={threadId:'thread-test',requestId:body.requestId,status:'resolved'};}
    else if(path.endsWith('/interactions'))response={threadId:'thread-test',items:[],questionHistory:[question]};
    else if(path.endsWith('/queue')){await queueReady;response={threadId:'thread-test',activeTurnId:'turn',canSteer:true,items:[{id:'queued',text:'稍后继续这项工作',imageCount:0,revision:'r',owned:true,canSteer:true,canDelete:true}]};}
    else if(path.includes('/queue/'))queueActions.push(route.request().postDataJSON());
    else if(path.endsWith('/artifacts')){artifactReads++;return route.fulfill({status:503,json:{error:'同步暂未完成，稍后自动重试。'}});}
    await route.fulfill({json:response});
   });
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html?inline`);
   const history=page.getByRole('article',{name:'Codex 问题记录',exact:true});
   await page.getByText('更早的问题与回答').click();await history.waitFor();
   await page.getByRole('button',{name:/^会话交互 · 1 项待处理/}).waitFor();
   expect(await page.locator('.codex-interaction-card').count(),'No duplicate editable question under the history').toBe(0);
   expect(await page.getByRole('button',{name:'当前会话一键忽略',exact:true}).count()).toBe(0);
   expect(await page.locator('.codex-inline-queue-host').evaluate(node=>node.getBoundingClientRect().height),'question must not reserve a bottom panel').toBe(0);
   showQueue();await page.getByRole('button',{name:'立即发送',exact:true}).waitFor();
   await history.getByRole('button',{name:'在会话交互中回答',exact:true}).click();
   const pending=page.getByRole('region',{name:'当前会话待处理事项',exact:true});
   const input=pending.getByRole('textbox',{name:'回答：请提供登录页的网址。',exact:true});
   await input.fill('https://example.com/login');
   expect(await page.locator('.codex-interaction-card').count()).toBe(1);
   await pending.getByRole('button',{name:'发送回答',exact:true}).click();
   await expect.poll(()=>answers.length).toBe(1);
   expect(answers).toEqual([{requestId:'async:layout',answers:{address:['https://example.com/login']}}]);
   expect(queueActions).toEqual([]);
   await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
   expect(await page.locator('.codex-interaction-card').count()).toBe(0);
   const composer=page.getByRole('textbox',{name:'主会话消息',exact:true});
   expect(await composer.evaluate(node=>{const r=node.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===node;})).toBe(true);
   expect(artifactReads).toBe(0);
   await context.close();
  }
 }finally{await browser.close();await server.close();}
},45000);

for(const engine of ['chrome','webkit'] as const)it(`${engine}: reads thumbnails on screen and retries a failed lookup on the document card`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try {
  const page=await browser.newPage({viewport:engine==='webkit'?{width:390,height:844}:{width:1280,height:800}});page.setDefaultTimeout(6000);
  const lookups:(string|null)[]=[];
  const ticket='253d420e-7695-46ec-8675-7aacd0bb0ee1';
  await page.route('**/api/**',async route=>{
   if(new URL(route.request().url()).pathname.endsWith('/artifacts')){
    lookups.push(new URL(route.request().url()).searchParams.get('lookup'));
    if(lookups.length===2)return route.fulfill({status:202,json:{items:[],pending:ticket}});
    return route.fulfill(lookups.length===1?{status:503,json:{error:'同步暂未完成，稍后自动重试。'}}:{json:{items:[{id:'file',sourceItemId:'output',name:'report.pdf',pageCount:3,pages:[]}]}});
   }
   return route.fulfill({json:{threadId:'thread-test',items:[],messages:[],tasks:[],questionHistory:[]}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html?inline&artifact&distant`);
  const card=page.getByRole('button',{name:'阅读 report.pdf'});
  await card.waitFor();expect(await card.isEnabled()).toBe(true);
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect(await card.evaluate(el=>el.getBoundingClientRect().top)).toBeGreaterThan(await page.evaluate(()=>innerHeight));
  expect(lookups).toEqual([]);
  await card.scrollIntoViewIfNeeded();
  const retry=page.locator('.uw-pdf-card').getByRole('button',{name:'重试缩略图'});
  await retry.waitFor();
  expect(await page.locator('.uw-history > details').count()).toBe(0);
  await retry.click();
  await card.getByText('PDF · 3 页').waitFor();
  expect(await page.getByText('文档缩略图同步失败').count()).toBe(0);
  expect(lookups).toEqual(['start','start',ticket]);
  const legacyReads:(string|null)[]=[];
  await page.route('**/artifacts*',route=>{
    const lookup=new URL(route.request().url()).searchParams.get('lookup');
    legacyReads.push(lookup);
    return route.fulfill(lookup?{status:400,json:{error:'请求参数不正确。'}}:
      {json:{items:[{id:'legacy',sourceItemId:'output',name:'report.pdf',pageCount:5,pages:[]}]}});
  });
  await page.reload();
  await card.scrollIntoViewIfNeeded();
  await card.getByText('PDF · 5 页').waitFor();
  expect(legacyReads).toEqual(['start',null]);
 }finally{await browser.close();await server.close();}
},30000);
