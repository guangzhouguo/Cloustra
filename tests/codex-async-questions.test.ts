import { expect,it } from 'vitest';
import { CodexAsyncQuestions } from '../src/server/codex-async-questions';
import type { CodexDelivery } from '../src/shared/codex-sync';
import type { SessionDetail,SessionItem } from '../src/shared/types';
const thread='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
function fixture(){
  const clock={now:Date.parse('2026-10-11T02:00:00.000Z')};
  const items:SessionItem[]=[{id:'call-native',turnId:'turn-a',turnStatus:'inProgress',kind:'agentMessage',role:'assistant',text:'',timestamp:new Date(clock.now).toISOString(),asyncQuestions:[{title:'选一个方案',options:['A','B']}]}];
  const history:{latestTurn:{id:string;status:string}|null}={latestTurn:{id:'turn-a',status:'inProgress'}};
  const receipts=new Map<string,CodexDelivery>();let sends=0,steers=0;const remote={canSteer:true};
  const service=new CodexAsyncQuestions({now:()=>clock.now,adapter:{read:async(id:string)=>({session:{id,archived:false},items,...history} as SessionDetail)},receipts:{get:id=>receipts.get(id)??null},delivery:{send:async(id,request)=>{
    const prior=receipts.get(request.requestId);if(prior){if(prior.text!==request.text)throw Object.assign(Error('conflict'),{status:409});return prior;}
    sends++;const value:CodexDelivery={...request,id:'receipt',threadId:id,status:'queued',queueId:'q-'+sends,turnId:null,createdAt:'',updatedAt:'',error:null};receipts.set(value.requestId,value);return value;
  },queue:async()=>({threadId:thread,activeTurnId:'active-turn',canSteer:remote.canSteer,items:[...receipts.values()].filter(r=>r.status==='queued').map(r=>({id:r.queueId!,clientUserMessageId:r.requestId,text:r.text,imageCount:0,revision:'a'.repeat(64),owned:true,canSteer:remote.canSteer,canDelete:true}))}),actOnQueue:async(id,action)=>{steers++;const receipt=[...receipts.values()].find(r=>r.queueId===action.queueId)!;receipt.status='accepted';receipt.turnId='active-turn';return {threadId:id,queueId:action.queueId,status:'steered',turnId:'active-turn'};}}});
  return {service,items,history,receipts,remote,clock,get sends(){return sends;},get steers(){return steers;}};
}
it('distinguishes an accepted delivery from a reply verified in native conversation history',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}});
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'answered',answerSource:'receipt'});
  f.items.push({id:'answer',kind:'userMessage',role:'user',text:[...f.receipts.values()][0].text,timestamp:null});
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'answered',answerSource:'history'});
  expect(f.sends).toBe(1);
});
it.each(['interrupted','failed'] as const)('removes an unanswered async question when its native turn is %s',async(status)=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  f.items[0].turnStatus=status;f.history.latestTurn!.status=status;
  expect((await f.service.list(thread)).items).toEqual([]);
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}})).rejects.toMatchObject({status:409});
  expect(f.sends).toBe(0);
});
it('retains an old unanswered async question after a newer turn starts without questions',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  f.history.latestTurn={id:'turn-newer',status:'inProgress'};
  expect((await f.service.list(thread)).items).toEqual([]);
  expect((await f.service.list(thread)).questionHistory).toMatchObject([{sourceItemId:'call-native',state:'unanswered'}]);
  expect(await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['B']}})).toMatchObject({status:'resolved'});
  expect(f.sends).toBe(1);
});
it('does not offer async controls without authoritative latest-turn and item-turn status',async()=>{
  const f=fixture();f.history.latestTurn=null;
  expect((await f.service.list(thread)).items).toEqual([]);
  f.history.latestTurn={id:'turn-a',status:'inProgress'};delete f.items[0].turnStatus;
  expect((await f.service.list(thread)).items).toEqual([]);
});
it('removes expired prompts from the displayed list even for clients that ignore deadline metadata',async()=>{
  const f=fixture(),first=await f.service.list(thread);
  expect(first.observedAt).toBe('2026-10-11T02:00:00.000Z');
  expect(first.items[0].expiresAt).toBe('2026-10-11T02:00:30.000Z');
  f.clock.now+=29_999;expect((await f.service.list(thread)).items).toHaveLength(1);
  f.clock.now+=1;const expired=await f.service.list(thread);
  expect(expired.items).toEqual([]);
  expect(expired.retainedQuestions).toEqual(first.items);
  f.clock.now+=10_000;const second=await f.service.list(thread);
  expect(second.observedAt).toBe('2026-10-11T02:00:40.000Z');
  expect(second.items).toEqual([]);expect(second.retainedQuestions).toEqual(first.items);
});
it('allows an existing edited answer after the popup deadline while the native turn is still active',async()=>{
  const f=fixture();
  const prompt=(await f.service.list(thread)).items[0];
  f.clock.now+=40_000;
  expect((await f.service.list(thread)).items).toEqual([]);
  expect(await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}})).toMatchObject({status:'resolved'});
  expect(f.sends).toBe(1);expect(f.steers).toBe(1);
  expect((await f.service.list(thread)).retainedQuestions??[]).toEqual([]);
});
it('does not open transient popups for questions with a missing or invalid creation time',async()=>{
  const f=fixture();
  for(const timestamp of [null,'invalid','+275760-09-13T00:00:00.000Z']){
    f.items[0].timestamp=timestamp;const view=await f.service.list(thread);
    expect(view.items).toEqual([]);expect(view.retainedQuestions).toHaveLength(1);expect(view.retainedQuestions![0].expiresAt).toBeNull();
  }
});
it('does not treat a later ordinary user message as a question answer or renew the popup deadline',async()=>{
  const f=fixture();f.clock.now+=10_000;
  f.items.push({id:'native-steer',turnId:'turn-a',turnStatus:'inProgress',kind:'userMessage',role:'user',text:'另外检查一下连接',timestamp:new Date(f.clock.now).toISOString()});
  expect((await f.service.list(thread)).items[0].expiresAt).toBe('2026-10-11T02:00:30.000Z');
  f.clock.now+=20_000;const expired=await f.service.list(thread);
  expect(expired.items).toEqual([]);expect(expired.retainedQuestions![0].expiresAt).toBe('2026-10-11T02:00:30.000Z');expect(f.sends).toBe(0);
});
it('retains expired pending receipt state without displaying its old choices',async()=>{
  const f=fixture();f.remote.canSteer=false;const prompt=(await f.service.list(thread)).items[0];
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}});
  f.clock.now+=40_000;const expired=await f.service.list(thread);
  expect(expired.items).toEqual([]);
  expect(expired.retainedQuestions).toMatchObject([{id:prompt.id,responding:true}]);
  expect(f.sends).toBe(1);
});
it.each(['completed','new-turn','answered'] as const)('removes transient prompts after %s while preserving their history',async(change)=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  f.clock.now+=40_000;
  expect((await f.service.list(thread)).retainedQuestions).toHaveLength(1);
  if(change==='completed'){f.items[0].turnStatus='completed';f.history.latestTurn!.status='completed';}
  else if(change==='new-turn')f.history.latestTurn={id:'new-turn',status:'inProgress'};
  else f.items.push({id:'native-answer',kind:'userMessage',role:'user',text:'<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:prompt.questions![0].id,question:'选一个方案',answer:'A'}])+'\n</send_user_message_question_reply>',timestamp:null});
  const after=await f.service.list(thread);expect(after.items).toEqual([]);expect(after.retainedQuestions??[]).toEqual([]);
  const saved=after.questionHistory![0];
  expect(saved.state).toBe(change==='answered'?'answered':'unanswered');
  if(change==='answered'){
    expect(saved.answers).toEqual({[prompt.questions![0].id]:['A']});
    await expect(f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['B']}})).rejects.toMatchObject({status:409});
  }
  expect(f.sends).toBe(0);
});
it('returns native async choices and sends the exact native answer envelope only once',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  expect(prompt.questions?.[0]).toMatchObject({id:'["request_user_input_async","call-native",0]',question:'选一个方案'});
  const answer={requestId:prompt.id,answers:{[prompt.questions![0].id]:['B']}};
  expect(await f.service.answer(thread,answer)).toMatchObject({status:'resolved'});
  const receipt=[...f.receipts.values()][0];
  expect(receipt.text).toBe('<send_user_message_question_reply>\n[{"questionItemId":"[\\"request_user_input_async\\",\\"call-native\\",0]","question":"选一个方案","answer":"B"}]\n</send_user_message_question_reply>');
  await f.service.answer(thread,answer);expect(f.sends).toBe(1);expect(f.steers).toBe(1);
  expect((await f.service.list(thread)).items).toEqual([]);
});
it('rejects wrong thread, missing answers, changed prompts and arbitrary question ids before send',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  await expect(f.service.answer(other,{requestId:prompt.id,answers:{x:['A']}})).rejects.toMatchObject({status:409});
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{x:['A']}})).rejects.toMatchObject({status:400});
  f.items[0].asyncQuestions![0].title='Different question';
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{}})).rejects.toMatchObject({status:409});
  expect(f.sends).toBe(0);
});
it('removes questions already answered in original Codex, including partial multi-question replies',async()=>{
  const f=fixture();f.items[0].asyncQuestions!.push({title:'额外意见',options:null});
  f.items.push({id:'native-answer',kind:'userMessage',role:'user',text:'<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:JSON.stringify(['request_user_input_async','call-native',0]),question:'选一个方案',answer:'A'}])+'\n</send_user_message_question_reply>',timestamp:null});
  const view=await f.service.list(thread);
  expect(view.items[0].questions?.map(q=>q.question)).toEqual(['额外意见']);
  expect(view.questionHistory![0].questions?.map(q=>q.question)).toEqual(['选一个方案','额外意见']);
  expect(view.questionHistory![0].answers).toEqual({'["request_user_input_async","call-native",0]':['A']});
});
it('keeps uncertain answers locked for receipt recovery instead of sending them again',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];const request={requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}};
  await f.service.answer(thread,request);[...f.receipts.values()][0].status='delivery_unknown';
  expect((await f.service.list(thread)).items[0].responding).toBe(true);
  expect((await f.service.answer(thread,request)).status).toBe('pending');expect(f.sends).toBe(1);
});

