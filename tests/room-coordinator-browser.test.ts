import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const id='11111111-1111-4111-8111-111111111111';
const otherId='44444444-4444-4444-8444-444444444444';
async function open(width=390,app=false){const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(5000);const posts:any[]=[],errors:string[]=[],items:any[]=[{id:'hello',role:'assistant',kind:'agentMessage',text:'我可以为这个房间安排工作',timestamp:'2026-11-09T00:00:00Z'}];let lose=false;
 const tasks=[{id:'task1',requestId:'request1',title:'文件检查',executorTitle:'检查会话',state:'waiting',appSessionId:'33333333-3333-4333-8333-333333333333',objective:'检查文件',acceptance:'给出证据',result:'',error:'',updatedAt:'now'}];
 const history={before:null as string|null,hasMore:false},older:any[]=[];
 const room={mainSessionId:id,projectId:'22222222-2222-4222-8222-222222222222',revision:1,status:'idle',error:'',brief:'',updatedAt:'now',executionSessionLimit:10 as number|undefined},choices:any[]=[];
 const otherRoom={...room,mainSessionId:otherId,projectId:'55555555-5555-4555-8555-555555555555'},actions:Array<{sessionId:string;body:any}>=[];
 const coordinationReads={count:0};

 page.on('pageerror',e=>errors.push(e.message));const detail=(sessionId=id)=>({workspace:{sessionId,projectId:sessionId===otherId?otherRoom.projectId:room.projectId,source:'live'},session:{id:sessionId,provider:'deepseek',title:sessionId===otherId?'另一房间主会话':'主会话',cwd:'/fixture',model:'deepseek-flash',updatedAt:'now',archived:false,state:'idle',stateSource:'room',capabilities:{read:true,send:true,interrupt:false}},items,coverage:'complete',coverageNote:'',totalItems:items.length+older.length,observedAt:'now',historyPage:{...history},usage:{contextWindow:null,contextUsed:12,lastInputTokens:12,lastOutputTokens:4,cumulativeTokens:null,observedAt:'now',source:'deepseek',note:''}});
 await page.route('**/api/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;
  if(path==='/api/workspace/directory')return route.fulfill({json:{capabilities:{roomCoordinator:true},projects:[{id:'22222222-2222-4222-8222-222222222222',name:'测试房间',roots:['/fixture'],nativeProjectId:null}],sessions:[{id,projectId:'22222222-2222-4222-8222-222222222222',title:'主会话',cwd:'/fixture',nativeThreadId:null,agent:'deepseek',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:detail().session}],sync:{available:true,note:''},observedAt:'now'}});
  if(path.endsWith('/coordination/messages')){const body=req.postDataJSON();posts.push(body);if(!items.some(i=>i.id===body.requestId))items.push({id:body.requestId,clientRequestId:body.requestId,role:'user',kind:'userMessage',text:body.text});if(lose){lose=false;return route.abort('failed');}return route.fulfill({status:202,json:{requestId:body.requestId,received:true}});}
  const selected=path.includes('/'+otherId+'/')?otherRoom:room,view=()=>({room:selected,detail:detail(selected.mainSessionId),configured:true,model:'deepseek-flash',manifest:{sources:[],omitted:[],bytes:100,budget:48000},tasks,choices});
  if(path.endsWith('/coordination/actions')){const body=req.postDataJSON();posts.push(body);actions.push({sessionId:selected.mainSessionId,body});if(body.action!=='set-execution-limit'||(body.expectedExecutionSessionLimit===undefined?body.revision!==selected.revision:body.expectedExecutionSessionLimit!==selected.executionSessionLimit))return route.fulfill({status:409,json:{error:'房间执行会话上限已变化，请重新读取设置。'}});selected.executionSessionLimit=body.executionSessionLimit;selected.revision++;return route.fulfill({json:view()});}
  if(path.endsWith('/coordination')){coordinationReads.count++;return route.fulfill({json:view()});}
  if(path.endsWith('/history'))return route.fulfill({json:{threadId:id,items:older,hasMore:false,nextCursor:null,observedAt:'now'}});
  if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'one',detail:detail()}});
  return route.fulfill({status:404,json:{error:'unhandled'}});
 });await page.goto(origin+(app?'/tests/fixtures/app-workspace.html?workspaceSession='+id+'&roomUw=1':'/tests/fixtures/room-main.html'));await page.getByText('我可以为这个房间安排工作',{exact:true}).waitFor().catch(async e=>{console.error({errors,body:await page.locator('body').innerText()});throw e;});return {page,posts,errors,tasks,items,older,history,room,otherRoom,actions,choices,coordinationReads,lose(){lose=true;}};
}

