import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {NativeLocalInferenceIngress} from '../src/server/brain-inference/native-local-ingress';

const cleanups:Array<()=>unknown>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
const done='event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';

it.each([true,false])('ends a saved capacity SSE error on every reconnect without resubmitting (inProcess=%s)',async inProcess=>{
 const directory=mkdtempSync(join(tmpdir(),'host-capacity-'));cleanups.push(()=>rmSync(directory,{recursive:true,force:true}));
 const envelope={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID()};let calls=0;
 const overloaded='data: {"type":"error","error":{"code":"server_is_overloaded","message":"upstream private details"}}\n\n';
 const jobs=new InferenceJobs({directory:join(directory,'host'),authorize:async()=>{},stream:async()=>{calls++;return new Response(calls===1?overloaded:done);}});cleanups.push(()=>jobs.close());
 const bridge=new OwnerInferenceBridge({directory:join(directory,'caller'),pollMs:1,authorize:async()=>{},call:async(op,v)=>{
  const e={...envelope,sessionId:v.sessionId,agent:v.agent,invocationId:v.invocationId,sourceRevision:1,requestId:v.requestId};
  return op==='submit'?jobs.submit(e,v.body,true):jobs.poll(e,v.after??0,true);
 }});await bridge.listen();cleanups.push(()=>bridge.close());
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());const threadId=randomUUID();
 const bind=(turnId:string)=>{const connection=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),model:'fixture',sourceRevision:1});ingress.bind({threadId,turnId,connection,assertActive:async()=>{},...(inProcess?{respond:bridge.respond.bind(bridge,connection.apiKey)}:{})});};
 const send=(turnId:string)=>fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'fixture',input:'same input'})});
 bind('first');
 for(let attempt=0;attempt<6;attempt++){const r=await send('first');expect(r.status).toBe(400);const text=await r.text();expect(text).toContain('繁忙');expect(text).not.toContain('upstream private details');}
 expect(calls).toBe(1);bind('next');const r=await send('next');expect(await r.text()).toBe(done);expect(calls).toBe(2);
});

it.each([true,false])('preserves prior output but stops a split capacity event from an older host (inProcess=%s)',async inProcess=>{
 const directory=mkdtempSync(join(tmpdir(),'host-capacity-partial-'));cleanups.push(()=>rmSync(directory,{recursive:true,force:true}));
 const prior='data: {"type":"response.output_text.delta","delta":"已收到的内容"}\n\n';
 const error='data: {"type":"response.failed","response":{"error":{"code":"server_is_overloaded"}}}\n\n';
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);let submits=0;
 const bridge=new OwnerInferenceBridge({directory,pollMs:0,authorize:async()=>{},call:async(op,v)=>{
  if(op==='submit'){submits++;return {id:'saved',state:'streaming',cursor:1,events:[{cursor:1,data:Buffer.from(prior).toString('base64')}]};}
  await gate;
  if(v.after===1)return {id:'saved',state:'streaming',cursor:2,events:[{cursor:2,data:Buffer.from(error.slice(0,45)).toString('base64')}]};
  return {id:'saved',state:'failed',cursor:3,events:[{cursor:3,data:Buffer.from(error.slice(45)).toString('base64')}]};
 }});await bridge.listen();cleanups.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:'fixture',agent:'codex-native',invocationId:randomUUID(),model:'fixture',sourceRevision:1});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId:'fixture',turnId:'turn',connection,assertActive:async()=>{},...(inProcess?{respond:bridge.respond.bind(bridge,connection.apiKey)}:{})});
 const response=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':'fixture','x-codex-turn-metadata':'{"turn_id":"turn"}'},body:'{"model":"fixture"}'});
 const reader=response.body!.getReader();const chunks:Uint8Array[]=[(await reader.read()).value!];release();for(;;){const chunk=await reader.read();if(chunk.done)break;chunks.push(chunk.value);}
 const text=Buffer.concat(chunks).toString();expect(text.startsWith(prior)).toBe(true);
 // response.incomplete is terminal in the pinned Codex protocol, unlike an unclassified error event.
 const events=text.split('\n').filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5)));
 expect(events.at(-1)).toMatchObject({type:'response.incomplete',response:{incomplete_details:{reason:expect.stringContaining('繁忙')},error:{code:'native_model_overloaded'}}});
 expect(text).not.toContain('"code":"server_is_overloaded"');expect(submits).toBe(1);
});

