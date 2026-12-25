import {createHash} from 'node:crypto';
import {memoryEvidenceOrder,memoryMessageKey,observeMemoryOrder,type MemoryChronology} from './session-memory-order.js';
import type {SessionDialogueSnapshot} from '../shared/session-dialogue.js';
import {buildSessionMemory,type MemoryChannel,type MemoryEntry,type MemorySource} from './session-memory.js';

export type MemoryLayer='state'|'constraints'|'patterns'|'experience'|'reference';
export interface MemoryIdentity {projectId:string|null;projectName?:string;binding:string}
export interface MemoryScope {level:'session'|'project'|'unresolved';projectId:string|null;sessionId:string|null;label?:string}
export type MemoryRelation='supplement'|'replace'|'withdraw'|'different-scope'|'unresolved';
export interface LayeredEntry extends MemoryEntry {
 id:string;layer:MemoryLayer;scope:MemoryScope;topic:string;eventId:string;
 status:'active'|'superseded'|'withdrawn'|'candidate';fresh:boolean;
 relation?:{kind:MemoryRelation;targets:string[];reason?:'ambiguous-intent'|'partial-target'|'source-unverified'|'order-unknown'};replacedBy?:string;
 stateField?:string;inferred:boolean;verified:false;
 // Source order is usable only within the same observed timeline.
 intentComplete?:boolean;sourceComplete?:boolean;occurrence?:number;timeline?:string;originId?:string;observedOrder?:{timeline:string;order:number};
 evidence:MemorySource[];evidenceOmitted?:number;supportCount?:number;uncertainty?:string;
}
export interface LayeredMemory {
 version:2;sessionId:string;channel:MemoryChannel;identity:MemoryIdentity;
 complete:boolean;observedAt:string;sourceNote:string;representation?:'observations';chronology?:MemoryChronology;
 layers:Record<MemoryLayer,LayeredEntry[]>;
}
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalize=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\s。！？!?；;，,:：「」“”"'‘’]+/gu,'');
const sameScope=(a:MemoryScope,b:MemoryScope)=>a.level!=='unresolved'&&a.level===b.level&&a.projectId===b.projectId&&a.sessionId===b.sessionId;
const applicable=(entry:LayeredEntry)=>entry.scope.level!=='unresolved';
const emptyLayers=():LayeredMemory['layers']=>({state:[],constraints:[],patterns:[],experience:[],reference:[]});
export const memoryEntries=(memory:LayeredMemory)=>Object.values(memory.layers).flat();

