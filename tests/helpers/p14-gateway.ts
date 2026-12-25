import { OrchestrationStore } from '../../src/server/orchestration/store.js';
import { defaultGatewayContract } from '../../src/server/orchestration/gateway-contract.js';
import { DeepSeekChatAdapter, type DeepSeekOptions } from '../../src/server/orchestration/deepseek-adapter.js';
export function p14Fixture(filename=':memory:'){
 const store=new OrchestrationStore(filename),contract=defaultGatewayContract(),run=store.createRun({objective:'Compute 17+25; main independently doubles the result',coordinationPolicy:'adaptive-v1',gatewayContract:contract});
 const lease=store.acquireLease(run.id,'owner',300000),main=store.schedule(lease,[],[{dedupeKey:'main',role:'main',input:'main'}])[0];store.claimCommand(lease,main.id);store.bindThread(lease,main.id,'main-thread');store.beginSubmission(lease,main.id);store.ackCommand(lease,main.id,'main-turn');
 const scope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:main.id};store.planRun(scope,{requestId:'plan',mode:'delegated',reason:'independent worker check',acceptance:'42 and 84',ownWork:'independent double'});const task=store.delegate(scope,{requestId:'delegate',taskKey:'sum',capability:'analysis',instruction:'Compute 17+25',acceptance:'42 with arithmetic evidence'});store.finishCommand(lease,main.id,{status:'completed',text:JSON.stringify({status:'waiting',summary:'delegated'})});
 const command=store.schedule(lease,[],[{dedupeKey:'worker',role:'worker',taskId:task.id,input:'Compute 17+25; JSON with taskId '+task.id+', attempt 1, answer and evidence.'}])[0];store.claimCommand(lease,command.id);
 const workerScope={...scope,commandId:command.id};
 const options:DeepSeekOptions={store,scope:workerScope,contract,commandId:command.id,clientMessageId:command.clientMessageId,input:command.input,credential:async()=>'unit-secret'};
 const body={id:'provider-response-1',model:'deepseek-flash',choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({taskId:task.id,attempt:1,answer:'42',evidence:'17+25=42'})}}],usage:{prompt_tokens:10,prompt_cache_hit_tokens:2,completion_tokens:5,total_tokens:15}};
 const adapter=(overrides:Partial<DeepSeekOptions>={})=>new DeepSeekChatAdapter({...options,fetch:async()=>new Response(JSON.stringify(body),{status:200}),...overrides});
 async function dispatch(a:DeepSeekChatAdapter){await a.start();await a.prepareSubmission();const threadId=await a.createThread();store.bindThread(lease,command.id,threadId);store.beginSubmission(lease,command.id);return a.runTurn({commandId:command.id,clientMessageId:command.clientMessageId,threadId,input:command.input,outputSchema:{type:'object'}},turnId=>{store.ackCommand(lease,command.id,turnId);});}
 return {store,contract,run,lease,task,command,workerScope,body,adapter,dispatch};
}
