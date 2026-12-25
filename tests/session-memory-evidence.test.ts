import {afterEach,expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import type {DialogueMessage,SessionDialogueSnapshot} from '../src/shared/session-dialogue';
import {buildLayeredMemory,buildLayeredEvidence,memoryEntries,resolveMemoryRelations,selectLayeredMemory,type LayeredMemory} from '../src/server/session-memory-layers';
import {SessionMemoryStore} from '../src/server/session-memory-store';
import {readMemorySource} from '../src/server/session-memory';
import {MemoryOrder,memoryMessageKey,memoryEvidenceOrder} from '../src/server/session-memory-order';
const identity={projectId:'project',projectName:'甲',binding:'codex:native'};
const row=(id:string,text:string,timestamp:string|null=null,extra:Partial<DialogueMessage>={}):DialogueMessage=>({id,text,role:'user',timestamp,turnId:'turn-'+id,sourceItemId:'item-'+id,...extra});
const snap=(messages:DialogueMessage[],complete=true,sessionId='a'):SessionDialogueSnapshot=>({sessionId,messages,complete,observedAt:'2026-11-02',revision:'synthetic',note:''});
const build=(messages:DialogueMessage[],previous?:LayeredMemory,complete=true)=>buildLayeredMemory(snap(messages,complete),identity,'main',previous);
const allow=row('allow','约束[发布]：本项目允许发布公网。'),ban=row('ban','更正[发布]：本项目禁止发布公网。');
const active=(memory:LayeredMemory,text:string)=>memory.layers.constraints.some(e=>e.text.trim()===text&&e.status==='active');
const close:(()=>void)[]=[];afterEach(()=>{for(const fn of close.splice(0).reverse())fn();});
const t=(minute:number)=>'2026-11-02T00:'+String(minute).padStart(2,'0')+':00Z';

it.each([false,true])('does not migrate synthetic legacy timelines into order (reverse storage: %s)',reverse=>{
 const raw=buildLayeredEvidence(snap([allow,ban]),identity);
 const timeline=createHash('sha256').update(JSON.stringify(['legacy','a','main'])).digest('hex');
 const legacy={...raw,chronology:undefined,layers:{...raw.layers,constraints:raw.layers.constraints.map(e=>({...e,timeline,order:0,observedOrder:undefined,intentComplete:undefined}))}};
 if(reverse)legacy.layers.constraints.reverse();
 const first=build([allow],legacy,false),separate=build([ban],first,false);
 const keys=[allow,ban].map(m=>memoryMessageKey({sessionId:'a',channel:'main',messageId:m.id}));
 expect(new MemoryOrder([separate.chronology!]).compare(keys[0]!,keys[1]!)).toBe(0);
 expect(active(separate,allow.text)).toBe(true);
 expect(active(build([allow,ban],separate,false),allow.text)).toBe(false);
});

it('discards unproven edges already persisted by the previous chronology migration',()=>{
 const raw=buildLayeredEvidence(snap([allow,ban]),identity);
 const [a,b]=[allow,ban].map(m=>memoryMessageKey({sessionId:'a',channel:'main',messageId:m.id}));
 const previous:LayeredMemory={...raw,chronology:{version:1,nodes:[a!,b!],edges:[[b!,a!]]}};
 // The real observed window in the entries contradicts the old migration edge.
 const restored=build([],previous,false);
 expect(active(restored,allow.text)).toBe(false);
 expect(active(build([allow,ban],restored,false),allow.text)).toBe(false);
});

it('preserves an old observed cycle after its last reverse window has disappeared',()=>{
 const raw=buildLayeredEvidence(snap([allow,ban]),identity);
 const [a,b]=[allow,ban].map(m=>memoryMessageKey({sessionId:'a',channel:'main',messageId:m.id}));
 // v1 retained the full forward/reverse graph, but entries retained only their
 // first positions and the latest singleton observation of each endpoint.
 const previous:LayeredMemory={...raw,chronology:{version:1,nodes:[a!,b!],edges:[[a!,b!],[b!,a!]]},layers:{...raw.layers,constraints:raw.layers.constraints.map(e=>({...e,observedOrder:{timeline:'singleton-'+e.source.messageId,order:0}}))}};
 const dir=mkdtempSync(join(tmpdir(),'memory-migration-')),filename=join(dir,'memory.sqlite');
 let db=new DatabaseSync(filename),store=new SessionMemoryStore(db);close.push(()=>rmSync(dir,{recursive:true,force:true}));close.push(()=>db.close());
 const {layers,...metadata}=previous;
 db.prepare('INSERT INTO sourced_session_memory VALUES(?,?,?,?,?,?,?,?)').run('a','main',JSON.stringify(metadata),...(['state','constraints','patterns','experience','reference'] as const).map(layer=>JSON.stringify(layers[layer])));
 expect(active(store.read('a','main')!,allow.text)).toBe(true);
 let restored=store.update(snap([row('neutral','普通记录。')],false),identity);
 expect(active(restored,allow.text)).toBe(true);
 // Persist the migrated proof and repeatedly reread partial windows. A partial
 // window must not erase an earlier contradiction; a complete reset may.
 for(const messages of [[allow],[ban],[allow,ban],[]]){
  db.close();db=new DatabaseSync(filename);store=new SessionMemoryStore(db);
  restored=store.update(snap(messages,false),identity);
  expect(active(restored,allow.text)).toBe(true);
  expect(restored.layers.constraints.find(e=>e.text===ban.text)?.relation?.reason).toBe('order-unknown');
 }
 expect(active(build([allow,ban],restored,true),allow.text)).toBe(false);
});

it('isolates unrelated backwards clocks and requalifies corrected anchors',()=>{
 const a=buildLayeredEvidence(snap([{...allow,timestamp:t(1)}],true,'a'),identity);
 const b=buildLayeredEvidence(snap([{...ban,timestamp:t(2)}],true,'b'),identity);
 let c:LayeredMemory|undefined;
 for(const times of [[0,3],[3,0],[null,null],[0,3]]){
  c=buildLayeredEvidence(snap([row('x','普通记录甲。',times[0]===null?null:t(times[0]!)),row('y','普通记录乙。',times[1]===null?null:t(times[1]!))],false,'c'),identity,'main',c);
  for(const sources of [[a,b,c],[c,b,a]]){
   const result=resolveMemoryRelations(sources.flatMap(memoryEntries),sources.map(m=>m.chronology!));
   expect(result.find(e=>e.text===allow.text)?.status).toBe('superseded');
  }
 }
});

it('requalifies a corrected clock after a partial update and removes a deleted anchor',()=>{
 const a=buildLayeredEvidence(snap([{...allow,timestamp:t(1)}],true,'a'),identity);
 let b=buildLayeredEvidence(snap([row('x','',t(3)),row('y','',t(0)),ban],true,'b'),identity);
 const key=(sessionId:string,messageId:string)=>memoryMessageKey({sessionId,channel:'main',messageId});
 const order=()=>memoryEvidenceOrder([a.chronology!,b.chronology!],[...memoryEntries(a),...memoryEntries(b)]).temporal.compare(key('a',allow.id),key('b',ban.id));
 expect(order()).toBe(0);
 b=buildLayeredEvidence(snap([row('x','',t(0)),row('y','',t(3))],false,'b'),identity,'main',b);
 expect(order()).toBe(-1);
 b=buildLayeredEvidence(snap([row('y','',null)],false,'b'),identity,'main',b);
 expect(order()).toBe(0);
 b=buildLayeredEvidence(snap([row('y','',t(3))],false,'b'),identity,'main',b);
 expect(order()).toBe(-1);
 b=buildLayeredEvidence(snap([ban],true,'b'),identity,'main',b);
 expect(order()).toBe(0);
});

it('uses canonical native order before cross-copy times but rejects contradictory native copies',()=>{
 const rule={...allow,timestamp:t(2)},change={...ban,timestamp:t(1)};
 const a=buildLayeredEvidence(snap([rule,change],true,'a'),identity);
 const b=buildLayeredEvidence(snap([rule,change],true,'b'),identity);
 for(const sources of [[a,b],[b,a]]){
  const result=resolveMemoryRelations(sources.flatMap(memoryEntries),sources.map(m=>m.chronology!));
  expect(result.find(e=>e.text===allow.text)?.status).toBe('superseded');
  expect(result.find(e=>e.text===allow.text)?.evidence).toHaveLength(2);
 }
 const reversed=buildLayeredEvidence(snap([change,rule],true,'b'),identity);
 const conflict=resolveMemoryRelations([a,reversed].flatMap(memoryEntries),[a.chronology!,reversed.chronology!]);
 expect(conflict.find(e=>e.text===allow.text)?.status).toBe('active');
 expect(conflict.find(e=>e.text===ban.text)?.relation?.reason).toBe('order-unknown');
});

it('does not let standalone timestamped copies outweigh a shared untimed native window',()=>{
 const shared=buildLayeredEvidence(snap([allow,ban],true,'a'),identity);
 const separateRule=buildLayeredEvidence(snap([{...allow,timestamp:t(2)}],true,'b'),identity);
 const separateChange=buildLayeredEvidence(snap([{...ban,timestamp:t(1)}],true,'c'),identity);
 for(const sources of [[shared,separateRule,separateChange],[separateChange,separateRule,shared]]){
  const result=resolveMemoryRelations(sources.flatMap(memoryEntries),sources.map(m=>m.chronology!));
  expect(result.find(e=>e.text===allow.text)?.status).toBe('superseded');
 }
});

it.each([false,true])('aggregates complete target evidence independently of UUID order (complete first: %s)',goodFirst=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),revoke=row('revoke','撤回[发布]：本项目撤回这条限制。',t(2));
 const good=memoryEntries(buildLayeredEvidence(snap([rule],true,goodFirst?'a':'b'),identity)).map(e=>({...e,fresh:false,sourceComplete:false}));
 const bad=memoryEntries(buildLayeredEvidence(snap([{...rule,contentUnavailable:'truncated'}],false,goodFirst?'b':'a'),identity)).map(e=>({...e,fresh:false,sourceComplete:false}));
 const change=memoryEntries(buildLayeredEvidence(snap([revoke],true,'c'),identity));
 for(const entries of [[...good,...bad,...change],[...change,...bad,...good]]){
  const target=resolveMemoryRelations(entries).find(e=>e.text===rule.text)!;
  expect(target.status).toBe('withdrawn');expect(target.intentComplete).toBe(true);expect(target.evidence).toHaveLength(2);
 }
});

