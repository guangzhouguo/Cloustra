import {beforeAll,afterAll,it,expect} from 'vitest';
import {mkdir} from 'node:fs/promises';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import {chooseSmartRoute,type SmartTask} from '../src/shared/smart-task';
import {acceptanceView,type AcceptanceView} from '../src/shared/acceptance';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{await mkdir('.local/evidence-ui-validation',{recursive:true});server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const nativeId='11111111-1111-4111-8111-111111111111';
async function fixture(page:Page,local=true,profiles:unknown[]=[],decisionKinds?:('text'|'code')[]){
 const posts:{path:string;body:any}[]=[],tasks:any[]=[],capabilityOverrides:Record<string,unknown>={};const detail:any={contract:null,evidence:{files:[],tests:[],treeHash:null,verified:false,truncated:false}},acceptance:{view:AcceptanceView|null;status:number}={view:null,status:200};let loseAck=false,offline=false;
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.startsWith('/api/acceptance')||path.startsWith('/api/orchestration/acceptance/')){
   if(route.request().method()==='POST')posts.push({path,body:route.request().postDataJSON()});
   return route.fulfill({status:acceptance.status,json:acceptance.view??{available:false}});
  }
  let value:any;
  if(route.request().method()==='POST'){
   const body=route.request().postDataJSON();posts.push({path,body});
   if(path==='/api/agent-tasks'&&!tasks.length)tasks.push({id:body.kind+':'+nativeId,native:{kind:body.kind,id:nativeId},kind:body.kind,...(body.decisionPolicy?{decisionPolicy:body.decisionPolicy}:{}),objective:body.objective,leadMode:body.leadMode,leadAgent:'dsh-deepseek',expertPolicy:'none',leadReason:'DeepSeek 负责整理材料。',status:'created',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'soft',providerHardLimit:false}},result:null,digest:null,updatedAt:1,actions:['start','cancel'],historical:false});
   value=tasks[0];
   if(loseAck){loseAck=false;return route.abort('failed');}
  }else{
   if(offline)return route.fulfill({status:503,contentType:'application/json',body:'{"error":"Mac unavailable"}'});
   if(path.endsWith('/capabilities'))value={...(decisionKinds?{decisionPolicy:'dsh-v1',decisionKinds}:{}),version:1,available:true,local,textExecutionContractVersion:1,textExecutors:{deepseek:true,codex:true},textContinuation:true,leadModes:local?['auto','fast','deep']:['auto'],text:true,code:true,plan:true,profiles,chatgpt:{official:'remote-mcp-oauth',fallback:'manual',localPlugin:'experimental',desktopProbe:'disabled'},limits:{fastDecisions:2,fastExperts:1,learningRouter:false},...capabilityOverrides};
   else if(path==='/api/agent-tasks')value={tasks,warnings:[]};
   else value={task:tasks.find(t=>path==='/api/agent-tasks/'+t.id)??tasks[0],...detail};
  }
  return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(value)});
 });
 return {posts,tasks,detail,acceptance,capabilityOverrides,loseNextAck:()=>{loseAck=true;},offline:()=>{offline=true;}};
}
async function setDetailsOpen(page:Page,label:string,open=true){
 const summary=page.locator('summary').filter({hasText:new RegExp('^'+label+'$')});await summary.waitFor();
 if(await summary.evaluate(el=>(el.parentElement as HTMLDetailsElement).open)!==open)await summary.click();
}
it('retains drafts and the original request after a lost acknowledgement, with no automatic replay or execution',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(6000);const f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('整理提供的会议材料');f.loseNextAck();await page.getByRole('button',{name:'创建任务',exact:true}).click();
  await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();expect(f.posts).toHaveLength(1);
  await page.reload();await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();expect(f.posts).toHaveLength(1);
  await page.getByRole('button',{name:'核对原操作',exact:true}).click();await page.getByRole('button',{name:'开始执行',exact:true}).waitFor();
  expect(f.posts).toHaveLength(2);expect(f.posts[1]).toEqual(f.posts[0]);expect(f.tasks).toHaveLength(1);
  await setDetailsOpen(page,'用量与成本');expect(await page.getByLabel('统一成本账本').textContent()).toContain('估算费用 未知');
  f.offline();await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByText('暂未连通主机，显示上次读取的记录',{exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'开始执行',exact:true}).isDisabled()).toBe(true);
 }finally{await page.close();}
},20000);
it('offers only actual projects and retains the selected project on refresh and submission',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(6000);
 const f=await fixture(page,true,[{id:'demo',label:'历史演示',workerProvider:'codex',workerCount:1},{id:'project',label:'本地项目',project:true,workerProvider:'codex',workerCount:0},{id:'legacy',label:'固定任务合同',project:false,workerProvider:'codex',workerCount:0},{id:'tools',label:'工具项目',project:true,workerProvider:'codex',workerCount:0}]);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();await page.getByRole('button',{name:'代码任务',exact:true}).click();
  const projects=page.getByLabel('已登记项目',{exact:true});
  expect(await projects.inputValue()).toBe('project');
  expect(await projects.locator('option').allTextContents()).toEqual(['本地项目','工具项目']);
  expect(await page.getByLabel('专家协作',{exact:true}).locator('option').count()).toBe(1);
  await projects.selectOption('tools');await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(()=>projects.inputValue()).toBe('tools');
  expect(await projects.locator('option').allTextContents()).toEqual(['本地项目','工具项目']);
  await page.getByLabel('任务目标',{exact:true}).fill('修改工具项目');await page.getByRole('button',{name:'创建任务',exact:true}).click();
  await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body).toMatchObject({kind:'code',profileId:'tools',expertPolicy:'none'});
 }finally{await page.close();}
},15000);
it.each([true,false])('keeps code creation unavailable when only legacy contracts are registered, with local=%s',async local=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
 const f=await fixture(page,local,[{id:'demo',label:'历史演示',workerProvider:'codex',workerCount:1},{id:'fixed',label:'固定任务合同',project:false,workerProvider:'codex',workerCount:0}],['text','code']);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html'+(local?'':'?remote'));await page.getByRole('button',{name:'新任务',exact:true}).click();await page.getByRole('button',{name:'代码任务',exact:true}).click();
  await page.getByText('尚未登记开发项目，请先在这台电脑登记项目。',{exact:true}).waitFor();
  const projects=page.getByLabel('已登记项目',{exact:true});
  expect(await projects.isDisabled()).toBe(true);expect(await projects.inputValue()).toBe('');
  expect(await projects.locator('option[value="demo"],option[value="fixed"]').count()).toBe(0);
  await page.getByLabel('任务目标',{exact:true}).fill('修改已登记的开发项目');
  expect(await page.getByRole('button',{name:'创建任务',exact:true}).isDisabled()).toBe(true);
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(()=>projects.inputValue()).toBe('');expect(await projects.isDisabled()).toBe(true);
  await page.locator('form.unified-agent-composer').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(f.posts).toHaveLength(0);
  await page.getByRole('button',{name:'文字任务',exact:true}).click();
  expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('');await page.getByLabel('任务目标',{exact:true}).fill('新的文字任务');
  expect(await page.getByRole('button',{name:'创建任务',exact:true}).isDisabled()).toBe(false);
  await page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].body).toMatchObject({kind:'text',leadMode:'auto',decisionPolicy:'dsh-v1'});expect(f.posts[0].body).not.toHaveProperty('profileId');
 }finally{await page.close();}
},15000);
it('keeps phone controls bounded and the back button at the upper left across phone/tablet orientations',async()=>{
 for(const viewport of [{width:320,height:740},{width:390,height:844},{width:844,height:390},{width:820,height:1180},{width:1180,height:820}]){
  const page=await browser.newPage({viewport});page.setDefaultTimeout(6000);const f=await fixture(page,false);
  try{
   await page.goto(base+'/tests/fixtures/unified-agent.html?remote');await page.getByRole('button',{name:'新任务',exact:true}).click();
   expect(await page.getByLabel('Lead 模式',{exact:true}).count()).toBe(0);expect(await page.getByLabel('专家协作',{exact:true}).count()).toBe(0);
   await page.getByLabel('任务目标',{exact:true}).fill('总结资料');await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByRole('button',{name:'开始执行',exact:true}).waitFor();
   expect(f.posts).toHaveLength(1);expect(f.posts[0].body).toMatchObject({leadMode:'auto',expertPolicy:'none'});
   const back=await page.getByRole('button',{name:'返回任务列表',exact:true}).boundingBox(),heading=await page.getByRole('heading',{name:'任务详情',exact:true}).boundingBox();
   // Responsive page gutters vary; the back button stays at the content's left edge.
   expect(Math.abs(back!.x-heading!.x)).toBeLessThanOrEqual(1);expect(back!.y).toBeLessThan(heading!.y);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }finally{await page.close();}
 }
},45000);
it('falls back for an old host deep link but keeps a missing task on a new host as an error',async()=>{
 const page=await browser.newPage();page.setDefaultTimeout(6000);let oldHost=true;const pageErrors:string[]=[];page.on('pageerror',e=>pageErrors.push(e.message));
 await fixture(page);
 const native:SmartTask={id:nativeId,objective:'旧主机的历史任务',route:chooseSmartRoute('整理材料','auto'),model:'test',status:'completed',createdAt:1,updatedAt:2,startedAt:1,finishedAt:2,answer:'保留的旧答案',errorCode:null,usage:null,responseId:null,resultDigest:'a'.repeat(64),codexRunId:null,acceptance:null,events:[]};
 await page.route('**/api/orchestration/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  const value=path.endsWith('/smart/tasks/'+nativeId)?native:path.endsWith('/smart/tasks')?{tasks:[native]}:path.endsWith('/smart/capabilities')?{deepseek:true,codex:true,model:'test'}:path.endsWith('/overview')?{tasks:[],warnings:[]}:{supported:true,enabled:true,available:true};
  return route.fulfill({json:value});
 });
 await page.route('**/api/agent-tasks/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/capabilities')&&!oldHost)return route.fallback();
  return route.fulfill({status:404,contentType:'application/json',body:'{"error":"not found"}'});
 });
 try{
  const url=base+'/tests/fixtures/unified-agent.html?agentTaskKind=text&agentTaskId='+nativeId;
  await page.goto(url);await page.getByText('这台电脑尚未提供统一任务 API，显示原有任务记录。',{exact:true}).waitFor();
  await expect.poll(()=>page.getByLabel('智能任务结果').textContent()).toContain('保留的旧答案');expect(pageErrors).toEqual([]);
  oldHost=false;await page.goto(url);await page.getByRole('alert').first().waitFor();
  expect(await page.getByText('这台电脑尚未提供统一任务 API，显示原有任务记录。',{exact:true}).count()).toBe(0);
 }finally{await page.close();}
},20000);

