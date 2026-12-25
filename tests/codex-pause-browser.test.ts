import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';

let vite:ViteDevServer,browser:Browser,origin:string;
beforeAll(async()=>{
 vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});
 await vite.listen();origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
 browser=await chromium.launch({channel:'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close();});

it.each([[false,false,false],[true,false,false],[false,true,true],[true,false,true]])('resumes in the same slot without sending input (Server %s, retry %s, draft %s)',async(server,retry,hasDraft)=>{
 const id='44444444-4444-4444-8444-444444444444',now=new Date().toISOString();
 const catalog={connected:true,account:'chatgpt',error:'',models:[{id:'test',name:'Test',defaultEffort:'medium',isDefault:true,efforts:['medium']}]};
 const page=await browser.newPage({hasTouch:true,viewport:{width:server?1280:360,height:760}});page.setDefaultTimeout(8000);
 const base=offlineSession({id,title:'Pause fixture'}),writes:unknown[]=[];
 let phase:'running'|'paused'|'continued'='running';
 const stem='/api/apps/codex/sessions/'+id;
 let lostId='',lookup='';
 await page.route('**/api/**',route=>{
  const request=route.request(),path=new URL(request.url()).pathname,json=(value:unknown)=>route.fulfill({json:value});
  const turnId=phase==='continued'?'second':'first';
  const session={id,title:'Pause fixture',projectId:null,cwd:'/fixture',nativeThreadId:'native',state:phase==='paused'?'failed':'running',
   turnId,...phase==='paused'?{pausedTurnId:turnId}:{},model:'test',effort:'medium',pending:[],messages:[],error:'',updatedAt:now};
  if(path==='/api/codex-server')return json({catalog,projects:[],capabilities:{stopTurn:1,resumeInterruptedTurn:1,history:true,collaboration:1},sessions:[session]});
  if(path==='/api/codex-server/connect')return json(catalog);
  if(path==='/api/codex-server/sessions/'+id)return json(session);
  if(path.endsWith('/sidebar'))return json({sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''});
  if(path.endsWith('/bridge'))return json({state:'ready',canSend:true,interruptCurrentTurn:true,resumeInterruptedTurn:true,reason:''});
  if(path.endsWith('/sync'))return json({type:'snapshot',cursor:phase,detail:{...base,session:{...base.session,state:phase==='paused'?'idle':'running',capabilities:{read:true,send:true,interrupt:true}},observedAt:now,latestTurn:{id:turnId,status:phase==='paused'?'interrupted':'inProgress'}}});
  if(path.endsWith('/deliveries'))return json([]);
  if(path.endsWith('/queue'))return json({threadId:id,activeTurnId:null,canSteer:true,items:[]});
  if(path.endsWith('/interactions'))return json({threadId:id,items:[],questionHistory:[]});
  if(path.startsWith(stem+'/stop/'))lookup=path;
  if(request.method()==='POST'){
   const body=request.postDataJSON();
   if(retry&&path===stem+'/stop'&&!lostId){lostId=body.requestId;return route.abort('failed');}
   writes.push([path,body]);
   if(path===stem+'/stop'){phase='paused';return json({threadId:id,turnId,requestId:body.requestId,status:'accepted'});}
   if(path===stem+'/continue'){phase='continued';return json({threadId:id,expectedTurnId:turnId,requestId:crypto.randomUUID(),status:'accepted'});}
  }
  return route.fulfill({status:404,json:{error:'unavailable'}});
 });
 try{
  await page.goto(origin+'/tests/fixtures/'+(server?'codex-server.html':'compaction-message.html?modern'),{waitUntil:'domcontentloaded',timeout:25000});
  const input=page.locator('form.codex-composer:visible textarea'),pause=page.getByRole('button',{name:'暂停当前回合',exact:true});
  const draft=hasDraft?'这条草稿请勿发送':'';
  await pause.waitFor();if(hasDraft)await input.fill(draft);
  const slot=page.locator('form.codex-composer:visible .session-turn-actions .native-turn-control');
  const original=await slot.boundingBox();
  expect(original).toBeTruthy();
  if(!server)await page.evaluate("import('/src/client/language.ts').then(m=>m.applyViewLanguage('en'))");
  await pause.tap();
  if(retry){
   await page.getByRole('button',{name:'Check pause status'}).tap();
   await page.getByText('No pause request found. Tap pause again.').waitFor();
   expect(lostId).toBeTruthy();
   expect(lookup).toBe(stem+'/stop/'+lostId);
   expect(writes).toEqual([]);
   await page.getByRole('button',{name:'Pause current turn',exact:true}).tap();
  }
  const resume=page.getByRole('button',{name:server?'继续':'Continue',exact:true});
  await resume.waitFor();
  expect(await resume.innerText()).toBe('');
  expect(await slot.count()).toBe(1);
  expect(await page.locator('form.codex-composer:visible button[type=submit]').count()).toBe(hasDraft?1:0);
  expect(await slot.evaluate(el=>el.matches('.native-turn-resume')&&!el.nextElementSibling?.matches('button'))).toBe(true);
  const resumedSlot=await resume.boundingBox();
  expect(Math.abs(resumedSlot!.x-original!.x)).toBeLessThan(2);
  expect(resumedSlot!.width).toBe(original!.width);
  expect(resumedSlot!.height).toBe(original!.height);
  expect(await resume.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
  expect(await input.inputValue()).toBe(draft);
  expect(await pause.count()).toBe(0);
  if(server){
   await page.reload({waitUntil:'domcontentloaded'});
   await resume.waitFor();
   expect(await input.inputValue()).toBe(draft);
  }
  await resume.tap();
  await page.getByRole('button',{name:server?'暂停当前回合':'Pause current turn',exact:true}).waitFor();
  expect(await input.inputValue()).toBe(draft);
  expect(await resume.count()).toBe(0);
  expect(writes).toEqual([[stem+'/stop',{expectedTurnId:'first',requestId:retry?lostId:expect.any(String)}],[stem+'/continue',{expectedTurnId:'first'}]]);
 }finally{await page.close();}
},35000);

it('keeps an archived Server session readable without adding it back to the sidebar on polls',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:760}});
 page.setDefaultTimeout(8000);
 const id='44444444-4444-4444-8444-444444444444',title='Archived Server example';
 const catalog={connected:true,account:'chatgpt',error:'',models:[]};
 const session={id,title,projectId:null,cwd:'/fixture',nativeThreadId:'native',state:'failed',turnId:'first',
  pausedTurnId:'first',model:'test',effort:'medium',pending:[],messages:[],error:'',updatedAt:new Date().toISOString()};
 let archived=false;
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/codex-server')return route.fulfill({json:{catalog,projects:[],capabilities:{stopTurn:1,resumeInterruptedTurn:1},sessions:archived?[]:[session]}});
  if(path==='/api/codex-server/connect')return route.fulfill({json:catalog});
  if(path==='/api/codex-server/sessions/'+id)return route.fulfill({json:{...session,archived}});
  return route.fulfill({status:404,json:{error:'unavailable'}});
 });
 try{
  await page.goto(origin+'/tests/fixtures/codex-server.html',{waitUntil:'domcontentloaded'});
  const rows=page.locator('.cs-project-sidebar').getByRole('button',{name:title,exact:true});
  const input=page.locator('form.codex-composer textarea');
  await rows.first().waitFor();
  await input.fill('Keep the draft');
  await page.locator('.native-turn-resume').waitFor();
  archived=true;
  await page.locator('.session-archive-notice').waitFor();
  expect(await page.locator('.cs-heading').innerText()).toContain(title);
  expect(await rows.count()).toBe(0);
  expect(await page.locator('.native-turn-resume').count()).toBe(0);
  expect(await input.count()).toBe(0);
  archived=false;
  await rows.first().waitFor();
  expect(await input.inputValue()).toBe('Keep the draft');
 }finally{await page.close();}
},25000);