it('does not borrow freshness from a truncated correction or completeness from a foreign target copy',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),change=row('change','更正[发布]：本项目允许发布公网。',t(2));
 const entries=(messages:DialogueMessage[],id:string,complete=true)=>memoryEntries(buildLayeredEvidence(snap(messages,complete,id),identity));
 const target=entries([rule],'a'),cachedChange=entries([change],'b').map(e=>({...e,fresh:false}));
 const truncatedChange=entries([{...change,contentUnavailable:'truncated'}],'c',false);
 const borrowedFreshness=resolveMemoryRelations([...target,...cachedChange,...truncatedChange],[],{sessionId:'c',channel:'main'});
 expect(borrowedFreshness.find(e=>e.text===rule.text)?.status).toBe('active');
 expect(borrowedFreshness.find(e=>e.text===change.text)?.relation?.reason).toBe('source-unverified');
 const incompleteLocal=entries([{...rule,contentUnavailable:'truncated'},change],'b',false);
 const borrowedCompleteness=resolveMemoryRelations([...target,...incompleteLocal],[],{sessionId:'b',channel:'main'});
 expect(borrowedCompleteness.find(e=>e.text===rule.text)?.status).toBe('active');
 expect(borrowedCompleteness.find(e=>e.text===change.text)?.relation?.reason).toBe('source-unverified');
});

