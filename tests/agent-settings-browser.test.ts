import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('keeps desktop mode usable when thread model reads fail, and explains recoverable mode read errors',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});let unavailable=false;
  let mode={scope:'desktop',mode:'work',revision:'a'.repeat(64),canEdit:true};const writes:unknown[]=[];
  await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(path==='/api/apps/codex/desktop-mode'){
    if(unavailable)return route.fulfill({status:503,json:{error:'主机模式读取暂时失败'}});
    if(request.method()==='POST'){const body=request.postDataJSON();writes.push({path,...body});mode={...mode,mode:body.mode,revision:'b'.repeat(64)};return route.fulfill({json:{status:'updated',view:mode}});}
    return route.fulfill({json:mode});
   }
   if(path.startsWith('/api/workspace/'))return route.fulfill({json:{threadId:'thread-a',sessionId:'app-a',projectId:'project',title:'测试',agent:'codex',collaboration:'no_execute',revision:0,collaborationConnected:false,agents:[{id:'codex',name:'GPT',available:true}]}});
   return route.fulfill({status:503,json:{error:'模型读取暂不可用'}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`);
  const choice=page.getByRole('combobox',{name:'GPT 模式',exact:true});await choice.waitFor({state:'visible',timeout:15000});
  expect(await page.getByRole('combobox',{name:'模型',exact:true}).isDisabled()).toBe(true);
  await expect.poll(()=>choice.isEnabled()).toBe(true);
  await choice.selectOption('codex');await expect.poll(()=>choice.inputValue()).toBe('codex');
  expect(writes).toEqual([{path:'/api/apps/codex/desktop-mode',mode:'codex',revision:'a'.repeat(64)}]);
  unavailable=true;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.getByText('主机模式读取暂时失败',{exact:true}).waitFor();expect(await choice.isDisabled()).toBe(true);
  unavailable=false;mode={...mode,mode:'work',revision:'c'.repeat(64)};
  await page.getByRole('button',{name:'重新读取主机模式',exact:true}).click();
  await expect.poll(()=>choice.isEnabled()).toBe(true);expect(await choice.inputValue()).toBe('work');
  expect(await page.getByText('主机模式读取暂时失败',{exact:true}).count()).toBe(0);expect(writes).toHaveLength(1);
 }finally{await browser.close();await server.close();}
},30000);

it('keeps model and collaboration controls while explaining unconfirmed desktop mode on older hosts',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});let legacy=false;
  const policies=new Map<string,{collaboration:string;revision:number}>();
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   const own=url.pathname.startsWith('/api/workspace/');
   const id=url.pathname.match(/\/sessions\/([^/]+)\/settings$/)?.[1];
   if(!id)return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
   if(own&&legacy)return route.fulfill({status:404,json:{error:'旧后台'}});
   if(own){
    let pref=policies.get(id)??{collaboration:'no_execute',revision:0};
    if(request.method()==='POST'){
     const body=request.postDataJSON();expect(body.revision).toBe(pref.revision);
     pref={collaboration:body.collaboration,revision:pref.revision+1};policies.set(id,pref);
    }
    return route.fulfill({json:{threadId:id,sessionId:`app-${id}`,projectId:'project',title:'测试会话',agent:'codex',...pref,collaborationConnected:false,agents:[{id:'codex',name:'Codex',available:true},{id:'zcode',name:'ZCode',available:false,reason:'尚未接入执行接口'}]}});
   }
   return route.fulfill({json:{threadId:id,...legacy?{}:{gptMode:id==='thread-a'?'codex':'gptwork'},model:'native-a',reasoningEffort:'high',revision:'a'.repeat(64),canEdit:true,models:[{id:'native-a',model:'native-a',displayName:'Native Model A',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}]}});
  });
  const url=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`;
  await page.goto(url);
  const policy=page.getByRole('combobox',{name:'协作处理方式'});
  await expect.poll(()=>policy.isEnabled()).toBe(true);
  expect(await page.locator('select').evaluateAll(elements=>elements.map(el=>el.getAttribute('aria-label')))).toEqual(['Agent','模型','思考强度','权限模式','协作处理方式']);
  expect(await page.getByRole('combobox',{name:'Agent',exact:true}).locator('option:checked').innerText()).toBe('GPT');
  const mode=page.locator('[aria-label="GPT 模式"] p');
  await expect.poll(()=>mode.innerText()).toBe('尚未取得桌面的 Work / Codex 模式');
  expect(await page.locator('option[value=zcode]').evaluate(element=>(element as HTMLOptionElement).disabled)).toBe(true);
  await policy.selectOption('execute_wait_reply');await expect.poll(()=>policies.get('thread-a')?.collaboration).toBe('execute_wait_reply');
  await page.reload();await expect.poll(()=>policy.inputValue()).toBe('execute_wait_reply');
  await page.getByRole('button',{name:'切换测试会话'}).click();await expect.poll(()=>policy.inputValue()).toBe('no_execute');
  await expect.poll(()=>mode.innerText()).toBe('尚未取得桌面的 Work / Codex 模式');
  expect(await page.locator('select').evaluateAll(elements=>elements.every(el=>el.getBoundingClientRect().right<=window.innerWidth))).toBe(true);
  legacy=true;await page.reload();
  await expect.poll(()=>page.getByRole('combobox',{name:'模型',exact:true}).isEnabled()).toBe(true);
  await expect.poll(()=>page.locator('body').innerText()).toContain('模型和强度仍可使用');
  expect(await page.getByRole('combobox',{name:'Agent',exact:true}).isDisabled()).toBe(true);
  expect(await mode.innerText()).toContain('尚未取得桌面');
  expect(await page.getByRole('combobox',{name:'GPT 模式'}).count()).toBe(0);
 }finally{await browser.close();await server.close();}
},30000);

