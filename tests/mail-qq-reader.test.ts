import {webmailKey} from '../src/shared/webmail-identity';
import {expect,it,vi} from 'vitest';
import {verifiedLetter,webSnapshot,writeQueue} from '../src/client/mail/webmail-save';
import {apiPost} from '../src/client/api';
vi.mock('../src/client/api',()=>({
 captureAccessCheck:()=>()=>{},getAccessSignal:()=>new AbortController().signal,
 apiPost:vi.fn(async()=>({provider:'gmail',address:'a@example.test'})),
}));
const row={key:'qq-l-a',from:'图书馆',subject:'借阅通知',preview:'读书',unread:false,date:'12/5',hasAttachments:false};
const body={key:'qq-b-a',from:row.from,subject:row.subject,date:'2026年12月05日 09:03',text:'读书月',attachments:[]};
it('syncs live split-view flags and allows the original inbox flags to return',async()=>{
 const read={...row,key:'gmail-a-b'},unread={...read,unread:true};
 const list={provider:'gmail' as const,address:'a@example.test',folder:'Inbox',rows:[unread],message:undefined,total:undefined};
 const viewer={...list,rows:[read],message:{...body,key:read.key}};
 const writer=writeQueue(),saved=vi.fn(),failed=vi.fn();
 writer.submit(list,saved,failed);
 writer.submit(viewer,saved,failed,[read]);
 writer.submit(list,saved,failed);
 writer.submit(viewer,saved,failed);
 await writer.flush();
 expect(failed).not.toHaveBeenCalled();
 const writes=vi.mocked(apiPost).mock.calls.map(call=>call[1]);
 expect(writes).toEqual([list,{provider:'gmail',address:list.address,folder:'Inbox',rows:[read],older:true},viewer,list,viewer]);
});
it('matches Gmail list and reader timestamps with or without the weekday, never a different or ambiguous minute',()=>{
 const summary={...row,key:'gmail-a-b',date:'2026年12月22日周二 16:12'};
 const message={...body,key:'gmail-c-d',date:'2026年12月22日 16:12'};
 expect(verifiedLetter([summary],summary,message)?.key).toBe(summary.key);
 for(const date of ['2026年12月22日 16:13','2026年12月21日 16:12','16:12','2026年12月22日 16:12 GMT']){
  expect(verifiedLetter([summary],summary,{...message,date})).toBeUndefined();
 }
 expect(verifiedLetter([summary,{...summary,key:'gmail-b-a',date:message.date}],summary,message)).toBeUndefined();
});
it('matches the same QQ day and sender, declining ambiguous and conflicting subjects and dates',()=>{
 const other={...row,date:'11/5',key:'qq-l-b'};
 expect(verifiedLetter([row,other],row,body)?.key).toBe(row.key);
 expect(verifiedLetter([row,other],other,body)).toBeUndefined();
 expect(verifiedLetter([row,{...other,date:row.date}],row,body)).toBeUndefined();
 expect(verifiedLetter([row],row,{...body,from:'Someone'})).toBeUndefined();
 expect(verifiedLetter([row],row,{...body,subject:'Other'})).toBeUndefined();
});
it('can save the body of a message beyond the former 100-row boundary',()=>{
 const rows=Array.from({length:145},(_,i)=>({...row,key:'qq-key-'+i}));
 const message={...body,key:rows[130].key};
 const snapshot=webSnapshot({id:'test',provider:'qq',address:'a@example.test',state:'message',folder:'收件箱',total:160,
  rows,message,note:'',next:false,previous:false,updatedAt:1});
 expect(snapshot?.rows).toContainEqual(rows[130]);
 expect(snapshot?.rows.length).toBeLessThanOrEqual(100);
});
it('compares an explicit QQ clock with the full date only for an unambiguous match',()=>{
 const today={...row,date:'09:03'};
 expect(verifiedLetter([today],today,body)?.key).toBe(today.key);
 expect(verifiedLetter([today],today,{...body,date:'2026年12月05日 09:30'})).toBeUndefined();
 expect(verifiedLetter([today,row],today,body)).toBeUndefined();
});

it('does not promote a later Gmail inbox page to the latest twenty messages',()=>{
 expect(webSnapshot({id:'test',provider:'gmail',address:'a@example.test',state:'list',folder:'Inbox',total:160,
  rows:[row],note:'',next:true,previous:true,updatedAt:1})).toBeUndefined();
});

it('binds a QQ detail without an ID only to the unique complete long preview in a same-day collision',()=>{
 const a={...row,preview:'Your library pickup is ready for collection at the west entrance.'};
 const b={...a,key:'qq-l-b',preview:a.preview.replace('west','east')};
 const {subject,from,date}=body;
 const detail={...body,key:webmailKey('qq','',{subject,from,date}),text:a.preview.replace('ready for','ready\n  for')+'\nDesk 5'};
 expect(verifiedLetter([b,a],a,detail)?.key).toBe(a.key);
 expect(verifiedLetter([b,a],b,detail)).toBeUndefined();
 expect(verifiedLetter([a,b],a,{...detail,key:webmailKey('qq','other',{})})).toBeUndefined();
 expect(verifiedLetter([a,b],a,{...detail,text:'unrelated '+a.preview})).toBeUndefined();
 expect(verifiedLetter([a,b],{...a,key:'qq-l-c'},detail)).toBeUndefined();
 for(const preview of ['','short',a.preview,a.preview.slice(0,-4),a.preview+' Desk 55',a.preview.replace(/ /g,'  ')]){
  expect(verifiedLetter([a,{...b,preview}],a,detail)).toBeUndefined();
 }
 expect(verifiedLetter([b],a,detail)).toBeUndefined();
 expect(verifiedLetter([a,{...b,date:'11/30'}],a,{...detail,key:b.key})).toBeUndefined();
 for(const field of ['date','subject','from']){
  const summary={subject,from,date,[field]:''};
  expect(verifiedLetter([a,b].map(r=>({...r,[field]:''})),{...a,[field]:''},
   {...detail,...summary,key:webmailKey('qq','',summary)})).toBeUndefined();
 }
});
