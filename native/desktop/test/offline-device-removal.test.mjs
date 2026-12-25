import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DeviceCatalog,createOfflineRemoval} from '../devices.mjs';

function setup(){
 const origin='https://account.example',accountId=randomUUID(),make=online=>{
  const id=randomUUID();return {id,url:origin+'/computers/'+id+'/',name:'Same Mac',online};
 };
 const current=make(true),old=make(false),brain=make(false),local=make(true);
 const account={id:accountId,brainId:brain.id,activation:'active'};
 const data={account,hosts:[current,old,brain,local],session:{id:randomUUID(),expiresAt:Date.now()+30000}};
 const posts=[],catalog=new DeviceCatalog({profile:'/unused'}),localSetup={configured:true,hostId:local.id,url:local.url};
 const sync=()=>catalog.useAccount({...data,origin},localSetup);
 sync();catalog.select(current.url);
 const accounts={data,origin,status:'online',generation:1,
  request:async path=>{assert.equal(path,'hosts');return {value:{hosts:data.hosts,brainId:account.brainId}};},
  mutate:async(path,body)=>{posts.push([path,body]);data.hosts=data.hosts.filter(h=>h.id!==body.hostId);return {removed:true};}};
 const panel={open:true};
 const remove=createOfflineRemoval({accounts,catalog,isOpen:()=>panel.open,localSetup:()=>localSetup,refresh:async()=>{sync();return true;}});
 const request=h=>({id:h.url,hostId:h.id,accountId});
 return {accounts,catalog,remove,old,brain,current,local,request,posts,panel,localSetup};
}
test('removes only the confirmed offline registration among identical names',async()=>{
 const {remove,request,old,posts,catalog,current}=setup();
 assert.deepEqual(await remove(request(old)),{ok:true});
 assert.deepEqual(posts,[['hosts/remove',{hostId:old.id}]]);
 assert.equal(catalog.get(old.url),undefined);
 assert.equal(catalog.get(current.url).status,'online');
 assert.equal(catalog.selectedId,current.url);
});
test('stale, local, selected, default, active and spoofed device requests never submit',async()=>{
 for(const change of [
  f=>({...f.request(f.old),hostId:[f.old.id]}),f=>f.request(f.brain),f=>f.request(f.current),f=>f.request(f.local),f=>null,
  f=>({...f.request(f.old),accountId:randomUUID()}),f=>({...f.request(f.old),hostId:f.current.id}),
  f=>{f.catalog.select(f.old.url);},f=>{f.accounts.selectedId=f.old.url;},f=>{f.panel.open=false;},f=>{f.accounts.status='offline';},
  f=>{f.localSetup.hostId=f.old.id;},f=>{f.old.online=true;},f=>{delete f.old.online;},
  f=>{f.accounts.data.account.brainId=f.old.id;},f=>{f.accounts.data.account.activation='pending';},
  f=>{f.accounts.request=async()=>{throw Error('offline');};},
  f=>{const read=f.accounts.request;f.accounts.request=async()=>{f.accounts.generation++;return read('hosts');};},
  f=>{f.accounts.request=async()=>({value:{hosts:[f.old],brainId:f.old.id}});},
 ]){
  const f=setup(),ask=change(f);
  assert.equal((await f.remove(ask===undefined?f.request(f.old):ask)).ok,false,String(change));
  assert.deepEqual(f.posts,[]);
 }
});
test('double-click and an uncertain write do not replay the unlink request',async()=>{
 const f=setup();let finish;
 f.accounts.mutate=async(...args)=>{f.posts.push(args);throw Error('timeout');};
 const read=f.accounts.request;f.accounts.request=()=>new Promise(resolve=>{finish=()=>resolve(read('hosts'));});
 const first=f.remove(f.request(f.old));assert.equal((await f.remove(f.request(f.old))).ok,false);
 finish();assert.deepEqual(await first,{ok:false,reason:'unknown'});assert.equal(f.posts.length,1);
});
