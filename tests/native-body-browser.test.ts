import {expect,it} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';
import {WebSocketServer} from 'ws';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {offlineSession} from '../src/client/cloud-session';
import {NativeBodyFeed} from '../src/server/native-body-feed';
import {presentSessionDetail} from '../src/server/session-presentation';
import {bindWorkspaceLive} from '../src/server/workspace-live-socket';

it('appends visible commentary during ten seconds of blocked history and retains it after a late read',async()=>{
 const app=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await app.listen();
 const host=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(host,'listening');
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const nativeFeed=new NativeBodyFeed(),threadId='11111111-1111-4111-8111-111111111111',turnId='turn';
 let notify!:ReturnType<typeof bindWorkspaceLive>,started=0,reads=0;
 const timings:number[]=[];
 let snapshot:ReturnType<typeof offlineSession>|undefined;
 let acknowledge:(value:string)=>void=()=>{};
 host.on('connection',socket=>{
  socket.on('message',bytes=>{const message=JSON.parse(bytes.toString());if(message.seen)acknowledge(message.seen);});
  notify=bindWorkspaceLive(socket,{channel:'body',nativeFeed,nativeThread:()=>undefined,
   authorize:()=>({accessMode:'local',csrfToken:'fixture'}),readDirectory:async()=>({type:'unchanged',cursor:'base'}),
   execute:async()=>{if(++reads===2){started=performance.now();await wait(10000);}
    if(snapshot)return {kind:'json',status:200,body:{type:'snapshot',cursor:snapshot.latestTurn?.status,detail:presentSessionDetail(snapshot)}};
    return {kind:'json',status:200,body:{type:'unchanged',cursor:'one'}};}
  });
 });
 try{
  const page=await browser.newPage(),errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(app.resolvedUrls!.local[0]+'tests/fixtures/native-body.html?port='+(host.address() as {port:number}).port);
  await expect.poll(()=>reads,{timeout:15000}).toBe(1);
  await page.getByText('已存历史记录 98',{exact:true}).waitFor({timeout:5000});
  notify({type:'session.changed',threadId,app:'codex'});
  await expect.poll(()=>started).toBeGreaterThan(0);
  const emit=(method:string,value:object)=>nativeFeed.observe({method,params:{threadId,turnId,...value}});
  emit('item/started',{item:{type:'agentMessage',phase:'commentary',id:'reply',text:''}});
  let answer='';
  for(let i=0;i<40;i++){
   const delta=i===0?'读到了':'第'+i+'段。';answer+=delta;
   const ack=new Promise<string>(resolve=>{acknowledge=resolve;});
   const before=performance.now();
   emit('item/agentMessage/delta',{itemId:'reply',delta});
   const received=await Promise.race([ack,wait(1500).then(()=>null)]);
   timings.push(performance.now()-before);
   expect(received).toBe(answer);
   await wait(15);
  }
  expect(performance.now()-started).toBeLessThan(10000);
  console.log('Native event to rendered DOM and back (ms)',{count:timings.length,over10:timings.filter(x=>x>10).length,median:timings.sort((a,b)=>a-b)[19],p95:timings[37],max:timings.at(-1)});
  await wait(Math.max(0,10200-(performance.now()-started)));
  expect(await page.locator('.conversation-progress-live').innerText()).toBe(answer);
  // A partial table never makes it into history when a follow-up
  // interrupts it. Neither that draft nor its late deltas may trail the user.
  const table='| 功能 | 状态 |\n|---|---|\n| 测试行 | 通过 |';
  emit('item/agentMessage/delta',{itemId:'draft',delta:table});
  await page.locator('[data-session-item-key="turn:draft"] table').waitFor({timeout:5000});
  const timestamp=new Date().toISOString();
  snapshot=offlineSession({id:threadId,title:'Demo'});
  snapshot.historyPage={hasMore:true,before:'older'};
  snapshot.latestTurn={id:turnId,status:'inProgress'};
  snapshot.items=[
   {turnId,id:'reply',role:'assistant',kind:'agentMessage',assistantPhase:'commentary',text:answer,timestamp:null},
   {turnId,id:'choice',role:'assistant',kind:'agentMessage',text:'选择范围',asyncQuestions:[{title:'选择范围',options:['全部','部分']}],timestamp},
   {turnId,id:'response',role:'user',kind:'userMessage',text:'只做第二项',timestamp},
  ];
  notify({type:'session.changed',threadId,app:'codex'});
  await page.getByText('只做第二项',{exact:true}).waitFor({timeout:5000});
  emit('item/started',{item:{id:'tool',type:'commandExecution'}});
  emit('item/agentMessage/delta',{itemId:'draft',delta:'追加'});
  emit('item/agentMessage/delta',{itemId:'new',delta:table});
  await page.locator('[data-session-item-key="turn:new"] table').waitFor({timeout:5000});
  expect(await page.locator('[data-session-item-key="turn:draft"]').count()).toBe(0);
  expect(await page.locator('.synced-conversation table').count()).toBe(1);
  const input={type:'userMessage',id:'desktop',content:[{type:'text',text:'继续总结'}]};
  emit('item/started',{item:input});emit('item/completed',{item:input});
  await page.getByText('继续总结',{exact:true}).waitFor({timeout:5000});
  emit('item/started',{item:{id:'checking',type:'agentMessage',phase:'commentary',text:''}});
  emit('item/agentMessage/delta',{itemId:'checking',delta:'正在核对'});
  await page.locator('.conversation-progress-live').getByText('正在核对',{exact:true}).waitFor({timeout:5000});
  emit('item/completed',{item:{id:'checking',type:'agentMessage',text:'正在核对'}});
  emit('item/started',{item:{id:'final',type:'agentMessage',phase:'final_answer',text:''}});
  emit('item/agentMessage/delta',{itemId:'final',delta:'最后'});
  const final=page.locator('[data-session-item-key="turn:final"]');
  await final.getByText('最后',{exact:true}).waitFor({timeout:5000});
  emit('item/agentMessage/delta',{itemId:'final',delta:'结论'});
  await final.getByText('最后结论',{exact:true}).waitFor({timeout:5000});
  const checkTranscript=async()=>{
   await final.getByText('最后结论',{exact:true}).waitFor({timeout:5000});
   const transcript=page.locator('.synced-conversation');
   expect(await transcript.innerText()).toMatch(/继续总结[\s\S]*正在核对[\s\S]*最后结论/);
   expect(await transcript.getByText('正在核对',{exact:true}).count()).toBe(1);
   expect(await transcript.getByText('继续总结',{exact:true}).count()).toBe(1);
   expect(await transcript.locator('.conversation-activity').getByText('正在核对',{exact:true}).count()).toBe(0);
  };
  await checkTranscript();
  snapshot.latestTurn={id:turnId,status:'completed'};
  snapshot.items=snapshot.items.map(item=>({...item,turnStatus:'completed'}));
  const meta={turnId,timestamp,turnStatus:'completed'} as const;
  snapshot.items.push(
   {...meta,id:'desktop',kind:'userMessage',role:'user',text:'继续总结'},
   {...meta,id:'checking',kind:'agentMessage',role:'assistant',assistantPhase:'commentary',text:'正在核对'},
   {...meta,id:'step',kind:'commandExecution',role:'tool',text:'同步检查'},
   {...meta,id:'final',kind:'agentMessage',role:'assistant',assistantPhase:'final',text:'最后结论'});
  notify({type:'session.changed',threadId,app:'codex'});
  for(const reload of [false,true]){
   if(reload)await page.reload();
   const step=page.locator('[data-session-item-key="turn:step"]');
   await step.waitFor({state:'attached',timeout:5000});
   await checkTranscript();
   expect(await step.isVisible()).toBe(false);
   await page.locator('.conversation-activity').filter({has:step}).locator('summary').first().click();
   expect(await step.isVisible()).toBe(true);
   await checkTranscript();
  }
  expect(await page.title()).not.toBe('lost');expect(errors).toEqual([]);
 }finally{
  host.clients.forEach(s=>s.terminate());host.close();await browser.close();await app.close();
 }
},45000);
