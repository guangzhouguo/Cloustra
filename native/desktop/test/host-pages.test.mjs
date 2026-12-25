import test from 'node:test';import assert from 'node:assert/strict';
import {NativeHostPages} from '../native-browser/host-pages.mjs';
const wc=(url,title)=>({getURL:()=>url,getTitle:()=>title,isDestroyed:()=>false,isLoading:()=>false});
test('host directory includes all daily tabs and background pages but not workbench or another target',()=>{
 const local={mode:'local'},remote={mode:'connected'},items=[{id:'daily',context:local,url:'https://github.com/',view:{webContents:wc('https://github.com/','GitHub')}},{id:'task',context:local,view:{webContents:wc('https://site.test/','Task')}},{id:'home',context:local,home:true},{id:'remote',context:remote,view:{webContents:wc('https://foreign.test/','Other host')}}];
 const host=new NativeHostPages({tabs:{items},context:local,background:()=>new Map([['source',{wc:wc('https://kept.test/','Kept')}]]),session:{}});
 const value=host.list();assert.deepEqual(value.pages.map(p=>[p.id,p.kind,p.profile]),[['daily','native','daily'],['task','native','daily'],['source','background','daily']]);assert.equal(value.pages[1].state,'available');
});
test('directory metadata never exports login callback parameters or script/file targets',()=>{
 const context={mode:'local'},items=[{id:'oauth',context,view:{webContents:wc('https://github.com/login/oauth/authorize?client_id=a&state=secret','Login')}},{id:'file',context,view:{webContents:wc('file:///private/test','Private')}}];
 const host=new NativeHostPages({tabs:{items},context,session:{}});const result=host.list();assert.equal(result.pages.length,1);assert.equal(result.pages[0].url,'https://github.com/login/oauth/authorize');assert(!JSON.stringify(result).includes('secret'));
});
test('managed login source is idempotent, blocks reads and refuses verification after source loss',async()=>{
 const context={mode:'local'},items=[],tabs={items,add(url,options){const tab={id:'login-page',context,url,view:{webContents:wc(url,'GitHub')},...options};items.push(tab);return tab;},onChange(){}};
 const session={fetch:async()=>new Response('<meta name="user-login" content="fixture-user">',{status:200,headers:{'Content-Type':'text/html'}})};
 const host=new NativeHostPages({tabs,context,session});const a=await host.handle({kind:'login-open',requestId:'one'}),b=await host.handle({kind:'login-open',requestId:'one'});assert.deepEqual(a,b);assert.equal(items.length,1);assert.equal(items[0].loginPending,true);
 assert.equal((await host.handle({kind:'login-verify',requestId:'one',epoch:a.epoch,pageId:a.pageId})).authenticated,true);
 items.length=0;await assert.rejects(async()=>host.handle({kind:'login-verify',requestId:'one',epoch:a.epoch,pageId:a.pageId}),/原页/);
});
test('GitHub login redirect and missing authentication evidence never count as verified',async()=>{
 const context={},items=[],tabs={items,add(url,options){const tab={id:'login-page',context,url,...options};items.push(tab);return tab;},onChange(){}};
 let response=new Response('',{status:302,headers:{location:'https://github.com/login'}});const host=new NativeHostPages({tabs,context,session:{fetch:async()=>response}});
 const scope=await host.handle({kind:'login-open',requestId:'one'});assert.equal((await host.handle({kind:'login-verify',requestId:'one',...scope})).authenticated,false);
 response=new Response('<html>Not authenticated</html>',{headers:{'Content-Type':'text/html'}});assert.equal((await host.handle({kind:'login-verify',requestId:'one',...scope})).authenticated,false);
});
test('a navigation or close changes the next directory read without publishing old pages',()=>{const context={},items=[{id:'a',context,view:{webContents:wc('https://a.test/','A')}}],host=new NativeHostPages({tabs:{items},context,session:{}});assert.equal(host.list().pages[0].title,'A');items[0].view.webContents=wc('https://b.test/','B');assert.equal(host.list().pages[0].url,'https://b.test/');items.length=0;assert.equal(host.list().pages.length,0);});
