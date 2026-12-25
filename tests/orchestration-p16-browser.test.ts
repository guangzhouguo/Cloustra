import {afterAll,beforeAll,it,expect} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
let server:ViteDevServer,browser:Browser,url:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
async function reveal(page:any,title:string){const summary=page.getByText(title,{exact:true}).filter({hasNot:page.locator('button')}).first();if(await summary.locator('..').getAttribute('open')===null)await summary.click();}
afterAll(async()=>{await browser?.close();await server?.close();});
it('previews the exact contract, preserves an unknown operation identity across reload, and displays escaped diff',async()=>{
 const page=await browser.newPage(),posts:{path:string;body:any}[]=[];let lose=true;
 const id='11111111-1111-4111-8111-111111111111';const slot={goal:'Fix implementation',writeFiles:['src/a.mjs'],testFiles:['tests/a.test.mjs'],requiredOutputFields:['implementation']};
 const preview={id,profileId:'repo',label:'Enrolled repo',objective:'Fix cross-file regression',contractHash:'a'.repeat(64),contract:{baseline:'b'.repeat(40),readFiles:['src/a.mjs','tests/a.test.mjs'],testFiles:['tests/a.test.mjs'],main:slot,workers:{}},workerProvider:'codex',model:'test',workerModel:null,limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2}};
 const job={id,preview,status:'completed',active:false,initializationError:null,lastError:null,commands:[],tasks:[],stages:[],final:{verified:true,treeHash:'c'.repeat(64),digest:'d'.repeat(64),ownFiles:['src/a.mjs'],integrated:[]},diffs:[{actor:'main',state:'applied',publicationHash:null,files:[{path:'src/a.mjs',before:'old',after:'<script>window.INJECTED=1</script>'}]}],report:'Completed',ownContribution:'Implementation',acceptance:null,acceptanceHistory:[],pendingOperations:[],measurements:null};
 await page.route('**/api/orchestration/code/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;if(req.method()==='GET'){const value=path.endsWith('/capabilities')?{enabled:true,profiles:[{id:'repo',label:'Enrolled repo',baseline:'b'.repeat(40),workerProvider:'codex'}]}:path.endsWith('/jobs')?{jobs:posts.some(p=>p.path.endsWith('/jobs'))?[{id,label:preview.label,objective:preview.objective,status:'completed'}]:[]}:job;await route.fulfill({json:value});return;}const body=req.postDataJSON();posts.push({path,body});if(path.endsWith('/previews'))await route.fulfill({json:preview});else if(path.endsWith('/jobs')&&lose){lose=false;await route.abort('failed');}else await route.fulfill({json:job});});
 try{await page.goto(url+'/tests/fixtures/code-product.html');await page.getByRole('button',{name:'代码任务',exact:true}).click();await page.getByLabel('代码修复目标').fill(preview.objective);await page.getByRole('button',{name:'下一步：确认范围',exact:true}).click();await expect.poll(()=>page.getByLabel('代码合同预览').count()).toBe(1);expect(posts).toHaveLength(1);
 await page.getByRole('button',{name:'确认并创建'}).click();await page.getByText('原请求已保留',{exact:false}).waitFor();const requestId=posts[1].body.requestId;await page.reload();await page.getByRole('button',{name:'代码任务',exact:true}).click();expect(posts).toHaveLength(2);await page.getByRole('button',{name:'重试同一次代码操作'}).click();await expect.poll(()=>posts.length).toBe(3);expect(posts[2].body.requestId).toBe(requestId);
 await reveal(page,'查看修改内容');await page.getByRole('region',{name:'代码变更 diff',exact:true}).getByText('src/a.mjs',{exact:true}).click();expect(await page.getByLabel('src/a.mjs 修改后').textContent()).toContain('<script>');expect(await page.evaluate(()=>('INJECTED' in window))).toBe(false);await page.getByLabel('代码操作原因').fill('Reviewed exact result');await page.getByRole('button',{name:'验收通过',exact:true}).click();await expect.poll(()=>posts.length).toBe(4);expect(posts[3].body).toMatchObject({action:'acceptance',expectedRevision:0,digest:'d'.repeat(64)});
 }finally{await page.close();}
});
it('refreshes newly host-enrolled contracts without replacing an already frozen preview or posting mutations',async()=>{
 const page=await browser.newPage();let expanded=false;let posts=0;
 const slot={goal:'Frozen goal',writeFiles:['src/a.mjs'],testFiles:['tests/a.test.mjs'],requiredOutputFields:['implementation']};
 const first={id:'first',label:'First host contract',baseline:'a'.repeat(40),workerProvider:'codex'};
 const preview={id:'11111111-1111-4111-8111-111111111111',profileId:'first',label:first.label,objective:'Keep frozen preview',contractHash:'c'.repeat(64),contract:{baseline:first.baseline,readFiles:['src/a.mjs','tests/a.test.mjs'],testFiles:['tests/a.test.mjs'],main:slot,workers:{}},workerProvider:'codex',model:'test',workerModel:null,limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2}};
 await page.route('**/api/orchestration/code/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;if(req.method()==='POST'){posts++;await route.fulfill({json:preview});return;}await route.fulfill({json:path.endsWith('/capabilities')?{enabled:true,profiles:expanded?[first,{...first,id:'second',label:'Second host contract'}]:[first]}:{jobs:[]}});});
 try{await page.goto(url+'/tests/fixtures/code-product.html');await page.getByRole('button',{name:'代码任务',exact:true}).click();await page.getByLabel('代码修复目标').fill(preview.objective);await page.getByRole('button',{name:'下一步：确认范围',exact:true}).click();await reveal(page,'完整合同与预算');await page.getByLabel('代码合同预览').waitFor();expanded=true;await reveal(page,'高级设置');await page.getByRole('button',{name:'刷新宿主合同',exact:true}).click();await expect.poll(()=>page.getByLabel('登记的仓库与合同').locator('option').count()).toBe(2);expect(await page.getByLabel('登记的仓库与合同').inputValue()).toBe('first');expect(await page.getByLabel('代码合同预览').textContent()).toContain(preview.contractHash);expect(posts).toBe(1);}finally{await page.close();}
});
it('shows bounded repair rounds and escaped unknown-test feedback without replaying requests',async()=>{
 const page=await browser.newPage();let posts=0;const id='22222222-2222-4222-8222-222222222222';
 const slot={goal:'Fix scoped module',writeFiles:['src/a.mjs'],testFiles:['tests/a.test.mjs'],requiredOutputFields:['implementation']};
 const preview={id,profileId:'repair',label:'Repair contract',objective:'Repair with host feedback',contractHash:'a'.repeat(64),contract:{repair:{maxRounds:3},baseline:'b'.repeat(40),readFiles:['src/a.mjs'],testFiles:slot.testFiles,main:slot,workers:{fix:slot}},workerProvider:'deepseek-code',model:'test',workerModel:'deepseek-flash',limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2}};
 const job={id,preview,status:'blocked',active:false,initializationError:null,lastError:null,commands:[{id:'worker',role:'worker',status:'unknown',attempt:1,errorCode:'CODE_TEST_RESULT_UNKNOWN',retryable:false}],tasks:[],stages:[],repairRounds:[{commandId:'worker',round:2,maxRounds:3,requestState:'completed',decision:'blocked',reason:'CODE_TEST_RESULT_UNKNOWN',testReceipt:'test:unknown',feedback:{stdout:'<script>window.REPAIR_INJECTED=1</script>',stderr:'test receipt unknown',truncated:true}}],diffs:[],final:{verified:false,treeHash:'f'.repeat(64),digest:'d'.repeat(64),ownFiles:[],integrated:[]},report:null,ownContribution:null,acceptance:null,acceptanceHistory:[],pendingOperations:[],measurements:null};
 await page.route('**/api/orchestration/code/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;if(req.method()==='POST')posts++;await route.fulfill({json:path.endsWith('/capabilities')?{enabled:true,profiles:[{id:'repair',label:preview.label,baseline:'b'.repeat(40),workerProvider:'deepseek-code'}]}:path.endsWith('/jobs')?{jobs:[{id,label:preview.label,objective:preview.objective,status:job.status}]}:job});});
 try{await page.goto(url+'/tests/fixtures/code-product.html');await page.getByRole('button',{name:'代码任务',exact:true}).click();await page.getByRole('button',{name:/Repair with host feedback · 需要处理/}).click();await reveal(page,'运行详情与恢复');const region=page.getByRole('region',{name:'Worker 多轮修复',exact:true});await region.waitFor();expect(await region.textContent()).toContain('修复第 2 / 3 轮');await region.getByText('本轮测试反馈',{exact:false}).click();expect(await region.textContent()).toContain('<script>');expect(await page.evaluate(()=>('REPAIR_INJECTED' in window))).toBe(false);expect(await page.getByRole('button',{name:'开始执行',exact:true}).isDisabled()).toBe(true);expect(await page.getByRole('button',{name:'准备新的代码尝试',exact:true}).count()).toBe(0);await page.getByLabel('代码操作原因').fill('停止尚未核对的运行');expect(await page.getByRole('button',{name:'停止任务',exact:true}).isEnabled()).toBe(true);await page.getByRole('button',{name:'刷新代码记录',exact:true}).click();expect(posts).toBe(0);}finally{await page.close();}
});

