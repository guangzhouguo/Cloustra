import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,type Page} from 'playwright-core';
import type {CodexInteraction} from '../src/shared/codex-interactions';
function question(index:number,threadId='thread-a'):CodexInteraction{return {id:`async:${index}`,threadId,turnId:'turn',sourceItemId:`native-${index}`,state:'unanswered',canIgnore:true,kind:'question',title:'Question',blocking:false,questions:[{id:`q-${index}`,header:'',question:`Question ${index}?`,isOther:true,isSecret:false,options:null}]};}
async function changed(page:Page,threadId='thread-a'){
 await page.evaluate(async id=>{const events=await(new Function('return import("/src/client/sync-events.ts")'))();events.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});},threadId);
}
it.each([false,true])('lets a phone dismiss an uncertain answer (submitted here: %s) and clears its badge after reloading',async submittedHere=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  let ignored=false,answered=!submittedHere;const writes:string[]=[];
  const pending:CodexInteraction={...question(1),state:'pending',responding:true,deliveryStatus:'delivery_unknown',answers:{'q-1':['A']},detail:'送达情况待核实'};
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(route.request().method()!=='GET')writes.push(path);
   if(path.endsWith('/interactions/answer')){answered=true;return route.fulfill({json:{threadId:'thread-a',requestId:'async:1',status:'pending'}});}
   if(path.endsWith('/interactions/dismiss')){expect(route.request().postDataJSON()).toEqual({requestIds:['async:1'],clientRequestId:expect.any(String)});ignored=true;return route.fulfill({json:{threadId:'thread-a',nativePanel:'unsupported',items:[{requestId:'async:1',status:'ignored'}]}});}
   return route.fulfill({json:path.endsWith('/queue')?{threadId:'thread-a',activeTurnId:null,canSteer:false,items:[]}:{threadId:'thread-a',submissionReceipts:'question-uuid-v1',items:[],questionHistory:[ignored?{...pending,state:'ignored',responding:false}:answered?pending:question(1)]}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/codex-ignore.html`);
  await expect.poll(()=>page.getByTestId('count').textContent()).toBe('1');
  if(submittedHere){await page.getByRole('textbox').fill('A');await page.getByRole('button',{name:'发送回答',exact:true}).click();await expect.poll(()=>answered).toBe(true);await changed(page);}
  await page.getByRole('button',{name:'忽略此项',exact:true}).click();
  await expect.poll(()=>page.getByTestId('count').textContent()).toBe('0');
  await page.reload();await page.getByText('已忽略 · 1',{exact:true}).waitFor();
  expect(await page.getByTestId('count').textContent()).toBe('0');
  expect(writes).toEqual([...(submittedHere?['/api/apps/codex/sessions/thread-a/interactions/answer']:[]),'/api/apps/codex/sessions/thread-a/interactions/dismiss']);
 }finally{await browser.close();await server.close();}
},30000);
it('rechecks an uncertain answer without replaying it, including with an older host response',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    const context=await browser.newContext({viewport:{width:390,height:844}});
    let reads=0,mutations=0,settled=false;
    const pending:CodexInteraction={...question(1),state:'pending',responding:true,canIgnore:false,answers:{'q-1':['A']},detail:'送达情况待核实；系统不会自动重发。'};
    await context.route('**/api/**',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(request.method()!=='GET')mutations++;
      const queue=url.pathname.endsWith('/queue');
      if(!queue)reads++;
      await route.fulfill({contentType:'application/json',body:JSON.stringify(queue?{threadId:'thread-a',activeTurnId:null,canSteer:false,items:[]}:{threadId:'thread-a',items:[],questionHistory:[settled?{...pending,state:'answered',responding:false}:pending]})});
    });
    const page=await context.newPage();await page.goto(`http://127.0.0.1:${port}/tests/fixtures/codex-ignore.html`);
    const card=page.locator('.codex-interaction-card');
    await card.getByRole('status').filter({hasText:'等待结果。'}).waitFor();
    expect(await card.getByRole('textbox').isDisabled()).toBe(true);
    const before=reads;await card.getByRole('button',{name:'刷新状态'}).click();
    await expect.poll(()=>reads).toBeGreaterThan(before);
    expect(mutations).toBe(0);
    expect(await card.textContent()).not.toContain('正在同步选择');
    settled=true;await card.getByRole('button',{name:'刷新状态'}).click();
    await expect.poll(()=>card.count()).toBe(0);
    expect(mutations).toBe(0);
  }finally{await browser.close();await server.close();}
},30000);