it.each(['text','code'] as const)('submits %s for DSH dispatch and final review without selecting roles',async kind=>{
 const page=await browser.newPage(),f=await fixture(page,true,[{id:'modules',label:'模块合同',workerProvider:'codex',workerCount:2}],['text','code']);
 f.capabilityOverrides.dispatchReviewVersion=1;f.capabilityOverrides.taskFilesVersion=1;
 const file={id:'agent:'+'f'.repeat(64),name:'会议纪要.txt',available:true,type:'document'};
 await page.route('**/api/agent-tasks/files?*',r=>r.fulfill({json:{items:[file],nextOffset:null}}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  if(kind==='code')await page.getByRole('button',{name:'代码任务',exact:true}).click();
  expect(await page.getByLabel('Lead 模式',{exact:true}).count()).toBe(0);expect(await page.getByLabel('专家协作',{exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'从文件管理选择'}).click();await page.getByRole('checkbox',{name:file.name}).check();
  await page.getByLabel('任务目标',{exact:true}).fill('交付前核查所有要求');await page.getByRole('button',{name:'创建任务',exact:true}).click();
  await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body).toMatchObject({kind,fileIds:[file.id],decisionPolicy:'dsh-v1',dispatchReviewVersion:1,leadMode:'auto',...(kind==='code'?{profileId:'modules'}:{})});
  expect(f.posts[0].body).not.toHaveProperty('expertPolicy');
 }finally{await page.close();}
},20000);

it.each(['text','code'] as const)('uses supported DeepSeek decisions for default %s work without sending an expert override',async kind=>{
 const page=await browser.newPage(),f=await fixture(page,true,[{id:'project',label:'已登记项目',project:true,workerProvider:'codex',workerCount:2}],['text','code']);page.setDefaultTimeout(6000);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  if(kind==='code')await page.getByRole('button',{name:'代码任务',exact:true}).click();
  expect(await page.getByLabel('Lead 模式',{exact:true}).locator('option:checked').textContent()).toBe('DeepSeek 安排');
  expect(await page.getByLabel('专家协作',{exact:true}).count()).toBe(0);
  await page.getByLabel('任务目标',{exact:true}).fill('核查提供的资料并给出可验证结果');
  if(kind==='text')await page.getByLabel('需要独立核查',{exact:true}).check();
  await page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].body).toMatchObject({kind,leadMode:'auto',decisionPolicy:'dsh-v1',requiresVerification:kind==='text'});
  expect(f.posts[0].body).not.toHaveProperty('expertPolicy');
  await expect.poll(()=>page.locator('.unified-agent-summary strong').textContent()).toBe(kind==='code'?'DeepSeek 安排 · Codex 执行':'DeepSeek 安排');
 }finally{await page.close();}
},15000);

it.each(['fast','deep'] as const)('keeps explicit %s execution on the original request contract',async mode=>{
 const page=await browser.newPage(),f=await fixture(page,true,[],['text','code']);page.setDefaultTimeout(6000);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('Lead 模式',{exact:true}).selectOption(mode);
  if(mode==='fast')await page.getByLabel('专家协作',{exact:true}).selectOption('codex');
  await page.getByRole('button',{name:'刷新',exact:true}).click();
  expect(await page.getByLabel('Lead 模式',{exact:true}).inputValue()).toBe(mode);
  await page.getByLabel('任务目标',{exact:true}).fill('按我明确选择的方式处理材料');await page.getByRole('button',{name:'创建任务',exact:true}).click();
  await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].body).toMatchObject({leadMode:mode,expertPolicy:mode==='fast'?'codex':'none'});
  expect(f.posts[0].body).not.toHaveProperty('decisionPolicy');
 }finally{await page.close();}
},15000);

it.each([true,false])('blocks unavailable DeepSeek auto decisions, including direct form submission, with local=%s',async local=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page,local,[],[]);page.setDefaultTimeout(6000);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html'+(local?'':'?remote'));await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('等待可用的负责人');
  expect(await page.getByRole('button',{name:'创建任务',exact:true}).isDisabled()).toBe(true);
  await page.getByText('当前任务类型的 DeepSeek 安排暂不可用。',{exact:false}).waitFor();
  await page.locator('form.unified-agent-composer').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(f.posts).toHaveLength(0);
  if(local){
   await page.getByLabel('Lead 模式',{exact:true}).selectOption('deep');await page.getByRole('button',{name:'创建任务',exact:true}).click();
   await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body).toMatchObject({leadMode:'deep',expertPolicy:'none'});expect(f.posts[0].body).not.toHaveProperty('decisionPolicy');
  }else expect(await page.getByLabel('Lead 模式',{exact:true}).count()).toBe(0);
 }finally{await page.close();}
},15000);

it('honors per-kind availability and keeps phone requests automatic',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page,false,[{id:'project',label:'已登记项目',project:true,workerProvider:'codex',workerCount:0}],['text']);page.setDefaultTimeout(6000);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?remote');await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByRole('button',{name:'代码任务',exact:true}).click();await page.getByLabel('任务目标',{exact:true}).fill('处理提供的材料');
  expect(await page.getByRole('button',{name:'创建任务',exact:true}).isDisabled()).toBe(true);
  await page.getByRole('button',{name:'文字任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('提供给文字负责人的材料');
  expect(await page.getByLabel('Lead 模式',{exact:true}).count()).toBe(0);expect(await page.getByLabel('专家协作',{exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].body).toMatchObject({kind:'text',leadMode:'auto',decisionPolicy:'dsh-v1'});expect(f.posts[0].body).not.toHaveProperty('expertPolicy');
 }finally{await page.close();}
},15000);

