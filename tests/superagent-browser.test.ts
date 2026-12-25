import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Route} from 'playwright-core';
import type {SuperWork} from '../src/shared/superagent';
import {superTaskSummary} from '../src/shared/agent-task-center';

let server:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
const answer=(r:Route,body:unknown)=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});

it('keeps one acceptance entry beside the result and immediately synchronizes its decision on mobile',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
 const id='7'.repeat(32),digest='8'.repeat(64),gate='请先打开“逐项验收”，核对并接受本版本的全部检查项。';
 let accepted=false,reads=0,legacyAccepts=0;
 const task=()=>({id,title:'核对手机真实结果：'+ '需要保留的完整任务目标。'.repeat(12),kind:'text',state:accepted?'accepted':'review',stage:accepted?'结果已验收':'等待你的验收',createdAt:1,updatedAt:2,maxCycles:2,pending:0,executions:[{key:'one',cycle:1,state:'review',digest}],events:[],messages:[],result:'可核对的交付文本',canContinue:!accepted,canAccept:!accepted,canStop:!accepted,cancelPending:false,usage:{observedTokens:100,complete:true,wallMs:1000}});
 const check={id:'result',title:'交付非空结果',method:'检查真实文本',expected:'包含交付文本',requiredEvidence:['text']};
 const result={id:'result',status:'pass',observation:'已确认交付文本非空',surface:'mobile',evidence:[],missing:[]};
 const view=()=>({version:1,target:{kind:'super',id},revision:accepted?2:1,checks:[check],rounds:[{id:'round',at:1,sourceVersion:digest,provenance:{entry:'task',environment:'mobile',capturedAt:'2026-11-02'},cases:[result]}],reviews:[],automatic:{version:1},source:{title:'核对手机真实结果',version:digest,canReview:true,canRepair:false},items:[{check,result,roundId:'round',review:null,state:accepted?'accepted':'pass'}],accepted:accepted?1:0,complete:accepted,feedback:'',...(accepted?{delivery:'accepted'}:{})});
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(path.endsWith('/overview'))return answer(r,{version:1,tasks:[superTaskSummary(task() as any)],observedAt:Date.now(),available:{superagent:true},warnings:[]});
  if(path.endsWith('/capabilities'))return answer(r,{version:1,enabled:true,text:true,code:false,profiles:[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}});
  if(path.endsWith('/superagent/tasks/'+id)){reads++;return answer(r,task());}
  if(path.endsWith('/actions')){legacyAccepts++;return r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({code:'ACCEPTANCE_CHECKS_PENDING',error:gate})});}
  if(path.endsWith('/reviews')){accepted=true;return answer(r,view());}
  if(path.endsWith('/acceptance/super/'+id))return answer(r,view());
  return r.fulfill({status:404,body:'{}'});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html?agentTaskKind=super&agentTaskId='+id);
  await page.getByText('可核对的交付文本',{exact:true}).waitFor();
  expect((await page.locator('.agent-detail-result').boundingBox())!.y).toBeLessThan(360);
  const originalTitle=await page.locator('.super-task-heading h2').textContent();expect(originalTitle).toContain('需要保留的完整任务目标。'.repeat(12));
  expect(await page.getByRole('button',{name:'验收本轮结果',exact:true}).count()).toBe(0);
  expect(await page.getByText('用量与预算',{exact:true}).isVisible()).toBe(false);
  await page.locator('.acceptance-panel > summary').click();await page.getByRole('button',{name:'接受此项',exact:true}).click();
  await expect.poll(()=>page.getByText('结果已验收',{exact:true}).count(),{timeout:3000}).toBe(1);
  expect(await page.getByText(gate,{exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'验收本轮结果',exact:true}).count()).toBe(0);
  expect(reads).toBeGreaterThan(1);expect(reads).toBeLessThan(5);expect(legacyAccepts).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
});

