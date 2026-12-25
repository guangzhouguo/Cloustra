interface SourceRow {
 fact:{text:string;sourceSeq?:number};
 score:number;
}

function attestedPart<T extends SourceRow>(text:string,rows:T[],fromEnd=false){
 for(let size=Math.min(text.length,12);size>=2;size--){
  const part=fromEnd?text.slice(-size):text.slice(0,size);
  if(rows.some(row=>row.fact.text.includes(part)))return part;
 }
 return '';
}

/** Cover each member in an explicit comparison before ranking similarly worded material. */
export function comparisonSources<T extends SourceRow>(query:string,rows:T[]):T[]{
 const clause=query.split(/[。！？?；;]/u)[0];
 const pair=clause.match(/([\p{Script=Han}a-z\d]{2,24})\s*(?:和|与|、|跟)\s*([\p{Script=Han}a-z\d]{2,24})/iu);
 const groups=new Map<string,T[]>();let aspectText=query;
 if(pair){
  const a=attestedPart(pair[1],rows,true),b=attestedPart(pair[2].split(/的|按|分别|各自/u)[0],rows);
  if(!a||!b||a===b)return [];
  for(const [subject,other] of [[a,b],[b,a]]){
   const own=rows.filter(row=>row.fact.text.includes(subject)&&!row.fact.text.includes(other));
   if(!own.length)return [];
   groups.set(subject,own);
  }
  aspectText=clause.replace(a,'').replace(b,'');
 }else{
  const counted=clause.match(/(?:两|三|这几|各)(?:支|家|位|组|所|条|个|座|间)([\p{Script=Han}]{2,20})/u);
  if(!counted)return [];
  const category=attestedPart(counted[1],rows);
  if(!category)return [];
  for(const row of rows){
   const pos=row.fact.text.indexOf(category);
   if(pos<2)continue;
   const member=row.fact.text.slice(0,pos).match(/[\p{Script=Han}]{2}$|[a-z\d_-]+\s*$/iu)?.[0].trim();
   if(!member||/^(?:这几|两支|两家|两个|这两|所有|各个|每个)$/u.test(member))continue;
   const group=groups.get(member)??[];group.push(row);groups.set(member,group);
  }
  if(groups.size<2)return [];
  aspectText=query.replace(counted[0].slice(0,-counted[1].length)+category,'');
 }
 const aspects=new Set(aspectText.replace(/[的和与是哪各自分别两一个几每有这那按处给把请]/gu,'').match(/\p{Script=Han}/gu)??[]);
 const matches=(row:T)=>[...aspects].filter(char=>row.fact.text.includes(char)).length;
 const best=(a:T,b:T)=>matches(b)-matches(a)||b.score-a.score;
 return [...groups.values()].map(group=>group.reduce((winner,row)=>best(row,winner)<0?row:winner)).sort(best).slice(0,4);
}

// Names in original registrations connect independently saved decisions. Keep
// the unit of evidence a source message, even when several share one worker.
export function noteHeading(text:string):string {
 const first=text.trim().normalize('NFKC').toLowerCase()
  .replace(/^(?:please\s+)?(?:remember|record|register|note|save)\s+(?:that\s+)?/u,'').replace(/^(?:请你?|帮我|麻烦你?)/u,'')
  .replace(/^(?:另[开建]|新[开建]|单独[开建])(?:一个|一条)?(?:[^，。；：\n]{0,8}?)会话(?:专门)?(?:负责|保存|登记|记录|管理|管)?/u,'')
  .replace(/^(?:[给为把]|记住|登记|记录|保存)/u,'');
 const topic=first.split(/另[开建]|单独[开建]|新[开建]|的/u)[0];
 return topic.match(/^[\p{Script=Han}a-z\d_-]+/iu)?.[0].slice(0,14)??'';
}

interface RegisteredSource extends SourceRow {hit:string[]}

function linkedCorrections<T extends RegisteredSource>(rows:T[]):T[] {
 const changes=rows.filter(row=>/改为|改到|换到|互换|追加|更正为|调整[：:]|changed to/iu.test(row.fact.text));
 if(!changes.length)return rows;
 function anchors(text:string){
  const keys=new Set(text.toLowerCase().match(/[a-z]+[0-9]*|\d+(?::\d+)?/gu)??[]);
  for(const [,pair,third] of text.matchAll(/(?=([\p{Script=Han}]{2})([\p{Script=Han}]?))/gu)){
   keys.add(pair);if(third)keys.add(pair+third);
  }
  return keys;
 }
 const originals=rows.filter(row=>!changes.includes(row)).map(row=>({row,keys:anchors(row.fact.text)}));
 const frequency=new Map<string,number>();
 for(const {keys} of originals)for(const key of keys)frequency.set(key,(frequency.get(key)??0)+1);
 const companions=new Map<T,T>();
 for(const change of changes){
  const keys=anchors(change.fact.text);
  let best:T|undefined,score=0;
  for(const original of originals){
   if(original.row.fact.sourceSeq&&change.fact.sourceSeq&&original.row.fact.sourceSeq>=change.fact.sourceSeq)continue;
   let overlap=0;
   for(const key of original.keys)if(keys.has(key))overlap+=key.length*Math.log((originals.length+1)/(frequency.get(key)??1));
   if(overlap>score){best=original.row;score=overlap;}
  }
  if(best){
   companions.set(change,best);
   if(!companions.has(best))companions.set(best,change);
  }
 }
 return [...new Set(rows.flatMap(row=>companions.has(row)?[row,companions.get(row)!]:[row]))];
}

