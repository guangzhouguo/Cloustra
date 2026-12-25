import {describe,it,expect,vi} from 'vitest';
import {Context} from '@deepseek-ai/cordis';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime,{assertObjectJsonSchema,type ObjectJsonSchema,type ToolRunContext} from '@deepseek-ai/dsh-tools';
import {apply as installNativeExecutor} from '@deepseek-ai/dsh-tool-executor-native';
import AgentRegistry,{agentEvents,type Agent,type PreStepDecision} from '@deepseek-ai/dsh-agent';
import {createScope} from '@deepseek-ai/dsh-scope';
import * as plugin from '../src/server/orchestration/dsh-butler-plugin/index.js';
import {apply,PROTOCOL,TOOL_NAME,type Config} from '../src/server/orchestration/dsh-butler-plugin/index.js';
import {dshDecisionToolSchema} from '../src/server/orchestration/dsh-lead-driver.js';

const schema: ObjectJsonSchema={type:'object',properties:{action:{type:'string',enum:['finish','delegate','blocked']},message:{type:'string'}},required:['action','message'],additionalProperties:false};
const decision={action:'delegate',message:'请由登记的专家实现并验证。'};
it('accepts an explicit no-return decision on a managed review',async()=>{
 const schema=dshDecisionToolSchema({phase:'review',decisionProtocolVersion:2,dispatchReviewVersion:1});assertObjectJsonSchema(schema);
 const f=await fixture('review',schema);
 try{
  const args={action:'finish',message:'Approved',returnToExecutor:false};
  await expect(f.tool.execute(args,f.exec())).resolves.toMatchObject({decision:args});
 }finally{await f.dispose();}
});
async function fixture(phase:Config['phase']='plan',decisionSchema:ObjectJsonSchema=schema,files?:Config['files']){
  const ctx=new Context();new SystemPrompt(ctx,{});new ToolRuntime(ctx);installNativeExecutor(ctx);
  const dispose=apply(ctx,{protocol:PROTOCOL,sessionId:'owned-session',phase,decisionSchema,...(files?{files}:{})});
  const agent={session:{id:'owned-session'}} as Agent,scope=createScope(ctx,agent);Object.assign(agent,{ctx:scope.ctx});
  await agentEvents(ctx,agent).serial('agent/created',{source:'startup'});
  const exec=(sessionId='owned-session',signal=new AbortController().signal)=>({agent:sessionId==='owned-session'?agent:{session:{id:sessionId}},signal,concludeTurn:vi.fn()}) as unknown as ToolRunContext;
  return {ctx,agent,dispose:async()=>{await dispose?.();await scope.dispose();},exec,tool:ctx.tools.get(TOOL_NAME)!};
}

