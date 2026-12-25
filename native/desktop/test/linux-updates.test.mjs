import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,cp,realpath,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {sealDirectory} from '../../../scripts/release-lib.mjs';
import {dependencyFingerprint} from '../../../scripts/desktop-runtime-lib.mjs';
import {resourcesDirectory,applicationDirectory,applicationExecutable,desktopEnvironment} from '../updates/layout.mjs';
import {createDelta,inspectDelta} from '../updates/delta.mjs';
import {prepareUpdate} from '../updates/linux-manager.mjs';

test('resolves installed Linux resources and executables without changing macOS bundles',()=>{
 assert.equal(resourcesDirectory('/apps/云舱','linux'),'/apps/云舱/resources');
 assert.equal(applicationDirectory('/apps/云舱/resources','linux'),'/apps/云舱');
 assert.equal(applicationExecutable('/apps/云舱','linux'),'/apps/云舱/cloustra-development');
 assert.equal(resourcesDirectory('/apps/云舱.app','darwin'),'/apps/云舱.app/Contents/Resources');
 assert.equal(applicationDirectory('/apps/云舱.app/Contents/Resources','darwin'),'/apps/云舱.app');
 assert.equal(applicationExecutable('/apps/云舱.app','darwin'),'/apps/云舱.app/Contents/MacOS/Butler Browser Dev');
 assert.throws(()=>resourcesDirectory('/apps/云舱','win32'),/Unsupported/);
});
test('rejects an untrusted explicit Linux sandbox and removes inherited Electron/Node injection',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cloustra-sandbox-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const helper=join(directory,'helper');await writeFile(helper,'fixture',{mode:0o755});
 assert.throws(()=>desktopEnvironment({CHROME_DEVEL_SANDBOX:helper},{platform:'linux'}),/root/);
 assert.deepEqual(desktopEnvironment({KEEP:'yes',NODE_OPTIONS:'injected',NODE_PATH:'/untrusted',ELECTRON_RUN_AS_NODE:'1'},{platform:'darwin'}),{KEEP:'yes'});
});

test('stages signed Linux updates, preserves trust and rejects runtime architecture changes',{skip:process.platform!=='linux'},async t=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'云舱 linux update ')));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const root=join(base,'source'),appPath=join(base,'app'),resources=resourcesDirectory(appPath),transactionRoot=join(base,'transactions');
 const node=await realpath(process.execPath),keys=generateKeyPairSync('ed25519');
 const publicKey=keys.publicKey.export({type:'spki',format:'pem'});
 for(const path of [root,resources,join(root,'dist/client'),join(root,'dist/server'),join(root,'.local/development'),join(root,'scripts')])await mkdir(path,{recursive:true,mode:0o700});
 await writeFile(join(root,'scripts/lifecycle.mjs'),'// synthetic lifecycle fixture\n',{mode:0o600});
 const lock=Buffer.from('{"synthetic":true}');await writeFile(join(root,'package-lock.json'),lock);
 const runtime={version:'0.3.0',electron:'45.0.0',platform:'linux',arch:process.arch};
 await writeFile(join(resources,'cloustra-runtime.json'),JSON.stringify(runtime));
 await writeFile(join(resources,'cloustra-host.json'),JSON.stringify({root,node}),{mode:0o600});
 await writeFile(join(resources,'cloustra-update-public.pem'),publicKey);
 await writeFile(join(resources,'app.asar'),'old shell');
 execFileSync('cc',['-O2',fileURLToPath(new URL('../updates/swap.c',import.meta.url)),'-o',join(resources,'cloustra-swap')]);
 await chmod(join(resources,'cloustra-swap'),0o700);
 const baseRoots={shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')};
 const targetRoots={};
 for(const [name,path]of Object.entries(baseRoots)){const target=join(base,'target',name);await cp(path,target,{recursive:true});targetRoots[name]=target;}
 const release={channel:'development',buildId:'development-linux-test'};
 for(const name of ['client','server'])await writeFile(join(targetRoots[name],'release-info.json'),JSON.stringify(release));
 await writeFile(join(targetRoots.shell,'app.asar'),'new shell');
 await writeFile(join(targetRoots.shell,'cloustra-runtime.json'),JSON.stringify({...runtime,version:'0.3.1'}));
 const metadata={channel:'development',version:'0.3.1',buildId:release.buildId,compatibility:{electron:runtime.electron,nodeMajor:Number(process.versions.node.split('.')[0]),dependencies:createHash('sha256').update(lock).digest('hex'),platform:'linux',arch:process.arch}};
 const packagePath=join(base,'update.cloustra-update');
 const create=async info=>writeFile(packagePath,await createDelta({baseRoots,targetRoots,privateKey:keys.privateKey,metadata:info}));
 await create(metadata);
 const prepared=await prepareUpdate({packagePath,appPath,root,node,transactionRoot});
 assert.equal(await readFile(join(prepared.config.stageApp,'resources/app.asar'),'utf8'),'new shell');
 assert.equal(await readFile(join(resources,'app.asar'),'utf8'),'old shell');
 assert.equal(await readFile(join(prepared.config.stageApp,'resources/cloustra-update-public.pem'),'utf8'),publicKey);
 assert.match(await readFile(join(prepared.config.transactionDir,'layout.mjs'),'utf8'),/resourcesDirectory/);
 await create({...metadata,compatibility:{...metadata.compatibility,arch:'invalid-architecture'}});
 await assert.rejects(prepareUpdate({packagePath,appPath,root,node,transactionRoot}),/compatibility mismatch/);
 await create(metadata);
 const damaged=await readFile(packagePath);damaged[damaged.length>>1]^=1;await writeFile(packagePath,damaged);
 await assert.rejects(prepareUpdate({packagePath,appPath,root,node,transactionRoot}));
});

