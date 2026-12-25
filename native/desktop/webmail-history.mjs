// One instance per mailbox window. A stored offset is a hint for rendering the row
// again. Only the provider DOM can verify the key and open the actual message.
export const webmailPageSize=20;
const rowLimit=3000,advanceLimit=600,stallLimit=3;

function validScroll(scroll){
 const {top,max,step}=scroll??{};
 return [top,max,step].every(Number.isFinite)&&top>=0&&top<=max&&max<=16_000_000&&step>=1&&step<=10_000;
}

// Align shared rows in provider order, retaining rows omitted by virtualization.
// Adjacent windows may have no shared key, so insert those by observed offset.
function merge(previous,visible,positions,top){
 const index=new Map(previous.map((row,i)=>[row.key,i]));
 const result=[];
 let old=0,current=0;
 for(let i=0;i<visible.length;i++){
  const match=index.get(visible[i].key);
  if(match===undefined)continue;
  if(match<old){
   // XMail recycles the first DOM nodes as the list scrolls. Keep the
   // established prefix and append unseen rows during forward collection.
   // At the top a conflicting order still signals a new sort.
   if(top===0)return visible;
   const incoming=new Map(visible.map(row=>[row.key,row]));
   return previous.map(row=>incoming.get(row.key)??row).concat(visible.filter(row=>!index.has(row.key)));
  }
  result.push(...previous.slice(old,match),...visible.slice(current,i+1));
  old=match+1;current=i+1;
 }
 if(!current){
  const at=previous.findIndex(row=>positions.get(row.key)>top);
  old=at<0?previous.length:at;
  result.push(...previous.slice(0,old));
 }
 return result.concat(visible.slice(current),previous.slice(old));
}

export function createWebmailHistory(){
 const positions=new Map();
 let address,folder,rows,lastTop,expected,advances,stalled,stopped,limit,canRequest,frontier,virtual;
 function pause(){
  stopped=true;
  canRequest=rows.length>0&&rows.length<expected;
 }
 function requestMore(){
  if(!canRequest)return false;
  canRequest=false;
  // A failed / incomplete batch is retried at its original limit.
  if(rows.length>=limit)limit=Math.min(limit+webmailPageSize,rowLimit);
  stopped=false;stalled=0;advances=0;lastTop=-1;
  return true;
 }
 function reset(){
  address='';folder='';rows=[];lastTop=-1;expected=rowLimit;advances=0;stalled=0;stopped=false;
  positions.clear();limit=webmailPageSize;canRequest=false;frontier=0;virtual=false;
 }
 reset();
 function accept(raw){
  const result={snapshot:{...raw}};
  const owner=typeof raw?.address==='string'?raw.address.trim().toLowerCase():'';
  const inbox=raw?.folder==='收件箱';
  if(raw?.state==='login'||(owner&&owner!==address)||(raw?.folder&&folder&&raw.folder!==folder))reset();
  if(raw?.folder)folder=raw.folder;
  if(raw?.state!=='list'){
   if(raw?.state==='message'){
    pause();
    if(rows.length&&raw.rows?.length)result.snapshot.rows=rows.slice();
    else if(raw.rows?.length>limit)result.snapshot.rows=raw.rows.slice(0,limit);
   }else if(raw?.state==='unknown'&&rows.length)pause();
   return result;
  }
  const {scroll,total}=raw;
  // Gmail and classic inboxes expose a page, not a virtual scroll pane.
  // Do not navigate the provider or join separate pages.
  if(!inbox||owner.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner)||raw.next||raw.previous||
    !validScroll(scroll)||!Array.isArray(raw.rows)||!raw.rows.length||
    (total!==undefined&&(!Number.isSafeInteger(total)||total<0))){
   virtual=false;positions.clear();address=owner;frontier=0;lastTop=-1;stalled=advances=0;stopped=false;expected=rowLimit;
   rows=Array.isArray(raw.rows)?raw.rows.slice(0,limit):[];
   canRequest=limit<rowLimit&&raw.rows?.length>limit;
   if(canRequest)result.snapshot.hasMore=true;
   if(raw.rows?.length>limit)result.snapshot.rows=rows.slice();
   return result;
  }

  if(!virtual){
   // Never join a separate static folder/page to a virtual inbox.
   rows=[];virtual=true;
  }
  const {top,max,step}=scroll;
  const unique=new Map();
  for(const row of raw.rows){
   if(typeof row?.key!=='string'||!row.key)continue;
   unique.set(row.key,row);
   if(unique.size>limit)break;
  }
  if(!unique.size){result.snapshot.rows=[];return result;}
  const visible=[...unique.values()],priorCount=rows.length;
  address=owner;
  if(total!==undefined)expected=Math.min(total,rowLimit);
  const merged=merge(rows,visible,positions,top);
  rows=merged.slice(0,limit);
  const more=rows.length<expected&&(merged.length>limit||top<max||expected<rowLimit);
  const retained=new Set(rows.map(row=>row.key));
  for(const key of positions.keys())if(!retained.has(key))positions.delete(key);
  for(const key of unique.keys())if(retained.has(key))positions.set(key,top);
  result.snapshot.rows=rows.slice();

  // Never fight a manual return to an earlier row. A delayed load at the
  // bottom can grow the list during a few rechecks of the same offset.
  stalled=lastTop===top&&rows.length<=priorCount?stalled+1:0;
  if(top<lastTop||stalled>=stallLimit||advances>=advanceLimit||rows.length>=expected||rows.length>=limit)stopped=true;
  if(more)result.snapshot.hasMore=true;
  canRequest=stopped&&more;
  lastTop=top;
  if(!stopped){
   // After reading an early message, resume at the last observed batch.
   // Re-read that viewport first so its clipped tail cannot be skipped.
   result.advance=Math.min(max,top<frontier?frontier:top+step);
   advances++;
  }
  frontier=Math.max(frontier,top);
  return result;
 }
 return {accept,reset,requestMore,pause,limit:()=>limit,position:key=>positions.get(key)};
}
