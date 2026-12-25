import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPackageWithOptions,statFile} from '../node_modules/@electron/asar/lib/asar.js';
const builder=await import('../../../scripts/desktop-runtime-lib.mjs').catch(()=>({}));
test('runtime built inside a hidden directory keeps the file helper executable outside ASAR',async t=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-runtime-pack-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const source=join(root,'.local/source'),archive=join(root,'app.asar');
 await mkdir(join(source,'generated'),{recursive:true});
 const bytes=Buffer.from('#!/bin/sh\nexit 0\n');
 await writeFile(join(source,'generated/space-file-io'),bytes,{mode:0o700});
 await createPackageWithOptions(source,archive,builder.desktopAsarOptions());
 assert.equal(statFile(archive,'generated/space-file-io').unpacked,true);
 assert.deepEqual(await readFile(archive+'.unpacked/generated/space-file-io'),bytes);
});
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'cloustra-runtime-descriptor-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'native/desktop/updates'),{recursive:true});
 for(const file of builder.fixedBootstrapFiles)await writeFile(join(root,'native/desktop',file),'// trusted bootstrap v1');
 await writeFile(join(root,'native/desktop/app.mjs'),'// functional code A');
 await writeFile(join(root,'native/desktop/package.json'),JSON.stringify({version:'0.3.27',devDependencies:{electron:'45.0.0'}}));
 for(const file of ['package-lock.json','native/desktop/package-lock.json'])await writeFile(join(root,file),JSON.stringify({name:'cloustra',version:'0.3.27',lockfileVersion:3,packages:{'':{name:'cloustra',version:'0.3.27',dependencies:{example:'1.0.0'}},'node_modules/example':{version:'1.0.0',integrity:'fixed'}}}));
 return root;}
test('normal version and functional code changes retain fixed-shell compatibility, bootstrap changes do not',async t=>{
 const root=await fixture(t);assert.equal(typeof builder.createBootstrapDescriptor,'function');const first=await builder.createBootstrapDescriptor({root,node:process.execPath});
 const file=join(root,'native/desktop/package-lock.json'),lock=JSON.parse(await readFile(file));lock.version='0.3.28';lock.packages[''].version='0.3.28';await writeFile(file,JSON.stringify(lock));await writeFile(join(root,'native/desktop/app.mjs'),'// functional code B');
 assert.deepEqual(await builder.createBootstrapDescriptor({root,node:process.execPath}),first);
 await writeFile(join(root,'native/desktop/bootstrap.mjs'),'// trusted bootstrap v2');assert.notEqual((await builder.createBootstrapDescriptor({root,node:process.execPath})).compatibility.bootstrap,first.compatibility.bootstrap);
});
test('native dependency changes require a full shell upgrade',async t=>{
 const root=await fixture(t);assert.equal(typeof builder.createBootstrapDescriptor,'function');const first=await builder.createBootstrapDescriptor({root,node:process.execPath});
 const file=join(root,'native/desktop/package-lock.json'),lock=JSON.parse(await readFile(file));lock.packages['node_modules/example'].version='2.0.0';await writeFile(file,JSON.stringify(lock));
 assert.notEqual((await builder.createBootstrapDescriptor({root,node:process.execPath})).compatibility.nativeDependencies,first.compatibility.nativeDependencies);
});
test('desktop archive and signed runtime use the same product release as the workbench',async t=>{
 const root=await fixture(t);
 const resources=join(root,'resources');
 await mkdir(resources);
 await writeFile(join(resources,'app.asar'),'fixture');
 await mkdir(join(root,'dist/server'),{recursive:true});
 const release={version:'1.1.0',buildId:'development-unified'};
 await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify(release));
 const metadata=await builder.runtimeReleaseInfo({root,resources});
 assert.equal(metadata.version,release.version);
 assert.equal(metadata.buildId,release.buildId);
 await builder.stampDesktopPackage(join(root,'native/desktop'),release.version);
 const packaged=JSON.parse(await readFile(join(root,'native/desktop/package.json')));
 assert.equal(packaged.version,release.version);
 assert.equal(packaged.devDependencies.electron,'45.0.0');
});