it('keeps a floating settings window bound to its original room when the main page switches rooms',async()=>{
 const f=await open(1440);try{
  await f.page.goto(origin+'/tests/fixtures/room-main.html?roomUw=1');
  await f.page.getByRole('button',{name:'会话设置',exact:true}).click();
  const panel=f.page.getByRole('dialog',{name:'会话设置 · 主会话',exact:true});await panel.getByRole('spinbutton',{name:'执行会话上限'}).fill('4');
  await f.page.getByRole('button',{name:'切换房间',exact:true}).click();await f.page.getByRole('heading',{name:'另一房间主会话',exact:true}).waitFor();
  await panel.getByRole('button',{name:'保存房间设置',exact:true}).click();await panel.getByText('已保存此房间的设置。',{exact:true}).waitFor();
  expect(f.actions.map(action=>[action.sessionId,action.body.executionSessionLimit])).toEqual([[id,4]]);expect(f.otherRoom.executionSessionLimit).toBe(10);
  await panel.getByRole('button',{name:'关闭会话设置',exact:true}).click();await f.page.getByRole('button',{name:'房间设置',exact:true}).click();const settings=f.page.getByRole('dialog',{name:'房间设置',exact:true});
  await expect.poll(()=>settings.getByRole('spinbutton',{name:'执行会话上限'}).inputValue()).toBe('10');await settings.getByRole('spinbutton',{name:'执行会话上限'}).fill('7');await settings.getByRole('button',{name:'保存房间设置',exact:true}).click();await settings.getByText('已保存此房间的设置。',{exact:true}).waitFor();
  expect(f.actions.map(action=>[action.sessionId,action.body.executionSessionLimit])).toEqual([[id,4],[otherId,7]]);expect(f.room.executionSessionLimit).toBe(4);expect(f.errors).toEqual([]);
 }finally{await f.page.close();}
},20000);

it.each([390,1440])('saves this room execution limit through its actual floating settings window and retains it after reload at %spx',async width=>{
 const f=await open(width,true);try{
  const openUw=async()=>{await f.page.getByRole('button',{name:'会话设置',exact:true}).click();const panel=f.page.getByRole('dialog',{name:'会话设置 · 主会话',exact:true});return panel;};
  let panel=await openUw();const limit=panel.getByRole('spinbutton',{name:'执行会话上限'});await expect.poll(()=>limit.inputValue()).toBe('10');
  await limit.fill('12');f.room.revision++;await panel.getByRole('button',{name:'保存房间设置',exact:true}).click();await panel.getByText('已保存此房间的设置。',{exact:true}).waitFor();
  expect(f.posts).toEqual([expect.objectContaining({action:'set-execution-limit',executionSessionLimit:12,expectedExecutionSessionLimit:10})]);
  await f.page.reload();panel=await openUw();await expect.poll(()=>panel.getByRole('spinbutton',{name:'执行会话上限'}).inputValue()).toBe('12');
  await f.page.screenshot({path:`.local/room-settings-ui/uw-${width}.png`});
  await panel.getByRole('button',{name:'关闭会话设置',exact:true}).click();await f.page.getByRole('button',{name:'房间设置',exact:true}).click();
  const settings=f.page.getByRole('dialog',{name:'房间设置',exact:true});await expect.poll(()=>settings.getByRole('spinbutton',{name:'执行会话上限'}).inputValue()).toBe('12');
  expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.errors).toEqual([]);
 }finally{await f.page.close();}
},20000);

