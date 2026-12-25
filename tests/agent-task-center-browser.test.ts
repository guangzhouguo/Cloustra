import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {smartTaskSummary} from '../src/shared/agent-task-center';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const id='11111111-1111-4111-8111-111111111111';
async function fixture(page:Page){
 const posts:{path:string;body:any}[]=[],reads:string[]=[];let failOverview=false;
 let task:any={id,objective:'整理会议待办',mainAgent:'dsh-deepseek',route:{provider:'deepseek',mode:'auto'},model:'test',status:'completed',createdAt:1,updatedAt:2,startedAt:1,finishedAt:2,answer:'已整理三项待办，负责人均来自原材料。',resultDigest:'a'.repeat(64),codexRunId:null,acceptance:null,events:[],leader:{status:'completed',active:false,canStart:false,canCancel:false,cancelPending:false,answer:'已整理三项待办，负责人均来自原材料。',model:'test',rounds:[],events:[],startedAt:1,finishedAt:2}};
 await page.route('**/api/orchestration/**',async route=>{
  const path=new URL(route.request().url()).pathname;let value:unknown;
  if(route.request().method()==='POST'){const body=route.request().postDataJSON();posts.push({path,body});
   if(body.action==='acceptance')task={...task,acceptance:{decision:body.decision,reason:body.reason,revision:1,digest:body.digest,at:3}};
   if(path.endsWith('/smart/tasks'))task={...task,objective:body.objective,status:'ready',answer:null,resultDigest:null,acceptance:null,leader:{...task.leader,status:'ready',answer:null,canStart:true}};
   value=task;
  }else{reads.push(path);
   if(path.endsWith('/overview')){if(failOverview){await route.fulfill({status:503,contentType:'application/json',body:'{"error":"Mac unavailable"}'});return;}value={version:1,tasks:[smartTaskSummary(task)],observedAt:Date.now(),available:{text:true,code:true,plan:true},warnings:[]};}
   else if(path.endsWith('/smart/capabilities'))value={version:1,deepseek:true,codex:true,mainAgent:'dsh-deepseek'};
   else if(path.endsWith('/smart/tasks/'+id))value=task;
   else if(path.endsWith('/capabilities'))value={enabled:false,profiles:[]};
   else value={tasks:[],plans:[],jobs:[]};
  }await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});
 });
 return {posts,reads,setOffline:()=>{failOverview=true;}};
}
it('puts actionable tasks and results first at phone widths, and keeps exact acceptance identity',async()=>{
 for(const width of [320,390]){
  const page=await browser.newPage({viewport:{width,height:844}});page.setDefaultTimeout(6000);const f=await fixture(page);
  try{
   await page.goto(base+'/tests/fixtures/agent-task-center.html?remote');
   const card=page.getByRole('button',{name:/待你验收.*整理会议待办/});await card.waitFor();
   const box=await card.boundingBox();expect(box!.y+box!.height).toBeLessThan(844);
   expect(await page.getByLabel('智能任务目标').count()).toBe(0);
   await card.click();await page.getByLabel('智能任务结果').waitFor();
   const backBox=await page.getByRole('button',{name:'返回任务列表',exact:true}).boundingBox(),headingBox=await page.locator('.agent-center-heading').boundingBox();
   expect(backBox!.x-headingBox!.x).toBeLessThan(20);expect(backBox!.y).toBeLessThan(100);
   expect((await page.getByLabel('智能任务结果').boundingBox())!.y).toBeLessThan(400);
   expect(await page.getByLabel('智能任务目标').isVisible()).toBe(false);
   await page.getByLabel('智能任务操作意见').fill('已核对原材料');
   await page.getByRole('button',{name:'验收通过',exact:true}).click();
   await expect.poll(()=>f.posts.length).toBe(1);
   expect(f.posts[0].body).toMatchObject({action:'acceptance',digest:'a'.repeat(64),expectedRevision:0,reason:'已核对原材料'});
   await page.getByRole('button',{name:'返回任务列表',exact:true}).click();
   await page.getByRole('button',{name:/已结束/}).click();
   await page.getByRole('button',{name:/已验收.*整理会议待办/}).waitFor();
   expect(f.reads).not.toContain('/api/orchestration/smart/tasks');
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{await page.close();}
 }
},30000);
it('does not start created tasks or replay writes after a failed read and reload',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);const f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');
  await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('智能任务目标').fill('整理提供的文字');
  await page.getByRole('button',{name:'创建任务',exact:true}).click();
  await page.getByRole('button',{name:'开始执行',exact:true}).waitFor();
  expect(f.posts).toHaveLength(1);expect(f.posts[0].body).not.toHaveProperty('action');
  f.setOffline();await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('连接中断不代表任务停止。',{exact:false}).waitFor();
  expect(await page.getByRole('button',{name:'开始执行',exact:true}).isDisabled()).toBe(true);
  await page.reload();await page.getByText('连接中断不代表任务停止。',{exact:false}).waitFor();
  expect(f.posts).toHaveLength(1);
 }finally{await page.close();}
},20000);
it('shows accepted code results before technical records and keeps a plan revision read-only until confirmation',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);const posts:any[]=[];
 const lead={status:'completed',active:false,canStart:false,canCancel:false,cancelPending:false,model:'test',rounds:[],events:[],startedAt:1,finishedAt:2,answer:'已修复文件下载名称。'};
 const contract={baseline:'b'.repeat(40),readFiles:['a.ts'],testFiles:['a.test.ts'],main:{goal:'Fix',writeFiles:['a.ts'],testFiles:['a.test.ts'],requiredOutputFields:[]},workers:{}};
 const preview={id,profileId:'profile',objective:'修复文件下载名称',label:'项目',mainAgent:'dsh-deepseek',model:'test',contract,contractHash:'c'.repeat(64),limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2},workerProvider:'codex'};
 const detail={id,preview,status:'completed',active:false,leader:lead,commands:[],tasks:[],stages:[],diffs:[{state:'final-verified',actor:'main',files:[{path:'a.ts',before:'old',after:'new'}]}],final:{verified:true,digest:'a'.repeat(64),treeHash:'b'.repeat(64),ownFiles:['a.ts'],integrated:[]},report:'Expert report',acceptance:{decision:'accept',reason:'已核对',revision:1},acceptanceHistory:[],pendingOperations:[],measurements:null};
 const plan={version:1,title:'比较两套方案',objective:'比较提供的两套活动方案',target:{kind:'text',expert:'codex'},steps:[{id:'compare',instruction:'核对两套方案的预算',dependsOn:[]}],acceptance:['数字对应原材料']};
 const record={id,createdAt:1,updatedAt:2,cancelled:false,revisions:[{revision:1,plan,taskId:id,phase:'started'}],events:[],result:{taskId:id,kind:'text',status:'completed',active:false,canStart:false,canCancel:false,answer:'方案 A 满足预算。',digest:'d'.repeat(64),acceptance:null,usage:[],tests:[],changes:[],startedAt:1,finishedAt:2}};
 await page.route('**/api/orchestration/**',async route=>{
  const path=new URL(route.request().url()).pathname;let value:unknown={};
  if(route.request().method()==='POST'){posts.push(route.request().postDataJSON());value=record;}
  else if(path.endsWith('/overview'))value={version:1,tasks:[],observedAt:Date.now(),available:{text:true,code:true,plan:true},warnings:[]};
  else if(path.endsWith('/code/capabilities'))value={enabled:true,mainAgent:'dsh-deepseek',profiles:[{id:'profile',label:'项目',baseline:'b'.repeat(40)}]};
  else if(path.endsWith('/code/jobs/'+id))value=detail;
  else if(path.endsWith('/plans/capabilities'))value={enabled:true,scope:{text:true,profileIds:[],maxTasksPerDay:5},canConfigure:true,profiles:[]};
  else if(path.endsWith('/plans/plans/'+id))value=record;
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html?agentTaskKind=code&agentTaskId='+id);
  await page.getByLabel('代码交付结果').waitFor();
  expect((await page.getByLabel('代码交付结果').boundingBox())!.y).toBeLessThan(400);
  expect(await page.locator('.agent-task-status').textContent()).toBe('已验收');
  expect(await page.getByRole('button',{name:'验收通过',exact:true}).isDisabled()).toBe(true);
  await page.goto(base+'/tests/fixtures/agent-task-center.html?agentTaskKind=plan&agentTaskId='+id);
  await page.getByLabel('计划执行结果').waitFor();
  await page.getByText('修改计划并预览下一轮',{exact:true}).click();
  await page.getByLabel('修订任务目标').fill('补充预算上限后重新比较');
  await page.getByLabel('修订步骤 1').fill('按更新后的预算上限核对两套方案');
  await page.getByLabel('计划操作意见').fill('补充了新的预算约束');
  await page.getByRole('button',{name:'预览新版本',exact:true}).click();
  expect(posts).toEqual([]);
  await page.getByLabel('新版本执行预览').waitFor();
  await page.getByRole('button',{name:'确认新版本并执行',exact:true}).click();
  await expect.poll(()=>posts.length).toBe(1);
  expect(posts[0]).toMatchObject({expectedRevision:1,plan:{objective:'补充预算上限后重新比较',target:plan.target,steps:[{id:'compare',instruction:'按更新后的预算上限核对两套方案',dependsOn:[]}]}});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},20000);
