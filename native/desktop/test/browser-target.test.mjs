import {test} from 'node:test';
import assert from 'node:assert/strict';
const targets=await import('../browser-target.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
const a='https://hub.example/computers/11111111-1111-4111-8111-111111111111/';
const b='https://hub.example/computers/22222222-2222-4222-8222-222222222222/';

test('each installation derives its own target and preserves a preview endpoint',()=>{
 assert.equal(typeof targets.targetFromSetup,'function');
 const first=targets.targetFromSetup({configured:true,name:'A',url:a});
 const second=targets.targetFromSetup({configured:true,name:'B',url:b,mobileUrl:'https://hub.example:8445/'});
 assert.deepEqual(first,{id:a,url:a,name:'A'});
 assert.deepEqual(second,{id:b,url:'https://hub.example:8445/',name:'B'});
 assert.notEqual(targets.targetPartition(first),targets.targetPartition(second));
 assert.notEqual(targets.targetPartition(first),targets.targetPartition({...first,url:'https://hub.example:8446/'}));
});

test('missing, incomplete and malformed registration never select a fallback computer',()=>{
 assert.equal(typeof targets.targetFromSetup,'function');
 for(const value of [undefined,null,{},[],{configured:true}])assert.throws(()=>targets.targetFromSetup(value));
 assert.throws(()=>targets.targetFromSetup({configured:false,name:'B'}),error=>error.code==='NOT_ENROLLED');
 assert.throws(()=>targets.targetFromSetup({configured:false,enrollmentPending:true}),error=>error.code==='ENROLLMENT_PENDING');
 assert.throws(()=>targets.targetFromSetup({configured:true,url:b,restartRequired:true}),error=>error.code==='RESTART_REQUIRED');
});

test('remote entry rejects credential-bearing URLs and ambiguous computer paths',()=>{
 assert.equal(typeof targets.parseBrowserTarget,'function');
 for(const value of ['http://hub.example/','https://user:pass@hub.example/','https://hub.example/?token=x','https://hub.example/#x','https://hub.example/computers/../','https://hub.example/computers/%2e%2e/','https://hub.example/computers/no-id/','https://hub.example//computers/x/','file:///tmp/x'])assert.throws(()=>targets.parseBrowserTarget(value),value);
 assert.equal(targets.parseBrowserTarget('https://hub.example').url,'https://hub.example/');
 assert.equal(targets.parseBrowserTarget(b.slice(0,-1)).url,b);
 assert.throws(()=>targets.parseBrowserTarget('http://127.0.0.1:8000/'));
 assert.equal(targets.parseBrowserTarget('http://127.0.0.1:8000/',{allowHTTP:true}).url,'http://127.0.0.1:8000/');
});

test('same-origin sibling computer APIs cannot use a control session',()=>{
 assert.equal(typeof targets.allowsControlURL,'function');
 assert.equal(targets.allowsControlURL(a,a+'api/bootstrap'),true);
 assert.equal(targets.allowsControlURL(a,a.replace('https:','wss:')+'events'),true);
 for(const url of [b,b+'api/bootstrap','https://hub.example/api/bootstrap','https://other.example/assets/x.js',a+'%2f..%2fapi/bootstrap',a+'%252e%252e/api/bootstrap'])assert.equal(targets.allowsControlURL(a,url,{resource:true}),false,url);
 assert.equal(targets.allowsControlURL(a,'https://hub.example/assets/main.js'),false);
 assert.equal(targets.allowsControlURL(a,'https://hub.example/assets/main.js',{resource:true}),true);
 assert.equal(targets.allowsControlURL('https://hub.example/',b,{resource:true}),false);
});