describe('Mac Butler native DSH decision plugin',()=>{
  it('leaves an unbound Creator installation without tools or connection claims',async()=>{
    const ctx=new Context();new SystemPrompt(ctx,{});new ToolRuntime(ctx);installNativeExecutor(ctx);
    expect(apply(ctx)).toBeUndefined();expect(apply(ctx,{})).toBeUndefined();
    expect(ctx.tools.schemas()).toEqual([]);
    expect((await ctx.systemPrompt.assemble()).sections.some(s=>s.name==='mac-butler:decision')).toBe(false);
  });
  it('registers a native schema, renders one receipt and concludes a successful turn once',async()=>{
    const f=await fixture();try{
      expect(f.ctx.tools.schemas()).toMatchObject([{name:TOOL_NAME,parameters:schema}]);
      const exec=f.exec(),value=await f.tool.execute(decision,exec);
      expect(value).toEqual({protocol:PROTOCOL,sessionId:'owned-session',phase:'plan',decision});
      expect(f.tool.output.render(decision,value as never)).toEqual([{type:'text',text:JSON.stringify(value)}]);
      expect(exec.concludeTurn).toHaveBeenCalledTimes(1);
    }finally{await f.dispose?.();}
  });
  it('returns the terminal marker through the actual Cordis tool pipeline',async()=>{
    const f=await fixture();try{
      const result=await f.ctx.tools.execute({calls:[{type:'tool-call',id:'decision-call' as never,name:TOOL_NAME,arguments:JSON.stringify(decision)}],agent:f.exec().agent,signal:new AbortController().signal});
      expect(result.concluded).toBe(true);expect(result.results[0].result).toMatchObject({isError:false,concludesTurn:true,value:{protocol:PROTOCOL,phase:'plan',decision}});
    }finally{await f.dispose?.();}
  });
  it.each(['plan','review'] as const)('explains a message-only %s handoff using the bound schema',async phase=>{
    const decisionSchema=dshDecisionToolSchema({phase,development:false});assertObjectJsonSchema(decisionSchema);
    const f=await fixture(phase,decisionSchema);try{
      const section=(await f.ctx.systemPrompt.assemble({scope:f.agent})).sections.find(s=>s.name==='mac-butler:decision')!;
      expect(section.text).toContain('本任务未启用开发计划协议');
      expect(section.text).toContain('交接任务写入 message');
      expect(section.text).not.toContain('requiredOutputFields');
      expect(f.tool.description).toContain('does not accept development plan or review fields');
      expect(Object.keys(f.tool.parameters.properties??{})).toEqual(['action','message','reason']);
      const args={action:'blocked',message:'Missing evidence.'};
      await expect(f.tool.execute(args,f.exec())).resolves.toMatchObject({decision:args});
    }finally{await f.dispose();}
  });
  it.each(['plan','review'] as const)('still permits blocked without an optional development %s payload',async phase=>{
    const decisionSchema=dshDecisionToolSchema({phase,development:true});assertObjectJsonSchema(decisionSchema);
    const f=await fixture(phase,decisionSchema);try{
      const section=(await f.ctx.systemPrompt.assemble({scope:f.agent})).sections.find(s=>s.name==='mac-butler:decision')!;
      expect(section.text).not.toContain('本任务未启用开发计划协议');
      expect(section.text).toContain('不是 writeFiles 文件内部的 JSON 字段');
      if(phase==='review'){expect(section.text).toContain('blocked 并诚实标 failed/unknown');expect(section.text).toContain('testSources/sourceRefs 是分析材料');}
      const args={action:'blocked',message:'The confirmed development scope is insufficient.'};
      await expect(f.tool.execute(args,f.exec())).resolves.toMatchObject({decision:args});
    }finally{await f.dispose();}
  });
  it('requires a semantic shared-file policy only on enrolled development plans',async()=>{
    const plan={version:1,complexity:'simple',rationale:'One output',harnessId:'codex',strategy:'direct',mainGoal:'Implement the goal',workers:[],
      evaluation:[{id:'output',criterion:'Output matches the request',method:'Verify the final file'}]};
    for(const enrolled of [true,false]){
      const schema=dshDecisionToolSchema({phase:'plan',decisionProtocolVersion:2,development:true,planningBinding:{requirementIds:[],...(enrolled?{sharedFileReadVersion:1}:{})}});
      assertObjectJsonSchema(schema);
      const f=await fixture('plan',schema);
      try{
        const submit=(value:unknown)=>f.tool.execute({action:'delegate',message:'Proceed',plan:value},f.exec());
        if(enrolled){
          await expect(submit(plan)).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');
          for(const policy of ['each-executor','as-needed'])await expect(submit({...plan,sharedFileRead:policy})).resolves.toMatchObject({decision:{action:'delegate'}});
        }else{
          await expect(submit(plan)).resolves.toMatchObject({decision:{action:'delegate'}});
          await expect(submit({...plan,sharedFileRead:'each-executor'})).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');
        }
      }finally{await f.dispose();}
    }
  });
  it('enforces frozen review IDs and citation refs while keeping unknown reviews possible',async()=>{
    const reviewBinding={evaluationIds:['behavior'],evidenceRefs:['stage:test:main:final']};
    const decisionSchema=dshDecisionToolSchema({phase:'review',development:true,reviewBinding});assertObjectJsonSchema(decisionSchema);
    const f=await fixture('review',decisionSchema);try{
      const check={id:'behavior',status:'passed',evidenceRefs:['stage:test:main:final'],explanation:'Actual test evidence'};
      for(const changed of [{id:'invented'},{evidenceRefs:['test-source:tests/check.mjs']},{evidenceRefs:['stage:test:main:old']}]){
        const exec=f.exec();await expect(f.tool.execute({action:'finish',message:'Checked',review:{checks:[{...check,...changed}]}},exec)).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');expect(exec.concludeTurn).not.toHaveBeenCalled();
      }
      await expect(f.tool.execute({action:'finish',message:'Checked',review:{checks:[check]}},f.exec())).resolves.toMatchObject({decision:{action:'finish'}});
      await expect(f.tool.execute({action:'blocked',message:'Conflict',review:{checks:[{...check,status:'unknown',evidenceRefs:[]}]}},f.exec())).resolves.toMatchObject({decision:{action:'blocked'}});
    }finally{await f.dispose();}
  });
  it('uses a valid blocked-only schema for an explicitly empty review evidence set',async()=>{
    const decisionSchema=dshDecisionToolSchema({phase:'review',development:true,reviewBinding:{evaluationIds:['behavior'],evidenceRefs:[]}});assertObjectJsonSchema(decisionSchema);
    const f=await fixture('review',decisionSchema);try{
      const text=(await f.ctx.systemPrompt.assemble({scope:f.agent})).sections.find(s=>s.name==='mac-butler:decision')!.text;
      expect(text).toContain('本次开发复核缺少');expect(text).not.toContain('本任务未启用开发计划协议');
      await expect(f.tool.execute({action:'blocked',message:'Missing evidence'},f.exec())).resolves.toMatchObject({decision:{action:'blocked'}});
      await expect(f.tool.execute({action:'finish',message:'Unsupported'},f.exec())).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');
    }finally{await f.dispose();}
  });
  it.each(['foreign-session',undefined])('rejects an unbound caller %s before ending the turn',async sessionId=>{
    const f=await fixture();try{
      const exec=f.exec(sessionId??'');if(sessionId===undefined)Object.defineProperty(exec,'agent',{value:undefined});
      await expect(f.tool.execute(decision,exec)).rejects.toThrow('BUTLER_PLUGIN_SESSION_MISMATCH');
      expect(exec.concludeTurn).not.toHaveBeenCalled();
      await expect(f.tool.execute(decision,f.exec())).resolves.toMatchObject({decision});
    }finally{await f.dispose?.();}
  });
  it('rejects review delegation but permits a subsequent final review decision',async()=>{
    const f=await fixture('review');try{
      const exec=f.exec();await expect(f.tool.execute(decision,exec)).rejects.toThrow('BUTLER_PLUGIN_REVIEW_DELEGATION');
      expect(exec.concludeTurn).not.toHaveBeenCalled();
      await expect(f.tool.execute({action:'finish',message:'证据已核对。'},exec)).resolves.toMatchObject({phase:'review'});
      expect(exec.concludeTurn).toHaveBeenCalledTimes(1);
    }finally{await f.dispose?.();}
  });
  it('does not submit or conclude an aborted invocation',async()=>{
    const f=await fixture();try{
      const controller=new AbortController();controller.abort();const exec=f.exec('owned-session',controller.signal);
      await expect(f.tool.execute(decision,exec)).rejects.toThrow('BUTLER_PLUGIN_ABORTED');expect(exec.concludeTurn).not.toHaveBeenCalled();
      await expect(f.tool.execute(decision,f.exec())).resolves.toMatchObject({decision});
    }finally{await f.dispose?.();}
  });
  it.each([{action:'finish'},{...decision,extra:true},{...decision,message:12},{...decision,action:'execute'}])('enforces the host schema for %j',async args=>{
    const f=await fixture();try{
      const exec=f.exec();await expect(f.tool.execute(args,exec)).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');expect(exec.concludeTurn).not.toHaveBeenCalled();
    }finally{await f.dispose?.();}
  });
  it('removes its tool and prompt on effect disposal',async()=>{
    const f=await fixture();expect((await f.ctx.systemPrompt.assemble({scope:f.agent})).sections.find(s=>s.name==='mac-butler:decision')?.text).toContain('不表示已经执行');
    await f.dispose?.();await f.dispose?.();
    expect(f.ctx.tools.schemas()).toEqual([]);expect((await f.ctx.systemPrompt.assemble({scope:f.agent})).sections.some(s=>s.name==='mac-butler:decision')).toBe(false);
  });
  it('rejects a second model step before next() and leaves unrelated sessions unchanged',async()=>{
    const f=await fixture();try{
      const next=vi.fn(async():Promise<PreStepDecision>=>({kind:'enter',messages:[]}));
      const input={messages:[],turn:1,step:1,modelSelection:{provider:'test',model:'fixture'},signal:new AbortController().signal};
      expect(await agentEvents(f.ctx,f.agent).waterfall('agent/pre-step',input,next)).toMatchObject({kind:'enter'});
      expect(await agentEvents(f.ctx,f.agent).waterfall('agent/pre-step',{...input,step:2},next)).toEqual({kind:'reject'});
      expect(next).toHaveBeenCalledTimes(1);
      expect(await agentEvents(f.ctx,{session:{id:'other'}} as Agent).waterfall('agent/pre-step',{...input,step:3},next)).toMatchObject({kind:'enter'});
      expect(next).toHaveBeenCalledTimes(2);
    }finally{await f.dispose();}
  });
  it.each([false,true])('restricts available tools and blocks unrelated scoped tools (shared files: %s)',async shared=>{
    const files=shared?[{id:'F1',name:'note.txt',size:0,sha256:'a'.repeat(64),data:''}]:undefined;
    const f=await fixture('review',schema,files);const body=vi.fn(async()=>({ok:true}));
    const definition={name:'unrelated',description:'test',parameters:{type:'object' as const},output:{schema:{type:'object' as const},render:()=>[{type:'text' as const,text:'test'}]},execute:body};
    const removeGlobal=f.ctx.tools.register(definition);
    try{
      expect(f.ctx.tools.schemas().map(t=>t.name)).toContain('unrelated');
      expect(f.ctx.tools.schemas(f.agent).map(t=>t.name).sort()).toEqual(shared?['butler_files','butler_read_file',TOOL_NAME]:[TOOL_NAME]);
      if(shared)await expect(f.ctx.tools.get('butler_read_file')!.execute({id:'F1'},f.exec('other-session'))).rejects.toThrow('BUTLER_PLUGIN_SESSION_MISMATCH');
      // This SDK exposes even restricted agents' *own* tool registrations.
      // The execution guard must still deny one installed after agent creation.
      const removeScoped=f.agent.ctx.tools.register({...definition,name:'scoped_tool'});
      try{
        const result=await f.ctx.tools.execute({calls:[{type:'tool-call',id:'denied-call' as never,name:'scoped_tool',arguments:JSON.stringify({})}],agent:f.agent,signal:new AbortController().signal});
        expect(result.results[0].result.isError).toBe(true);expect(body).not.toHaveBeenCalled();
      }finally{removeScoped();}
    }finally{removeGlobal();await f.dispose();}
  });
  it('rejects incomplete bindings and unsupported schemas without registering a tool',()=>{
    const ctx=new Context();new SystemPrompt(ctx,{});new ToolRuntime(ctx);installNativeExecutor(ctx);
    for(const config of [{phase:'plan'},{protocol:'future',sessionId:'s',phase:'plan',decisionSchema:schema},{protocol:PROTOCOL,sessionId:'s',phase:'other',decisionSchema:schema}])expect(()=>apply(ctx,config as Config)).toThrow('BUTLER_PLUGIN_INVALID_BINDING');
    expect(()=>apply(ctx,{protocol:PROTOCOL,sessionId:'s',phase:'plan',decisionSchema:{...schema,minProperties:1} as ObjectJsonSchema})).toThrow();
    expect(ctx.tools.schemas()).toEqual([]);
  });
  it('keeps the binding and schema fixed if the caller changes its configuration',async()=>{
    const ctx=new Context();new SystemPrompt(ctx,{});new ToolRuntime(ctx);installNativeExecutor(ctx);
    const config:Config={protocol:PROTOCOL,sessionId:'owned-session',phase:'plan',decisionSchema:structuredClone(schema)},dispose=apply(ctx,config);
    try{
      config.sessionId='other';config.phase='review';config.decisionSchema.additionalProperties=true;
      const exec={agent:{session:{id:'owned-session'}},signal:new AbortController().signal,concludeTurn:vi.fn()} as unknown as ToolRunContext;
      await expect(ctx.tools.get(TOOL_NAME)!.execute({...decision,extra:true},exec)).rejects.toThrow('BUTLER_PLUGIN_INVALID_DECISION');
      await expect(ctx.tools.get(TOOL_NAME)!.execute(decision,exec)).resolves.toMatchObject({sessionId:'owned-session',phase:'plan'});
    }finally{await dispose?.();}
  });
});