it('keeps historical contract details readable without relabeling tasks from current host decision capabilities',async()=>{
 const page=await browser.newPage(),f=await fixture(page,true,[{id:'legacy',label:'历史演示合同',workerProvider:'codex',workerCount:0}],['text','code']);page.setDefaultTimeout(6000);
 f.tasks.push({id:'code:'+nativeId,native:{kind:'code',id:nativeId},kind:'code',objective:'保留的旧代码任务',leadMode:'auto',leadAgent:'codex',expertPolicy:'none',leadReason:'保留原执行记录。',status:'accepted',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:'旧结果',digest:'a'.repeat(64),updatedAt:1,actions:[],historical:true});
 f.detail.contract={label:'历史演示合同',contract:{baseline:'b'.repeat(40),main:{writeFiles:['src/legacy.ts']},workers:{}}};
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await expect.poll(()=>page.locator('.unified-agent-summary strong').textContent()).toBe('历史执行 · Codex');
  await setDetailsOpen(page,'修改范围');
  await page.getByRole('heading',{name:'历史演示合同',exact:true}).waitFor();expect(await page.getByText('src/legacy.ts',{exact:true}).isVisible()).toBe(true);expect(await page.getByText('旧结果',{exact:true}).isVisible()).toBe(true);expect(f.posts).toHaveLength(0);
 }finally{await page.close();}
},15000);

function savedCodeTask(decision?:unknown){return {id:'code:'+nativeId,native:{kind:'code',id:nativeId},kind:'code',objective:'实现两个独立模块并核对最终结果',leadMode:'auto',leadAgent:'dsh-deepseek',expertPolicy:'none',leadReason:'已保存的执行安排',status:'running',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:null,digest:null,updatedAt:1,actions:[],historical:false,...(decision?{decision}:{})};}

