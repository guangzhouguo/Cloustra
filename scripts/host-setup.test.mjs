import {realpathSync} from 'node:fs';
import {afterEach,describe,it,expect} from 'vitest';
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareHost} from './host-setup.mjs';
import {macCodexTransport,sharedBridgeDirectory} from './codex-connection-paths.mjs';
import {discoverCodex} from './codex-discovery.mjs';
const dirs=[];afterEach(async()=>{for(const dir of dirs.splice(0))await rm(dir,{recursive:true,force:true});});
async function fixture(){const home=await mkdtemp(join(tmpdir(),'butler-host-'));dirs.push(home);const dataDir=join(home,'data');await mkdir(dataDir,{mode:0o700});return {home,dataDir,root:resolve('.'),env:{},platform:'darwin',machineId:'one',discover:()=>({executable:null,desktop:null,bundle:null})};}
async function json(path,value){await writeFile(path,JSON.stringify(value),{mode:0o600});}
describe('new host preparation',()=>{
 it('quarantines foreign Codex state while retaining newly enrolled cloud and conversations',async()=>{
  const f=await fixture();await json(join(f.dataDir,'codex-bridge.json'),{codexHome:'/old/user/.codex'});await json(join(f.dataDir,'codex-activation-progress.json'),{phase:'verified'});
  await json(join(f.dataDir,'cloud-inbox.json'),{secret:'keep'});await writeFile(join(f.dataDir,'state.sqlite'),'conversation');
  const result=await prepareHost(f);expect(result.archived).toBe(2);expect(await readFile(join(f.dataDir,'cloud-inbox.json'),'utf8')).toContain('keep');expect(await readFile(join(f.dataDir,'state.sqlite'),'utf8')).toBe('conversation');
  expect((await readdir(f.dataDir))).not.toContain('codex-bridge.json');
  expect((await prepareHost(f)).archived).toBe(2);
 });
 it('detects a different machine even with the same user path, and never reuses its cloud identity',async()=>{
  const f=await fixture();await prepareHost(f);await json(join(f.dataDir,'computer-enrollment.json'),{id:'old'});await json(join(f.dataDir,'codex-bridge.json'),{codexHome:join(f.home,'.codex')});
  expect((await prepareHost({...f,machineId:'two'})).archived).toBe(2);
  expect(await readdir(f.dataDir)).not.toContain('computer-enrollment.json');
 });
 it('leaves same-host connection records untouched',async()=>{
  const f=await fixture();await prepareHost(f);await json(join(f.dataDir,'codex-bridge.json'),{codexHome:join(f.home,'.codex')});
  expect((await prepareHost(f)).archived).toBe(0);expect(await readdir(f.dataDir)).toContain('codex-bridge.json');
 });
 it('does not follow symlinked records',async()=>{
  const f=await fixture();const target=join(f.home,'target');await json(target,{codexHome:'/old'});await symlink(target,join(f.dataDir,'codex-bridge.json'));
  await expect(prepareHost(f)).rejects.toThrow();expect(await readFile(target,'utf8')).toContain('/old');
 });
 it('discovers executable CLI on PATH but rejects copied relay launchers',async()=>{
  const f=await fixture();const bin=join(f.home,'bin');await mkdir(bin);await writeFile(join(bin,'codex'),'#!/bin/sh\nexit 0',{mode:0o700});
  expect(discoverCodex({home:f.home,env:{PATH:bin},desktops:[]}).executable).toBe(realpathSync(join(bin,'codex')));
  await writeFile(join(bin,'codex'),'#!/bin/sh\nnode codex-desktop-relay.mjs');
  expect(discoverCodex({home:f.home,env:{PATH:bin},desktops:[]}).executable).toBeNull();
 });
});

