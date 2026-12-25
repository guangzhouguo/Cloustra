import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspacePresentation} from '../workspace-presentation.mjs';

test('only the first local workbench in each desktop launch opens feature status',async t=>{
  const profile=await mkdtemp(join(tmpdir(),'workspace-startup-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const home={home:true,workspace:true},remote={workspace:true,gateway:true};
  for(let launch=0;launch<2;launch++){
    const ui=await workspacePresentation(profile);
    assert.equal(ui.read(remote).openFeatureStatus,undefined);
    assert.equal(ui.read(home).openFeatureStatus,true);
    ui.activate(home);
    ui.activate(remote);
    ui.activate(home);
    assert.equal(ui.read(home).openFeatureStatus,false);
    assert.equal(ui.read({...home}).openFeatureStatus,false);
    await ui.close();
  }
  const directed=await workspacePresentation(profile,{openFeatureStatus:false});
  assert.equal(directed.read(home).openFeatureStatus,false);
  await directed.close();
});

test('cold, warm and rapid switches carry desktop preferences and only a top-level section', async t=>{
  const profile=await mkdtemp(join(tmpdir(),'workspace-presentation-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const ui=await workspacePresentation(profile);
  const home={workspace:true}, messages=[];
  const peer={workspace:true,view:{webContents:{isDestroyed:()=>false,send:(_channel,data)=>messages.push(data)}}};
  ui.activate(home);
  await ui.update({design:'navigator',scenery:'forest',color:'dark',pins:['paint'],collapsed:true},true);
  ui.surface(home,'files');
  ui.activate(peer);
  assert.equal(messages.at(-1).surface,'files');
  ui.activate(home); // Switch back before the peer's renderer acknowledges.
  assert.equal(ui.read(home).surface,'files');
  ui.surface(home,'files');
  ui.surface(home,'office');
  ui.activate(peer);
  assert.equal(ui.read(peer).surface,'office');
  ui.surface(peer,'office');
  await ui.update({design:'classic',color:'light'},true);
  assert.equal(ui.read(peer).preferences.color,'dark');
  ui.surface(peer,'projects'); // A legacy renderer's manual dialog stays local.
  ui.surface(peer,'a-private-session-id');
  ui.activate(home);
  assert.equal(ui.read(home).surface,'office');
  await ui.update({color:'light',scenery:'unknown',draft:'private',project:'private',pins:['unknown']},false);
  await ui.close();
  const saved=JSON.parse(await readFile(join(profile,'workspace-appearance.json'),'utf8'));
  assert.deepEqual(saved,{design:'navigator',scenery:'forest',color:'light',pins:['paint'],collapsed:true});
  const restarted=await workspacePresentation(profile);
  assert.deepEqual(restarted.read({workspace:true}),{preferences:saved,surface:undefined});
  await restarted.update({design:'guo'},false);
  assert.equal(restarted.read(home).preferences.design,'guo');
});

test('interface language is a validated desktop preference across workspaces and restarts',async t=>{
  const profile=await mkdtemp(join(tmpdir(),'workspace-language-'));
  t.after(()=>rm(profile,{recursive:true,force:true}));
  const ui=await workspacePresentation(profile);
  assert.equal(ui.language,'zh-CN');
  await ui.update({language:'en',scenery:'square'});
  await ui.update({language:'zh-CN'},true);
  await ui.update({language:'unsupported',color:'dark'});
  assert.equal(ui.read({workspace:true}).preferences.language,'en');
  await ui.close();
  const restarted=await workspacePresentation(profile);
  assert.equal(restarted.language,'en');
  await restarted.update({language:'zh-CN'});
  assert.deepEqual(restarted.read({}).preferences,{language:'zh-CN',scenery:'square',color:'dark'});
  await restarted.close();
});