it('selects an explicit memory source, shows role evidence and reports invalidated originals without changing routing',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(8000);
 const id='f'.repeat(32),sourceId='11111111-1111-4111-8111-111111111111';let preview:any,task:any,invalid=false;
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(path.endsWith('/overview'))return answer(r,{version:1,tasks:task?[superTaskSummary(task)]:[],available:{superagent:true},warnings:[]});
  if(path.endsWith('/capabilities'))return answer(r,{version:1,enabled:true,text:true,code:false,profiles:[],sourcedMemory:true,limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}});
  if(path.endsWith('/memory/sources'))return answer(r,{sources:[{id:sourceId,title:'接口修复资料'}]});
  if(path.endsWith('/memory'))return invalid?r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'SUPER_MEMORY_SOURCE_INVALIDATED'})}):answer(r,{text:'更正[端口]：本次使用 57691。',nextOffset:null,status:'active'});
  if(path.endsWith('/preview')){preview=r.request().postDataJSON();return answer(r,{id:'preview',hash:'a'.repeat(64),seed:preview,contract:{},similar:[],memorySource:{id:sourceId,title:'接口修复资料'}});}
  if(r.request().method()==='POST')task={id,title:'确认端口',kind:'text',state:'review',stage:'等待验收',createdAt:1,updatedAt:2,maxCycles:3,pending:0,executions:[],events:[],messages:[],result:'57691',canContinue:false,canAccept:false,canStop:false,cancelPending:false,usage:{observedTokens:100,complete:true,wallMs:1000},memory:[{key:'one',role:'execute',sourceTitle:'接口修复资料',selected:1,omitted:2,sourceComplete:true,contextBytes:300,buildMs:1,snapshot:'s',routing:{mode:'observe',actual:'direct',suggestion:'direct',reason:'建议直接执行，未改变选择。'},sources:[{ref:'a'.repeat(16),layer:'constraints',by:'user',text:'使用 57691'}]}]};
  return answer(r,path.endsWith('/tasks')&&r.request().method()==='GET'?{tasks:task?[task]:[]}:task);
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
  await page.getByLabel('持续任务目标').fill('确认端口');await page.getByText('更多设置',{exact:true}).click();await page.getByText('记住要求与参考资料',{exact:true}).click();
  await page.getByLabel('任务参考会话').selectOption(sourceId);await page.getByRole('button',{name:'预览任务范围'}).click();
  await page.getByRole('button',{name:'确认范围并开始'}).click();
  expect(preview.memoryMode).toBe('sourced-v1');expect(preview.memorySessionId).toBe(sourceId);expect(preview.collaborationMode).toBe('direct');
  await page.getByText('任务详情与记录',{exact:true}).click();await page.getByText('任务依据 · 按角色读取（1 条）',{exact:true}).click();await page.getByText('完成任务 · 接口修复资料 · 1 条',{exact:true}).click();
  await page.getByRole('button',{name:'查看原文'}).click();await page.getByLabel('记忆原文').waitFor();
  expect(await page.getByLabel('记忆原文').textContent()).toContain('57691');
  invalid=true;await page.getByRole('button',{name:'查看原文'}).click();await page.getByText('这条原文已修改或不可用，旧引用失效。下一协作步骤会重新读取来源。',{exact:true}).waitFor();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await page.close();}
});

