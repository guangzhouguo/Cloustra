import {describe,expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Page} from 'playwright-core';
import type {CodexInteraction} from '../src/shared/codex-interactions';

async function openInteractions(page:Page,pending=0){
 await page.getByRole('button',{name:`会话交互${pending?` · ${pending} 项待处理`:''}`,exact:true}).click();
 await page.getByRole('region',{name:'当前会话待处理事项'}).waitFor();
}

describe.each([['Chrome',chromium],['WebKit',webkit]] as const)('%s',(_name,engine)=>{
for(const interrupted of [false,true])it(`answers in session interactions, settles on the phone without desktop checks (${interrupted?'reload before receipt':'normal receipt'})`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    let question:CodexInteraction={id:'async:first',threadId:'thread-test',turnId:'turn-test',sourceItemId:'call-test',state:'unanswered',kind:'question',title:'Codex 的问题',blocking:false,expiresAt:'2000-01-01T00:00:00Z',questions:[{id:'q-test',header:'位置',question:'保存到哪里？',isOther:true,isSecret:false,options:[{label:'本机',description:'保存到这台电脑'},{label:'云端',description:''}]}]};
    if(interrupted)question.questions!.unshift({id:'format',header:'格式',question:'用什么格式？',isOther:false,isSecret:false,options:[{label:'文本',description:''}]});
    const submissions:unknown[]=[];
    let releaseReceipt!:()=>void;
    const receiptGate=new Promise<void>(resolve=>{releaseReceipt=resolve;});
    const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
    await page.route('**/api/**',async route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
      const url=new URL(route.request().url());
      let response:unknown={};
      if(url.pathname.endsWith('/interactions/answer')){
        const body=route.request().postDataJSON();submissions.push(body);
        question={...question,state:'answered',answerSource:'receipt',answers:body.answers};
        response={threadId:'thread-test',requestId:body.requestId,status:'resolved'};
        if(interrupted)await receiptGate;
      }else if(url.pathname.endsWith('/interactions'))response={threadId:'thread-test',submissionReceipts:'question-uuid-v1',items:[],questionHistory:[question]};
      else if(url.pathname.endsWith('/queue'))response={threadId:'thread-test',activeTurnId:null,canSteer:false,items:[]};
      else response={threadId:'thread-test',messages:[],tasks:[],canSend:false};
      await route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
    });
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/uw-pending.html`);
    // Old questions remain visible in history, with no editable duplicate form.
    await page.getByText('更早的问题与回答').click();
    expect(await page.locator('main .codex-choice-options').count()).toBe(0);
    await page.getByRole('button',{name:'在会话交互中回答',exact:true}).click();
    const panel=page.getByRole('region',{name:'当前会话待处理事项'});
    if(interrupted){
      await panel.getByRole('button',{name:'文本',exact:true}).press('Space');
      expect(submissions).toEqual([]);
      await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
      await page.getByRole('button',{name:'在会话交互中回答',exact:true}).click();
      expect(await panel.getByRole('button',{name:'文本',exact:true}).getAttribute('aria-pressed')).toBe('true');
    }
    const row=panel.getByRole('button',{name:/本机.*保存到这台电脑/});
    expect(await panel.getByRole('button',{name:'提交选择',exact:true}).count()).toBe(0);
    // Click the description, then repeat activation before the receipt comes back.
    await row.getByText('保存到这台电脑').click();
    if(interrupted)await row.waitFor({state:'detached',timeout:1200});
    if(interrupted){
      await expect.poll(()=>submissions.length).toBe(1);
      await page.reload();releaseReceipt();
    }
    if(!interrupted)await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
    await page.getByRole('button',{name:'会话交互',exact:true}).waitFor();
    expect(submissions).toEqual([{requestId:'async:first',clientRequestId:expect.any(String),answers:{'q-test':['本机'],...(interrupted?{format:['文本']}:{})}}]);
    expect(await page.locator('.codex-desktop-check').count()).toBe(0);
    expect(await panel.getByRole('button',{name:'提交选择',exact:true}).count()).toBe(0);
    // A later native history record and stale browser reminders cannot revive it.
    question={...question,id:'async:history',answerSource:'history'};
    await page.evaluate(()=>localStorage.setItem('codex-desktop-check:v1:thread-test:'+encodeURIComponent(JSON.stringify(['turn-test','call-test'])),JSON.stringify({sourceItemId:'call-test',turnId:'turn-test'})));
    await page.reload();
    await openInteractions(page);
    expect(await page.locator('.codex-desktop-check').count()).toBe(0);
    expect(await page.getByText('我已检查客户端弹窗').count()).toBe(0);
    expect(await panel.getByRole('button',{name:'提交选择',exact:true}).count()).toBe(0);
    expect(submissions).toHaveLength(1);
  }finally{await browser.close();await server.close();}
},30000);

it('reconciles concurrent answers without desktop tasks or discarding other unanswered questions',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    const context=await browser.newContext({viewport:{width:390,height:844}});
    let history:CodexInteraction[]=[1,2].map(index=>({id:`async:${index}`,threadId:'thread-test',turnId:'turn-test',sourceItemId:`call-${index}`,state:'unanswered',kind:'question',title:'Codex 的问题',blocking:false,questions:[{id:`q-${index}`,header:'位置',question:`保存文件 ${index}？`,isOther:false,isSecret:false,options:[{label:'本机',description:''},{label:'云端',description:''}]}]}));
    const a=await context.newPage(),b=await context.newPage();
    const staleHistory=history;
    let secondTabCaughtUp=false;
    const recovered:string[]=[];
    await context.route('**/api/**',async route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
      const url=new URL(route.request().url());let response:unknown={};
      if(url.pathname.includes('/interactions/submissions/')){
        const questionId=url.searchParams.get('questionId');recovered.push(questionId!);
        response={threadId:'thread-test',questionId,clientRequestId:url.pathname.split('/').at(-1),action:'answer',status:'failed',questionState:'answered'};
      }else if(url.pathname.endsWith('/interactions/answer')){
        const body=route.request().postDataJSON();
        if(history.some(item=>item.id===body.requestId&&item.state==='answered')){
          secondTabCaughtUp=true;
          await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'此问题已有回答'})});return;
        }
        history=history.map(item=>item.id===body.requestId?{...item,state:'answered',answerSource:'history',answers:body.answers}:item);
        response={threadId:'thread-test',requestId:body.requestId,status:'resolved'};
      }else if(url.pathname.endsWith('/interactions'))response={threadId:'thread-test',submissionReceipts:'question-uuid-v1',items:[],questionHistory:route.request().frame().page()===b&&!secondTabCaughtUp?staleHistory:history};
      else if(url.pathname.endsWith('/queue'))response={threadId:'thread-test',activeTurnId:null,canSteer:false,items:[]};
      else response={threadId:'thread-test',messages:[],tasks:[],canSend:false};
      await route.fulfill({contentType:'application/json',body:JSON.stringify(response)});
    });
    for(const page of [a,b]){
      page.setDefaultTimeout(8000);
      await page.goto(`http://127.0.0.1:${port}/tests/fixtures/uw-pending.html`);
      await openInteractions(page,2);
    }
    for(const [page,index] of [[a,1],[b,2]] as const){
      const card=page.locator('.codex-interaction-card').filter({hasText:`保存文件 ${index}？`});
      await card.getByRole('button',{name:'本机',exact:true}).click();
      await expect.poll(()=>card.count()).toBe(0);
      if(index===1){
        // B still has its original snapshot and tries a different answer.
        const stale=b.locator('.codex-interaction-card').filter({hasText:'保存文件 1？'});
        await stale.getByRole('button',{name:'云端',exact:true}).click();
        await expect.poll(()=>stale.count(),{timeout:7000}).toBe(0);
        await expect.poll(()=>recovered).toEqual(['async:1']);
        expect(await b.locator('.codex-interaction-card').filter({hasText:'保存文件 2？'}).count()).toBe(1);
      }
    }
    for(const page of [a,b]){
      await page.reload();
      await page.getByRole('button',{name:'会话交互',exact:true}).waitFor();
      expect(await page.locator('.codex-desktop-check').count()).toBe(0);
      expect(await page.locator('.codex-interaction-card').count()).toBe(0);
    }
  }finally{await browser.close();await server.close();}
},30000);

