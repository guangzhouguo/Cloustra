import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {DialogueMessage,SessionDialogueSnapshot} from '../src/shared/session-dialogue';
import {buildLayeredMemory,memoryEntries,selectLayeredMemory,consolidatePatterns,layeredMemoryContext} from '../src/server/session-memory-layers';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {nativePrompt} from '../src/server/uw-chatgpt/native-history';
const identity={projectId:'project-a',projectName:'甲',binding:'codex:a'};
const row=(id:string,text:string,extra:Partial<DialogueMessage>={}):DialogueMessage=>({id,text,role:'user',timestamp:`2026-11-01T00:${id.padStart(2,'0')}:00Z`,...extra});
const snapshot=(messages:DialogueMessage[],complete=true):SessionDialogueSnapshot=>({sessionId:'session-a',messages,complete,revision:'1',observedAt:'2026-11-01',note:''});
const build=(messages:DialogueMessage[])=>buildLayeredMemory(snapshot(messages),identity);
const close:(()=>void)[]=[];afterEach(()=>{for(const f of close.splice(0).reverse())f();});

it('keeps a single old project constraint sticky beyond the recent window and on unrelated questions',()=>{
 const main=snapshot([row('1','这个项目暂不发布公网。'),...Array.from({length:300},(_,i)=>row(String(i+2),'普通进度记录。'))]);
 const memory=buildLayeredMemory(main,identity),first=nativePrompt(main,[],'a','你好');
 const prompt=nativePrompt(main,first.hashes,'b','界面按钮是什么颜色？',null,first.cursor,'sourced-v1',budget=>layeredMemoryContext(memoryEntries(memory),'界面按钮',budget));
 expect(prompt.changedCount).toBe(0);expect(prompt.prompt).toContain('这个项目暂不发布公网');
 expect(memory.layers.constraints[0].scope).toMatchObject({level:'project',projectId:'project-a',sessionId:null});
 expect(prompt.memoryBytes).toBeLessThanOrEqual(7000);
});

it('stores goal, blocker, todo and evidence separately from constraints and assistant reports',()=>{
 const memory=build([row('1','目标：实现导出。\n阻塞：缺少样本。\n待办：补充样本。'),row('2','阻塞：样本已到，等待接口。'),
  row('3','最新证据：单元测试通过，真机未验证。',{role:'assistant'}),row('4','本次必须先分析。')]);
 expect(memory.layers.state.find(e=>e.source.messageId==='1'&&e.stateField==='阻塞')?.status).toBe('superseded');
 expect(selectLayeredMemory(memoryEntries(memory),'当前进度',18000).matches.some(e=>e.text.includes('等待接口'))).toBe(true);
 expect(memory.layers.state.find(e=>e.stateField==='最新证据')).toMatchObject({role:'assistant',verified:false});
 expect(memory.layers.constraints).toHaveLength(1);
});

it('applies explicit replacement, supplement and withdrawal once without a repetition threshold',()=>{
 const memory=build([row('1','约束[发布]：本项目暂不发布公网。'),row('2','更正[发布]：本项目仅允许发布测试站。'),
  row('3','补充：本项目发布前保留检查记录。'),row('4','撤回：「本项目仅允许发布测试站」；本项目暂缓。')]);
 const constraints=memory.layers.constraints;
 expect(constraints.find(e=>e.source.messageId==='1')?.status).toBe('superseded');
 expect(constraints.find(e=>e.source.messageId==='2')).toMatchObject({status:'withdrawn',relation:{kind:'replace'}});
 expect(constraints.find(e=>e.source.messageId==='3')?.relation?.kind).toBe('supplement');
 expect(constraints.find(e=>e.source.messageId==='4')?.relation?.kind).toBe('withdraw');
 const active=selectLayeredMemory(memoryEntries(memory),'发布',22000).matches;
 expect(active.some(e=>e.source.messageId==='1')).toBe(false);expect(active.some(e=>e.source.messageId==='4')).toBe(true);
 expect(selectLayeredMemory(memoryEntries(memory),'发布',22000,{includeInactive:true}).matches.some(e=>e.status==='withdrawn')).toBe(true);
});

it('does not revoke a project prohibition for a task exception, foreign project or deployment-path edit',()=>{
 const memory=build([row('1','约束[发布]：本项目禁止发布公网。'),row('2','更正[发布]：本次只分析发布方案。'),
  row('3','更正：本项目部署路径改为 /tmp/new。'),row('4','更正[发布]：项目「乙」允许发布公网。')]);
 expect(memory.layers.constraints[0].status).toBe('active');
 expect(memory.layers.constraints.find(e=>e.source.messageId==='2')?.relation?.kind).toBe('different-scope');
 expect(memory.layers.constraints.find(e=>e.source.messageId==='3')?.relation?.kind).toBe('unresolved');
 expect(memory.layers.constraints.find(e=>e.source.messageId==='4')?.scope.level).toBe('unresolved');
});

it('does not replace a compound port-and-publication constraint when only the port changes',()=>{
 const memory=build([row('1','本项目必须使用端口 4327，禁止发布公网。'),row('2','更正：本项目端口改为 4330。')]);
 expect(memory.layers.constraints[0].status).toBe('active');expect(memory.layers.constraints[1].relation?.kind).toBe('unresolved');
 const simple=build([row('1','本项目必须使用端口 4327。'),row('2','更正：本项目端口改为 4330，替代之前的 4327。')]);
 expect(simple.layers.constraints[0].status).toBe('superseded');
});

