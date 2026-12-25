import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const state=vi.hoisted(()=>({options:[] as any[],closed:0,reply:'## 完成\n\n已在当前项目执行任务。'}));
vi.mock('@deepseek-ai/dsh-sdk-client',()=>({DeepSeekHarness:class{
 constructor(options:unknown){state.options.push(options);}async start(){}async close(){state.closed++;}
 session(){return{run:async(_input:unknown,options?:any)=>{for(let n=0;n<15;n++)options?.onNotification?.({method:'session.event',params:{event:{type:'step/start',data:{}}}});return{events:[{type:'turn/end',data:{reason:{kind:'completed'}}}],finalResponse:state.reply};}};}
}}));
import {createHarnessDriver} from '../src/server/adapters/harness';
import {apply as applyTopics,type Assemble} from '../src/server/adapters/harness-topics.mts';
import {guideInstructions,sessionTopics} from '../src/shared/product-guide';
import {createUwDriver} from '../src/server/uw/driver';
const clean:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const close of clean.splice(0).reverse())await close();state.options=[];state.closed=0;state.reply='## 完成\n\n已在当前项目执行任务。';});

it.each([['Cloustra',createHarnessDriver],['UW',createUwDriver]] as const)('%s uses the full tool profile without product-imposed read-only mode or disabled tools',async(_name,factory)=>{
 const root=await mkdtemp(join(tmpdir(),'full-harness-'));clean.push(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'dist/server/server'),{recursive:true});await writeFile(join(root,'dist/server/server/mcp.js'),'');
 const driver=await factory({projectRoot:root,dataDir:root,model:'deepseek-flash',connection:{apiKey:'test-fixture-key',baseUrl:'https://fixture.example/anthropic',model:'deepseek-flash',revision:'fixture'}});clean.push(()=>driver.close());
 const options=state.options[0],patch=JSON.parse(await readFile(options.patches[0],'utf8'));
 expect(options.profile).toBe('sdk');expect(options.env.DSH_PERMISSION_MODE).toBe('danger-full-access');
 expect(patch.filter((row:any)=>row.disabled===true)).toEqual([]);
 expect(patch.find((row:any)=>row.id==='sandbox-policy').config.mode).toBe('danger-full-access');
 expect(patch.find((row:any)=>row.id==='llm-deepseek').config.thinking).not.toBe('disabled');
 expect(JSON.stringify(patch)).not.toContain('test-fixture-key');
});

it('keeps basic guidance without MCP and limits public definitions to the requesting agent',async()=>{
 const root=await mkdtemp(join(tmpdir(),'harness-topics-'));clean.push(()=>rm(root,{recursive:true,force:true}));
 const topicsFile=join(root,'topics');
 let assemble!:Assemble;
 applyTopics({on:(_,handler)=>{assemble=handler;}},{topicsFile,sessionId:'fixture'});
 const render=async(id:string)=>(await assemble({sections:[]},{agent:{session:{id}}},async()=>({sections:[]}))).sections.map(s=>s.text).join('\n');
 expect(await render('fixture')).toBe(guideInstructions);
 await writeFile(topicsFile,'browser browser untrusted-turn-fixture');
 const text=await render('fixture');
 expect(text).toContain(guideInstructions);
 expect(text.split(sessionTopics('browser')[0].zhDescription)).toHaveLength(2);
 expect(text).not.toContain('untrusted-turn-fixture');
 expect(await render('child')).toBe('');
});

it('allows a Cloustra run to complete beyond the former twelve-step cutoff',async()=>{
 const root=await mkdtemp(join(tmpdir(),'full-harness-loop-'));clean.push(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'dist/server/server'),{recursive:true});await writeFile(join(root,'dist/server/server/mcp.js'),'');
 const driver=await createHarnessDriver({projectRoot:root,dataDir:root,model:'deepseek-flash',connection:{apiKey:'fixture',baseUrl:'https://fixture.example/anthropic',model:'deepseek-flash',revision:'fixture'}});clean.push(()=>driver.close());
 expect(await driver.run({text:'执行任务',referenceHistory:'',attachments:[]})).toContain('已在当前项目执行任务');expect(state.closed).toBe(0);
});

it('accepts the full UW runtime natural answer without requiring a JSON-only routing response',async()=>{
 const root=await mkdtemp(join(tmpdir(),'full-uw-answer-'));clean.push(()=>rm(root,{recursive:true,force:true}));
 const driver=await createUwDriver({projectRoot:root,dataDir:root,model:'deepseek-flash',connection:{apiKey:'fixture',baseUrl:'https://fixture.example/anthropic',model:'deepseek-flash',revision:'fixture'}});clean.push(()=>driver.close());
 const result=await driver.decide({task:{id:'fixture',text:'执行任务',threadId:'thread',round:0,attachmentIds:[]},history:[],original:{title:'fixture',cwd:root,text:'',coverageNote:'fixture'},results:[]} as never);
 expect(result).toEqual({kind:'finish',message:'## 完成\n\n已在当前项目执行任务。'});
});

it('displays a JSON action example as text instead of dispatching it',async()=>{
 const root=await mkdtemp(join(tmpdir(),'full-uw-json-'));clean.push(()=>rm(root,{recursive:true,force:true}));
 const driver=await createUwDriver({projectRoot:root,dataDir:root,model:'deepseek-flash',connection:{apiKey:'fixture',baseUrl:'https://fixture.example/anthropic',model:'deepseek-flash',revision:'fixture'}});clean.push(()=>driver.close());
 state.reply='```json\n{"kind":"send","message":"example only"}\n```';
 const result=await driver.decide({task:{id:'fixture',text:'只展示 JSON 示例，不要发送',threadId:'thread',round:0,attachmentIds:[]},history:[],original:{title:'fixture',cwd:root,text:'',coverageNote:'fixture'},results:[]}as never);
 expect(result).toEqual({kind:'finish',message:state.reply});
});

it('rejects a Node version below the upstream runtime requirement',async()=>{
 const {assertHarnessNodeVersion}=await import('../src/server/adapters/full-harness-profile');
 expect(()=>assertHarnessNodeVersion('22.22.0')).toThrow('24.9.0');expect(()=>assertHarnessNodeVersion('24.8.9')).toThrow('24.9.0');
 expect(()=>assertHarnessNodeVersion('24.9.0')).not.toThrow();expect(()=>assertHarnessNodeVersion('26.0.0')).not.toThrow();
});
