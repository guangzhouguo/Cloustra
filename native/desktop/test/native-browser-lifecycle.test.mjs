import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {NativeBrowserContext} from '../native-browser/context.mjs';
import {NativeBrowserPage} from '../native-browser/page.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function ownedView(sendCommand=async method=>method==='Page.getFrameTree'?{frameTree:{frame:{id:'root',url:'about:blank'}}}:{} ){
 const wc=new EventEmitter();let destroyed=false,closed=0;Object.assign(wc,{getURL:()=> 'about:blank',isDestroyed:()=>destroyed,setBackgroundThrottling:()=>{}});wc.debugger=new EventEmitter();Object.assign(wc.debugger,{isAttached:()=>false,attach:()=>{},sendCommand});const view={webContents:wc,getBounds:()=>({x:0,y:0,width:1280,height:900}),setBounds:()=>{}};return{view,close:async()=>{closed++;destroyed=true;wc.emit('destroyed');},get closes(){return closed;}};
}
test('closing a native context drains late view creation without leaving a live view',async()=>{
 let release;const owned=ownedView(),context=new NativeBrowserContext({createView:()=>new Promise(resolve=>release=resolve)}),opening=context.newPage();let closed=false;const closing=context.close().then(()=>closed=true);await tick();const completedEarly=closed;release(owned);await opening.catch(()=>{});await closing;
 assert.equal(completedEarly,false,'Close must account for view creation already in progress');assert.equal(owned.closes,1);assert.equal(context.pages().length,0);
});
test('an initialized blank view stays private until the next new page claims it',async()=>{
 const owned=ownedView();let created=0;
 const context=new NativeBrowserContext({createView:()=>{created++;return owned;}});
 try {
  await context.primeBlankPage();
  assert.equal(created,1);
  assert.deepEqual(context.pages(),[]);
  const page=await context.newPage();
  assert.equal(page.wc,owned.view.webContents);
  assert.deepEqual(context.pages(),[page]);
  assert.equal(created,1);
 }finally{await context.close();}
 assert.equal(owned.closes,1);
});
test('closing the context discards a blank view that was never claimed',async()=>{
 const owned=ownedView(),context=new NativeBrowserContext({createView:()=>owned});
 await context.primeBlankPage();
 await context.close();
 assert.equal(owned.closes,1);
 assert.deepEqual(context.pages(),[]);
});
test('a destroyed spare is replaced by a fresh view on open',async()=>{
 const spare=ownedView(),fresh=ownedView();let created=0;
 const context=new NativeBrowserContext({createView:()=>created++===0?spare:fresh});
 try {
  await context.primeBlankPage();
  await spare.close();
  assert.equal((await context.newPage()).wc,fresh.view.webContents);
  assert.equal(created,2);
 }finally{await context.close();}
 assert.equal(spare.closes,1);
 assert.equal(fresh.closes,1);
});
test('a removed iframe cannot be revived or replace the main frame by a late target tree',async()=>{
 let resolveTree;const owned=ownedView(async method=>method==='Page.getFrameTree'?new Promise(resolve=>resolveTree=resolve):{}),page=new NativeBrowserPage({forget(){}},owned),root=page.frame('root'),child=page.frame('child','root');page.rootFrame=root;
 page.receive('Target.attachedToTarget',{sessionId:'child-session',targetInfo:{type:'iframe',targetId:'child'}},'');await tick();page.receive('Page.frameDetached',{frameId:'child',reason:'remove'},'');resolveTree({frameTree:{frame:{id:'child',url:'https://fixture.test/'}}});await tick();await tick();
 assert.equal(page.mainFrame(),root);assert.equal(page.frameMap.has('child'),false);assert.equal(child.detached,true);
});
test('same-process frames cannot create a duplicate parent resource session',()=>{
 const page=new NativeBrowserPage({forget(){}},ownedView()),root=page.frame('root'),child=page.frame('same-process','root');page.rootFrame=root;child.sessionId='';assert.throws(()=>page.session(child),/same-process/i);assert.equal(page.protocolSessions.size,0);
});
test('temporary page inspection sessions do not replace the background frame owner',async()=>{
 const page=new NativeBrowserPage({forget(){}},ownedView()),child=page.frame('child','root');child.sessionId='original';page.targetSessions.set('original',{type:'iframe',frameId:'child'});
 page.receive('Target.attachedToTarget',{sessionId:'inspection-child',targetInfo:{type:'iframe',targetId:'child'}},'inspection-root');
 page.receive('Page.frameNavigated',{frame:{id:'child',url:'https://fixture.test/'}},'inspection-child');await tick();
 assert.equal(child.sessionId,'original');assert.equal(page.targetSessions.has('inspection-child'),false);
});
