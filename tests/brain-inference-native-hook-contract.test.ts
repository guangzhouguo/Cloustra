import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {NativeLocalInferenceIngress,nativeLocalInferenceArgs} from '../src/server/brain-inference/native-local-ingress';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {InferenceJobs} from '../src/server/brain-inference/jobs';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';

// Qualification probe, not a workaround: public hooks must not be treated as
// the mandatory gate in the collaboration-building body. All commands and
// login state are test-owned; the installed application is never modified.
it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION==='1').each([
 {name:'explicit denial',exit:2,toolRuns:false},
 {name:'hook failure',exit:1,toolRuns:true},
])('qualifies the installed native hook boundary: $name',async({exit,toolRuns})=>{
 const executable=process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE!;expect(executable&&existsSync(executable)).toBeTruthy();
 const root=mkdtempSync(join(tmpdir(),'cloustra-native-ingress-')),receiver=join(root,'receiver'),home=join(receiver,'home');mkdirSync(home,{recursive:true});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen(),bridges:OwnerInferenceBridge[]=[],jobs:InferenceJobs[]=[],seen:[any[],any[]]=[[],[]];
 const history='original history '+randomUUID(),instruction='Keep the original instruction '+randomUUID();
 let rpc:CodexServerConnection|undefined;
 const source=async(index:0|1)=>{
  const accountId=randomUUID(),hostId=randomUUID(),brainId=randomUUID();
  const head=new InferenceJobs({directory:join(root,'head-'+index),authorize:async()=>{},stream:async(_actor,input)=>{
   const body=input as any;seen[index].push(body);
   let item:any={id:'msg_'+randomUUID(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixed native fixture completed.',annotations:[]}]};
   if(index===1&&seen[1].length===1){
    const flatten=(tools:any[],prefix=''):any[]=>tools.flatMap(t=>t.type==='namespace'?flatten(t.tools,prefix+t.name+'.'):[{...t,wireName:prefix+t.name}]);
    const tool=flatten(body.tools).find(t=>t.name==='exec_command');expect(tool).toBeDefined();
    item={id:'fc_native',type:'function_call',call_id:'native_file',name:tool.wireName,arguments:JSON.stringify({cmd:'printf native-receiver > transport.txt',workdir:receiver,yield_time_ms:1000}),status:'completed'};
   }
   const response={id:'resp_'+randomUUID(),object:'response',model:'gpt-5.4',status:'completed',created_at:Math.floor(Date.now()/1000),output:[item],usage:{input_tokens:10,output_tokens:10,total_tokens:20}};
   const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',...(item.type==='message'?{content:[]}:{arguments:''})}},item.type==='message'?{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text}:{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
   return new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
  }});jobs.push(head);
  const envelope=(v:any)=>({accountId,hostId,brainId,sessionId:v.sessionId,agent:v.agent,sourceRevision:v.sourceRevision,requestId:v.requestId});
  const bridge=new OwnerInferenceBridge({directory:join(receiver,'source-'+index),pollMs:2,authorize:async()=>{},call:async(op,v)=>op==='submit'?head.submit(envelope(v),v.body):op==='poll'?head.poll(envelope(v),v.after):head.cancel(envelope(v))});bridges.push(bridge);await bridge.listen();
  return bridge.bind({sessionId:'original-session',agent:'codex',sourceRevision:index+1,invocationId:randomUUID(),model:'gpt-5.4'});
 };
 try{
  const connections=await Promise.all([source(0),source(1)]);let selected=0,disconnections=0;
  const hookCommand="printf hook-ran > '"+join(receiver,'hook.txt').replaceAll("'","'\\''")+"'; printf source-guard-denied >&2; exit "+exit;
  const env={...process.env,CODEX_HOME:home};for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_FEDERATION_RULE_ID','OPENAI_IDENTITY_TOKEN_FILE','OPENAI_WORKLOAD_IDENTITY_CONTEXT'])delete (env as NodeJS.ProcessEnv)[key];
  rpc=new CodexServerConnection({executable:()=>executable,env,systemProxy:()=>undefined,args:['app-server','--listen','stdio://',...nativeLocalInferenceArgs(base),'-c','cli_auth_credentials_store="file"','-c','features.hooks=true','-c','hooks.PreToolUse=[{hooks=[{type="command",command='+JSON.stringify(hookCommand)+'}]}]']});
  await rpc.request('account/login/start',{type:'apiKey',apiKey:'fixture-native-login'});
  const authHash=()=>createHash('sha256').update(readFileSync(join(home,'auth.json'))).digest('hex');const originalAuth=authHash();
  let original:any=await rpc.request('thread/start',{cwd:receiver,model:'gpt-5.4',modelProvider:'openai',approvalPolicy:'on-request',sandbox:'workspace-write',baseInstructions:instruction});
  const catalog:any=await rpc.request('hooks/list',{threadId:original.thread.id});const hook=catalog.data[0].hooks[0];
  original=await rpc.request('thread/start',{cwd:receiver,model:'gpt-5.4',modelProvider:'openai',approvalPolicy:'on-request',sandbox:'workspace-write',baseInstructions:instruction,config:{'hooks.state':{[hook.key]:{trusted_hash:hook.currentHash}}}});
  const trusted:any=await rpc.request('hooks/list',{threadId:original.thread.id});
  expect(trusted.data[0].hooks[0].trustStatus).toBe('trusted');
  rpc.onEvent(event=>{
   if(event.method==='$disconnected')disconnections++;
   if(event.method==='turn/started'&&event.params.threadId===original.thread.id){const turn=event.params.turn as any;ingress.bind({threadId:original.thread.id,turnId:turn.id,connection:connections[selected],assertActive:async()=>{}});}
  });
  const turn=async(text:string)=>{
   let off=()=>{},timer:ReturnType<typeof setTimeout>|undefined;
   const done=new Promise<any>((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Native fixture timed out')),30000);off=rpc!.onEvent(e=>{if(e.method==='turn/completed'&&e.params.threadId===original.thread.id)resolve(e.params.turn);});});
   try{await rpc!.request('turn/start',{threadId:original.thread.id,input:[{type:'text',text,text_elements:[]}]});const result=await done;expect(result.status).toBe('completed');ingress.revoke(original.thread.id,result.id);}finally{off();clearTimeout(timer);}
  };
  await turn(history);selected=1;await turn('Continue with the same local tools.');
  expect(disconnections).toBe(0);expect(authHash()).toBe(originalAuth);
  expect(seen[0]).toHaveLength(1);expect(seen[1]).toHaveLength(2);expect(JSON.stringify(seen[1][0])).toContain(history);expect(JSON.stringify(seen[1][0])).toContain(instruction);
  expect(seen[1][1].input.some((v:any)=>v.type==='function_call_output'&&v.call_id==='native_file')).toBe(true);
  expect(readFileSync(join(receiver,'hook.txt'),'utf8')).toBe('hook-ran');
  expect(existsSync(join(receiver,'transport.txt'))).toBe(toolRuns);
  if(toolRuns)expect(readFileSync(join(receiver,'transport.txt'),'utf8')).toBe('native-receiver');
  else expect(JSON.stringify(seen[1][1].input)).toContain('source-guard-denied');
  expect(existsSync(join(root,'head-1','transport.txt'))).toBe(false);
  const resumed:any=await rpc.request('thread/resume',{threadId:original.thread.id,excludeTurns:true});
  for(const key of ['cwd','model','modelProvider','approvalPolicy','approvalsReviewer','sandbox'])expect(resumed[key]).toEqual(original[key]);
  expect(resumed.thread.id).toBe(original.thread.id);
 }finally{rpc?.close();await ingress.close();for(const bridge of bridges)await bridge.close();for(const head of jobs)await head.close();await new Promise(r=>setTimeout(r,150));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
},45000);
