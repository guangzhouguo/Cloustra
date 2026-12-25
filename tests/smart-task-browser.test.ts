import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';import {chromium,type Browser,type Route} from 'playwright-core';
import {chooseSmartRoute,type SmartTask} from '../src/shared/smart-task';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const id='11111111-1111-4111-8111-111111111111';
async function open(width=1280,loseCreate=false){
 const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();page.setDefaultTimeout(8000);const posts:any[]=[];let task:SmartTask|null=null;
 const respond=(r:Route,v:unknown,status=200)=>r.fulfill({status,contentType:'application/json',body:JSON.stringify(v)});
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='GET'){
   if(path==='/api/orchestration/capabilities')return respond(r,{supported:true,enabled:true,available:true,localOnly:true,reason:null,limits:{maxTasks:4,maxParallelWorkers:4},smartTasks:1});
   if(path.endsWith('/smart/capabilities'))return respond(r,{version:1,deepseek:true,codex:true,model:'test-ds',maxInputChars:12000,maxOutputTokens:4096});
   if(path.endsWith('/plans/capabilities'))return respond(r,{enabled:false,canConfigure:false,profiles:[]});
   if(path.endsWith('/plans/plans'))return respond(r,{plans:[]});
   if(path.endsWith('/code/capabilities'))return respond(r,{enabled:false,profiles:[]});
   if(path.endsWith('/smart/tasks'))return respond(r,{tasks:task?[task]:[]});
   if(path.endsWith('/runs'))return respond(r,{runs:[]});return respond(r,{},404);
  }
  const body=r.request().postDataJSON();posts.push({path,body,csrf:r.request().headers()['x-butler-token']});
  if(path.endsWith('/smart/tasks')){
   task??={id,objective:body.objective,route:chooseSmartRoute(body.objective,body.mode),model:'test-ds',status:'ready',createdAt:1000,updatedAt:1000,startedAt:null,finishedAt:null,answer:null,errorCode:null,usage:null,responseId:null,resultDigest:null,codexRunId:null,acceptance:null,events:[]};
   if(loseCreate){loseCreate=false;return respond(r,{error:'response lost'},502);}
  }else if(task&&body.action==='start'){task={...task,status:'completed',answer:'已整理三项待办。',resultDigest:'a'.repeat(64),startedAt:1000,finishedAt:2000,usage:{inputTokens:20,cachedInputTokens:null,outputTokens:5,totalTokens:25}};
  }else if(task&&body.action==='acceptance'){task={...task,acceptance:{revision:1,decision:body.decision,reason:body.reason,digest:body.digest,at:2000}};}
  return respond(r,task);
 });
 await page.goto(base+'/tests/fixtures/orchestration.html');return {page,context,posts};
}
it('shows automatic choice, creates idle, executes once, renders usage and binds acceptance on mobile',async()=>{
 const f=await open(390);try{
  await f.page.getByLabel('智能任务目标').fill('整理下面的会议记录为三条待办：完成交付。');expect(await f.page.getByLabel('选择处理方式').isVisible()).toBe(true);expect(await f.page.getByText('将交给 DeepSeek').isVisible()).toBe(true);expect(f.posts).toHaveLength(0);
  await f.page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.page.getByRole('button',{name:'开始执行',exact:true}).isEnabled()).toBe(true);expect(f.posts).toHaveLength(1);expect(await f.page.getByLabel('智能任务目标').isVisible()).toBe(true);
  await f.page.getByRole('button',{name:'开始执行',exact:true}).click();await expect.poll(()=>f.page.getByLabel('智能任务结果').textContent()).toContain('已整理三项待办');expect(await f.page.getByLabel('智能任务用量').isVisible()).toBe(true);await expect.poll(()=>f.page.getByLabel('智能任务用量').innerText()).toContain('25 token');
  await expect.poll(()=>f.page.getByRole('button',{name:'验收通过',exact:true}).isDisabled()).toBe(true);await f.page.getByLabel('智能任务操作意见').fill('确认三项内容符合材料');await f.page.getByRole('button',{name:'验收通过',exact:true}).click();await expect.poll(()=>f.page.getByRole('status').filter({hasText:'已验收'}).isVisible()).toBe(true);
  expect(f.posts.map(p=>p.body.action??'create')).toEqual(['create','start','acceptance']);expect(f.posts.every(p=>p.csrf==='orchestration-fixture-csrf')).toBe(true);expect(f.posts[2].body).toMatchObject({digest:'a'.repeat(64),expectedRevision:0});
  await f.page.reload();await f.page.getByLabel('智能任务结果').waitFor();expect(await f.page.getByLabel('智能任务目标').isVisible()).toBe(true);expect(await f.page.getByLabel('智能任务记录').isVisible()).toBe(true);
  expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await f.context.close();}
});
it('retains an uncertain creation across reload and retries only the original request',async()=>{
 const f=await open(1280,true);try{
  await f.page.getByLabel('智能任务目标').fill('总结会议记录：周五交付。');await f.page.getByRole('button',{name:'创建任务',exact:true}).click();await expect.poll(()=>f.page.getByRole('button',{name:'核对上次操作'}).isEnabled()).toBe(true);
  await f.page.reload();await expect.poll(()=>f.page.getByRole('button',{name:'核对上次操作'}).isEnabled()).toBe(true);expect(f.posts).toHaveLength(1);await f.page.getByRole('button',{name:'核对上次操作'}).click();await expect.poll(()=>f.page.getByRole('button',{name:'开始执行',exact:true}).isEnabled()).toBe(true);expect(f.posts).toHaveLength(2);expect(f.posts[0].body.requestId).toBe(f.posts[1].body.requestId);
 }finally{await f.context.close();}
});
it('manual selection changes routing without submitting and complex tasks choose Codex',async()=>{
 const f=await open();try{
  await f.page.getByLabel('智能任务目标').fill('分析跨模块架构的兼容性风险');await expect.poll(()=>f.page.getByText('将交给 Codex').isVisible()).toBe(true);
  await f.page.getByLabel('选择处理方式').getByRole('button',{name:/^DeepSeek/}).click();await expect.poll(()=>f.page.getByText('将交给 DeepSeek').isVisible()).toBe(true);expect(f.posts).toHaveLength(0);
 }finally{await f.context.close();}
});

