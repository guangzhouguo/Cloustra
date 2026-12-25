import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {webmailScope,webmailLocation,createWebmail,webmailStore} from '../webmail-sync.mjs';

const row={key:'t1',subject:'测试主题',from:'someone',preview:'摘录',date:'今天',unread:true,hasAttachments:true};
const list={state:'list',address:'test@example.test',rows:[row],folder:'收件箱',next:true};
function caller(remote=false){
 const home='http://127.0.0.1:4327/',url='https://example.test/computers/0f85b39f-0ead-4586-8ebf-56dc8d919cd6/';
 const sender={mainFrame:{url:remote?url:home+'?mail=1'},isDestroyed:()=>false};
 const tab={gateway:remote,home:!remote,view:{webContents:sender},context:remote?{mode:'connected',target:{id:url,url,accountId:'abc'}}:{mode:'local'}};
 const event={sender,senderFrame:sender.mainFrame},tabs={items:[tab],current:()=>tab};
 const accounts={data:{account:{id:'abc'}},credential(id){assert.equal(id,'abc')}};
 return {event,opts:{tabs,home,accounts},tab};
}
test('restricts mailbox IPC to a verified console, its current account and device',()=>{
 const {event,opts,tab}=caller(true),local=caller();
 const key=webmailScope(event,opts);
 assert.notEqual(key,webmailScope(local.event,local.opts));
 assert.throws(()=>webmailScope({...event,senderFrame:{...event.senderFrame}},opts));
 for(const p of ['taskId','popup','hostBrowser','loadFailed']){
  tab[p]=true;assert.throws(()=>webmailScope(event,opts));delete tab[p];
 }
 opts.accounts.data.account.id='def';assert.throws(()=>webmailScope(event,opts));
 local.event.senderFrame.url=local.opts.home+'api/other';
 assert.throws(()=>webmailScope(local.event,local.opts));
});
test('mail extraction excludes other websites, downloads, authentication and lookalikes',()=>{
 for(const [p,url] of [['gmail','https://mail.google.com/mail/u/0/#inbox'],['qq','https://wx.mail.qq.com/'],['qq','https://mail.qq.com/cgi-bin/frame_html']])assert.equal(webmailLocation(p,url),'mail');
 for(const url of ['https://accounts.google.com/','https://mail.google.com.evil.example/mail/','https://mail.google.com@evil.example/','https://mail.google.com:999/mail/u/1','http://mail.google.com/mail','https://mail.google.com/attachment/1'])assert.notEqual(webmailLocation('gmail',url),'mail');
 assert.equal(webmailLocation('qq','https://xui.ptlogin2.qq.com/'),'login');
 assert.equal(webmailLocation('qq','https://evil.qq.com/'),'blocked');
});
function fixture(){
 const db=new Map(),wins=[],updates=[];
 const store={load:k=>structuredClone(db.get(k)||[]),save:(k,rows)=>db.set(k,structuredClone(rows))};
 const create=()=>createWebmail({store,notify:k=>updates.push(k),clearPartition:async id=>{wins.find(w=>w.id===id).cleared=true},
  createWindow:({id,provider,report,hideAfterLogin,visible,onClose})=>{
   const win={id,provider,report,hideAfterLogin,visible,onClose,actions:[],close(){this.closed=true},show(){this.shown=true},async action(a,key){this.actions.push([a,key]);return this.result??true}};
   wins.push(win);return win;
  }});
 const manager=create();
 return {db,wins,updates,create,manager,request:(action,id,key)=>manager.request('a',{action,id,key,provider:'qq'})};
}
test('verified provider login, repeated snapshots, safe open, logout and late DOM changes',async()=>{
 const f=fixture();const {accounts:[a]}=await f.request('connect');const w=f.wins[0];
 assert.equal(a.state,'login');assert.equal((await f.request('connect')).accounts.length,1);
 await w.report({...list,rows:[row,{...row}, {...row,key:'bad?',subject:'skipped'}],unsafe:'sensitive'});
 const snap=(await f.request('list')).accounts[0];assert.deepEqual(snap.rows,[row]);
 const n=f.updates.length;await w.report(list);assert.equal(f.updates.length,n);
 assert.equal((await f.manager.request('b',{action:'list'})).accounts.length,0);
 await assert.rejects(f.manager.request('b',{action:'open',id:a.id,key:'t1'}));
 await assert.rejects(f.request('open',a.id,'unknown'));
 await assert.rejects(f.request('send',a.id));
 await f.request('open',a.id,'t1');assert.deepEqual(w.actions.at(-1),['open','t1']);
 await w.report({state:'message',message:{...row,text:'only when read',attachments:['a.txt'],token:'do not expose'}});
 const active=(await f.request('list')).accounts[0];
 assert.equal(active.message.text,'only when read');assert.equal(active.message.token,undefined);assert.equal(active.rows.length,1);
 await w.report({state:'login',rows:[row]});assert.deepEqual((await f.request('list')).accounts[0].rows,[]);
 assert(!JSON.stringify(f.db.get('a')).includes(row.subject));
 await f.request('remove',a.id);assert(w.closed&&w.cleared);
 await w.report(list);
 assert.deepEqual((await f.request('list')).accounts,[]);
});
test('new mailbox identity clears old rows and cached bodies, no automatic sending',async()=>{
 const f=fixture(),{accounts:[a]}=await f.request('connect'),w=f.wins[0];
 w.report(list);w.report({state:'message',message:{...row,text:'old'}});
 w.report({...list,address:'second@example.test',rows:[{...row,subject:'new'}]});
 const latest=(await f.request('list')).accounts[0];assert.equal(latest.address,'second@example.test');assert(!latest.message);assert(!JSON.stringify(latest).includes(row.subject));
 await f.request('compose',a.id);assert(w.shown);assert.deepEqual(w.actions,[['compose',undefined]]);
 f.manager.dispose();assert(w.closed);
 const m=f.create(),restored=await m.request('a',{action:'list'});assert.equal(restored.accounts[0].rows[0].subject,'new');assert(!restored.accounts[0].message);
 m.dispose();
});
test('unavailable DOM never reports an empty inbox or a sent message',async()=>{
 const f=fixture(),{accounts:[a]}=await f.request('connect'),w=f.wins[0];w.report(list);w.result=false;
 const state=(await f.request('open',a.id,row.key)).accounts[0];
 assert(state.note);assert(!w.shown);assert.equal(state.rows.length,1);
 w.report({state:'error',note:'secret server error'});assert(!JSON.stringify((await f.request('list'))).includes('secret server error'));
});
test('sealed cache stores only scoped summaries and survives relaunch',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'cloustra-webmail-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};
 const vault=webmailStore(dir,storage),key='a'.repeat(64);
 vault.save(key,[{rows:[row]}]);const files=await readdir(dir);
 assert.equal(files.length,1);assert(!(await readFile(join(dir,files[0]))).toString().includes('测试主题'));
 assert.deepEqual(vault.load(key),[{rows:[row]}]);assert.deepEqual(vault.load('b'.repeat(64)),[]);
 assert.throws(()=>webmailStore(dir,{isEncryptionAvailable:()=>false}).save(key,[]));
});