it('reflects host setting changes and waits for host confirmation before showing a phone edit as saved',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 let releaseSave:(()=>void)|undefined;
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const models=['native-a','native-b'].map(model=>({id:model,model,displayName:model,description:'',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low',description:''},{reasoningEffort:'high',description:''}]}));
  let host={threadId:'thread-a',gptMode:'codex',model:'native-a',reasoningEffort:'high',revision:'a'.repeat(64),canEdit:true,models};
  const writes:unknown[]=[];
  await page.route('**/api/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(path==='/api/workspace/codex/sessions/thread-a/settings')return route.fulfill({json:{threadId:'thread-a',sessionId:'app-a',projectId:'project',title:'测试会话',agent:'codex',collaboration:'no_execute',revision:0,collaborationConnected:false,agents:[{id:'codex',name:'GPT',available:true}]}});
   if(path!=='/api/apps/codex/sessions/thread-a/settings')return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
   if(request.method()==='POST'){
    const body=request.postDataJSON();writes.push(body);
    await new Promise<void>(resolve=>{releaseSave=resolve;});
    host={...host,reasoningEffort:body.effort,revision:'c'.repeat(64)};
    return route.fulfill({json:{threadId:'thread-a',status:'updated',settings:host}});
   }
   return route.fulfill({json:host});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`);
  const mode=page.locator('[aria-label="GPT 模式"] p'),model=page.getByRole('combobox',{name:'模型',exact:true}),effort=page.getByRole('combobox',{name:'思考强度'});
  // Wait for the Vite fixture to mount before timing settings interactions.
  await model.waitFor({state:'visible',timeout:15000});
  await expect.poll(()=>model.isEnabled()).toBe(true);
  expect(await mode.innerText()).toBe('尚未取得桌面的 Work / Codex 模式');
  host={...host,gptMode:'gptwork',model:'native-b',reasoningEffort:'low',revision:'b'.repeat(64)};
  await page.evaluate("import('/src/client/sync-events.ts').then(m=>m.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'thread-a'}))");
  await expect.poll(()=>model.inputValue()).toBe('native-b');
  expect(await mode.innerText()).toBe('尚未取得桌面的 Work / Codex 模式');expect(await effort.inputValue()).toBe('low');
  expect(await page.getByRole('combobox',{name:'GPT 模式'}).count()).toBe(0);expect(writes).toEqual([]);
  await effort.selectOption('high');await expect.poll(()=>writes.length).toBe(1);
  expect(writes[0]).toEqual({effort:'high',revision:'b'.repeat(64)});
  await expect.poll(()=>effort.isDisabled()).toBe(true);
  expect(await effort.inputValue()).toBe('low');
  expect(await page.locator('.codex-session-settings > .codex-session-settings-notice[role=status]').innerText()).toContain('正在同步');
  releaseSave!();releaseSave=undefined;
  await expect.poll(()=>effort.isEnabled()).toBe(true);
  expect(await effort.inputValue()).toBe('high');
  expect(await mode.innerText()).toBe('尚未取得桌面的 Work / Codex 模式');
  expect(await page.locator('.codex-session-settings > .codex-session-settings-notice[role=status]').innerText()).toContain('已同步');
  expect(writes).toHaveLength(1);
 }finally{releaseSave?.();await browser.close();await server.close();}
},30000);

it('switches the real desktop mode independently of session settings and confirms both directions',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});let release:(()=>void)|undefined;
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let hostMode={scope:'desktop',mode:'work',revision:'a'.repeat(64),canEdit:true};const writes:unknown[]=[];let staleReply=false;
  await page.route('**/api/**',async route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(path==='/api/apps/codex/desktop-mode'){
    if(request.method()==='POST'){
     const body=request.postDataJSON();writes.push(body);await new Promise<void>(r=>{release=r;});
     const saved={...hostMode,mode:body.mode,revision:'b'.repeat(64)};if(!staleReply)hostMode=saved;
     return route.fulfill({json:{status:'updated',view:saved}});
    }
    return route.fulfill({json:hostMode});
   }
   if(path.startsWith('/api/workspace/'))return route.fulfill({json:{threadId:'thread-a',sessionId:'app-a',projectId:'project',title:'测试',agent:'codex',collaboration:'no_execute',revision:0,collaborationConnected:false,agents:[{id:'codex',name:'GPT',available:true}]}});
   return route.fulfill({json:{threadId:'thread-a',model:'native',reasoningEffort:'high',revision:'c'.repeat(64),canEdit:true,models:[{id:'native',model:'native',displayName:'Native',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}]}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`);
  const mode=page.getByRole('combobox',{name:'GPT 模式',exact:true});
  // Initial Vite imports can outlast expect.poll's short interaction deadline.
  await mode.waitFor({state:'visible',timeout:15000});
  await expect.poll(()=>mode.count()).toBe(1);await expect.poll(()=>mode.isEnabled()).toBe(true);
  expect(await mode.inputValue()).toBe('work');await mode.selectOption('codex');
  await expect.poll(()=>writes.length).toBe(1);expect(writes).toEqual([{mode:'codex',revision:'a'.repeat(64)}]);
  expect(await mode.isDisabled()).toBe(true);expect(await mode.inputValue()).toBe('work');
  release!();release=undefined;
  await expect.poll(()=>mode.isEnabled()).toBe(true);expect(await mode.inputValue()).toBe('codex');
  hostMode={...hostMode,mode:'work',revision:'d'.repeat(64)};
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>mode.inputValue()).toBe('work');expect(writes).toHaveLength(1);
  staleReply=true;await mode.selectOption('codex');await expect.poll(()=>writes.length).toBe(2);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  release!();release=undefined;await new Promise(r=>setTimeout(r,100));
  expect(await mode.inputValue()).toBe('work');expect(await mode.isDisabled()).toBe(true);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await expect.poll(()=>mode.isEnabled()).toBe(true);expect(await mode.inputValue()).toBe('work');

 }finally{release?.();await browser.close();await server.close();}
},30000);