for(const responseStatus of [200,503])it(`keeps a pending answer across refresh without resubmission (${responseStatus})`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
  try{
    const port=(server.httpServer!.address() as {port:number}).port;
    const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
    let submitted=0;
    let question:CodexInteraction={id:'async:pending',threadId:'thread-test',turnId:'turn-test',sourceItemId:'call-pending',kind:'question',title:'Codex 的问题',blocking:false,state:'unanswered',questions:[{id:'q-pending',header:'保存',question:'保存到哪里？',isOther:false,isSecret:false,options:[{label:'本机',description:''}]}]};
    await page.route('**/api/**',async route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
      const url=new URL(route.request().url()),path=url.pathname;let body:unknown={threadId:'thread-test',messages:[],tasks:[],canSend:false};let status=200;
      if(path.endsWith('/interactions/answer')){
        submitted++;question={...question,state:'pending',responding:true,deliveryStatus:'submitting'};status=responseStatus;
        body=status===200?{threadId:'thread-test',requestId:question.id,status:'pending'}:{error:'回执暂不可用'};
      }else if(path.includes('/interactions/submissions/'))body={threadId:'thread-test',questionId:url.searchParams.get('questionId'),clientRequestId:path.split('/').at(-1),action:'answer',status:'accepted'};
      else if(path.endsWith('/interactions'))body={threadId:'thread-test',submissionReceipts:'question-uuid-v1',items:[],questionHistory:[question]};
      else if(path.endsWith('/queue'))body={threadId:'thread-test',activeTurnId:null,canSteer:false,items:[]};
      await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    });
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/uw-pending.html`);
    await openInteractions(page,1);
    await page.getByRole('button',{name:'本机',exact:true}).click();
    await expect.poll(()=>submitted).toBe(1);
    await page.getByRole('button',{name:'本机',exact:true}).waitFor({state:'detached'});
    await page.reload();
    await openInteractions(page);
    expect(await page.getByRole('button',{name:'本机',exact:true}).count()).toBe(0);
    expect(await page.getByText('主机已收到回答，正在送入 Codex。',{exact:true}).count()).toBe(0);
    expect(submitted).toBe(1);
    expect(await page.locator('.codex-desktop-check').count()).toBe(0);
    question={...question,state:'answered',responding:false,answerSource:'history',answers:{'q-pending':['本机']}};
    await page.reload();
    await page.getByRole('button',{name:'会话交互',exact:true}).waitFor();
    expect(submitted).toBe(1);
  }finally{await browser.close();await server.close();}
},30000);

it('retries a definitely failed retained answer with a fresh UUID and clears the reminder after reload',async()=>{
  const {mkdtempSync,rmSync}=await import('node:fs'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
  const {CodexAsyncQuestions}=await import('../src/server/codex-async-questions');
  const {CodexDeliveryStore}=await import('../src/server/codex-delivery');
  const {CodexQuestionDismissals}=await import('../src/server/codex-question-dismissals');
  const {withCodexControlSubmissions}=await import('../src/server/codex-control-submissions');
  const {createCodexControlHandlers}=await import('../src/server/remote/codex');
  const {createRemoteDispatcher}=await import('../src/server/remote/dispatcher');
  const {matchRemoteCall}=await import('../src/shared/remote/registry');
  const threadId='11111111-1111-4111-8111-111111111111',folder=mkdtempSync(join(tmpdir(),'uw-browser-answer-'));
  const dismissals=new CodexQuestionDismissals(join(folder,'questions.sqlite')),store=new CodexDeliveryStore(join(folder,'delivery.sqlite'));
  const history={session:{id:threadId,archived:false},latestTurn:{id:'finished',status:'completed'},items:[{id:'call-test',turnId:'finished',turnStatus:'completed',role:'assistant',kind:'agentMessage',text:'',timestamp:null,asyncQuestions:[{title:'保存到哪里？',options:['本机','云端']}]}]} as import('../src/shared/types').SessionDetail;
  let writes=0,deliveries=0;const ids:string[]=[],recovered:string[]=[];
  const questions=new CodexAsyncQuestions({adapter:{read:async()=>history},receipts:store,delivery:{
    async send(id,answer){deliveries++;store.create(id,answer);return store.update(answer.requestId,{status:'completed',turnId:'received'});},
    async queue(){throw Error('unexpected queue');},async actOnQueue(){throw Error('unexpected action');},
  }});
  const principal={computerId:'uw-test',sessionId:'uw-test',origin:'https://fixture.example',preview:false};
  const controls=withCodexControlSubmissions({
    answer:async(id,body)=>{
      ids.push(body.clientRequestId!);
      if(++writes===1)throw Object.assign(Error('提交失败，选择已保留。'),{status:409});
      return questions.answer(id,body);
    },
    list:async(_id,source)=>({...source==='live'?{threadId,items:[]}:await questions.list(threadId),source}),
    queue:async()=>({threadId,activeTurnId:null,canSteer:false,items:[]}),
    actOnQueue:async()=>{throw Error('unexpected queue action');},
  },dismissals.submissions,(id,questionId)=>questions.submission(id,questionId));
  const dispatch=createRemoteDispatcher(createCodexControlHandlers(controls));
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
  const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
  try {
    const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.route('**/api/**',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{}});
      const call=matchRemoteCall(req.method(),url.pathname+url.search,req.postData()?req.postDataJSON():undefined);
      if(call&&['codex.interactions','codex.answer','codex.interactionSubmission'].includes(call.operation)){
        if(call.operation==='codex.interactionSubmission')recovered.push(String(call.query?.questionId));
        const id=req.headers()['x-butler-request-id'];
        const r=await dispatch({...call,...(id?{requestId:id}:{})},{accessMode:'public',csrfToken:'test',principal,signal:new AbortController().signal,assertAuthorized(){}});
        if(r.kind!=='json')throw Error('expected JSON');
        return route.fulfill({status:r.status,json:r.body});
      }
      return route.fulfill({json:{threadId,activeTurnId:null,canSteer:false,items:[],messages:[],tasks:[],canSend:false}});
    });
    const port=(server.httpServer!.address() as {port:number}).port;
    await page.goto(`http://127.0.0.1:${port}/tests/fixtures/uw-pending.html?public-question`);
    await openInteractions(page,1);
    const submit=page.getByRole('button',{name:'本机',exact:true});
    await submit.click();
    await page.getByText('此提交已失败，你的选择已保留。',{exact:true}).waitFor();
    expect(deliveries).toBe(0);expect(writes).toBe(1);
    // The option disappears optimistically. Don't abort the successful retry by
    // reloading before the browser receives its receipt.
    const receipt=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/answer')&&r.ok());
    await submit.click();
    await (await receipt).finished();
    await expect.poll(()=>deliveries).toBe(1);
    await expect.poll(()=>submit.count()).toBe(0);
    await page.reload();
    await page.getByRole('button',{name:'会话交互',exact:true}).waitFor();
    expect(writes).toBe(2);expect(deliveries).toBe(1);
    expect(ids).toHaveLength(2);expect(ids[0]).not.toBe(ids[1]);
    expect(recovered).toEqual([(await questions.list(threadId)).questionHistory?.[0].id]);
    expect((await questions.list(threadId)).questionHistory?.[0].state).toBe('answered');
  }finally{await browser.close();await server.close();dismissals.close();store.close();rmSync(folder,{recursive:true,force:true});}
},40000);

