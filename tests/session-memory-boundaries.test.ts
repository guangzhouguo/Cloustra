import {afterEach,expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import type {DialogueMessage,SessionDialogueSnapshot} from '../src/shared/session-dialogue';
import {buildLayeredEvidence,buildLayeredMemory,memoryEntries,resolveMemoryRelations,selectLayeredMemory,layeredMemoryContext,renderLayeredMemoryContext} from '../src/server/session-memory-layers';
import {SessionMemoryStore} from '../src/server/session-memory-store';
import {readMemorySource} from '../src/server/session-memory';
const identity={projectId:'p',projectName:'甲',binding:'codex:native'};
const row=(id:string,text:string,minute=0,extra:Partial<DialogueMessage>={}):DialogueMessage=>({id,text,role:'user',timestamp:'2026-11-02T00:'+String(minute).padStart(2,'0')+':00Z',turnId:'turn-'+id,sourceItemId:'item-'+id,...extra});
const snap=(messages:DialogueMessage[],sessionId='a',complete=true):SessionDialogueSnapshot=>({sessionId,messages,complete,revision:'synthetic',observedAt:'2026-11-02',note:''});
const build=(messages:DialogueMessage[],sessionId='a',complete=true,previous?:ReturnType<typeof buildLayeredMemory>)=>buildLayeredMemory(snap(messages,sessionId,complete),identity,'main',previous);
const project=(parts:DialogueMessage[][])=>resolveMemoryRelations(parts.flatMap((part,i)=>memoryEntries(buildLayeredEvidence(snap(part,'s'+i),identity))));
const active=(entries:ReturnType<typeof memoryEntries>)=>entries.filter(e=>e.layer==='constraints'&&e.status==='active').map(e=>e.text).sort();
const ban=row('ban','约束[发布]：本项目禁止发布公网。',0);
const backup=row('backup','补充[发布]：本项目必须保留备份。',1);
const change=row('change','更正[发布]：本项目允许发布测试站。',2);
const revoke=row('revoke','撤回[发布]：本项目撤回这条限制。',3);
const close:(()=>void)[]=[];afterEach(()=>{for(const fn of close.splice(0))fn();});
function* permutations<T>(items:T[]):Generator<T[]>{if(!items.length){yield [];return;}for(let i=0;i<items.length;i++)for(const rest of permutations(items.filter((_,j)=>j!==i)))yield [items[i]!,...rest];}

it.each([[ban,backup,change],[ban,change,revoke]])('is invariant under every three-session partition and collection permutation: %j',(...events)=>{
 const expected=active(project([events]));
 // 27 assignments × six orders; source chronology stays fixed.
 for(let assignment=0;assignment<27;assignment++){
  const parts:DialogueMessage[][]=[[],[],[]];events.forEach((event,i)=>parts[Math.floor(assignment/3**i)%3]!.push(event));
  const raw=parts.flatMap((part,i)=>memoryEntries(buildLayeredEvidence(snap(part,'s'+i),identity)));
  for(const order of permutations(raw))expect(active(resolveMemoryRelations(order))).toEqual(expected);
 }
});

it('recomputes globally from raw rows and ignores a corrupted cached decision after restart',()=>{
 const db=new DatabaseSync(':memory:');close.push(()=>db.close());let store=new SessionMemoryStore(db);
 const local=store.update(snap([ban,change]),identity);
 expect(local.layers.constraints.find(e=>e.text===ban.text)?.status).toBe('superseded');
 expect(store.readEvidence('a','main')?.layers.constraints.every(e=>e.status==='active'&&!e.replacedBy)).toBe(true);
 // Simulate the old v2 layout containing a wrong locally derived relationship.
 db.prepare('UPDATE sourced_session_memory SET constraints=?').run(JSON.stringify(local.layers.constraints));
 store=new SessionMemoryStore(db);
 const merged=[...memoryEntries(store.readEvidence('a','main')!),...memoryEntries(buildLayeredEvidence(snap([backup],'b'),identity))];
 expect(active(resolveMemoryRelations(merged))).toEqual([ban.text,backup.text,change.text].sort());
});

it('applies a newly seen timestamped correction to retained evidence in partial history',()=>{
 const previous=build([ban]),next=build([change],'a',false,previous);
 expect(active(memoryEntries(next))).toEqual([change.text]);
 expect(next.layers.constraints.find(e=>e.text===ban.text)).toMatchObject({fresh:false,status:'superseded'});
});

it('keeps an unchanged correction effective when unrelated text changes its message hash',()=>{
 const original={...change,text:change.text+'\n备注：旧。'},previous=build([ban,original]);
 const oldSource=previous.layers.constraints.find(e=>e.text.includes('允许发布'))!.source;
 const updated={...change,text:change.text+'\n备注：新。'},next=build([updated],'a',false,previous);
 expect(active(memoryEntries(next))).toEqual([change.text+'\n']);
 expect(()=>readMemorySource(snap([updated]),'main',oldSource)).toThrow(/修改/);
 const source=next.layers.constraints.find(e=>e.text.includes('允许发布'))!.source;
 expect(readMemorySource(snap([updated]),'main',source).text).toBe(updated.text);
});

it('uses observed order for a partial window with an anchor and no timestamps',()=>{
 const old={...ban,timestamp:null},fresh={...change,timestamp:null};
 const previous=build([old]);
 expect(active(memoryEntries(build([old,fresh],'a',false,previous)))).toEqual([fresh.text]);
 expect(active(memoryEntries(build([fresh],'a',false,previous)))).toEqual([old.text,fresh.text].sort());
});

it('deduplicates source copies before matching a withdrawal and retains every provenance',()=>{
 const single=project([[ban],[revoke]]),copies=project([[ban],[ban],[ban],[ban],[revoke]]);
 expect(active(copies)).toEqual(active(single));
 const rule=copies.find(e=>e.text===ban.text)!;expect(rule.status).toBe('withdrawn');expect(rule.evidence).toHaveLength(4);
 for(const source of rule.evidence)expect(readMemorySource(snap([ban],source.sessionId),'main',source).text).toBe(ban.text);
});

it('does not merge independent identical claims or distinct clauses in one original event',()=>{
 const independent=project([[ban],[{...ban,id:'independent',sourceItemId:'new-item',turnId:'new-turn'}],[revoke]]);
 expect(independent.filter(e=>e.text===ban.text&&e.status==='active')).toHaveLength(2);
 const compound={...ban,text:'本项目禁止发布公网。\n本项目必须保留备份。'};
 expect(project([[compound],[compound]]).filter(e=>e.layer==='constraints')).toHaveLength(2);
});

it('cannot use a stale duplicate to bypass cross-session correction verification',()=>{
 const raw=[...memoryEntries(buildLayeredEvidence(snap([ban],'fresh'),identity)),...memoryEntries(buildLayeredEvidence(snap([ban,revoke],'stale'),identity)).map(e=>({...e,fresh:false}))];
 const result=resolveMemoryRelations(raw);
 expect(result.find(e=>e.text===ban.text)?.status).toBe('active');
 expect(result.find(e=>e.text===revoke.text)?.relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
});

it.each([null,'2026-11-02T00:03:00Z','bad timestamp'])('keeps an incomparable third target from silently narrowing the correction: %s',timestamp=>{
 const unknown={...backup,timestamp};
 const result=project([[ban],[unknown],[revoke]]);
 expect(result.find(e=>e.text===ban.text)?.status).toBe('active');
 expect(result.find(e=>e.text===revoke.text)?.relation).toMatchObject({kind:'unresolved',reason:'order-unknown'});
});

it('does not choose a winner when local chronology contradicts cross-source timestamps',()=>{
 const later={...ban,timestamp:'2026-11-02T00:04:00Z'};
 const result=project([[later,change],[{...backup,timestamp:'2026-11-02T00:03:00Z'}]]);
 expect(result.find(e=>e.text===later.text)?.status).toBe('active');
 expect(result.find(e=>e.text===change.text)?.relation?.kind).toBe('unresolved');
});

it('inherits explicit list scope without crossing blank lines, prose, task overrides or messages',()=>{
 const message=row('list','本项目的约束如下：\n- 禁止发布公网。\n2. 必须保留备份。\n这次必须先分析。\n\n禁止删除临时文件。');
 const m=build([message,row('other','必须保存日志。')]);
 const rules=m.layers.constraints;
 expect(rules.find(e=>e.text.includes('发布公网'))?.scope.level).toBe('project');
 expect(rules.find(e=>e.text.includes('保留备份'))?.scope.level).toBe('project');
 for(const text of ['先分析','临时文件','保存日志'])expect(rules.find(e=>e.text.includes(text))?.scope.level).toBe('session');
 expect(build([row('prose','本项目的约束如下：\n背景说明。\n禁止发布公网。')]).layers.constraints[0]?.scope.level).toBe('session');
 expect(build([row('foreign','项目「乙」的约束如下：\n禁止发布公网。')]).layers.constraints[0]?.scope.level).toBe('unresolved');
});

it('preserves coverage with empty results and exact byte budgets, including tiny budgets',()=>{
 const coverage={sourceComplete:false,indexedPeers:0,unindexedPeers:2,unverifiedCorrectionPeers:1};
 expect(layeredMemoryContext([],'发布',7000,coverage)).toContain('"unindexedPeers":2');
 for(const maxBytes of [0,64,256,800,1500,3500,7000]){
  const result=renderLayeredMemoryContext(project([[ban]]),'发布',maxBytes,coverage);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(maxBytes);expect(result.partial).toBe(true);
  if(maxBytes>=256)expect(result.text).toContain('"unindexedPeers":2');
 }
});

it('does not report a selected multi-source constraint as omitted after evidence projection',()=>{
 const entries=project([[ban],[ban],[ban],[ban]]);
 const result=selectLayeredMemory(entries,'发布',20000);
 expect(result).toMatchObject({omitted:0,omittedConstraints:0,constraintsComplete:true});
 expect(result.matches[0]).toMatchObject({evidenceOmitted:1});expect(result.matches[0].evidence).toHaveLength(3);
});

it.each(['unreadable','truncated'] as const)('retains last observed rules when a present message becomes %s',contentUnavailable=>{
 const previous=build([ban]);
 const current={...ban,text:'内容暂不可读',contentUnavailable};
 const next=build([current],'a',true,previous);
 expect(next.layers.constraints.find(e=>e.text===ban.text)).toMatchObject({fresh:false,status:'active'});
});

it('does not execute a truncated correction even within its own session',()=>{
 const truncated={...change,contentUnavailable:'truncated' as const};
 const result=build([ban,truncated]);
 expect(result.layers.constraints.find(e=>e.text===ban.text)?.status).toBe('active');
 expect(result.layers.constraints.find(e=>e.source.messageId===change.id)?.relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
});

it('does not execute a correction when its condition falls beyond an excerpt chunk',()=>{
 const long={...change,text:'更正[发布]：本项目允许发布测试站，'+'补充说明'.repeat(260)+'，如果人工确认才生效。'};
 const result=build([ban,long]);
 expect(result.layers.constraints.find(e=>e.text===ban.text)?.status).toBe('active');
});

it('carries chronological proof through overlapping partial windows without timestamps',()=>{
 const old={...ban,timestamp:null},anchor=row('anchor','目标：检查发布。',0,{timestamp:null}),next={...change,timestamp:null};
 const initial=build([old,anchor]),partial=build([anchor,next],'a',false,initial);
 expect(active(memoryEntries(partial))).toEqual([next.text]);
 expect(active(memoryEntries(build([next],'a',false,partial)))).toEqual([next.text]);
});
