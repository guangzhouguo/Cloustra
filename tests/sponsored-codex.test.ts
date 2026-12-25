import {afterEach,expect,test} from 'vitest';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {SponsoredCodex,sanitizeSponsoredModels,type SponsoredEvent} from '../src/server/sponsored-codex.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(mode='normal'){
 const dir=await mkdtemp(join(tmpdir(),'sponsored-codex-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
 const script=join(dir,'server.mjs');await writeFile(script,`
 import{createInterface}from'node:readline';import{appendFileSync}from'node:fs';
 const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
 createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(process.env.LOG,line+'\\n');
 if(m.method==='initialize')send({id:m.id,result:{}});
 if(m.method==='account/read')send({id:m.id,result:{account:{type:process.env.MODE==='api'?'apiKey':'chatgpt'}}});
 if(m.method==='config/read')send({id:m.id,result:{config:{model:'fixture-model',mcp_servers:{personal:{command:'do-not-run',tool_timeout_sec:null}}}}});
 if(m.method==='thread/start'){
  if('tool_timeout_sec' in m.params.config.mcp_servers.personal||m.params.config.mcp_servers.personal.enabled!==false||m.params.ephemeral!==true||m.params.modelProvider!=='openai')send({id:m.id,error:{message:'unsafe thread'}});
  else send({id:m.id,result:{thread:{id:'thread-private'},model:'fixture-model'}});
 }
 if(m.method==='turn/start'&&process.env.MODE==='exit'){process.exit(1);return;}
 if(m.method==='turn/start')setTimeout(()=>{send({id:m.id,result:{turn:{id:'turn-private'}}});if(process.env.MODE==='slow')return;
 send({id:901,method:'item/tool/call',params:{threadId:'thread-private',turnId:'turn-private',callId:'c1',tool:'recipient_files',arguments:{operation:'list',path:''}}});
 send({id:902,method:'item/commandExecution/requestApproval',params:{threadId:'thread-private'}});
 send({id:903,method:'item/tool/call',params:{threadId:'another-thread',turnId:'turn-private',callId:'c2',tool:'recipient_files',arguments:{operation:'read',path:'secret'}}});
 },process.env.MODE==='slow'?150:0);
 if(m.id===901&&!m.method){send({method:'item/agentMessage/delta',params:{threadId:'thread-private',turnId:'turn-private',itemId:'a1',delta:'Edited locally.'}});send({method:'thread/tokenUsage/updated',params:{threadId:'thread-private',tokenUsage:{total:{inputTokens:100,cachedInputTokens:30,outputTokens:7,reasoningOutputTokens:5,totalTokens:107}}}});send({method:'turn/completed',params:{threadId:'thread-private',turn:{id:'turn-private',status:'completed'}}});}
 if(m.method==='turn/interrupt')send({id:m.id,result:{}});
 });`);
 const events:SponsoredEvent[]=[],calls:any[]=[];
 const runtime=new SponsoredCodex({launch:{command:process.execPath,args:[script],cwd:dir,env:{...process.env,LOG:join(dir,'rpc.jsonl'),MODE:mode}},models:[{slug:'fixture-model',default_reasoning_level:'low'}],config:{}}, {onEvent:e=>events.push(e),execute:async(tool,args)=>{calls.push({tool,args});return {success:true,contentItems:[{type:'inputText',text:'done'}]};}});
 cleanup.push(()=>runtime.close());return {runtime,events,calls,log:async()=>(await readFile(join(dir,'rpc.jsonl'),'utf8')).trim().split('\n').map(x=>JSON.parse(x))};
}
test('routes only this thread recipient tools; host approvals and cross-thread calls never execute',async()=>{
 const f=await fixture();await f.runtime.start();await f.runtime.text('Edit my file.');await expect.poll(()=>f.events.some(e=>e.type==='complete')).toBe(true);
 expect(f.calls).toEqual([{tool:'recipient_files',args:{operation:'list',path:''}}]);expect(f.events).toContainEqual({type:'delta',id:'a1',text:'Edited locally.'});
 expect(f.events).toContainEqual({type:'usage',input:100,cachedInput:30,output:7,total:107});const log=await f.log();expect(log.find(x=>x.id===902&&!x.method)?.result).toEqual({decision:'decline'});expect(log.find(x=>x.id===903&&!x.method)?.error).toBeTruthy();
});
test('stop during turn admission interrupts the late turn and prevents tool execution',async()=>{
 const f=await fixture('slow');await f.runtime.start();const starting=f.runtime.text('work');await new Promise(r=>setTimeout(r,30));await f.runtime.stop();await starting;
 await expect.poll(async()=>(await f.log()).some(m=>m.method==='turn/interrupt')).toBe(true);expect(f.calls).toEqual([]);
});
test('API-key authentication cannot spend API funds through a sponsored membership invitation',async()=>{
 const f=await fixture('api');await expect(f.runtime.start()).rejects.toThrow(/会员|ChatGPT/);expect((await f.log()).some(m=>m.method==='thread/start')).toBe(false);
});
test('the local catalog removes host execution capabilities without changing model identity',()=>{
 const result=sanitizeSponsoredModels({models:[{slug:'fixture-model',shell_type:'unified_exec',apply_patch_tool_type:'freeform',tool_mode:'code_mode_only',node_repl_disabled:false,experimental_supported_tools:['clock'],supports_search_tool:true}]});
 expect(result.models[0]).toMatchObject({slug:'fixture-model',shell_type:'disabled',apply_patch_tool_type:null,tool_mode:'direct',node_repl_disabled:true,experimental_supported_tools:[],supports_search_tool:false});
});

test('process death rejects an admitted turn instead of leaving it pending',async()=>{
 const f=await fixture('exit');await f.runtime.start();await expect(f.runtime.text('work')).rejects.toThrow(/断开/);expect(f.events.some(e=>e.type==='error')).toBe(true);
});
test('a replaced executable version fails before starting a sponsored session',async()=>{
 const runtime=new SponsoredCodex({expectedVersion:'codex-cli unsupported',launch:{command:process.execPath,args:[],cwd:process.cwd()},models:[{slug:'fixture'}],config:{}},{onEvent:()=>{},execute:async()=>{throw Error('must not execute');}});
 await expect(runtime.start()).rejects.toThrow(/更新|验证/);await runtime.close();
});