it.each(['development','stable'])('never installs or refreshes a relay on %s even when explicitly configured',async channel=>{
 const f=await fixture(),shared=sharedBridgeDirectory(f.home);
 let calls=0;
 const options={...f,env:{MAC_BUTLER_RELEASE_CHANNEL:channel,MAC_BUTLER_CODEX_TRANSPORT:'sidecar'},
  discover:()=>({executable:'/real/codex',desktop:'/real/app'}),currentLauncher:()=>{calls++;},install:()=>{calls++;}};
 expect(await prepareHost(options)).toMatchObject({macTransport:'daemon',automatic:{state:'manual'}});
 await mkdir(join(shared,'codex-launch'),{recursive:true});
 await json(join(shared,'codex-connection.json'),{version:1,mode:'desktop-relay'});
 await writeFile(join(shared,'codex-launch/codex'),'backup',{mode:0o700});
 expect(await prepareHost(options)).toMatchObject({macTransport:'daemon',automatic:{state:'manual'}});
 expect(calls).toBe(0);
 expect(await readFile(join(shared,'codex-launch/codex'),'utf8')).toBe('backup');
});
it('stays on daemon with a live or unreadable relay record',async()=>{
 const f=await fixture(),dir=sharedBridgeDirectory(f.home);
 await mkdir(dir,{recursive:true,mode:0o700});
 const env={MAC_BUTLER_RELEASE_CHANNEL:'development'};
 expect(macCodexTransport(env,dir)).toBe('daemon');
 expect((await prepareHost({...f,env})).macTransport).toBe('daemon');
 const record={version:5,desktop:{pid:20},server:{pid:21},relay:{pid:22}};
 await json(join(dir,'codex-bridge.json'),record);
 expect(macCodexTransport(env,dir,()=>true)).toBe('daemon');
 expect(macCodexTransport(env,dir,pid=>pid!==21)).toBe('daemon');
 expect(macCodexTransport({...env,MAC_BUTLER_CODEX_TRANSPORT:'sidecar'},dir,()=>false)).toBe('daemon');
 expect(macCodexTransport({MAC_BUTLER_RELEASE_CHANNEL:'stable'},dir)).toBe('daemon');
 expect(macCodexTransport({})).toBe('daemon');
 expect(()=>macCodexTransport({...env,MAC_BUTLER_CODEX_TRANSPORT:'invalid'},dir)).toThrow();
 const state=await prepareHost({...f,env,
  discover:()=>({desktop:'/desktop',executable:'/codex'}),install:()=>{throw Error('must not install');},
  currentLauncher:()=>{throw Error('must not refresh');}});
 expect(state.automatic.state).toBe('manual');
 expect(JSON.parse(await readFile(join(dir,'codex-bridge.json'),'utf8'))).toEqual(record);
 await writeFile(join(dir,'codex-bridge.json'),'{broken');
 expect(macCodexTransport(env,dir)).toBe('daemon');
 const stable=await prepareHost({...f,env:{MAC_BUTLER_RELEASE_CHANNEL:'stable'},discover:()=>({desktop:'/desktop',executable:'/codex'}),install:()=>{throw Error('no auto install');}});
 expect(stable).toMatchObject({macTransport:'daemon',automatic:{state:'manual'}});
});

it('keeps the bundled Mac document runtime off startup and repeated host checks',async()=>{
 if(process.platform==='win32')return;
 const f=await fixture(),bin=join(f.home,'runtime/python/bin'),marker=join(f.home,'probed');
 await mkdir(bin,{recursive:true});
 await writeFile(join(bin,'python'),'#!/bin/sh\necho check >> "$PROBE_FILE"\nexit 1\n',{mode:0o700});
 await mkdir(join(f.home,'.local'));
 await symlink('../runtime/python',join(f.home,'.local/pdf-editor-venv'));
 const env={MAC_BUTLER_RELEASE_CHANNEL:'development',MAC_BUTLER_ROOT:f.home,
  UW_PDF_PYTHON:join(f.home,'.local/pdf-editor-venv/bin/python'),PROBE_FILE:marker};
 const options={...f,env};
 for(let i=0;i<3;i++)await prepareHost(options);
 expect(await readdir(f.home)).not.toContain('probed');
 const checked=await prepareHost({...options,checkDocuments:true});
 expect(checked.dependencies).toMatchObject({documents:false,layeredImages:false});
 await prepareHost(options);
 expect((await readFile(marker,'utf8')).trim().split('\n')).toHaveLength(2);
});

it.each(['darwin','linux','win32'])('defers both probes on %s until an explicit recheck',async platform=>{
 const f=await fixture(),marker=join(f.home,'probed');
 // Node can run as a portable stand-in executable on Windows too.
 const preload=join(f.home,'marker.cjs');
 await writeFile(preload,"require('node:fs').appendFileSync(process.env.PROBE_FILE,'check\\n');process.exit(0);");
 const options={...f,platform,env:{UW_PDF_PYTHON:process.execPath,PROBE_FILE:marker,NODE_OPTIONS:'--require="'+preload+'"'}};
 for(let i=0;i<3;i++)expect((await prepareHost(options)).dependencies).toMatchObject({deferred:true});
 expect(await readdir(f.home)).not.toContain('probed');
 expect((await prepareHost({...options,checkDocuments:true})).dependencies).toEqual({documents:true,layeredImages:true});
 await prepareHost(options);
 expect((await readFile(marker,'utf8')).trim().split('\n')).toHaveLength(2);
});

it('does not replace unchanged identity or setup files on idle checks but persists changed discovery',async()=>{
 const f=await fixture();
 await prepareHost(f);
 const files=['host-identity.json','host-setup.json'].map(name=>join(f.dataDir,name));
 const snapshot=()=>Promise.all(files.map(async path=>(await stat(path,{bigint:true})).ino));
 const before=await snapshot();
 await prepareHost(f);
 expect(await snapshot()).toEqual(before);
 await prepareHost({...f,discover:()=>({executable:'/updated',desktop:null,bundle:null})});
 expect(JSON.parse(await readFile(files[1],'utf8')).installation.executable).toBe('/updated');
});
