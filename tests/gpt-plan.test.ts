import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import {GptPlanService,executionPlanSchema,type PlanBackend} from '../src/server/orchestration/gpt-plan.js';
import {GptPlanAuth,planRemoteRoutes} from '../src/server/orchestration/gpt-plan-auth.js';
import {planMcpRoute} from '../src/server/orchestration/gpt-plan-mcp.js';
import {gptPlanBackend} from '../src/server/orchestration/gpt-plan-backend.js';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import type {GptExecutionPlan,GptPlanResult} from '../src/shared/gpt-plan.js';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
const plan:GptExecutionPlan={version:1,title:'比较方案',objective:'根据提供的文字比较 A 和 B',target:{kind:'text',expert:'deepseek'},steps:[{id:'compare',instruction:'比较两个方案',dependsOn:[]}],acceptance:['提供结论']};
function fixture(){const dir=mkdtempSync(join(tmpdir(),'butler-plan-')),children=new Map<string,GptPlanResult>(),requests=new Map<string,string>();
 const backend:PlanBackend={profiles:()=>[{id:'allowed',label:'已登记项目',digest:'a'.repeat(64)}],prepare:vi.fn((_p,key)=>{if(requests.has(key))return requests.get(key)!;const id=randomUUID();requests.set(key,id);children.set(id,{taskId:id,kind:'text',status:'ready',active:false,canStart:true,canCancel:true,cancelPending:false,answer:null,digest:null,acceptance:null,startedAt:null,finishedAt:null,usage:[],usageComplete:false,changes:[],changesTruncated:false,tests:[],message:null});return id;}),findPrepared:(_p,key)=>requests.get(key)??null,result:(_p,id)=>children.get(id)!,action:vi.fn(async(_p,id,a)=>{const d=children.get(id)!;if(a==='start')Object.assign(d,{status:'running',active:true,canStart:false});if(a==='cancel')Object.assign(d,{status:'cancelled',active:false,canCancel:false});}),accept:vi.fn(async()=>{})};
 let s=new GptPlanService(dir,backend);s.configure({text:true,profileIds:['allowed'],maxTasksPerDay:5});const owner=s.owner();
 cleanup.push(async()=>{await s.close();rmSync(dir,{recursive:true,force:true});});return {dir,backend,owner,children,requests,get s(){return s;},token:()=>JSON.parse(readFileSync(s.credentialPath,'utf8')).token,async reopen(){await s.close();s=new GptPlanService(dir,backend);}};
}
it('validates ordered dependencies and refuses arbitrary commands, paths and unknown contract scopes',async()=>{
 const f=fixture();expect(()=>executionPlanSchema.parse({...plan,shell:'rm -rf'})).toThrow();expect(()=>executionPlanSchema.parse({...plan,steps:[{id:'a',instruction:'x',dependsOn:['b']},{id:'b',instruction:'x',dependsOn:['a']}]})).toThrow();
 await expect(f.s.submit({requestId:randomUUID(),plan:{...plan,target:{kind:'code',profileId:'other',profileDigest:'a'.repeat(64)}}},f.owner)).rejects.toThrow('PLAN_PROFILE_DENIED');
 await expect(f.s.submit({requestId:randomUUID(),plan:{...plan,target:{kind:'code',profileId:'allowed',profileDigest:'b'.repeat(64)}}},f.owner)).rejects.toThrow('PLAN_CONTRACT_CHANGED');expect(f.backend.prepare).not.toHaveBeenCalled();
});
it('persists plan and child identity; replay after restart never starts another DSH task',async()=>{
 const f=fixture(),requestId=randomUUID(),first=await f.s.submit({requestId,plan},f.owner);await f.reopen();expect(await f.s.submit({requestId,plan},f.owner)).toEqual(first);expect(f.backend.prepare).toHaveBeenCalledTimes(1);expect(f.backend.action).toHaveBeenCalledTimes(1);
 await expect(f.s.submit({requestId,plan:{...plan,objective:'changed'}},f.owner)).rejects.toThrow('PLAN_REQUEST_CONFLICT');
});
it('handles child creation ACK loss without creating again; cancellation survives restart',async()=>{
 const f=fixture(),prepare=f.backend.prepare;f.backend.prepare=(p,key)=>{prepare(p,key);throw Error('ACK lost');};const p=await f.s.submit({requestId:randomUUID(),plan},f.owner);expect(p.result?.status).toBe('ready');expect(f.children.size).toBe(1);await f.reopen();
 const requestId=randomUUID();await f.s.action(p.id,{requestId,action:'cancel'},f.owner);await f.reopen();const cancelled=await f.s.action(p.id,{requestId,action:'cancel'},f.owner);expect(cancelled.cancelled).toBe(true);expect(cancelled.result?.status).toBe('cancelled');expect(f.children.size).toBe(1);expect(f.backend.action).toHaveBeenCalledTimes(1);
});
it('does not replay unknown execution and records failed dispatch until explicit recovery',async()=>{
 const f=fixture();f.backend.action=vi.fn(async(_p,id)=>{Object.assign(f.children.get(id)!,{status:'unknown',active:false,canStart:false});throw Error('unknown');});const p=await f.s.submit({requestId:randomUUID(),plan},f.owner);await f.reopen();
 expect(f.s.detail(p.id).result?.status).toBe('unknown');await expect(f.s.action(p.id,{requestId:randomUUID(),action:'continue'},f.owner)).rejects.toThrow('PLAN_RECOVERY_REQUIRED');await expect(f.s.revise({planId:p.id,requestId:randomUUID(),expectedRevision:1,reason:'retry',plan},f.owner)).rejects.toThrow('PLAN_REVISION_BLOCKED');expect(f.backend.action).toHaveBeenCalledTimes(1);
});
it('allows bounded revisions after completion while preserving old results and checking scope/quota',async()=>{
 const f=fixture(),p=await f.s.submit({requestId:randomUUID(),plan},f.owner),oldId=p.result!.taskId;Object.assign(f.children.get(oldId)!,{status:'completed',active:false,answer:'first result'});
 const revised=await f.s.revise({planId:p.id,requestId:randomUUID(),expectedRevision:1,reason:'补充比较',plan:{...plan,objective:'比较并说明限制'}},f.owner);expect(revised.revisions).toHaveLength(2);expect(f.children.get(oldId)?.answer).toBe('first result');expect(revised.result?.taskId).not.toBe(oldId);
 await expect(f.s.revise({planId:p.id,requestId:randomUUID(),expectedRevision:1,reason:'stale',plan},f.owner)).rejects.toThrow('PLAN_REVISION_BLOCKED');
 f.s.configure({text:true,profileIds:[],maxTasksPerDay:1});const owner=f.s.owner();await f.s.submit({requestId:randomUUID(),plan},owner);await expect(f.s.submit({requestId:randomUUID(),plan},owner)).rejects.toThrow('PLAN_DAILY_LIMIT');expect(()=>f.s.detail(p.id,owner)).toThrow('PLAN_NOT_FOUND');
});
it('OAuth requires local consent, S256 and exact callback; codes are one-use and grant revocation invalidates tokens',async()=>{
 const f=fixture(),auth=new GptPlanAuth(f.dir,'https://example.test/api/gpt-plan-bridge','http://127.0.0.1:4327/',f.s);cleanup.push(async()=>auth.close());const redirect='https://chatgpt.com/connector/oauth/test';
 expect(()=>auth.register({redirect_uris:['https://evil.test/callback']})).toThrow();const c=auth.register({redirect_uris:[redirect]}),verifier=randomBytes(32).toString('base64url');const id=auth.begin({client_id:c.client_id,redirect_uri:redirect,response_type:'code',state:'opaque',ui_locales:'zh-CN',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
 expect(auth.pending()).toHaveLength(1);const u=new URL(auth.approve(id).redirectUrl);expect(u.searchParams.get('state')).toBe('opaque');const input={grant_type:'authorization_code',client_id:c.client_id,redirect_uri:redirect,code:u.searchParams.get('code'),code_verifier:verifier};
 expect(()=>auth.exchange({...input,code_verifier:'z'.repeat(43)})).toThrow('PLAN_INVALID_GRANT');const token=auth.exchange(input).access_token;expect(auth.authorize(token)).toBe(f.owner);expect(()=>auth.exchange(input)).toThrow('PLAN_INVALID_GRANT');f.s.revoke();expect(()=>auth.authorize(token)).toThrow();expect(()=>f.s.authorize(f.token())).toThrow();
});
it('MCP is authenticated, bounded and exposes no acceptance or arbitrary existing-task API',async()=>{
 const f=fixture(),app=express();app.use((_q,res,next)=>{res.locals.accessMode='local';next();});app.use('/mcp',planMcpRoute(f.s));const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>server.close(()=>r())));const url='http://127.0.0.1:'+(server.address() as any).port+'/mcp';
 const call=async(method:string,params:unknown,token=f.token())=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});expect((await call('tools/list',{},'wrong')).status).toBe(401);const list=await(await call('tools/list',{})).json();expect(list.result.tools.map((t:any)=>t.name)).toEqual(['get_execution_capabilities','submit_plan','get_execution_status','revise_plan','continue_execution','reconcile_execution','cancel_execution']);
 const capabilities=await(await call('tools/call',{name:'get_execution_capabilities',_meta:{progressToken:'native-client',owner:'untrusted'}})).json();expect(capabilities.result.isError).toBeUndefined();expect(JSON.parse(capabilities.result.content[0].text).scope.text).toBe(true);
 const submitted=await(await call('tools/call',{name:'submit_plan',arguments:{requestId:randomUUID(),plan},_meta:{progressToken:2}})).json();expect(submitted.result.isError).toBeUndefined();const p=JSON.parse(submitted.result.content[0].text);expect(p.result.status).toBe('running');const foreign=await(await call('tools/call',{name:'get_execution_status',arguments:{planId:randomUUID()}})).json();expect(foreign.result.isError).toBe(true);
});
it('dispatches a structured plan through the actual DSH leader integration, without treating instructions as shell',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-plan-dsh-'));const driver=vi.fn(async(c:any)=>{c.dispatched();c.received({sessionId:c.id,completed:true,toolCalls:0,usage:[],text:JSON.stringify({action:'finish',message:'DSH 已处理用户提供的比较材料。'})});});
 const smart=new SmartTaskService({dataDir:join(dir,'smart'),model:'test',host:{capabilities:()=>({available:true})} as any,credential:async()=> 'test',leader:{driver}}),service=new GptPlanService(join(dir,'plan'),gptPlanBackend(smart));cleanup.push(async()=>{await service.close();await smart.close();rmSync(dir,{recursive:true,force:true});});service.configure({text:true,profileIds:[],maxTasksPerDay:2});const p=await service.submit({requestId:randomUUID(),plan},service.owner());await smart.waitForIdle();const done=service.detail(p.id);expect(done.result?.status).toBe('completed');expect(done.result?.answer).toContain('DSH');expect(driver).toHaveBeenCalledTimes(2);expect(smart.findCreated(done.revisions[0].prepareRequestId)).toBe(done.result?.taskId);
});

it('keeps code dispatch behind the frozen preview and DSH product boundary',async()=>{
 const profile={id:'code',label:'固定合同',digest:'a'.repeat(64)};const code:any={leader:{},capabilities:()=>({profiles:[profile]}),preview:vi.fn(()=>({id:'preview',contractHash:'b'.repeat(64),profileDigest:profile.digest})),create:vi.fn(()=>({id:'child'})),action:vi.fn(async()=>{}),findCreated:()=> 'child'};
 const backend=gptPlanBackend({} as any,code);const p:GptExecutionPlan={...plan,target:{kind:'code',profileId:'code',profileDigest:profile.digest}};
 expect(backend.prepare(p,'request')).toBe('child');expect(code.create.mock.calls[0][0]).toEqual({requestId:'request',previewId:'preview',contractHash:'b'.repeat(64)});await backend.action(p,'child','start','start-id');expect(code.action).toHaveBeenCalledWith('child',{requestId:'start-id',action:'execute'});
 code.preview.mockReturnValue({id:'new-preview',profileDigest:'c'.repeat(64)});expect(()=>backend.prepare(p,'other-request')).toThrow('PLAN_CONTRACT_CHANGED');expect(code.create).toHaveBeenCalledTimes(1);
});