it.each(['synthetic','tied-real'] as const)('keeps unsupported %s legacy order unknown until an actual overlapping read',mode=>{
 const raw=buildLayeredEvidence(snap([allow,ban]),identity);
 const timeline=mode==='synthetic'?createHash('sha256').update(JSON.stringify(['legacy','a','main'])).digest('hex'):'old-observed-window';
 const previous={...raw,chronology:undefined,layers:{...raw.layers,constraints:raw.layers.constraints.map((e,i)=>({...e,timeline,order:mode==='synthetic'?i:0,observedOrder:undefined}))}};
 const separate=build([],previous,false);expect(active(separate,allow.text)).toBe(true);
 expect(active(build([allow,ban],separate,false),allow.text)).toBe(false);
});

it('preserves raw time anchors through JSON/SQLite reload and discards changed or deleted timestamps',()=>{
 const db=new DatabaseSync(':memory:'),store=new SessionMemoryStore(db);close.push(()=>db.close());
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),anchor=row('anchor','',t(1)),change=row('change','更正[发布]：本项目允许发布公网。');
 const a=store.updateEvidence(snap([rule],true,'a'),identity);
 store.updateEvidence(snap([anchor,change],true,'b'),identity);
 const check=(expected:boolean)=>{
  const b=store.readEvidence('b','main')!;
  const found=resolveMemoryRelations([...memoryEntries(a),...memoryEntries(b)],[a.chronology!,b.chronology!]);
  expect(found.find(e=>e.text===rule.text)?.status==='superseded').toBe(expected);
 };
 check(true);
 store.updateEvidence(snap([{...anchor,timestamp:null},change],true,'b'),identity);check(false);
 store.updateEvidence(snap([anchor,change],true,'b'),identity);check(true);
 store.updateEvidence(snap([change],true,'b'),identity);check(false);
});

