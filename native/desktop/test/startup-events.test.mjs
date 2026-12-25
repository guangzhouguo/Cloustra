import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
const loader=await import('../updates/startup-events.mjs').catch(()=>({}));
test('cold-start update and deep link events survive asynchronous verification exactly once',()=>{
 const app=new EventEmitter();assert.equal(typeof loader.captureStartupEvents,'function');const release=loader.captureStartupEvents(app),received=[];let prevented=0;
 app.emit('open-file',{preventDefault(){prevented++;}},'/fixture/next.cloustra-update');app.emit('open-url',{preventDefault(){prevented++;}},'macbutler-dev://fixture');
 app.on('open-file',(_event,value)=>received.push(value));app.on('open-url',(_event,value)=>received.push(value));release();release();
 assert.equal(prevented,2);assert.deepEqual(received,['/fixture/next.cloustra-update','macbutler-dev://fixture']);
 app.emit('open-file',{preventDefault(){}},'/fixture/later.cloustra-update');assert.equal(received.length,3);
});
