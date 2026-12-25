import {afterAll,beforeAll,expect,it} from 'vitest';
import {mkdir} from 'node:fs/promises';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Page} from 'playwright-core';

let server:ViteDevServer,browser:Browser,base:string;
const artifacts='.local/test-artifacts/tutorial';
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});await mkdir(artifacts,{recursive:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

const nativeId='11111111-1111-4111-8111-111111111111';
const task={id:'text:'+nativeId,native:{kind:'text',id:nativeId},kind:'text',objective:'真实任务：整理会议材料',leadMode:'fast',leadAgent:'dsh-deepseek',expertPolicy:'none',leadReason:'DeepSeek 负责整理材料。',status:'submitted',revisions:0,runs:[],artifacts:[],cost:{totalKnownTokens:0,totalEstimatedUsd:null,unknown:true,budget:{kind:'soft',providerHardLimit:false}},result:'用户已有的任务结果',digest:'a'.repeat(64),updatedAt:1,actions:['accept','request_changes'],historical:false};
async function fixture(page:Page,{local=true,legacy=false,capabilitiesReady,decisionKinds}:{local?:boolean;legacy?:boolean;capabilitiesReady?:Promise<void>;decisionKinds?:('text'|'code')[]}={}){
 const posts:string[]=[],errors:string[]=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(route.request().method()!=='GET'){posts.push(path);return route.fulfill({status:409,json:{error:'Tutorial must not mutate tasks'}});}
  if(legacy&&path.startsWith('/api/agent-tasks'))return route.fulfill({status:404,json:{error:'Old host'}});
  if(path==='/api/agent-tasks/capabilities')await capabilitiesReady;
  let value:unknown={};
  if(path==='/api/agent-tasks/capabilities')value={...(decisionKinds?{decisionPolicy:'dsh-v1',decisionKinds}:{}),version:1,available:true,local,leadModes:local?['auto','fast','deep']:['auto'],text:true,code:true,plan:true,profiles:[{id:'demo',label:'示例合同',workerCount:1,workerProvider:'codex'},{id:'project',label:'本地项目',project:true,workerCount:1,workerProvider:'codex'}],limits:{fastDecisions:2,fastExperts:1,learningRouter:false}};
  else if(path==='/api/agent-tasks')value={tasks:[task],warnings:[]};
  else if(path.startsWith('/api/agent-tasks/'))value={task,contract:null,evidence:{files:[],tests:[],treeHash:null,verified:false,truncated:false}};
  else if(path.startsWith('/api/orchestration/acceptance/'))value={version:1,revision:0,items:[],checks:[],rounds:[],reviews:[],accepted:0,source:{canReview:true}};
  else if(path==='/api/orchestration/plans/capabilities')value={enabled:true,canConfigure:local,profiles:[],scope:{text:true,profileIds:[],maxTasksPerDay:5}};
  else if(path.endsWith('/overview'))value={tasks:[],warnings:[]};
  else if(path.endsWith('/tasks'))value={tasks:[]};
  else if(path.endsWith('/plans'))value={plans:[]};
  return route.fulfill({json:value});
 });
 return {posts,errors};
}
const openTour=(page:Page)=>page.getByRole('button',{name:'打开 Multi Agent 教程',exact:true}).click();
const next=(page:Page)=>page.getByRole('button',{name:'下一步',exact:true}).click();
async function boundedCard(page:Page){
 // Resize handlers place the card on the next animation frame.
 await expect.poll(async()=>{
  const box=await page.locator('.agent-tutorial-card').boundingBox(),viewport=page.viewportSize()!;
  return !!box&&box.x>=10&&box.y>=10&&box.x+box.width<=viewport.width-10&&box.y+box.height<=viewport.height-10;
 }).toBe(true);
 const box=await page.locator('.agent-tutorial-card').boundingBox(),viewport=page.viewportSize()!;
 expect(box!.x).toBeGreaterThanOrEqual(10);expect(box!.y).toBeGreaterThanOrEqual(10);
 expect(box!.x+box!.width).toBeLessThanOrEqual(viewport.width-10);expect(box!.y+box!.height).toBeLessThanOrEqual(viewport.height-10);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}