it.each([
 ['owned host',false,true,'native_request_uncertain',503],['shared host',true,true,'native_request_uncertain',503],
 ['owned HTTP bridge',false,false,'native_request_uncertain',503],['shared HTTP bridge',true,false,'native_request_uncertain',503],
 ...[408,415,507].flatMap(status=>[true,false].map(inProcess=>['provider '+status,true,inProcess,'native_upstream_rejected',status] as const)),
] as const)('ends a stopped result without retrying a dead job and accepts a new turn (%s)',async(_name,shared,inProcess,code,status)=>{
 const directory=mkdtempSync(join(tmpdir(),'host-terminal-'));
 cleanups.push(()=>rmSync(directory,{recursive:true,force:true}));
 const fixed={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID(),
  ...(shared?{sharedHost:{poolId:randomUUID(),providerAccountId:randomUUID(),authorizationId:randomUUID(),consumerEpoch:'consumer',providerEpoch:'provider'}}:{})};
 let modelCalls=0;
 const jobs=new InferenceJobs({directory:join(directory,'host'),authorize:async()=>{},stream:async()=>{
  modelCalls++;
  return modelCalls===1?Response.json({error:{code}},{status}):new Response(done,{headers:{'Content-Type':'text/event-stream'}});
 }});
 cleanups.push(()=>jobs.close());
 const requestIds=new Set<string>(),jobIds=new Set<string>();
 const bridge=new OwnerInferenceBridge({directory:join(directory,'caller'),pollMs:1,authorize:async()=>{},call:async(op,v)=>{
  const envelope={...fixed,sessionId:v.sessionId,agent:v.agent,invocationId:v.invocationId,sourceRevision:v.sourceRevision,requestId:v.requestId};
  requestIds.add(v.requestId);
  const result=op==='submit'?await jobs.submit(envelope,v.body,true):await jobs.poll(envelope,v.after??0,true);
  jobIds.add(result.id);return result;
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();
 cleanups.push(()=>ingress.close());
 const threadId=randomUUID();
 const bind=(turnId:string)=>{
  const connection=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),model:'fixture',sourceRevision:1});
  ingress.bind({threadId,turnId,connection,assertActive:async()=>{},...(inProcess?{respond:bridge.respond.bind(bridge,connection.apiKey)}:{})});
 };
 const send=(turnId:string)=>fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'fixture',input:[{role:'user',content:'original input'}],stream:true})});
 bind('first');
 for(let attempt=0;attempt<2;attempt++){
  const response=await send('first');
  // Codex treats 400 as terminal; 503 would cause five retries of the old job.
  expect(response.status).toBe(400);
  const body=await response.text();
  if(code==='native_upstream_rejected'){expect(body).toContain('HTTP '+status);expect(body).toContain('已被拒绝');}
  else{expect(body).toContain('结果未确认');expect(body).not.toContain('已被拒绝');}
 }
 expect(modelCalls).toBe(1);expect(requestIds.size).toBe(1);expect(jobIds.size).toBe(1);
 expect(jobs.state([...jobIds][0]).state).toBe('unknown');
 bind('next');
 const response=await send('next');expect(response.status).toBe(200);expect(await response.text()).toBe(done);
 expect(modelCalls).toBe(2);
});

it('does not replay partial events from a stopped request on reconnect',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'host-partial-'));
 cleanups.push(()=>rmSync(directory,{recursive:true,force:true}));
 let submits=0;
 const partial='event: response.created\ndata: {"type":"response.created","response":{"id":"partial"}}\n\n';
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op)=>{
  if(op==='submit')submits++;
  return {id:'stopped',state:'unknown',cursor:1,hasMore:false,events:[{cursor:1,data:Buffer.from(partial).toString('base64')}],failure:{code:'native_stream_interrupted',status:503}};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:'original',agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 for(let n=0;n<2;n++){
  const response=await fetch(connection.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+connection.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain('response.created');
 }
 expect(submits).toBe(1);
});