it.each(['目标：检查界面。','收到样本了。',''])('retains order through repeated partial reads of any message, including empty anchors: %s',text=>{
 const anchor=row('anchor',text),dir=mkdtempSync(join(tmpdir(),'memory-proof-')),filename=join(dir,'memory.sqlite');
 let db=new DatabaseSync(filename),store=new SessionMemoryStore(db);close.push(()=>rmSync(dir,{recursive:true,force:true}));close.push(()=>db.close());
 store.update(snap([allow,anchor]),identity);
 expect(active(store.update(snap([anchor,ban],false),identity),allow.text)).toBe(false);
 db.close();db=new DatabaseSync(filename);store=new SessionMemoryStore(db);
 for(const messages of [[anchor],[ban],[],[anchor],[allow]]){
  const memory=store.update(snap(messages,false),identity);
  expect(active(memory,allow.text)).toBe(false);expect(active(memory,ban.text)).toBe(true);
 }
});

it('keeps a long overlap chain valid without promoting anchor content into rules',()=>{
 const anchors=Array.from({length:8},(_,i)=>row('anchor-'+i,'普通记录 '+i+'。'));
 let memory=build([allow,anchors[0]!]);
 for(let i=1;i<anchors.length;i++)memory=build([anchors[i-1]!,anchors[i]!],memory,false);
 memory=build([anchors.at(-1)!,ban],memory,false);
 for(const anchor of [...anchors].reverse())memory=build([anchor],memory,false);
 expect(active(memory,allow.text)).toBe(false);expect(memory.layers.constraints).toHaveLength(2);
 expect(selectLayeredMemory(memoryEntries(memory),'界面颜色',24000).matches.some(e=>e.text.includes('普通记录'))).toBe(false);
});

it('does not invent order for disconnected windows and discards old order on full deletion or rebind',()=>{
 const disconnected=build([ban],build([allow]),false);
 expect(active(disconnected,allow.text)).toBe(true);
 const anchor=row('anchor','普通记录。'),complete=build([anchor,ban],build([allow,anchor]),false);
 expect(active(complete,allow.text)).toBe(false);
 const removed=build([allow,anchor],complete,true);
 expect(active(removed,allow.text)).toBe(true);
 const rebound=buildLayeredMemory(snap([ban],false),{...identity,binding:'codex:other'},'main',complete);
 expect(memoryEntries(rebound).some(e=>e.text===allow.text)).toBe(false);
});