it('exposes the durable uncertain delivery reason instead of presenting it as ordinary syncing',async()=>{
  const f=fixture();f.remote.canSteer=false;
  const prompt=(await f.service.list(thread)).items[0];
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}});
  Object.assign([...f.receipts.values()][0],{status:'delivery_unknown',error:'送达情况待核实；不会自动重发。'});
  const saved=(await f.service.list(thread)).questionHistory![0];
  expect(saved).toMatchObject({state:'pending',responding:true,deliveryStatus:'delivery_unknown',detail:'送达情况待核实；不会自动重发。'});
  expect(saved.answers).toEqual({[prompt.questions![0].id]:['A']});
});

it('keeps a queued answer pending until it has a native receipt',async()=>{
  const f=fixture();f.remote.canSteer=false;const prompt=(await f.service.list(thread)).items[0];
  expect((await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}})).status).toBe('pending');
  expect((await f.service.list(thread)).items[0].responding).toBe(true);expect(f.steers).toBe(0);
});
it('offers a fresh answer identity after the prior queued answer is withdrawn',async()=>{
  const f=fixture();f.remote.canSteer=false;const prompt=(await f.service.list(thread)).items[0];
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}});
  [...f.receipts.values()][0].status='cancelled';
  const fresh=(await f.service.list(thread)).items[0];expect(fresh.id).not.toBe(prompt.id);expect(fresh.responding).toBe(false);
  await f.service.answer(thread,{requestId:fresh.id,answers:{[fresh.questions![0].id]:['B']}});expect(f.sends).toBe(2);
});

