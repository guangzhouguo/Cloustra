// Real packaged-app staging probe. Uses disposable roots; never stops the live host.
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,mkdir,cp,writeFile,readFile,rm,realpath,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createDelta} from '../native/desktop/updates/delta.mjs';
import {prepareUpdate} from '../native/desktop/updates/manager.mjs';
const [appInput,rootInput,signIdentity='-']=process.argv.slice(2);if(!appInput||!rootInput||!/^(-|[A-Fa-f0-9]{40})$/.test(signIdentity))throw Error('Usage: unified-update-probe.mjs APP ROOT [SIGNING_IDENTITY_SHA1]');
const directory=await realpath(await mkdtemp(join(tmpdir(),'cloustra-package-probe-'))),root=join(directory,'host'),appPath=join(directory,'base.app'),target=join(directory,'target.app'),transactionRoot=join(directory,'transactions');
const node=process.execPath,hash=bytes=>createHash('sha256').update(bytes).digest('hex');
try{
 await mkdir(root);await mkdir(join(root,'.local/development'),{recursive:true,mode:0o700});await mkdir(join(root,'scripts'));
 await writeFile(join(root,'scripts/lifecycle.mjs'),"throw Error('Probe must never start/stop service')");
 await cp(join(resolve(rootInput),'package-lock.json'),join(root,'package-lock.json'));await cp(join(resolve(rootInput),'dist'),join(root,'dist'),{recursive:true});
 await cp(resolve(appInput),appPath,{recursive:true,dereference:false,verbatimSymlinks:true});
 const resources=join(appPath,'Contents/Resources'),keys=generateKeyPairSync('ed25519');
 await writeFile(join(resources,'cloustra-host.json'),JSON.stringify({root,node}),{mode:0o600});
 await writeFile(join(resources,'cloustra-update-public.pem'),keys.publicKey.export({type:'spki',format:'pem'}));
 execFileSync('/usr/bin/codesign',['--force','--sign',signIdentity,appPath],{stdio:'pipe'});
 const baseSignature=execFileSync('/usr/bin/codesign',['-d','-r-',appPath],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
 const requirement=baseSignature.match(/^designated => (.+)$/m)?.[1];if(signIdentity!=='-')assert.ok(requirement);
 await cp(appPath,target,{recursive:true,dereference:false,verbatimSymlinks:true});await writeFile(join(target,'Contents/Resources/update-probe.txt'),'small package marker');
 const enginePlist=join(appPath,'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist');
 const electron=execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleVersion',enginePlist],{encoding:'utf8'}).trim();
 const release=JSON.parse(await readFile(join(root,'dist/server/release-info.json'),'utf8'));
 const metadata={version:'0.2.1',buildId:release.buildId,channel:'development',compatibility:{electron,nodeMajor:Number(process.versions.node.split('.')[0]),dependencies:hash(await readFile(join(root,'package-lock.json')))}};
 const baseRoots={shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')};
 // The delta builder requires distinct input roots; snapshots don't alias live trees.
 const targetDist=join(directory,'target-dist');await cp(join(root,'dist'),targetDist,{recursive:true});
 const bytes=await createDelta({baseRoots,targetRoots:{shell:join(target,'Contents/Resources'),client:join(targetDist,'client'),server:join(targetDist,'server')},privateKey:keys.privateKey,metadata});
 const packagePath=join(directory,'probe.cloustra-update');await writeFile(packagePath,bytes);
 const prepared=await prepareUpdate({packagePath,appPath,root,node,transactionRoot});
 assert.equal(await readFile(join(prepared.config.stageApp,'Contents/Resources/update-probe.txt'),'utf8'),'small package marker');
 const engine='Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework';
 assert.equal(hash(await readFile(join(appPath,engine))),hash(await readFile(join(prepared.config.stageApp,engine))));
 assert.ok(bytes.length<1024*1024);assert.equal(await stat(join(root,'.local/development')).then(s=>s.isDirectory()),true);
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',prepared.config.stageApp],{stdio:'pipe'});
 if(signIdentity!=='-')execFileSync('/usr/bin/codesign',['--verify','-R='+requirement,prepared.config.stageApp],{stdio:'pipe'});
 await writeFile(join(resources,'base-changed.txt'),'new local edit');await assert.rejects(prepareUpdate({packagePath,appPath,root,node,transactionRoot}),/base inventory mismatch/);
 console.log(JSON.stringify({passed:true,packageBytes:bytes.length,changedBytes:prepared.changedBytes,engineReused:true,signatureVerified:true,signingIdentityPreserved:signIdentity!=='-',liveHostUntouched:true}));
}finally{await rm(directory,{recursive:true,force:true});}
