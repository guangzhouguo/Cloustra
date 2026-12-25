import {it,expect,vi} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import {nativeLocalInferenceArgs} from '../src/server/brain-inference/native-local-ingress';

// Actual installed engine, isolated history and a fixed loopback model fixture.
// No real subscription request, user account, or live native process is used.
it.runIf(process.env.CLOUSTRA_BRAIN_AGENT_INTEGRATION==='1')('applies saved permissions on consecutive turns of the same real native Server thread',async()=>{
 const root=mkdtempSync(join(tmpdir(),'server-permissions-native-')),home=join(root,'home');mkdirSync(home);
 const model=createServer((req,res)=>{req.resume();req.on('end',()=>{
  const item={id:'msg_'+randomUUID(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Fixture response.',annotations:[]}]};
  const response={id:'resp_'+randomUUID(),object:'response',model:'gpt-5.4',status:'completed',created_at:Math.floor(Date.now()/1000),output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
  const events=[{type:'response.created',response:{...response,status:'in_progress',output:[]}},{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},{type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'Fixture response.'},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}];
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''));
 });});await new Promise<void>(resolve=>model.listen(0,'127.0.0.1',resolve));
 const port=(model.address() as {port:number}).port,env={...process.env,CODEX_HOME:home};
 for(const k of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','CLOUSTRA_SOURCE_AUTHORIZE_URL','CLOUSTRA_SOURCE_CAPABILITY'])delete (env as NodeJS.ProcessEnv)[k];
 const rpc=new CodexServerConnection({executable:()=>process.env.CLOUSTRA_CODEX_FIXTURE_EXECUTABLE!,env,systemProxy:()=>undefined,args:['app-server','--listen','stdio://',...nativeLocalInferenceArgs(`http://127.0.0.1:${port}/v1`),'-c','cli_auth_credentials_store="file"']});
 let service:CodexServerService|undefined;
 try{
  await rpc.request('account/login/start',{type:'apiKey',apiKey:'local-permissions-fixture'});
  service=new CodexServerService({rpc,store:new CodexServerStore(join(root,'server.sqlite')),directory:root,projects:()=>[],inferenceCatalog:async()=>({connected:true,account:'apiKey',error:'',models:[{id:'gpt-5.4',name:'Fixture',defaultEffort:'low',efforts:['low'],isDefault:true}]})});
  await service.connect();const s=service.create({requestId:randomUUID(),title:'Native policy',projectId:null});let native:string|null=null;
  for(const [permissionMode,approvalPolicy,type] of [['full-access','never','dangerFullAccess'],['read-only','on-request','readOnly'],['workspace','on-request','workspaceWrite']] as const){
   service.settings(s.id,{model:'gpt-5.4',effort:'low',permissionMode});service.send(s.id,{requestId:randomUUID(),text:'Return the fixture response.',model:'gpt-5.4',effort:'low'});
   await vi.waitFor(()=>expect(service!.session(s.id).state).toBe('completed'),{timeout:15000});
   const current=service.session(s.id);native??=current.nativeThreadId;expect(current.nativeThreadId).toBe(native);
   const policy:any=await rpc.request('thread/resume',{threadId:native,excludeTurns:true});expect(policy.approvalPolicy).toBe(approvalPolicy);expect(policy.sandbox.type).toBe(type);
  }
 }finally{service?.close();rpc.close();model.closeAllConnections();await new Promise<void>(resolve=>model.close(()=>resolve()));rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50});}
},60000);
