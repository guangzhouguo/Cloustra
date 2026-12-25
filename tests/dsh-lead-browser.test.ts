import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Route} from 'playwright-core';
import type {DshLeadSummary} from '../src/shared/dsh-lead';
import type {DshDevelopmentPlan} from '../src/shared/dsh-development';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
it('opens the retained DSH development entrance and evidence checklist on a phone, and sends a versioned preview',async()=>{
 const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();page.setDefaultTimeout(8000);const posts:any[]=[];
 const developmentPlan:DshDevelopmentPlan={version:1,complexity:'simple',rationale:'只需要修改一个文件',harnessId:'codex',strategy:'direct',mainGoal:'修复并测试',workers:[],evaluation:[{id:'behavior',criterion:'结果符合需求',method:'核对产物与测试'}]};
 const preview={developmentMode:'dsh-plan-v1',mainAgent:'dsh-deepseek',id,profileId:'registered',label:'登记项目',objective:'修复一个文件',contractHash:'a'.repeat(64),workerProvider:'codex',model:'test',workerModel:null,limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2},contract:{baseline:'b'.repeat(40),readFiles:['a.mjs'],testFiles:['test.mjs'],main:{goal:'Fix',writeFiles:['a.mjs'],testFiles:['test.mjs'],requiredOutputFields:['summary']},workers:{}}};
 const detail={id,preview,status:'completed',active:false,initializationError:null,lastError:null,commands:[],tasks:[],diffs:[],stages:[],final:{verified:true,digest:'a'.repeat(64),treeHash:'c'.repeat(64),ownFiles:['a.mjs'],integrated:[]},report:'已完成',ownContribution:'修复',acceptance:null,acceptanceHistory:[],pendingOperations:[],measurements:null,leader:lead({status:'completed',canStart:false,canCancel:false,developmentPlan,developmentReview:{expertDigest:'a'.repeat(64),checks:[{id:'behavior',status:'passed',evidenceRefs:['final:'+'a'.repeat(64)],explanation:'依据已保存的产物'}]}})};
 await page.route('**/api/orchestration/**',async r=>{const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='POST'){posts.push(r.request().postDataJSON());return respond(r,preview);}
  if(path.endsWith('/overview'))return respond(r,{version:1,tasks:[{kind:'code',id,title:'修复一个文件',workType:'code',source:'butler',state:'review',stage:'待确认交付',updatedAt:2,startedAt:1,finishedAt:2,version:'a',localActionRequired:false}],observedAt:Date.now(),available:{text:true,code:true,plan:true},warnings:[]});
  return respond(r,path.endsWith('/capabilities')?{enabled:true,mainAgent:'dsh-deepseek',dshDevelopmentVersion:1,profiles:[{id:'registered',label:'登记项目',baseline:'b'.repeat(40),workerProvider:'codex'}]}:path.endsWith('/jobs')?{jobs:[{id,label:'登记项目',objective:'修复一个文件',status:'completed'}]}:detail);
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByText('更多任务入口',{exact:true}).click();await page.getByRole('button',{name:'原有 DSH 开发',exact:true}).click();
  await expect.poll(()=>page.getByRole('heading',{name:'把需求交给 DeepSeek'}).isVisible()).toBe(true);
  await page.getByLabel('代码修复目标').fill('修复一个文件');await page.getByRole('button',{name:'下一步：确认范围'}).click();
  await expect.poll(()=>posts.length).toBe(1);expect(posts[0]).toMatchObject({profileId:'registered',developmentMode:'dsh-plan-v1',objective:'修复一个文件'});
  await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.getByRole('button',{name:/修复一个文件/}).click();await expect.poll(()=>page.getByLabel('DeepSeek 开发计划').textContent()).toContain('通过');
  expect(await page.getByLabel('DeepSeek 开发计划').isVisible()).toBe(true);expect(await page.getByLabel('DeepSeek 开发计划').textContent()).toContain('独立执行');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await context.close();}
});
const id='22222222-2222-4222-8222-222222222222';
const lead=(extra:Partial<DshLeadSummary>={}):DshLeadSummary=>({version:1,provider:'dsh-deepseek',model:'test-dsh',status:'ready',active:false,canStart:true,canCancel:true,cancelPending:false,message:null,answer:null,digest:null,reviewedDigest:null,startedAt:null,finishedAt:null,rounds:[],events:[],...extra});
const respond=(r:Route,value:unknown,status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
it('shows DSH ownership on mobile and accepts the leader answer rather than a stale expert answer',async()=>{
 const context=await browser.newContext({viewport:{width:390,height:850}}),page=await context.newPage();page.setDefaultTimeout(8000);let task:any=null;const posts:any[]=[];
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='GET'){
   if(path.endsWith('/smart/capabilities'))return respond(r,{version:1,deepseek:true,codex:true,mainAgent:'dsh-deepseek',model:'test-dsh',maxInputChars:12000,maxOutputTokens:4096});
   if(path.endsWith('/code/capabilities'))return respond(r,{enabled:false,profiles:[]});
   if(path.endsWith('/capabilities'))return respond(r,{supported:true,enabled:true,available:true,localOnly:true,limits:{maxTasks:4,maxParallelWorkers:4},smartTasks:1});
   if(path.endsWith('/smart/tasks'))return respond(r,{tasks:task?[task]:[]});
   if(path.endsWith('/runs'))return respond(r,{runs:[]});return respond(r,{},404);
  }
  const body=r.request().postDataJSON();posts.push(body);
  if(path.endsWith('/tasks'))task={id,objective:body.objective,mainAgent:'dsh-deepseek',route:{version:2,provider:'deepseek',reason:'DSH leader',mode:body.mode,method:'dsh-leader',modelCalls:0},model:'test-dsh',status:'ready',createdAt:1,updatedAt:1,startedAt:null,finishedAt:null,answer:null,errorCode:null,usage:null,responseId:null,resultDigest:null,codexRunId:null,acceptance:null,events:[],leader:lead()};
  else if(body.action==='start')task={...task,status:'completed',answer:'主 Agent 已整理三项待办。',resultDigest:'d'.repeat(64),leader:lead({status:'completed',canStart:false,canCancel:false,answer:'主 Agent 已整理三项待办。',digest:'d'.repeat(64),rounds:[{id:'round',phase:'plan',state:'received',startedAt:1000,finishedAt:2000,usage:[{inputTokens:30,cacheReadTokens:10,cacheWriteTokens:0,outputTokens:5,totalTokens:45}],error:null}]})};
  else if(body.action==='acceptance')task={...task,acceptance:{revision:1,decision:'accept',reason:body.reason,digest:body.digest,at:2000}};
  return respond(r,task);
 });
 try{
  await page.goto(base+'/tests/fixtures/orchestration.html');await page.getByLabel('智能任务目标').waitFor();expect(await page.getByText('DeepSeek 是你的主 Agent').isVisible()).toBe(true);
  await page.getByLabel('智能任务目标').fill('整理提供的三条待办');await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByRole('button',{name:'开始执行',exact:true}).click();
  await expect.poll(()=>page.getByLabel('智能任务结果').textContent()).toContain('主 Agent 已整理');expect(await page.getByLabel('DeepSeek 主 Agent').isVisible()).toBe(true);expect(await page.getByLabel('智能任务详情').getByRole('status').filter({hasText:'已完成，等待验收'}).count()).toBe(1);await expect.poll(()=>page.getByLabel('DeepSeek 主 Agent').innerText()).toContain('45 token');
  expect(await page.getByRole('button',{name:'转交 Codex 继续'}).count()).toBe(0);await page.getByLabel('智能任务操作意见').fill('已核对材料');await page.getByRole('button',{name:'验收通过',exact:true}).click();
  await expect.poll(()=>posts.length).toBe(3);expect(posts[2]).toMatchObject({action:'acceptance',digest:'d'.repeat(64),expectedRevision:0});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await context.close();}
});
it('keeps code acceptance disabled during DSH review and allows stopping after the expert has completed',async()=>{
 const context=await browser.newContext({viewport:{width:1230,height:1031}}),page=await context.newPage();page.setDefaultTimeout(8000);const posts:any[]=[];
 const preview={mainAgent:'dsh-deepseek',id,profileId:'registered',label:'登记项目',objective:'修复两个文件',contractHash:'a'.repeat(64),workerProvider:'codex',model:'test',workerModel:null,limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2},contract:{baseline:'b'.repeat(40),readFiles:['a.mjs','b.mjs'],testFiles:['test.mjs'],main:{goal:'Fix',writeFiles:['a.mjs','b.mjs'],testFiles:['test.mjs'],requiredOutputFields:['summary']},workers:{}}};
 let detail:any={id,preview,status:'completed',active:true,initializationError:null,lastError:null,commands:[],tasks:[],diffs:[],stages:[],final:{verified:true,digest:'a'.repeat(64),treeHash:'c'.repeat(64),ownFiles:['a.mjs','b.mjs'],integrated:[]},report:'Codex 已完成',ownContribution:'修改两个文件',acceptance:null,acceptanceHistory:[],pendingOperations:[],measurements:null,leader:lead({status:'reviewing',active:true,canStart:false,startedAt:Date.now()})};
 await page.route('**/api/orchestration/code/**',async r=>{const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='GET')return respond(r,path.endsWith('/capabilities')?{enabled:true,mainAgent:'dsh-deepseek',profiles:[{id:'registered',label:'登记项目',baseline:'b'.repeat(40),workerProvider:'codex'}]}:path.endsWith('/jobs')?{jobs:[{id,label:'登记项目',objective:'修复两个文件',status:'completed'}]}:detail);
  const body=r.request().postDataJSON();posts.push(body);if(body.action==='cancel')detail={...detail,active:false,leader:lead({status:'cancelled',canStart:false,canCancel:false,message:body.reason})};return respond(r,detail);
 });
 try{
  await page.goto(base+'/tests/fixtures/code-product.html');await page.getByRole('button',{name:'代码任务',exact:true}).click();await page.getByRole('button',{name:'修复两个文件 · 已完成'}).click();
  await expect.poll(()=>page.getByLabel('当前代码任务').locator('.agent-task-status').innerText()).toContain('正在处理');expect(await page.getByLabel('DeepSeek 主 Agent').isVisible()).toBe(true);await page.getByLabel('代码操作原因').fill('停止本次汇总，保留专家结果');
  expect(await page.getByRole('button',{name:'验收通过',exact:true}).isDisabled()).toBe(true);await page.getByRole('button',{name:'停止任务',exact:true}).click();await expect.poll(()=>posts.length).toBe(1);expect(posts[0].action).toBe('cancel');
  await expect.poll(()=>page.getByLabel('当前代码任务').locator('.agent-task-status').innerText()).toContain('已停止');expect(await page.getByRole('button',{name:'验收通过',exact:true}).isDisabled()).toBe(true);
 }finally{await context.close();}
});

