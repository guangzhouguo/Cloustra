import {receiverLaunch} from '../src/server/brain-inference/receiver';
import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {NativeInferenceProcess} from '../src/server/brain-inference/native-process';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {codexBrainRuntime} from '../src/server/brain-inference/agent-adapters';

/** Fixed model fixture, NOT evidence of an actual subscription model call.
 * The receiving Codex and its original shell executor are real installed binaries. */
it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION==='1')('native process boundary returns tool calls to the original receiver Agent without executing them on the head',async()=>{
 const root=mkdtempSync(join(tmpdir(),'brain-native-loop-'));
 const head=join(root,'head'),body=join(root,'receiver');mkdirSync(head,{mode:0o700});mkdirSync(body,{mode:0o700});
 const home=join(body,'codex-home');mkdirSync(home);
 const path=join(head,'fixed-model.cjs');
 writeFileSync(path,`
 const {randomUUID}=require('node:crypto');let text='';
 const flatten=(items,prefix='')=>items.flatMap(t=>t.type==='namespace'?flatten(t.tools,prefix+t.name+'.'):[{...t,wireName:prefix+t.name}]);
 process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>{
  const request=JSON.parse(text).body;const done=request.input.some(v=>v.type==='function_call_output');
  const tool=flatten(request.tools).find(t=>t.name==='exec_command');
  const item=done?{id:'msg_1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'The receiver completed its tool.',annotations:[]}]}:
   {id:'fc_1',type:'function_call',call_id:'native_tool_1',name:tool.wireName,arguments:JSON.stringify({cmd:"printf '%s' receiver-only > native-receiver.txt",workdir:${JSON.stringify(body)},yield_time_ms:1000}),status:'completed'};
  const response={id:'resp_'+randomUUID(),object:'response',model:'gpt-5.4',status:'completed',created_at:Math.floor(Date.now()/1000),output:[item],usage:{input_tokens:10,output_tokens:10,total_tokens:20}};
  const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',...(done?{content:[]}:{arguments:''})}},
   done?{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text}:{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments},
   {type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
  process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n');
  for(const event of events)process.stdout.write('event: '+event.type+'\\ndata: '+JSON.stringify(event)+'\\n\\n');
 });`);
 const native=new NativeInferenceProcess({executable:process.execPath,args:[path]});
 const seen:unknown[]=[],accountId=randomUUID(),brainId=randomUUID(),hostId=randomUUID();
 const jobs=new InferenceJobs({directory:join(head,'jobs'),authorize:async()=>{},stream:async(_actor,body,signal)=>{seen.push(body);return native.request({operation:'responses',expectedIdentity:'a'.repeat(64),body},signal);}});
 const envelope=(v:any)=>({accountId,brainId,hostId,sessionId:v.sessionId,agent:v.agent,sourceRevision:v.sourceRevision,requestId:v.requestId});
 const bridge=new OwnerInferenceBridge({directory:body,pollMs:2,authorize:async()=>{},call:async(op,v)=>op==='submit'?jobs.submit(envelope(v),v.body):op==='poll'?jobs.poll(envelope(v),v.after):jobs.cancel(envelope(v))});
 let rpc:CodexServerConnection|undefined;
 try{
  await bridge.listen();
  const connection=bridge.bind({sessionId:'original-receiver-session',agent:'codex',sourceRevision:1,invocationId:randomUUID(),model:'gpt-5.4'});
  const config=codexBrainRuntime(connection),executable=process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE!;expect(executable&&existsSync(executable)).toBeTruthy();
  rpc=new CodexServerConnection({...receiverLaunch({kind:'cli',executable},config.args),env:{...process.env,CODEX_HOME:home},systemProxy:()=>undefined});
  await rpc.request('account/login/start',config.login);
  const first:any=await rpc.request('thread/start',{cwd:body,model:'gpt-5.4',modelProvider:'openai',approvalPolicy:'never',sandbox:'workspace-write'});
  const completed=new Promise<any>(resolve=>rpc!.onEvent(e=>{if(e.method==='turn/completed')resolve(e.params.turn);}));
  await rpc.request('turn/start',{threadId:first.thread.id,input:[{type:'text',text:'Run the fixture file tool on this receiver.',text_elements:[]}]});
  expect((await completed).status).toBe('completed');
  expect(readFileSync(join(body,'native-receiver.txt'),'utf8')).toBe('receiver-only');
  expect(existsSync(join(head,'native-receiver.txt'))).toBe(false);
  expect(seen).toHaveLength(2);
  expect((seen[1] as any).input.some((v:any)=>v.type==='function_call_output')).toBe(true);
 }finally{rpc?.close();await bridge.close();await jobs.close();await new Promise(r=>setTimeout(r,150));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
},30000);
