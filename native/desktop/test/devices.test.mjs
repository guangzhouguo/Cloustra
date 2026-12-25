import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {privatePath,secureDirectory} from '../../../src/shared/private-files.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {DeviceCatalog,workspaceDeviceChoices}=await import('../devices.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const url=id=>'https://hub.example/computers/'+id+'/';
const setup={configured:true,name:'Same name',url:url(a),mobileUrl:'https://hub.example:8445/',origin:'https://hub.example',canManage:true};
const managed=id=>({id,name:'Same name',platform:'darwin',enrolled:true,revoked:false,online:true});
async function fixture(run){const profile=await mkdtemp(join(tmpdir(),'cloustra-devices-'));try{secureDirectory(profile);assert.equal(typeof DeviceCatalog,'function');await run(new DeviceCatalog({profile}),profile);}finally{await rm(profile,{recursive:true,force:true});}}

test('only generated names change with the menu language',()=>fixture(async catalog=>{
 const read=()=>workspaceDeviceChoices(catalog.snapshot(),[],undefined,undefined,'en')[0].label;
 assert.equal(read(),'Local · This computer');
 catalog.refresh({setup:{name:'本机'}});
 assert.equal(read(),'Local · 本机');
}));

test('the workspace menu lists local, brain, online computers and owned active phones together',()=>{
 const local={id:'local',local:true,name:'Ubuntu',hostId:a,target:{},available:true};
 const computer={id:'desktop',name:'Desktop',hostId:b,status:'online',target:{},available:true};
 const phone={id:'handset',owner:'alice',name:'Android',hostId:a,online:true,available:true};
 const devices=[local,computer,{...computer,id:'off',hostId:'offline',status:'offline'}];
 const phones=[phone,{...phone,id:'guest',owner:'other'},{...phone,id:'offline',online:false},{...phone,id:'paused',paused:true},{...phone,id:'lostHost',hostId:'offline'}];
 const rows=workspaceDeviceChoices({devices,brainId:'local'},phones,'alice');
 assert.deepEqual(rows.map(row=>[row.label,row.id??row.side]),[['本机 · Ubuntu','local'],['主机 · Ubuntu','local'],['连接设备 · Desktop','desktop'],['手机 · Android','handset']]);
 const menu=(online=true)=>workspaceDeviceChoices({devices:[{...local,online},computer],brainId:'local'},phones,'alice',d=>d.local?'设置':d.name,'en');
 assert.deepEqual(menu().map(r=>r.label),['Local · 设置','Host · 设置','Connected device · Desktop','Phone · Android']);
 assert.equal(menu(false)[1].label,'Reconnect to host · 设置');
 const remoteBrain=workspaceDeviceChoices({devices,brainId:'desktop'},phones,'alice');
 assert.deepEqual(remoteBrain.map(row=>row.label),['本机 · Ubuntu','主机 · Desktop','手机 · Android']);
 const disconnected=workspaceDeviceChoices({devices:[{...local,online:false},computer],brainId:'local'},phones,'alice');
 assert.deepEqual(disconnected.map(row=>row.label),['本机 · Ubuntu','重试连接主机 · Ubuntu','连接设备 · Desktop']);
 for(const status of ['offline','unknown','removed']){
  const available=status!=='removed';
  const rows=workspaceDeviceChoices({devices:[local,{...computer,status,available}],brainId:computer.id},[],'alice');
  assert.deepEqual(rows.filter(row=>row.side==='connected'),available?[{label:'重试连接主机 · Desktop',type:'workspace',side:'connected',id:computer.id}]:[]);
 }
});

test('verified local identity collapses its public alias without conflating same-name devices',()=>fixture(async c=>{
 c.add({url:url(a),name:'Public alias'});c.refresh({setup,computers:[managed(a),managed(b)]});
 assert.equal(c.snapshot().devices.length,2);assert.equal(c.snapshot().devices.find(d=>d.id==='local').identity,url(a));
 assert.equal(c.snapshot().devices.find(d=>d.id===url(b)).target.url,url(b));
 c.select(url(a));assert.equal(c.snapshot().selectedId,'local');
 c.setBrain('local','Mac mini');assert.equal(c.snapshot().brainId,'local');
}));

test('catalog discovery never accepts arbitrary paths or silently points a removed selection elsewhere',()=>fixture(async c=>{
 c.refresh({setup,computers:[managed(b),managed(b),managed('../secrets'),{...managed(a),enrolled:false}]});
 assert.equal(c.snapshot().devices.length,2);c.select(url(b));
 c.refresh({setup,computers:[{...managed(b),revoked:true}]});
 const state=c.snapshot();assert.equal(state.selectedId,url(b));assert.equal(state.devices.find(d=>d.id===url(b)).available,false);
 assert.throws(()=>c.select('unknown'));
}));

test('failed discovery preserves descriptors while a verified endpoint change preserves old snapshots',()=>fixture(async c=>{
 c.refresh({setup,computers:[managed(b)]});c.select(url(b));
 c.refresh({setup:undefined,computers:undefined});assert.equal(c.snapshot().selectedId,url(b));
 const old=c.snapshot().devices.find(d=>d.id==='local');
 c.refresh({setup:{...setup,mobileUrl:'https://hub.example:8446/'}});
 assert.equal(old.target.url,'https://hub.example:8445/');assert.equal(c.snapshot().devices.find(d=>d.id==='local').target.url,'https://hub.example:8446/');
}));

test('profile persists exact selected host and explicit brain without copying credentials or stale online state',()=>fixture(async(c,profile)=>{
 c.refresh({setup,computers:[{...managed(b),secret:'PRIVATE_CANARY',token:'PRIVATE_CANARY'}]});c.select(url(b));c.setBrain('local','Mac mini');await c.save();
 const raw=await readFile(join(profile,'devices.json'),'utf8');assert.doesNotMatch(raw,/PRIVATE_CANARY|"token"|"secret"/);
 assert.equal(privatePath(join(profile,'devices.json')),true);
 const restored=new DeviceCatalog({profile});await restored.load();
 assert.equal(restored.snapshot().selectedId,url(b));assert.equal(restored.snapshot().brainId,'local');assert.equal(restored.snapshot().brainLabel,'Mac mini');
 assert.notEqual(restored.snapshot().devices.find(d=>d.id===url(b)).status,'online');
}));

test('manual connection rejects credential URLs and keeps separate identities on the same hub',()=>fixture(async c=>{
 for(const value of ['https://u:p@hub.example/','https://hub.example/?token=x','https://hub.example/#secret','https://hub.example/computers/../','http://hub.example/'])assert.throws(()=>c.add({url:value}));
 c.add({url:url(a),name:'A'});c.add({url:url(b),name:'B'});c.select(url(b));c.setBrain(url(a),'Main host');
 assert.equal(c.snapshot().devices.length,3);assert.equal(c.snapshot().brainId,url(a));assert.equal(c.snapshot().selectedId,url(b));
 assert.throws(()=>c.setBrain('unknown','Brain'));
}));
