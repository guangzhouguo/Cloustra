import {openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
async function fixture(){const root=mkdtempSync(join(tmpdir(),'brain-model-turn-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const service=await openTestModel({dataDir:root,legacyModel:'deepseek-flash',readLegacyKey:async()=>'private-personal-key'});cleanup.push(()=>service.close());return {root,service};}
it('routes an existing Harness binding without rewriting its personal profile or exposing a capability outside the admitted turn',async()=>{
 const {root,service}=await fixture();service.bind('agent','original-session');const personal=(await service.authorizedSnapshot());
 const connection={baseUrl:'http://127.0.0.1:3210/v1',apiKey:'one-turn-capability',model:'gpt-fixture',protocol:'responses' as const,revision:'owner-2'};
 const finish=vi.fn(async()=>{}),begin=vi.fn(async()=>({connection,finish}));let selected=true;
 service.configureSourceGuard(()=>{if(selected)throw Error('legacy entry is fenced');});
 service.configureManagedInference({view:()=>selected?{model:'gpt-fixture',revision:'owner-2',models:[{id:'gpt-fixture',label:'GPT fixture'}]}:null,check:()=>{},begin});
 service.assertManagedBinding('agent','original-session');await expect(service.authorizedSnapshot()).rejects.toThrow('legacy entry is fenced');
 const id=randomUUID(),turn=await service.beginManagedTurn('agent','original-session','deepseek-flash',id);
 expect(turn.connection).toEqual(connection);expect(begin).toHaveBeenCalledWith({sessionId:'harness:agent:original-session',agent:'deepseek-harness',invocationId:id,model:'gpt-fixture'});
 expect(service.publicSettings(false)).toMatchObject({model:'gpt-fixture',credentialConfigured:true});expect(JSON.stringify(service.publicSettings(false))).not.toContain('capability');
 expect(existsSync(join(root,'model-service.json'))).toBe(false);expect(readFileSync(join(root,'model-service-bindings.sqlite')).includes(Buffer.from('one-turn-capability'))).toBe(false);
 await turn.finish('completed');expect(finish).toHaveBeenCalledWith('completed');selected=false;expect((await service.authorizedSnapshot())).toEqual(personal);
});
it('acquires a lease even for a personal turn and never falls back when admission fails',async()=>{
 const {service}=await fixture();service.bind('uw','task');const finish=vi.fn(async()=>{}),begin=vi.fn(async()=>({finish}));
 service.configureManagedInference({view:()=>null,check:()=>{},begin});
 const turn=await service.beginManagedTurn('uw','task','deepseek-flash',randomUUID());expect(turn.connection.apiKey).toBe('private-personal-key');await turn.finish('completed');expect(begin).toHaveBeenCalledOnce();
 begin.mockRejectedValueOnce(Error('source is draining'));await expect(service.beginManagedTurn('uw','task','deepseek-flash',randomUUID())).rejects.toThrow('source is draining');
});
it('does not leak a granted lease if settings change while acquisition awaits',async()=>{
 const {service}=await fixture();service.bind('browser','job');let release!:(v:any)=>void;const finish=vi.fn(async()=>{});
 service.configureManagedInference({view:()=>null,check:()=>{},begin:()=>new Promise(r=>release=r)});
 const pending=service.beginManagedTurn('browser','job','deepseek-flash',randomUUID());
 await expect(service.save({baseUrl:'https://example.org',model:'new',apiKey:'next-key'})).rejects.toThrow(/任务|切换|准备/);
 release({finish});await (await pending).finish('completed');expect(finish).toHaveBeenCalledOnce();
});
it('keeps unadapted snapshots blocked and rejects an unbound or overlapping managed turn',async()=>{
 const {service}=await fixture();const finish=vi.fn(async()=>{});service.configureManagedInference({view:()=>null,check:()=>{},begin:async()=>({finish})});
 await expect(service.beginManagedTurn('agent','missing','deepseek-flash',randomUUID())).rejects.toThrow();
 service.bindManaged('agent','existing');const a=await service.beginManagedTurn('agent','existing','deepseek-flash',randomUUID());
 await expect(service.beginManagedTurn('agent','existing','deepseek-flash',randomUUID())).rejects.toThrow();
 expect(service.inferenceInventory().sessions).toContainEqual({id:'harness:agent:existing',agent:'deepseek-harness'});expect(service.inferenceInventory().inFlight).toBe(1);
 await a.finish('completed');expect(service.inferenceInventory().inFlight).toBe(0);
});