it('keeps expired and completed async questions selectable from their exact history identity',async()=>{
  const f=fixture();const original=(await f.service.list(thread)).items[0];
  f.clock.now+=86400000;f.items[0].turnStatus='completed';f.history.latestTurn!.status='completed';
  const view=await f.service.list(thread);
  expect(view.items).toEqual([]);
  expect(view.questionHistory).toMatchObject([{id:original.id,sourceItemId:'call-native',turnId:'turn-a',state:'unanswered',answers:{}}]);
  await f.service.answer(thread,{requestId:original.id,answers:{[original.questions![0].id]:['B']}});
  const saved=(await f.service.list(thread)).questionHistory![0];
  expect(saved.state).toBe('answered');expect(saved.answers).toEqual({[original.questions![0].id]:['B']});
  await expect(f.service.answer(thread,{requestId:original.id,answers:{[original.questions![0].id]:['A']}})).rejects.toMatchObject({status:409});
  expect(f.sends).toBe(1);
});
it('keeps pending answer selections after reload and unlocks only after explicit queue withdrawal',async()=>{
  const f=fixture();f.remote.canSteer=false;const prompt=(await f.service.list(thread)).items[0];
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['B']}});
  expect((await f.service.list(thread)).questionHistory).toMatchObject([{state:'pending',answers:{[prompt.questions![0].id]:['B']}}]);
  [...f.receipts.values()][0].status='cancelled';
  expect((await f.service.list(thread)).questionHistory).toMatchObject([{state:'unanswered',answers:{}}]);
});
it('keeps failed and interrupted questions visible as unavailable without reopening their controls',async()=>{
  const f=fixture();f.items[0].turnStatus='interrupted';f.history.latestTurn!.status='interrupted';
  const prompt=(await f.service.list(thread)).questionHistory![0];
  expect(prompt.state).toBe('unavailable');
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}})).rejects.toMatchObject({status:409});
  expect(f.sends).toBe(0);
});
it('does not match a saved answer to a changed question with a reused native question ID',async()=>{
  const f=fixture();const prompt=(await f.service.list(thread)).items[0];
  f.items.push({id:'native-answer',kind:'userMessage',role:'user',text:'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:prompt.questions![0].id,question:'另一道问题',answer:'A'}])+'</send_user_message_question_reply>',timestamp:null});
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'unanswered',answers:{}});
});
it('does not authorize ambiguous native item IDs reused in different turns',async()=>{
  const f=fixture();f.items.push({...f.items[0],turnId:'other-turn',asyncQuestions:[{title:'选一个方案',options:['A','B']}]});
  const view=await f.service.list(thread);
  expect(view.questionHistory!.map(item=>item.state)).toEqual(['unavailable','unavailable']);
  await expect(f.service.answer(thread,{requestId:view.questionHistory![0].id,answers:{[view.questionHistory![0].questions![0].id]:['A']}})).rejects.toMatchObject({status:409});
  expect(f.sends).toBe(0);
});
it('allows only the unanswered part of a multi-question history card to be submitted',async()=>{
  const f=fixture();f.items[0].asyncQuestions!.push({title:'文件名？',options:null});
  f.items.push({id:'native-answer',kind:'userMessage',role:'user',text:'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:'["request_user_input_async","call-native",0]',question:'选一个方案',answer:'A'}])+'</send_user_message_question_reply>',timestamp:null});
  const prompt=(await f.service.list(thread)).questionHistory![0];
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['B'],[prompt.questions![1].id]:['figure.png']}})).rejects.toMatchObject({status:400});
  await f.service.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![1].id]:['figure.png']}});
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'answered',answers:{[prompt.questions![0].id]:['A'],[prompt.questions![1].id]:['figure.png']}});
  expect(f.sends).toBe(1);
});