it('keeps an edited limit anchored to its original value and requires rereading after another device changes it',async()=>{
 const f=await open();try{
  await f.page.getByRole('button',{name:'房间设置',exact:true}).click();const settings=f.page.getByRole('dialog',{name:'房间设置',exact:true}),limit=settings.getByRole('spinbutton',{name:'执行会话上限'});
  await expect.poll(()=>limit.inputValue()).toBe('10');await limit.fill('12');
  const reads=f.coordinationReads.count;f.room.executionSessionLimit=6;f.room.revision++;
  await expect.poll(()=>f.coordinationReads.count,{timeout:5000}).toBeGreaterThan(reads+1);expect(await limit.inputValue()).toBe('12');
  await settings.getByRole('button',{name:'保存房间设置',exact:true}).click();await settings.getByText('房间执行会话上限已变化，请重新读取设置。',{exact:true}).waitFor();
  expect(f.room.executionSessionLimit).toBe(6);expect(await settings.getByText('已保存此房间的设置。',{exact:true}).count()).toBe(0);
  await settings.getByRole('button',{name:'重新读取房间设置',exact:true}).click();await expect.poll(()=>limit.inputValue()).toBe('6');await limit.fill('8');
  await settings.getByRole('button',{name:'保存房间设置',exact:true}).click();await settings.getByText('已保存此房间的设置。',{exact:true}).waitFor();
  expect(f.actions.map(action=>[action.body.expectedExecutionSessionLimit,action.body.executionSessionLimit])).toEqual([[10,12],[6,8]]);expect(f.room.executionSessionLimit).toBe(8);expect(f.errors).toEqual([]);
 }finally{await f.page.close();}
},15000);

it.each([390,1440])('pairs out-of-order worker replies with compact attributed excerpts without repeating their text at %spx',async width=>{
 const f=await open(width);try{
  const question=(id:string,text:string,timestamp:string)=>({id,role:'user',kind:'userMessage',text,timestamp});
  const q1=question('question-one','第一问：检查合同条款','2026-11-23T00:00:00Z'),q2=question('question-two','第二问：核对交付日期','2026-11-23T00:01:00Z');
  const original='此前已确认交付以双方签收为准。'+' 这段原会话讨论记录了双方确认的交付条件。'.repeat(20)+' 完整引用结尾。';
  const reply=(question:typeof q1,text:string)=>({id:'worker:'+question.id,role:'assistant',kind:'agentMessage',text,assistantPhase:'final',roomReplyContext:{sourceMessageId:question.id,sourceQuestion:question.text,sourceAt:question.timestamp,taskId:question.id,executorTitle:'合同核对会话',appSessionId:f.tasks[0].appSessionId,excerpts:[{id:'original',sourceTitle:'原合同讨论',role:'assistant',text:original},...Array.from({length:9},(_,index)=>({id:'reference-'+index,sourceTitle:'相关讨论 '+index,role:'reference',text:('相关背景 '+index+' 的原文。').repeat(40)})),{id:'same-question',sourceTitle:'主问题',role:'user',text:question.text},{id:'same-reply',sourceTitle:'已有回复',role:'assistant',text}]}});
  f.items.push(q1,q2,reply(q2,'第二答：交付日期已核对。'));await f.page.getByRole('button',{name:'刷新主会话'}).click();
  await f.page.getByText('第二答：交付日期已核对。',{exact:true}).waitFor();
  const first=f.page.locator('[data-room-question-id="question-one"]'),second=f.page.locator('[data-room-question-id="question-two"]');
  expect(await first.locator('article.message').count()).toBe(1);expect(await second.locator('article.message').count()).toBe(2);
  f.items.push(reply(q1,'第一答：合同条款已检查。'));await f.page.getByRole('button',{name:'刷新主会话'}).click();await first.getByText('第一答：合同条款已检查。',{exact:true}).waitFor();
  const ordered=await f.page.locator('.room-exchange article.message').allTextContents();expect(ordered).toHaveLength(4);for(const [index,text]of [q1.text,'第一答：合同条款已检查。',q2.text,'第二答：交付日期已核对。'].entries())expect(ordered[index]).toContain(text);
  const preview=second.locator('.room-context-preview');expect(await preview.innerText()).toContain('此前已确认交付以双方签收为准。');expect((await preview.innerText()).length).toBeLessThan(190);
  expect(await preview.evaluate(element=>element.getBoundingClientRect().height<=2*parseFloat(getComputedStyle(element).lineHeight)+1)).toBe(true);expect(await second.locator('blockquote:visible').count()).toBe(0);
  await second.getByText('相关原文摘录',{exact:true}).click();await second.getByText('原合同讨论',{exact:true}).waitFor();expect(await second.locator('blockquote:visible').count()).toBe(10);expect(await second.locator('blockquote').first().textContent()).toContain(original);expect(await preview.isVisible()).toBe(false);
  expect(await f.page.getByText(q2.text,{exact:true}).count()).toBe(1);expect(await f.page.getByText('第二答：交付日期已核对。',{exact:true}).count()).toBe(1);
  expect(await second.locator('.message-heading').last().innerText()).toContain('合同核对会话');expect(f.errors).toEqual([]);
  await second.getByText('相关原文摘录',{exact:true}).click();expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await f.page.screenshot({path:`.local/room-settings-ui/paired-${width}.png`});
 }finally{await f.page.close();}
},20000);

