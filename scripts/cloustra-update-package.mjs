import {assertCoreOnlyUpdate} from './codex-edition.mjs';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {readFile,writeFile,mkdir,cp} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {resolveRuntime} from '../native/desktop/updates/runtime.mjs';
import {createDelta,inspectDelta} from '../native/desktop/updates/delta.mjs';
import {resourcesDirectory} from '../native/desktop/updates/layout.mjs';
import {linuxDependencyFingerprint} from '../native/desktop/updates/linux-dependencies.mjs';

// Private signing keys and base snapshots belong in .local, never in Git or a release.
const [command,...args]=process.argv.slice(2);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function optional(path){try{return await readFile(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function resourcesFor(app,root){
 const resourcesPath=resourcesDirectory(app),bytes=await optional(join(resourcesPath,'cloustra-bootstrap.json'));
 if(!bytes)return {resources:resourcesPath};
 const descriptor=JSON.parse(bytes);if(descriptor.format!=='cloustra-fixed-shell-v1')throw Error('Invalid fixed shell descriptor');
 if(process.platform==='darwin')execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app]);
 const runtime=await resolveRuntime({root,resourcesPath,publicKey:await readFile(join(resourcesPath,'cloustra-update-public.pem')),compatibility:descriptor.compatibility});
 return {...runtime,descriptor};
}
async function metadata(app,root,node,runtime,baseline){
 const client=JSON.parse(await readFile(join(root,'dist/client/release-info.json'),'utf8'));
 const server=JSON.parse(await readFile(join(root,'dist/server/release-info.json'),'utf8'));
 if(client.channel!=='development'||JSON.stringify(client)!==JSON.stringify(server))throw Error('Matching development client/server build required');
 const env={...process.env};delete env.NODE_OPTIONS;delete env.NODE_PATH;
 const nodeMajor=Number(execFileSync(node,['-p','process.versions.node.split(".")[0]'],{env,encoding:'utf8'}).trim());
 if(runtime.descriptor){
  if(nodeMajor!==runtime.descriptor.compatibility.nodeMajor)throw Error('Host Node changed: full shell upgrade required');
  const version=JSON.parse(await readFile(join(runtime.resources,'cloustra-runtime-version.json')));
  return {...version,buildId:server.buildId,channel:'development',compatibility:runtime.descriptor.compatibility};
 }
 let version,engine,platformInfo={};
 if(process.platform==='linux'){
  const info=JSON.parse(await readFile(join(resourcesDirectory(app),'cloustra-runtime.json'),'utf8'));
  if(info.platform!=='linux'||info.arch!==process.arch)throw Error('Linux runtime platform mismatch');
  version=info.version;engine=info.electron;platformInfo={platform:info.platform,arch:info.arch};
 }else{
  version=execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim();
  engine=execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleVersion',join(app,'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist')],{encoding:'utf8'}).trim();
 }
 const lock=await readFile(join(root,'package-lock.json'));
 // Old snapshots only attest the original bytes and cannot prove a normalized match.
 const legacy=/^[a-f0-9]{64}$/.test(baseline?.compatibility?.dependencies);
 const dependencies=process.platform==='linux'&&!legacy?linuxDependencyFingerprint(lock):hash(lock);
 return {version,buildId:server.buildId,channel:'development',compatibility:{electron:engine,nodeMajor,dependencies,...platformInfo}};
}
function roots(resources,root){return {shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')};}
if(command==='keygen'&&args.length===1){
 const directory=resolve(args[0]);await mkdir(directory,{recursive:true,mode:0o700});
 const keys=generateKeyPairSync('ed25519');
 await writeFile(join(directory,'private.pem'),keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
 await writeFile(join(directory,'public.pem'),keys.publicKey.export({type:'spki',format:'pem'}),{mode:0o644,flag:'wx'});
 console.log('Created local signing key and public verification key.');
}else if(command==='snapshot'&&args.length===4){
 const [app,root,node,destination]=args.map(value=>resolve(value));await mkdir(destination,{mode:0o700});
 const runtime=await resourcesFor(app,root),info=await metadata(app,root,node,runtime);
 for(const [key,path]of Object.entries(roots(runtime.resources,root)))await cp(path,join(destination,key),{recursive:true,dereference:false,errorOnExist:true,force:false});
 await writeFile(join(destination,'metadata.json'),JSON.stringify(info,null,2),{mode:0o600});console.log(JSON.stringify({snapshot:destination,...info}));
}else if(command==='status'&&args.length===2){
 const [app,root]=args.map(value=>resolve(value)),runtime=await resourcesFor(app,root);
 const shellVersion=process.platform==='linux'?JSON.parse(await readFile(join(runtime.resources,'cloustra-runtime.json'))).version:execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim();
 const info=await optional(join(runtime.resources,'cloustra-runtime-version.json'));
 console.log(JSON.stringify({fixedShell:!!runtime.descriptor,shellVersion,activeVersion:runtime.metadata?.version??(info?JSON.parse(info).version:shellVersion),source:runtime.bundled===false?'signed-external':'bundled'}));
}else if(command==='create'&&args.length===6||command==='create-runtime'&&args.length===7){
 const values=args.map(value=>resolve(value)),[base,app,target,root,node,key,output]=command==='create-runtime'?values:[values[0],values[1],null,...values.slice(2)];
 const installed=await resourcesFor(app,root),runtime=target?{resources:target,descriptor:JSON.parse(await readFile(join(target,'cloustra-bootstrap.json')))}:installed;
 if(target&&(!installed.descriptor||!isDeepStrictEqual(installed.descriptor,runtime.descriptor)))throw Error('Target modules require a different fixed shell');
 const original=JSON.parse(await readFile(join(base,'metadata.json'),'utf8'));
 const info=await metadata(app,root,node,runtime,original),targetRoots=roots(runtime.resources,root);
 const product=JSON.parse(await readFile(join(root,'dist/server/release-info.json'),'utf8'));
 if(info.version!==product.version)throw Error('请从同一产品版本制作桌面、后台和网页更新包。');
 if(runtime.descriptor){
  const shellRelease=JSON.parse(await readFile(join(runtime.resources,'cloustra-runtime-version.json'),'utf8'));
  if(shellRelease.buildId!==product.buildId)throw Error('桌面与后台构建不匹配。');
 }
 if(!isDeepStrictEqual(original.compatibility,info.compatibility))throw Error('Runtime changed: this version needs a runtime upgrade, not a content-only package');
 const baseRoots=Object.fromEntries(['shell','client','server'].map(name=>[name,join(base,name)]));
 for(const name of ['cloustra-host.json','cloustra-update-public.pem',...(runtime.descriptor?['cloustra-bootstrap.json','cloustra-account.json','cloustra-swap','cli.mjs','butler-browser']:[])])
  if(!isDeepStrictEqual(await optional(join(baseRoots.shell,name)),await optional(join(runtime.resources,name))))throw Error('Update cannot replace fixed shell configuration or its signing trust key');
 assertCoreOnlyUpdate(baseRoots.server,targetRoots.server);
 const bytes=await createDelta({baseRoots,targetRoots,privateKey:await readFile(key),metadata:info});
 await writeFile(output,bytes,{mode:0o600,flag:'wx'});console.log(JSON.stringify({package:output,bytes:bytes.length,...info}));
}else if(command==='inspect'&&args.length===2){
 const bytes=await readFile(resolve(args[0])),{manifest}=inspectDelta(bytes,await readFile(resolve(args[1])));
 console.log(JSON.stringify({metadata:manifest.metadata,bytes:bytes.length},null,2));
}else throw Error('Usage: cloustra-update-package.mjs keygen KEYDIR | status APP ROOT | snapshot APP ROOT NODE OUTDIR | create BASE APP ROOT NODE PRIVATE_KEY OUTPUT | create-runtime BASE APP TARGET_RESOURCES ROOT NODE PRIVATE_KEY OUTPUT | inspect PACKAGE PUBLIC_KEY');
