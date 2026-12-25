import {test} from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';
import {CollaborationView} from '../collaboration-view.mjs';
function fixture(){let valid=true;const children=[],owner={},parent={addChildView:v=>children.push(v),removeChildView:v=>children.splice(children.indexOf(v),1),getBounds:()=>({width:800,height:600})};const wc=Object.assign(new EventEmitter(),{loadURL:async function(url){this.url=url;},isDestroyed:()=>false,close:()=>{wc.closed=true;},setWindowOpenHandler:()=>{},getZoomFactor:()=>1});const view={webContents:wc,setVisible(v){this.visible=v;},setBounds(b){this.bounds=b;}};const manager=new CollaborationView({createView:()=>view});return {manager,owner,parent,children,view,wc,guard:()=>{if(!valid)throw Error('revoked');},revoke:()=>{valid=false;}};}
test('embeds target session under caller without changing a workspace, with clipped bounds',async()=>{const f=fixture();f.manager.reserve(f.owner,'lease',f.parent,f.guard);await f.manager.open(f.owner,'lease',{url:'https://hub.test:8446/_developer-preview/office.html?collaborationFrame=1',session:{}});assert.equal(f.children.length,1);f.manager.layout(f.owner,'lease',{x:10,y:100,width:1000,height:700});assert.deepEqual(f.view.bounds,{x:10,y:100,width:790,height:500});assert.equal(f.view.visible,true);f.manager.close(f.owner,'lease');assert.equal(f.children.length,0);assert.equal(f.wc.closed,true);});
test('late open, another caller and account revocation cannot revive a closed view',async()=>{const f=fixture();f.manager.reserve(f.owner,'lease',f.parent,f.guard);f.manager.close(f.owner,'lease');await assert.rejects(f.manager.open(f.owner,'lease',{url:'https://hub.test/office.html',session:{}}));f.manager.reserve(f.owner,'next',f.parent,f.guard);await assert.rejects(f.manager.open({},'next',{url:'https://hub.test/office.html',session:{}}));f.revoke();await assert.rejects(f.manager.open(f.owner,'next',{url:'https://hub.test/office.html',session:{}}));assert.equal(f.children.length,0);});
test('progress belongs to the visible, authorized target of this collaboration view',async()=>{
 const f=fixture(),url='https://hub.test/office.html?collaborationFrame=1';
 f.manager.reserve(f.owner,'lease',f.parent,f.guard);
 await f.manager.open(f.owner,'lease',{url,session:{}});
 const rows=[{name:'notes.zip',percent:98}];
 const senderFrame=f.wc.mainFrame={url},event={sender:f.wc,senderFrame};
 assert.equal(f.manager.reportDownloads({...event,senderFrame:{url}},'frame',rows),false);
 assert.equal(f.manager.reportDownloads(event,'frame',rows),true);
 assert.deepEqual(f.manager.downloadProgress(f.owner),[]);
 f.manager.layout(f.owner,'lease',{x:0,y:0,width:400,height:300});
 assert.deepEqual(f.manager.downloadProgress(f.owner),rows);
 assert.deepEqual(f.manager.downloadProgress({}),[]);
 f.revoke();
 assert.throws(()=>f.manager.reportDownloads(event,'frame',rows),/revoked/);
 assert.deepEqual(f.manager.downloadProgress(f.owner),[]);
});
