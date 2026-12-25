import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,mkdir,writeFile as writeNativeFile,readFile,cp,rm,realpath,chmod,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as delta from '../updates/delta.mjs';
const runtime=await import('../updates/runtime.mjs').catch(()=>({}));
const writeFile=(path,data,options={})=>writeNativeFile(path,data,{mode:0o600,...options});
const compatibility={electron:'45.0.0',nodeMajor:24,dependencies:'a'.repeat(64),bootstrap:'b'.repeat(64),nativeDependencies:'c'.repeat(64)};
async function fixture(t){
 const directory=await realpath(await mkdtemp(join(tmpdir(),'cloustra-runtime-')));t.after(()=>rm(directory,{recursive:true,force:true}));
 const root=join(directory,'host'),resourcesPath=join(directory,'Cloustra.app/Contents/Resources'),base=join(directory,'base'),target=join(directory,'target');
 for(const path of [root,resourcesPath,base,target])await mkdir(path,{recursive:true,mode:0o700});
 const keys=generateKeyPairSync('ed25519'),publicKey=keys.publicKey.export({type:'spki',format:'pem'});
 for(const path of [resourcesPath,base,target]){await writeFile(join(path,'cloustra-update-public.pem'),publicKey);await writeFile(join(path,'cloustra-host.json'),JSON.stringify({root,node:process.execPath}));await writeFile(join(path,'main.mjs'),'export const version="A";');}
 await writeFile(join(target,'main.mjs'),'export const version="B";');
 const proof=await delta.createDelta({baseRoots:{shell:base},targetRoots:{shell:target},privateKey:keys.privateKey,metadata:{channel:'development',version:'0.3.28',buildId:'development-B',compatibility}});
 return {root,resourcesPath,base,target,proof,publicKey,compatibility,keys};
}
async function slot(f){assert.equal(typeof runtime.runtimePath,'function');const path=runtime.runtimePath(f.root);await mkdir(join(f.root,'.local'),{mode:0o700});await mkdir(join(f.root,'.local/desktop-runtime'),{mode:0o700});await mkdir(path,{mode:0o700});await cp(f.target,join(path,'resources'),{recursive:true});await writeFile(join(path,'proof.cloustra-update'),f.proof,{mode:0o600});return path;}
test('verifies a signed complete target without retaining its old baseline',async t=>{
 const f=await fixture(t);assert.equal(typeof delta.verifyDeltaTarget,'function');
 const result=await delta.verifyDeltaTarget({buffer:f.proof,publicKey:f.publicKey,targetRoots:{shell:f.target}});assert.equal(result.metadata.buildId,'development-B');
 await writeFile(join(f.target,'main.mjs'),'tampered');await assert.rejects(delta.verifyDeltaTarget({buffer:f.proof,publicKey:f.publicKey,targetRoots:{shell:f.target}}),/inventory|target/i);
});
test('falls back only when no external slot exists and initializes an exact bundled mirror',async t=>{
 const f=await fixture(t);assert.equal(typeof runtime.resolveRuntime,'function');
 const initial=await runtime.resolveRuntime(f);assert.equal(initial.resources,f.resourcesPath);assert.equal(initial.bundled,true);
 await runtime.initializeRuntime(f);const mirrored=await runtime.resolveRuntime(f);assert.equal(mirrored.resources,join(runtime.runtimePath(f.root),'resources'));assert.equal(mirrored.bundled,true);
 assert.equal(await readFile(join(mirrored.resources,'main.mjs'),'utf8'),'export const version="A";');
 await writeFile(join(mirrored.resources,'main.mjs'),'unsigned update');await assert.rejects(runtime.resolveRuntime(f),/bundled|inventory|mirror/i);
});
test('loads a signed compatible module and binds its actual version independently from the App',async t=>{
 const f=await fixture(t),path=await slot(f);const loaded=await runtime.resolveRuntime(f);assert.equal(loaded.resources,join(path,'resources'));assert.equal(loaded.metadata.version,'0.3.28');assert.equal(loaded.bundled,false);
 await assert.rejects(runtime.resolveRuntime({...f,compatibility:{...compatibility,electron:'46.0.0'}}),/compatib|runtime|engine/i);
 await assert.rejects(runtime.resolveRuntime({...f,publicKey:generateKeyPairSync('ed25519').publicKey}),/signature/i);
});
test('rejects extra or changed module files, permissive proofs and symlink resources before code loading',async t=>{
 const f=await fixture(t),path=await slot(f);await writeFile(join(path,'resources/extra.mjs'),'unsigned');await assert.rejects(runtime.resolveRuntime(f),/inventory|target/i);await rm(join(path,'resources/extra.mjs'));
 await chmod(join(path,'proof.cloustra-update'),0o644);await assert.rejects(runtime.resolveRuntime(f),/private|permission/i);await chmod(join(path,'proof.cloustra-update'),0o600);
 await rm(join(path,'resources'),{recursive:true});await symlink(f.target,join(path,'resources'));await assert.rejects(runtime.resolveRuntime(f),/symlink|ordinary|directory/i);
});
test('an existing broken slot fails closed instead of silently returning the bundled application',async t=>{
 const f=await fixture(t),path=await slot(f);await rm(join(path,'proof.cloustra-update'));await assert.rejects(runtime.resolveRuntime(f),/proof|runtime|missing/i);
});
test('rejects hardlinked module files even when signed bytes still match',async t=>{
 const f=await fixture(t),path=await slot(f);const {link}=await import('node:fs/promises');await link(join(path,'resources/main.mjs'),join(f.root,'shared-main.mjs'));
 await assert.rejects(runtime.resolveRuntime(f),/hard.link|ordinary|ownership|permission/i);
});