it('previews scope, starts without choosing sessions, queues a followup, reviews evidence and stops on mobile',async()=>{
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();page.setDefaultTimeout(8000);
  const posts:any[]=[],id='a'.repeat(32),digest='b'.repeat(64),nativeId='22222222-2222-4222-8222-222222222222';
  let task:SuperWork|null=null;
  await page.route('**/api/orchestration/**',async r=>{
    const path=new URL(r.request().url()).pathname;
    if(path.endsWith('/overview'))return answer(r,{version:1,tasks:task?[superTaskSummary(task)]:[],observedAt:Date.now(),available:{text:true,code:true,plan:false,superagent:true},warnings:[]});
    if(r.request().method()==='GET'&&path.endsWith('/tasks/'+id))return answer(r,task);
    if(r.request().method()==='GET')return answer(r,path.endsWith('/capabilities')?{version:1,enabled:true,text:true,code:true,profiles:[{id:'project',label:'已登记项目',workerProvider:'deepseek-code'}],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}:{tasks:task?[task]:[],health:{error:null}});
    const body=r.request().postDataJSON();posts.push(body);
    if(path.endsWith('/preview'))return answer(r,{id:nativeId,hash:digest,seed:body,contract:{label:'已登记项目',contract:{main:{writeFiles:['a.ts']},workers:{fix:{writeFiles:['b.ts']}}}},similar:[]});
    if(path.endsWith('/tasks'))task={id,title:'修复两个文件',kind:'code',state:'working',stage:'DSH 正在协调执行',createdAt:1,updatedAt:1,maxCycles:3,pending:0,executions:[{key:'one',ticketId:id,cycle:1,kind:'code',nativeId,state:'active',inputIds:[],objective:'修复两个文件',createdAt:1,finishedAt:null,result:null,digest:null,error:null,observedTokens:null,usageComplete:false}],events:[],messages:[],result:null,canContinue:true,canAccept:false,canStop:true,cancelPending:false,usage:{observedTokens:0,complete:false,wallMs:1500}};
    else if(body.action==='message')task={...task!,state:'review',stage:'结果已就绪，等你验收',canAccept:true,result:'两个文件的接口已修复，测试通过。',executions:[{...task!.executions[0],state:'review',result:'两个文件的接口已修复，测试通过。',digest}],messages:[{id:'input',text:body.text,at:2,contextOnly:false}]};
    else if(body.action==='stop')task={...task!,state:'stopped',stage:'已停止，记录保留',canStop:false,canContinue:false,canAccept:false};
    return answer(r,task);
  });
  try{
    await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
    await page.getByLabel('持续任务目标').fill('修复两个文件');await page.getByLabel('持续任务范围').selectOption('code');await page.getByLabel('持续任务项目').selectOption('project');
    await page.getByRole('button',{name:'预览任务范围'}).click();await expect.poll(()=>page.getByLabel('持续任务范围预览').textContent()).toContain('a.ts、b.ts');
    await page.getByRole('button',{name:'确认范围并开始'}).click();await expect.poll(()=>page.getByText('DSH 正在协调执行',{exact:true}).isVisible()).toBe(true);
    expect(await page.getByRole('button',{name:'验收本轮结果'}).count()).toBe(0);
    await page.getByText('补充要求',{exact:true}).click();await page.getByLabel('持续任务补充').fill('保留现有接口');await page.getByRole('button',{name:'发送补充并继续'}).click();
    await expect.poll(()=>page.getByRole('button',{name:'验收本轮结果'}).isVisible()).toBe(true);
    await page.getByText('任务详情与记录',{exact:true}).click();await page.getByText('各轮执行记录（1）',{exact:true}).click();
    expect(await page.getByRole('button',{name:'查看进度、修改与验收证据'}).isVisible()).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.getByRole('button',{name:'停止任务',exact:true}).click();await expect.poll(()=>page.getByText('已停止，记录保留',{exact:true}).isVisible()).toBe(true);
    expect(posts.map(p=>p.action??(p.previewId?'create':'preview'))).toEqual(['preview','create','message','stop']);
  }finally{await context.close();}
});

