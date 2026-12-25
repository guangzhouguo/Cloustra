import type {SessionItem} from '../../shared/types';

export type RoomConversationEntry={id:string;question:SessionItem;replies:SessionItem[]}|{id:string;item:SessionItem};

/** Pair only host-attributed replies. Legacy messages retain their original order. */
export function roomConversationEntries(input:readonly SessionItem[]):RoomConversationEntry[]{
 const items=[...new Map(input.map(item=>[item.id,item])).values()],byId=new Map(items.map(item=>[item.id,item]));
 const groups=new Map<string,Extract<RoomConversationEntry,{question:SessionItem}>>();
 for(const item of items)if(item.role==='user')groups.set(item.id,{id:item.id,question:item,replies:[]});
 const linked=new Set<string>();
 for(const item of items){
  const context=item.roomReplyContext;
  if(item.role!=='assistant'||!context?.sourceMessageId||context.sourceMessageId===item.id)continue;
  const original=byId.get(context.sourceMessageId);
  if(original&&original.role!=='user'||!original&&!context.sourceQuestion.trim())continue;
  let group=groups.get(context.sourceMessageId);
  if(!group){group={id:context.sourceMessageId,question:{id:context.sourceMessageId,role:'user',kind:'userMessage',text:context.sourceQuestion,timestamp:context.sourceAt||null,revision:context.sourceSeq},replies:[]};groups.set(group.id,group);}
  group.replies.push(item);linked.add(item.id);
 }
 const entries:RoomConversationEntry[]=[],emitted=new Set<string>();
 for(const item of items){
  if(linked.has(item.id))continue;
  const group=groups.get(item.id);
  if(group){entries.push(group);emitted.add(group.id);}else entries.push({id:item.id,item});
 }
 for(const group of groups.values())if(!emitted.has(group.id)){
  // The source question may be outside the current history page. Its saved
  // text and time come from the host, and are replaced by the original on load.
  const at=Date.parse(group.question.timestamp??''),seq=group.question.revision;
  const index=entries.findIndex(entry=>{
   const other='question'in entry?entry.question:entry.item;
   if(Number.isSafeInteger(seq)&&Number.isSafeInteger(other.revision))return other.revision!>seq!;
   return Date.parse(other.timestamp??'')>at;
  });
  if(index<0)entries.push(group);else entries.splice(index,0,group);
 }
 return entries;
}
