import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {watchCredentials} from '../network/credentials.mjs';
test('same-value renewal preserves streams; changed or revoked credentials reconnect once',async()=>{
 const cookies=new EventEmitter(),cookie={name:'__Host-butler-public',domain:'host.test',path:'/',httpOnly:true,secure:true,value:'credential-a'};
 let jar=[cookie],changes=0;cookies.get=async()=>jar;
 const stop=await watchCredentials(cookies,'https://host.test/',()=>changes++);
 try{
  for(let i=0;i<5;i++){cookies.emit('changed',null,cookie,'overwrite',true);cookies.emit('changed',null,{...cookie,expirationDate:Date.now()+i},'inserted-no-value-change-overwrite',false);}
  await sleep(100);assert.equal(changes,0);
  jar=[{...cookie,value:'credential-b'}];cookies.emit('changed',null,cookie,'overwrite',true);cookies.emit('changed',null,jar[0],'explicit',false);
  await sleep(100);assert.equal(changes,1);
  jar=[];cookies.emit('changed',null,cookie,'explicit',true);await sleep(100);assert.equal(changes,2);
 }finally{stop();}assert.equal(cookies.listenerCount('changed'),0);
});
