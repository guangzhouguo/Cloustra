import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {CodexDeliveryStore} from '../src/server/codex-delivery';
import {CodexQuestionDismissals,type CodexQuestionDismissalsPort} from '../src/server/codex-question-dismissals';
import {expect,it} from 'vitest';
import {CodexAsyncQuestions} from '../src/server/codex-async-questions';
import type {SessionDetail,SessionItem} from '../src/shared/types';
import type {CodexDelivery} from '../src/shared/codex-sync';
const thread='11111111-1111-4111-8111-111111111111';
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
function fixture(dismissals:CodexQuestionDismissalsPort|undefined){
  const items:SessionItem[]=[{id:'source',turnId:'turn',turnStatus:'completed',kind:'agentMessage',role:'assistant',text:'',timestamp:null,asyncQuestions:[{title:'First?',options:['A','B']},{title:'Second?',options:null}]}];
  const receipts=new Map<string,CodexDelivery>();
  const gates:{read?:ReturnType<typeof deferred<void>>;entered?:ReturnType<typeof deferred<void>>;send?:ReturnType<typeof deferred<void>>;sending?:ReturnType<typeof deferred<void>>}={};
  let sends=0;
  const options={dismissals,adapter:{read:async(id:string)=>{gates.entered?.resolve();if(gates.read)await gates.read.promise;return {session:{id,archived:false},items,latestTurn:{id:'turn',status:'completed'}} as SessionDetail;}},receipts:{get:(id:string)=>receipts.get(id)??null,questionReplies:(id:string)=>[...receipts.values()].filter(receipt=>receipt.threadId===id)},delivery:{send:async(id:string,input:any)=>{sends++;gates.sending?.resolve();if(gates.send)await gates.send.promise;const delivery:CodexDelivery={...input,id:'receipt',threadId:id,status:'queued',queueId:'q',turnId:null,createdAt:'',updatedAt:'',error:null};receipts.set(input.requestId,delivery);return delivery;},queue:async()=>({threadId:thread,activeTurnId:null,canSteer:false,items:[]}),actOnQueue:async()=>{throw Error('must not mutate native queue');}}};
  return {items,options,gates,receipts,service:new CodexAsyncQuestions(options),get sends(){return sends;}};
}
function memoryStore(){const ignored=new Set<string>();return {has:(identity:unknown)=>ignored.has(JSON.stringify(identity)),ignore:(identity:unknown)=>{ignored.add(JSON.stringify(identity));},restore:(identity:unknown)=>{ignored.delete(JSON.stringify(identity));}};}
function nativeReply(items:SessionItem[],question:any){items.push({id:'reply-'+items.length,kind:'userMessage',role:'user',timestamp:null,text:'<send_user_message_question_reply>'+JSON.stringify([{questionItemId:question.id,question:question.question,answer:'A'}])+'</send_user_message_question_reply>'});}
it('ignores exact explicit IDs across browsers, preserves native records, and restores without sending',async()=>{
  const f=fixture(memoryStore());const original=structuredClone(f.items),prompt=(await f.service.list(thread)).questionHistory![0];
  expect(prompt).toMatchObject({state:'unanswered',canIgnore:true});
  const result=await f.service.dismiss(thread,{requestIds:[prompt.id,'unknown']});
  expect(result).toEqual({threadId:thread,nativePanel:'unsupported',items:[{requestId:prompt.id,status:'ignored'},{requestId:'unknown',status:'unavailable'}]});
  expect((await f.service.dismiss(thread,{requestIds:[prompt.id]})).items[0].status).toBe('ignored');
  const secondBrowser=new CodexAsyncQuestions(f.options);
  expect((await secondBrowser.list(thread)).questionHistory![0]).toMatchObject({state:'ignored',canIgnore:true});
  expect((await secondBrowser.list(thread)).items).toEqual([]);
  await expect(f.service.answer(thread,{requestId:prompt.id,answers:{}})).rejects.toMatchObject({status:409});
  expect((await secondBrowser.dismiss(thread,{requestIds:[prompt.id],restore:true})).items[0].status).toBe('restored');
  expect((await f.service.list(thread)).questionHistory![0].state).toBe('unanswered');
  expect(f.items).toEqual(original);expect(f.sends).toBe(0);
});
it('keeps stable ignore identity across partial replies, but real completed native replies win',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  await f.service.dismiss(thread,{requestIds:[prompt.id]});nativeReply(f.items,prompt.questions![0]);
  const partial=(await f.service.list(thread)).questionHistory![0];
  expect(partial.id).not.toBe(prompt.id);expect(partial.state).toBe('ignored');
  expect(partial.answers).toEqual({[prompt.questions![0].id]:['A']});
  expect((await f.service.dismiss(thread,{requestIds:[prompt.id],restore:true})).items[0].status).toBe('unavailable');
  expect((await f.service.dismiss(thread,{requestIds:[partial.id],restore:true})).items[0].status).toBe('restored');
  expect((await f.service.list(thread)).questionHistory![0].state).toBe('unanswered');
  await f.service.dismiss(thread,{requestIds:[partial.id]});
  nativeReply(f.items,prompt.questions![1]);
  const complete=(await f.service.list(thread)).questionHistory![0];
  expect(complete).toMatchObject({state:'answered',answerSource:'history',canIgnore:false});
  expect((await f.service.dismiss(thread,{requestIds:[complete.id],restore:true})).items[0].status).toBe('already-resolved');
});
it('binds ignores to thread, turn, source and full prompt fingerprint and leaves later arrivals alone',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  f.items.push({...f.items[0],id:'later'});
  await f.service.dismiss(thread,{requestIds:[prompt.id]});
  expect((await f.service.list(thread)).questionHistory!.map(x=>x.state)).toEqual(['ignored','unanswered']);
  expect((await f.service.list('22222222-2222-4222-8222-222222222222')).questionHistory![0].state).toBe('unanswered');
  f.items[0].asyncQuestions![1].title='Changed?';
  expect((await f.service.list(thread)).questionHistory![0].state).toBe('unanswered');
  f.items[0].asyncQuestions![1].title='Second?';f.items[0].turnId='another-turn';
  expect((await f.service.list(thread)).questionHistory![0].state).toBe('unanswered');
});
it('serializes an earlier answer through delivery before rejecting a concurrent ignore',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  f.gates.send=deferred();f.gates.sending=deferred();
  const answer=f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
  await f.gates.sending.promise;
  const ignore=f.service.dismiss(thread,{requestIds:[prompt.id]});
  f.gates.send.resolve();await answer;
  expect((await ignore).items[0].status).toBe('unavailable');
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'pending',canIgnore:false});expect(f.sends).toBe(1);
});
it('serializes an earlier ignore through validation so a concurrent answer cannot send afterward',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  f.gates.read=deferred();f.gates.entered=deferred();
  const ignore=f.service.dismiss(thread,{requestIds:[prompt.id]});await f.gates.entered.promise;
  const answer=f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
  f.gates.read.resolve();await ignore;
  await expect(answer).rejects.toMatchObject({status:409});expect(f.sends).toBe(0);
});