it.each([{width:1280,height:900},{width:390,height:844}])('separates planned work from confirmed execution rounds at %j without exposing private fields',async viewport=>{
 const page=await browser.newPage({viewport}),f=await fixture(page,true,[],['text','code']);page.setDefaultTimeout(6000);
 f.tasks.push(savedCodeTask({version:1,planned:{strategy:'parallel-workers',reason:'两个模块互不依赖，各自有独立检查。',source:'dsh',workerCount:2},observed:{state:'running',executorConfirmed:true,workerExecutionsConfirmed:1,workerExecutionsCompleted:0},nextStep:null,rawPrompt:'PRIVATE_PROMPT_SENTINEL',credential:'PRIVATE_CREDENTIAL_SENTINEL',workspacePath:'/private/INTERNAL_PATH_SENTINEL'}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await setDetailsOpen(page,'分工与执行记录');
  const panel=page.getByRole('region',{name:'分工与进展',exact:true});await panel.waitFor();
  expect(await panel.getByLabel('计划依据',{exact:true}).textContent()).toContain('计划 · 并行协作');
  expect(await panel.textContent()).toContain('DeepSeek 决策');expect(await panel.textContent()).toContain('两个模块互不依赖，各自有独立检查。');
  expect(await panel.textContent()).toContain('计划协作分工 2 项');
  expect(await panel.getByLabel('实际执行记录',{exact:true}).textContent()).toContain('子 Worker 执行轮次：1；已完成：0');
  expect(await panel.textContent()).not.toContain('PRIVATE_');expect(await panel.textContent()).not.toContain('INTERNAL_PATH_SENTINEL');
  expect(await panel.getByLabel('需要处理的事项',{exact:true}).count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('shows only recorded blocking guidance and preserves unknown execution counts',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(savedCodeTask({version:1,planned:{strategy:'blocked',reason:null,source:'dsh',workerCount:0},observed:{state:'unknown',executorConfirmed:null,workerExecutionsConfirmed:null,workerExecutionsCompleted:null},nextStep:'请补充需要核对的原始材料。'}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await setDetailsOpen(page,'分工与执行记录');
  const panel=page.getByRole('region',{name:'分工与进展',exact:true});await panel.waitFor();
  expect(await panel.getByLabel('计划依据',{exact:true}).locator('p').count()).toBe(0);
  expect(await panel.textContent()).toContain('外部执行器记录待核对');expect(await panel.textContent()).toContain('子 Worker 执行轮次：无可靠记录；已完成：无可靠记录');
  expect(await panel.getByLabel('需要处理的事项',{exact:true}).textContent()).toContain('请补充需要核对的原始材料。');
  f.tasks[0].decision.nextStep=null;await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(()=>panel.getByLabel('需要处理的事项',{exact:true}).count()).toBe(0);expect(await panel.textContent()).not.toContain('补充');expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('collapses execution records when a running task becomes ready for review',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(savedCodeTask({version:1,planned:{strategy:'direct',reason:'同一模块可以由主执行器完成。',source:'dsh',workerCount:0},observed:{state:'running',executorConfirmed:true,workerExecutionsConfirmed:0,workerExecutionsCompleted:0},nextStep:null}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const summary=page.locator('summary').filter({hasText:/^分工与执行记录$/}),panel=page.getByRole('region',{name:'分工与进展',exact:true});
  await panel.waitFor();expect(await summary.evaluate(el=>(el.parentElement as HTMLDetailsElement).open)).toBe(true);
  Object.assign(f.tasks[0],{status:'submitted',result:'已完成同一模块的修改。'});await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('已完成同一模块的修改。',{exact:true}).waitFor();await expect.poll(()=>summary.evaluate(el=>(el.parentElement as HTMLDetailsElement).open)).toBe(false);
  expect(await page.getByLabel('分工理由',{exact:true}).textContent()).toBe('同一模块可以由主执行器完成。');
  await setDetailsOpen(page,'分工与执行记录');expect(await panel.isVisible()).toBe(true);expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('leaves older task details unchanged when no public decision was recorded',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(savedCodeTask());
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await page.getByRole('heading',{name:'实现两个独立模块并核对最终结果',exact:true}).waitFor();
  expect(await page.getByRole('region',{name:'分工与进展',exact:true}).count()).toBe(0);expect(await page.getByRole('region',{name:'验收项与证据对应',exact:true}).count()).toBe(0);expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

function publicTrace():any{return {version:1,artifact:{digest:'a'.repeat(64),treeHash:'b'.repeat(64),verified:true},reviewCurrent:true,
 criteria:[{id:'criterion-1',criterion:'空白名称使用指定默认值',method:'核对最终版本的行为测试',reviewStatus:'unknown',explanation:'整文件通过，但可见回执未说明默认值断言。',coverageSource:'model-review',evidenceRefs:['test-current','final:'+'a'.repeat(64)],testRefs:['test-current'],artifactRefs:['final:'+'a'.repeat(64)],missingRefs:[]}],
 tests:[{ref:'test-current',state:'completed',passed:true,exitCode:0,treeHash:'b'.repeat(64),finalTreeMatch:true,finalMain:true,sourceRefs:['source-1'],stdout:'PRIVATE_STDOUT_SENTINEL'}],
 sources:[{ref:'source-1',path:'tests/name.test.ts',sha256:'c'.repeat(64),protected:true,baselineHash:'c'.repeat(64),unchanged:true,startLine:1,endLine:24,totalLines:24,truncated:false,available:true,source:'PRIVATE_SOURCE_SENTINEL'}],limits:{testsOmitted:0,sourcesOmitted:0},rawPrompt:'PRIVATE_PROMPT_SENTINEL'};}

function submittedCodeTask(overrides:Record<string,unknown>={}){return {...savedCodeTask(),status:'submitted',result:'已实现默认名称并完成最终版本的检查。',digest:'a'.repeat(64),actions:['accept','request_changes'],...overrides};}
function savedAcceptance(automatic=true,accepted=false):AcceptanceView{
 const check={id:'criterion-1',title:'空白名称使用指定默认值',method:'核对最终版本的行为测试',expected:'没有名称时使用默认值',requiredEvidence:['text' as const]};
 const result={id:check.id,status:'pass' as const,observation:'最终版本的默认名称行为已核对。',surface:'cli' as const,evidence:[{id:'receipt-1',name:'result.txt',mime:'text/plain',kind:'text' as const,bytes:24,sha256:'c'.repeat(64),description:'最终版本的行为检查回执',inspected:true}],missing:[]};
 const round={id:'round-1',at:1,sourceVersion:'a'.repeat(64),provenance:{entry:'npm test',environment:'fixture',capturedAt:'2026-11-11T00:00:00Z'},cases:[result]};
 return acceptanceView({version:1,target:{kind:'code',id:nativeId},revision:3,checks:[check],rounds:[round],reviews:accepted?[{id:'review-1',checkId:check.id,roundId:round.id,decision:'accept',reason:'已核对本项。',at:2,actor:'user'}]:[],...(automatic?{automatic:{version:1}}:{})},{title:'验收默认名称',version:'a'.repeat(64),canReview:true,canRepair:false});
}

it('offers a saved change request after acceptance and opens only its associated revision task',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);
 const reason='请在任务结果中内嵌显示 Markdown 报告。',childId='22222222-2222-4222-8222-222222222222';
 f.capabilityOverrides.revisionPolicy='code-project-v1';
 f.tasks.push(submittedCodeTask({status:'accepted',actions:['revise'],acceptance:{revision:2,decision:'accept',reason:'已接受原报告',digest:'a'.repeat(64)},acceptanceFeedback:[{revision:1,reason,digest:'a'.repeat(64)}]}));f.acceptance.view=savedAcceptance(true,true);
 f.detail.evidence={files:[{path:'docs/report.md',before:null,after:'# 已交付报告\n\n阅读这里的正文。'}],tests:[],treeHash:'b'.repeat(64),verified:true,truncated:false};
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const changes=page.getByRole('region',{name:'已提出的修改意见',exact:true});await changes.waitFor();expect(await changes.textContent()).toContain(reason);
  await page.getByRole('heading',{name:'已交付报告',exact:true}).waitFor();expect((await changes.boundingBox())!.y).toBeLessThan((await page.getByRole('region',{name:'交付文档',exact:true}).boundingBox())!.y);
  expect(f.posts).toHaveLength(0);await page.getByRole('button',{name:'按此意见开始修改',exact:true}).click();
  await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body).toMatchObject({action:'revise',feedbackRevision:1,digest:'a'.repeat(64),expectedRevision:2});expect(f.posts[0].body).not.toHaveProperty('reason');
  f.tasks[0].acceptanceFeedback[0].revisionTaskId='code:'+childId;await page.getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByRole('button',{name:'查看修改任务',exact:true}).waitFor();expect(await page.getByRole('button',{name:'按此意见开始修改',exact:true}).count()).toBe(0);
  f.tasks[0]=submittedCodeTask({id:'code:'+childId,native:{kind:'code',id:childId},status:'created',actions:['start','cancel'],revisionOf:{taskId:'code:'+nativeId,feedbackRevision:1,digest:'a'.repeat(64)}});
  await page.getByRole('button',{name:'查看修改任务',exact:true}).click();await page.getByRole('button',{name:'查看原任务与意见',exact:true}).waitFor();
  await page.getByText('修改任务已建立，但尚未开始执行。可在下方开始执行；系统不会自动重复派发。',{exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('agentTaskId')).toBe(childId);expect(f.posts).toHaveLength(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},20000);

it('submits a fresh revision once and retains its exact request when the acknowledgement is lost',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);f.capabilityOverrides.revisionPolicy='code-project-v1';
 f.tasks.push(submittedCodeTask({actions:['accept','request_changes','revise'],acceptance:{revision:3,decision:'request_changes',reason:'旧意见',digest:'a'.repeat(64)}}));f.acceptance.view=savedAcceptance();
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('将报告正文嵌入结果区域');
  expect(await page.getByRole('button',{name:'记录修改意见',exact:true}).count()).toBe(0);expect(f.posts).toHaveLength(0);
  f.loseNextAck();await page.getByRole('button',{name:'提交并开始修改',exact:true}).click();await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();
  expect(f.posts).toHaveLength(1);expect(f.posts[0].body).toMatchObject({action:'revise',reason:'将报告正文嵌入结果区域',digest:'a'.repeat(64),expectedRevision:3});expect(f.posts[0].body).not.toHaveProperty('feedbackRevision');
  expect(await page.getByRole('button',{name:'提交并开始修改',exact:true}).isDisabled()).toBe(true);
  await page.reload();await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();expect(f.posts).toHaveLength(1);
  await page.getByRole('button',{name:'核对原操作',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(2);expect(f.posts[1]).toEqual(f.posts[0]);
 }finally{await page.close();}
},20000);

it('keeps an old host explicit about recording changes without starting repair and reads Markdown inline',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(submittedCodeTask());
 f.detail.evidence={files:[{path:'docs/report.md',before:null,after:'# 功能检查报告\n\n这是已交付的正文。'}],tests:[],treeHash:'b'.repeat(64),verified:true,truncated:false};
 try{
  const url=base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId;await page.goto(url);
  await page.getByRole('heading',{name:'功能检查报告',exact:true}).waitFor();expect(page.url()).toBe(url);expect(f.posts).toHaveLength(0);
  await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByText('当前任务仅支持保存修改意见，提交不会启动返修。',{exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'提交并开始修改',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'记录修改意见',exact:true}).isVisible()).toBe(true);
 }finally{await page.close();}
},20000);

it.each([true,false])('explains a revision baseline conflict and retains the user feedback without automatic dispatch, local=%s',async local=>{
 const page=await browser.newPage(),f=await fixture(page,local);page.setDefaultTimeout(6000);f.capabilityOverrides.revisionPolicy='code-project-v1';
 f.tasks.push(submittedCodeTask({actions:['request_changes','revise']}));f.acceptance.view=savedAcceptance();let writes=0;
 await page.route('**/api/agent-tasks/*/actions',route=>{writes++;return route.fulfill({status:409,json:{code:'CODE_REVISION_BASELINE_CONFLICT',error:'Conflict'}});});
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId+(local?'':'&remote'));
  await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('保留现有修改，内嵌显示报告');
  await page.getByRole('button',{name:'提交并开始修改',exact:true}).click();await page.getByRole('alert').waitFor();
  expect(await page.getByRole('alert').textContent()).toContain('当前项目中有与上次产物冲突的改动');expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('保留现有修改，内嵌显示报告');expect(writes).toBe(1);
  expect(await page.getByRole('button',{name:'核对原操作',exact:true}).count()).toBe(0);
 }finally{await page.close();}
},20000);

it('puts the result, recorded changes and one review area ahead of optional details on a phone without writing on expand',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);
 const reason='请把导出的名称改为提供的项目名，并保留原始报告中的全部三项结论。';
 f.tasks.push(submittedCodeTask({acceptance:{decision:'request_changes',reason,digest:'a'.repeat(64),revision:7}}));
 f.detail.contract={label:'实际开发项目',contract:{baseline:'b'.repeat(40),main:{writeFiles:['src/name.ts']},workers:{}}};f.detail.evidence.trace=publicTrace();
 f.acceptance.view=savedAcceptance();
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const result=page.getByRole('region',{name:'任务结果',exact:true}),changes=page.getByRole('region',{name:'已提出的修改意见',exact:true}),review=page.getByRole('region',{name:'结果验收',exact:true});
  await changes.getByText(reason,{exact:true}).waitFor();await page.getByRole('region',{name:'确认结果',exact:true}).waitFor();
  expect(await changes.textContent()).toContain('你已要求修改');expect(await page.locator('.unified-agent-summary').textContent()).toContain('待修改');
  for(const label of ['查看验收依据','分工与执行记录','修改范围','用量与成本']){
   const summary=page.locator('summary').filter({hasText:new RegExp('^'+label+'$')});
   expect(await summary.evaluate(el=>(el.parentElement as HTMLDetailsElement).open)).toBe(false);
   const top=(await summary.boundingBox())!.y;
   for(const priority of [result,changes,review]){const box=(await priority.boundingBox())!;expect(box.y+box.height).toBeLessThanOrEqual(top);}
  }
  expect(await page.getByRole('button',{name:'验收通过',exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'确认验收通过',exact:true}).count()).toBe(1);
  expect(await page.getByLabel('验收意见',{exact:true}).count()).toBe(0);
  expect(await page.getByRole('region',{name:'验收项与证据对应',exact:true}).isVisible()).toBe(false);
  expect(await page.getByRole('region',{name:'验收依据概览',exact:true}).textContent()).toContain('部分要求尚待核查');
  expect(f.posts).toEqual([]);
  await page.screenshot({path:'.local/evidence-ui-validation/acceptance-phone-default.png',fullPage:true});
  for(const label of ['查看验收依据','分工与执行记录','修改范围','用量与成本']){await setDetailsOpen(page,label);await setDetailsOpen(page,label,false);}
  expect(await changes.getByText(reason,{exact:true}).isVisible()).toBe(true);expect(f.posts).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},20000);

it('preserves a native change-request draft through disclosure toggles and retries the exact reviewed artifact after a lost acknowledgement',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(submittedCodeTask({acceptance:{decision:'request_changes',reason:'旧意见仍需处理。',digest:'a'.repeat(64),revision:7}}));f.acceptance.view=savedAcceptance();f.detail.evidence.trace=publicTrace();
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await page.getByRole('button',{name:'需要修改',exact:true}).click();const draft=page.getByLabel('验收意见',{exact:true});
  await draft.fill('  请补充第二种输入的检查结果。  ');
  for(const label of ['查看验收依据','分工与执行记录','用量与成本']){await setDetailsOpen(page,label);await setDetailsOpen(page,label,false);}
  expect(await draft.inputValue()).toBe('  请补充第二种输入的检查结果。  ');expect(f.posts).toEqual([]);
  f.loseNextAck();await page.getByRole('button',{name:'记录修改意见',exact:true}).click();await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();
  expect(f.posts).toHaveLength(1);expect(f.posts[0]).toEqual({path:'/api/agent-tasks/code:'+nativeId+'/actions',body:{requestId:expect.any(String),action:'request_changes',reason:'请补充第二种输入的检查结果。',digest:'a'.repeat(64),expectedRevision:7}});
  expect(f.posts[0].body.requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(await draft.inputValue()).toBe('  请补充第二种输入的检查结果。  ');
  await page.getByRole('button',{name:'核对原操作',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(2);expect(f.posts[1]).toEqual(f.posts[0]);
 }finally{await page.close();}
},20000);

it('locks native task mutations while checklist confirmation is in flight or its acknowledgement is unknown',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(submittedCodeTask({actions:['accept','request_changes','cancel']}));f.acceptance.view=savedAcceptance();
 let release!:()=>void;const receipt=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/orchestration/acceptance/code/'+nativeId+'/reviews',async route=>{
  f.posts.push({path:new URL(route.request().url()).pathname,body:route.request().postDataJSON()});await receipt;await route.abort('failed');
 });
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('如果核对未完成，保留这条草稿。');
  await page.getByRole('button',{name:'确认验收通过',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);
  for(const name of ['需要修改','记录修改意见','停止任务'])await expect.poll(()=>page.getByRole('button',{name,exact:true}).isDisabled()).toBe(true);
  release();await page.getByRole('button',{name:'核对并重试原操作',exact:true}).waitFor();
  expect(await page.getByRole('button',{name:'核对并重试原操作',exact:true}).isEnabled()).toBe(true);
  for(const name of ['需要修改','记录修改意见','停止任务'])expect(await page.getByRole('button',{name,exact:true}).isDisabled()).toBe(true);
  expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('如果核对未完成，保留这条草稿。');
  expect(f.posts).toHaveLength(1);expect(f.posts[0].path).toBe('/api/orchestration/acceptance/code/'+nativeId+'/reviews');
  expect(f.posts[0].body).toMatchObject({decision:'accept',checkId:'criterion-1',roundId:'round-1',expectedRevision:3});
 }finally{release();await page.close();}
},20000);

it.each(['unsupported','manual-empty','manual-accepted'] as const)('preserves final acceptance and its artifact revision for %s hosts',async mode=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(submittedCodeTask({acceptance:{decision:'request_changes',reason:'上一条意见。',digest:'a'.repeat(64),revision:7}}));
 if(mode==='unsupported')f.acceptance.status=404;
 else if(mode==='manual-accepted')f.acceptance.view=savedAcceptance(false,true);
 else f.acceptance.view=acceptanceView({version:1,target:{kind:'code',id:nativeId},revision:3,checks:[],rounds:[],reviews:[]},{title:'旧任务',version:'a'.repeat(64),canReview:true,canRepair:false});
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const accept=page.getByRole('button',{name:'验收通过',exact:true});await accept.waitFor();
  expect(f.posts).toEqual([]);await expect.poll(()=>accept.isEnabled()).toBe(true);await accept.click();await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].path).toBe('/api/agent-tasks/code:'+nativeId+'/actions');
  expect(f.posts[0].body).toEqual({action:'accept',reason:'已核对当前交付结果，符合预期。',digest:'a'.repeat(64),expectedRevision:7,requestId:expect.stringMatching(/^[a-f0-9-]{36}$/)});
 }finally{await page.close();}
},15000);

