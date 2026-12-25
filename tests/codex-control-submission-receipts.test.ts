import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {CodexQuestionDismissals} from '../src/server/codex-question-dismissals';
import {CodexControlSubmissionStore,withCodexControlSubmissions} from '../src/server/codex-control-submissions';
import type {CodexControlsPort} from '../src/server/codex-control-routes';
const thread='11111111-1111-4111-8111-111111111111',question='approval';
const controls=(answer:CodexControlsPort['answer']):CodexControlsPort=>({answer,list:async()=>{throw Error('recovery must not read all questions');},queue:async()=>{throw Error('unused');},actOnQueue:async()=>{throw Error('unused');}});
it('fences an exact submission before native work and recovers its durable acknowledgement without replay',async()=>{
 const store=new CodexQuestionDismissals(':memory:');let sends=0,finish!:()=>void;
 const service=withCodexControlSubmissions(controls(async()=>{sends++;await new Promise<void>(r=>{finish=r;});return {threadId:thread,requestId:question,status:'resolved'};}),store.submissions);
 const clientRequestId=randomUUID(),input={clientRequestId,requestId:question,decision:'allow'};
 try{
  const pending=service.answer(thread,input);
  expect(await service.submission!(thread,clientRequestId,question)).toMatchObject({status:'unknown'});
  await expect(service.answer(thread,input)).rejects.toMatchObject({status:503});expect(sends).toBe(1);
  finish();await pending;
  expect(await service.submission!(thread,clientRequestId,question)).toMatchObject({status:'resolved',questionId:question,clientRequestId});
  expect(await service.answer(thread,input)).toMatchObject({status:'resolved'});expect(sends).toBe(1);
  await expect(service.answer(thread,{...input,decision:'deny'})).rejects.toMatchObject({status:409});
  expect(await service.submission!(thread,clientRequestId,'other')).toMatchObject({status:'unknown'});
 }finally{store.close();}
});
it('retains unknown fences across restart and never stores answer text',async()=>{
 const root=mkdtempSync(join(tmpdir(),'control-receipt-')),path=join(root,'questions.sqlite'),clientRequestId=randomUUID();
 let store=new CodexQuestionDismissals(path),sends=0;
 try{
  const input={requestId:question,clientRequestId,answers:{q:['private answer must stay in native delivery only']}};
  let service=withCodexControlSubmissions(controls(async()=>{sends++;throw Error('lost response');}),store.submissions);
  await expect(service.answer(thread,input)).rejects.toThrow();store.close();store=new CodexQuestionDismissals(path);
  service=withCodexControlSubmissions(controls(async()=>{sends++;throw Error('must not resend');}),store.submissions);
  expect(await service.submission!(thread,clientRequestId,question)).toMatchObject({status:'unknown'});
  await expect(service.answer(thread,input)).rejects.toMatchObject({status:503});expect(sends).toBe(1);
  const {readFileSync}=await import('node:fs');expect(readFileSync(path).includes(Buffer.from('private answer'))).toBe(false);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
it('looks up the existing async delivery by question identity and preserves terminal failures',async()=>{
 const store=new CodexQuestionDismissals(':memory:'),clientRequestId=randomUUID();let status='accepted' as 'accepted'|'failed';
 const service=withCodexControlSubmissions(controls(async()=>({threadId:thread,requestId:'async:question',status:'pending'})),store.submissions,async()=>status);
 try{
  await service.answer(thread,{requestId:'async:question',clientRequestId,decision:'allow'});
  expect(await service.submission!(thread,clientRequestId,'async:question')).toMatchObject({status:'accepted'});
  status='failed';expect(await service.submission!(thread,clientRequestId,'async:question')).toMatchObject({status:'failed'});
 }finally{store.close();}
});
it('records ignore and restore acknowledgements under their own immutable submission IDs',async()=>{
 const store=new CodexQuestionDismissals(':memory:');let mutations=0;
 const base={...controls(async()=>{throw Error('unused');}),dismiss:async(_thread:string,input:{requestIds:string[];restore?:boolean})=>{mutations++;return {threadId:thread,nativePanel:'unsupported' as const,items:input.requestIds.map(requestId=>({requestId,status:input.restore?'restored' as const:'ignored' as const}))};}};
 const service=withCodexControlSubmissions(base,store.submissions),clientRequestId=randomUUID();
 try{
  const input={clientRequestId,requestIds:['async:first','async:second']};await service.dismiss!(thread,input);await service.dismiss!(thread,input);
  expect(mutations).toBe(1);expect(await service.submission!(thread,clientRequestId,'async:second')).toMatchObject({status:'resolved',action:'ignore',dismissStatus:'ignored'});
  await expect(service.dismiss!(thread,{...input,restore:true})).rejects.toMatchObject({status:409});
 }finally{store.close();}
});
it('recovers the exact closed question from a rejected concurrent answer',async()=>{
 const store=new CodexQuestionDismissals(':memory:'),clientRequestId=randomUUID();
 const service=withCodexControlSubmissions(controls(async()=>{throw Object.assign(Error('already answered'),{status:409,questionState:'answered'});}),store.submissions);
 try{
  await expect(service.answer(thread,{requestId:question,clientRequestId,decision:'allow'})).rejects.toMatchObject({status:409});
  expect(await service.submission!(thread,clientRequestId,question)).toMatchObject({status:'failed',questionState:'answered'});
  expect(await service.submission!(thread,clientRequestId,'other')).toMatchObject({status:'unknown'});
 }finally{store.close();}
});
it('keeps durable fences after many submissions and after completed receipts become old',async()=>{
 const db=new DatabaseSync(':memory:');let now=0,sends=0;
 const store=new CodexControlSubmissionStore(db,()=>now),first=randomUUID();
 const service=withCodexControlSubmissions(controls(async()=>{sends++;return {threadId:thread,requestId:question,status:'resolved'};}),store);
 const input={clientRequestId:first,requestId:question,decision:'allow'};
 try{
  await service.answer(thread,input);
  db.exec('BEGIN');
  for(let i=0;i<10001;i++)store.begin(thread,randomUUID(),[question],'answer',{i});
  db.exec('COMMIT');
  now=8*86400000;
  await service.answer(thread,{...input,clientRequestId:randomUUID()});
  await service.answer(thread,input);
  expect(sends).toBe(2);
  expect(store.lookup(thread,first,question).status).toBe('resolved');
 }finally{db.close();}
});
