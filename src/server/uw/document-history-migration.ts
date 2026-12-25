import type {RecordData,ResultLedger} from './document-state.js';
import {historyError} from './document-history.js';
/** Persisted acceptance order outranks clock ties; UUIDs are never chronology. */
export function orderLegacyDocuments(records:RecordData[],ledger?:ResultLedger):RecordData[]{
 const accepted=ledger?.acceptedDocuments??ledger?.links.slice().sort((a,b)=>(a.order??0)-(b.order??0)).flatMap(link=>[...(link.legacyDocuments??[]),link.documentId])??[];
 const chain=[...new Set(accepted.filter(id=>id!==ledger?.documentId))];if(ledger&&records.some(r=>r.id===ledger.documentId))chain.push(ledger.documentId);
 const rank=new Map(chain.map((id,index)=>[id,index])),edges=records.map(()=>new Set<number>()),indegree=records.map(()=>0);
 const edge=(a:number,b:number)=>{if(!edges[a].has(b)){edges[a].add(b);indegree[b]++;}};
 for(let a=0;a<records.length;a++)for(let b=a+1;b<records.length;b++){
  const ra=records[a],rb=records[b],ar=rank.get(ra.id),br=rank.get(rb.id);
  if(ledger?.documentId===ra.id){edge(b,a);continue;}if(ledger?.documentId===rb.id){edge(a,b);continue;}
  if(ar!==undefined&&br!==undefined){edge(ar<br?a:b,ar<br?b:a);continue;}
  const compared=(ra.sourceSeenAt??ra.updatedAt).localeCompare(rb.sourceSeenAt??rb.updatedAt);if(compared)edge(compared<0?a:b,compared<0?b:a);
 }
 const remaining=new Set(records.map((_,index)=>index)),ordered:RecordData[]=[];
 while(remaining.size){const ready=[...remaining].filter(index=>indegree[index]===0);if(ready.length!==1)throw historyError(409,'旧历史的先后顺序待确认，原数据仍保留。');const index=ready[0];remaining.delete(index);ordered.push(records[index]);for(const next of edges[index])indegree[next]--;}
 return ordered;
}
