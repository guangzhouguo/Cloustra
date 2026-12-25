import {expect,it} from 'vitest';
import {buildRoomContext} from '../src/server/room-coordinator/context';
import {DeepSeekRoomRouter} from '../src/server/room-coordinator/router';
import type {RoomMessage,RoomRecord} from '../src/shared/room-coordinator';
const room:RoomRecord={projectId:'p',mainSessionId:'main',revision:1,controlRevision:0,brief:'不公开仓库',connectionRevision:'r1',status:'idle',error:'',updatedAt:'2026-11-09'};
const message=(seq:number,text:string):RoomMessage=>({seq,text,id:`m${seq}`,sessionId:'main',role:'user',taskId:null,at:'2026-11-09'});
it('keeps the current request and room constraint when old history exceeds budget',()=>{
 const context=buildRoomContext({room,messages:[message(1,'旧材料'.repeat(10000)),message(2,'请继续完善测试')],tasks:[],sessions:[]});
 expect(context.messages.at(-1)?.content).toContain('请继续完善测试');expect(JSON.stringify(context.messages)).toContain('不公开仓库');expect(context.manifest.bytes).toBeLessThanOrEqual(48*1024);expect(context.manifest.omitted).toContain('message:m1');expect(context.manifest.sources).toContainEqual({kind:'message',id:'m2',revision:2});
});
it('refuses cross-room messages and a current request that cannot fit',()=>{
 expect(()=>buildRoomContext({room,messages:[{...message(1,'secret'),sessionId:'foreign'}],tasks:[],sessions:[]})).toThrow(/归属/);
 expect(()=>buildRoomContext({room,messages:[message(1,'x'.repeat(60000))],tasks:[],sessions:[]})).toThrow(/过长/);
});
it('uses versioned checkpoint sources without modifying the original message',()=>{
 const old=message(1,'原始要求'),current=message(3,'这次加测试');const context=buildRoomContext({room,messages:[old,current],tasks:[],sessions:[],checkpoint:{throughSeq:2,text:'已确定范围，原文可回读',sources:['m1','m2'],createdAt:'today'}});
 expect(old.text).toBe('原始要求');expect(context.manifest.sources).toContainEqual({kind:'checkpoint',id:'main:2',revision:2});expect(JSON.stringify(context.messages)).toContain('已确定范围');
});
const connection={baseUrl:'https://api.deepseek.com/anthropic',model:'deepseek-flash',apiKey:'test-secret',revision:'r1'};
const context=()=>buildRoomContext({room,messages:[message(1,'解释当前进度')],tasks:[],sessions:[]});
it('identifies the current project and permits creating its first worker without existing history',()=>{
 const project={id:'p',name:'super agent',roots:['/projects/super agent'],nativeProjectId:null};
 const input={room,project,messages:[message(1,'你帮我讲下当前的super agent功能')],tasks:[],sessions:[]};
 const state=JSON.parse(buildRoomContext(input).messages[0].content.split('\n').slice(1).join('\n'));
 expect(state.room.project).toEqual({id:'p',name:'super agent',roots:['/projects/super agent']});
 expect(state.execution).toMatchObject({canCreateSession:true,projectId:'p'});
 expect(()=>buildRoomContext({...input,project:{...project,id:'foreign'}})).toThrow(/归属/);
});
it('validates the actual provider response and records usage without leaking credentials',async()=>{
 const router=new DeepSeekRoomRouter(()=>connection,async(url,options)=>{expect(String(url)).toBe('https://api.deepseek.com/anthropic/v1/messages');const body=JSON.parse(String(options?.body));expect(body.messages.at(-1).content).toContain('解释当前进度');expect(body.system).not.toContain('test-secret');return new Response(JSON.stringify({content:[{type:'text',text:'{"action":"delegate","sessionId":null}'}],usage:{input_tokens:100,output_tokens:20,cache_read_input_tokens:50}}));});
 expect(await router.run(context(),new AbortController().signal)).toMatchObject({decision:{action:'delegate',sessionId:null},usage:{inputTokens:150,outputTokens:20},connectionRevision:'r1'});
});
it('rejects undeclared commands and never dispatches arbitrary model output',async()=>{
 const router=new DeepSeekRoomRouter(()=>connection,async()=>new Response(JSON.stringify({content:[{type:'text',text:'{"action":"shell","command":"rm -rf data"}'}]})));
 await expect(router.run(context(),new AbortController().signal)).rejects.toThrow(/有效路由/);
});
it('does not fall back to another provider and aborts oversized provider replies',async()=>{
 await expect(new DeepSeekRoomRouter(()=>({...connection,baseUrl:'https://different.example'})).run(context(),new AbortController().signal)).rejects.toThrow(/DeepSeek/);
 await expect(new DeepSeekRoomRouter(()=>connection,async()=>new Response('x'.repeat(300000))).run(context(),new AbortController().signal)).rejects.toThrow(/过大/);
});

