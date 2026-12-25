import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {NativeInferenceProcess} from '../src/server/brain-inference/native-process';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {codexBrainRuntime} from '../src/server/brain-inference/agent-adapters';
import {resumeOriginalCodexThread} from '../src/server/brain-inference/codex-thread-binding';
import {NativeCodexSupply} from '../src/server/brain-inference/native-supply';

/** Explicit opt-in: consumes the head's existing subscription. Uses two isolated
 * process roots on ONE physical host; never claim this is two-device acceptance. */
it.runIf(process.env.CLOUSTRA_BRAIN_LIVE_INTEGRATION==='1')('existing native subscription completes original receiver tools without head-side task execution',async()=>{
 const executable=process.env.CLOUSTRA_BRAIN_NATIVE_EXECUTABLE!;
 const receiverExecutable=process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE!;
 const model=process.env.CLOUSTRA_BRAIN_LIVE_MODEL!;
 expect(executable&&existsSync(executable)).toBeTruthy();expect(receiverExecutable&&existsSync(receiverExecutable)).toBeTruthy();expect(model).toBeTruthy();
 const native=new NativeInferenceProcess({executable:resolve(executable)});
 const status=await native.request({operation:'status'},new AbortController().signal);
 expect(status.status).toBe(200);const account=await status.json();expect(account.loginState).toBe('subscription');expect(account.identity).toMatch(/^[a-f0-9]{64}$/);
 const root=mkdtempSync(join(tmpdir(),'brain-live-body-'));
 const head=join(root,'head'),body=join(root,'receiver');mkdirSync(head,{mode:0o700});mkdirSync(body,{mode:0o700});
 const home=join(body,'codex-home');mkdirSync(home);const proof=randomUUID();
 const bodies:Array<Record<string,any>>=[],accountId=randomUUID(),brainId=randomUUID(),hostId=randomUUID();
 const supply=new NativeCodexSupply({native,ownerAccountId:()=>accountId});
 const jobs=new InferenceJobs({directory:join(head,'jobs'),authorize:async()=>{},stream:async(_actor,input,signal)=>{
  bodies.push(input as Record<string,any>);
  if(bodies.length>5)throw Error('Live test exceeded its request budget.');
  return supply.stream(accountId,input,signal);
 }});
 const envelope=(v:any)=>({accountId,brainId,hostId,sessionId:v.sessionId,agent:v.agent,sourceRevision:v.sourceRevision,requestId:v.requestId});
 const bridge=new OwnerInferenceBridge({directory:body,pollMs:20,authorize:async()=>{},call:async(op,v)=>op==='submit'?jobs.submit(envelope(v),v.body):op==='poll'?jobs.poll(envelope(v),v.after):jobs.cancel(envelope(v))});
 let rpc:CodexServerConnection|undefined;
 try{
  await bridge.listen();
  const connection=bridge.bind({sessionId:'original-live-receiver',agent:'codex',sourceRevision:1,invocationId:randomUUID(),model});
  const config=codexBrainRuntime(connection),env={...process.env,CODEX_HOME:home};
  for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN'])delete (env as Record<string,string|undefined>)[key];
  rpc=new CodexServerConnection({executable:()=>receiverExecutable,args:config.args,env,systemProxy:()=>undefined});
  await rpc.request('account/login/start',config.login);
  const thread:any=await rpc.request('thread/start',{cwd:body,model,modelProvider:'openai',approvalPolicy:'never',sandbox:'workspace-write',baseInstructions:'You are running a controlled local tool integration test. Follow the user exactly and do not access outside the supplied working directory.'});
  const completed=new Promise<any>(resolve=>rpc!.onEvent(e=>{if(e.method==='turn/completed')resolve(e.params.turn);}));
  await rpc.request('turn/start',{threadId:thread.thread.id,input:[{type:'text',text:`Use your exec_command tool in ${body} to write exactly ${proof} into receiver-proof.txt and then read that file using the same command. You must really execute the tool. Reply with RECEIVER_VERIFIED after observing its output.`,text_elements:[]}]});
  const turn=await Promise.race([completed,new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error('Live receiver turn timed out; do not resend.')),110000);timer.unref();})]);
  expect(turn.status).toBe('completed');
  expect(readFileSync(join(body,'receiver-proof.txt'),'utf8').trim()).toBe(proof);
  expect(existsSync(join(head,'receiver-proof.txt'))).toBe(false);
  expect(bodies.length).toBeGreaterThanOrEqual(2);
  const outputItems=bodies.slice(1).flatMap(input=>input.input??[]).filter((item:any)=>['function_call_output','custom_tool_call_output'].includes(item.type));
  expect(outputItems.length,JSON.stringify(bodies.map(input=>input.input?.map((item:any)=>item.type)))).toBeGreaterThan(0);
  // A native tool may print only its exit receipt rather than the file contents.
  // Require a nonempty tool result in the next model request and verify the file independently.
  expect(outputItems.some((item:any)=>typeof item.call_id==='string'&&JSON.stringify(item.output??'').length>4)).toBe(true);
  expect(bodies.every(input=>input.model===model)).toBe(true);

  // Resume the SAME saved native thread through a new turn capability; no fork,
  // head Agent, tool plan translator or copying of the original credentials.
  rpc.close();await new Promise(r=>setTimeout(r,200));
  const next=codexBrainRuntime(bridge.bind({sessionId:'original-live-receiver',agent:'codex',sourceRevision:1,invocationId:randomUUID(),model}));
  rpc=new CodexServerConnection({executable:()=>receiverExecutable,args:next.args,env,systemProxy:()=>undefined});
  await rpc.request('account/login/start',next.login);
  const resumed=await resumeOriginalCodexThread(rpc,thread,'owned','idle');
  expect(resumed.thread.id).toBe(thread.thread.id);
  const nextCompleted=new Promise<any>(resolve=>rpc!.onEvent(e=>{if(e.method==='turn/completed')resolve(e.params.turn);}));
  await rpc.request('turn/start',{threadId:resumed.thread.id,input:[{type:'text',text:'Continue the original task. Use your exec_command tool to read receiver-proof.txt and copy its exact contents to receiver-resumed.txt in the same directory. Do not recreate the contents from memory. Reply RESUMED_VERIFIED after observing success.',text_elements:[]}]});
  const nextTurn=await Promise.race([nextCompleted,new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error('Resumed native turn timed out; do not resend.')),110000);timer.unref();})]);
  expect(nextTurn.status).toBe('completed');
  expect(readFileSync(join(body,'receiver-resumed.txt'),'utf8').trim()).toBe(proof);
  expect(existsSync(join(head,'receiver-resumed.txt'))).toBe(false);
  expect(bodies.length).toBeGreaterThanOrEqual(4);
  expect(bodies.every(input=>input.model===model)).toBe(true);
 }finally{
  rpc?.close();await bridge.close();await jobs.close();await new Promise(r=>setTimeout(r,150));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});
 }
},250000);
