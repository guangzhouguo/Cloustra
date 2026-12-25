import {comparisonSources,linkedSourceNotes} from './source-subjects.js';

export interface RoomFact {sessionId:string;messageId:string;text:string;sourceSeq?:number;topicId?:string}
export interface RoomCandidate {id:string;title:string}
export type Encode=(texts:string[],signal?:AbortSignal)=>Promise<Array<number[]|null>>;
export interface Match {
 sessionId?:string|null;
 route:'empty'|'continuation'|'named'|'retrieval'|'new'|'ambiguous';
 ambiguity?:'reference'|'candidates';
 canStartSeparately?:boolean;
 references:RoomFact[];
 ranked:string[];
}
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const filler=new Set('的 了 把 和 在 是 这 那 请 帮 我 一下 如果 以后 然后 根据 一个 继续 可以 我们 再 就'.split(' '));
export function terms(text:string):string[]{
 return [...new Set(Array.from(segmenter.segment(text.normalize('NFKC').toLowerCase()),s=>s.isWordLike?s.segment:'').filter(s=>s&&!filler.has(s)))];
}
const normalize=(s:string)=>s.trim().normalize('NFKC').toLowerCase();
function routingSubject(text:string){
 // A generic heading and a separate output-format instruction often repeat
 // in requests about entirely different subjects. Keep the original for delivery.
 const subject=text.replace(/^(?:(?:请|请你)?(?:完成|执行|处理|回答)?(?:以下|如下|下列|这[项个次]|本次)?的?(?:任务|请求|问题)|(?:task|request|question))\s*[:：]\s*/iu,'')
  .replace(/[。；;\n.!！]\s*(?:(?:请)?只(?:需|要)?(?:用|以|输出|回复|回答|返回)|(?:please )?(?:reply|respond|answer) (?:only )?(?:with|in) )[^。；;\n.!！]*[。.!！]?\s*$/iu,'').trim();
 return subject||text;
}
function similarity(a:number[]|null,b:number[]|null){
 if(!a?.length||a.length!==b?.length)return 0;
 let ab=0,aa=0,bb=0;
 for(let i=0;i<a.length;i++){ab+=a[i]*b[i];aa+=a[i]**2;bb+=b[i]**2;}
 return aa&&bb?ab/Math.sqrt(aa*bb):0;
}
export const shortFollow=/^(?:你好|您好|谢谢|继续(?:吧|做|下一步)?|接着(?:做|说)?|好的?|可以|然后呢|展开(?:说说)?|再试一次|再详细一点|明白了|hello|hi|thanks|go on|continue)[。.!！?？\s]*$/iu;
function needsPriorContext(text:string){
 // A demonstrative, continuation or unqualified choice needs an antecedent.
 // An inline list or quotation can supply the objects of a comparison itself.
 const continuation=/^(?:请你?|帮我|麻烦你?)?(?:接着|延续|继续)|^(?:please )?(?:continue|carry on)\b/iu;
 const previous=/(?:刚才|刚刚|上次|上一(?:次|轮|条|份|版)|前述|上述|前文|先前|此前|原来那|之前|沿用|那[条份次]|调整后)|\b(?:earlier|previous|last time|the same)\b/iu;
 if(shortFollow.test(text)||continuation.test(text)||previous.test(text))return true;
 if(/[:：\n]\s*\S|[。；;]\s*(?:请)?(?:把|将)它/u.test(text))return false;
 const pronoun=/(?:把|将|按|用|对)(?:它|[这那](?:个|份|段|些|张|一版))|^(?:请)?(?:把|将)?它|\b(?:that one|those|(?:revise|rewrite|change|update|use|compare) (?:it|that|them))\b/iu;
 const unspecifiedChoice=/(?:哪一?个|哪一项)(?:更|比较)?好|(?:比较|对比|分析|评估|选择)(?:一下)?(?:[两几]个?|[两几]种)(?:方案|选项|版本)[\s\d。.!！?？]*$/u;
 return pronoun.test(text)||unspecifiedChoice.test(text);
}
export function actionAfterCondition(query:string){return query.match(/^(?:如果|若|假如|根据|参考|结合|按照|依照|基于|when |if |based on )(.+?)[，,；;]\s*(.+)$/iu)?.[2];}
export function requestsNewSession(query:string){
 const spoken=query.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|'[^']*'|`[^`]*`/gu,' ');
 const request=/^(?:请(?:你)?|麻烦(?:你)?|帮我)?(?:[给为].{1,40}?)?(?:另外(?:开|建)|另(?:开|建)|单独(?:开|建)|新建|新开)|^.{1,40}?(?:另建|另开)/iu;
 return spoken.split(/[。；;！!？?，,\n]/u).some(clause=>{
  const verb=clause.trim().match(request)?.[0];
  return !!verb&&!/(?:不[要用必需]|别|不能|是否|怎么)/u.test(verb)&&/^(?:设|立)?(?:一个|一条|个)?[\p{Script=Han}]{0,12}(?:会话|session)/iu.test(clause.trim().slice(verb.length));
 });
}
export function directRevision(text:string){
 return /^(?:请|那就|那|还是)?(?:改为|改到|换成|换到|更正为|调整为|更正一下[，,：:]|改成)\s*[^？?]+$/u.test(text.trim());
}
export function recordsDetails(text:string){
 if(directRevision(text))return true;
 // A request to recall an arrangement often repeats the question verbatim.
 // Prefer the earlier entry that actually records a decision or supplies values.
 const records=/^(?:请(?:你|帮我)?|帮我)?(?:[为给][^。！？；\n]{1,40})?(?:记住|登记|记录|约定|保存)|从现在起|改为|改到|换成|换到|更正为|调整为|调整[：:]|(?:新增|追加|减去)\s*[一二两三四五六七八九十\d]+|\b(?:remember|agreed|changed to)\b/iu.test(text)||requestsNewSession(text);
 return records&&/[：:，,；;。\n\d]/u.test(text)&&!/[?？]\s*$/u.test(text);
}
// Character pairs retain names split by the word segmenter. Discount common
// pairs by document frequency and keep independent source sessions represented.
export function historicalFacts(query:string,facts:RoomFact[],explicit:boolean):RoomFact[]{
 const anchors=(text:string)=>{
  const content=normalize(text).replace(/根据|之前|先前|此前|重新|同时|然后|按照|调整后|请问|告诉我|写成|哪个|哪家|第[一二三四五六七八九十\d]+[行栏项条]?|一[张条个份]|\b(?:the|please|that|this|those|these|with|and|update|rewrite|previous|earlier|same)\b/giu,' ');
  return new Set([...content.matchAll(/[\p{Script=Han}]+|[a-z][a-z0-9_-]+/gu)].flatMap(([run])=>
   /^[a-z]/u.test(run)?[run]:Array.from(run).slice(1).map((c,i)=>run[i]+c).filter(pair=>!/[的了我请个几把在和这那用到]/u.test(pair))));
 };
 const queryTerms=anchors(query),parts=query.split(/[，,。；;、\n]|以及|和|与/u).map(anchors).filter(p=>p.size>=2);
 const unique=new Map<string,RoomFact>();
 for(const fact of facts){const key=fact.sessionId+':'+fact.text;if(fact.messageId&&!unique.has(key))unique.set(key,fact);}
 const phrasesOf=(s:string)=>new Set([...s.matchAll(/[\p{Script=Han}]{4,}/gu)].flatMap(([run])=>Array.from(run).slice(3).map((_,i)=>run.slice(i,i+4)))
  .filter(p=>!/[的了我请个几把给在和这那用到]|时间|一个|写一/u.test(p)));
 const rows=[...unique.values()].map(fact=>({fact,terms:anchors(fact.text),phrases:phrasesOf(fact.text)}));
 const phrases=phrasesOf(query),lead=query.replace(/^(?:请把|请给|帮我把|把|给|请)/u,'').slice(0,4);
 const df=new Map<string,number>();
 for(const row of rows)for(const term of row.terms)if(queryTerms.has(term))df.set(term,(df.get(term)??0)+1);
 const scored=rows.map(row=>{
  const hit=[...queryTerms].filter(t=>row.terms.has(t));
  const weight=hit.reduce((sum,t)=>sum+Math.log1p(rows.length/(df.get(t)??1)),0);
  return {...row,hit,score:weight/Math.pow(Math.max(20,row.terms.size),.2)};
 }).sort((a,b)=>b.score-a.score);
 const ranked=scored.filter(r=>r.hit.length>=2);
 const grounded=ranked.filter(r=>[...phrases].some(p=>r.phrases.has(p)));
 // Cover each named aspect before allowing a single rich topic to fill the page.
 const selected=new Set<typeof ranked[number]>(),sources=new Set<string>();
 // A place or group may be the only link between facts. A worker can hold
 // several different facts when the room has reached its session limit.
 const subject=routingSubject(query).replace(/^(?:请把|请给|帮我把|把|给|请)/u,'').match(/^[\p{Script=Han}]+/u)?.[0]??'';
 if(!/^(?:如果|根据|按照|依照|沿用|结合|比较|之前|先前|今天|明天|现在|刚才|上次|请问|帮我|周[一二三四五六日末]|这[次个些周]|把|哪[个位家]|怎么)/u.test(subject)){
  let named:typeof ranked=[];
  for(let length=Math.min(subject.length,12);length>=2;length--){
   const prefix=subject.slice(0,length);
   if(!queryTerms.has(prefix.slice(-2)))continue;
   const matching=scored.filter(r=>r.hit.length&&r.fact.text.includes(prefix));
   const distinct=new Map<string,typeof ranked[number]>();
   for(const row of matching)if(!distinct.has(row.fact.sessionId))distinct.set(row.fact.sessionId,row);
   if(matching.length<2||!matching.some(row=>row.hit.some(term=>!prefix.includes(term))))continue;
   if(!named.length||distinct.size>1){
    const supplied=matching.filter(row=>recordsDetails(row.fact.text)&&row.hit.some(term=>!prefix.includes(term)));
    named=[...new Set([...supplied,...distinct.values(),...matching])];
   }
   if(distinct.size>1)break;
  }
  const covered=new Set<string>(),namedSources=new Set<string>();
  for(const row of named){
   if(selected.size>=4)break;
   if(!namedSources.has(row.fact.sessionId)||row.hit.some(term=>!covered.has(term))){
    selected.add(row);namedSources.add(row.fact.sessionId);
    for(const term of row.hit)covered.add(term);
   }
  }
 }
 const notes=linkedSourceNotes(query,scored.filter(row=>recordsDetails(row.fact.text)));
 const comparisons=comparisonSources(query,scored);
 if(comparisons.length||notes.length){
  const named=[...selected];selected.clear();
  for(const row of [...notes,...comparisons,...named])selected.add(row);
 }
 if(!explicit&&!grounded.length&&!selected.size)return [];
 const leading=grounded.find(r=>r.phrases.has(lead));
 if(leading)selected.add(leading);
 for(const part of parts){
  const supported=ranked.map(row=>({row,hits:row.hit.filter(t=>part.has(t)).length}))
   .filter(x=>x.hits>=2).sort((a,b)=>b.hits-a.hits||b.row.score-a.row.score);
  if(supported[0])selected.add(supported[0].row);
 }
 for(const row of selected)sources.add(row.fact.sessionId);
 // A rule can identify an entity in a second record not named in the question.
 // Follow one shared phrase from a directly matched record, within this room.
 const first=selected.values().next().value??ranked[0];
 if(first){
  selected.add(first);
  const related=rows.filter(r=>r.fact.sessionId!==first.fact.sessionId&&[...first.phrases].some(p=>r.phrases.has(p)))
   .map(r=>({row:r,overlap:[...first.terms].filter(t=>r.terms.has(t)).length})).filter(r=>r.overlap>=4)
   .sort((a,b)=>b.overlap-a.overlap)[0];
  if(related){
   const row=ranked.find(r=>r.fact===related.row.fact)??{...related.row,hit:[],score:0};
   selected.add(row);sources.add(row.fact.sessionId);
  }
 }
 for(const row of ranked){
  if(sources.size<4&&!sources.has(row.fact.sessionId)){sources.add(row.fact.sessionId);selected.add(row);}
 }
 for(const row of ranked)if(sources.has(row.fact.sessionId))selected.add(row);
 return [...selected].slice(0,8).map(r=>r.fact);
}
export class RoomMatcher {
 constructor(readonly encode:Encode){}
 /** Cheap suitability check before consulting histories/vectors for other workers. */
 focused(text:string,candidates:RoomCandidate[],facts:RoomFact[],focus:string|null):Match|undefined {
  const current=candidates.find(c=>c.id===focus),query=normalize(text);
  if(!current||requestsNewSession(query))return;
  const named=candidates.filter(c=>normalize(c.title).length>=2&&query.includes(normalize(c.title)));
  if(named.some(c=>c.id!==current.id))return;
  const base={sessionId:current.id,route:'continuation' as const,ranked:[current.id,...candidates.filter(c=>c.id!==current.id).map(c=>c.id)],references:[]};
  if(shortFollow.test(query))return base;
  // Cross-session synthesis still needs retrieval, even if the executor is familiar.
  if(/根据|参考|结合|合并|整合|汇总|如果|遇雨|假如|按照|沿用|之前|另一|两(?:个|份|条)|\b(?:combine|merge|compare|based on)\b/iu.test(query))return;
  const target=terms(routingSubject(query)),anchor=this.subjectCandidates(query,candidates);
  if(anchor.length&&!anchor.includes(current.id))return;
  for(const text of [current.title,...facts.filter(f=>f.sessionId===current.id).map(f=>f.text)]){
   const words=terms(routingSubject(normalize(text))),hits=target.filter(t=>words.includes(t));
   if(hits.length>=2&&hits.length/Math.sqrt(Math.max(1,target.length*words.length))>=.65)return base;
  }
 }
 private subjectCandidates(query:string,candidates:RoomCandidate[]):string[]{
  // An explicitly named subject must not lose to shared suffixes (e.g. two
  // cities with identical weather vocabulary). Do not treat request verbs as subjects.
  const generic=new Set(['查询','查看','看看','查一下','介绍','整理','生成','制作','设计','比较','分析','解释','完成','执行','处理','任务','请求','问题','今天','明天','未来']);
  const topic=routingSubject(query).replace(/^(?:(?:请你?|帮我|麻烦你?|给|为|把|关于|查询|查看|整理|介绍|比较|分析)\s*)+/u,'');
  for(const word of terms(topic)){
   if(word.length<2||generic.has(word)||!topic.startsWith(word))continue;
   const matching=candidates.filter(c=>routingSubject(normalize(c.title)).startsWith(word));
   if(matching.length)return matching.map(c=>c.id);
  }
  return [];
 }
 async match(text:string,candidates:RoomCandidate[],facts:RoomFact[],focus:string|null,signal?:AbortSignal,reuseOnly=false):Promise<Match>{
  const base={ranked:candidates.map(c=>c.id),references:[]};
  if(!candidates.length)return {...base,sessionId:null,route:'empty'};
  const query=normalize(text);
  if(!reuseOnly&&requestsNewSession(query))return {...base,sessionId:null,route:'new'};
  const focused=this.focused(text,candidates,facts,focus);if(focused)return focused;
  if(shortFollow.test(query)){
   const greeting=/^(?:你好|您好|hello|hi)[。.!！?？\s]*$/iu.test(query);
   const chosen=candidates.find(c=>c.id===focus)??(candidates.length===1||greeting?candidates[0]:undefined);
   if(chosen)return {...base,sessionId:chosen.id,route:'continuation'};
  }
  // Conditional/evidence clauses supply context. Rank the requested operation separately.
  const split=actionAfterCondition(query);
  const action=split??query,target=routingSubject(action);
  const names=candidates.filter(c=>normalize(c.title).length>=2&&action.includes(normalize(c.title)));
  const allowed=new Set(base.ranked);
  const roomFacts=facts.filter(f=>allowed.has(f.sessionId));
  const docs=candidates.map(c=>({sessionId:c.id,text:c.title,messageId:''})).concat(roomFacts);
  const rows=docs.map(d=>{const subject=routingSubject(d.text);return {...d,subject,words:new Set(terms(subject))};});
  const targetWords=terms(target),allWords=terms(routingSubject(query));
  const subjects=this.subjectCandidates(target,candidates);
  // Use session frequency rather than turn frequency so a very chatty session cannot dominate.
  const owners=new Map<string,Set<string>>();
  for(const d of rows)for(const term of d.words){
   let set=owners.get(term);if(!set){set=new Set();owners.set(term,set);}set.add(d.sessionId);
  }
  const weight=(term:string)=>1+Math.log((candidates.length+1)/(1+(owners.get(term)?.size??0)));
  function lexical(queryWords:string[],words:Set<string>){
   let hit=0,total=0;for(const t of queryWords){const w=weight(t);total+=w;if(words.has(t))hit+=w;}
   let size=0;for(const w of words)size+=weight(w);
   return hit/Math.sqrt(Math.max(total*size,1));
  }
  const vectors=names.length===1?[]:await this.encode([target,...rows.map(d=>d.subject)],signal);
  signal?.throwIfAborted();
  const bySession=new Map<string,number>();
  const references:Array<RoomFact&{score:number}>=[];
  for(const [i,d] of rows.entries()){
   const lex=lexical(targetWords,d.words);
   // Unrelated Chinese sentences can have Apple cosine scores above .98.
   // Use semantics to strengthen lexical evidence or identify near-duplicates.
   const raw=similarity(vectors[0]??null,vectors[i+1]??null);
   const semantic=Math.max(0,(raw-.88)/.12);
   const nearDuplicate=Math.max(0,(raw-.985)/.015);
   const score=Math.min(1,Math.max(lex*(1+.55*semantic),nearDuplicate*.75))*(subjects.length&&!subjects.includes(d.sessionId)?.25:1);
   bySession.set(d.sessionId,Math.max(bySession.get(d.sessionId)??0,score));
   const refScore=Math.max(lexical(allWords,d.words),(!d.messageId&&query.includes(normalize(d.text))) ? .95 : 0,split?0:nearDuplicate*.55);
   if(refScore>=.30)references.push({...d,score:refScore});
  }
  const sorted=[...bySession].sort((a,b)=>b[1]-a[1]);
  const first=sorted[0],gap=first[1]-(sorted[1]?.[1]??0);
  const prior=needsPriorContext(query);
  const synthesis=/(?:合[并成]|整合|汇总|写成两|第一行.+第二行)|\b(?:combine|synthesize|merge)\b/iu.test(query);
  const evidence=historicalFacts(query.slice(0,4000),roomFacts,prior||synthesis||!!split);
  const actionOwner=names.length===0&&first[1]>=.61&&gap>=.13?first[0]:undefined;
  const sourceOwner=evidence.find(f=>!subjects.length||subjects.includes(f.sessionId))?.sessionId;
  const winner=names.length===1?names[0].id:split?actionOwner??sourceOwner:sourceOwner??actionOwner;
  const seen=new Set<string>();
  const refs=[...evidence,...references.sort((a,b)=>b.score-a.score)].filter(r=>{
   const key=r.sessionId+':'+r.messageId;
   if((r.sessionId===winner&&!r.messageId)||seen.has(key))return false;seen.add(key);return true;
  }).slice(0,8).map(({sessionId,messageId,text,sourceSeq,topicId})=>({sessionId,messageId,text,...(topicId?{topicId}:{}),...(sourceSeq!==undefined?{sourceSeq}:{})}));
  const ranked=sorted.map(s=>s[0]);
  if(winner)return {route:names.length===1?'named':'retrieval',sessionId:winner,ranked,references:refs};
  const ambiguity=prior?'reference':names.length||first[1]>=.5||targetWords.length<=4&&first[1]>=.27?'candidates':undefined;
  if(ambiguity)return {route:'ambiguous',sessionId:undefined,ambiguity,ranked,references:refs,
   canStartSeparately:!prior&&!synthesis&&!split&&!names.length&&targetWords.length>4&&first[1]<.61};
  return {route:reuseOnly?'retrieval':'new',sessionId:reuseOnly?ranked[0]:null,ranked,references:split?refs:[]};
 }
}