it('keeps drafts and routing while folding settings, switching task types and returning from history',async()=>{
 const f=await open(320);try{
  await f.page.getByLabel('智能任务目标').fill('先整理会议记录');
  await f.page.getByRole('button',{name:'创建任务',exact:true}).click();
  await f.page.getByRole('button',{name:'开始执行',exact:true}).waitFor();
  await f.page.getByLabel('智能任务目标').fill('保留第二项任务草稿');
  const settings=f.page.getByLabel('智能文字任务').locator('.agent-advanced > summary').first();
  await f.page.getByLabel('选择处理方式').getByRole('button',{name:/^Codex/}).click();await settings.click();
  await f.page.getByRole('button',{name:'GPT 计划',exact:true}).click();await f.page.getByLabel('GPT 计划与宿主执行').waitFor();expect(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await f.page.getByRole('button',{name:'代码任务',exact:true}).click();await f.page.getByRole('button',{name:'文字任务',exact:true}).click();
  expect(await f.page.getByLabel('智能任务目标').inputValue()).toBe('保留第二项任务草稿');
  expect(await settings.innerText()).toContain('Codex 参与');
  await f.page.getByLabel('智能任务记录').getByRole('button').click();
  expect(await f.page.getByLabel('智能任务目标').isVisible()).toBe(true);
  await settings.focus();await f.page.keyboard.press('Enter');
  expect(await f.page.getByLabel('智能任务目标').inputValue()).toBe('保留第二项任务草稿');
  expect(await f.page.getByLabel('选择处理方式').getByRole('button',{name:/^Codex/}).getAttribute('aria-pressed')).toBe('true');
  expect(f.posts).toHaveLength(1);
 }finally{await f.context.close();}
});
