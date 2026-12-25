import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {hasUnsavedInput} from '../page-handoff/input-state.mjs';

function fixture(){
 const wc=new EventEmitter();wc.isDestroyed=()=>false;
 const reply=(sender,id,results)=>wc.emit('ipc-message',{senderFrame:sender},'cloustra:edit-state',id,results);
 const frame={url:'https://site.test/',frameToken:'main',processId:1};
 frame.send=(_channel,id,tokens)=>queueMicrotask(()=>reply(frame,id,tokens.map(token=>({token,dirty:false}))));
 wc.mainFrame=frame;frame.framesInSubtree=[frame];return{wc,frame,reply};
}
test('only matching document replies count; no form values enter the protocol',async()=>{
 const {wc,frame,reply}=fixture();frame.send=(channel,id,tokens)=>queueMicrotask(()=>{
  assert.equal(channel,'cloustra:inspect-edits');assert.deepEqual(tokens,['main']);
  reply({},id,[{token:'main',dirty:true}]);reply(frame,'obsolete',[{token:'main',dirty:true}]);reply(frame,id,[{token:'main',dirty:false}]);
 });assert.equal(await hasUnsavedInput(wc),false);assert.equal(wc.listenerCount('ipc-message'),0);
});
test('the original stays protected when an embedded document has edits',async()=>{
 const {wc,frame,reply}=fixture(),child={url:'https://other.test/',frameToken:'child',processId:2,parent:frame};
 child.send=(_c,id)=>queueMicrotask(()=>reply(child,id,[{token:'child',dirty:true}]));frame.framesInSubtree.push(child);
 assert.equal(await hasUnsavedInput(wc),true);
});
test('initial blank documents are checked through their same-process parent',async()=>{
 const {wc,frame,reply}=fixture(),blank={url:'about:blank',frameToken:'blank',processId:1,parent:frame};frame.framesInSubtree.push(blank);
 frame.send=(_c,id,tokens)=>queueMicrotask(()=>{assert.deepEqual(tokens,['main','blank']);reply(frame,id,tokens.map(token=>({token,dirty:token==='blank'})));});
 assert.equal(await hasUnsavedInput(wc),true);
});
test('missing observer state does not falsely prove a document is clean',async()=>{
 const {wc,frame,reply}=fixture();frame.send=(_c,id)=>queueMicrotask(()=>reply(frame,id,[{token:'main',dirty:null}]));
 await assert.rejects(hasUnsavedInput(wc),/尚未就绪/);assert.equal(wc.listenerCount('ipc-message'),0);
});
test('a frame changing during inspection invalidates the result',async()=>{
 const {wc,frame,reply}=fixture();frame.send=(_c,id)=>queueMicrotask(()=>{frame.url='https://other.test/';reply(frame,id,[{token:'main',dirty:false}]);});
 await assert.rejects(hasUnsavedInput(wc),/已变化/);
});