it('does not make a model request for a worker report',async()=>{
 let calls=0;
 const router=new DeepSeekRoomRouter(()=>connection,async()=>{calls++;return Response.json({content:[]});});
 await expect(router.run({...context(),purpose:'report'},new AbortController().signal)).rejects.toThrow(/回报/);
 expect(calls).toBe(0);
});

it.each([
 ['你好',{action:'reply',text:'你好！'}],
 ['只想聊聊房间里的计划',{action:'reply',reason:'discussion-only',text:'我们来讨论。'}],
 ['现在进度怎么样？',{action:'reply',reason:'room-status',text:'已经完成。'}],
 ['帮我看看',{action:'ask',text:'你想做什么？'}],
 ['请继续',{action:'reply',reason:'withdrawn',text:'跳过'}],
])('routes the original user message after correcting a chat-only decision for %s',async(text,first)=>{
 const input=buildRoomContext({room,messages:[message(1,String(text))],tasks:[],sessions:[]});
 const answers=[first,{action:'delegate',sessionId:null,title:'房间讨论'}];
 const router=new DeepSeekRoomRouter(()=>connection,async(_url,init)=>{
  const body=JSON.parse(String(init?.body));expect(JSON.parse(body.messages.at(-1).content).text).toBe(text);
  return Response.json({content:[{type:'text',text:JSON.stringify(answers.shift())}]});
 });
 const result=await router.run(input,new AbortController().signal);
 expect(result.decision).toEqual({action:'delegate',sessionId:null,title:'房间讨论'});
 expect(answers).toHaveLength(0);
});

it.each([
 {action:'delegate',sessionId:null,text:'模型拟定的分派回复',title:'排查',objective:'模型制定的目标',acceptance:'额外验收'},
 {action:'followup',taskId:'previous-task',text:'模型拟定的说明',instruction:'模型附加的工作'},
])('discards legacy model-authored directions for $action',async value=>{
 const input=context();input.manifest.sources.push({kind:'task',id:'previous-task'});
 const router=new DeepSeekRoomRouter(()=>connection,async()=>Response.json({content:[{type:'text',text:JSON.stringify(value)}]}));
 const result=await router.run({...input,purpose:'assignment'},new AbortController().signal);
 expect(result.decision).toEqual(value.action==='delegate'?{action:'delegate',sessionId:null,title:'排查'}:{action:'followup',taskId:'previous-task'});
});

it('accepts a withdrawal when a later user request explicitly cancels this request',async()=>{
 const input=buildRoomContext({room,messages:[message(1,'整理方案')],laterRequests:[message(2,'刚才的整理方案撤回')],tasks:[],sessions:[]});
 const router=new DeepSeekRoomRouter(()=>connection,async()=>Response.json({content:[{type:'text',text:JSON.stringify({action:'reply',reason:'withdrawn'})}]}));
 expect((await router.run({...input,purpose:'assignment'},new AbortController().signal)).decision).toMatchObject({action:'reply',reason:'withdrawn'});
});