test('reading pane updates rows too and an interrupted removal can be retried',async()=>{
 const f=fixture(),{accounts:[a]}=await f.request('connect'),w=f.wins[0];
 w.report({...list,state:'message',message:{...row,text:'hello'}});
 assert.deepEqual((await f.request('list')).accounts[0].rows,[row]);
 let failures=1;
 const m=createWebmail({store:{load:key=>f.db.get(key),save:(key,state)=>f.db.set(key,state)},createWindow:()=>{throw Error()},notify(){},clearPartition:async()=>{if(failures-->0)throw Error('busy');}});
 await assert.rejects(m.request('a',{action:'remove',id:a.id}));
 assert.equal((await m.request('a',{action:'list'})).accounts[0].id,a.id);
 await m.request('a',{action:'remove',id:a.id});
 assert.equal((await m.request('a',{action:'list'})).accounts.length,0);
});

test('changing the desktop owner invalidates even a hidden workbench before it can render cached mail',async()=>{
 const {registerWebmail}=await import('../webmail-window.mjs');
 const {opts,event}=caller(),sent=[];
 event.sender.send=(...values)=>sent.push(values);
 const ipcMain={handle(){},removeHandler(){}};
 const api=registerWebmail({...opts,getHome:()=>opts.home,profile:tmpdir(),ipcMain});
 api.onOwnerChange();assert.deepEqual(sent,[]);
 opts.tabs.hidden=true;
 opts.accounts.data.account.id='other';
 api.onOwnerChange();assert.deepEqual(sent,[['webmail:reset']]);
 api.dispose();
});

test('only the initial login returns automatically, not the provider page or compose command',async()=>{
 const f=fixture(),{accounts:[a]}=await f.request('connect'),w=f.wins[0];
 assert.equal(w.hideAfterLogin,true);
 w.report(list);w.onClose();
 await f.request('compose',a.id);assert.equal(f.wins[1].hideAfterLogin,false);
 f.wins[1].onClose();
 await f.request('show',a.id);assert.equal(f.wins[2].hideAfterLogin,false);
});

test('restore an unrecognized QQ room silently and retain more than one screen of summaries',async()=>{
 const f=fixture(),{accounts:[a]}=await f.request('connect');
 f.wins[0].report({state:'unknown'});
 f.manager.dispose();
 const manager=f.create(),req=action=>manager.request('a',{action,id:a.id});
 assert.equal((await req('list')).accounts[0].state,'offline');
 await req('resume');await req('resume');
 assert.equal(f.wins.length,2);
 const win=f.wins.at(-1);
 assert.equal(win.visible,false);assert.equal(win.hideAfterLogin,true);
 const rows=Array.from({length:1220},(_,i)=>({...row,key:'mail-'+i}));
 win.report({...list,rows:rows.slice(0,250),total:1220,collecting:true});
 const partial=(await req('list')).accounts[0];
 assert.equal(partial.rows.length,250);assert.equal(partial.total,1220);assert(partial.collecting);
 await req('older');assert.deepEqual(win.actions,[]);
 win.report({...list,rows:rows.slice(0,20),total:1220,hasMore:true});
 await req('older');assert.deepEqual(win.actions,[['older',undefined]]);
 win.report({...list,rows,total:1220});
 assert.equal(f.db.get('a')[0].rows.length,20);
 assert.equal((await req('list')).accounts[0].collecting,false);
 await manager.request('a',{action:'open',id:a.id,key:'mail-1219'});
 assert.deepEqual(win.actions,[['older',undefined],['open','mail-1219']]);
 assert(!win.shown);
 manager.dispose();
 const reopened=f.create(),a2=(await reopened.request('a',{action:'list'})).accounts[0];
 assert.equal(a2.rows.length,20);
 assert.deepEqual(a2.rows,rows.slice(0,20));assert(!a2.hasMore);assert.equal(a2.total,1220);
 assert.equal(a2.collecting,false);assert.equal(a2.state,'offline');
 reopened.dispose();
});
