import test from 'node:test';
import assert from 'node:assert/strict';
import {createWebmailHistory} from '../webmail-history.mjs';

const rows=(start,count)=>Array.from({length:count},(_,i)=>({key:'qq-'+(start+i),subject:'邮件 '+(start+i),unread:true}));
const list=(start,count,extra={})=>({
 state:'list',address:'fixture@example.test',folder:'收件箱',next:false,previous:false,
 rows:rows(start,count),scroll:{top:start*40,max:48000,step:600},...extra,
});

test('1220 overlapping virtual inbox rows stay ordered, and revisiting the top updates only visible rows',()=>{
 const history=createWebmailHistory(),total=1220;
 let top=0,last;
 for(let i=0;i<200;i++){
  const raw=list(top/40,20,{total});
  const {snapshot,advance}=history.accept(raw);
  assert.notEqual(snapshot,raw);
  assert.equal(raw.rows.length,20);
  last=snapshot;
  if(advance===undefined){
   if(!snapshot.hasMore)break;
   assert.equal(snapshot.rows.length%20,0);
   assert.equal(history.accept(raw).advance,undefined);
   assert.equal(history.requestMore(),true);
   assert.equal(history.requestMore(),false);
   continue;
  }
  assert.equal(advance,top+600);
  top=advance;
 }
 assert.deepEqual(last.rows,rows(0,total));
 assert.equal(history.position('qq-0'),0);
 assert.equal(history.position('qq-15'),600);
 assert.equal(history.position('qq-1219'),48000);
 const revisit=list(0,20,{total});
 revisit.rows[1].unread=false;
 const {snapshot,advance}=history.accept(revisit);
 assert.equal(advance,undefined);
 assert.equal(history.position('qq-15'),0);
 assert.equal(history.position('qq-1219'),48000);
 assert.equal(last.rows[1].unread,true);
 assert.deepEqual(snapshot.rows,[...revisit.rows,...rows(20,1200)]);
});

test('adjacent windows, updates at the head and duplicate rows preserve the provider order',()=>{
 const history=createWebmailHistory();
 history.accept(list(10,10));
 history.accept(list(20,10));
 assert(history.requestMore());
 history.accept(list(20,10));
 assert.deepEqual(history.accept(list(0,10)).snapshot.rows,rows(0,30));
 const raw=list(0,5);
 raw.rows.unshift({key:'new'},...rows(0,1));
 const {snapshot,advance}=history.accept(raw);
 assert.deepEqual(snapshot.rows,[{key:'new'},...rows(0,30)]);
 assert.equal(history.position('new'),0);
 assert.equal(advance,undefined);
});

test('message reads keep positions without merging and reset, login or scope changes invalidate them',()=>{
 const history=createWebmailHistory();
 history.accept(list(0,20));history.requestMore();history.accept(list(15,20));
 const message={state:'message',message:{key:'qq-18',text:'测试'},rows:[]};
 assert.deepEqual(history.accept(message),{snapshot:message});
 assert.equal(history.position('qq-18'),600);
 const returned=history.accept(list(0,20));
 assert.equal(returned.advance,undefined);
 assert.deepEqual(returned.snapshot.rows,rows(0,35));
 for(const boundary of [{state:'login'},list(40,10,{address:'other@example.test'}),list(40,10,{folder:'草稿箱'}),
  {...message,address:'other@example.test'},{...message,folder:'已发送'}]){
  history.accept(list(0,10));
  const {hasMore,...snapshot}=history.accept(boundary).snapshot;
  assert.deepEqual(snapshot,boundary);
  assert.equal(history.position('qq-0'),undefined);
  assert.deepEqual(history.accept(list(15,10)).snapshot.rows,rows(15,10));
 }
 history.reset();
 assert.equal(history.position('qq-15'),undefined);
 assert.equal(history.accept(list(0,10)).advance,600);
});

test('unrecognized, empty, ambiguous, paged and unsafe views never start a scroll',()=>{
 const history=createWebmailHistory();
 for(const extra of [{state:'unknown'},{state:'offline'},{state:'error'},{rows:[]},{address:undefined},{address:'invalid'},{address:'two@sign@example.test'},
  {folder:undefined},{folder:'已发送'},{next:true},{previous:true},{scroll:undefined},
  {total:0},{total:3},{total:Infinity},{total:-1}]){
  const raw=list(0,3,extra);
  assert.deepEqual(history.accept(raw),{snapshot:raw});
 }
 for(const change of [{top:-1},{max:-1},{top:48001},{top:NaN},{max:Infinity},{step:0},{step:NaN},{step:1e20}]){
  const raw=list(0,3);Object.assign(raw.scroll,change);
  assert.deepEqual(history.accept(raw),{snapshot:raw});
 }
});

