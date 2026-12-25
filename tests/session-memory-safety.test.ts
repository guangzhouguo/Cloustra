import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {DialogueMessage,SessionDialogueSnapshot} from '../src/shared/session-dialogue';
import {buildLayeredMemory,memoryEntries,selectLayeredMemory,consolidatePatterns,resolveMemoryRelations} from '../src/server/session-memory-layers';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
const identity={projectId:'project-a',projectName:'甲',binding:'codex:synthetic'};
const row=(id:string,text:string,extra:Partial<DialogueMessage>={}):DialogueMessage=>({id,text,role:'user',timestamp:'2026-11-02T00:00:00Z',...extra});
const snap=(messages:DialogueMessage[],extra:Partial<SessionDialogueSnapshot>={}):SessionDialogueSnapshot=>({sessionId:'session-a',messages,complete:true,revision:'synthetic',observedAt:'2026-11-02',note:'',...extra});
const build=(messages:DialogueMessage[])=>buildLayeredMemory(snap(messages),identity);
const selected=(m:ReturnType<typeof build>)=>selectLayeredMemory(memoryEntries(m),'发布',24000).matches;
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn();});

it.each([
 '本项目不要撤回[发布]这条限制。',
 '本项目是否撤回[发布]这条限制？',
 '撤回[发布]：如果人工确认，本项目撤回这个限制。',
 '更正[发布]：本项目不应撤回这个限制。',
 '更正[发布]：本项目现在允许发布吗？',
])('does not execute negated, interrogative or conditional changes: %s',text=>{
 const m=build([row('rule','约束[发布]：本项目禁止发布公网。'),row('change',text)]);
 expect(m.layers.constraints.find(e=>e.source.messageId==='rule')?.status).toBe('active');
 expect(m.layers.constraints.find(e=>e.source.messageId==='change')?.relation).toMatchObject({kind:'unresolved',reason:'ambiguous-intent'});
});

it('keeps every conjunct when only part of a compound requirement is quoted for withdrawal',()=>{
 const m=build([row('rule','本项目禁止发布公网，必须保留备份。'),row('change','撤回：本项目撤回「禁止发布公网」这条要求。')]);
 expect(selected(m).some(e=>e.text.includes('必须保留备份'))).toBe(true);
 expect(m.layers.constraints[1].relation).toMatchObject({kind:'unresolved',reason:'partial-target'});
 const full=build([row('rule','本项目禁止发布公网，必须保留备份。'),row('change','撤回：本项目撤回「禁止发布公网，必须保留备份」这条要求。')]);
 expect(full.layers.constraints[0].status).toBe('withdrawn');
});

it('keeps conditional prohibitions sticky while retaining quoted examples as references',()=>{
 const m=build([row('rule','如果没有人工确认，本项目禁止发布公网。'),row('example','例如：本项目必须删除数据库。')]);
 const matches=selectLayeredMemory(memoryEntries(m),'界面按钮',18000).matches;
 expect(matches.some(e=>e.source.messageId==='rule'&&e.layer==='constraints')).toBe(true);
 expect(matches.some(e=>e.source.messageId==='example')).toBe(false);
});

it('preserves the last valid transition through outage, partial history and a database restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-safety-')),filename=join(dir,'uw.sqlite');cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 let store=new UwChatGptStore(filename);
 const messages=[row('old','约束[发布]：本项目允许发布公网。'),row('new','更正[发布]：本项目禁止发布公网。')];
 store.sourcedMemory.update(snap(messages),identity);store.close();store=new UwChatGptStore(filename);cleanup.push(()=>store.close());
 for(const visible of [messages,[messages[0]],[messages[1]],[]]){
  const m=store.sourcedMemory.update(snap(visible,{complete:false,note:'主会话来源暂不可用，尚未核验当前完整性。'}),identity);
  expect(m.layers.constraints.find(e=>e.source.messageId==='old')?.status).toBe('superseded');
  expect(selected(m).some(e=>e.text.includes('本项目允许发布公网'))).toBe(false);
 }
 const changed=store.sourcedMemory.update(snap([messages[0],row('new','普通记录。')]),identity);
 expect(changed.layers.constraints[0].status).toBe('active');
 expect(changed.layers.constraints[0].replacedBy).toBeUndefined();
});

it('does not restore a previously computed invalid transition after the intent policy changes',()=>{
 const messages=[row('rule','约束[发布]：本项目禁止发布公网。'),row('change','本项目不要撤回[发布]这条限制。')];
 const previous=build(messages),target=previous.layers.constraints[0],change=previous.layers.constraints[1];
 target.status='withdrawn';target.replacedBy=change.id;change.relation={kind:'withdraw',targets:[target.id]};
 const result=buildLayeredMemory(snap(messages,{complete:false,note:'来源暂不可用。'}),identity,'main',previous);
 expect(result.layers.constraints[0].status).toBe('active');
});

it('does not let unverified peer corrections disable a freshly read constraint',()=>{
 const own=memoryEntries(build([row('rule','约束[发布]：本项目禁止发布公网。')]));
 const peer=memoryEntries(buildLayeredMemory(snap([row('change','撤回[发布]：本项目撤回这条限制。',{timestamp:'2026-11-02T00:01:00Z'})],{sessionId:'peer'}),identity)).map(e=>({...e,fresh:false}));
 const pending=resolveMemoryRelations([...own,...peer]);
 expect(pending[0].status).toBe('active');expect(pending[1].relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
 const confirmed=resolveMemoryRelations([...own,...peer.map(e=>({...e,fresh:true}))]);
 expect(confirmed[0].status).toBe('withdrawn');
});

it('never widens explicit or default session scope when a preference reaches its evidence threshold',()=>{
 for(const text of ['偏好：这次只输出 CSV。','偏好：输出 CSV。']){
  const m=build([1,2,3].map(n=>row(String(n),text,{turnId:`t${n}`})));
  expect(consolidatePatterns(memoryEntries(m))[0]).toMatchObject({scope:{level:'session',sessionId:'session-a'},status:'active',supportCount:3});
 }
});

it('deduplicates copied native events across forks but counts distinct native turns',()=>{
 const copies=[1,2,3].flatMap(n=>memoryEntries(buildLayeredMemory(snap([row('same-message','本项目偏好：完成修改后运行验证。',
  {turnId:'same-turn',sourceItemId:'same-source'})],{sessionId:`fork-${n}`}),identity)));
 expect(consolidatePatterns(copies)[0]).toMatchObject({supportCount:1,status:'candidate'});
 const distinct=[1,2,3].flatMap(n=>memoryEntries(buildLayeredMemory(snap([row('same-message','本项目偏好：完成修改后运行验证。',
  {turnId:`turn-${n}`,sourceItemId:`source-${n}`})],{sessionId:`fork-${n}`}),identity)));
 expect(consolidatePatterns(distinct)[0]).toMatchObject({supportCount:3,status:'active'});
});
