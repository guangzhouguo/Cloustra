import type {BrowserDecisionInput,BrowserJob} from '../../shared/browser.js';

function terms(text:string):Set<string>{
  const normalized=text.toLowerCase();
  return new Set([...(normalized.match(/[a-z0-9]{2,}/g)??[]),...(normalized.match(/[\p{Script=Han}]{2,}/gu)??[]).flatMap(word=>Array.from({length:word.length-1},(_,i)=>word.slice(i,i+2)))]);
}
function relevance(query:Set<string>,text:string):number{
  const tokens=terms(text);let score=0;for(const token of query)if(tokens.has(token))score+=token.length>2?2:1;return score;
}
/** Disk transcript is never truncated; only this model projection is bounded. */
export function conversationContext(input:BrowserDecisionInput){
  const history=input.history,tailStart=Math.max(0,history.length-12);
  const query=terms(input.request+' '+history.slice(-3).map(m=>m.text).join(' '));
  const older=history.slice(1,tailStart).map((message,index)=>({index:index+1,score:relevance(query,message.text)})).filter(m=>m.score>0).sort((a,b)=>b.score-a.score||b.index-a.index).slice(0,3).map(m=>m.index);
  const indices=[...new Set([...(history[0]?.role==='user'?[0]:[]),...older,...Array.from({length:history.length-tailStart},(_,i)=>i+tailStart)])].sort((a,b)=>a-b);
  return indices.map(index=>({role:history[index].role,text:history[index].text}));
}
export function browserEvidence(input:BrowserDecisionInput){
 const recent=input.observations.slice(-4),older=input.observations.slice(0,-4),query=terms(input.request+' '+(input.conversationRequest??''));
 const relevant=older.map((page,index)=>({page,index,score:relevance(query,page.title+' '+page.text)})).filter(item=>item.score>0).sort((a,b)=>b.score-a.score||b.index-a.index).slice(0,2).sort((a,b)=>a.index-b.index).map(item=>item.page);
 return [...relevant,...recent];
}
export function browserHistory(job:BrowserJob){
 return (job.messages??[]).map(message=>{
   let text=message.view?message.text+'\n'+message.view.cards.filter(c=>c.kind==='facts'||c.kind==='table').map(c=>JSON.stringify(c)).join('\n'):message.text;
   // Citation numbers belong to that answer's source list, not today's page order.
   text=text.replace(/\[(\d+)\]/g,(match,n)=>{const source=message.sources?.[Number(n)-1];return source?`[${source.id}] (${source.url})`:match;});
   return {role:message.role,text};
 });
}
