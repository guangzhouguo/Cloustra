import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createTaskTabAdapter} from '../task-tab-adapter.mjs';

function setup(){
 const context={mode:'local'},items=[];
 const tabs={items,add(url,options){
  assert.deepEqual(options,{context});
  const wc=Object.assign(new EventEmitter(),{getURL:()=>url,isDestroyed:()=>false});
  const tab={id:String(items.length),context,view:{webContents:wc}};
  items.push(tab);queueMicrotask(()=>wc.emit('dom-ready'));return tab;
 },close(id){items.splice(items.findIndex(t=>t.id===id),1);}};
 return {tabs,adapter:createTaskTabAdapter({tabs,getContext:()=>context,blockedOrigins:['https://home.example']})};
}
test('ordinary duplicate pages never rebind by title, active selection, or URL',async()=>{
 const {tabs,adapter}=setup();
 await adapter.open('a','https://example.org/');
 await adapter.open('b','https://example.org/');
 tabs.active='1';
 assert.equal(adapter.info('a').pageId,'0');
 tabs.close('0');
 assert.throws(()=>adapter.info('a'),{lost:true});
 assert.equal(adapter.info('b').pageId,'1');
});
test('no commands can follow a moved tab into a different context, or target a prepared page',async()=>{
 const {tabs,adapter}=setup();
 await adapter.open('a','https://example.org/');
 const original=tabs.items.shift();original.exported=true;
 const other={...original,exported:false,context:{mode:'local'},homePageId:original.id};
 tabs.items.push(other);
 assert.throws(()=>adapter.info('a'),/其他设备/);
 other.context=original.context;other.handoffPrepared=true;
 assert.throws(()=>adapter.info('a'),/其他设备/);
 other.handoffPrepared=false;
 assert.equal(adapter.info('a').pageId,original.id);
});
test('does not open a workbench, a non-web URL, or URL credentials through a tool',async()=>{
 const {tabs,adapter}=setup();
 for(const url of ['file:///private','https://home.example/','https://name@example.com/'])await assert.rejects(adapter.open('a',url));
 assert.equal(tabs.items.length,0);
});
