// Actual Electron A→B storage continuity and atomic rollback. Only a private
// synthetic profile/host is mutable; the supplied signed App is read-only.
import assert from 'node:assert/strict';
import {createHash,createPublicKey,randomUUID} from 'node:crypto';
import {cp,lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createDelta,verifyDeltaPair} from '../native/desktop/updates/delta.mjs';
import {applyTransaction,recoverTransaction} from '../native/desktop/updates/transaction.mjs';
import {resolveRuntime,runtimePath} from '../native/desktop/updates/runtime.mjs';
import {fixedApplicationHash} from '../native/desktop/updates/signing.mjs';
const run=promisify(execFile),[appInput,keyInput,outputInput,flag]=process.argv.slice(2),inspectOnly=flag==='--inspect-only';
if(!appInput||!keyInput||!outputInput||flag&&!inspectOnly)throw Error('Usage: immutable-runtime-probe.mjs APP PRIVATE_SIGNING_KEY PRIVATE_OUTPUT_PARENT [--inspect-only]');
const appPath=await realpath(resolve(appInput)),resourcesPath=join(appPath,'Contents/Resources'),parent=resolve(outputInput);
await mkdir(parent,{recursive:true,mode:0o700});const directory=await realpath(await mkdtemp(join(parent,'probe-'))),host=join(directory,'host');await mkdir(host,{mode:0o700});
const descriptor=JSON.parse(await readFile(join(resourcesPath,'cloustra-bootstrap.json'))),publicKey=await readFile(join(resourcesPath,'cloustra-update-public.pem'));
assert.equal(descriptor.format,'cloustra-fixed-shell-v1');
const keyPath=resolve(keyInput),keyInfo=await lstat(keyPath);assert.ok(keyInfo.isFile()&&!keyInfo.isSymbolicLink()&&keyInfo.nlink===1&&keyInfo.uid===process.getuid()&&!(keyInfo.mode&0o077),'Signing key must remain private');
const privateKey=await readFile(keyPath);assert.ok(createPublicKey(privateKey).export({type:'spki',format:'der'}).equals(createPublicKey(publicKey).export({type:'spki',format:'der'})),'Original update signing identity required');
const asar=await import('../native/desktop/node_modules/@electron/asar/lib/asar.js'),initialVersion=JSON.parse(await readFile(join(resourcesPath,'cloustra-runtime-version.json')));
async function appDigest(){const hash=createHash('sha256');async function walk(path,name){const info=await lstat(path);hash.update(JSON.stringify([name,info.mode&0o7777,info.isDirectory()?'d':info.isSymbolicLink()?'l':'f']));if(info.isSymbolicLink())hash.update(await readlink(path));else if(info.isDirectory())for(const child of (await readdir(path)).sort())await walk(join(path,child),name+'/'+child);else hash.update(await readFile(path));}await walk(appPath,'');return hash.digest('hex');}
const immutableHash=await fixedApplicationHash(appPath),before=await appDigest();
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;delete env.NODE_PATH;
async function probe(label,operation){
 const request=join(directory,'request-'+label+'.json'),resultFile='runtime-probe-result-'+label+'.json';await writeFile(request,JSON.stringify({format:'cloustra-runtime-probe-v1',operation,resultFile}),{mode:0o600});
 const output=await run(join(appPath,'Contents/MacOS/Butler Browser Dev'),['--cloustra-runtime-probe='+request],{env,timeout:25000,maxBuffer:128*1024});await writeFile(join(directory,'process-'+label+'.log'),output.stdout+output.stderr,{mode:0o600});
 const result=JSON.parse(await readFile(join(directory,resultFile)));assert.equal(result.success,true,'Synthetic runtime operation did not succeed: '+label);return result;
}
async function build(label,version,baseResources){
 const folder=join(directory,'build-'+label),resources=join(folder,'resources'),source=join(folder,'source');await mkdir(folder,{mode:0o700});await cp(resourcesPath,resources,{recursive:true,dereference:false});asar.extractAll(join(resources,'app.asar'),source);
 const entry=join(source,'runtime-probe-entry.mjs'),text=await readFile(entry,'utf8');assert.match(text,/export const probeBuild='bundled';/);await writeFile(entry,text.replace("export const probeBuild='bundled';",`export const probeBuild='${label}';`));
 await rm(join(resources,'app.asar'));await rm(join(resources,'app.asar.unpacked'),{recursive:true,force:true});await asar.createPackageWithOptions(source,join(resources,'app.asar'),{unpack:'**/space-file-io'});await rm(source,{recursive:true,force:true});
 const metadata={version,buildId:initialVersion.buildId,runtimeBuildId:'development-probe-'+label,channel:'development',compatibility:descriptor.compatibility};await writeFile(join(resources,'cloustra-runtime-version.json'),JSON.stringify(metadata));
 const buffer=await createDelta({baseRoots:{shell:baseResources},targetRoots:{shell:resources},privateKey,metadata});await writeFile(join(folder,'proof.cloustra-update'),buffer,{mode:0o600});return {folder,resources,buffer,metadata};
}
const baseline=await probe('bundled','inspect');assert.equal(baseline.probeBuild,'bundled');
const a=await build('A','0.3.27',resourcesPath),b=await build('B','0.3.28',a.resources);
await mkdir(join(host,'.local'),{mode:0o700});await mkdir(join(host,'.local/desktop-runtime'),{mode:0o700});const slot=runtimePath(host);await mkdir(slot,{mode:0o700});await cp(a.resources,join(slot,'resources'),{recursive:true});await writeFile(join(slot,'proof.cloustra-update'),a.buffer,{mode:0o600});
const seeded=await probe('A',inspectOnly?'inspect':'seed');assert.equal(seeded.probeBuild,'A');
await mkdir(join(host,'.local/development'),{mode:0o700});await writeFile(join(host,'.local/development/keep'),'backend data unchanged',{mode:0o600});await mkdir(join(host,'dist'));await writeFile(join(host,'dist/keep'),'backend dist unchanged');await mkdir(join(host,'scripts'));await writeFile(join(host,'scripts/lifecycle.mjs'),"throw Error('Synthetic runtime-only update must not stop a backend')",{mode:0o600});
async function transaction(label,fail){
 const transactionDir=join(directory,'transaction-'+label);await mkdir(transactionDir,{mode:0o700});const stageApp=join(transactionDir,'next-runtime'),stageDist=join(transactionDir,'next-dist');await mkdir(stageApp,{mode:0o700});await mkdir(stageDist,{mode:0o700});await cp(b.resources,join(stageApp,'resources'),{recursive:true});await writeFile(join(stageApp,'proof.cloustra-update'),b.buffer,{mode:0o600});const swapBinary=join(transactionDir,'cloustra-swap');await cp(join(resourcesPath,'cloustra-swap'),swapBinary);
 const config={mode:'runtime-only',runtimePath:slot,immutableHash,transactionDir,appPath,root:host,node:process.execPath,stageApp,stageDist,buildId:b.metadata.buildId,swapBinary};
 const deps={validateStages:async()=>{assert.equal(await fixedApplicationHash(appPath),immutableHash);await verifyDeltaPair({buffer:b.buffer,publicKey,baseRoots:{shell:join(slot,'resources')},targetRoots:{shell:join(stageApp,'resources')}});},validateShell:async()=>{const result=await probe(label,inspectOnly?'inspect':'check');assert.equal(result.probeBuild,'B');assert.equal(await fixedApplicationHash(appPath),immutableHash);if(fail)throw Error('Intentional synthetic rollback after actual B startup');}};
 const result=await applyTransaction(config,deps);assert.equal(result.status,fail?'rolled-back':'committed',result.error);assert.equal((await recoverTransaction(config,deps)).status,result.status);return result;
}
await transaction('rollback-B',true);const restored=await probe('restored-A',inspectOnly?'inspect':'check');assert.equal(restored.probeBuild,'A');
await transaction('committed-B',false);const reopened=await probe('reopened-B',inspectOnly?'inspect':'check');assert.equal(reopened.probeBuild,'B');assert.notEqual(seeded.runtimeBuildId,reopened.runtimeBuildId);
const runtime=await resolveRuntime({root:host,resourcesPath,publicKey,compatibility:descriptor.compatibility});assert.equal(runtime.metadata.version,'0.3.28');
await writeFile(join(slot,'resources/tampered-extra'),'unsigned');await assert.rejects(resolveRuntime({root:host,resourcesPath,publicKey,compatibility:descriptor.compatibility}),/inventory|target/i);await rm(join(slot,'resources/tampered-extra'));
assert.equal(await fixedApplicationHash(appPath),immutableHash);assert.equal(await appDigest(),before);assert.equal(await readFile(join(host,'dist/keep'),'utf8'),'backend dist unchanged');assert.equal(await readFile(join(host,'.local/development/keep'),'utf8'),'backend data unchanged');
const report={passed:true,actualElectron:true,contentBuilds:['A','B'],versions:[seeded.version,reopened.version],moduleCodeExecuted:true,encryptedMarkerRecoveredAcrossBuilds:!inspectOnly,actualRollbackVerified:true,repeatRecoveryVerified:true,tamperedRuntimeRejected:true,mainCDHashUnchanged:true,wholeAppDigestUnchanged:true,liveHostUntouched:true,directory};await writeFile(join(directory,'report.json'),JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
