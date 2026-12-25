import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const caps={version:1,enabled:true,text:true,code:false,profiles:[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}};
it.each([false,true])('reads the selected result before slow capabilities, and retains it when capability lookup fails (%s)',async fail=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
 const id='d'.repeat(32),reads:string[]=[],posts:string[]=[];let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/orchestration/**',async route=>{
  const path=new URL(route.request().url()).pathname;reads.push(path);if(route.request().method()!=='GET')posts.push(path);
  if(path.endsWith('/capabilities')){await gate;return route.fulfill({status:fail?503:200,json:fail?{error:'能力查询暂不可用'}:caps});}
  if(path.endsWith('/tasks/'+id))return route.fulfill({json:{id,title:'独立读取正文',kind:'text',state:'review',stage:'等待验收',createdAt:1,updatedAt:2,maxCycles:3,pending:0,executions:[],events:[],messages:[],result:'无需等待能力与列表的完整交付内容',canContinue:true,canAccept:false,canStop:true,cancelPending:false,usage:{observedTokens:100,complete:true,wallMs:1000}}});
  if(path.endsWith('/overview'))return route.fulfill({json:{version:1,tasks:[],observedAt:1,available:{superagent:true},warnings:[]}});
  return route.fulfill({status:404,json:{error:'unavailable'}});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html?agentTaskKind=super&agentTaskId='+id);
  await page.getByText('无需等待能力与列表的完整交付内容',{exact:true}).waitFor();
  expect(reads).not.toContain('/api/orchestration/overview');expect(reads).not.toContain('/api/orchestration/superagent/tasks');
  expect(await page.locator('.super-stop button').isDisabled()).toBe(true);
  release();
  if(fail)await page.getByText('主机能力暂不可读取，已有结果仍可查看。',{exact:false}).waitFor();
  else await expect.poll(()=>page.locator('.super-stop button').isEnabled()).toBe(true);
  expect(await page.getByText('无需等待能力与列表的完整交付内容',{exact:true}).isVisible()).toBe(true);
  await page.getByRole('button',{name:'返回任务列表',exact:true}).click();await page.getByRole('button',{name:'新任务',exact:true}).waitFor();
  expect(reads.filter(p=>p.endsWith('/overview'))).toHaveLength(1);expect(posts).toEqual([]);
 }finally{release();await page.close();}
},30000);
it('loads only the requested workspace and preserves its unsent draft when visiting another surface',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(10000);
 const requests:string[]=[],errors:string[]=[];page.on('request',r=>requests.push(new URL(r.url()).pathname));page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/mobile/access')return route.fulfill({json:{mode:'public',paired:true,enabled:true}});
  if(path==='/api/bootstrap')return route.fulfill({json:{csrfToken:'fixture',settings:{model:'fixture',baseUrl:'',credentialConfigured:false,runtime:'fixture'},system:{hostname:'Fixture',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:''},adapters:[],messages:[],tasks:[]}});
  if(path==='/api/agent-tasks/capabilities')return route.fulfill({json:{...caps,available:true,local:false,listProjection:'summary-v1',leadModes:['auto'],codeLead:'codex'}});
  if(path==='/api/agent-tasks')return route.fulfill({json:{version:1,projection:'summary-v1',tasks:[],warnings:[]}});
  if(path.endsWith('/overview'))return route.fulfill({json:{version:1,tasks:[],observedAt:1,available:{superagent:true},warnings:[]}});
  if(path.endsWith('/superagent/capabilities'))return route.fulfill({json:caps});
  if(path==='/api/host/capabilities')return route.fulfill({json:{observedAt:'',checking:false,archivedConnections:0,features:[]}});
  if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[],sessions:[],observedAt:'',sync:{available:true,note:''}}});
  return route.fulfill({json:{csrfToken:'fixture',computers:[],devices:[]}});
 });
 try{
  // A paired phone opens collaboration without first-run Mac setup.
  await page.goto(base+'/tests/fixtures/workflow-console.html?view=app&home=1&multiAgent=1');
  await page.getByRole('button',{name:'新任务',exact:true}).click();await page.getByLabel('任务目标').fill('切换页面后保留这份未发送的草稿');
  expect(requests).not.toContain('/api/host/capabilities');
  expect(requests.filter(p=>/\/(?:ApplicationWorkspace|ButlerWorkspace|PaintWorkspace|ToolWindowContents|CodeProductWorkspace|OrchestrationWorkspace)\.tsx$/.test(p))).toEqual([]);
  expect(requests.filter(p=>/^\/api\/apps\/(?:codex|zcode)\/sessions/.test(p))).toEqual([]);
  const workbench=page.getByRole('main',{name:'Multi Agent 工作台'});
  await workbench.getByRole('button',{name:'切换到云舱',exact:true}).click();
  const host=page.locator('.workspace-host:not([hidden])');
  await host.getByRole('button',{name:'打开导航和会话列表',exact:true}).click();
  await host.locator('.sidebar.open').getByRole('button',{name:'切换到 Multi Agent',exact:true}).click();
  expect(await page.getByLabel('任务目标').inputValue()).toBe('切换页面后保留这份未发送的草稿');
  expect(errors).toEqual([]);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
},30000);
it('renders a unified task result independently of a stalled capability read',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
 const id='c'.repeat(32),paths:string[]=[];let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 await page.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;paths.push(path);
  if(path.endsWith('/capabilities')){await gate;return route.fulfill({json:{version:1,available:true,local:false,profiles:[],leadModes:['auto'],codeLead:'codex'}});}
  return route.fulfill({json:{task:{id:'super:'+id,native:{kind:'super',id},kind:'text',objective:'按链接读取真实任务',leadMode:'auto',leadAgent:'codex',expertPolicy:'none',leadReason:'原执行记录',status:'accepted',revisions:1,runs:[],artifacts:[],cost:{totalKnownTokens:20,totalEstimatedUsd:null,unknown:true,budget:{kind:'none',providerHardLimit:false}},result:'正文已显示，无需等待能力检查',digest:'a'.repeat(64),updatedAt:1,actions:[],historical:true},contract:null,evidence:{files:[],tests:[],treeHash:null,verified:false,truncated:false}}});
 });
 try{
  await page.goto(base+'/tests/fixtures/unified-agent.html?agentTaskKind=super&agentTaskId='+id);
  await page.getByText('正文已显示，无需等待能力检查',{exact:true}).waitFor();
  expect(paths).not.toContain('/api/agent-tasks');expect(paths).not.toContain('/api/orchestration/overview');
  release();expect(await page.getByLabel('任务结果',{exact:true}).isVisible()).toBe(true);
 }finally{release();await page.close();}
},30000);
