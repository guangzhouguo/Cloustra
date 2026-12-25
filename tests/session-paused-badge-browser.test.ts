import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser,type Page} from 'playwright-core';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../src/shared/agent-workspace';
import {offlineSession} from '../src/client/cloud-session';

const projectId='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333';
const title='Paused fixture',updatedAt='2026-11-05T00:00:00Z';
let server:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});await server.listen();
 origin='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});

async function fixture(page:Page){
 page.setDefaultTimeout(10000);
 const base=offlineSession({id:native,title});
 const session:AppWorkspaceSession={id,projectId,title,cwd:'/fixture',nativeThreadId:native,agent:'codex',collaboration:'execute_reply',archived:false,updatedAt,
  summary:{...base.session,state:'idle',stateSource:'native',updatedAt,latestTurn:{id:'old',status:'interrupted',ordinal:1}}};
 const directory:AppWorkspaceDirectory={projects:[{id:projectId,name:'Notes',roots:['/fixture'],nativeProjectId:null}],sessions:[session],observedAt:updatedAt,sync:{available:true,note:''}};
 const bootstrap={csrfToken:'fixture-token',settings:{model:'test',baseUrl:'https://example.com',credentialConfigured:true,runtime:'fixture'},system:{hostname:'fixture',platform:'linux',architecture:'x64',uptimeSeconds:100,cpuCount:8,loadAverage:[0],totalMemory:1024,freeMemory:512,appRoot:'/fixture',observedAt:updatedAt},adapters:[],messages:[],tasks:[]};
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/workspace/directory')return route.fulfill({json:directory});
  if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'one',detail:{...base,session:session.summary,latestTurn:session.summary?.latestTurn,observedAt:updatedAt}}});
  return route.fulfill({json:path==='/api/bootstrap'?bootstrap:path==='/api/mobile/access'?{mode:'local',paired:true,enabled:true}:path.endsWith('/bridge')?{state:'ready',canSend:true,reason:''}:path.endsWith('/deliveries')?[]:{csrfToken:'fixture-token',computers:[],devices:[]}});
 });
 return session;
}

it('replaces the project pause badge on a new turn and exposes the pause on the office row',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 try{
  const session=await fixture(page);
  await page.addInitScript(({id,projectId})=>sessionStorage.setItem('butler:town-position',JSON.stringify({place:'office',desk:false,overview:false,projectId,filesSession:'',sessionId:id})),{id,projectId});
  await page.goto(origin+'/tests/fixtures/town-workspace.html');
  const office=page.locator('.office-sidebar-session').filter({hasText:title});
  await office.getByRole('img',{name:'已暂停'}).waitFor();
  expect(await office.getAttribute('aria-description')).toContain('已暂停');
  await page.goto(origin+'/tests/fixtures/app-workspace.html');
  const row=page.locator('.codex-project-threads .codex-thread-row').filter({hasText:title});
  const paused=row.getByRole('img',{name:'已暂停'}),running=row.getByRole('img',{name:'运行中'});
  await paused.waitFor();
  const shape=(el:Element)=>[getComputedStyle(el).padding,getComputedStyle(el).borderRadius,el.clientHeight];
  const before=await paused.evaluate(shape);
  expect(await running.count()).toBe(0);
  session.summary!.latestTurn={id:'next',status:'inProgress',ordinal:2};
  await page.evaluate(async threadId=>{
   const load=new Function('return import("/src/client/sync-events.ts")');
   (await load()).dispatchSyncEvent({type:'session.changed',app:'codex',threadId});
  },native);
  await running.waitFor();
  expect(await paused.count()).toBe(0);
  expect(await running.evaluate(shape)).toEqual(before);
 }finally{await page.close();}
},35000);

it.each([320,1180])('shows English pause badges in both feed themes at %i px',async width=>{
 const phone=width<600;
 const page=await browser.newPage({viewport:{width,height:780},isMobile:phone,hasTouch:phone,colorScheme:'light'});
 try{
  await fixture(page);
  await page.addInitScript(()=>localStorage.setItem('cloustra:language','en'));
  await page.goto(origin+'/?workspaceTab=chats');
  const row=page.locator('.android-list-row').filter({hasText:title});
  const badge=row.getByRole('img',{name:'Paused',exact:true});
  await badge.waitFor();
  expect(await badge.innerText()).toBe('Paused');
  expect(await row.getByRole('img',{name:'Running'}).count()).toBe(0);
  const box=(await badge.boundingBox())!,info=(await row.locator('.android-session-info').boundingBox())!;
  expect(box.x).toBeGreaterThan(info.x+info.width);
  expect(box.x+box.width).toBeLessThanOrEqual(width);
  const color=()=>badge.evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(await color()).toBe('rgb(145, 78, 0)');
  await page.emulateMedia({colorScheme:'dark'});
  await expect.poll(color).toBe('rgb(255, 208, 138)');
 }finally{await page.close();}
},30000);
