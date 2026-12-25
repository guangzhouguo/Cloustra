import test from 'node:test';
import assert from 'node:assert/strict';
import {requestConsoleRoute,reportConsoleRoute} from '../console-route.mjs';
test('late route acknowledgement cannot clear a newer choice',()=>{
 const sent=[],tab={view:{webContents:{send:(_name,value)=>sent.push(value)}}};
 requestConsoleRoute(tab,'direct');requestConsoleRoute(tab,'cloud');
 const next=reportConsoleRoute(tab,{preference:'direct',state:'ready',reason:'',requestId:sent[0].id});
 assert.deepEqual(next,sent[1]);assert.equal(tab.consoleRequested,'cloud');
 assert.equal(reportConsoleRoute(tab,{preference:'cloud',state:'idle',reason:'',requestId:sent[1].id}),undefined);
 assert.equal(tab.consoleRequested,undefined);assert.equal(tab.consoleState.label,'使用云端');
});
test('invalid route reports do not manufacture a connected state',()=>{
 const tab={};assert.throws(()=>reportConsoleRoute(tab,{preference:'direct',state:'invented',reason:''}));
 assert.equal(tab.consoleState,undefined);
 reportConsoleRoute(tab,{preference:'direct',state:'connecting',reason:''});assert.equal(tab.consoleState.label,'正在建立直连');
});