it('exposes all five modes with scoped inputs, frozen checks and readable mobile progress',async()=>{
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();page.setDefaultTimeout(8000);
  const posts:any[]=[],id='c'.repeat(32),digest='d'.repeat(64);let task:any=null;
  await page.route('**/api/orchestration/**',async r=>{
    const path=new URL(r.request().url()).pathname;
    if(path.endsWith('/overview'))return answer(r,{version:1,tasks:task?[superTaskSummary(task)]:[],observedAt:Date.now(),available:{text:true,code:true,plan:false,superagent:true},warnings:[]});
    if(r.request().method()==='GET'&&path.endsWith('/tasks/'+id))return answer(r,task);
    if(r.request().method()==='GET')return answer(r,path.endsWith('/capabilities')?{version:1,enabled:true,text:true,code:true,profiles:[],collaborationModes:['direct','consult','review','parallel','handoff'],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}:{tasks:task?[task]:[],health:{error:null}});
    const body=r.request().postDataJSON();posts.push(body);
    if(path.endsWith('/preview'))return answer(r,{id:'preview',hash:digest,seed:body,contract:{scope:'provided text'},similar:[]});
    task={id,title:'核查文字结果',kind:'text',state:'review',stage:'产物验证完成，等待你的验收',createdAt:1,updatedAt:2,maxCycles:3,pending:0,executions:[{key:'one',ticketId:id,cycle:1,state:'review',digest,collaboration:{participants:[]}}],events:[],messages:[],result:'已完成的结果',canContinue:true,canAccept:true,canStop:true,cancelPending:false,usage:{observedTokens:250,complete:false,wallMs:1500,tokenBreakdown:{inputTokens:230,cachedInputTokens:180,uncachedInputTokens:50,outputTokens:20}},collaboration:{mode:'review',stage:'产物验证完成',participants:[{key:'author',label:'完成任务',kind:'text',provider:'Codex',nativeId:'native',state:'review',inputChars:500,dependsOn:[]},{key:'reviewer',label:'独立核查',kind:'text',provider:'DeepSeek',nativeId:'reviewer',state:'review',inputChars:400,dependsOn:['execute']}],checks:[{id:'result',label:'交付非空结果',status:'passed',source:'host',evidence:'宿主检查非空文本',digest},{id:'quality',label:'满足原始要求',status:'passed',source:'reviewer',evidence:'逐项核对产物；没有实际运行工具',digest}],artifactDigest:digest,validation:'passed',budget:{tokenLimit:2000000,maxRequests:48,chargedTokens:324000,heldTokens:323750,requests:3}}};
    return answer(r,task);
  });
  try{
    await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByRole('button',{name:'新任务',exact:true}).click();
    await page.getByLabel('持续任务目标').fill('核查文字结果');
    const previewButton=await page.getByRole('button',{name:'预览任务范围'}).boundingBox();expect(previewButton!.y+previewButton!.height).toBeLessThan(844);
    for(const [mode,label] of [['direct','直接执行'],['consult','局部咨询'],['review','实现与独立核查'],['parallel','并行分工'],['handoff','升级接管']]){
      await page.getByLabel('协作模式',{exact:true}).selectOption(mode);
      if(label==='局部咨询')await page.getByLabel('局部咨询问题').fill('只比较这两个措辞');
      if(label==='并行分工'){await page.getByLabel('独立分工 1').fill('分析成本');await page.getByLabel('独立分工 2').fill('分析质量');}
      await page.getByRole('button',{name:'预览任务范围'}).click();await expect.poll(()=>page.getByLabel('持续任务范围预览').textContent()).toContain(label);
      expect(await page.getByLabel('持续任务目标').isVisible()).toBe(false);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.getByRole('button',{name:'返回编辑',exact:true}).click();
      expect(await page.getByLabel('持续任务目标').inputValue()).toBe('核查文字结果');
    }
    expect(posts.map(p=>p.collaborationMode)).toEqual(['direct','consult','review','parallel','handoff']);
    expect(posts[1].consultation).toBe('只比较这两个措辞');expect(posts[3].branches).toEqual(['分析成本','分析质量']);
    await page.getByLabel('协作模式',{exact:true}).selectOption('review');await page.getByText('更多设置',{exact:true}).click();await page.getByText('验收与预算',{exact:true}).click();
    await page.getByLabel('附加自动检查').selectOption('length');await page.getByLabel('检查要求').fill('400');
    await page.getByRole('button',{name:'预览任务范围'}).click();await expect.poll(()=>posts.at(-1).criteria[0].max).toBe(400);
    await page.getByRole('button',{name:'确认范围并开始'}).click();
    await page.locator('.super-progress>summary').click();await expect.poll(()=>page.getByLabel('协作进度').textContent()).toContain('独立核查');
    await page.locator('.super-checks>summary').click();
    expect(await page.getByLabel('产物验收检查').textContent()).toContain('独立 Agent 判断');
    expect(await page.getByText(/已含 323,750 待结算预留/).isVisible()).toBe(false);
    await page.getByText('任务详情与记录',{exact:true}).click();await page.getByText('用量与预算',{exact:true}).click();
    expect(await page.getByText(/已含 323,750 待结算预留/).isVisible()).toBe(true);
    expect(await page.getByLabel('Token 分类').textContent()).toContain('非缓存输入 token50');
    expect(await page.getByLabel('Token 分类').textContent()).toContain('缓存输入 token180');
    expect(await page.getByLabel('Token 分类').textContent()).toContain('输出 token20');
    await page.getByText('提出修改',{exact:true}).click();expect(await page.getByRole('button',{name:'验收本轮结果'}).isDisabled()).toBe(true);
    await page.getByLabel('持续任务补充').fill('已核对结果及原始验收项');expect(await page.getByRole('button',{name:'验收本轮结果'}).isEnabled()).toBe(true);
    for(const width of [320,390,768,1280]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
  }finally{await context.close();}
});

it('restores parent links, keeps native evidence under its parent and never replaces a missing task with a create form',async()=>{
 const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
 const id='e'.repeat(32),nativeId='33333333-3333-4333-8333-333333333333',reads:string[]=[],posts:string[]=[];
 let missing=false;
 const task:any={id,title:'统一任务',kind:'text',state:'review',stage:'等待验收',createdAt:1,updatedAt:2,maxCycles:3,pending:0,executions:[{key:'one',kind:'text',nativeId,cycle:1,state:'review',createdAt:1,finishedAt:2,digest:'d'.repeat(64)}],events:[],messages:[],result:'汇总结果',canContinue:true,canAccept:true,canStop:true,cancelPending:false,usage:{observedTokens:20,complete:true,wallMs:1000}};
 const native:any={id:nativeId,objective:'执行步骤',mainAgent:'dsh-deepseek',route:{provider:'deepseek'},status:'completed',createdAt:1,updatedAt:2,answer:'原始执行证据',resultDigest:'d'.repeat(64),codexRunId:null,acceptance:null,events:[],leader:{status:'completed',active:false,canStart:false,canCancel:false,cancelPending:false,answer:'原始执行证据',rounds:[],events:[]}};
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(r.request().method()==='POST'){posts.push(path);return r.fulfill({status:409,body:'{}'});}
  reads.push(path);
  if(path.endsWith('/overview'))return answer(r,{version:1,tasks:[superTaskSummary(task)],ownedTasks:[{kind:'text',id:nativeId,parentId:id}],observedAt:Date.now(),available:{text:true,code:true,plan:false,superagent:true},warnings:[]});
  if(path.endsWith('/superagent/tasks/'+id))return missing?r.fulfill({status:404,contentType:'application/json',body:'{"error":"Missing task"}'}):answer(r,task);
  if(path.endsWith('/smart/tasks/'+nativeId))return answer(r,native);
  return answer(r,{version:1,enabled:true,text:true,code:true,deepseek:true,codex:true,mainAgent:'dsh-deepseek',profiles:[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html?agentTaskKind=super&agentTaskId='+id);
  await page.getByText('汇总结果',{exact:true}).waitFor();await page.reload();await page.getByText('汇总结果',{exact:true}).waitFor();
  expect(await page.getByLabel('持续任务目标').count()).toBe(0);
  await page.getByText('任务详情与记录',{exact:true}).click();await page.getByText('各轮执行记录（1）',{exact:true}).click();await page.getByRole('button',{name:'查看 Agent 进度和结果'}).click();
  await page.getByLabel('智能任务结果').waitFor();await page.getByRole('button',{name:'返回所属任务'}).waitFor();
  expect(await page.getByRole('button',{name:'验收通过',exact:true}).count()).toBe(0);
  await page.getByRole('button',{name:'返回所属任务'}).click();await page.getByText('汇总结果',{exact:true}).waitFor();
  expect(new URL(page.url()).searchParams.get('agentTaskId')).toBe(id);
  expect(reads).not.toContain('/api/orchestration/superagent/tasks');
  missing=true;await page.reload();await page.getByText('无法读取该任务，已有记录不会被替换。',{exact:true}).waitFor();
  expect(await page.getByLabel('持续任务目标').count()).toBe(0);expect(posts).toEqual([]);
 }finally{await page.close();}
});

it.each([320,1280])('opens explicit DSH development, shows native stages and confirms delivery at %i px',async width=>{
 const context=await browser.newContext({viewport:{width,height:900}}),page=await context.newPage();page.setDefaultTimeout(8000);
 const id='e'.repeat(32),digest='f'.repeat(64),nativeId='33333333-3333-4333-8333-333333333333',posts:any[]=[];let task:any=null;
 const sourceId='44444444-4444-4444-8444-444444444444';
 const modes=['dsh-development','direct','consult','review','parallel','handoff'];
 const plan={version:1,complexity:'simple',rationale:'修改一个接口即可，无需额外分工',harnessId:'codex',strategy:'direct',mainGoal:'实现接口并运行登记测试',workers:[],evaluation:[{id:'behavior',criterion:'保留原接口行为',method:'核对最终测试与修改'}]};
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(path.endsWith('/memory/sources'))return answer(r,{sources:[{id:sourceId,title:'项目已有约束'}]});
  if(path.endsWith('/overview'))return answer(r,{version:1,tasks:task?[superTaskSummary(task)]:[],observedAt:Date.now(),available:{text:true,code:true,plan:false,superagent:true},warnings:[]});
  if(r.request().method()==='GET'&&path.endsWith('/tasks/'+id))return answer(r,task);
  if(r.request().method()==='GET')return answer(r,path.endsWith('/capabilities')?{version:1,enabled:true,text:true,code:true,sourcedMemory:true,profiles:[{id:'local',label:'Mac Butler 本地项目',workerProvider:'codex',project:true}],collaborationModes:modes,limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}:{tasks:task?[task]:[],health:{error:null}});
  const body=r.request().postDataJSON();posts.push(body);
  if(path.endsWith('/preview'))return answer(r,{id:'preview',hash:digest,seed:body,contract:{label:'Mac Butler 本地项目',developmentMode:'dsh-plan-v1',contract:{main:{writeFiles:['main.ts']},workers:{}}},similar:[]});
  if(path.endsWith('/tasks'))task={id,title:'修复接口',kind:'code',state:'working',stage:'处理中',createdAt:1,updatedAt:1,maxCycles:3,pending:0,executions:[{key:'one',ticketId:id,cycle:1,kind:'code',nativeId,state:'active',inputIds:[],objective:'修复接口',createdAt:1,finishedAt:null,result:null,digest:null,error:null,observedTokens:null,usageComplete:false,collaboration:{participants:[]}}],events:[],messages:[],result:null,canContinue:true,canAccept:false,canStop:true,cancelPending:false,usage:{observedTokens:0,complete:false,wallMs:100},collaboration:{mode:'dsh-development',stage:'处理中',participants:[{key:'one',label:'DeepSeek 规划 · Codex 执行 · DeepSeek 验收',kind:'code',provider:'DSH + Codex',nativeId,state:'active',inputChars:50,dependsOn:[]}],checks:[],artifactDigest:null,validation:'pending',budget:{tokenLimit:2000000,maxRequests:48,chargedTokens:648000,heldTokens:648000,requests:14},development:{status:'planning',message:null,reviewedDigest:null}}};
  else if(body.action==='accept')task={...task,state:'accepted',stage:'已确认交付',canAccept:false,canContinue:false,canStop:false};
  return answer(r,task);
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByText('更多任务入口',{exact:true}).click();await page.getByRole('button',{name:'修改项目',exact:true}).click();
  const dsh=page.getByLabel('协作模式',{exact:true});await expect.poll(()=>dsh.inputValue()).toBe('dsh-development');
  expect(await page.getByLabel('持续任务项目').inputValue()).toBe('local');
  await dsh.selectOption('direct');await page.getByRole('button',{name:'刷新',exact:true}).click();expect(await dsh.inputValue()).toBe('direct');await dsh.selectOption('dsh-development');
  await page.getByText('更多设置',{exact:true}).click();await page.getByText('记住要求与参考资料',{exact:true}).click();await page.getByLabel('任务参考会话').selectOption(sourceId);
  await page.getByLabel('持续任务目标').fill('修复接口');await page.getByRole('button',{name:'预览任务范围'}).click();
  await expect.poll(()=>page.getByLabel('持续任务范围预览').innerText()).toContain('DeepSeek 开发');expect(posts).toHaveLength(1);expect(posts[0].collaborationMode).toBe('dsh-development');expect(posts[0].memoryMode).toBe('sourced-v1');expect(posts[0].memorySessionId).toBe(sourceId);
  await page.getByRole('button',{name:'确认范围并开始'}).click();const flow=page.getByLabel('DeepSeek 开发流程');
  await expect.poll(()=>flow.innerText()).toContain('DeepSeek 正在规划');expect(await page.getByRole('button',{name:'确认交付',exact:true}).count()).toBe(0);
  task.collaboration.development={...task.collaboration.development,status:'expert',developmentPlan:plan};await page.getByRole('button',{name:'刷新',exact:true}).click();
  await expect.poll(()=>flow.innerText()).toContain('Codex 正在执行与集成');expect(await page.getByLabel('DeepSeek 开发计划').innerText()).toContain('保留原接口行为');
  task.collaboration.development.status='reviewing';await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>flow.innerText()).toContain('DeepSeek 正在统一验收');
  task={...task,state:'review',canAccept:true,stage:'等待确认交付',result:'修复完成'};task.executions[0].digest=digest;
  task.collaboration={...task.collaboration,artifactDigest:digest,validation:'passed',development:{...task.collaboration.development,status:'completed',reviewedDigest:digest,developmentReview:{expertDigest:digest,checks:[{id:'behavior',status:'passed',explanation:'登记测试通过，接口保留',evidenceRefs:['final:'+digest]}]}}};
  await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByText('提出修改',{exact:true}).click();await expect.poll(()=>page.getByRole('button',{name:'确认交付',exact:true}).isVisible()).toBe(true);await page.locator('.super-progress>summary').click();
  expect(await page.getByLabel('DeepSeek 开发计划').innerText()).toContain('登记测试通过，接口保留');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  task.collaboration.artifactDigest='changed';task.canAccept=false;await page.getByRole('button',{name:'刷新',exact:true}).click();await expect.poll(()=>flow.innerText()).toContain('验收回执与当前产物不一致');
  expect(await page.getByLabel('DeepSeek 开发计划').innerText()).not.toContain('登记测试通过，接口保留');expect(await page.getByRole('button',{name:'确认交付',exact:true}).count()).toBe(0);
  task.collaboration.artifactDigest=digest;task.canAccept=true;await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByLabel('持续任务补充').fill('已核对修改与测试');await page.getByRole('button',{name:'确认交付',exact:true}).click();
  await expect.poll(()=>page.getByText('已确认交付',{exact:true}).isVisible()).toBe(true);expect(posts.map(p=>p.action??(p.previewId?'create':'preview'))).toEqual(['preview','create','accept']);
 }finally{await context.close();}
});

it('does not offer an executable DSH development mode on a host without its capability',async()=>{
 const context=await browser.newContext(),page=await context.newPage();const posts:any[]=[];
 await page.route('**/api/orchestration/**',async r=>{
  const path=new URL(r.request().url()).pathname;
  if(path.endsWith('/overview'))return answer(r,{version:1,tasks:[],observedAt:Date.now(),available:{text:true,code:true,plan:false,superagent:true},warnings:[]});
  if(r.request().method()==='GET')return answer(r,path.endsWith('/capabilities')?{version:1,enabled:true,text:true,code:true,profiles:[{id:'old',label:'原项目',project:true}],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}:{tasks:[],health:{error:null}});
  const body=r.request().postDataJSON();posts.push(body);return answer(r,{id:'preview',hash:'hash',seed:body,contract:{},similar:[]});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByText('更多任务入口',{exact:true}).click();await page.getByRole('button',{name:'修改项目',exact:true}).click();
  await expect.poll(()=>page.getByLabel('协作模式',{exact:true}).inputValue()).toBe('direct');
  expect(await page.locator('option[value="dsh-development"]').getAttribute('disabled')).toBe('');
  await page.getByLabel('持续任务目标').fill('明确使用原有模式');await page.getByRole('button',{name:'预览任务范围'}).click();await expect.poll(()=>posts.length).toBe(1);expect(posts[0].collaborationMode).toBe('direct');
 }finally{await context.close();}
});