it('keeps manual checks that are not accepted from bypassing the review and labels older change requests honestly',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push(submittedCodeTask({acceptance:{decision:'request_changes',reason:'此前版本应调整段落顺序。',digest:'d'.repeat(64),revision:2}}));f.acceptance.view=savedAcceptance(false);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const changes=page.getByRole('region',{name:'已提出的修改意见',exact:true});await changes.getByText('此前版本应调整段落顺序。',{exact:true}).waitFor();
  expect(await changes.textContent()).toContain('已记录的修改意见');expect(await changes.textContent()).not.toContain('你已要求修改');
  await page.getByRole('region',{name:'确认结果',exact:true}).waitFor();
  const accept=page.getByRole('button',{name:'验收通过',exact:true});expect(await accept.count()===0||await accept.isDisabled()).toBe(true);
  expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('opens the agreed modification scope before starting while keeping its technical contract optional',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 f.tasks.push({...savedCodeTask(),status:'created',actions:['start','cancel']});f.detail.contract={label:'实际开发项目',contract:{baseline:'b'.repeat(40),main:{writeFiles:['src/name.ts']},workers:{}}};
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const scope=page.getByRole('region',{name:'确认修改范围',exact:true});await scope.getByText('src/name.ts',{exact:true}).waitFor();
  expect(await page.locator('summary').filter({hasText:/^修改范围$/}).evaluate(el=>(el.parentElement as HTMLDetailsElement).open)).toBe(true);
  expect(await scope.locator('pre').isVisible()).toBe(false);expect(f.posts).toEqual([]);
  await setDetailsOpen(page,'修改范围',false);await setDetailsOpen(page,'修改范围');expect(f.posts).toEqual([]);
  await page.getByRole('button',{name:'确认范围并开始',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);
  expect(f.posts[0].body).toEqual({requestId:expect.any(String),action:'start'});
 }finally{await page.close();}
},15000);

it.each([{width:1280,height:1000},{width:390,height:844}])('shows an actual coverage gap beside a passed final-tree check at %j',async viewport=>{
 const page=await browser.newPage({viewport}),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(savedCodeTask());f.detail.evidence.trace=publicTrace();
 f.detail.evidence.trace.criteria[0].artifactRefs=['diff:name.mjs'];
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await setDetailsOpen(page,'查看验收依据');
  const panel=page.getByRole('region',{name:'验收项与证据对应',exact:true});await panel.waitFor();
  expect(await panel.textContent()).toContain('DeepSeek 覆盖判断：待核实');expect(await panel.textContent()).toContain('系统实测 · 检查 1：通过');
  expect(await panel.textContent()).toContain('整文件测试通过不等于全部需求已验证');expect(await panel.textContent()).toContain('可见回执未说明默认值断言');
  expect(await panel.textContent()).toContain('tests/name.test.ts · 评审片段第 1–24 行');expect(await panel.textContent()).toContain('关联检查已绑定当前最终文件树');
  expect(await panel.textContent()).not.toContain('引用的产物版本与当前最终产物未能对应');expect(await panel.textContent()).not.toContain('diff:name.mjs');
  expect(await panel.textContent()).toContain('引用了最终文件差异，未直接引用产物摘要');
  expect(await panel.textContent()).not.toContain('PRIVATE_');expect(await panel.locator('a').count()).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.posts).toEqual([]);
  await panel.screenshot({path:`.local/evidence-ui-validation/evidence-${viewport.width}.png`});
 }finally{await page.close();}
},15000);

