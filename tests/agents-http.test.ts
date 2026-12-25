import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { Store } from '../src/server/store';
import { MobileAccess } from '../src/server/mobile-access';
import { CodexAdapter } from '../src/server/adapters/codex';
import { AgentStore } from '../src/server/agents/store';
import { HarnessSupervisor } from '../src/server/agents/supervisor';
import { HandoffService } from '../src/server/agents/handoffs';
import type { AgentActor } from '../src/shared/agents';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0))await c();});
async function fixture(enabled=true){
 const dir=mkdtempSync(join(tmpdir(),'agents-http-')),state=new Store(join(dir,'state.sqlite')),store=new AgentStore(join(dir,'agents.sqlite')),mobile=new MobileAccess({dataDir:dir});
 mobile.configure({host:'agents.example.ts.net',ownerLogin:'owner@example.test'});
 store.setEnabled(enabled);
 const authorized=(actor:AgentActor)=>store.enabled()&&store.canWrite(actor)&&(actor==='local'||mobile.isSessionValid(actor.slice(7)));
 const harness=new HarnessSupervisor(store,{projectRoot:dir,dataDir:dir,model:()=> 'deepseek-v4-flash',configured:()=>true,authorized,factory:async()=>({run:async()=> 'safe answer',close:async()=>{}})});
 let sends=0;
 const service=new HandoffService(store,harness,{status:async()=>({state:'ready',canSend:true,reason:''}),assertTarget:async()=>{},submit:async()=>{sends++;throw Error('not connected');},receipt:()=>null},authorized);
 const app=createApp({agents:service,store:state,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),runtime:{send:async input=>state.createTask(input).task,stop:async()=>{},close:async()=>{}},projectRoot:dir,dataDir:dir,token:'test-csrf',credentialConfigured:true,mobileAccess:mobile});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await service.close();await harness.close();store.close();state.close();rmSync(dir,{recursive:true,force:true});});
 const remote={host:'agents.example.ts.net',origin:'https://agents.example.ts.net','tailscale-user-login':'owner@example.test'};
 function req(path:string,body?:unknown,headers:Record<string,string>={}) {return new Promise<{status:number;data:any}>((resolve,reject)=>{const request=httpRequest(`http://127.0.0.1:${port}${path}`,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json','x-butler-token':'test-csrf',...headers}},res=>{const chunks:Buffer[]=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode!,data:JSON.parse(Buffer.concat(chunks).toString())}));});request.on('error',reject);request.end(body===undefined?undefined:JSON.stringify(body));});}
 function pair(){const p=mobile.pair(mobile.createCode().code,'test phone');return {id:p.session.id,headers:{...remote,cookie:`__Host-butler-session=${p.token}`}};}
 return {req,pair,mobile,store,harness,service,remote,get sends(){return sends;}};
}
it('denies unpaired access and defaults a paired device to read-only',async()=>{const f=await fixture();expect((await f.req('/api/agents/capabilities',undefined,f.remote)).status).toBe(401);const d=f.pair();expect((await f.req('/api/agents/capabilities',undefined,d.headers)).data.canWrite).toBe(false);expect((await f.req('/api/harness/sessions',{requestId:randomUUID(),title:'test'},d.headers)).status).toBe(403);expect(f.sends).toBe(0);});
it('requires local CSRF-protected grants and rejects remote self-escalation',async()=>{const f=await fixture(),d=f.pair(),path=`/api/agents/devices/${d.id}/permissions`;expect((await f.req(path,{write:true},d.headers)).status).toBe(403);expect((await f.req(path,{write:true},{'x-butler-token':''})).status).toBe(403);expect((await f.req(path,{write:true})).status).toBe(200);expect((await f.req('/api/agents/capabilities',undefined,d.headers)).data.canWrite).toBe(true);});
it('enforces session ownership, request replay and write permission on every call',async()=>{const f=await fixture(),a=f.pair(),b=f.pair();for(const d of [a,b])await f.req(`/api/agents/devices/${d.id}/permissions`,{write:true});const input={requestId:randomUUID(),title:'mine'},s=await f.req('/api/harness/sessions',input,a.headers);expect(s.status).toBe(201);expect((await f.req('/api/harness/sessions',input,a.headers)).data.id).toBe(s.data.id);expect((await f.req(`/api/harness/sessions/${s.data.id}`,undefined,b.headers)).status).toBe(404);expect((await f.req(`/api/harness/sessions/${s.data.id}/messages`,{requestId:randomUUID(),text:'hello',model:'evil'},a.headers)).status).toBe(400);await f.req(`/api/agents/devices/${a.id}/permissions`,{write:false});expect((await f.req(`/api/harness/sessions/${s.data.id}/messages`,{requestId:randomUUID(),text:'hello'},a.headers)).status).toBe(403);});
it('revokes event reads along with pairing and never starts a model from a GET',async()=>{const f=await fixture(),d=f.pair();await f.req(`/api/agents/devices/${d.id}/permissions`,{write:true});const s=await f.req('/api/harness/sessions',{requestId:randomUUID(),title:'test'},d.headers);expect((await f.req(`/api/harness/sessions/${s.data.id}/events?cursor=0`,undefined,d.headers)).status).toBe(200);f.mobile.revoke(d.id);expect((await f.req(`/api/harness/sessions/${s.data.id}/events?cursor=0`,undefined,d.headers)).status).toBe(401);expect(f.store.list('runs')).toEqual([]);expect(f.sends).toBe(0);});
it('creates handoff without dispatch and rejects missing CSRF on approval',async()=>{const f=await fixture();const s=f.harness.create('local',{requestId:randomUUID(),title:'test'}),r=f.harness.send('local',s.id,{requestId:randomUUID(),text:'hello'});await expect.poll(()=>f.store.get('runs',r.id)?.status).toBe('completed');const m=f.store.list('messages',s.id).find(m=>m.role==='assistant')!;const h=await f.req('/api/handoffs',{requestId:randomUUID(),sessionId:s.id,messageId:m.id,targetSessionId:'target',text:m.text,intent:'ask'});expect(h.status).toBe(201);expect(f.sends).toBe(0);expect((await f.req(`/api/handoffs/${h.data.id}/approve`,{},{'x-butler-token':''})).status).toBe(403);await f.req(`/api/handoffs/${h.data.id}/reject`,{});await f.req(`/api/handoffs/${h.data.id}/approve`,{});expect(f.sends).toBe(0);});
it('keeps Agent routes off the public allowlist',async()=>{const {isAllowedPublicRequest}=await import('../src/server/public-policy');for(const path of ['/api/agents/capabilities','/api/harness/sessions','/api/handoffs','/api/handoffs/id/approve'])for(const method of ['GET','POST','HEAD'])expect(isAllowedPublicRequest(method,path)).toBe(false);});
it('defaults the experiment off and requires local CSRF-protected opt-in even for granted devices',async()=>{
 const f=await fixture(false),d=f.pair();expect((await f.req('/api/bootstrap')).data.agentControl).toEqual({enabled:false,experimental:true});
 await f.req(`/api/agents/devices/${d.id}/permissions`,{write:true});expect((await f.req('/api/agents/capabilities',undefined,d.headers)).data.canWrite).toBe(false);
 expect((await f.req('/api/agents/feature',{enabled:true},d.headers)).status).toBe(403);expect((await f.req('/api/agents/feature',{enabled:true},{'x-butler-token':''})).status).toBe(403);
 expect((await f.req('/api/harness/sessions',{requestId:randomUUID(),title:'blocked'})).status).toBe(403);
 expect((await f.req('/api/agents/feature',{enabled:true})).status).toBe(200);expect((await f.req('/api/agents/capabilities',undefined,d.headers)).data).toMatchObject({enabled:true,canWrite:true,replyRouting:'manual',automaticRouting:false});
 expect((await f.req('/api/agents/feature',{enabled:true,automaticRouting:true})).status).toBe(400);await f.req('/api/agents/feature',{enabled:false});expect((await f.req('/api/harness/sessions',{requestId:randomUUID(),title:'blocked'},d.headers)).status).toBe(403);expect(f.sends).toBe(0);
});
it('wakes a long poll for an exact final reply; protects return approval and never executes from GET',async()=>{
 const f=await fixture(),s=f.harness.create('local',{requestId:randomUUID(),title:'return target'}),run=f.harness.send('local',s.id,{requestId:randomUUID(),text:'prepare'});
 await expect.poll(()=>f.store.get('runs',run.id)?.status).toBe('completed');const m=f.store.list('messages').find(m=>m.role==='assistant')!;
 const h=await f.service.propose('local',{requestId:randomUUID(),sessionId:s.id,messageId:m.id,targetSessionId:'thread',text:m.text,intent:'ask'});
 f.store.put('handoffs',{...h,status:'completed',turnId:'turn'});f.service.codex.receipt=()=>({id:'receipt',threadId:'thread',requestId:h.id,text:m.text,status:'completed',turnId:'turn',createdAt:'now',updatedAt:'now',error:null});
 f.service.codex.readTurn=async()=>({threadId:'thread',turnId:'turn',status:'completed',items:[{id:'message',turnId:'turn',role:'assistant',kind:'agentMessage',assistantPhase:'final',text:'精确最终回复',timestamp:null}]});
 const cursor=f.store.cursor(),waiting=f.req(`/api/harness/sessions/${s.id}/events?cursor=${cursor}&wait=20000`);f.service.observeActive();
 const event=await waiting;expect(event.data.events.some((e:any)=>e.type==='reply.changed')).toBe(true);const view=await f.req(`/api/harness/sessions/${s.id}`),reply=view.data.replies[0];expect(f.store.list('runs')).toHaveLength(1);
 const path=`/api/handoffs/${h.id}/reply/approve`,body={requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text};
 expect((await f.req(path,body,{'x-butler-token':''})).status).toBe(403);const d=f.pair();expect((await f.req(path,body,d.headers)).status).toBe(403);await f.req(`/api/agents/devices/${d.id}/permissions`,{write:true});expect((await f.req(path,body,d.headers)).status).toBe(404);
 const approved=await f.req(path,body);expect(approved.data.status).toBe('forwarded');expect((await f.req(path,body)).data.runId).toBe(approved.data.runId);expect(f.store.list('runs')).toHaveLength(2);expect(f.sends).toBe(0);
});