it('withdraws immediately, recovers only uncertain dismissals, restores persisted state and scopes sessions',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    const history:Record<string,CodexInteraction[]>={'thread-a':[question(1),question(2),{...question(3),state:'pending',responding:true,canIgnore:false}],'thread-b':[question(1,'thread-b')]};
    const mutations:unknown[]=[],interactionQueries:string[]=[],recovered:string[]=[];
    let releaseMutation:(()=>void)|undefined;
    let held=false,uncertain=false;
    const context=await browser.newContext({viewport:{width:390,height:844}});
    await context.route('**/api/**',async route=>{
      const url=new URL(route.request().url()),path=url.pathname,threadId=path.includes('/thread-b/')?'thread-b':'thread-a';
      let response:unknown={};
      if(path.endsWith('/interactions/dismiss')){
        const body=route.request().postDataJSON();mutations.push({threadId,...body});
        if(held)await new Promise<void>(resolve=>{releaseMutation=resolve;});
        history[threadId]=history[threadId].map(item=>body.requestIds.includes(item.id)?{...item,state:body.restore?'unanswered':'ignored'}:item);
        if(uncertain){await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'lost response'})});return;}
        response={threadId,nativePanel:'unsupported',items:body.requestIds.map((requestId:string)=>({requestId,status:body.restore?'restored':'ignored'}))};
      }else if(path.includes('/interactions/submissions/')){
        const questionId=url.searchParams.get('questionId')!;recovered.push(questionId);
        response={threadId,questionId,clientRequestId:path.split('/').at(-1),action:'ignore',status:'resolved',dismissStatus:'ignored'};
      }else if(path.endsWith('/interactions')){interactionQueries.push(url.search);response={threadId,submissionReceipts:'question-uuid-v1',items:[],questionHistory:history[threadId]};}
      else if(path.endsWith('/queue'))response={threadId,activeTurnId:null,canSteer:false,items:[]};
      await route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
    });
    const page=await context.newPage();page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/codex-ignore.html`);
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('3');
    expect(Object.fromEntries(new URLSearchParams(interactionQueries[0]))).toEqual({capabilities:'question-ignore-v1',source:'live'});
    held=true;
    const beforeReads=interactionQueries.length;
    await page.locator('.codex-interaction-card').filter({hasText:'Question 1?'}).getByRole('button',{name:'忽略此项'}).click();
    await expect.poll(()=>!!releaseMutation).toBe(true);
    await expect.poll(()=>page.locator('.codex-interaction-card').count()).toBe(2);
    releaseMutation!();held=false;
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('2');
    await page.getByText('已忽略 · 1',{exact:true}).waitFor();
    expect(mutations).toEqual([{threadId:'thread-a',requestIds:['async:1'],clientRequestId:expect.any(String)}]);
    expect(interactionQueries).toHaveLength(beforeReads);
    uncertain=true;held=true;releaseMutation=undefined;
    await page.getByRole('button',{name:'当前会话一键忽略'}).click();
    await expect.poll(()=>!!releaseMutation).toBe(true);
    // This arrived after the click and must never enter its captured batch.
    history['thread-a'].push(question(4));
    releaseMutation!();held=false;
    await page.getByText('已忽略 · 2',{exact:true}).waitFor();
    expect(mutations).toEqual([{threadId:'thread-a',requestIds:['async:1'],clientRequestId:expect.any(String)},{threadId:'thread-a',requestIds:['async:2'],clientRequestId:expect.any(String)}]);
    expect(recovered).toEqual(['async:2']);expect(interactionQueries).toHaveLength(beforeReads);
    // A separate actual host change introduces the newly arrived question.
    await changed(page);
    await page.locator('.codex-interaction-card').filter({hasText:'Question 4?'}).waitFor();
    uncertain=false;
    await page.reload();await page.getByText('已忽略 · 2',{exact:true}).waitFor();
    await page.getByText('已忽略 · 2',{exact:true}).click();
    await page.locator('.codex-ignored-questions li').filter({hasText:'Question 1?'}).getByRole('button',{name:'恢复待处理'}).click();
    await page.locator('.codex-interaction-card').filter({hasText:'Question 1?'}).waitFor();
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('3');
    // Same IDs in another session must remain independently actionable.
    await page.getByRole('button',{name:'Session B'}).click();
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('1');
    expect(await page.locator('.codex-ignored-questions').count()).toBe(0);
    await page.getByRole('button',{name:'忽略此项'}).click();
    await page.getByText('已忽略 · 1',{exact:true}).waitFor();
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('0');
    await page.getByRole('button',{name:'Session A'}).click();
    await page.getByText('已忽略 · 1',{exact:true}).waitFor();
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('3');
    expect(mutations.at(-1)).toEqual({threadId:'thread-b',requestIds:['async:1'],clientRequestId:expect.any(String)});
    // A separate browser context has no shared local storage and reads the same host state.
    const second=await browser.newContext({viewport:{width:390,height:844}});
    await second.route('**/api/**',async route=>{const isQueue=new URL(route.request().url()).pathname.endsWith('/queue');await route.fulfill({contentType:'application/json',body:JSON.stringify(isQueue?{threadId:'thread-a',activeTurnId:null,canSteer:false,items:[]}:{threadId:'thread-a',items:[],questionHistory:history['thread-a']})});});
    const other=await second.newPage();await other.goto(`http://127.0.0.1:${port}/tests/fixtures/codex-ignore.html`);
    await other.getByText('已忽略 · 1',{exact:true}).waitFor();
    expect(await other.locator('.codex-interaction-card').count()).toBe(3);
    await second.close();
  }finally{await browser.close();await server.close();}
},30000);

