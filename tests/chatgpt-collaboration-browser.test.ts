import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Route} from 'playwright-core';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as any).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const respond=(r:Route,value:unknown,status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
it('retains the legacy handoff UI at phone width without exposing configuration',async()=>{
 const context=await browser.newContext({viewport:{width:390,height:850}}),page=await context.newPage();page.setDefaultTimeout(8000);let task:any=null;const posts:any[]=[];
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='GET'){
   if(path.endsWith('/smart/capabilities'))return respond(r,{version:1,deepseek:true,codex:true,mainAgent:'dsh-deepseek',model:'test',chatgpt:{version:1,handoff:true,localMcp:true,workspace:false,canConfigure:false}});
   if(path.endsWith('/code/capabilities'))return respond(r,{enabled:false,profiles:[]});
   if(path.endsWith('/capabilities'))return respond(r,{supported:true,enabled:true,available:true,localOnly:false,pairedRemote:true,smartTasks:1,limits:{maxTasks:4,maxParallelWorkers:4}});
   if(path.endsWith('/smart/tasks'))return respond(r,{tasks:task?[task]:[]});if(path.endsWith('/runs'))return respond(r,{runs:[]});return respond(r,{},404);
  }
  const body=r.request().postDataJSON();posts.push(body);
  if(path.endsWith('/tasks')){const id=crypto.randomUUID();task={id,objective:body.objective,collaboration:body.collaboration,mainAgent:'dsh-deepseek',route:{version:2,provider:'deepseek',mode:body.mode},status:'ready',createdAt:1,events:[],leader:{version:1,provider:'dsh-deepseek',model:'test',expertLabel:'ChatGPT Work → Codex',status:'ready',active:false,canStart:true,canCancel:true,rounds:[],events:[]},chatgpt:{id,...body.collaboration,status:'prepared',objective:body.objective,prompt:'待交接的任务',startedAt:null,result:null,events:[]}};}
  else if(body.action==='start'&&task.chatgpt.status==='prepared'){task.leader={...task.leader,status:'paused',canStart:false,message:'等待 ChatGPT 交接结果'};task.chatgpt={...task.chatgpt,status:'waiting',startedAt:Date.now()};}
  else if(body.action==='chatgpt_result'){task.chatgpt={...task.chatgpt,status:'received',result:{...body.result,origin:'manual',digest:'d'.repeat(64)}};task.leader.canStart=true;}
  else if(body.action==='start'){task.status='completed';task.answer='Codex 已独立核查，DeepSeek 已整合建议。';task.resultDigest='a'.repeat(64);task.leader={...task.leader,status:'completed',canStart:false,canCancel:false,digest:task.resultDigest,answer:task.answer};}
  else if(body.action==='acceptance')task.acceptance={revision:1,...body};
  else if(body.action==='cancel'){task.leader={...task.leader,status:'cancelled',canCancel:false,canStart:false};task.chatgpt.status='cancelled';}
  return respond(r,task);
 });
 try{
  await page.goto(base+'/tests/fixtures/orchestration.html?remote=1');await page.getByLabel('智能任务目标').fill('比较两种接口设计，并给出兼容建议');expect(await page.getByLabel('请 ChatGPT 一起完成').isVisible()).toBe(true);await page.getByLabel('请 ChatGPT 一起完成').check();await page.getByRole('button',{name:'Work 工作'}).click();
  await page.getByRole('button',{name:'创建任务',exact:true}).click();expect(posts[0]).toMatchObject({mode:'codex',collaboration:{mode:'work',transport:'handoff'}});await page.getByRole('button',{name:'开始执行',exact:true}).click();
  await page.getByLabel('ChatGPT 返回结果').fill('方案 A 保持字段兼容，方案 B 需要迁移。');await page.getByRole('button',{name:'保存 ChatGPT 结果'}).click();await page.getByRole('button',{name:'继续由 Codex 核查'}).click();await page.getByLabel('智能任务操作意见').fill('已核查结论');await page.getByRole('button',{name:'验收通过',exact:true}).click();
  await expect.poll(()=>page.getByLabel('智能任务结果').textContent()).toContain('Codex 已独立核查');expect(await page.getByLabel('工作区访问令牌').count()).toBe(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByLabel('智能任务目标').fill('保留记录的停止演示');await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByLabel('智能任务操作意见').fill('停止并保留');await page.getByRole('button',{name:'停止任务',exact:true}).click();await expect.poll(()=>page.getByLabel('ChatGPT 协作交接').textContent()).toContain('交接码已失效');
 }finally{await context.close();}
},20000);

it('keeps connection settings separate from task submission',async()=>{
 const context=await browser.newContext(),page=await context.newPage(),posts:any[]=[];
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='POST'){posts.push({path,body:r.request().postDataJSON()});return respond(r,{});}
  if(path.endsWith('/smart/capabilities'))return respond(r,{version:1,deepseek:true,codex:true,mainAgent:'dsh-deepseek',model:'test',chatgpt:{version:1,handoff:true,workspace:false,canConfigure:true}});
  if(path.endsWith('/code/capabilities'))return respond(r,{enabled:false,profiles:[]});
  if(path.endsWith('/capabilities'))return respond(r,{supported:true,enabled:true,available:true,smartTasks:1,limits:{maxTasks:4,maxParallelWorkers:4}});
  return respond(r,path.endsWith('/smart/tasks')?{tasks:[]}:{runs:[]});
 });
 try{
  await page.goto(base+'/tests/fixtures/orchestration.html');await page.getByLabel('智能任务目标').fill('保留待创建的任务');
  await page.locator('.chatgpt-connection > summary').click();
  const token=page.getByLabel('工作区访问令牌');await page.getByLabel('工作区 Agent ID').fill('agtch_demo');await token.fill('fixture-token');
  expect(await token.evaluate((el:HTMLInputElement)=>el.form)).toBeNull();await token.press('Enter');
  await page.getByRole('button',{name:'保存连接',exact:true}).click();await expect.poll(()=>posts.length).toBe(1);
  expect(posts[0].path).toBe('/api/orchestration/smart/chatgpt/settings');expect(await page.getByLabel('智能任务目标').inputValue()).toBe('保留待创建的任务');
 }finally{await context.close();}
});