it('persists only identifiers, fingerprint and timestamp in a private database across restart',async()=>{
  const root=mkdtempSync(join(tmpdir(),'question-ignore-')),filename=join(root,'dismissals.sqlite');
  let store=new CodexQuestionDismissals(filename);
  try {
    const f=fixture(store),prompt=(await f.service.list(thread)).questionHistory![0];
    await f.service.dismiss(thread,{requestIds:[prompt.id]});store.close();store=new CodexQuestionDismissals(filename);
    const restarted=new CodexAsyncQuestions({...f.options,dismissals:store});
    expect((await restarted.list(thread)).questionHistory![0].state).toBe('ignored');
    expect(statSync(filename).mode&0o777).toBe(0o600);
    const db=new DatabaseSync(filename,{readOnly:true});
    try {
      const row=db.prepare('SELECT * FROM codex_question_dismissals').get()!;
      expect(Object.keys(row).sort()).toEqual(['fingerprint','ignoredAt','sourceItemId','threadId','turnId']);
      expect(JSON.stringify(row)).not.toContain('First?');expect(row.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    } finally {db.close();}
    await restarted.dismiss(thread,{requestIds:[prompt.id],restore:true});
    expect((await restarted.list(thread)).questionHistory![0].state).toBe('unanswered');
  } finally {store.close();rmSync(root,{recursive:true,force:true});}
});
it('native completion clears an outstanding receipt spinner and cannot be ignored',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  await f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
  for(const q of prompt.questions!)nativeReply(f.items,q);
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'answered',responding:false,canIgnore:false,answerSource:'history'});
});
it('allows hiding an uncertain answer without a queue acknowledgement, across devices, without resending',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  const answer={requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))};
  await f.service.answer(thread,answer);
  const receipt=[...f.receipts.values()][0];Object.assign(receipt,{status:'delivery_unknown',queueId:null,turnId:null,error:'送达待核实'});
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'pending',canIgnore:true});
  expect((await f.service.dismiss(thread,{requestIds:[prompt.id]})).items[0].status).toBe('ignored');
  const second=new CodexAsyncQuestions(f.options);
  expect((await second.list(thread)).questionHistory![0]).toMatchObject({state:'ignored',responding:false,deliveryStatus:'delivery_unknown'});
  await expect(second.answer(thread,answer)).rejects.toMatchObject({status:409});
  expect((await second.dismiss(thread,{requestIds:[prompt.id],restore:true})).items[0].status).toBe('restored');
  expect((await second.list(thread)).questionHistory![0]).toMatchObject({state:'pending',responding:true});
  await second.answer(thread,answer);expect(f.sends).toBe(1);
  await second.dismiss(thread,{requestIds:[prompt.id]});
  for(const q of prompt.questions!)nativeReply(f.items,q);
  expect((await second.list(thread)).questionHistory![0]).toMatchObject({state:'answered',answerSource:'history',canIgnore:false});
  expect(receipt.status).toBe('delivery_unknown');expect(f.sends).toBe(1);
});
it('does not advertise ignore on hosts without a dismissal store or on unavailable questions',async()=>{
  const old=fixture(undefined);expect((await old.service.list(thread)).questionHistory![0].canIgnore).toBeUndefined();
  await expect(old.service.dismiss(thread,{requestIds:['unknown']})).rejects.toMatchObject({status:503});
  const f=fixture(memoryStore());f.items[0].turnStatus='failed';
  const prompt=(await f.service.list(thread)).questionHistory![0];
  expect(prompt.canIgnore).toBe(false);
  expect((await f.service.dismiss(thread,{requestIds:[prompt.id]})).items[0].status).toBe('unavailable');
});