test('a stalled scroll stops, while a delayed bottom extension can resume during bounded rechecks',()=>{
 const history=createWebmailHistory(),bottom=list(0,10,{scroll:{top:0,max:0,step:600}});
 assert.equal(history.accept(bottom).advance,0);
 assert.equal(history.accept(bottom).advance,0);
 const extended=list(0,10,{scroll:{top:0,max:300,step:600}});
 assert.equal(history.accept(extended).advance,300);
 for(let i=0;i<10;i++)history.accept(extended);
 assert.equal(history.accept(extended).advance,undefined);
 history.reset();
 for(let i=0;i<10;i++)history.accept(bottom);
 assert.equal(history.accept(bottom).advance,undefined);
});

test('the merged history has a hard row limit and even a moving page cannot scroll indefinitely',()=>{
 const history=createWebmailHistory();
 let result;
 for(let i=0;i<3000;i+=20){
  result=history.accept(list(i,25,{scroll:{top:i*40,max:140000,step:800}}));
  assert.equal(history.requestMore(),i<2980);
 }
 assert.equal(result.advance,undefined);
 assert.deepEqual(result.snapshot.rows,rows(0,3000));
 assert.equal(history.position('qq-3000'),undefined);
 history.reset();
 for(let i=0;i<2000;i++){
  const {advance}=history.accept(list(0,1,{scroll:{top:i,max:1e6,step:1}}));
  if(advance===undefined)return;
  assert.equal(advance,i+1);
 }
 assert.fail('one-pixel progress must also have a finite attempt budget');
});

test('a virtualized heading can disappear before the previously reported total is reached',()=>{
 const history=createWebmailHistory();
 assert.equal(history.accept(list(0,20,{total:35})).advance,undefined);
 assert(history.requestMore());
 const {snapshot,advance}=history.accept(list(15,20));
 assert.deepEqual(snapshot.rows,rows(0,35));
 assert.equal(advance,undefined);
});

test('29 visible rows out of 1220 stop at 20; each explicit request grants just one batch',()=>{
 const history=createWebmailHistory(),first=list(0,29,{total:1220});
 for(let tick=0;tick<10;tick++){
  const {snapshot,advance}=history.accept(first);
  assert.equal(snapshot.hasMore,true);
  assert.deepEqual(snapshot.rows,rows(0,20));
  assert.equal(history.position('qq-20'),undefined);
  assert.equal(advance,undefined);
 }
 assert(history.requestMore());
 assert.equal(history.accept(first).advance,600);
 assert(!history.requestMore());
 const second=history.accept(list(15,29,{total:1220}));
 assert.deepEqual(second.snapshot.rows,rows(0,40));
 assert.equal(second.advance,undefined);
 assert.equal(history.accept(list(0,65,{address:'other@example.test'})).snapshot.rows.length,20);
});

test('paged inboxes do not navigate automatically and reset the budget for a new page',()=>{
 const history=createWebmailHistory(),first=list(0,47,{next:true,scroll:undefined});
 assert.equal(history.accept(first).snapshot.rows.length,20);
 assert(history.requestMore());
 assert.equal(history.accept(first).snapshot.rows.length,40);
 assert(history.requestMore());
 assert.deepEqual(history.accept(first),{snapshot:first});
 assert(!history.requestMore());
 history.reset();
 assert.deepEqual(history.accept(list(47,50,{previous:true})).snapshot.rows,rows(47,20));
});

test('rechecks of a blocked list stop; retry does not increase an unfinished budget',()=>{
 const history=createWebmailHistory(),head=list(0,8,{total:1220});
 for(let i=0;i<8;i++)history.accept(head);
 assert.equal(history.accept(head).advance,undefined);
 assert(history.requestMore());
 assert.equal(history.accept(list(0,27)).snapshot.rows.length,20);
});

test('a localized static Inbox keeps its budget, changing folder resets it',()=>{
 const history=createWebmailHistory();
 const inbox=list(0,50,{folder:'Inbox',scroll:undefined,next:true});
 assert.deepEqual(history.accept(inbox).snapshot.rows,rows(0,20));
 assert(history.requestMore());
 assert.deepEqual(history.accept(inbox).snapshot.rows,rows(0,40));
 assert.deepEqual(history.accept({...inbox,folder:'Sent'}).snapshot.rows,rows(0,20));
});

test('after reading from the top, resume at the batch boundary and keep the clipped tail',()=>{
 const history=createWebmailHistory();
 const page=start=>list(start,5,{total:49,scroll:{top:start*40,max:1760,step:160}});
 for(let i=0;i<=16;i+=4)history.accept(page(i));
 history.accept({state:'message',rows:[],message:{key:'qq-1',text:'正文'}});
 assert(history.requestMore());
 assert.equal(history.accept(page(0)).advance,640);
 for(let i=16;i<=36;i+=4)history.accept(page(i));
 assert.deepEqual(history.accept(page(36)).snapshot.rows,rows(0,40));
});

test('a recycled QQ node moved ahead of retained rows cannot erase the beginning of a page',()=>{
 const history=createWebmailHistory();
 history.accept(list(0,32,{total:1220}));
 assert.ok(history.requestMore());
 history.accept(list(0,32,{total:1220}));
 const next=history.accept(list(4,40,{rows:[...rows(3,1),...rows(0,1),...rows(4,39)]}));
 assert.deepEqual(next.snapshot.rows,rows(0,40));
});