// Exercise the Linux package CLI and real staging code in an isolated child on
// macOS too. No shell, swap, lifecycle or worker is launched.
test('Linux snapshots, packaging and staging ignore only root lock identity and retain legacy raw checks',
 {skip:process.platform==='win32'},async t=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'cloustra-lock-')));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const node=await realpath(process.execPath);
 function run(code,...args){
  return execFileSync(node,['--input-type=module','--eval',"Object.defineProperty(process,'platform',{value:'linux'});"+code,...args],
   {encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:20000});
 }
 const script=fileURLToPath(new URL('../../../scripts/cloustra-update-package.mjs',import.meta.url));
 const pack=(...args)=>run('await import('+JSON.stringify(pathToFileURL(script).href)+');',script,...args);
 const manager=new URL('../updates/linux-manager.mjs',import.meta.url).href;
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const key=join(base,'synthetic.pem');
 await writeFile(key,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 const lock=version=>({name:'cloustra',version,lockfileVersion:3,packages:{
  '':{name:'cloustra',version,dependencies:{example:'1.0.0'}},'node_modules/example':{version:'1.0.0',integrity:'fixed'}
 }});
 async function fixture(version){
  const root=join(base,version,'root'),app=join(base,version,'app');
  const shell=join(app,'resources'),client=join(root,'dist/client'),server=join(root,'dist/server');
  for(const dir of [shell,client,server,join(root,'.local/development')])await mkdir(dir,{recursive:true,mode:0o700});
  await mkdir(join(root,'scripts'),{mode:0o700});
  await writeFile(join(root,'scripts/lifecycle.mjs'),'// fixture',{mode:0o600});
  const release={channel:'development',buildId:'development-'+version,version};
  for(const dir of [client,server])await writeFile(join(dir,'release-info.json'),JSON.stringify(release));
  sealDirectory(server);
  await writeFile(join(shell,'cloustra-runtime.json'),JSON.stringify({...release,platform:'linux',arch:process.arch,electron:'45.0.0'}));
  await writeFile(join(shell,'cloustra-update-public.pem'),publicKey.export({type:'spki',format:'pem'}));
  await writeFile(join(shell,'cloustra-swap'),'fixture',{mode:0o700});
  const file=join(root,'package-lock.json');
  await writeFile(file,JSON.stringify(lock(version),null,2));
  return {app,root,file};
 }
 const before=await fixture('1.2.99'),after=await fixture('1.2.100');
 const snapshot=join(base,'snapshot'),packagePath=join(base,'update.cloustra-update');
 pack('snapshot',before.app,before.root,node,snapshot);
 const make=()=>pack('create',snapshot,after.app,after.root,node,key,packagePath);
 make();
 const metadata=inspectDelta(await readFile(packagePath),publicKey).manifest.metadata;
 assert.equal(metadata.compatibility.dependencies,'lock-v1:'+await dependencyFingerprint(before.file));
 const options={packagePath,appPath:before.app,root:before.root,node,transactionRoot:join(base,'transactions')};
 const stage=()=>JSON.parse(run('const {prepareUpdate}=await import('+JSON.stringify(manager)+');console.log(JSON.stringify((await prepareUpdate('+JSON.stringify(options)+')).config));'));
 await writeFile(before.file,JSON.stringify(lock('1.2.100')));
 const config=stage();
 const staged=await import(pathToFileURL(join(config.transactionDir,'linux-dependencies.mjs')).href);
 const changed=lock('1.2.100');changed.packages['node_modules/example'].version='2.0.0';
 await writeFile(after.file,JSON.stringify(changed));
 assert.throws(make,/Runtime changed/);
 await writeFile(before.file,JSON.stringify(changed));
 assert.throws(stage,/compatibility mismatch/);
 assert.throws(()=>staged.assertLinuxDependencies(Buffer.from(JSON.stringify(changed)),metadata.compatibility.dependencies),/compatibility mismatch/);
 const legacy=Buffer.from(JSON.stringify(lock('1.2.99'),null,2));
 const legacyFingerprint=createHash('sha256').update(legacy).digest('hex');
 const snapshotFile=join(snapshot,'metadata.json'),previous=JSON.parse(await readFile(snapshotFile));
 previous.compatibility.dependencies=legacyFingerprint;
 await writeFile(snapshotFile,JSON.stringify(previous));
 await rm(packagePath);
 await writeFile(after.file,JSON.stringify(lock('1.2.100'),null,2));
 assert.throws(make,/Runtime changed/);
 await writeFile(after.file,legacy);
 make();
 assert.equal(inspectDelta(await readFile(packagePath),publicKey).manifest.metadata.compatibility.dependencies,legacyFingerprint);
 await writeFile(before.file,legacy);
 assert.equal(stage().buildId,metadata.buildId);
 await writeFile(before.file,JSON.stringify(lock('1.2.100'),null,2));
 assert.throws(stage,/compatibility mismatch/);
});
