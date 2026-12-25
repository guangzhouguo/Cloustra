import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {mkdir} from 'node:fs/promises';
import type {AgentSessions} from '../src/shared/agent-session.js';
let server:ViteDevServer,browser:Browser,base:string;
const id='11111111-1111-4111-8111-111111111111',taskId='code:'+id;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});await mkdir('.local/test-artifacts/agent-sessions',{recursive:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const caps={version:1,available:true,local:true,text:true,code:true,plan:true,leadModes:['auto'],codeLead:'codex',profiles:[],sessionObservation:'public-v1'};
const task={id:taskId,native:{kind:'code',id},kind:'code',objective:'修复空值处理，补齐测试',leadMode:'deep',leadAgent:'codex',expertPolicy:'codex',leadReason:'按已有合同执行',status:'running',revisions:0,runs:[id],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:null,digest:null,updatedAt:1,actions:[],historical:false};
function initial():AgentSessions{return {version:1,taskId,warnings:[],sessions:[
 {id:taskId+'/session/owned',label:'主 Agent',provider:'Codex',role:'main',objective:task.objective,status:'acked',threadId:'owned',guidance:{mode:'active-turn',commandId:'command'},turns:[{id:'earlier',turnId:'turn0',createdAt:1,status:'completed',output:'第一轮结果',activities:[],guidance:[]},{id:'command',turnId:'turn1',createdAt:2,status:'acked',output:null,activities:[{id:'summary',threadId:'owned',turnId:'turn1',kind:'summary',text:'准备定位空值处理与对应测试。',at:2,complete:false},{id:'tool',threadId:'owned',turnId:'turn1',kind:'tool',text:'code_test · inProgress',at:3,complete:false}],guidance:[]}]},
 {id:taskId+'/session/worker',label:'边界测试 Agent',provider:'Codex',role:'worker',objective:'检查边界情况',status:'completed',threadId:'worker',guidance:{mode:'unavailable',reason:'会话已完成。'},turns:[{id:'worker-command',turnId:'worker-turn',createdAt:1,status:'completed',output:'边界核对完成',activities:[{id:'worker-progress',threadId:'worker',turnId:'worker-turn',kind:'message',text:'已定位边界',at:1,complete:false}],guidance:[]}]}
]};}
async function fixture(page:Page,{old=false,lose=false,progress=false}={}){
 let data=initial(),posts:any[]=[],reads=0,loseNext=lose;const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
 if(progress){data.sessions[1].turns[0].activities=[{id:'worker-progress',threadId:'worker',turnId:'worker-turn',kind:'message',summarySource:'agent-progress',text:'[进度摘要] 已按 COUNT 要求验证负数归零。',at:1,complete:true}];}
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  if(path.endsWith('/sessions')){reads++;return route.fulfill({json:data});}
  if(path.endsWith('/guidance')){
   const input=request.postDataJSON();posts.push(input);const receipt={id:input.requestId,commandId:input.commandId,text:input.text,state:'delivered',delivery:'active-turn',createdAt:3,updatedAt:3};
   if(!data.sessions[0].turns[1].guidance.length)data.sessions[0].turns[1].guidance.push(receipt as any);
   if(loseNext){loseNext=false;return route.abort('failed');}return route.fulfill({json:receipt});
  }
  let value:unknown={};if(path==='/api/agent-tasks/capabilities')value=old?{...caps,sessionObservation:undefined}:caps;
  else if(path==='/api/agent-tasks')value={tasks:[task],warnings:[]};
  else if(path==='/api/agent-tasks/'+taskId)value={task,contract:null,evidence:{files:[],tests:[],verified:false,treeHash:null},events:[]};
  else if(path.includes('/acceptance/'))value={enabled:false};
  return route.fulfill({json:value});
 });
 await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html?agentTaskKind=code&agentTaskId='+id);
 return {posts,errors,get reads(){return reads;},update(){data=structuredClone(data);data.sessions[0].turns[1].activities[0].text='已找到空值处理缺口，准备补齐测试。';}};
}
it.each([{width:1280,height:900},{width:390,height:844}])('shows per-agent histories and live summaries without replacing drafts or overflowing at %j',async viewport=>{
 const page=await browser.newPage({viewport}),f=await fixture(page);
 try{
  await page.getByText('准备定位空值处理与对应测试。',{exact:true}).first().waitFor();
  await page.getByLabel('补充引导',{exact:true}).fill('先核对空字符串\n再修改');
  f.update();await page.getByRole('button',{name:'刷新会话',exact:true}).click();await page.getByText('已找到空值处理缺口，准备补齐测试。',{exact:true}).first().waitFor();
  expect(await page.getByLabel('补充引导',{exact:true}).inputValue()).toBe('先核对空字符串\n再修改');
  await page.getByRole('button',{name:'查看之前 1 轮',exact:true}).click();await page.getByText('第 1 轮 · 已完成',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Agent 会话列表'}).getByRole('button',{name:/边界测试 Agent/}).click();expect(await page.getByLabel('补充引导',{exact:true}).isDisabled()).toBe(true);await page.getByText('此轮没有公开思考摘要；可查看已有计划、消息及结果。',{exact:true}).waitFor();await page.getByText('执行消息 · 过程片段',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Agent 会话列表'}).getByRole('button',{name:/主 Agent/}).click();expect(await page.getByLabel('补充引导',{exact:true}).inputValue()).toBe('先核对空字符串\n再修改');
  await page.getByRole('button',{name:'发送补充引导',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);await page.getByText('已送入当前轮',{exact:true}).waitFor();expect(f.posts[0]).toMatchObject({sessionId:taskId+'/session/owned',commandId:'command',text:'先核对空字符串\n再修改'});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'.local/test-artifacts/agent-sessions/'+viewport.width+'.png',fullPage:true});expect(f.errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('keeps the exact pending request across reload, checks it explicitly and never auto-reposts',async()=>{
 const page=await browser.newPage(),f=await fixture(page,{lose:true});
 try{
  await page.getByLabel('补充引导',{exact:true}).fill('保留已有配置');await page.getByRole('button',{name:'发送补充引导',exact:true}).click();await page.getByRole('button',{name:'核对原请求',exact:true}).waitFor();
  await page.reload();await page.getByRole('button',{name:'核对原请求',exact:true}).waitFor();expect(f.posts).toHaveLength(1);
  await page.getByRole('button',{name:'核对原请求',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(2);expect(f.posts[1]).toEqual(f.posts[0]);await expect.poll(()=>page.getByRole('button',{name:'核对原请求',exact:true}).count()).toBe(0);
 }finally{await page.close();}
},30000);
it('labels public progress separately from native reasoning and does not carry summaries between sessions',async()=>{
 const page=await browser.newPage(),f=await fixture(page,{progress:true});
 try{
  await page.getByText('最新思考摘要 · 模型原生',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Agent 会话列表'}).getByRole('button',{name:/边界测试 Agent/}).click();
  await page.getByText('最新进度摘要 · Agent 公开说明',{exact:true}).waitFor();
  await page.getByText('已按 COUNT 要求验证负数归零。',{exact:true}).first().waitFor();
  expect(await page.getByText('准备定位空值处理与对应测试。',{exact:true}).count()).toBe(0);
  expect(await page.getByText('此轮没有公开思考摘要；可查看已有计划、消息及结果。',{exact:true}).count()).toBe(0);
  await page.getByRole('navigation',{name:'Agent 会话列表'}).getByRole('button',{name:/主 Agent/}).click();
  await page.getByText('最新思考摘要 · 模型原生',{exact:true}).waitFor();
  expect(await page.getByText('已按 COUNT 要求验证负数归零。',{exact:true}).count()).toBe(0);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},30000);
it('explains old host compatibility without polling unsupported endpoints',async()=>{
 const page=await browser.newPage(),f=await fixture(page,{old:true});try{await page.getByText('当前宿主尚不支持会话观察，请更新宿主后使用。',{exact:true}).waitFor();expect(f.reads).toBe(0);expect(f.posts).toEqual([]);}finally{await page.close();}
});
