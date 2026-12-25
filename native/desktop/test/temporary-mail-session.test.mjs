import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {temporaryMailSession} from '../temporary-mail-session.mjs';

function fixture(){
 const logged=[],saved=[],proxy={},pending=new Set(),state={online:true};
 const credentials=async()=>{};
 const cookies=Object.assign(new EventEmitter(),{
  get:async()=>[{domain:'.google.com'},{domain:'other.test'},{domain:'mail.qq.com'}],
  set:async opts=>{saved.push(opts.url);},
 });
 const temp=Object.assign(new EventEmitter(),{
  cookies,isPersistent:()=>false,
  webRequest:{
   onBeforeRequest(fn){state.before=fn;},onCompleted(fn){state.finished=fn;},onErrorOccurred(fn){state.error=fn;},
  },
  async closeAllConnections(){logged.push('disconnect');},
  async clearStorageData(){logged.push('clear');},
 });
 const sync={
  ready:false,async prepare(){this.ready=true;},reconnect(){this.ready=false;},async close(){logged.push('closed');},
 };
 const profile=temporaryMailSession({
  session:{fromPartition(name,options){
   assert.match(name,/^cloustra-mail-[a-f0-9-]{36}$/);
   assert.deepEqual(options,{cache:false});logged.push('create');return temp;
  }},
  proxy,installProxy:async(browser,route)=>{assert.equal(browser,temp);assert.equal(route,proxy);logged.push('proxy');return ()=>logged.push('unregister');},
  startSync:({cookies,connection})=>{assert.equal(connection,credentials);state.replica=cookies;logged.push('sync');return sync;},
  configure:browser=>assert.equal(browser,temp),capture:()=>{},connection:credentials,
  record:()=>{},pending,available:()=>state.online,
 });
 const canceled=()=>{let result;state.before({id:10,resourceType:'xhr'},value=>{result=value.cancel;});return result;};
 return {logged,saved,pending,state,temp,profile,canceled};
}
test('connected mail opens only on demand in a transient partition using the host proxy',async()=>{
 const {profile,logged,temp,canceled,state,pending}=fixture();
 assert.deepEqual(logged,[]);assert.equal(profile.session,undefined);
 await Promise.all([profile.prepare(),profile.prepare()]);
 assert.deepEqual(logged,['create','proxy','sync']);
 assert.equal(profile.session,temp);assert.ok(profile.ready);
 assert.equal(canceled(),false);assert.equal(pending.size,1);state.finished({id:10});assert.equal(pending.size,0);
 state.online=false;assert.equal(canceled(),true);
 state.online=true;profile.reconnect();assert.equal(canceled(),true);
 await profile.prepare();assert.equal(canceled(),false);state.error({id:10});assert.equal(pending.size,0);
 await profile.close();assert.equal(canceled(),true);assert.equal(temp.listenerCount('will-download'),0);
 await assert.rejects(()=>profile.prepare());
 assert.deepEqual(logged.slice(-4),['unregister','closed','disconnect','clear']);
});
test('mail never installs or forwards cookies for unrelated websites', async()=>{
 const {profile,state,temp,saved}=fixture();await profile.prepare();
 const {replica}=state;
 assert.deepEqual(await replica.get({}),[{domain:'.google.com'},{domain:'mail.qq.com'}]);
 for(const url of ['https://mail.qq.com','https://accounts.google.com','https://notgoogle.com','https://qq.com.unrelated.test'])await replica.set({url});
 assert.deepEqual(saved,['https://mail.qq.com','https://accounts.google.com']);
 const sent=[],cb=(_,c)=>sent.push(c.domain);
 replica.on('changed',cb);
 for(const domain of ['.qq.com','mail.google.com','other.test','google.com.example.org'])temp.cookies.emit('changed',{}, {domain});
 assert.deepEqual(sent,['.qq.com','mail.google.com']);
 replica.removeListener('changed',cb);assert.equal(temp.cookies.listenerCount('changed'),0);
 await profile.close();
});
test('a persistent session is refused and never cleared',async()=>{
 const {profile,logged,temp}=fixture();
 temp.isPersistent=()=>true;
 await assert.rejects(()=>profile.prepare());
 await profile.close();assert.deepEqual(logged,['create']);
});
