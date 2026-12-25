import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {rmSync} from 'node:fs';
import {privateTemp as mkdtempSync} from './helpers/private-temp';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {CodexTeamService,Uncertain,type TeamPorts} from '../src/server/codex-team/service';
import {workPlanSchema,type TeamPhase,type WorkItem} from '../src/shared/codex-team';

const roots:string[]=[],services:CodexTeamService[]=[];
afterEach(async()=>{for(const s of services.splice(0))await s.close();for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
const task=(id:string,tier:'hard'|'simple',dependsOn:string[]=[]):WorkItem=>({id,tier,goal:'goal '+id,acceptance:'检查来源',dependsOn,files:[]});
const report=(id:string)=>JSON.stringify({status:'done',result:'成果 '+id,evidence:'证据 '+id});
function fixture(tasks:WorkItem[],opts:Partial<TeamPorts>={},publicResearch=false){
  const dir=mkdtempSync(join(tmpdir(),'codex-team-'));roots.push(dir);
  const calls:{key:string;session:string;deps:string[];provider:string}[]=[];
  let count=0,peak=0;
  const ports:TeamPorts={baseline:async()=> 'a'.repeat(40),dshReady:async()=>true,stopCodex:async()=>{},
    async execute(r,c,w,signal,bind){
      const session=c.sessionId??randomUUID();bind(session);count++;peak=Math.max(peak,count);
      calls.push({key:w?.id??(c===r.lead?'lead':'final'),session,deps:r.workers.filter(x=>x.call.state==='done').map(x=>x.id),provider:w?.provider??'codex'});
      try{await delay(8,undefined,{signal});return w?report(w.id):r.lead===c?JSON.stringify({tasks}):'最终报告';}finally{count--;}
    },...opts};
  const open=()=>{const s=new CodexTeamService(dir,ports);services.push(s);return s;};
  const service=open();const seed={requestId:randomUUID(),goal:'一次需求',projectId:null,...publicResearch?{publicResearch}:{}};
  const run=service.create(seed);
  return {service,seed,id:run.id,calls,peak:()=>peak,open};
}
async function waitPhase(service:CodexTeamService,id:string,phase:TeamPhase){
 await vi.waitFor(()=>expect(service.detail(id).phase).toBe(phase),{interval:10,timeout:3000});return service.detail(id);
}
it('runs dynamic N/M, respects dependency barriers and returns to the same main session',async()=>{
 const f=fixture([task('t1','simple'),task('t2','hard'),task('t3','simple'),task('t4','hard',['t1','t3'])]);
 expect(f.service.create(f.seed).id).toBe(f.id);
 const r=await waitPhase(f.service,f.id,'completed');
 expect(r.final.sessionId).toBe(r.lead.sessionId);
 expect(new Set(r.workers.map(w=>w.call.sessionId)).size).toBe(4);
 expect(f.peak()).toBe(2);expect(f.calls.find(c=>c.key==='t4')!.deps).toEqual(expect.arrayContaining(['t1','t3']));
 expect(f.calls.map(c=>c.provider)).toEqual(['codex','dsh','codex','dsh','codex','codex']);
 expect(f.calls.at(-1)!.deps).toHaveLength(4);
});
it('missing DSH credentials leave simple tasks pending and allow one explicit promotion with idempotent receipt',async()=>{
 const f=fixture([task('t1','simple'),task('t2','hard')],{dshReady:async()=>false});
 const r=await waitPhase(f.service,f.id,'attention');expect(r.workers.map(x=>x.call.state)).toEqual(['waiting','done']);
 const a={requestId:randomUUID(),action:'promote' as const,task:'t1'};
 await f.service.action(f.id,a);await f.service.action(f.id,a);
 const done=await waitPhase(f.service,f.id,'completed');expect(done.workers[0].previous?.state).toBe('waiting');
 expect(f.calls.filter(c=>c.key==='t1')).toHaveLength(1);
 expect(f.calls.every(c=>c.provider==='codex')).toBe(true);
});
it('requires explicit promotion after DSH reports a capability failure and keeps the original evidence',async()=>{
 const f=fixture([task('t1','simple')],{execute:async(r,c,w,_sig,bind)=>{
   bind(c.sessionId??c.id);if(!w)return c===r.lead?JSON.stringify({tasks:[task('t1','simple')]}):'汇总';
   if(w.provider==='dsh')return JSON.stringify({status:'blocked',result:'需要运行验证',evidence:'无终端'});
   expect(w.previous?.output).toContain('无终端');return report(w.id);
 }});
 const pending=await waitPhase(f.service,f.id,'attention');
 expect(pending.workers[0]).toMatchObject({provider:'dsh',call:{state:'failed'},report:{status:'blocked'}});
 await f.service.action(f.id,{requestId:randomUUID(),action:'promote',task:'t1'});
 expect((await waitPhase(f.service,f.id,'completed')).workers[0].provider).toBe('codex');
});
it('rejects cyclic plans and out-of-scope file references',()=>{
 expect(workPlanSchema.safeParse({tasks:[task('t1','hard',['t2']),task('t2','hard',['t1'])]}).success).toBe(false);
 expect(workPlanSchema.safeParse({tasks:[{...task('t1','simple'),files:['../private']}]}).success).toBe(false);
});
it('does not retry or promote an ambiguous DSH call on restart',async()=>{
 let sent=0;
 const f=fixture([task('t1','simple')],{execute:async(r,c,w,_sig,bind)=>{
   bind(c.id);if(!w)return JSON.stringify({tasks:[task('t1','simple')]});sent++;throw new Uncertain('未收到回执');
 }});
 await waitPhase(f.service,f.id,'attention');await f.service.close();services.splice(services.indexOf(f.service),1);
 const reopened=f.open();await reopened.action(f.id,{action:'continue',requestId:randomUUID()});
 await waitPhase(reopened,f.id,'attention');
 await expect(reopened.action(f.id,{action:'promote',requestId:randomUUID(),task:'t1'})).rejects.toThrow();
 expect(sent).toBe(1);
});
it('stopping during execution prevents later dispatch and synthesis',async()=>{
 const f=fixture([task('t1','hard')],{execute:async(r,c,w,signal,bind)=>{
   bind(c.id);if(c===r.lead)return JSON.stringify({tasks:[task('t1','hard')]});await delay(5000,undefined,{signal});return report(w!.id);
 }});
 await waitPhase(f.service,f.id,'workers');
 await f.service.action(f.id,{action:'stop',requestId:randomUUID()});
 expect(f.service.detail(f.id).phase).toBe('stopped');expect(f.service.detail(f.id).final.sessionId).toBeNull();
});
it('allows zero children and still delivers from the original Codex session',async()=>{
 const f=fixture([]);const r=await waitPhase(f.service,f.id,'completed');
 expect(r.final.sessionId).toBe(r.lead.sessionId);expect(f.calls.map(c=>c.key)).toEqual(['lead','final']);
});

it('rejects forged executor assignments at the shared transport boundary',async()=>{
 const {validateRemoteCall}=await import('../src/shared/remote/registry');
 const create={operation:'codexTeam.create',params:{},query:{},body:{requestId:randomUUID(),goal:'总结输入',projectId:null}};
 expect(validateRemoteCall(create).operation).toBe('codexTeam.create');
 expect(()=>validateRemoteCall({...create,body:{...create.body,projectRoot:'/tmp/unregistered',workers:[{tier:'hard'}]}})).toThrow();
});

it('holds dependent work on unverified done, corrects once on the same session, and preserves ordinary tasks',async()=>{
 const tasks=[{...task('t1','hard'),collect:{segments:['未来'],fields:['航班','金额']}},task('t2','hard',['t1'])];
 let calls=0,child=0;const sessions:string[]=[];
 const f=fixture(tasks,{certify:()=>{throw Error('无已验证样本');},execute:async(r,c,w,_signal,bind)=>{
   bind(c.sessionId??c.id);
   if(c===r.lead)return JSON.stringify({tasks});
   if(w?.id==='t1'){calls++;sessions.push(c.sessionId!);return report(w.id);}
   child++;return report('t2');
 }},true);
 const r=await waitPhase(f.service,f.id,'attention');
 expect([calls,child]).toEqual([2,0]);expect(sessions[1]).toBe(sessions[0]);expect(r.workers[0].call.error).toContain('无已验证样本');
});