it('marks stale review, worker evidence, unavailable sources and omitted records without presenting a current pass',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(savedCodeTask());
 const trace=publicTrace();trace.reviewCurrent=false;trace.criteria[0].reviewStatus='passed';trace.criteria[0].explanation='旧版本的检查曾通过。';trace.criteria[0].artifactRefs=['final:'+'d'.repeat(64)];trace.criteria[0].missingRefs=['missing-private-reference'];
 Object.assign(trace.tests[0],{treeHash:'d'.repeat(64),finalTreeMatch:false,finalMain:false});
 Object.assign(trace.sources[0],{path:'/private/INTERNAL_PATH_SENTINEL',available:false,truncated:true,unchanged:null});trace.limits={testsOmitted:1,sourcesOmitted:2};f.detail.evidence.trace=trace;
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const summary=page.getByRole('region',{name:'验收依据概览',exact:true});await summary.waitFor();
  expect(await summary.textContent()).toContain('DeepSeek 判断尚未与当前最终产物对应');expect(await summary.textContent()).toContain('部分检查尚未完成或未绑定当前最终版本');
  expect(await summary.textContent()).toContain('部分证据引用缺失');expect(await summary.textContent()).toContain('部分评审测试来源缺失或不完整');expect(await summary.textContent()).toContain('证据或文件列表有省略');
  expect(await page.getByRole('region',{name:'验收项与证据对应',exact:true}).isVisible()).toBe(false);
  await setDetailsOpen(page,'查看验收依据');
  const panel=page.getByRole('region',{name:'验收项与证据对应',exact:true});await panel.waitFor();const content=await panel.textContent();
  expect(content).toContain('历史判断通过，当前待核实');expect(content).not.toContain('DeepSeek 覆盖判断：通过');
  expect(content).toContain('非最终主执行检查（协作或历史检查）');expect(content).toContain('此检查不能证明当前最终产物通过');
  expect(content).toContain('评审时来源缺失或不可读取');expect(content).toContain('评审源码片段已截断');expect(content).toContain('1 条检查、2 个测试来源未显示');
  expect(content).toContain('引用的产物版本与当前最终产物未能对应');expect(content).not.toContain('INTERNAL_PATH_SENTINEL');expect(content).not.toContain('missing-private-reference');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('distinguishes review-time source availability from supplied lines and exposes full digests only in details on a phone',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(savedCodeTask());
 const trace=publicTrace();Object.assign(trace.sources[0],{available:true,startLine:0,endLine:0,totalLines:200,truncated:true});f.detail.evidence.trace=trace;
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  await setDetailsOpen(page,'查看验收依据');
  const panel=page.getByRole('region',{name:'验收项与证据对应',exact:true});await panel.waitFor();
  expect(await panel.textContent()).toContain('评审时来源可读取，未提供源码片段');expect(await panel.textContent()).not.toContain('评审时已提供此行段');
  expect(await panel.locator('.agent-evidence-source').textContent()).not.toContain('评审片段第');
  expect(await panel.getByText('a'.repeat(64),{exact:true}).isVisible()).toBe(false);
  await panel.getByText('最终产物版本细节',{exact:true}).click();await panel.getByText('来源版本细节',{exact:true}).click();
  expect(await panel.getByText('a'.repeat(64),{exact:true}).isVisible()).toBe(true);expect(await panel.getByText('c'.repeat(64),{exact:true}).first().isVisible()).toBe(true);
  expect(await panel.textContent()).toContain('所列行号是评审输入片段，不是运行覆盖率');
  Object.assign(trace.sources[0],{startLine:13,endLine:20});await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(()=>panel.textContent()).toContain('评审片段第 13–20 行');expect(await panel.textContent()).toContain('评审时已提供此行段');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(f.posts).toEqual([]);
  await panel.screenshot({path:'.local/evidence-ui-validation/evidence-390-expanded.png'});
 }finally{await page.close();}
},15000);

it('keeps actual failed checks separate from the model review and handles missing final evidence',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);f.tasks.push(savedCodeTask());const trace=publicTrace();
 trace.revisionFiles=[{path:'docs/report.md',previousSha256:'a'.repeat(64),currentSha256:'a'.repeat(64),status:'identical'}];
 trace.criteria[0].requiredProof='browser-interaction';
 trace.criteria[0].reviewStatus='failed';trace.criteria[0].explanation='最终测试未通过。';trace.tests[0].passed=false;trace.tests[0].exitCode=1;f.detail.evidence.trace=trace;
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const summary=page.getByRole('region',{name:'验收依据概览',exact:true});await summary.waitFor();
  expect(await summary.textContent()).toContain('当前版本的系统检查有失败');expect(await summary.textContent()).toContain('DeepSeek 有未通过的要求');
  await setDetailsOpen(page,'查看验收依据');
  const panel=page.getByRole('region',{name:'验收项与证据对应',exact:true});await panel.waitFor();
  expect(await panel.getByRole('region',{name:'返修文件对比'}).textContent()).toContain('完整文件内容相同');
  expect(await panel.textContent()).toContain('实际操作浏览器');
  expect(await panel.textContent()).toContain('DeepSeek 覆盖判断：未通过');expect(await panel.textContent()).toContain('系统实测 · 检查 1：失败');
  trace.tests[0].state='pending';trace.tests[0].passed=null;trace.criteria[0].reviewStatus='unknown';trace.criteria[0].explanation='等待本轮测试回执。';
  await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>panel.textContent()).toContain('尚未完成或结果待核对');
  await setDetailsOpen(page,'查看验收依据',false);expect(await summary.textContent()).toContain('部分检查尚未完成或未绑定当前最终版本');await setDetailsOpen(page,'查看验收依据');
  expect(await panel.textContent()).toContain('关联检查尚未绑定可确认的最终文件树');
  trace.artifact={digest:null,treeHash:null,verified:false};trace.reviewCurrent=false;trace.criteria[0]={...trace.criteria[0],reviewStatus:null,coverageSource:'unreviewed',explanation:null,evidenceRefs:[],testRefs:[],artifactRefs:[]};trace.tests=[];trace.sources=[];
  await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>panel.textContent()).toContain('最终产物尚未核验');
  const content=await panel.textContent();expect(content).toContain('DeepSeek 覆盖判断：尚未核查');expect(content).toContain('没有关联证据');expect(content).toContain('没有关联系统测试');expect(content).toContain('此项没有直接引用最终产物');
  expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);

