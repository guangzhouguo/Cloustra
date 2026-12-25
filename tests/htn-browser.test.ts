import {afterAll,beforeAll,expect,it} from 'vitest';
import type {ViteDevServer} from 'vite';
import {startAgentCenterBrowser} from './fixtures/agent-center-browser-server';
import type {Browser} from 'playwright-core';

let server:ViteDevServer,browser:Browser,url:string;
beforeAll(async()=>{const started=await startAgentCenterBrowser();server=started.server;browser=started.browser;url=started.base+'/tests/fixtures/agent-task-center.html';},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

it('creates and restores a plan with the host executor off, rejects a stale receipt, and prepares a scoped task when enabled',async()=>{
  const context=await browser.newContext({viewport:{width:390,height:844}});
  let enabled=false,seed:Record<string,unknown>={};
  const id='e'.repeat(32);
  const task={id,title:'形成提纲',kind:'text',state:'review',stage:'待验收',createdAt:1,updatedAt:2,maxCycles:3,pending:0,executions:[],events:[],messages:[],result:'提纲含决议和负责人字段',canAccept:false,canContinue:false,canStop:false,cancelPending:false,usage:{observedTokens:10,complete:true,wallMs:200}};
  const posted:string[]=[];
  await context.route('**/api/orchestration/**',r=>{
    if(r.request().method()==='POST')posted.push(r.request().url());
    if(r.request().url().endsWith('/preview')){
      seed=r.request().postDataJSON();return r.fulfill({json:{id:'preview-id',hash:'b'.repeat(64),seed,contract:{},similar:[]}});
    }
    if(r.request().url().endsWith('/tasks')||r.request().url().endsWith('/tasks/'+id))return r.fulfill({json:task});
    const data=r.request().url().includes('overview')?{version:1,tasks:[],observedAt:1,available:{text:enabled,code:false,plan:false,superagent:enabled},warnings:[]}:
      {version:1,enabled,text:enabled,code:false,profiles:[],limits:{}};
    return r.fulfill({json:data});
  });
  try{
    const page=await context.newPage();await page.goto(url);
    await page.getByRole('button',{name:'HTN 任务拆解'}).click();
    await page.getByLabel('任务类型',{exact:true}).selectOption('produce');
    await page.getByLabel('任务目标',{exact:true}).fill('写会议简报');
    await page.getByLabel('验收条件（每行一项）').fill('列出决议和负责人');
    await page.getByRole('button',{name:'生成拆解计划'}).click();
    await page.getByRole('heading',{name:'写会议简报'}).waitFor();
    expect(new URL(page.url()).searchParams.get('htnPlan')).toMatch(/^[\da-f-]{36}$/);
    const stale=await context.newPage();await stale.goto(page.url());
    await stale.getByLabel('结果证据').fill('另一个旧页面的回执');
    await page.getByLabel('实际结果').selectOption('failed');
    await page.getByLabel('结果证据').fill('直接制作失败，无产物');
    await page.getByRole('button',{name:'保存回执并继续'}).click();
    await expect.poll(()=>page.locator('fieldset legend').textContent()).toContain('提纲');
    await stale.getByRole('button',{name:'保存回执并继续'}).click();
    await expect.poll(()=>stale.getByRole('alert').textContent()).toContain('不匹配');
    enabled=true;await page.reload();
    await page.getByText('步骤回执（1）',{exact:true}).waitFor();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.getByRole('button',{name:'用 Super Agent 办理当前步骤'}).click();
    const objective=await page.getByLabel('持续任务目标').inputValue();
    expect(objective).toContain('将验收要求映射到成果提纲');
    expect(objective).toContain('列出决议和负责人');
    expect(posted).toEqual([]);
    await page.getByRole('button',{name:'预览任务范围'}).click();
    await page.getByRole('button',{name:'确认范围并开始'}).click();
    await page.getByText(task.result,{exact:true}).waitFor();
    await page.getByRole('button',{name:'返回 HTN 计划'}).click();
    await page.getByRole('button',{name:'填入交付结果'}).click();
    await expect.poll(()=>page.getByLabel('结果证据').inputValue()).toContain(task.result);
    await page.getByText('步骤回执（1）',{exact:true}).waitFor();
  }finally{await context.close();}
},40000);
