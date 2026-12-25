import {isMailGroup,sameLetter} from '../../shared/webmail-identity';
export {isMailGroup,sameLetter,verifiedLetter} from '../../shared/webmail-identity';
import {apiPost,captureAccessCheck,getAccessSignal} from '../api';
import type {WebmailAccount,WebmailRow} from '../webmail-bridge';
import type {HostArchive,HostRoom} from './useMailAccounts';

// Bind once per visit. Later directory refreshes and website sign-in changes
// cannot redirect a pending read, save or removal to a different account.
export function bindMailbox(room:HostRoom,archive=room.archive){
 let address=(archive?.address||room.address||'').toLowerCase();
 let saved=archive;
 const matches=(value?:string)=>!!address&&address===value?.toLowerCase();
 const accepts=(value:HostArchive)=>value.provider===room.provider&&matches(value.address)&&
  (!saved||saved.id===value.id)&&(!room.id.startsWith('archive:')||room.id==='archive:'+value.id);
 return {
  pinned:()=>!!address,
  matches,
  check(value?:string){
   if(!address&&value)address=value.toLowerCase();
   return matches(value);
  },
  record(value:HostArchive){
   if(!accepts(value))throw Error();
   saved=value;
  },
  archive(){
   if(saved&&!accepts(saved))throw Error();
   return saved;
  },
 };
}

export function webSnapshot(account:WebmailAccount){
 if(!account.address||account.collecting||(account.state==='list'&&account.previous)||!['收件箱','Inbox'].includes(account.folder)||
  (!account.rows.length&&account.total!==0)||!['message','list'].includes(account.state))return;
 const {provider,address,folder,total,message}=account;
 const rows=message?account.rows.filter(r=>r.key===message.key):account.rows;
 if(message&&(!message.text||rows.length!==1||isMailGroup(rows[0])||rows[0].subject!==message.subject||rows[0].from!==message.from))return;
 // A client never supplies images or clickable destinations to Mini.
 const archived=message&&{key:message.key,subject:message.subject,from:message.from,date:message.date,text:message.text,attachments:message.attachments};
 return {provider,address,folder,total,rows,message:archived};
}

export function webBatches(value:NonNullable<ReturnType<typeof webSnapshot>>,previous:WebmailRow[]=[]){
 if(previous.length&&!value.message){
  // The website may recycle or reorder nodes while scrolling. Never replace
  // the front of the archive with a partial viewport of older messages.
  const known=new Map(previous.map(row=>[row.key,row]));
  const changed=value.rows.filter(row=>{
   const old=known.get(row.key);
   return !old||!sameLetter(old,row)||old.unread!==row.unread||old.hasAttachments!==row.hasAttachments;
  });
  const pages=[];
  for(let i=0;i<changed.length;i+=20)pages.push({...value,older:true,rows:changed.slice(i,i+20)});
  return pages;
 }
 if(value.message||value.rows.length<=20)return [value];
 const batches=[];
 for(let start=0;start<value.rows.length;start+=20){
  batches.push({...value,rows:value.rows.slice(start,start+20),...(start?{older:true}:{})});
 }
 return batches;
}

export function writeQueue(previous:WebmailRow[]=[]){
 let queue=Promise.resolve();
 let last='';
 const committed=new Map<number,string>();
 return {
  submit(value:NonNullable<ReturnType<typeof webSnapshot>>,saved:(r:HostArchive)=>void,failed:()=>void,visibleRows?:WebmailRow[]){
   // The transport accepts at most 100 summaries. Keep requests incremental
   // as the virtual inbox grows, including a partial final page.
   // Only the exact row observed beside this body can report a live flag.
   // A standalone reader carries the prior inbox row for identity only.
   const observed=!!value.message&&!!visibleRows?.includes(value.rows[0]);
   const stamp=JSON.stringify([value,observed]);
   if(last===stamp)return;
   last=stamp;
   const signal=getAccessSignal(),guard=captureAccessCheck(signal);
   queue=queue.then(async()=>{
    guard();
    if(observed){
     const room=await apiPost<HostArchive>('/api/mail/web-rooms',{
      provider:value.provider,address:value.address,folder:value.folder,rows:value.rows,older:true,
     },15000,signal);
     guard();
     if(room.provider!==value.provider||room.address.toLowerCase()!==value.address.toLowerCase())throw Error();
     committed.clear();
     saved(room);
    }
    for(const [i,batch] of webBatches(value,previous).entries()){
     const key=JSON.stringify(batch);
     if(!value.message&&committed.get(i)===key)continue;
     guard();
     const room=await apiPost<HostArchive>('/api/mail/web-rooms',batch,15000,signal);
     guard();
     if(room.provider!==value.provider||room.address.toLowerCase()!==value.address.toLowerCase())throw Error();
     saved(room);
     if(!value.message)committed.set(i,key);
    }
   }).catch(()=>{if(stamp===last)last='';if(!signal.aborted)failed();});
  },
  flush:()=>queue,
 };
}