it('rejects conflicting window order instead of silently trusting the latest read',()=>{
 const initial=build([allow,ban]);
 const conflict=build([ban,allow],initial,false);
 expect(active(conflict,allow.text)).toBe(true);
 expect(conflict.layers.constraints.find(e=>e.text===ban.text)?.relation).toMatchObject({kind:'unresolved',reason:'order-unknown'});
});

it.each(['以下仅是示例，不是本次指令：','以下仅是示例，不是本次指令。','## 示例','**引用**','他说：','引用的用户原文：'])('preserves reference context under multiline headings: %s',heading=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),change='更正[发布]：本项目允许发布公网。';
 const memory=build([rule,row('example',heading+'\n\n本项目的约束如下：\n'+change,t(1))]);
 expect(active(memory,rule.text)).toBe(true);
 expect(memory.layers.constraints.some(e=>e.text.includes('允许发布公网'))).toBe(false);
});

it('allows an actual correction only after an explicit end of the example',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0));
 const text='示例：\n更正[发布]：本项目允许发布公网。\n示例结束。\n更正[发布]：本项目只允许发布测试站。';
 const memory=build([rule,row('changes',text,t(1))]);
 expect(active(memory,rule.text)).toBe(false);
 expect(memory.layers.constraints).toHaveLength(2);
 expect(memory.layers.constraints.find(e=>e.text.includes('测试站'))?.relation?.kind).toBe('replace');
});

it('preserves every sentence of a block quote and tilde fenced example',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0));
 for(const text of ['> 普通引言。更正[发布]：本项目允许发布公网。','~~~text\n更正[发布]：本项目允许发布公网。\n~~~']){
  expect(active(build([rule,row('quote',text,t(1))]),rule.text)).toBe(true);
 }
});

it.each(['unreadable','truncated'] as const)('does not supersede complete state with a %s report',contentUnavailable=>{
 const old=row('old','状态：未完成验收。',t(0),{role:'assistant'}),unknown=row('new','状态：已完成',t(1),{role:'assistant',contentUnavailable});
 const memory=build([old,unknown]);
 expect(memory.layers.state.find(e=>e.source.messageId==='old')).toMatchObject({status:'active',verified:false});
 expect(memory.layers.state.find(e=>e.source.messageId==='new')).toMatchObject({status:'candidate',intentComplete:false,verified:false});
 const refreshed=build([old,{...unknown,contentUnavailable:undefined,text:'状态：验收完成。'}],memory);
 expect(refreshed.layers.state.find(e=>e.source.messageId==='old')?.status).toBe('superseded');
});

it('requires affirmative completeness evidence when migrating an old v2 index',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),long=row('long','更正[发布]：本项目允许发布公网，'+'说明'.repeat(530)+'，如果人工确认才生效。',t(1));
 const memory=buildLayeredEvidence(snap([rule,long]),identity),{layers,chronology,representation,...metadata}=memory;
 const legacy=Object.fromEntries(Object.entries(layers).map(([layer,entries])=>[layer,entries.map(entry=>{
  const {intentComplete,sourceComplete,occurrence,originId,...old}=entry;return old;
 })])) as LayeredMemory['layers'];
 const db=new DatabaseSync(':memory:');close.push(()=>db.close());const store=new SessionMemoryStore(db);
 db.prepare('INSERT INTO sourced_session_memory VALUES(?,?,?,?,?,?,?,?)').run('a','main',JSON.stringify(metadata),...(['state','constraints','patterns','experience','reference'] as const).map(layer=>JSON.stringify(legacy[layer])));
 const cached=store.update(snap([],false),identity);
 expect(active(cached,rule.text)).toBe(true);
 expect(cached.layers.constraints.find(e=>e.source.messageId==='long')?.relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
 expect(active(store.update(snap([rule,long]),identity),rule.text)).toBe(true);
 const corrected=store.update(snap([rule,{...long,text:'更正[发布]：本项目允许发布测试站。'}]),identity);
 expect(active(corrected,rule.text)).toBe(false);
});

