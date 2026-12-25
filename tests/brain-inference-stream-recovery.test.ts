import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {requestOwnerInferenceHub} from '../src/server/brain-inference/hub';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{for(const done of cleanup.splice(0).reverse())await done();});
const connector={origin:'https://fixture.invalid',basePath:'/computers/00000000-0000-0000-0000-000000000001',secret:'fixture'};
const frame='event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}\n\n';
async function fixture(send:typeof fetch,now?:()=>number){
 const directory=mkdtempSync(join(tmpdir(),'stream-recovery-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const bridge=new OwnerInferenceBridge({directory,pollMs:1,now,authorize:async()=>{},call:(operation,input,signal)=>requestOwnerInferenceHub(connector,operation,input,send,signal)});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:'original',agent:'codex-native',invocationId:randomUUID(),sourceRevision:3,model:'fixture'});
 return (input:unknown='original turn')=>fetch(connection.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+connection.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input})});
}
it('keeps the native response open while a timed-out submission reaches the host and its receipt becomes available',async()=>{
 let submits=0,polls=0;const ids=new Set<string>(),cursors:number[]=[];
 const request=await fixture(async(_url,init)=>{
  const {operation,input}=JSON.parse(String(init?.body));ids.add(input.requestId);
  if(operation==='submit'){submits++;throw new DOMException('Timed out','TimeoutError');}
  polls++;cursors.push(input.after);
  if(polls<=2)return Response.json({error:'主机尚不支持消息存储，请先更新主机。'},{status:503});
  return Response.json({id:'original-job',state:'completed',events:[{cursor:1,data:Buffer.from(frame).toString('base64')}],cursor:1,hasMore:false});
 });
 const response=await request();expect(response.status).toBe(200);expect(await response.text()).toBe(frame);
 expect(submits).toBe(1);expect(polls).toBe(3);expect(ids.size).toBe(1);expect(cursors).toEqual([0,0,0]);
});
it('resumes receipt reads from the last cursor without replaying events after a temporary transport interruption',async()=>{
 let submits=0,polls=0;const cursors:number[]=[];
 const first='event: response.created\ndata: {"type":"response.created"}\n\n';
 const request=await fixture(async(_url,init)=>{
  const {operation,input}=JSON.parse(String(init?.body));
  if(operation==='submit'){submits++;return Response.json({id:'job',state:'streaming',events:[{cursor:1,data:Buffer.from(first).toString('base64')}],cursor:1,hasMore:false});}
  polls++;cursors.push(input.after);
  if(polls===1)throw new TypeError('fetch failed',{cause:Object.assign(Error(),{code:'ECONNRESET'})});
  return Response.json({id:'job',state:'completed',events:[{cursor:2,data:Buffer.from(frame).toString('base64')}],cursor:2,hasMore:false});
 });
 const response=await request();expect(response.status).toBe(200);expect(await response.text()).toBe(first+frame);
 expect(submits).toBe(1);expect(cursors).toEqual([1,1]);
});
it.each([403,409,429])('does not hide an actual permission, source or rate-limit rejection (%i)',async status=>{
 let polls=0;
 const request=await fixture(async(_url,init)=>{const {operation}=JSON.parse(String(init?.body));if(operation==='submit')throw Error('lost');polls++;return Response.json({error:'denied'},{status});});
 const response=await request();expect(response.status).toBe(status);await response.text();expect(polls).toBe(1);
});
it('bounds recovery of an unavailable receipt and never resubmits the model request',async()=>{
 let now=0,submits=0,polls=0;
 const request=await fixture(async(_url,init)=>{const {operation}=JSON.parse(String(init?.body));if(operation==='submit'){submits++;throw Error('lost');}polls++;now+=16000;return Response.json({error:'unavailable'},{status:503});},()=>now);
 const response=await request();expect(response.status).toBe(504);await response.text();expect(submits).toBe(1);expect(polls).toBe(38);
});
it('recovers after 45 seconds without turning temporary receipt failures into a native reconnect',async()=>{
 let now=0,polls=0;
 const ids=new Set<string>();let submits=0;
 const request=await fixture(async(_url,init)=>{const {operation,input}=JSON.parse(String(init?.body));ids.add(input.requestId);if(operation==='submit'){submits++;throw Error('lost');}polls++;now+=15000;if(polls<4)return Response.json({error:'unavailable'},{status:503});return Response.json({id:'job',state:'completed',events:[{cursor:1,data:Buffer.from(frame).toString('base64')}],cursor:1,hasMore:false});},()=>now);
 const response=await request();expect(response.status).toBe(200);expect(await response.text()).toBe(frame);expect(submits).toBe(1);expect(polls).toBe(4);expect(ids.size).toBe(1);
});
it('expires a receipt read at the actual response deadline, even when that late read succeeds',async()=>{
 let now=0;
 const request=await fixture(async(_url,init)=>{const {operation}=JSON.parse(String(init?.body));if(operation==='submit')throw Error('lost');now+=600001;return Response.json({id:'job',state:'completed',events:[{cursor:1,data:Buffer.from(frame).toString('base64')}],cursor:1,hasMore:false});},()=>now);
 const response=await request();expect(response.status).toBe(504);expect(await response.text()).not.toContain('response.completed');
});
it('keeps a progressing response open beyond ten minutes and resumes its cursor after a 45-second interruption',async()=>{
 let now=0,polls=0;const cursors:number[]=[];
 const first='event: response.created\ndata: {}\n\n';
 const request=await fixture(async(_url,init)=>{
  const {operation,input}=JSON.parse(String(init?.body));
  if(operation==='submit')return Response.json({id:'job',state:'streaming',events:[{cursor:1,data:Buffer.from(first).toString('base64')}],cursor:1,hasMore:false});
  polls++;cursors.push(input.after);now+=polls<=3?15000:240000;
  if(polls<=3)return Response.json({error:'unavailable'},{status:503});
  const completed=polls===6;
  return Response.json({id:'job',state:completed?'completed':'streaming',events:[{cursor:input.after+1,data:Buffer.from(completed?frame:first).toString('base64')}],cursor:input.after+1,hasMore:false});
 },()=>now);
 const response=await request();expect(await response.text()).toBe(first.repeat(3)+frame);expect(now).toBeGreaterThan(600000);expect(cursors).toEqual([1,1,1,1,2,3]);
});
it('recovers the previous request receipt before admitting tool continuation without replaying the prior generation',async()=>{
 let phase='first',previousPolls=0,submits=0,now=0;const ids:string[]=[];
 const request=await fixture(async(_url,init)=>{
  const {operation,input}=JSON.parse(String(init?.body));
  if(operation==='submit'){submits++;ids.push(input.requestId);if(submits===1)throw Error('lost');return Response.json({id:'next-job',state:'completed',events:[{cursor:1,data:Buffer.from(frame).toString('base64')}],cursor:1,hasMore:false});}
  if(phase==='first')return Response.json({error:'rate limit'},{status:429});
  previousPolls++;now+=15000;
  expect(input.requestId).toBe(ids[0]);expect(input.after).toBe(Number.MAX_SAFE_INTEGER);
  if(previousPolls<=3)return Response.json({error:'unavailable'},{status:503});
  return Response.json({id:'old-job',state:'completed',events:[],cursor:1,hasMore:false});
 },()=>now);
 await (await request([{role:'user',content:'first'}])).text();phase='next';
 const response=await request([{role:'user',content:'first'},{type:'function_call_output',call_id:'tool',output:'done'}]);
 expect(response.status).toBe(200);expect(await response.text()).toBe(frame);expect(previousPolls).toBe(4);expect(submits).toBe(2);expect(new Set(ids).size).toBe(2);
});
it('preserves an explicit submit denial instead of treating it as a lost acknowledgement',async()=>{
 let polls=0;
 const request=await fixture(async(_url,init)=>{const {operation}=JSON.parse(String(init?.body));if(operation==='poll')polls++;return Response.json({error:'denied'},{status:403});});
 const response=await request();expect(response.status).toBe(403);await response.text();expect(polls).toBe(0);
});
it('aborts an in-flight receipt read when its native reader disconnects',async()=>{
 let markPolling!:()=>void;const polling=new Promise<void>(r=>markPolling=r);let markAborted!:()=>void;const aborted=new Promise<void>(r=>markAborted=r);
 const directory=mkdtempSync(join(tmpdir(),'stream-cancel-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const bridge=new OwnerInferenceBridge({directory,pollMs:1,authorize:async()=>{},call:async(op,_input,signal)=>{
  if(op==='submit')return {id:'job',state:'streaming',events:[{cursor:1,data:Buffer.from('event: response.created\ndata: {}\n\n').toString('base64')}],cursor:1,hasMore:false};
  markPolling();return new Promise((_,reject)=>{signal?.addEventListener('abort',()=>{markAborted();reject(signal.reason);},{once:true});});
 }});await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'original',agent:'codex-native',invocationId:randomUUID(),sourceRevision:3,model:'fixture'});
 const response=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
 const reader=response.body!.getReader();await reader.read();await polling;await reader.cancel();
 expect(await Promise.race([aborted.then(()=>true),new Promise(r=>setTimeout(()=>r(false),100))])).toBe(true);
});
