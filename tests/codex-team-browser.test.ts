import {afterAll,beforeAll,expect,it} from 'vitest';
import type {Browser} from 'playwright-core';
import type {ViteDevServer} from 'vite';
import {startAgentCenterBrowser} from './fixtures/agent-center-browser-server';
let browser:Browser,server:ViteDevServer,base:string;
beforeAll(async()=>{({server,browser,base}=await startAgentCenterBrowser());},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
it('starts a team from one requirement even while DSH is unavailable, restores it and promotes only on request',async()=>{
 const context=await browser.newContext({viewport:{width:390,height:844}});
 const page=await context.newPage(),posts:string[]=[];let id='',completed=false,denyList=true;
 const call={id:'call',sessionId:null,state:'done',output:'',error:''};
 const run=()=>({id,goal:'整理这些需求',phase:completed?'completed':'attention',projectId:null,revision:null,lead:call,final:call,created:1,result:completed?'整合交付内容':'',error:'',workers:[{id:'t1',tier:'simple',provider:completed?'codex':'dsh',goal:'列出要点',acceptance:'覆盖输入',dependsOn:[],files:[],call:{...call,state:completed?'done':'waiting'}}]});
 await context.route('**/api/orchestration/overview',r=>r.fulfill({json:{version:1,tasks:[],available:{text:false,superagent:false,code:false,plan:false},warnings:[],observedAt:1}}));
 await context.route('**/api/codex-teams**',r=>{
  const path=new URL(r.request().url()).pathname;
  if(denyList&&path==='/api/codex-teams'&&r.request().method()==='GET')return r.fulfill({status:403,json:{code:'PUBLIC_ROUTE_DENIED',error:'此操作仅限在 Mac 上使用。'}});
  if(r.request().method()==='POST'){const body=r.request().postDataJSON();posts.push(body.action??'create');if(body.action)completed=true;else id=body.requestId;}
  return r.fulfill({json:path==='/api/codex-teams'&&r.request().method()==='GET'?{projects:[],runs:[],dshReady:false}:run()});
 });
 try{
  await page.goto(base+'/tests/fixtures/agent-task-center.html');await page.getByRole('button',{name:'Codex 分层协作',exact:true}).click();
  await page.getByLabel('需求',{exact:true}).fill('整理这些需求');
  const submit=page.getByRole('button',{name:'交给主 Codex'});
  await page.getByRole('button',{name:'重新读取'}).waitFor();expect(await submit.isDisabled()).toBe(true);
  denyList=false;await page.getByRole('button',{name:'重新读取'}).click();
  await expect.poll(()=>submit.isEnabled()).toBe(true);
  expect(await page.getByPlaceholder('描述你希望最终拿到的成果').inputValue()).toBe('整理这些需求');
  expect(await page.getByRole('button',{name:'重新读取'}).count()).toBe(0);
  await submit.click();
  await page.getByRole('button',{name:'此步交给 Codex'}).waitFor();await page.reload();await page.getByRole('button',{name:'此步交给 Codex'}).click();
  await page.getByText('整合交付内容',{exact:true}).waitFor();expect(posts).toEqual(['create','promote']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }finally{await context.close();}
},30000);