export function linkedSourceNotes<T extends RegisteredSource>(query:string,notes:T[]):T[]{
 const headings=notes.map(row=>({row,name:noteHeading(row.fact.text)})).filter(({name})=>
  name.length>=2&&!/^(?:一个|今天|这次|如果|根据|关于|从现|从今|请给|另开|新建|我们|现在)/u.test(name));
 const prefixes=new Map<string,number>();
 for(const {name} of headings){
  for(let length=2;length<=name.length;length++){
   const prefix=name.slice(0,length);
   prefixes.set(prefix,(prefixes.get(prefix)??0)+1);
  }
 }
 const groups=new Map<string,T[]>();
 for(const {row,name} of headings){
  let length=name.length;
  while(length>=2&&prefixes.get(name.slice(0,length))===1)length--;
  if(length<2)continue;
  const key=name.slice(0,length);
  const group=groups.get(key)??[];
  group.push(row);groups.set(key,group);
 }
 // A later correction may shorten the subject. Join a shorter heading only
 // when all of its more specific records refer to the same subject.
 for(const [name,rows] of [...groups].sort(([a],[b])=>b.length-a.length)){
  const children=[...groups.keys()].filter(key=>key!==name&&key.startsWith(name));
  if(children.length===1){groups.get(children[0])!.push(...rows);groups.delete(name);}
 }
 const supported=[...groups].filter(([,rows])=>rows.length>=2);
 const frequency=new Map<string,number>();
 for(const [,rows] of supported){
  const hits=new Set(rows.flatMap(r=>r.hit));
  for(const term of hits)frequency.set(term,(frequency.get(term)??0)+1);
 }
 const requestedTerms=(row:T)=>row.hit.filter(term=>!(/^(?:is|for|an|of|in|on|where|when|what|which|at|写出|写清|时间|地点|先后|最新|名字|姓名|一行|两行|整理|安排|写在|列出|修改|之前|几分|多少)$/u.test(term)));
 const plural=/(?:两|三)(?:笔|份|项|张|家|位|个|队|组)|各自|分别|两边|他俩|双方/u.test(query);
 const mentionedKinds=[...query.matchAll(/(?:两|三|各|每|按|一)(?:家|支|个|所)?([队团组店馆社院厂校班库站楼柜])/gu)].map(match=>match[1]);
 const ranked=supported.map(([name,rows])=>{
  let length=name.length;
  while(length>=2&&!query.includes(name.slice(0,length)))length--;
  const literal=length>=2&&supported.filter(([other])=>other.startsWith(name.slice(0,length))).length===1;
  const matching=rows.map(row=>{
   const terms=requestedTerms(row).filter(term=>(frequency.get(term)??0)<=2);
   const unique=terms.filter(term=>frequency.get(term)===1).length;
   return terms.length?row.score*(terms.length+unique)/row.hit.length:0;
  });
  return {rows,literal,category:mentionedKinds.some(kind=>name.includes(kind)),score:Math.max(0,...matching)};
 }).filter(group=>group.literal||group.category||group.score>0)
  .sort((a,b)=>Number(b.literal)-Number(a.literal)||b.score-a.score);
 if(!ranked.length)return [];
 const named=ranked.filter(group=>group.literal);
 const categories=ranked.filter(group=>group.category);
 const linked=ranked.filter(group=>group.score>=ranked[0].score*(plural?.25:.75));
 const chosen=named.length?[...new Set([...named,...categories])]:categories.length?categories:linked;
 if(plural&&!named.length&&!categories.length&&chosen.length>2)chosen.splice(2);
 if(!named.length&&chosen.length>2)return [];
 // One originating record per distinct topic first, then the other evidence
 // belonging to those topics. Common vocabulary cannot fill every slot.
 const selected:T[]=[];
 if(chosen.length===1&&named.length===1){
  const covered=new Set(named.flatMap(group=>group.rows.flatMap(row=>row.hit)));
  const other=ranked.filter(group=>!group.literal).flatMap(group=>group.rows)
   .map(row=>({row,newTerms:requestedTerms(row).filter(term=>!covered.has(term)&&(frequency.get(term)??0)<=3)}))
   .filter(match=>match.newTerms.length>0)
   .sort((a,b)=>b.newTerms.length-a.newTerms.length||b.row.score-a.row.score||(b.row.fact.sourceSeq??0)-(a.row.fact.sourceSeq??0));
  // A second aspect can apply to several groups (e.g. the earliest booking).
  // Keep the matching records for that aspect alongside the explicitly named group.
  if(other.length){
   const extra=other.slice(0,3);
   selected.push(...extra.map(match=>match.row));
   const owner=ranked.find(group=>group.rows.includes(extra[0].row));
   if(owner&&extra.every(match=>owner.rows.includes(match.row)))chosen.push(owner);
  }
 }
 const perTopic=chosen.slice(0,3).map(group=>linkedCorrections(group.rows.slice().sort((a,b)=>b.score-a.score)));
 for(let rank=0;rank<4;rank++)for(const rows of perTopic){
  if(rows[rank])selected.push(rows[rank]);
 }
 return [...new Set([perTopic[0][0],...selected])].slice(0,8);
}