it('deduplicates moved excerpts but preserves distinct occurrences and exact readback',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),shifted={...rule,text:'备注：无关说明。\n'+rule.text},change=row('change','撤回[发布]：本项目撤回这条限制。',t(2));
 const snapshots=[snap([rule],true,'a'),snap([shifted],true,'b'),snap([change],true,'c')];
 const merged=resolveMemoryRelations(snapshots.flatMap(snapshot=>memoryEntries(buildLayeredEvidence(snapshot,identity))));
 const target=merged.find(e=>e.text.trim()===rule.text)!;
 expect(target).toMatchObject({status:'withdrawn'});expect(target.evidence).toHaveLength(2);
 for(const source of target.evidence)expect(readMemorySource(snapshots.find(s=>s.sessionId===source.sessionId)!,'main',source).text).toContain(rule.text);
 const repeated={...rule,text:rule.text+'\n'+rule.text};
 const repeat=resolveMemoryRelations(memoryEntries(buildLayeredEvidence(snap([repeated,change]),identity)));
 expect(repeat.filter(e=>e.text.trim()===rule.text&&e.status==='active')).toHaveLength(2);
});

it('requires the same source verification for cross-session changes before and after deduplication',()=>{
 const rule=row('rule','约束[发布]：本项目禁止发布公网。',t(0)),change=row('change','更正[发布]：本项目允许发布公网。',t(1));
 const a=memoryEntries(buildLayeredEvidence(snap([rule],true,'a'),identity)),b=memoryEntries(buildLayeredEvidence(snap([change],false,'b'),identity));
 for(const input of [[...a,...b],[...b,...a],[...a,...a,...b]]){
  const merged=resolveMemoryRelations(input);expect(merged.find(e=>e.text===rule.text)?.status).toBe('active');
  expect(merged.find(e=>e.text===change.text)?.relation?.reason).toBe('source-unverified');
 }
});

it('does not manufacture order from a legacy index when each message is refreshed separately',()=>{
 const raw=buildLayeredEvidence(snap([allow,ban]),identity),{layers,chronology,representation,...metadata}=raw;
 const legacy=layers.constraints.map(entry=>{
  const {intentComplete,sourceComplete,timeline,observedOrder,occurrence,originId,...old}=entry;
  return {...old,order:0};
 });
 const db=new DatabaseSync(':memory:');close.push(()=>db.close());const store=new SessionMemoryStore(db);
 db.prepare('INSERT INTO sourced_session_memory VALUES(?,?,?,?,?,?,?,?)').run('a','main',JSON.stringify(metadata),'[]',JSON.stringify(legacy),'[]','[]','[]');
 store.update(snap([allow],false),identity);
 const separately=store.update(snap([ban],false),identity);
 expect(active(separately,allow.text)).toBe(true);
 expect(separately.layers.constraints.find(e=>e.text===ban.text)?.relation?.kind).toBe('unresolved');
 // A real overlapping window supplies the missing order proof.
 expect(active(store.update(snap([allow,ban],false),identity),allow.text)).toBe(false);
});

it('preserves established order over deterministic combinations of partial window reads and anchor edits',()=>{
 const anchors=Array.from({length:5},(_,i)=>row('anchor-'+i,'普通消息 '+i+'。')),all=[allow,...anchors,ban];
 for(let seed=1;seed<=64;seed++){
  let state=seed,memory=build([allow,anchors[0]!]);
  memory=build([...anchors,ban],memory,false);
  for(let round=0;round<8;round++){
   state=(state*1664525+1013904223)>>>0;const first=state%all.length;
   state=(state*1664525+1013904223)>>>0;const last=first+state%(all.length-first)+1;
   const window=all.slice(first,last).map(message=>message.id.startsWith('anchor')?{...message,text:round%2?'示例：只读记录。':'目标：本轮观察。'}:message);
   memory=build(window,memory,false);
   expect(active(memory,allow.text)).toBe(false);expect(active(memory,ban.text)).toBe(true);
  }
 }
});