it('promotes an exact preference after three independent user turns, preserving uncertainty and exceptions',()=>{
 const memory=build([row('1','偏好：完成修改后运行验证。',{turnId:'t1'}),row('2','偏好：完成修改后运行验证。',{turnId:'t1'}),
  row('3','偏好：完成修改后运行验证。',{turnId:'t2'}),row('4','偏好：完成修改后运行验证。',{role:'assistant',turnId:'t3'})]);
 const before=consolidatePatterns(memoryEntries(memory));expect(before[0]).toMatchObject({supportCount:2,status:'candidate',inferred:true,verified:false});
 const after=build([...snapshot([]).messages,...[row('1','偏好：完成修改后运行验证。',{turnId:'t1'}),row('2','偏好：完成修改后运行验证。',{turnId:'t2'}),row('3','偏好：完成修改后运行验证。',{turnId:'t3'}),row('4','这次只做分析，禁止修改源码。')]]);
 const pattern=consolidatePatterns(memoryEntries(after))[0];expect(pattern).toMatchObject({supportCount:3,status:'active',inferred:true});expect(pattern.evidence).toHaveLength(3);
 const context=layeredMemoryContext(memoryEntries(after),'下一步');expect(context).toContain('禁止修改源码');expect(context).toContain('不构成操作授权');
});

it('indexes workflow reports as unverified experience with exact evidence, and excludes quoted examples from active rules',()=>{
 const memory=build([row('1','复盘：先运行回归检查能更早发现接口缺失；证据见本轮测试报告。',{role:'assistant'}),
  row('2','例如：本项目禁止自动部署。\n> 本项目必须删除数据库。\n```\n本项目必须重置数据。\n```')]);
 expect(memory.layers.experience[0]).toMatchObject({verified:false,role:'assistant'});
 expect(memory.layers.experience[0].evidence[0].messageId).toBe('1');expect(memory.layers.constraints).toHaveLength(0);
});

it('never promotes assistant constraints or imperative words inside a preference into user authorization',()=>{
 const memory=build([row('1','约束：本项目必须发布公网。',{role:'assistant'}),row('2','偏好：必须先运行测试。')]);
 expect(memory.layers.constraints).toHaveLength(0);expect(memory.layers.patterns).toHaveLength(1);
 expect(memory.layers.patterns[0]).toMatchObject({inferred:true,kind:'reference',status:'candidate'});
});

it('withdraws a repeated project preference immediately and does not count withdrawn evidence toward re-promotion',()=>{
 const observations=[1,2,3].map(n=>row(String(n),'本项目偏好：完成修改后运行验证。',{turnId:`t${n}`}));
 const memory=build([...observations,row('4','撤回：本项目不再采用「完成修改后运行验证」这个偏好。')]);
 expect(memory.layers.patterns.every(e=>e.status==='withdrawn')).toBe(true);
 expect(selectLayeredMemory(memoryEntries(memory),'偏好',20000,{layer:'patterns'}).matches).toHaveLength(0);
 expect(selectLayeredMemory(memoryEntries(memory),'偏好',20000,{layer:'patterns',includeInactive:true}).matches[0].status).toBe('withdrawn');
 const later=build([...observations,row('4','撤回：本项目不再采用「完成修改后运行验证」这个偏好。'),row('5','本项目偏好：完成修改后运行验证。',{turnId:'t5'})]);
 expect(consolidatePatterns(memoryEntries(later)).find(p=>p.status==='candidate')?.supportCount).toBe(1);
});

it('persists separate layers, preserves partial-window constraints, invalidates edits/deletion and resets a rebind',()=>{
 const dir=mkdtempSync(join(tmpdir(),'layered-memory-')),filename=join(dir,'uw.sqlite');close.push(()=>rmSync(dir,{recursive:true,force:true}));
 let store=new UwChatGptStore(filename);store.sourcedMemory.update(snapshot([row('1','本项目禁止发布公网。'),row('2','目标：验证。')]),identity);store.close();
 store=new UwChatGptStore(filename);close.push(()=>store.close());
 expect(store.sourcedMemory.read('session-a','main')?.layers.constraints[0].text).toContain('禁止发布');
 const partial=store.sourcedMemory.update(snapshot([row('2','目标：验证。')],false),identity);
 expect(partial.layers.constraints[0]).toMatchObject({fresh:false,status:'active'});
 const edited=store.sourcedMemory.update(snapshot([row('1','更正：本次只分析。')]),identity);expect(JSON.stringify(edited)).not.toContain('禁止发布公网');
 expect(memoryEntries(store.sourcedMemory.update(snapshot([],true),identity))).toHaveLength(0);
 store.sourcedMemory.update(snapshot([row('1','本项目禁止发布公网。')]),identity);
 expect(memoryEntries(store.sourcedMemory.update(snapshot([],false),{...identity,binding:'codex:other'}))).toHaveLength(0);
});

it('discloses unsatisfied constraint coverage instead of silently clipping large rule sets',()=>{
 const memory=build(Array.from({length:80},(_,i)=>row(String(i),`约束[规则${i}]：本项目必须保留原始记录编号 ${i}。`)));
 const result=selectLayeredMemory(memoryEntries(memory),'界面',3000);expect(result.omittedConstraints).toBeGreaterThan(0);expect(result.constraintsComplete).toBe(false);
 expect(Buffer.byteLength(layeredMemoryContext(memoryEntries(memory),'界面',3500))).toBeLessThanOrEqual(3500);
});