it('defaults the retained DSH entry to the enrolled local project instead of legacy demos',async()=>{
 const context=await browser.newContext({viewport:{width:1180,height:850}}),page=await context.newPage();page.setDefaultTimeout(8000);const posts:any[]=[];
 await page.route('**/api/orchestration/**',async r=>{
  if(r.request().method()==='POST'){posts.push(r.request().postDataJSON());return respond(r,{error:'fixture stops after preview'},400);}
  const path=new URL(r.request().url()).pathname;
  if(path.endsWith('/overview'))return respond(r,{version:1,tasks:[],observedAt:Date.now(),available:{text:true,code:true,plan:true},warnings:[]});
  return respond(r,path.endsWith('/capabilities')?{enabled:true,mainAgent:'dsh-deepseek',dshDevelopmentVersion:1,projectDevelopmentVersion:1,profiles:[{id:'demo',label:'旧演示',baseline:'a'.repeat(40),workerProvider:'codex'},{id:'local-project',label:'Mac Butler · 本地项目',project:true,baseline:'b'.repeat(40),workerProvider:'codex'}]}:{jobs:[]});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByText('更多任务入口',{exact:true}).click();await page.getByRole('button',{name:'原有 DSH 开发',exact:true}).click();
  await expect.poll(()=>page.getByLabel('开发项目',{exact:true}).inputValue()).toBe('local-project');
  await expect.poll(()=>page.getByText('每次取当前已提交版本；',{exact:false}).isVisible()).toBe(true);
  await page.getByLabel('代码修复目标').fill('为 Mac Butler 增加开发功能');await page.getByRole('button',{name:'下一步：确认范围'}).click();
  await expect.poll(()=>posts.length).toBe(1);expect(posts[0]).toMatchObject({profileId:'local-project',developmentMode:'dsh-plan-v1'});
 }finally{await context.close();}
});