it.each([{width:1200,height:900},{width:1280,height:720}])('walks all eight steps without covering the target or changing the draft at %j',async viewport=>{
 const page=await browser.newPage({viewport}),f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');
  expect(await page.getByRole('dialog').count()).toBe(0);
  await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('我的未提交草稿\n保留换行');
  await page.getByLabel('Lead 模式',{exact:true}).selectOption('fast');
  await page.getByLabel('专家协作',{exact:true}).selectOption('codex');
  const saved=await page.evaluate(()=>({...localStorage})),url=page.url();
  await openTour(page);
  expect(await page.getByRole('button',{name:'上一步',exact:true}).isDisabled()).toBe(true);
  for(const [index,target] of ['new','kind','objective','lead','scope','start','progress','review'].entries()){
   await page.getByLabel(`教程进度：第 ${index+1} 步，共 8 步`,{exact:true}).waitFor();await boundedCard(page);
   await expect.poll(async()=>{
    const anchor=await page.locator(`[data-agent-tour="${target}"]`).boundingBox(),highlight=await page.locator('.agent-tutorial-highlight').boundingBox();
    return !!anchor&&!!highlight&&Math.abs(anchor.x-highlight.x)<=8&&Math.abs(anchor.y-highlight.y)<=8;
   }).toBe(true);
   const highlight=(await page.locator('.agent-tutorial-highlight').boundingBox())!,card=(await page.locator('.agent-tutorial-card').boundingBox())!;
   expect(card.x>=highlight.x+highlight.width||card.x+card.width<=highlight.x||card.y>=highlight.y+highlight.height||card.y+card.height<=highlight.y).toBe(true);
   if(index===2){
    // Keyboard focus cannot reach the live form beneath the native modal dialog.
    for(let i=0;i<5;i++){await page.keyboard.press('Tab');expect(await page.evaluate(()=>document.activeElement===document.body||!!document.activeElement?.closest('dialog'))).toBe(true);}
    await page.screenshot({path:artifacts+`/desktop-${viewport.height}-objective.png`});
   }
   if(index===5||index===7)expect(await page.locator('.agent-tutorial-example').textContent()).toContain('教程示例');
   if(index<7)await next(page);
  }
  await page.getByRole('button',{name:'完成教程',exact:true}).click();
  expect(await page.getByRole('dialog').count()).toBe(0);
  expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('我的未提交草稿\n保留换行');
  expect(await page.getByLabel('Lead 模式',{exact:true}).inputValue()).toBe('fast');
  expect(await page.getByLabel('专家协作',{exact:true}).inputValue()).toBe('codex');
  expect(await page.evaluate(()=>({...localStorage}))).toEqual(saved);expect(page.url()).toBe(url);
  expect(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label'))).toBe('打开 Multi Agent 教程');
  expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},45000);

it('supports back, escape, restart and deactivation while preserving the chosen code project',async()=>{
 const page=await browser.newPage(),f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');await page.getByRole('button',{name:'新任务',exact:true}).click();await page.getByRole('button',{name:'代码任务',exact:true}).click();
  await page.getByLabel('已登记项目',{exact:true}).selectOption('project');await page.getByLabel('专家协作',{exact:true}).selectOption('codex');
  await openTour(page);await next(page);await next(page);await page.getByRole('button',{name:'上一步',exact:true}).click();
  await page.getByLabel('教程进度：第 2 步，共 8 步',{exact:true}).waitFor();await page.keyboard.press('Escape');
  expect(await page.getByRole('dialog').count()).toBe(0);expect(await page.getByLabel('已登记项目',{exact:true}).inputValue()).toBe('project');expect(await page.getByLabel('专家协作',{exact:true}).inputValue()).toBe('codex');
  await openTour(page);await page.getByLabel('教程进度：第 1 步，共 8 步',{exact:true}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-deactivate')));await expect.poll(()=>page.getByRole('dialog').count()).toBe(0);
  expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},25000);

it('keeps an unsent GPT plan and nested acceptance edits mounted, including their open details and deep link',async()=>{
 const page=await browser.newPage(),f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html?planConnect');
  await page.getByText('手工交接（备用）',{exact:true}).click();await page.getByLabel('ChatGPT 计划 JSON',{exact:true}).fill('{"draft":"尚未提交"}');
  await openTour(page);await next(page);await page.getByRole('button',{name:'退出教程',exact:true}).click();
  expect(await page.getByLabel('ChatGPT 计划 JSON',{exact:true}).inputValue()).toBe('{"draft":"尚未提交"}');expect(await page.getByLabel('ChatGPT 计划 JSON',{exact:true}).isVisible()).toBe(true);
  const url=base+'/tests/fixtures/multi-agent-tutorial.html?agentTaskKind=text&agentTaskId='+nativeId;
  await page.goto(url);await page.getByRole('button',{name:'需要修改',exact:true}).click();await page.getByLabel('验收意见',{exact:true}).fill('原有的验收意见');
  await page.getByText('检查明细与补充证据',{exact:true}).click();await page.getByText('先写下可观察的完成标准',{exact:true}).click();
  await page.getByLabel('验收检查项',{exact:true}).fill('原有的检查项');await page.getByLabel('验收验证方法',{exact:true}).fill('保留验证方法');
  await openTour(page);await next(page);await next(page);await page.keyboard.press('Escape');
  expect(page.url()).toBe(url);expect(await page.getByLabel('验收意见',{exact:true}).inputValue()).toBe('原有的验收意见');
  expect(await page.getByLabel('验收检查项',{exact:true}).inputValue()).toBe('原有的检查项');expect(await page.getByLabel('验收验证方法',{exact:true}).inputValue()).toBe('保留验证方法');
  expect(await page.getByLabel('验收检查项',{exact:true}).isVisible()).toBe(true);expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},30000);

it('fits narrow phones, landscape and tablets; adapts remote instructions, dark theme and reduced motion',async()=>{
 for(const viewport of [{width:320,height:740},{width:390,height:844},{width:844,height:390},{width:820,height:1180}]){
  const page=await browser.newPage({viewport,reducedMotion:'reduce'}),f=await fixture(page,{local:false});
  try{
   await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html?remote');await page.evaluate(()=>document.documentElement.dataset.theme='dark');await openTour(page);
   for(let step=0;step<8;step++){
    await boundedCard(page);
    if(step===3){expect(await page.locator('.agent-tutorial-hint').textContent()).toContain('手机端自动选择负责人');expect(await page.getByLabel('示例 Lead 模式',{exact:true}).count()).toBe(0);}
    if(step===2&&viewport.width===390)await page.screenshot({path:artifacts+'/mobile-dark-objective.png'});
    if(step<7)await next(page);
   }
   await page.getByRole('button',{name:'完成教程',exact:true}).click();expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
  }finally{await page.close();}
 }
},60000);

it('stays usable after resize, without a network and on a legacy host',async()=>{
 const page=await browser.newPage(),f=await fixture(page);
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');await page.getByText('主机已连接',{exact:true}).waitFor();
  await page.context().setOffline(true);await openTour(page);await next(page);
  await page.setViewportSize({width:360,height:640});await boundedCard(page);await next(page);await boundedCard(page);await page.keyboard.press('Escape');
  expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
 const old=await browser.newPage(),legacy=await fixture(old,{legacy:true});
 try{
  await old.goto(base+'/tests/fixtures/multi-agent-tutorial.html');await old.getByText('这台电脑尚未提供统一任务 API，显示原有任务记录。',{exact:true}).waitFor();
  await openTour(old);await old.getByText('当前主机使用旧版任务页，部分入口名称可能不同。',{exact:true}).waitFor();await next(old);await boundedCard(old);await old.keyboard.press('Escape');
  expect(legacy.posts).toEqual([]);expect(legacy.errors).toEqual([]);
 }finally{await old.close();}
},30000);

it('runs the modal tour in WebKit with touch input and native Escape dismissal',async()=>{
 const safari=await webkit.launch({headless:true});const page=await safari.newPage({viewport:{width:390,height:844},hasTouch:true}),f=await fixture(page,{local:false});
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html?remote');await openTour(page);
  for(let step=0;step<8;step++){await boundedCard(page);if(step<7)await next(page);}
  await page.keyboard.press('Escape');expect(await page.getByRole('dialog').count()).toBe(0);expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await safari.close();}
},45000);

it('reanchors the current step when delayed host capabilities replace its local controls',async()=>{
 let ready!:()=>void;const capabilitiesReady=new Promise<void>(resolve=>{ready=resolve;});
 const page=await browser.newPage(),f=await fixture(page,{local:false,capabilitiesReady});
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');await openTour(page);
  await next(page);await next(page);await next(page);
  expect(await page.locator('[data-agent-tour="lead"]').evaluate(e=>e.tagName)).toBe('DIV');
  ready();await expect.poll(()=>page.locator('[data-agent-tour="lead"]').evaluate(e=>e.tagName)).toBe('P');
  await expect.poll(async()=>{
   const target=(await page.locator('[data-agent-tour="lead"]').boundingBox())!,highlight=(await page.locator('.agent-tutorial-highlight').boundingBox())!;
   return Math.abs(target.y-highlight.y)<=8;
  }).toBe(true);
  await page.keyboard.press('Escape');expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{ready();await page.close();}
},20000);

it.each([true,false])('explains supported DeepSeek decisions without changing a draft or sending requests, local=%s',async local=>{
 const page=await browser.newPage({viewport:local?{width:1280,height:900}:{width:390,height:844}}),f=await fixture(page,{local,decisionKinds:['text','code']});
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html'+(local?'':'?remote'));await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('任务目标',{exact:true}).fill('保留我尚未提交的任务');await openTour(page);
  for(let step=0;step<8;step++){
   await boundedCard(page);
   if(step===3){
    expect(await page.locator('.agent-tutorial-copy').textContent()).toContain('保留默认的“DeepSeek 安排”');
    expect(await page.getByLabel('示例专家协作',{exact:true}).count()).toBe(0);
    if(local)expect(await page.getByLabel('示例 Lead 模式',{exact:true}).locator('option:checked').textContent()).toBe('DeepSeek 安排');
    else expect(await page.locator('.agent-tutorial-hint').textContent()).toContain('手机端使用主机支持的自动安排');
   }
   if(step===4)expect(await page.locator('.agent-tutorial-hint').textContent()).toContain('DeepSeek 负责规划与技术核查，Codex 执行代码');
   if(step===5)expect(await page.locator('.agent-tutorial-example .unified-agent-summary strong').textContent()).toBe('DeepSeek 安排');
   if(step<7)await next(page);
  }
  await page.getByRole('button',{name:'完成教程',exact:true}).click();expect(await page.getByLabel('任务目标',{exact:true}).inputValue()).toBe('保留我尚未提交的任务');
  expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},45000);

it('does not present unavailable DeepSeek auto decisions as the older rule-based mode',async()=>{
 const page=await browser.newPage(),f=await fixture(page,{decisionKinds:[]});
 try{
  await page.goto(base+'/tests/fixtures/multi-agent-tutorial.html');await page.getByText('主机已连接',{exact:true}).waitFor();await openTour(page);
  await next(page);await next(page);await next(page);
  expect(await page.locator('.agent-tutorial-copy').textContent()).toContain('DeepSeek 安排暂不可用');
  expect(await page.getByLabel('示例 Lead 模式',{exact:true}).locator('option:checked').textContent()).toBe('DeepSeek 安排（暂不可用）');
  expect(await page.locator('.agent-tutorial-scene').getByRole('button',{name:'创建任务',exact:true}).isDisabled()).toBe(true);
  await page.keyboard.press('Escape');expect(f.posts).toEqual([]);expect(f.errors).toEqual([]);
 }finally{await page.close();}
},20000);
