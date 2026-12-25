import {prepareWordAssistance,wordReplyPrompt,readWordAssistance} from '../src/server/uw/word-assistance.js';
import {afterEach,it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {type ServerRpc, type RpcEvent} from '../src/server/agent-workbench/connection.js';
import {CodexServerStore} from '../src/server/agent-workbench/store.js';
import {CodexServerService} from '../src/server/agent-workbench/service.js';
const roots:string[]=[];const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const f of cleanup.splice(0))f();for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
function folder(){const p=mkdtempSync(join(tmpdir(),'codex-server-test-'));roots.push(p);return p;}
const model={id:'test',model:'test',displayName:'Test',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'},{reasoningEffort:'high'}]};
class FakeRpc implements ServerRpc {
 listeners=new Set<(e:RpcEvent)=>void>(); calls:{method:string;params:Record<string,unknown>}[]=[]; replies:unknown[]=[];
 turn=0;native='native-thread';history:unknown[]=[];
 onEvent(fn:(e:RpcEvent)=>void){this.listeners.add(fn);return()=>this.listeners.delete(fn);}
 emit(method:string,params:Record<string,unknown>){for(const fn of this.listeners)fn({method,params});}
 handler:((method:string)=>Promise<unknown>)|null=null;
 async request<T>(method:string,params:Record<string,unknown>={}):Promise<T>{
  this.calls.push({method,params});if(this.handler)return await this.handler(method) as T;
  if(method==='model/list')return {data:[model]} as T;
  if(method==='account/read')return {account:{type:'chatgpt',email:'private@example.com',accessToken:'secret'}} as T;
  if(method==='thread/start'||method==='thread/resume'||method==='thread/read')return {thread:{id:this.native,turns:this.history}} as T;
  if(method==='turn/start')return {turn:{id:'turn-'+(++this.turn),status:'inProgress',items:[]}} as T;
  return {} as T;
 }
 respond(id:string|number,result:unknown){this.replies.push({id,result});}
 reject(id:string|number,message:string){this.replies.push({id,error:message});}
 close(){}
}
async function setup(extra:Partial<ConstructorParameters<typeof CodexServerService>[0]>={}){const root=folder(),rpc=new FakeRpc(),store=new CodexServerStore(join(root,'server.sqlite'));
 const service=new CodexServerService({rpc,store,directory:root,projects:()=>[],...extra});cleanup.push(()=>service.close());await service.connect();return {root,rpc,store,service};}
async function idle(service:CodexServerService,id:string){await vi.waitFor(()=>expect(service.session(id).state).not.toBe('sending'));}
it.each([
 ['workspace','on-request','workspaceWrite'],
 ['full-access','never','dangerFullAccess'],
 ['read-only','on-request','readOnly'],
 [undefined,undefined,undefined]
] as const)('isolates the Word snapshot and receipt from subsequent %s turns',async(permissionMode,approvalPolicy,sandboxType)=>{
 const {service,rpc,root}=await setup({newSessionPermissionMode:permissionMode}),s=service.create({requestId:randomUUID(),title:'Word',projectId:null});
 const input={requestId:randomUUID(),revision:0,targetThreadId:s.id,note:'polish',paragraphs:[{id:'block:1',text:'Original text'}]};
 const folderName=join(root,'word-request');
 const doc={requestId:input.requestId,text:await prepareWordAssistance(folderName,input,true)};
 const word={note:input.note,prompt:wordReplyPrompt(input)};
 const reply=()=>readWordAssistance(folderName,service.wordReceipt.bind(service));
 const suggestions=[{id:'s',paragraphId:'block:1',before:'Original text',after:'Polished text'}];
 const output=JSON.stringify({suggestions});
 expect(word.prompt).toContain('Original text');
 expect(word.prompt).not.toContain(folderName);
 await service.sendDocument(s.id,doc,word);await service.sendDocument(s.id,doc,word);await idle(service,s.id);
 const turns=rpc.calls.filter(c=>c.method==='turn/start');
 expect(turns).toHaveLength(1);expect(turns[0].params).toMatchObject({environments:[],approvalPolicy:'never',sandboxPolicy:{type:'readOnly',networkAccess:false},input:[{type:'text',text:word.prompt}]});
 expect(service.session(s.id).messages[0].text).toBe('polish');
 for(const fn of rpc.listeners)fn({id:3,method:'item/commandExecution/requestApproval',params:{threadId:rpc.native,turnId:'turn-1'}});
 expect(service.session(s.id).pending).toEqual([]);expect(rpc.replies).toContainEqual({id:3,result:{decision:'decline'}});
 rpc.emit('item/agentMessage/delta',{threadId:rpc.native,turnId:'turn-1',itemId:'progress',delta:'partial'});
 expect(service.wordReceipt(s.id,doc.requestId)?.output).toBeUndefined();
 expect(await reply()).toMatchObject({status:'waiting'});
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-1',status:'completed',items:[{id:'result',type:'agentMessage',text:output}]}});
 expect(await reply()).toMatchObject({status:'ready',suggestions});
 service.send(s.id,{requestId:randomUUID(),text:'unrelated',model:'test',effort:'medium'});await idle(service,s.id);
 rpc.emit('turn/completed',{threadId:rpc.native,turn:{id:'turn-2',status:'completed',items:[{id:'other',type:'agentMessage',text:'different reply'}]}});
 expect(service.wordReceipt(s.id,doc.requestId)).toMatchObject({status:'completed',output});
 expect(await reply()).toMatchObject({status:'ready',suggestions});
 expect(service.wordReceipt(s.id,randomUUID())).toBeUndefined();
 const next=rpc.calls.filter(c=>c.method==='turn/start').at(-1)?.params;
 expect(next?.approvalPolicy).toBe(approvalPolicy);
 expect((next?.sandboxPolicy as {type?:string}|undefined)?.type).toBe(sandboxType);
 expect(next?.environments).toBeUndefined();
});
