import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DeviceCatalog} from '../devices.mjs';
import {createPageReceiver,receiverHostId} from '../page-handoff/receiver.mjs';

const hostId=randomUUID(),epoch=randomUUID(),localId=randomUUID();
const command={hostId,epoch},failure={message:'目标设备暂时无法连接网页所属主机，原网页已保留。'};
const origin='https://test.example',host=id=>({id,url:origin+'/computers/'+id+'/',name:'guo',online:true});

function fixture(refresh){
 const events=[],account={id:randomUUID()};
 const accounts={generation:1,data:{account,hosts:[host(localId),host(hostId)],session:{expiresAt:Date.now()+60000}}};
 const catalog=new DeviceCatalog({profile:'.'});
 catalog.useAccount({...accounts.data,origin},{configured:true,hostId:localId,url:host(localId).url});
 const local={mode:'local',pageChannel:{ready:true,epoch:randomUUID()}};
 const source={mode:'connected',target:catalog.get(host(hostId).url).target,pageChannel:{
  async ensureConnected(value){events.push(['connect',value]);this.ready=true;this.epoch=value;}
 }};
 const scopes=catalog.snapshot().devices.map(device=>({
  local:device.local,deviceId:device.id,hostId:receiverHostId(accounts,catalog,device),valid:()=>true,
  resolve:async()=>{events.push(['resolve',device.id]);return device.local?local:source;}
 }));
 const options={accounts,local,acceptsPage:ctx=>!ctx.outdated,scopes:()=>scopes,
  refresh:async()=>{events.push('refresh');await refresh?.();}};
 return {events,accounts,catalog,source,local,scopes,connect:createPageReceiver(options)};
}

test('only live account directory entries supply a host ID, even on the local host',()=>{
 const {accounts,catalog}=fixture(),local=catalog.get('local'),remote=catalog.get(host(hostId).url);
 assert.equal(receiverHostId(accounts,catalog,local),localId);
 assert.equal(receiverHostId(accounts,catalog,remote),hostId);
 assert.equal(receiverHostId(accounts,catalog,{...remote,target:{...remote.target,accountId:randomUUID()}}),undefined);
 accounts.data.hosts.pop();
 assert.equal(receiverHostId(accounts,catalog,remote),undefined);
 accounts.data.session.expiresAt=Date.now()-1;
 assert.equal(receiverHostId(accounts,catalog,local),undefined);
});

test('a host reconnects only the requested directory scope and coalesces concurrent requests',async()=>{
 const f=fixture();
 assert.deepEqual(await Promise.all([f.connect(command),f.connect(command)]),[{connected:true},{connected:true}]);
 assert.deepEqual(f.events,[['resolve',host(hostId).url],['connect',epoch]]);
});

test('a missing device triggers one directory refresh and must be found before resolution',async()=>{
 let restore;
 const f=fixture(()=>restore?.()),scope=f.scopes.pop();
 await assert.rejects(f.connect(command),failure);
 assert.deepEqual(f.events,['refresh']);
 restore=()=>f.scopes.push(scope);
 assert.deepEqual(await f.connect(command),{connected:true});
 assert.deepEqual(f.events.slice(1),['refresh',['resolve',host(hostId).url],['connect',epoch]]);
});

test('rejects injected addresses, credentials, local or ambiguous IDs and expired grants',async()=>{
 const f=fixture();
 for(const invalid of [null,{hostId:origin,epoch},{hostId,epoch:''},{...command,url:origin},{...command,token:'x'},{hostId:localId,epoch}])
  await assert.rejects(f.connect(invalid),failure);
 f.scopes.push({...f.scopes[1]});
 await assert.rejects(f.connect(command),failure);
 f.scopes.pop();
 f.accounts.data.session.expiresAt=0;
 await assert.rejects(f.connect(command),failure);
 assert.deepEqual(f.events,[]);
});

test('logout or account replacement during resolution cannot connect the old page channel',async()=>{
 const f=fixture();
 f.scopes[1].resolve=async()=>{f.accounts.generation++;return f.source;};
 await assert.rejects(f.connect(command),failure);
 assert.deepEqual(f.events,[]);
});

test('a mismatched source context cannot be asked to reconnect, even under the same login',async()=>{
 const f=fixture();
 f.source.target={...f.source.target,id:host(randomUUID()).url};
 await assert.rejects(f.connect(command),failure);
 assert.deepEqual(f.events,[['resolve',host(hostId).url]]);
});

test('recheck both contexts, membership and registry identity before reporting success',async()=>{
 for(const change of [f=>f.local.pageChannel.ready=false,f=>f.source.outdated=true,f=>f.accounts.data=null,
  f=>f.scopes[1].valid=()=>false,f=>f.scopes[0].valid=()=>false,f=>f.source.pageChannel.epoch=randomUUID(),
  f=>f.local.pageChannel.epoch=randomUUID()]){
  const f=fixture();
  f.source.pageChannel.ensureConnected=async()=>{Object.assign(f.source.pageChannel,{ready:true,epoch});change(f);};
  await assert.rejects(f.connect(command),failure);
 }
});