function scope(text:string,sessionId:string,identity:MemoryIdentity):MemoryScope {
 const base={projectId:identity.projectId,sessionId};
 const named=text.match(/项目[「“"【]([^」”"】]+)[」”"】]/u)?.[1];
 // A named foreign project is retained as a reference, never silently mapped to
 // the current project. Names are not stable identity or authorization tokens.
 if(named&&named!==identity.projectName)return {level:'unresolved',...base,label:named};
 if(/(?:本次|这次|当前任务|本任务)/u.test(text))return {level:'session',...base};
 if(identity.projectId&&(/(?:本项目|这个项目|当前项目)/u.test(text)||named))return {level:'project',projectId:identity.projectId,sessionId:null};
 if(/项目[^，。；：\s]{1,12}(?:改为|改成|必须|禁止|暂不|使用)/u.test(text))return {level:'unresolved',...base,label:'原文指定的项目，尚未映射'};
 return {level:'session',...base};
}
function topic(text:string){
 const key=text.match(/(?:约束|更正|补充|撤回|偏好)[\[【]([^\]】]{1,60})[\]】]/u)?.[1];if(key)return `key:${normalize(key)}`;
 if(/端口|\bport\b/iu.test(text))return 'port';
 if(/发布|部署|公网|\bdeploy/iu.test(text))return 'deployment';
 if(/修改源码|修改代码|只做分析|只分析/iu.test(text))return 'code-changes';
 if(/验证|测试|\btest/iu.test(text))return 'validation';
 return '';
}
const statement=(text:string)=>text.trim().replace(/^(?:[-*+]\s+|\d+[.)、]\s*)/u,'');
function action(text:string):MemoryRelation|undefined {
 text=statement(text);
 // Recognize affirmative command forms only. Quoted target text is data, not
 // the command's intent; a keyword anywhere in a sentence is not an operation.
 const intent=text.replace(/[「“"]([^」”"]*)[」”"]/gu,'<target>').trim();
 if(/[?？]|是否|能否|要不要|可不可以|考虑|建议|如果|假如|假设|除非|要是|一旦|若|\b(?:if|unless|should|would|whether)\b/iu.test(intent)
  ||/(?:不要|不得|不应|不许|禁止|勿|别|不能|并非|不是|没有|无需|尚未|未曾|尚不|暂不|不必|\b(?:not|never|don't)\b).{0,16}(?:撤回|撤销|取消|更正|纠正|替代|改为|改成|revoke|replace|correct)/iu.test(intent))return undefined;
 const head=intent.replace(/^(?:(?:本项目|这个项目|当前项目|本次|这次|本任务|当前任务)[，,:：\s]*|(?:请|现在|立即|我)[\s]*)*/u,'');
 if(/^(?:撤回|撤销|取消之前)(?:[\[【：:\s]|<target>|这|该|原|之前)/u.test(head)||/^revoke\b/iu.test(head))return 'withdraw';
 if(/^(?:更正|纠正)(?:[\[【：:\s]|<target>)/u.test(head)||/^correction\b/iu.test(head))return 'replace';
 if(/^端口\s*(?:改为|改成)\s*\d{2,5}/u.test(head))return 'replace';
 if(/^(?:补充|另外)(?:[\[【：:\s])/u.test(head))return 'supplement';
 return undefined;
}
function relationFor(text:string,role:MemoryEntry['role']):LayeredEntry['relation'] {
 if(role!=='user')return undefined;
 const operation=action(text);
 if(operation)return {kind:operation,targets:[]};
 if(/撤回|撤销|取消之前|不再|更正|纠正|改为|改成|替代|\b(?:revoke|correction|instead|no longer)\b/iu.test(text))return {kind:'unresolved',targets:[],reason:'ambiguous-intent'};
 return undefined;
}
// Whole-claim matching permits labels/scope prefixes, never drops a conjunction.
function claim(text:string){
 let result=statement(text);
 for(let i=0;i<2;i++)result=result.replace(/^(?:约束|更正|纠正|偏好|工作模式)(?:[\[【][^\]】]+[\]】])?[：:\s]*/u,'')
  .replace(/^(?:本项目|这个项目|当前项目|本次|这次|本任务|当前任务)[，,:：\s]*/u,'');
 return normalize(result);
}
function wholeTarget(target:LayeredEntry,change:LayeredEntry){
 const quoted=change.text.match(/[「“"]([^」”"]{3,1000})[」”"]/u)?.[1];
 return quoted?claim(target.text)===claim(quoted):change.topic.startsWith('key:')?target.topic===change.topic
  :change.topic==='port'&&simplePortReplacement(target.text,change.text);
}
function nativeEventId(identity:MemoryIdentity,channel:MemoryChannel,sessionId:string,message:{id:string;turnId?:string;sourceItemId?:string}){
 const provider=identity.binding.split(':')[0];
 return message.turnId?`native:${digest([provider,channel,'turn',message.turnId])}`
  :message.sourceItemId?`native:${digest([provider,channel,'item',message.sourceItemId])}`:`session:${digest([sessionId,channel,message.id])}`;
}
function simplePortReplacement(prior:string,next:string){
 const old=/^(?:本项目|这个项目|当前项目)?(?:必须|应当|应该|需要|使用|的|\s)*端口\s*(?:为|是|[:：])?\s*\d{2,5}[。！!\n\s]*$/u;
 const correction=/^(?:更正[：:]\s*)?(?:本项目|这个项目|当前项目)?(?:的|\s)*端口\s*(?:改为|改成)\s*\d{2,5}/u;
 return old.test(prior.trim())&&correction.test(next.trim());
}
function preference(text:string){
 return text.replace(/^(?:本项目|这个项目|当前项目)?[，,:：\s]*(?:偏好[\[【][^\]】]+[\]】]|偏好|工作模式|我习惯|我通常|我更喜欢|我倾向)[：:\s]*/u,'').trim();
}
/** A reference heading owns the following text until an explicit end marker.
 * Blank lines and nested project headings do not turn examples into instructions. */
function referenceLines(message:string){
 const ranges:Array<{start:number;end:number}>=[];
 let offset=0,reference=false,fence:string|undefined;
 for(const line of message.split('\n')){
  const trimmed=line.trim().replace(/^#{1,6}\s+/u,'').replace(/^\*\*(.*?)\*\*([：:]?)$/u,'$1$2'),marker=trimmed.match(/^(```+|~~~+)/u)?.[1];
  if(!fence&&/^(?:(?:示例|引用|引文|草案)结束|以上(?:仅)?(?:是|为)?(?:示例|引用|引文)|回到(?:当前|本次)?任务|以下(?:是|为)(?:实际|正式)(?:指令|要求|约束))[：:。.!！\s]*$/u.test(trimmed))reference=false;
  if(!fence&&/^(?:(?:以下|下面).*(?:示例|例子|引用|引文|草案|拟议)|(?:例如|比如|示例|例子|引用|引文|他说|草案)(?:[：:\s]|$)|(?:示例|引用|引文|草案).*[：:]$)/u.test(trimmed))reference=true;
  if(reference||fence||marker||/^\s*>/u.test(line))ranges.push({start:offset,end:offset+line.length+1});
  if(marker){if(!fence)fence=marker;else if(marker[0]===fence[0]&&marker.length>=fence.length)fence=undefined;}
  offset+=line.length+1;
 }
 return ranges;
}
function quotedReference(ranges:Array<{start:number;end:number}>,start:number,text:string){
 return ranges.some(range=>start>=range.start&&start<range.end)||/(?:例如|比如|示例|假设|引用|他说)/u.test(text);
}

/** Inherit only an explicit, contiguous list heading in this message. A child
 * scope always wins; blank lines, prose and another heading end the list. */
function scopedExcerpt(message:string,start:number,text:string,sessionId:string,identity:MemoryIdentity){
 const explicit=scope(text,sessionId,identity);
 if(explicit.level!=='session'||/(?:本次|这次|当前任务|本任务)/u.test(text))return explicit;
 const lines=message.slice(0,start).replace(/\n$/u,'').split('\n');
 for(let i=lines.length-1;i>=0;i--){
  const line=lines[i]!.trim();
  if(/^(?:本项目|这个项目|当前项目|项目[「“"][^」”"]+[」”"])(?:的)?(?:约束|限制|要求)(?:如下)?[：:]$/u.test(line))return scope(line,sessionId,identity);
  if(!line||!/(?:禁止|必须|不得|不要|只允许|仅限|暂不)/u.test(statement(line))||/^\s*(?:>|```)/u.test(line))break;
 }
 return explicit;
}

/** Reset derived fields even for pre-migration rows. A cached decision is never
 * evidence for the next decision. Exact excerpts and source identity are kept. */
function observation(entry:LayeredEntry):LayeredEntry {
 return {...entry,status:entry.layer==='patterns'||entry.layer==='state'&&entry.intentComplete!==true?'candidate':'active',replacedBy:undefined,
  relation:entry.layer==='constraints'?relationFor(entry.text,entry.role):undefined,
  evidence:[entry.source],supportCount:undefined,evidenceOmitted:undefined};
}
export function buildLayeredEvidence(snapshot:SessionDialogueSnapshot,identity:MemoryIdentity,channel:MemoryChannel='main',previous?:LayeredMemory):LayeredMemory {
 const messages=new Map(snapshot.messages.map(m=>[m.id,m])),references=new Map(snapshot.messages.map(m=>[m.id,referenceLines(m.text)]));
 const prior=previous&&previous.identity.binding===identity.binding&&previous.identity.projectId===identity.projectId?previous:undefined;
 const old=prior?memoryEntries(prior).map(observation):[],positions=new Map(old.map(e=>[e.source.messageId,e]));
 const timeline=digest([snapshot.sessionId,channel,snapshot.messages.map(m=>m.id)]),occurrences=new Map<string,number>();
 const sourceComplete=snapshot.complete&&!snapshot.messages.some(m=>m.contentUnavailable);
 const chronology=observeMemoryOrder(snapshot,channel,prior?.chronology,old);
 const entries=buildSessionMemory(snapshot,channel).entries.filter(e=>!messages.get(e.source.messageId)?.contentUnavailable||!positions.has(e.source.messageId)).map((entry):LayeredEntry=>{
  const message=messages.get(entry.source.messageId)!,text=statement(entry.text),reference=quotedReference(references.get(message.id)!,entry.source.start,text);
  const isPreference=message.role==='user'&&/^(?:(?:本项目|这个项目|当前项目)[，,:：\s]*)?(?:偏好|工作模式|我习惯|我通常|我更喜欢|我倾向)/u.test(text);
  const stateField=text.match(/^(?:任务状态[：:]\s*)?(目标|阻塞|待办|下一步|最新证据|证据|状态)[：:]/u)?.[1];
  const relation=relationFor(text,message.role);
  const layer:MemoryLayer=reference?'reference':relation?'constraints':isPreference?'patterns':entry.kind==='constraint'||message.role==='user'&&/^约束[：:\[【]/u.test(text)?'constraints'
   :/^(?:复盘|工作流经验|经验|失败原因)[：:]/u.test(text)?'experience':stateField||entry.kind==='task-state'?'state':'reference';
  const location=reference?scope(text,snapshot.sessionId,identity):scopedExcerpt(message.text,entry.source.start,text,snapshot.sessionId,identity);
  const known=!snapshot.complete?positions.get(message.id):undefined;
  const eventId=nativeEventId(identity,channel,snapshot.sessionId,message);
  const occurrenceKey=digest([message.id,layer,entry.text.trim()]),occurrence=occurrences.get(occurrenceKey)??0;occurrences.set(occurrenceKey,occurrence+1);
  return {...entry,...(layer==='patterns'||layer==='experience'?{kind:'reference' as const}:{}),id:digest([entry.source,layer]),layer,scope:location,topic:topic(text),eventId,
   intentComplete:!message.contentUnavailable&&(entry.source.start===0||/[\n。！？!?；;]/u.test(message.text[entry.source.start-1]!))&&(entry.source.end===message.text.length||/[\n。！？!?；;]/u.test(message.text[entry.source.end-1]!)),
   occurrence,sourceComplete,originId:digest([eventId,message.sourceItemId??message.id]),timeline:known?.timeline??timeline,order:known?.order??entry.order,observedOrder:{timeline,order:entry.order},
   status:layer==='patterns'?'candidate':'active',fresh:!message.contentUnavailable&&!/(来源暂不可用|上次完整|尚未核验)/u.test(snapshot.note),inferred:layer==='patterns',verified:false,
   evidence:[entry.source],...(stateField?{stateField}:{}),...(relation&&layer==='constraints'?{relation}:{})};
 });
 // Partial absence is not deletion. Preserve observed scope and ordering, but
 // never carry a previously calculated transition into this merged evidence.
 const retained=old.filter(e=>messages.get(e.source.messageId)?.contentUnavailable||!snapshot.complete&&!messages.has(e.source.messageId)).map(e=>({...e,fresh:false,sourceComplete:false}));
 const layers=emptyLayers();for(const entry of [...retained,...entries])layers[entry.layer].push(entry);
 return {version:2,sessionId:snapshot.sessionId,channel,identity,complete:snapshot.complete&&!snapshot.messages.some(m=>m.contentUnavailable),observedAt:snapshot.observedAt,sourceNote:snapshot.note,representation:'observations',chronology,layers};
}
export function evaluateLayeredMemory(memory:LayeredMemory):LayeredMemory {
 const layers=emptyLayers();for(const entry of resolveMemoryRelations(memoryEntries(memory),memory.chronology?[memory.chronology]:[],memory))layers[entry.layer].push(entry);
 const {representation,...metadata}=memory;return {...metadata,layers};
}
export function buildLayeredMemory(snapshot:SessionDialogueSnapshot,identity:MemoryIdentity,channel:MemoryChannel='main',previous?:LayeredMemory):LayeredMemory {
 return evaluateLayeredMemory(buildLayeredEvidence(snapshot,identity,channel,previous));
}

/** Merge copies of the same original excerpt, not merely similar rules or a whole
 * turn. Every original source remains available for hash-checked readback. */
export const memoryEvidenceKey=(e:LayeredEntry)=>digest([e.scope,e.role,e.layer,e.originId??[e.eventId,e.source.messageId],e.occurrence??['legacy-position',e.source.start],e.text.trim()]);
export function resolveMemoryRelations(input:LayeredEntry[],proofs:MemoryChronology[]=[],localSource?:Pick<MemorySource,'sessionId'|'channel'>):LayeredEntry[]{
 const {native:messageOrder,temporal}=memoryEvidenceOrder(proofs,input);
 const groups=new Map<string,LayeredEntry[]>();
 for(const original of input){
  const e=observation(original),key=memoryEvidenceKey(e);
  const members=groups.get(key)??[];members.push(e);groups.set(key,members);
 }
 const nodes=[...groups].map(([id,members])=>{
  // Choose a readable representative for readback. Qualification is computed
  // from the members themselves, never from an arbitrary source UUID.
  members.sort((a,b)=>Number(b.intentComplete===true)-Number(a.intentComplete===true)||Number(b.fresh)-Number(a.fresh)||JSON.stringify(a.source).localeCompare(JSON.stringify(b.source)));
  const sources=new Map(members.flatMap(e=>e.evidence).map(source=>[JSON.stringify(source),source]));
  return {entry:{...members[0]!,intentComplete:members.some(e=>e.intentComplete===true),id,evidence:[...sources.values()]},members};
 }).sort((a,b)=>a.entry.id.localeCompare(b.entry.id));
 type Node=typeof nodes[number];
 const facts=new Map(nodes.flatMap(n=>n.members).map(e=>[e,memoryMessageKey(e.source)]));
 const compare=(a:Node,b:Node)=>{
  const signs=new Set<number>();
  for(const x of a.members)for(const y of b.members){
   const sameSession=x.source.sessionId===y.source.sessionId&&x.source.channel===y.source.channel;
   const xKey=facts.get(x)!,yKey=facts.get(y)!;
   if(sameSession&&messageOrder.has(xKey)&&messageOrder.has(yKey)){
    const order=xKey===yKey?Math.sign(x.source.start-y.source.start):messageOrder.compare(xKey,yKey);
    if(!Number.isFinite(order))return Number.NaN;
    if(order)signs.add(order);
   }
  }
  // Copies are one original observation. Collect all native proofs first so a
  // cross-copy clock cannot overrule a known native sequence. Conflicting
  // native copies still remain unresolved.
  if(signs.size)return signs.size===1?[...signs][0]!:Number.NaN;
  for(const x of a.members)for(const y of b.members){
   const order=temporal.compare(facts.get(x)!,facts.get(y)!);if(!Number.isFinite(order))return Number.NaN;
   if(order)signs.add(order);
  }
  return signs.size===1?[...signs][0]!:signs.size>1?Number.NaN:0;
 };
 // Topological order avoids a non-transitive mixed timestamp/session comparator.
 // Unknown or contradictory order can never invalidate a potentially older rule.
 const relevant=nodes.filter(n=>n.entry.layer==='constraints'||n.entry.layer==='patterns'||n.entry.layer==='state');
 const edges=new Map(relevant.map(n=>[n,new Set<Node>()])),incoming=new Map(relevant.map(n=>[n,0]));
 for(let i=0;i<relevant.length;i++)for(let j=i+1;j<relevant.length;j++){
  const a=relevant[i]!,b=relevant[j]!,order=compare(a,b);if(!order)continue;
  const [before,after]=order<0?[a,b]:[b,a];edges.get(before)!.add(after);incoming.set(after,incoming.get(after)!+1);
 }
 const queue=relevant.filter(n=>!incoming.get(n)),ordered:Node[]=[];
 for(let i=0;i<queue.length;i++){
  const n=queue[i]!;ordered.push(n);
  for(const next of edges.get(n)!){incoming.set(next,incoming.get(next)!-1);if(!incoming.get(next))queue.push(next);}
 }
 const cyclic=new Set(relevant.filter(n=>!ordered.includes(n)));
 const ranks=new Map(ordered.map((n,i)=>[n,i]));
 const reaches=(from:Node,to:Node)=>{
  if(cyclic.has(from)||cyclic.has(to)||ranks.get(from)!>=ranks.get(to)!)return false;
  const pending=[from],visited=new Set<Node>();
  while(pending.length){const current=pending.pop()!;if(current===to)return true;if(visited.has(current))continue;visited.add(current);
   for(const next of edges.get(current)!)if(ranks.get(next)!<=ranks.get(to)!)pending.push(next);
  }
  return false;
 };
 const chronology=(a:Node,b:Node)=>{
  const direct=compare(a,b);if(!Number.isFinite(direct))return 0;
  return direct||(reaches(a,b)?-1:reaches(b,a)?1:0);
 };
 for(const node of [...ordered,...cyclic]){
  const entry=node.entry;
  if(entry.layer==='state'&&entry.intentComplete!==true){entry.status='candidate';entry.uncertainty='状态原文不完整或完整性未知，未替代已知状态。';}
  if(entry.layer==='state'&&entry.stateField&&entry.intentComplete===true&&!cyclic.has(node)){
   for(const candidate of ordered){const prior=candidate.entry;
    if(prior.layer==='state'&&prior.source.sessionId===entry.source.sessionId&&prior.stateField===entry.stateField&&prior.role===entry.role&&sameScope(prior.scope,entry.scope)&&chronology(candidate,node)<0){prior.status='superseded';prior.replacedBy=entry.id;}
   }
  }
  if(!entry.relation)continue;
  const operation=action(entry.text);
  if(!operation){entry.relation={kind:'unresolved',targets:[],reason:'ambiguous-intent'};continue;}
  const quoted=entry.text.match(/[「“"]([^」”"]{3,1000})[」”"]/u)?.[1];
  const candidates=relevant.filter(n=>n!==node&&(n.entry.layer==='constraints'||n.entry.layer==='patterns')&&n.entry.role==='user'&&
   (quoted?normalize(n.entry.text).includes(normalize(quoted)):!!entry.topic&&n.entry.topic===entry.topic));
  const related=candidates.filter(n=>chronology(n,node)<0&&(n.entry.status==='active'||n.entry.status==='candidate'));
  const targets=related.filter(n=>sameScope(n.entry.scope,entry.scope));
  entry.relation={kind:operation,targets:(targets.length?targets:related).map(n=>n.entry.id)};
  if(operation==='supplement')continue;
  if(cyclic.has(node)||candidates.some(n=>sameScope(n.entry.scope,entry.scope)&&(chronology(n,node)===0||cyclic.has(n)))){
   entry.relation.kind='unresolved';entry.relation.reason='order-unknown';continue;
  }
  const verified=targets.every(target=>node.members.some(change=>{
   if(change.intentComplete!==true)return false;
   if(change.fresh&&change.sourceComplete===true)return true;
   const sameSource=(source:Pick<MemorySource,'sessionId'|'channel'>)=>source.sessionId===change.source.sessionId&&source.channel===change.source.channel;
   // A duplicate target cannot revoke an existing local proof. Conversely, a
   // cached peer copy cannot lend local authority to an unverified correction.
   const local=localSource?sameSource(localSource):change.fresh||target.members.every(old=>sameSource(old.source));
   return local&&target.members.some(old=>old.intentComplete===true&&sameSource(old.source));
  }));
  if(!verified){entry.relation.kind='unresolved';entry.relation.reason='source-unverified';continue;}
  const onePattern=targets.length>0&&targets.every(n=>n.entry.layer==='patterns')&&new Set(targets.map(n=>normalize(preference(n.entry.text)))).size===1;
  if(targets.length!==1&&!onePattern||targets.some(target=>target.entry.intentComplete!==true||!wholeTarget(target.entry,entry))){
   entry.relation.kind=related.length&&!targets.length?'different-scope':'unresolved';
   if(quoted&&targets.length)entry.relation.reason='partial-target';continue;
  }
  for(const target of targets){target.entry.status=operation==='withdraw'?'withdrawn':'superseded';target.entry.replacedBy=entry.id;}
 }
 return [...ordered,...cyclic,...nodes.filter(n=>!edges.has(n))].map(n=>n.entry);
}

/** One independent turn per observation; assistant reports and replays do not
 * count as preference evidence. Matching is deliberately exact, not semantic. */
export function consolidatePatterns(entries:LayeredEntry[]):LayeredEntry[]{
 const groups=new Map<string,LayeredEntry[]>();
 for(const entry of entries.filter(e=>e.layer==='patterns'&&e.role==='user'&&applicable(e))){
  const key=digest([entry.scope,normalize(preference(entry.text)),['withdrawn','superseded'].includes(entry.status)?entry.status:'observed']);const group=groups.get(key)??[];
  if(!group.some(e=>e.eventId===entry.eventId))group.push(entry);groups.set(key,group);
 }
 return [...groups.values()].map(group=>{
  const last=group.at(-1)!,sources=group.flatMap(e=>e.evidence);
  return {...last,id:digest(['pattern',sources]),status:last.status==='withdrawn'||last.status==='superseded'?last.status:group.length>=3?'active' as const:'candidate' as const,evidence:sources,supportCount:group.length,
   inferred:true,fresh:group.every(e=>e.fresh),uncertainty:'相同表述的独立轮次重复观察；不是统计置信度，不构成操作授权。'};
 });
}
function relevance(text:string,query:string){
 const words=query.toLowerCase().match(/[a-z0-9_./-]{2,}|[\p{Script=Han}]+/gu)??[];
 const keys=words.flatMap(w=>/\p{Script=Han}/u.test(w)?Array.from({length:Math.max(0,w.length-1)},(_,i)=>w.slice(i,i+2)):[w]);
 return [...new Set(keys)].reduce((score,key)=>score+Number(text.toLowerCase().includes(key)),0);
}
export function selectLayeredMemory(entries:LayeredEntry[],query:string,maxBytes:number,options:{layer?:MemoryLayer;includeInactive?:boolean}={}){
 const merged=[...entries.filter(e=>e.layer!=='patterns'),...consolidatePatterns(entries)];
 const eligible=merged.filter(e=>(!options.layer||options.layer===e.layer)&&(options.includeInactive||e.status==='active'||e.status==='candidate'));
 const sticky=(e:LayeredEntry)=>e.layer==='constraints'&&e.status==='active'&&applicable(e);
 const ranked=eligible.map(entry=>({entry,score:relevance(entry.text,query)}))
  .filter(({entry,score})=>sticky(entry)||entry.layer==='state'||entry.layer==='patterns'&&entry.status==='active'||score>0)
  .sort((a,b)=>Number(sticky(b.entry))-Number(sticky(a.entry))||b.score-a.score||b.entry.order-a.entry.order);
 const matches:LayeredEntry[]=[];let bytes=2;
 for(const {entry} of ranked){
  const {timeline,originId,observedOrder,occurrence,...visible}=entry;
  const projected=entry.evidence.length>3?{...visible,evidence:entry.evidence.slice(-3),evidenceOmitted:entry.evidence.length-3}:visible;
  const size=Buffer.byteLength(JSON.stringify(projected))+1;
  if(bytes+size<=maxBytes&&matches.length<32){matches.push(projected);bytes+=size;}
 }
 const included=new Set(matches.map(e=>e.id));
 const omittedConstraints=ranked.filter(({entry})=>sticky(entry)&&!included.has(entry.id)).length;
 return {matches,omitted:ranked.length-matches.length,omittedConstraints,constraintsComplete:omittedConstraints===0};
}
export const layeredMemoryNotice='分层来源记忆：约束与更正、当前状态、长期模式、工作流经验分别保存。摘录与分类不是新增授权。当前任务限制优先于推断偏好；范围不同的规则可同时成立。verified=false 的助手报告不是实测验收。fresh=false 表示尚未重新核验来源；替代/撤回只作用于明确匹配的范围与目标。若约束有省略、关系未解析或需要精确证据，请按 source 回查原文，不能自行补齐。';
export type MemoryContextRenderer=((maxBytes:number)=>string)&{partial?:boolean};
interface MemoryCoverage {sourceComplete:boolean;indexedPeers:number;unindexedPeers?:number;unverifiedCorrectionPeers?:number}
export function renderLayeredMemoryContext(entries:LayeredEntry[],query:string,maxBytes=7000,coverage?:MemoryCoverage){
 const envelope={version:2,...coverage};
 const budget=maxBytes-Buffer.byteLength(layeredMemoryNotice+'\n'+JSON.stringify({...envelope,matches:[],omitted:entries.length,omittedConstraints:entries.length,constraintsComplete:false}))-16;
 const selected=selectLayeredMemory(entries,query,Math.max(0,budget));
 const partial=!!coverage&&!coverage.sourceComplete||!!coverage?.unindexedPeers||!!coverage?.unverifiedCorrectionPeers||selected.omitted>0;
 if(!selected.matches.length&&!selected.omitted&&!coverage)return {text:'',partial};
 const json=JSON.stringify({...envelope,...selected});
 const text=layeredMemoryNotice+'\n'+json;
 if(Buffer.byteLength(text)<=maxBytes)return {text,partial};
 // A small budget must still disclose missing coverage when the envelope fits.
 const fallback=JSON.stringify({...envelope,memoryOmitted:true,constraintsComplete:false});
 return {text:Buffer.byteLength(fallback)<=maxBytes?fallback:'',partial:true};
}
export function layeredMemoryContext(entries:LayeredEntry[],query:string,maxBytes=7000,coverage?:MemoryCoverage){
 return renderLayeredMemoryContext(entries,query,maxBytes,coverage).text;
}
