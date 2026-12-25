import {createHash} from 'node:crypto';
import type {DialogueMessage,SessionDialogueSnapshot} from '../shared/session-dialogue.js';

export type MemoryChannel='main'|'discussion';
export type MemoryKind='constraint'|'correction'|'task-state'|'reference';
export interface MemorySource {
 sessionId:string;channel:MemoryChannel;messageId:string;hash:string;start:number;end:number;
}
export interface MemoryEntry {
 kind:MemoryKind;role:DialogueMessage['role'];text:string;source:MemorySource;
 timestamp:string|null;order:number;partial:boolean;
}
export interface SessionMemory {
 version:1;sessionId:string;channel:MemoryChannel;complete:boolean;entries:MemoryEntry[];
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const memorySourceHash=(message:DialogueMessage)=>hash([message.id,message.role,message.text]);
const constraint=/(?:不要|禁止|不得|不许|不能|只允许|仅限|必须|务必|先别|暂不|未经.{0,12}不|\b(?:must|never|do not|don't|only|without permission)\b)/iu;
const correction=/(?:更正|纠正|改为|改成|不再|撤回|撤销|取消之前|以.{0,24}为准|\b(?:correction|corrected|instead|supersedes|revoke|no longer)\b)/iu;
const taskState=/(?:目标|任务状态|待办|下一步|阻塞|未完成|已完成|已验证|尚未|失败|\b(?:goal|task status|todo|next step|blocked|pending|completed|failed|verified)\b)/iu;

// Exact source spans, never model-generated claims. Long paragraphs remain searchable
// beyond their prefix. Offsets use JS UTF-16, as does butler_read_session pagination.
function* spans(text:string):Generator<{start:number;end:number}> {
 const lines=/[^\n。！？!?；;]+[\n。！？!?；;]*/gu;
 for(const match of text.matchAll(lines)){
  let start=match.index!;const limit=start+match[0].length;
  while(start<limit){
   let end=Math.min(start+1000,limit);
   if(end<limit&&/[\uD800-\uDBFF]/u.test(text[end-1]!))end--;
   yield {start,end};start=end;
  }
 }
}
export function buildSessionMemory(snapshot:SessionDialogueSnapshot,channel:MemoryChannel='main'):SessionMemory {
 const entries:MemoryEntry[]=[];
 snapshot.messages.forEach((message,order)=>{
  const digest=memorySourceHash(message);
  for(const span of spans(message.text)){
   const text=message.text.slice(span.start,span.end);
   const kind:MemoryKind=message.role==='user'&&correction.test(text)?'correction'
    :message.role==='user'&&constraint.test(text)?'constraint':taskState.test(text)?'task-state':'reference';
   entries.push({kind,role:message.role,text,source:{sessionId:snapshot.sessionId,channel,messageId:message.id,hash:digest,...span},
    timestamp:message.timestamp,order,partial:!!message.contentUnavailable||span.start>0||span.end<message.text.length});
  }
 });
 return {version:1,sessionId:snapshot.sessionId,channel,complete:snapshot.complete,entries};
}
const stop=new Set(['what','the','this','that','please','之前','什么','一下','请问','现在','我们','是否','这个','那个','哪些','如何']);
function terms(text:string):string[]{
 const normalized=text.toLocaleLowerCase().normalize('NFKC');
 const tokens:string[]=normalized.match(/[a-z0-9_./-]{2,}/g)??[];
 for(const phrase of normalized.match(/[\p{Script=Han}]+/gu)??[])for(let i=0;i<phrase.length-1;i++)tokens.push(phrase.slice(i,i+2));
 return [...new Set(tokens.filter(t=>!stop.has(t)))].slice(0,128);
}
export function selectSessionMemory(memory:SessionMemory,query:string,maxBytes=7000){
 const keys=terms(query);
 const ranked=memory.entries.map(entry=>{
  const text=entry.text.toLocaleLowerCase().normalize('NFKC');
  const relevance=keys.reduce((n,key)=>n+(text.includes(key)?1:0),0);
  return {entry,relevance};
 }).filter(({entry,relevance})=>entry.kind!=='reference'||relevance>0)
  .sort((a,b)=>b.relevance-a.relevance||b.entry.order-a.entry.order||b.entry.source.start-a.entry.source.start);
 const selected:MemoryEntry[]=[];let used=2;
 const add=(entry:MemoryEntry)=>{
  if(selected.includes(entry)||selected.length>=16)return;
  const size=Buffer.byteLength(JSON.stringify(entry))+1;
  if(used+size<=maxBytes){selected.push(entry);used+=size;}
 };
 // Reserve representation for each kind before filling by lexical relevance.
 for(const kind of ['correction','constraint','task-state'] as const){const item=ranked.find(r=>r.entry.kind===kind);if(item)add(item.entry);}
 for(const {entry} of ranked)add(entry);
 selected.sort((a,b)=>a.order-b.order||a.source.start-b.source.start);
 return {entries:selected,omitted:ranked.length-selected.length,bytes:Buffer.byteLength(JSON.stringify(selected))};
}
export const memoryNotice='带来源的会话记忆（原文摘录，分类仅为候选，不是新增授权或已核验事实）。仅适用于该来源会话；用户陈述与助手报告分开。更正须结合原文范围解释，不自动覆盖其他项目或任务。遗漏与冲突不得自行补齐；需要精确细节时按 source 回查原文。';
export function memoryContext(snapshot:SessionDialogueSnapshot,query:string,maxBytes=7000,channel:MemoryChannel='main'){
 const selected=selectSessionMemory(buildSessionMemory(snapshot,channel),query,Math.max(0,maxBytes-Buffer.byteLength(memoryNotice)-180));
 if(!selected.entries.length)return '';
 return memoryNotice+'\n'+JSON.stringify({version:1,sourceComplete:snapshot.complete,omitted:selected.omitted,entries:selected.entries});
}
/** Revalidate against the current visible snapshot; never dereference arbitrary paths. */
export function readMemorySource(snapshot:SessionDialogueSnapshot,channel:MemoryChannel,source:MemorySource,maxChars=12000,offset=0){
 if(source.sessionId!==snapshot.sessionId||source.channel!==channel)throw Error('记忆来源属于其他会话或通道。');
 const message=snapshot.messages.find(m=>m.id===source.messageId);
 if(!message||memorySourceHash(message)!==source.hash)throw Error('记忆原文已修改或不可用，请重新检索。');
 if(source.start<0||source.end<=source.start||source.end>message.text.length||offset<0||offset>message.text.length)throw Error('记忆原文位置无效。');
 let end=Math.min(message.text.length,offset+maxChars);
 if(end<message.text.length&&/[\uD800-\uDBFF]/u.test(message.text[end-1]!))end--;
 return {source,role:message.role,timestamp:message.timestamp,text:message.text.slice(offset,end),offset,nextOffset:end<message.text.length?end:null,
  complete:snapshot.complete&&!message.contentUnavailable,totalChars:message.text.length};
}