it('splits a captured ignore-all snapshot into explicit batches of at most 100 IDs',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    let history=Array.from({length:102},(_,i)=>question(i+1));const batches:string[][]=[];
    const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.route('**/api/**',async route=>{
      const path=new URL(route.request().url()).pathname;let response:unknown={};
      if(path.endsWith('/interactions/dismiss')){
        const body=route.request().postDataJSON();batches.push(body.requestIds);
        history=history.map(item=>body.requestIds.includes(item.id)?{...item,state:'ignored'}:item);
        if(batches.length===1)history.push(question(103));
        response={threadId:'thread-a',nativePanel:'unsupported',items:body.requestIds.map((requestId:string)=>({requestId,status:'ignored'}))};
      }else if(path.endsWith('/interactions'))response={threadId:'thread-a',submissionReceipts:'question-uuid-v1',items:[],questionHistory:history};
      else if(path.endsWith('/queue'))response={threadId:'thread-a',activeTurnId:null,canSteer:false,items:[]};
      await route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
    });
    const port=(server.httpServer!.address() as {port:number}).port;
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/codex-ignore.html`);
    await page.getByText('将按每批最多 100 项处理本次显示的 102 项问题。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'当前会话一键忽略'}).click();
    await page.getByText('已忽略 · 102',{exact:true}).waitFor();
    expect(batches.map(batch=>batch.length)).toEqual([100,2]);
    expect(batches[1]).toEqual(['async:101','async:102']);
    expect(batches.flat()).not.toContain('async:103');
    await changed(page);
    await page.locator('.codex-interaction-card').filter({hasText:'Question 103?'}).waitFor();
    await expect.poll(()=>page.getByTestId('count').textContent()).toBe('1');
  } finally {await browser.close();await server.close();}
},30000);