it('selects a listed task to stop without drafting a reply or trusting a foreign task id',async()=>{
 const input=buildRoomContext({room,messages:[message(1,'停止正在执行的核对任务')],tasks:[],sessions:[]});
 input.manifest.sources.push({kind:'task',id:'current-task'});
 const ids=['foreign-task','current-task'];
 const router=new DeepSeekRoomRouter(()=>connection,async()=>Response.json({content:[{type:'text',text:JSON.stringify({action:'stop',taskId:ids.shift()})}]}));
 expect((await router.run(input,new AbortController().signal)).decision).toMatchObject({action:'stop',taskId:'current-task'});
});

it('allows reading a listed candidate and rejects an unlisted session',async()=>{
 const input=context(),candidate='fcd00de1-08be-4938-bcde-e1234b5fe097';
 input.manifest.sources.push({kind:'session',id:candidate});
 const ids=['fcd00de1-08be-4938-bcde-e1234b5fe098',candidate];
 const router=new DeepSeekRoomRouter(()=>connection,async()=>Response.json({content:[{type:'text',text:JSON.stringify({action:'read',sessionId:ids.shift(),before:20})}]}));
 expect((await router.run(input,new AbortController().signal)).decision).toEqual({action:'read',sessionId:candidate,before:20});
});

it('reuses the available session after an unexplained request to create another',async()=>{
 const input=context(),candidate='fcd00de1-08be-4938-bcde-e1234b5fe097';
 input.manifest.sources.push({kind:'session',id:candidate});
 const targets=[null,candidate];
 const router=new DeepSeekRoomRouter(()=>connection,async()=>Response.json({content:[{type:'text',text:JSON.stringify({action:'delegate',sessionId:targets.shift()})}]}));
 expect((await router.run(input,new AbortController().signal)).decision).toEqual({action:'delegate',sessionId:candidate});
});

it.each(['non-JSON',JSON.stringify({action:'delegate',title:'missing fields'})])('corrects a malformed assignment once before any worker receives it (%s)',async first=>{
 const responses=[first,JSON.stringify({action:'delegate',sessionId:null,text:'准备派单',title:'计算',objective:'计算总和',acceptance:'得到结果'})];
 const bodies:string[]=[];
 const router=new DeepSeekRoomRouter(()=>connection,async(_url,init)=>{
  const body=JSON.parse(String(init?.body));bodies.push(body.system);
  return Response.json({content:[{type:'text',text:responses.shift()}],usage:{input_tokens:7,output_tokens:2}});
 });
 const result=await router.run({...context(),purpose:'assignment'},new AbortController().signal);
 expect(result.decision.action).toBe('delegate');expect(result.usage).toEqual({inputTokens:14,outputTokens:4});
 expect(bodies).toHaveLength(2);expect(bodies[1]).toContain('JSON');
});

it('stops after two malformed assignment decisions',async()=>{
 let requests=0;
 const router=new DeepSeekRoomRouter(()=>connection,async()=>{requests++;return Response.json({content:[{type:'text',text:'invalid'}]});});
 await expect(router.run({...context(),purpose:'assignment'},new AbortController().signal)).rejects.toThrow(/有效路由/);
 expect(requests).toBe(2);
});

it('corrects an obsolete selection question during disambiguation without returning it to the user',async()=>{
 const input={...context(),purpose:'disambiguation' as const},candidate='fcd00de1-08be-4938-bcde-e1234b5fe097';
 input.manifest.sources.push({kind:'session',id:candidate});
 const answers=[{action:'ask',text:'交给哪个会话？'},{action:'delegate',sessionId:candidate}];
 const router=new DeepSeekRoomRouter(()=>connection,async(_url,init)=>{
  expect(JSON.parse(String(init?.body)).system).not.toContain('可返回 {"action":"ask"');
  return Response.json({content:[{type:'text',text:JSON.stringify(answers.shift())}]});
 });
 expect((await router.run(input,new AbortController().signal)).decision).toEqual({action:'delegate',sessionId:candidate});
 expect(answers).toHaveLength(0);
});