it('keeps room routing automatic and does not expose editable settings on an old host',async()=>{
 const f=await open();try{
  f.room.executionSessionLimit=undefined;f.choices.push({roomId:id,messageId:'question-one',question:'手动选择执行目标',candidates:[{id:f.tasks[0].appSessionId,title:'手动目标'}]});
  await f.page.getByRole('button',{name:'刷新主会话'}).click();await f.page.getByRole('button',{name:'房间设置',exact:true}).click();const settings=f.page.getByRole('dialog',{name:'房间设置',exact:true});
  await settings.getByText('当前主机尚不支持修改执行会话上限。',{exact:true}).waitFor();expect(await settings.getByRole('button',{name:'保存房间设置',exact:true}).isEnabled()).toBe(false);
  await settings.getByRole('button',{name:'关闭房间设置',exact:true}).click();expect(await f.page.getByRole('button',{name:'手动目标',exact:true}).count()).toBe(0);
  await f.page.getByRole('button',{name:'执行会话',exact:true}).click();expect(await f.page.getByRole('button',{name:'跟进',exact:true}).count()).toBe(0);
 }finally{await f.page.close();}
},15000);
it('shares main-session drafts across views and opens the original worker for UW',async()=>{const f=await open();try{const input=f.page.getByRole('textbox',{name:'给房间主会话发送消息'});await input.fill('下一步检查');await f.page.getByRole('button',{name:'切换视图'}).click();await f.page.getByRole('button',{name:'切换视图'}).click();expect(await input.inputValue()).toBe('下一步检查');await f.page.getByRole('button',{name:'待回答 · 打开原会话'}).click();expect(await f.page.locator('output').textContent()).toBe('33333333-3333-4333-8333-333333333333');expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.errors).toEqual([]);}finally{await f.page.close();}},20000);
it('reconciles a lost acknowledgement without sending the saved message twice',async()=>{const f=await open(1440);try{f.lose();await f.page.getByRole('textbox',{name:'给房间主会话发送消息'}).fill('只保存一次');await f.page.getByRole('button',{name:'发送',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);await expect.poll(()=>f.page.getByRole('textbox',{name:'给房间主会话发送消息'}).inputValue()).toBe('');expect(f.posts).toHaveLength(1);expect(f.errors).toEqual([]);}finally{await f.page.close();}},20000);

it('opens the managed room through the actual project workspace without requiring a native Codex connection',async()=>{const f=await open(390,true);try{expect(await f.page.getByRole('textbox',{name:'给房间主会话发送消息'}).isVisible()).toBe(true);expect(await f.page.getByRole('button',{name:'连接 Codex',exact:true}).count()).toBe(0);expect(f.errors).toEqual([]);await f.page.screenshot({path:'.superpowers/sdd/2026-11-09-room-superagent/room-phone.png',fullPage:true});}finally{await f.page.close();}},20000);

it('shows durable replies with their speaker and keeps completed task controls out of the conversation',async()=>{
 const f=await open(1440);try{
  f.tasks[0].state='review';
  f.items.push({id:'worker:request1:digest',role:'assistant',kind:'agentMessage',text:'文件已检查，无需更改。'});
  await f.page.getByRole('button',{name:'刷新主会话'}).click();
  const answer=f.page.locator('article.message').filter({hasText:'文件已检查，无需更改。'});
  await answer.waitFor();expect(await answer.locator('.message-heading').innerText()).toContain('执行会话');
  const mainReply=f.page.locator('article.message').filter({hasText:'我可以为这个房间安排工作'});
  expect(await mainReply.locator('.message-heading').innerText()).toContain('房间主会话');
  expect(await f.page.getByRole('button',{name:'验收完成',includeHidden:true}).count()).toBe(0);
  expect(await f.page.getByText('检查文件',{exact:true}).isVisible()).toBe(false);
  expect(await f.page.getByText(/上下文与用量/).isVisible()).toBe(false);
  await f.page.getByRole('button',{name:'执行会话',exact:true}).click();
  await f.page.getByRole('button',{name:/打开执行会话/}).click();
  expect(await f.page.locator('output').textContent()).toBe('33333333-3333-4333-8333-333333333333');
 }finally{await f.page.close();}
},20000);

it('waits for the current host snapshot before displaying a prior visit on re-entry',async()=>{
 const f=await open();let release!:()=>void;
 const waiting=new Promise<void>(resolve=>{release=resolve;});
 try{
  const stale=f.page.getByText('已移除的旧路由',{exact:true});
  f.items.push({id:'reply:obsolete',role:'assistant',kind:'agentMessage',text:'已移除的旧路由'});
  await f.page.getByRole('button',{name:'刷新主会话'}).click();await stale.waitFor();
  const toggle=f.page.getByRole('button',{name:'切换视图'});
  await toggle.click();f.items.pop();
  await f.page.route('**/coordination',async route=>{await waiting;await route.fallback();});
  const request=f.page.waitForRequest(req=>new URL(req.url()).pathname.endsWith('/coordination'));
  await toggle.click();await request;
  expect(await stale.count()).toBe(0);
  release();await f.page.getByText('我可以为这个房间安排工作',{exact:true}).waitFor();
  expect(await stale.count()).toBe(0);
 }finally{release();await f.page.close();}
},20000);

it('replaces cleaned records in both recent and previously loaded history without losing a draft',async()=>{
 const f=await open();try{
  const row=(id:string,text:string)=>({id,role:'assistant',kind:'agentMessage',text});
  f.items.push(row('reply:stale','旧分派说明'));f.older.push(row('queued:old','更早的旧分派说明'));
  Object.assign(f.history,{before:'101',hasMore:true});
  await f.page.getByRole('button',{name:'刷新主会话'}).click();
  await f.page.getByRole('button',{name:'加载更早消息'}).click();
  await f.page.getByText('更早的旧分派说明',{exact:true}).waitFor();
  const input=f.page.getByRole('textbox',{name:'给房间主会话发送消息'});await input.fill('我的草稿');
  f.items.splice(1,1,{...row('result:task1:digest','原执行会话的回报'),assistantPhase:'final'});f.older.splice(0);
  Object.assign(f.history,{before:null,hasMore:false});
  await f.page.getByRole('button',{name:'刷新主会话'}).click();
  const answer=f.page.locator('article.message').filter({hasText:'原执行会话的回报'});
  await answer.waitFor();
  expect(await f.page.getByText('旧分派说明',{exact:true}).count()).toBe(0);
  expect(await f.page.getByText('更早的旧分派说明',{exact:true}).count()).toBe(0);
  expect(await answer.locator('.message-heading').innerText()).toContain('执行会话');
  expect(await input.inputValue()).toBe('我的草稿');
 }finally{await f.page.close();}
},20000);