it('offers a checkpoint retry for the eligible main command and sends one explicit preparation request',async()=>{
 const page=await browser.newPage();const posts:Record<string,unknown>[]=[];
 const id='11111111-1111-4111-8111-111111111222',objective='Recover published worker results';
 const slot={goal:'Integrate both exports',writeFiles:['main.mjs'],testFiles:['main.test.mjs'],requiredOutputFields:['implementation']};
 const preview={id,profileId:'fixture',label:'Fixture',objective,contractHash:'a'.repeat(64),contract:{baseline:'b'.repeat(40),readFiles:['main.mjs'],testFiles:slot.testFiles,main:slot,workers:{}},workerProvider:'codex',model:'test',limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2}};
 const job={id,preview,status:'blocked',active:false,commands:[
  {id:'main-command',role:'main',status:'failed',attempt:1,errorCode:'CODEX_THREAD_WRITER_BUSY',unresolvedFailure:true,retryable:true,canResumeIntegration:true,acknowledged:false},
  {id:'worker-command',role:'worker',status:'completed',attempt:1,retryable:false,acknowledged:true}],
  tasks:[],stages:[],diffs:[],final:null,report:null,acceptance:null,acceptanceHistory:[],pendingOperations:[]};
 await page.route('**/api/orchestration/code/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(req.method()==='POST')posts.push(req.postDataJSON());
  await route.fulfill({json:path.endsWith('/capabilities')?{enabled:true,profiles:[]}:path.endsWith('/jobs')?{jobs:[{id,objective,label:preview.label,status:'blocked'}]}:job});
 });
 try{
  await page.goto(url+'/tests/fixtures/code-product.html');
  await page.getByRole('button',{name:'代码任务',exact:true}).click();
  await page.getByRole('button',{name:/Recover published worker results/}).click();
  await reveal(page,'运行详情与恢复');
  const button=page.getByRole('button',{name:'用已提交的助手结果在新会话继续集成'});
  expect(await button.isDisabled()).toBe(true);
  await page.getByLabel('代码操作原因').fill('继续验收两个已提交的结果');
  await button.click();await expect.poll(()=>posts.length).toBe(1);
  expect(posts[0]).toMatchObject({action:'retry',commandId:'main-command',fromWorkerCheckpoint:true,reason:'继续验收两个已提交的结果'});
 }finally{await page.close();}
});
