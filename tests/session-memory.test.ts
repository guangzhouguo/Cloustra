import {expect,it} from 'vitest';
import {buildSessionMemory,memoryContext,readMemorySource,selectSessionMemory} from '../src/server/session-memory';
import {nativePrompt} from '../src/server/uw-chatgpt/native-history';
import type {DialogueMessage,SessionDialogueSnapshot} from '../src/shared/session-dialogue';

const row=(id:string,text:string,role:DialogueMessage['role']='user'):DialogueMessage=>({id,role,text,timestamp:null});
const snapshot=(messages:DialogueMessage[]):SessionDialogueSnapshot=>({sessionId:'session-a',messages,complete:true,note:'',revision:'r1',observedAt:'now'});

it('recalls a previously omitted constraint after the delivery cursor advanced, within the transport budget',()=>{
 const main=snapshot([row('old','普通背景。'.repeat(900)+'这个项目禁止自动部署，发布前必须确认。'),...Array.from({length:30},(_,i)=>row(`n${i}`,`第 ${i} 次普通进度说明。`))]);
 const baseline=nativePrompt(main,[],'first','总结进展',null,undefined,'baseline');
 expect(baseline.prompt).not.toContain('禁止自动部署');
 const before=JSON.stringify(main);
 const next=nativePrompt(main,baseline.hashes,'next','这个项目的部署限制是什么？',null,baseline.cursor);
 expect(next.changedCount).toBe(0);expect(next.prompt).toContain('禁止自动部署');
 expect(next.prompt).toContain('"messageId":"old"');expect(next.prompt).toContain('"kind":"constraint"');
 expect(Buffer.byteLength(next.prompt)).toBeLessThan(55000);expect(JSON.stringify(main)).toBe(before);
});

it('keeps correction scope and speaker attribution instead of manufacturing an authoritative state',()=>{
 const main=snapshot([row('a','项目甲必须使用 4327 端口。'),row('b','更正：仅项目乙改为 4330；项目甲保持不变。'),row('c','任务状态：已完成单元测试；尚未验证真机。','assistant')]);
 const text=memoryContext(main,'端口和验证状态');
 expect(text).toContain('项目甲必须使用 4327');expect(text).toContain('仅项目乙改为 4330');expect(text).toContain('尚未验证真机');
 const entries=selectSessionMemory(buildSessionMemory(main),'端口和验证状态').entries;
 expect(entries.find(e=>e.source.messageId==='c')).toMatchObject({kind:'task-state',role:'assistant'});
 expect(entries.every(e=>main.messages.find(m=>m.id===e.source.messageId)!.text.slice(e.source.start,e.source.end)===e.text)).toBe(true);
});

it('retrieves exact facts with no classifier keyword, even in the middle of a long message',()=>{
 const main=snapshot([row('fact','背景文字。'.repeat(500)+'导出文件路径是 /tmp/report-final.csv。'+'其余说明。'.repeat(500))]);
 const found=selectSessionMemory(buildSessionMemory(main),'导出文件路径').entries;
 expect(found.some(e=>e.kind==='reference'&&e.text.includes('/tmp/report-final.csv'))).toBe(true);
});

it('rejects edited, deleted and cross-scope references and reads Unicode originals without loss',()=>{
 const text='约束：禁止自动部署。'+'🙂原始细节'.repeat(200),main=snapshot([row('one',text)]);
 const source=buildSessionMemory(main).entries[0]!.source;
 let offset=0,joined='';
 for(;;){const page=readMemorySource(main,'main',source,257,offset);joined+=page.text;if(page.nextOffset===null)break;offset=page.nextOffset;}
 expect(joined).toBe(text);
 for(const changed of [snapshot([]),snapshot([row('one','已修改')]),{...main,sessionId:'other'}])expect(()=>readMemorySource(changed,'main',source)).toThrow();
 expect(()=>readMemorySource(main,'discussion',source)).toThrow();
 expect(()=>readMemorySource(main,'main',{...source,end:text.length+1})).toThrow();
});

it('does not reuse removed facts and reconstructs the same view from persisted source JSON',()=>{
 const main=snapshot([row('one','禁止修改正式环境。')]);
 expect(memoryContext(JSON.parse(JSON.stringify(main)),'环境')).toBe(memoryContext(main,'环境'));
 expect(memoryContext(snapshot([]),'环境')).toBe('');
 expect(memoryContext(snapshot([row('one','更正：本次只分析测试环境。')]),'环境')).not.toContain('禁止修改正式环境');
 const first=nativePrompt(main,[],'r1','环境');
 const removed=nativePrompt(snapshot([]),first.hashes,'r2','环境',null,first.cursor);
 expect(removed.prompt).toContain('旧内容或旧引用已失效');expect(removed.prompt).toContain('"messageIds":["one"]');
 const partial=nativePrompt({...snapshot([]),complete:false},first.hashes,'r2','环境',null,first.cursor);
 expect(partial.prompt).not.toContain('旧内容或旧引用已失效');
});

it('discloses partial coverage and bounds memory and large native contexts',()=>{
 const main={...snapshot(Array.from({length:500},(_,i)=>row(String(i),`任务状态：编号 ${i} 尚未执行。`+'其他说明。'.repeat(100)))),complete:false};
 const memory=memoryContext(main,'任务状态',3500);
 expect(Buffer.byteLength(memory)).toBeLessThanOrEqual(3500);expect(memory).toContain('"sourceComplete":false');
 expect(Buffer.byteLength(nativePrompt(main,[],'r','当前任务状态').prompt)).toBeLessThan(55000);
 expect(memoryContext(main,'任务',10)).toBe('');
});