it.each(['queued','submitting','delivery_unknown'] as const)('keeps an earlier %s answer locked after a partial native reply rotates the request ID',async(status)=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  await f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
  [...f.receipts.values()][0].status=status;
  nativeReply(f.items,prompt.questions![0]);
  const partial=(await f.service.list(thread)).questionHistory![0];
  expect(partial.id).not.toBe(prompt.id);expect(partial).toMatchObject({state:'pending',canIgnore:false,responding:true});
  expect((await f.service.dismiss(thread,{requestIds:[partial.id]})).items[0].status).toBe('unavailable');
  nativeReply(f.items,prompt.questions![1]);
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'answered',responding:false,answerSource:'history'});
});
it('does not let a partial-reply receipt lock a different thread, source, or changed prompt',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  await f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
  nativeReply(f.items,prompt.questions![0]);
  expect((await f.service.list('22222222-2222-4222-8222-222222222222')).questionHistory![0]).toMatchObject({state:'unanswered',canIgnore:true});
  f.items.push({...f.items[0],id:'unrelated'});
  expect((await f.service.list(thread)).questionHistory![1]).toMatchObject({state:'unanswered',canIgnore:true});
  f.items[0].asyncQuestions![0].options=['Changed'];
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'unanswered',canIgnore:true});
  f.items[0].asyncQuestions![1].title='Different second?';
  expect((await f.service.list(thread)).questionHistory![0]).toMatchObject({state:'unanswered',canIgnore:true});
});

it('finds prior async receipts beyond capped lists without enumerating question subsets',async()=>{
  const store=new CodexDeliveryStore(':memory:');
  try {
    const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
    await f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['A']]))});
    const receipt=[...f.receipts.values()][0];
    for(let i=0;i<110;i++)store.create('other-thread',{requestId:'other-'+i,text:'ordinary'});
    store.create(thread,{requestId:receipt.requestId,text:receipt.text});store.update(receipt.requestId,{status:'queued'});
    for(let i=0;i<60;i++)store.create(thread,{requestId:'later-'+i,text:'ordinary'});
    expect(store.pending()).toHaveLength(100);
    expect(store.pending().some(item=>item.requestId===receipt.requestId)).toBe(false);
    expect(store.list(thread).some(item=>item.requestId===receipt.requestId)).toBe(false);
    const scoped=store.questionReplies(thread);
    expect(scoped.map(item=>item.requestId)).toEqual([receipt.requestId]);
    nativeReply(f.items,prompt.questions![0]);
    let gets=0;
    const service=new CodexAsyncQuestions({...f.options,receipts:{get:id=>{gets++;return store.get(id);},questionReplies:id=>store.questionReplies(id)}});
    expect((await service.list(thread)).questionHistory![0]).toMatchObject({state:'pending',canIgnore:false});
    expect(gets).toBeLessThanOrEqual(3);
  } finally {store.close();}
});

it('preserves a real partial native answer over a conflicting outstanding Butler receipt',async()=>{
  const f=fixture(memoryStore()),prompt=(await f.service.list(thread)).questionHistory![0];
  await f.service.answer(thread,{requestId:prompt.id,answers:Object.fromEntries(prompt.questions!.map(q=>[q.id,['B']]))});
  nativeReply(f.items,prompt.questions![0]);
  const partial=(await f.service.list(thread)).questionHistory![0];
  expect(partial.answers).toEqual({[prompt.questions![0].id]:['A'],[prompt.questions![1].id]:['B']});
  expect(partial).toMatchObject({state:'pending',canIgnore:false});
});