// Real SDK/Fiber fault injection: an observer failure cannot strand tool guards
// on an agent that continues living after its decision plugin is unloaded.
it('releases every scoped restriction on faulty plugin unload and remains reloadable',async()=>{
 const ctx=new Context();new SystemPrompt(ctx,{});new ToolRuntime(ctx);installNativeExecutor(ctx);new AgentRegistry(ctx);
 const errors:string[]=[];ctx.logger.exporter({colors:false,export:message=>{if(message.type==='error')errors.push(message.args.map(String).join(' '));}});
 let armed=false;ctx.on('system-prompt/change',()=>{if(armed)throw Error('INJECTED_PROMPT_OBSERVER');});
 ctx.tools.register({name:'unrelated',description:'test',parameters:{type:'object'},output:{schema:{type:'object'},render:()=>[]},execute:async()=>({})});
 const invokeOther=()=>ctx.tools.execute({calls:[{type:'tool-call',id:'other-call' as never,name:'unrelated',arguments:'{}'}],agent,signal:new AbortController().signal});
 const config:Config={protocol:PROTOCOL,sessionId:'owned-session',phase:'plan',decisionSchema:schema};
 const fiber=await ctx.plugin(plugin,config);
 const agent={id:'owned-session',session:{id:'owned-session'},status:'idle'} as Agent,scope=createScope(ctx,agent);Object.assign(agent,{ctx:scope.ctx});
 await scope.ctx.fiber.await();await scope.ctx.agents.register(agent);
 try{
  expect((await invokeOther()).results[0].result.isError).toBe(true);
  armed=true;await fiber.dispose();await fiber.await();armed=false;
  expect(ctx.agents.get(agent.id)).toBe(agent);
  expect(ctx.tools.get(TOOL_NAME)).toBeUndefined();expect((await invokeOther()).results[0].result.isError).toBe(false);
  expect(ctx.tools.schemas(agent).map(t=>t.name)).toContain('unrelated');
  expect(errors.join(' ')).toContain('INJECTED_PROMPT_OBSERVER');
  await fiber.dispose();
  const replacement=await ctx.plugin(plugin,config);await agentEvents(ctx,agent).serial('agent/created',{source:'startup'});
  expect((await invokeOther()).results[0].result.isError).toBe(true);
  await replacement.dispose();await replacement.await();expect((await invokeOther()).results[0].result.isError).toBe(false);
 }finally{armed=false;await scope.dispose();await ctx.fiber.dispose();}
});
