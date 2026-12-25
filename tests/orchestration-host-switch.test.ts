import {it,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
it('checkpoint, interrupted upgrade and rollback preserve new records and reject byte drift',()=>{
 const script=String.raw`
 import assert from 'node:assert/strict';import{mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,unlinkSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{DatabaseSync}from'node:sqlite';
 import{initManagedHost,stageManagedRelease,switchManagedRelease,recoverManagedSwitches,checkpointManagedHost,dependencyFingerprint}from'./scripts/orchestration-host.mjs';
 const root=realpathSync(mkdtempSync(join(tmpdir(),'host-switch-')));try{
 const src=join(root,'source'),control=join(root,'control');for(const p of ['dist/client','dist/server','dist/server/shared','scripts','node_modules'])mkdirSync(join(src,p),{recursive:true});
 for(const p of ['dist/client/release-info.json','dist/server/release-info.json'])writeFileSync(join(src,p),JSON.stringify({channel:'development',buildId:'unit-test'}));
 writeFileSync(join(src,'scripts/release-lib.mjs'),"// MAC_BUTLER_MANAGED_HOST==='1'");writeFileSync(join(src,'scripts/orchestration-host-compat.json'),JSON.stringify({version:1,hostFamily:'mac-butler-managed-v1',economicsVersion:1,supported:{orchestration:[17],catalog:[1],product:[0]}}));
 for(const p of ['package.json','package-lock.json'])writeFileSync(join(src,p),'{}');writeFileSync(join(src,'node_modules/dependency'),'frozen');writeFileSync(join(root,'codex'),'unit binary');
 writeFileSync(join(src,'dist/server/shared/economics-comparison.js'),'export const policy=1;');
 await initManagedHost({control,root:src,port:50001,codexBin:join(root,'codex'),credentialFile:join(root,'credential-reference')});
 mkdirSync(join(src,'scripts/__pycache__'));writeFileSync(join(src,'scripts/__pycache__/test.pyc'),'mutable build cache');writeFileSync(join(src,'dist/server/shared/economics-comparison.js'),'export const policy=2;');stageManagedRelease(control,src,'next');const file=join(control,'data/user-data.sqlite');const db=new DatabaseSync(file);db.exec('CREATE TABLE records(value TEXT);INSERT INTO records VALUES (\'before\')');db.close();
 const initialPath=join(control,'releases/initial/manifest.json'),initialBytes=readFileSync(initialPath),legacy=JSON.parse(initialBytes);delete legacy.dependencies.algorithm;legacy.dependencies.digest=dependencyFingerprint(legacy.dependencies.root,{legacy:true});writeFileSync(initialPath,JSON.stringify(legacy));assert.throws(()=>switchManagedRelease(control,'initial','rollback'),{code:'HOST_DEPENDENCY_MANIFEST_UPGRADE_REQUIRED'});
 assert.throws(()=>switchManagedRelease(control,'next','upgrade',{afterState:()=>{throw Error('injected acknowledgement loss')}}),/acknowledgement/);
 assert.equal(JSON.parse(readFileSync(join(control,'state.json'),'utf8')).current,'next');assert.throws(()=>switchManagedRelease(control,'initial','rollback'),{code:'HOST_SWITCH_RECOVERY_REQUIRED'});
 assert.equal(recoverManagedSwitches(control)[0].state,'committed');writeFileSync(initialPath,initialBytes);assert.equal(recoverManagedSwitches(control).length,0);
 const after=new DatabaseSync(file);after.exec("INSERT INTO records VALUES('after upgrade')");after.close();const beforeBytes=readFileSync(file);const switched=switchManagedRelease(control,'initial','rollback');assert.equal(switched.preserveData,true);assert.deepEqual(readFileSync(file),beforeBytes);
 const check=new DatabaseSync(file,{readOnly:true});assert.equal(check.prepare('SELECT count(*) n FROM records').get().n,2);check.close();
 const cp=checkpointManagedHost(control),copy=new DatabaseSync(join(control,'checkpoints',cp.id,'data/user-data.sqlite'),{readOnly:true});assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(copy.prepare('SELECT count(*) n FROM records').get().n,2);copy.close();
 writeFileSync(join(src,'dist/server/shared/other-runtime.js'),'export const changed=true;');stageManagedRelease(control,src,'foreign-runtime');assert.throws(()=>switchManagedRelease(control,'foreign-runtime','upgrade'),{code:'HOST_RUNTIME_INCOMPATIBLE'});
 const aliases=join(root,'aliases');mkdirSync(aliases);writeFileSync(join(aliases,'a'),'a');writeFileSync(join(aliases,'b'),'b');symlinkSync(join(aliases,'a'),join(aliases,'z'));const original=dependencyFingerprint(aliases);unlinkSync(join(aliases,'z'));symlinkSync(join(aliases,'b'),join(aliases,'z'));assert.notEqual(dependencyFingerprint(aliases),original);
 const compatPath=join(src,'scripts/orchestration-host-compat.json');const compat=JSON.parse(readFileSync(compatPath,'utf8'));compat.contractPlanningVersion=1;writeFileSync(compatPath,JSON.stringify(compat));
 // Restore the runtime fingerprint before staging the feature-compatible release.
 unlinkSync(join(src,'dist/server/shared/other-runtime.js'));stageManagedRelease(control,src,'planning');switchManagedRelease(control,'planning','upgrade');
 const product=new DatabaseSync(join(control,'data/product.sqlite'));product.exec('CREATE TABLE previews(id TEXT,value TEXT);CREATE TABLE jobs(id TEXT);CREATE TABLE requests(state TEXT)');product.prepare('INSERT INTO previews VALUES(?,?)').run('p',JSON.stringify({economics:{version:1,planningMode:'contract-v1'}}));product.close();
 const pointer=readFileSync(join(control,'state.json'));assert.throws(()=>switchManagedRelease(control,'initial','rollback'),{code:'HOST_CONTRACT_PLANNING_UNSUPPORTED'});assert.deepEqual(readFileSync(join(control,'state.json')),pointer);
 compat.workflowMemoryVersion=1;writeFileSync(compatPath,JSON.stringify(compat));stageManagedRelease(control,src,'workflow');switchManagedRelease(control,'workflow','upgrade');
 const memoryDb=new DatabaseSync(join(control,'data/product.sqlite'));memoryDb.prepare('INSERT INTO previews VALUES(?,?)').run('m',JSON.stringify({economics:{version:1,workflowMode:'reuse-v1'}}));memoryDb.close();assert.throws(()=>switchManagedRelease(control,'planning','rollback'),{code:'HOST_WORKFLOW_MEMORY_UNSUPPORTED'});
 writeFileSync(join(src,'node_modules/dependency'),'drift');assert.throws(()=>switchManagedRelease(control,'next','upgrade'),{code:'HOST_DEPENDENCIES_CHANGED'});assert.deepEqual(readFileSync(file),beforeBytes);
 }finally{rmSync(root,{recursive:true,force:true});}
 `;
 const r=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000});expect(r.status,r.stdout+r.stderr).toBe(0);
// The subprocess performs multiple durable release/checkpoint writes and has a
// 30-second deadline of its own; allow it to report that failure before Vitest.
},35000);