it('withdraws option, manual approval and text immediately, then restores late failures after closing session interactions',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 const releases=new Map<string,()=>void>();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(6000);
  const question=(id:string,text=false):CodexInteraction=>({id:'async:'+id,threadId:'thread-test',turnId:'turn',sourceItemId:id,state:'unanswered',responding:false,kind:'question',blocking:false,title:id,questions:[{id,header:'',question:id==='text'?'填写备注？':'选择保存位置？',isOther:false,isSecret:false,options:text?null:[{label:'本机',description:''}]}]});
  let option=question('option'),text=question('text',true),approval:CodexInteraction|undefined={id:'approval',threadId:'thread-test',turnId:'turn',kind:'approval',title:'允许此操作？',blocking:true,decisions:[{id:'once',label:'仅允许这一次'}]};
  const posts:unknown[]=[];let reads=0;
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/interactions/answer')){
    const body=route.request().postDataJSON();posts.push(body);
    await new Promise<void>(resolve=>releases.set(body.requestId,resolve));
    if(body.requestId==='async:text')return route.fulfill({status:400,json:{error:'发送失败，备注已保留。'}});
    if(body.requestId==='approval')approval=undefined;else option={...option,state:'pending',responding:true,deliveryStatus:'submitting'};
    return route.fulfill({json:{threadId:'thread-test',requestId:body.requestId,status:body.requestId==='approval'?'resolved':'pending'}});
   }
   if(path.endsWith('/interactions')){reads++;return route.fulfill({json:{threadId:'thread-test',submissionReceipts:'question-uuid-v1',items:approval?[approval]:[],questionHistory:[option,text]}});}
   if(path==='/api/workspace/directory')return route.fulfill({status:404,json:{}});
   return route.fulfill({json:{threadId:'thread-test',items:[],messages:[],tasks:[],canSend:false}});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html`);
  await openInteractions(page,3);
  const panel=page.getByRole('region',{name:'当前会话待处理事项'}),before=reads;
  const optionButton=panel.getByRole('button',{name:'本机',exact:true});await optionButton.click();await optionButton.waitFor({state:'detached',timeout:1200});
  const approvalButton=panel.getByRole('button',{name:'仅允许这一次',exact:true});await approvalButton.click();await approvalButton.waitFor({state:'detached',timeout:1200});
  const input=panel.getByRole('textbox',{name:'回答：填写备注？'});await input.fill('保存我的备注');await input.press('Enter');await input.waitFor({state:'detached',timeout:1200});
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  await page.getByRole('button',{name:'会话交互',exact:true}).waitFor({timeout:1200});
  await page.waitForTimeout(2750);expect(reads).toBe(before);expect(posts).toHaveLength(3);
  for(const release of releases.values())release();
  await page.getByRole('button',{name:/^会话交互 · 1 项待处理/}).waitFor();
  await openInteractions(page,1);await input.waitFor();expect(await input.inputValue()).toBe('保存我的备注');
  await panel.getByText('发送失败，备注已保留。',{exact:true}).waitFor();
  expect(await optionButton.count()).toBe(0);expect(await approvalButton.count()).toBe(0);expect(posts).toHaveLength(3);
  option={...option,state:'unanswered',responding:false,deliveryStatus:'failed',detail:'主机发送失败。'};
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await optionButton.waitFor();
  expect(await input.inputValue()).toBe('保存我的备注');expect(posts).toHaveLength(3);
 }finally{for(const release of releases.values())release();await browser.close();await server.close();}
},30000);
});
