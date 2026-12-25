import {openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {ManagedRoomRouter} from '../src/server/room-coordinator/router';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
const context={messages:[{role:'user' as const,content:'Keep original room context.'}],manifest:{sources:[],omitted:[],bytes:0,budget:49152}} as any;
const signal=()=>new AbortController().signal;
const event=(text:string,type='response.completed')=>'data: '+JSON.stringify({type,response:{output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}],usage:{input_tokens:10,output_tokens:4}}})+'\n\n';
async function fixture(){const directory=mkdtempSync(join(tmpdir(),'brain-room-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));const models=await openTestModel({dataDir:directory,legacyModel:'deepseek-flash',readLegacyKey:async()=>null});cleanup.push(()=>models.close());const finish=vi.fn(async()=>{}),begin=vi.fn(async()=>({connection:{baseUrl:'http://127.0.0.1:9999/v1',model:'head-fixture',apiKey:'local-capability',revision:'owner-2',protocol:'responses' as const},finish}));models.configureSourceGuard(()=>{throw Error('personal forbidden');});models.configureManagedInference({check:()=>{},view:()=>({model:'head-fixture',revision:'owner-2',models:[{id:'head-fixture',label:'Head'}]}),begin});return {models,begin,finish};}
it('keeps room routing and summary on one admitted source with original context',async()=>{
 const f=await fixture(),calls:any[]=[],router=new ManagedRoomRouter(f.models,async(url,options)=>{calls.push(JSON.parse(String(options?.body)));expect(String(url)).toBe('http://127.0.0.1:9999/v1/responses');expect(new Headers(options?.headers).get('authorization')).toBe('Bearer local-capability');return new Response(event(calls.length===1?'summary':'{"action":"delegate","sessionId":null}'),{headers:{'Content-Type':'text/event-stream'}});});
 expect(router.snapshot()).toMatchObject({model:'head-fixture',revision:'owner-2',contextRevision:'legacy'});const admitted=await router.begin('original-room',randomUUID());
 expect(await admitted.router.summarize!('old context',signal())).toBe('summary');expect((await admitted.router.run(context,signal())).decision).toEqual({action:'delegate',sessionId:null});await admitted.finish('completed');
 expect(f.begin).toHaveBeenCalledOnce();expect(f.begin.mock.calls[0]).toMatchObject([{sessionId:'harness:room:original-room',agent:'room-router'}]);expect(f.finish).toHaveBeenCalledWith('completed');expect(calls.every(c=>c.model==='head-fixture'&&c.stream===true&&!('max_output_tokens' in c))).toBe(true);expect(calls[1].input).toEqual(context.messages);expect(f.models.inferenceInventory().inFlight).toBe(0);
});
it.each(['response.incomplete','response.failed','truncated'])('rejects %s instead of accepting partial routing text',async type=>{
 const f=await fixture(),router=new ManagedRoomRouter(f.models,async()=>new Response(type==='truncated'?'data: {"type":"response.output_text.delta","delta":"partial"}\n\n':event('partial',type)));
 const admitted=await router.begin('room',randomUUID());await expect(admitted.router.run(context,signal())).rejects.toThrow();await admitted.finish('unknown');expect(f.models.inferenceInventory().inFlight).toBe(1);
});
