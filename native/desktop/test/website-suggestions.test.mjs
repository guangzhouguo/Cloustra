import test from 'node:test';
import assert from 'node:assert/strict';
import {menuBounds} from '../website-suggestions.mjs';
import {readWebsiteGateway} from '../website-read.mjs';

test('only a live pending read can start a second request and the loser is aborted',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const calls=[];
 const read=signal=>new Promise((resolve,reject)=>{
  calls.push({signal,resolve});
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 });
 const result=readWebsiteGateway({action:'list'},read,()=>true);
 t.mock.timers.tick(849);assert.equal(calls.length,1);
 t.mock.timers.tick(1);assert.equal(calls.length,2);
 t.mock.timers.tick(5000);assert.equal(calls.length,2);
 calls[1].resolve('fresh');
 assert.equal(await result,'fresh');
 assert.equal(calls[0].signal.aborted,true);
 assert.equal(calls[1].signal.aborted,false);
});

test('denials, writes, lost focus and account changes do not get another request',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const status={action:'status'};
 let calls=0,live=true;
 const denied=async()=>{calls++;throw Error('denied');};
 for(const action of ['put','remove','initialize']){
  await assert.rejects(readWebsiteGateway({action},denied,()=>true),/只用于读取/);
 }
 assert.equal(calls,0);
 await assert.rejects(readWebsiteGateway(status,denied,()=>true),/denied/);
 t.mock.timers.tick(1000);
 assert.equal(calls,1);
 const wait=signal=>new Promise((_,reject)=>{
  calls++;signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 });
 const first=readWebsiteGateway(status,wait,()=>live);
 live=false;t.mock.timers.tick(1000);
 await assert.rejects(first,/已结束/);
 assert.equal(calls,2);
 const account=new AbortController();
 const other=readWebsiteGateway(status,wait,()=>true,account.signal);
 account.abort();await assert.rejects(other,{name:'AbortError'});
 t.mock.timers.tick(2000);
 assert.equal(calls,3);
});

const parent={x:111,y:50,width:800,height:640};
const view={x:20,y:100,width:740,height:520};
const box={x:50,y:80,width:250,height:36};
test('login suggestions follow zoom, avoid the toolbar and flip above near the lower edge',()=>{
 const b=menuBounds(parent,view,box,1.25,175);
 assert.equal(b.x,parent.x+view.x+Math.round(box.x*1.25)-8);
 assert.equal(b.y,parent.y+view.y+(box.y+box.height)*1.25);
 const bottom=menuBounds(parent,view,{...box,x:630,y:470},1,300);
 assert.equal(bottom.y+bottom.height,parent.y+view.y+470);
 assert.equal(bottom.x+bottom.width,parent.x+view.x+view.width);
 const compact=menuBounds(parent,{...view,width:248,height:290},box,1,320);
 assert.equal(compact.width,248);
 assert.ok(compact.y+compact.height<=parent.y+view.y+290);
});
test('invalid, offscreen and obscured anchors never open a detached menu',()=>{
 for(const diff of [{x:NaN},{y:Infinity},{width:0},{height:-1},{x:-500},{y:520},{x:740}]){
  assert.equal(menuBounds(parent,view,{...box,...diff},1,160),undefined);
 }
 assert.equal(menuBounds(parent,{...view,height:120},box,1,175),undefined);
});
