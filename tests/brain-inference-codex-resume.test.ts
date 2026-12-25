import {receiverLaunch} from '../src/server/brain-inference/receiver';
import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {codexBrainRuntime} from '../src/server/brain-inference/agent-adapters';
import {resumeOriginalCodexThread} from '../src/server/brain-inference/codex-thread-binding';

// Real installed engine, fixed model events. Tests a saved *idle* original thread
// after its owned process exits, not a live desktop-owned shared connection.
it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION==='1')('resumes the original saved thread on a new source and preserves history, instructions, cwd and approvals',async()=>{
 const executable=process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE!;
 expect(executable&&existsSync(executable)).toBeTruthy();
 const root=mkdtempSync(join(tmpdir(),'brain-resume-')),body=join(root,'receiver'),home=join(body,'codex-home');
 mkdirSync(home,{recursive:true,mode:0o700});
 const seen:[any[],any[]]=[[],[]],bridges:OwnerInferenceBridge[]=[],jobsList:InferenceJobs[]=[];
 let rpc:CodexServerConnection|undefined;
 const marker='original-history-'+randomUUID(),instruction='Preserve original instruction '+randomUUID();
 const text=(value:string)=>({id:'msg_'+randomUUID(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:value,annotations:[]}]});
 const flatten=(tools:any[],prefix=''):any[]=>tools.flatMap(t=>t.type==='namespace'?flatten(t.tools,prefix+t.name+'.'):[{...t,wireName:prefix+t.name}]);
 const source=async(index:0|1)=>{
  const accountId=randomUUID(),brainId=randomUUID(),hostId=randomUUID();
  const jobs=new InferenceJobs({directory:join(root,'head-'+index),authorize:async()=>{},stream:async(_actor,input)=>{
   const request=input as any;seen[index].push(request);
   let item:any=text(index===0?'First source completed.':'New source completed.');
   if(index===1&&seen[1].length===1){
    const tool=flatten(request.tools).find(t=>t.name==='exec_command');expect(tool).toBeDefined();
    item={id:'fc_resume',type:'function_call',call_id:'resume_tool',name:tool.wireName,arguments:JSON.stringify({cmd:"printf '%s' resumed-original > resumed.txt",workdir:body,yield_time_ms:1000}),status:'completed'};
   }
   const response={id:'resp_'+randomUUID(),object:'response',model:'gpt-5.4',status:'completed',created_at:Math.floor(Date.now()/1000),output:[item],usage:{input_tokens:10,output_tokens:10,total_tokens:20}};
   const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',...(item.type==='message'?{content:[]}:{arguments:''})}},item.type==='message'?{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text}:{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
   return new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
  }});jobsList.push(jobs);
  const envelope=(v:any)=>({accountId,brainId,hostId,sessionId:v.sessionId,agent:v.agent,sourceRevision:v.sourceRevision,requestId:v.requestId});
  const bridge=new OwnerInferenceBridge({directory:join(body,'source-'+index),pollMs:2,authorize:async()=>{},call:async(op,v)=>op==='submit'?jobs.submit(envelope(v),v.body):op==='poll'?jobs.poll(envelope(v),v.after):jobs.cancel(envelope(v))});
  await bridge.listen();bridges.push(bridge);
  const binding=bridge.bind({sessionId:'same-cloustra-session',agent:'codex',sourceRevision:index+1,invocationId:randomUUID(),model:'gpt-5.4'}),config=codexBrainRuntime(binding);
  const env={...process.env,CODEX_HOME:home};for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN'])delete (env as NodeJS.ProcessEnv)[key];
  rpc=new CodexServerConnection({...receiverLaunch({kind:'cli',executable},config.args),env,systemProxy:()=>undefined});
  await rpc.request('account/login/start',config.login);
  return rpc;
 };
 const turn=async(connection:CodexServerConnection,threadId:string,value:string)=>{
  let unsubscribe=()=>{};
  const completion=new Promise<any>(resolve=>{unsubscribe=connection.onEvent(e=>{if(e.method==='turn/completed'&&e.params.threadId===threadId)resolve(e.params.turn);});});
  try{await connection.request('turn/start',{threadId,input:[{type:'text',text:value,text_elements:[]}]});expect((await completion).status).toBe('completed');}finally{unsubscribe();}
 };
 try{
  const first=await source(0);
  const started:any=await first.request('thread/start',{cwd:body,model:'gpt-5.4',modelProvider:'openai',approvalPolicy:'on-request',sandbox:'workspace-write',baseInstructions:instruction});
  await turn(first,started.thread.id,marker);
  first.close();await new Promise(r=>setTimeout(r,200));
  const second=await source(1);
  const resumed=await resumeOriginalCodexThread(second,started,'owned','idle');
  expect(resumed.thread.id).toBe(started.thread.id);
  expect(resumed.modelProvider).toBe(started.modelProvider);
  expect(resumed.cwd).toBe(started.cwd);
  expect(resumed.approvalPolicy).toEqual(started.approvalPolicy);
  expect(resumed.sandbox).toEqual(started.sandbox);
  await turn(second,resumed.thread.id,'Continue with the original file tool.');
  expect(seen[0]).toHaveLength(1);expect(seen[1]).toHaveLength(2);
  expect(JSON.stringify(seen[1][0].input)).toContain(marker);
  expect(JSON.stringify(seen[1][0])).toContain(instruction);
  expect(seen[1][1].input.some((item:any)=>item.type==='function_call_output'&&item.call_id==='resume_tool')).toBe(true);
  expect(readFileSync(join(body,'resumed.txt'),'utf8')).toBe('resumed-original');
  expect(existsSync(join(root,'head-1','resumed.txt'))).toBe(false);
 }finally{rpc?.close();for(const bridge of bridges)await bridge.close();for(const jobs of jobsList)await jobs.close();await new Promise(r=>setTimeout(r,150));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
},45000);
