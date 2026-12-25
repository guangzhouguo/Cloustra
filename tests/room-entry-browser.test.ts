import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {mkdirSync} from 'node:fs';
import {emptyTownLayout} from '../src/shared/town-layout';
let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{mkdirSync('.local/room-entry-check',{recursive:true});vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});
it.each([390,1440])('places a working GPT import inside the room session list and aligns its header at %s px',async width=>{
 const page=await browser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(7000);
 const p='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
 const project={id:p,name:'super agent',roots:['/fixture'],nativeProjectId:null};
 const session={id,projectId:p,title:'主会话',nativeThreadId:null,cwd:'/fixture',agent:'deepseek',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null};
 const layout={...emptyTownLayout(),assignments:{[p]:'research'}};let reads=0;const errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/**',route=>{const path=new URL(route.request().url()).pathname;
  let data:any={};
  if(path==='/api/mobile/access')return route.fulfill({json:{mode:'local',paired:true,enabled:true}});
  if(path==='/api/bootstrap')return route.fulfill({json:{csrfToken:'fixture',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'Fixture',platform:'darwin',architecture:'arm64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:'now'},adapters:[],messages:[],tasks:[]}});
  if(path.endsWith('/directory'))data={projects:[project],sessions:[session],capabilities:{roomCoordinator:true,selectiveImport:true,townImport:true},sync:{available:true,note:''},observedAt:'now'};
  else if(path.endsWith('/town-layout'))data={revision:0,layout};
  else if(path.endsWith('/town-room-layout'))data={revision:0,layout:{},anchors:{}};
  else if(path.endsWith('/imports')){reads++;data={items:[{kind:'project',id:'codex:old',name:'旧项目',roots:['/old'],imported:false},{kind:'session',id:'33333333-3333-4333-8333-333333333333',projectKey:'codex:old',title:'旧讨论',cwd:'/old',archived:false,imported:false}],total:2,nextCursor:null,partial:false,note:''};}
  else if(path.endsWith('/coordination'))data={room:{mainSessionId:id,projectId:p,revision:1,status:'idle',error:'',brief:'',updatedAt:'now'},detail:{workspace:{sessionId:id,projectId:p,source:'live'},session:{id,provider:'deepseek',title:'主会话',cwd:'/fixture',model:'test',state:'idle',capabilities:{read:true,send:true,interrupt:false}},items:[],coverage:'complete',totalItems:0,historyPage:{before:null,hasMore:false},usage:{contextWindow:null,contextUsed:null,lastInputTokens:0,lastOutputTokens:0,cumulativeTokens:null,observedAt:'now',source:'deepseek',note:''}},configured:true,tasks:[]};
  return route.fulfill({json:data});
 });
 try{
  await page.goto(origin+'/tests/fixtures/town-workspace.html');await page.getByRole('button',{name:'进入 科研研究所',exact:true}).click();await page.getByRole('button',{name:'进入房间 super agent',exact:true}).click();
  const frame=page.getByRole('region',{name:'房间主会话',exact:true});await frame.getByRole('heading',{name:'主会话',exact:true}).waitFor();
  const menu=page.getByRole('button',{name:'房间会话列表',exact:true});
  const menuBox=await menu.boundingBox(),titleBox=await frame.getByRole('heading',{name:'主会话',exact:true}).boundingBox();
  expect(Math.abs(menuBox!.y+menuBox!.height/2-titleBox!.y-titleBox!.height/2)).toBeLessThanOrEqual(2);
  expect(await page.locator('.town-building-content > .workspace-import').count()).toBe(0);
  await page.screenshot({path:`.local/room-entry-check/header-${width}.png`});
  if(width<=760)await menu.click();
  const list=width<=760?page.getByRole('dialog',{name:'房间目录',exact:true}):page.locator('.office-session-sidebar');
  await list.getByRole('button',{name:'导入已有会话',exact:true}).click();
  await list.getByRole('dialog',{name:'选择导入 Agent 项目与会话'}).getByRole('checkbox',{name:'会话 旧讨论',exact:true}).waitFor();
  await page.screenshot({path:`.local/room-entry-check/import-${width}.png`});
  expect(reads).toBe(1);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
 }catch(error){console.error({errors,frames:await Promise.all(page.frames().map(async f=>({url:f.url(),body:(await f.locator('body').innerText()).slice(0,1800)})))});throw error;}finally{await page.close();}
},25000);