it('evaluation: preserves separate composers, validates JSON locally, and makes reuse explicit',async()=>{
 const page=await browser.newPage(),f=await fixture(page,true,[{id:'project',label:'项目',project:true,workerProvider:'codex',workerCount:0}],['text','code']);page.setDefaultTimeout(6000);
 await page.route('**/api/orchestration/plans/**',route=>route.fulfill({json:{enabled:true,canConfigure:true,scope:{text:true,profileIds:[],maxTasksPerDay:5},profiles:[],plans:[]}}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('文字草稿');await page.getByLabel('Lead 模式').selectOption('deep');
  await page.getByRole('button',{name:'代码任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('');await page.getByLabel('任务目标',{exact:true}).fill('代码草稿');
  await page.getByRole('button',{name:'GPT 计划',exact:true}).click();await setDetailsOpen(page,'手工交接（备用）');
  const raw='{"version":1,"title":"未提交计划","objective":"比较","target":{"kind":"text"},"steps":[{"id":"a","instruction":"比较","dependsOn":[]}],"acceptance":["有结论"]}';
  await page.getByLabel('ChatGPT 计划 JSON').fill(raw);
  await page.getByRole('button',{name:'文字任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('文字草稿');expect(await page.getByLabel('Lead 模式').inputValue()).toBe('deep');
  await page.getByRole('button',{name:'GPT 计划',exact:true}).click();await setDetailsOpen(page,'手工交接（备用）');expect(await page.getByLabel('ChatGPT 计划 JSON').inputValue()).toBe(raw);
  await page.getByRole('button',{name:'提交计划并执行',exact:true}).click();await expect.poll(()=>page.getByRole('alert').textContent()).toContain('target.expert');expect(f.posts).toEqual([]);
  await page.reload();await page.getByRole('button',{name:'新任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('文字草稿');
  await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.getByRole('button',{name:'新任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('');
  await page.getByRole('button',{name:'复用上次任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('文字草稿');expect(await page.getByLabel('Lead 模式').inputValue()).toBe('deep');
  await page.getByRole('button',{name:'新建空白任务',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('');expect(f.posts).toHaveLength(1);
 }finally{await page.close();}
},25000);

it('evaluation: freezes verification choices and explicit output rules without calling a model during editing',async()=>{
 const page=await browser.newPage(),f=await fixture(page,true,[],['text']);page.setDefaultTimeout(6000);
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html');await page.getByRole('button',{name:'新任务',exact:true}).click();await page.getByLabel('任务目标',{exact:true}).fill('按明确规则交付');
  await page.getByLabel('Lead 模式').selectOption('fast');await page.getByLabel('需要独立核查',{exact:true}).check();expect(await page.getByLabel('专家协作').inputValue()).toBe('codex');await page.getByText('已同步为 DeepSeek 负责、Codex 专家独立核查；创建后核查要求会保留。',{exact:true}).waitFor();
  await page.getByLabel('Lead 模式').selectOption('deep');expect(await page.getByLabel('需要独立核查',{exact:true}).isChecked()).toBe(false);expect(await page.getByLabel('需要独立核查',{exact:true}).isDisabled()).toBe(true);
  await page.getByLabel('Lead 模式').selectOption('auto');await page.getByLabel('需要独立核查',{exact:true}).check();
  await page.getByLabel('交付格式').selectOption('json');await setDetailsOpen(page,'字段与计算检查（可选）');await page.getByLabel('字段与计算检查 JSON').fill('{"version":1,"format":"json","allowExtraFields":false}');
  await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByRole('alert').waitFor();expect(f.posts).toEqual([]);
  await page.getByLabel('字段与计算检查 JSON').fill('');await page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(1);expect(f.posts[0].body).toMatchObject({leadMode:'auto',requiresVerification:true,outputContract:{version:1,format:'json'}});
 }finally{await page.close();}
},20000);

it('evaluation: restores review drafts by task and result version and preserves intrinsic result whitespace',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);
 const secondId='22222222-2222-4222-8222-222222222222',result='第一段\n\n1. 前置\n2. 步骤\n'+('长行'.repeat(80));
 f.tasks.push(submittedCodeTask({objective:'第一份结果',result}),submittedCodeTask({id:'code:'+secondId,native:{kind:'code',id:secondId},objective:'第二份结果'}));f.acceptance.status=404;
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=code&agentTaskId='+nativeId);
  const output=page.getByRole('region',{name:'任务结果',exact:true}).locator('.agent-result-text');await output.waitFor();expect(await output.textContent()).toBe(result);expect(await output.evaluate(el=>getComputedStyle(el).whiteSpace)).toBe('pre-wrap');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('第一版未提交意见');await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.locator('[data-card-id="code:'+secondId+'"]').click();await page.getByRole('button',{name:'需要修改',exact:true}).click();expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('');
  await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.locator('[data-card-id="code:'+nativeId+'"]').click();await page.getByRole('button',{name:'需要修改',exact:true}).click();expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('第一版未提交意见');
  await page.reload();await page.getByRole('button',{name:'需要修改',exact:true}).click();expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('第一版未提交意见');expect(await output.evaluate(el=>getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
  f.tasks[0].digest='b'.repeat(64);await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('');await setDetailsOpen(page,'其他结果版本的本机草稿');await page.getByText('第一版未提交意见',{exact:true}).waitFor();expect(f.posts).toEqual([]);
 }finally{await page.close();}
},25000);

it('evaluation: previews and prepares a linked text followup once, leaving execution explicit',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);const childId='22222222-2222-4222-8222-222222222222';
 const parent=submittedCodeTask({id:'text:'+nativeId,native:{kind:'text',id:nativeId},kind:'text',objective:'补全通知',result:'请补充日期、地点与截止时间。',status:'awaiting',actions:[],acceptance:{revision:2,decision:'request_changes',digest:'a'.repeat(64),reason:'补全三个信息'},continuation:{canContinue:true},questions:[{id:'when',question:'活动日期？'}]});f.tasks.push(parent);
 let lost=true;await page.route('**/api/agent-tasks/text:'+nativeId+'/followups',async route=>{f.posts.push({path:new URL(route.request().url()).pathname,body:route.request().postDataJSON()});if(f.tasks.length===1)f.tasks.push({...parent,id:'text:'+childId,native:{kind:'text',id:childId},status:'created',result:null,digest:null,actions:['start','cancel'],acceptance:null,questions:[],revisionOf:{taskId:parent.id,feedbackRevision:2,digest:parent.digest},continuation:{canContinue:false,parentTaskId:parent.id,supplement:route.request().postDataJSON().supplement}});if(lost){lost=false;return route.abort('failed');}return route.fulfill({json:f.tasks[1]});});
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=text&agentTaskId='+nativeId);await page.getByLabel('下一轮补充信息').fill('11月20日，会议室A，11月18日截止。');await page.getByRole('button',{name:'预览下一轮',exact:true}).click();expect(f.posts).toEqual([]);
  await page.getByRole('button',{name:'确认创建下一轮',exact:true}).click();await page.getByRole('button',{name:'核对原操作',exact:true}).waitFor();expect(f.posts).toHaveLength(1);await page.reload();await page.getByRole('button',{name:'核对原操作',exact:true}).click();await page.getByRole('button',{name:'开始执行',exact:true}).waitFor();expect(f.posts).toHaveLength(2);expect(f.posts[1]).toEqual(f.posts[0]);expect(f.tasks).toHaveLength(2);expect(f.posts[0].body).toMatchObject({digest:'a'.repeat(64),expectedRevision:2,supplement:'11月20日，会议室A，11月18日截止。'});await page.getByRole('button',{name:'查看原任务与意见',exact:true}).waitFor();expect(f.posts.some(p=>p.body.action==='start')).toBe(false);expect(await page.getByLabel('本轮补充来源').textContent()).toContain('11月20日，会议室A，11月18日截止。');
 }finally{await page.close();}
},25000);

it('evaluation: embeds completed plan revisions without duplicate lifecycle actions and bounds all three versions',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);
 const plan={version:1,title:'预算计划',objective:'8人376元，余额24元',target:{kind:'text',expert:'deepseek'},steps:[{id:'budget',instruction:'按人数计算预算',dependsOn:[]}],acceptance:['总额和余额正确']};
 const record:any={id:nativeId,cancelled:false,revisions:[{revision:1,plan,taskId:nativeId,phase:'started'}],events:[],result:{taskId:nativeId,kind:'text',status:'completed',active:false,canStart:false,canCancel:false,cancelPending:false,answer:'376元，余额24元',digest:'a'.repeat(64),acceptance:null,usage:[],tests:[],changes:[]}};
 f.tasks.push(submittedCodeTask({id:'plan:'+nativeId,native:{kind:'plan',id:nativeId},kind:'plan',objective:plan.objective}));f.acceptance.status=404;
 const requests=new Set<string>();let losePlanAck=true;
 await page.route('**/api/orchestration/plans/**',async route=>{const path=new URL(route.request().url()).pathname;if(route.request().method()==='POST'){const body=route.request().postDataJSON();f.posts.push({path,body});if(!requests.has(body.requestId)){requests.add(body.requestId);record.revisions.push({revision:body.expectedRevision+1,plan:body.plan,taskId:'version-'+(body.expectedRevision+1),phase:'started',reason:body.reason});}if(losePlanAck){losePlanAck=false;return route.abort('failed');}return route.fulfill({json:record});}return route.fulfill({json:path.endsWith('/capabilities')?{enabled:true,canConfigure:true,maxRevisions:3,scope:{text:true,profileIds:[],maxTasksPerDay:5},profiles:[]}:record});});
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=plan&agentTaskId='+nativeId);await page.getByLabel('计划修订与版本').waitFor();expect(await page.getByRole('button',{name:'停止任务',exact:true}).count()).toBe(0);expect(await page.getByRole('button',{name:'验收通过',exact:true}).count()).toBe(1);
  for(const [index,objective] of ['9人413元，超13元','10人450元，超50元'].entries()){await setDetailsOpen(page,'修改计划并预览下一轮');await page.getByLabel('计划修订原因').fill('人数变化');await page.getByLabel('修订任务目标').fill(objective);await page.getByRole('button',{name:'预览新版本',exact:true}).click();expect(f.posts).toHaveLength(index===0?0:2);if(index===0)await page.screenshot({path:'.local/evidence-ui-validation/evaluation-plan-phone.png',fullPage:true});await page.getByRole('button',{name:'确认新版本并执行',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(index===0?1:3);if(index===0){await page.getByRole('button',{name:'核对原计划操作',exact:true}).waitFor();expect(await page.getByRole('button',{name:'验收通过',exact:true}).isDisabled()).toBe(true);await page.reload();await page.getByRole('button',{name:'核对原计划操作',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(2);expect(f.posts[1]).toEqual(f.posts[0]);}}
  await page.getByText('已达到最多 3 版；旧版本与结果保留，不能创建第四版。',{exact:true}).waitFor();expect(record.revisions[0].plan.objective).toBe(plan.objective);expect(f.posts.map(p=>p.body.expectedRevision)).toEqual([1,1,2]);expect(requests.size).toBe(2);expect(await page.getByRole('button',{name:'确认新版本并执行',exact:true}).count()).toBe(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},25000);

it('evaluation: distinguishes specialist execution, content failures, native actions and unsupported hosts',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}}),f=await fixture(page);page.setDefaultTimeout(6000);f.acceptance.view=savedAcceptance();
 f.tasks.push(submittedCodeTask({id:'text:'+nativeId,native:{kind:'text',id:nativeId},kind:'text',status:'awaiting',actions:['accept','request_changes'],acceptance:{decision:'request_changes',digest:'a'.repeat(64),revision:1,reason:'金额需更正'},continuation:{canContinue:false},resultChecks:[{id:'json',label:'完整 JSON 格式',status:'passed',message:'可解析'},{id:'total',label:'总额计算',status:'failed',message:'与已声明算式不符'}],decision:{version:1,planned:{strategy:'delegate',reason:'专家核查',source:'dsh',workerCount:0},observed:{state:'awaiting',executorConfirmed:true,expertExecutionsConfirmed:1,expertExecutionsCompleted:1,workerExecutionsConfirmed:0,workerExecutionsCompleted:0},nextStep:null}}));
 f.capabilityOverrides.textContinuation=false;f.capabilityOverrides.textExecutionContractVersion=undefined;f.capabilityOverrides.textExecutors=undefined;
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=text&agentTaskId='+nativeId);await page.getByLabel('交付内容检查').waitFor();expect(await page.getByRole('button',{name:'确认验收通过',exact:true}).isDisabled()).toBe(true);expect(await page.getByRole('button',{name:'停止任务',exact:true}).count()).toBe(0);await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('保存为本机意见，暂不提交');
  await setDetailsOpen(page,'分工与执行记录');const observed=page.getByLabel('实际执行记录',{exact:true});expect(await observed.textContent()).toContain('Codex 专家执行轮次：1；已完成：1');expect(await observed.textContent()).not.toContain('Worker');await page.getByText('当前主机尚不支持文字续改，可保存修改意见；更新主机后才能在原任务上创建下一轮。',{exact:true}).waitFor();await page.getByLabel('自动检查覆盖范围').waitFor();expect(f.posts).toEqual([]);
  await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.getByRole('button',{name:'新任务',exact:true}).click();expect(await page.getByLabel('需要独立核查',{exact:true}).isDisabled()).toBe(true);expect(await page.getByLabel('交付格式').isDisabled()).toBe(true);expect(f.posts).toEqual([]);
 }finally{await page.close();}
},20000);

it.each(['text','code'] as const)('evaluation: exposes saved DSH diagnostics and revalidates %s only through the native capability',async kind=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);
 const lead:any={version:1,provider:'dsh-deepseek',model:'fixture',status:'blocked',active:false,canStart:false,canCancel:true,canRevalidate:true,cancelPending:false,message:'已保留原始回执',answer:null,digest:null,reviewedDigest:null,startedAt:1,finishedAt:2,rounds:[],events:[],failure:{code:'DSH_INVALID_DECISION',category:'protocol',phase:'plan',roundId:'round-fixture',fieldPaths:['action'],reviewedDigest:null,expertState:'not_started'}};
 const task=submittedCodeTask({id:kind+':'+nativeId,native:{kind,id:nativeId},kind,status:'failed',result:null,digest:null,actions:['cancel']});f.tasks.push(task);
 const smart:any={id:nativeId,objective:'核对提供的材料',status:'failed',mainAgent:'dsh-deepseek',route:{mode:'auto',provider:'deepseek',reason:'已保存合同'},leader:lead,answer:null,resultDigest:null,acceptance:null,codexRunId:null};
 const preview={objective:'核对项目',profileId:'profile',label:'项目',mainAgent:'dsh-deepseek',model:'fixture',workerProvider:'codex',contractHash:'c'.repeat(64),limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2},contract:{baseline:'b'.repeat(40),readFiles:[],testFiles:[],main:{goal:'核对',writeFiles:[],testFiles:[],requiredOutputFields:[]},workers:{}}};
 const code:any={id:nativeId,preview,status:'dsh_blocked',leader:lead,active:false,commands:[],tasks:[],diffs:[],stages:[],final:null,report:null,ownContribution:null,acceptance:null,acceptanceHistory:[],pendingOperations:[],measurements:null};
 const nativeBase='/api/orchestration/'+(kind==='text'?'smart':'code'),detail=kind==='text'?smart:code;
 await page.route('**'+nativeBase+'/**',async route=>{const path=new URL(route.request().url()).pathname;if(route.request().method()==='POST'){f.posts.push({path,body:route.request().postDataJSON()});lead.status='paused';lead.canRevalidate=false;lead.canStart=true;delete lead.failure;task.status='awaiting';task.actions=['start','cancel'];return route.fulfill({json:detail});}return route.fulfill({json:path.endsWith('/capabilities')?{enabled:true,deepseek:true,codex:true,mainAgent:'dsh-deepseek',profiles:[{id:'profile',label:'项目',baseline:'b'.repeat(40),workerProvider:'codex'}]}:detail});});
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind='+kind+'&agentTaskId='+nativeId);await setDetailsOpen(page,'本机执行记录与恢复');
  const diagnostic=page.getByLabel('DSH 受阻诊断');await diagnostic.waitFor();expect(await diagnostic.textContent()).toContain('DSH_INVALID_DECISION');expect(await diagnostic.textContent()).toContain('计划决策 · 字段：action');expect(f.posts).toEqual([]);
  await diagnostic.getByText('失败回执标识',{exact:true}).click();expect(await diagnostic.textContent()).toContain('round-fixture');expect(f.posts).toEqual([]);expect(await page.getByRole('button',{name:'停止任务',exact:true}).count()).toBe(1);
  await page.getByRole('button',{name:'重新校验已保存回执',exact:true}).click();await page.getByRole('button',{name:'开始执行',exact:true}).waitFor();expect(f.posts).toHaveLength(1);expect(f.posts[0].body).toMatchObject({action:'revalidate',requestId:expect.any(String)});expect(f.posts.some(p=>['start','execute','retry'].includes(p.body.action))).toBe(false);
 }finally{await page.close();}
},20000);

it('evaluation: links the accepted latest continuation while keeping the original rejected result visible',async()=>{
 const page=await browser.newPage(),f=await fixture(page);page.setDefaultTimeout(6000);const childId='22222222-2222-4222-8222-222222222222';f.acceptance.status=404;
 f.tasks.push(submittedCodeTask({id:'text:'+nativeId,native:{kind:'text',id:nativeId},kind:'text',status:'awaiting',result:'原错误金额结果',acceptance:{decision:'request_changes',reason:'金额需要更正',digest:'a'.repeat(64),revision:1},continuation:{canContinue:false,followupTaskId:'text:'+childId,latestTaskId:'text:'+childId,latestStatus:'accepted'}}),submittedCodeTask({id:'text:'+childId,native:{kind:'text',id:childId},kind:'text',status:'accepted',actions:[],result:'已核对的新金额结果',digest:'b'.repeat(64),acceptance:{decision:'accept',reason:'已核对更正金额',digest:'b'.repeat(64),revision:1},continuation:{canContinue:true,parentTaskId:'text:'+nativeId,supplement:'请按原流水更正金额'}}));
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=text&agentTaskId='+nativeId);await page.getByText('最新后续版本已验收；本页原结果与原验收记录保持不变。',{exact:true}).waitFor();expect(await page.locator('.unified-agent-summary span').textContent()).toBe('待修改');await page.getByText('原错误金额结果',{exact:true}).waitFor();await page.getByRole('button',{name:'查看已验收的最新版本',exact:true}).click();await page.getByText('已核对的新金额结果',{exact:true}).waitFor();expect(await page.locator('.unified-agent-summary span').textContent()).toBe('已验收');expect(f.posts).toEqual([]);
 }finally{await page.close();}
},15000);
