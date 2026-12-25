import {assertCoreOnlyUpdate} from './codex-edition.mjs';
import {createPublicKey} from 'node:crypto';
import {cp,lstat,mkdir,mkdtemp,readFile,readdir,rm,writeFile,rename} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {readRelease,verifyDirectory,assertDevelopmentBuild} from './release-lib.mjs';
import {assertBrainCapabilitiesPreserved} from '../native/desktop/updates/brain-capabilities.mjs';
import {createDelta} from '../native/desktop/updates/delta.mjs';
import {resolveRuntime} from '../native/desktop/updates/runtime.mjs';
import {createBootstrapDescriptor,runtimeReleaseInfo,desktopAsarOptions,stampDesktopPackage} from './desktop-runtime-lib.mjs';
const run=promisify(execFile);
export async function fixedShellInstallation(hostRoot){
 for(const appPath of [join(hostRoot,'.local/desktop-build/云舱 Cloustra·开发版-darwin-arm64/云舱 Cloustra·开发版.app'),join(hostRoot,'.local/云舱 Cloustra·开发版.app')]){
  let value;try{value=JSON.parse(await readFile(join(appPath,'Contents/Resources/cloustra-bootstrap.json')));}catch(error){if(error.code==='ENOENT')continue;throw error;}
  if(value.format!=='cloustra-fixed-shell-v1')throw Error('现有固定启动程序配置无效，未重建应用。');return {appPath,descriptor:value};
 }
 return null;
}
export async function buildDesktopRuntime({root,host,publicKey,runtimeSigningKey,installation}){
 const {appPath,descriptor}=installation;
 const release=assertDevelopmentBuild(root);
 if(!isDeepStrictEqual(await createBootstrapDescriptor({root,node:host.node}),descriptor))throw Error('启动程序、内核或依赖已变化；请显式使用 --full-shell 更新外壳，不能作为免重复授权的普通模块更新。');
 await run('/usr/bin/codesign',['--verify','--deep','--strict',appPath]);
 const resourcesPath=join(appPath,'Contents/Resources');
 const installedPublic=await readFile(join(resourcesPath,'cloustra-update-public.pem'));
 if(!createPublicKey(installedPublic).export({type:'spki',format:'der'}).equals(createPublicKey(publicKey).export({type:'spki',format:'der'})))throw Error('更新公钥与已安装启动程序不一致。');
 const info=await lstat(runtimeSigningKey);
 if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||info.uid!==process.getuid()||info.mode&0o077)throw Error('模块签名私钥必须保存在本机私有文件中。');
 const privateKey=await readFile(runtimeSigningKey);
 if(!createPublicKey(privateKey).export({type:'spki',format:'der'}).equals(createPublicKey(installedPublic).export({type:'spki',format:'der'})))throw Error('模块签名私钥与原更新公钥不匹配。');
 const runtime=await resolveRuntime({root:host.root,resourcesPath,publicKey:installedPublic,compatibility:descriptor.compatibility});
 await run(process.execPath,['scripts/prepare-desktop-browser.mjs'],{cwd:root,maxBuffer:1024*1024});
 const buildRoot=join(host.root,'.local/runtime-build');await mkdir(buildRoot,{recursive:true,mode:0o700});
 const directory=await mkdtemp(join(buildRoot,'release-')),resources=join(directory,'resources'),source=join(directory,'source');
 try{
  await cp(runtime.resources,resources,{recursive:true,dereference:false,errorOnExist:true,force:false});
  const asar=await import('../native/desktop/node_modules/@electron/asar/lib/asar.js');
  asar.extractAll(join(resources,'app.asar'),source);
  for(const name of await readdir(source))if(name!=='node_modules')await rm(join(source,name),{recursive:true,force:true});
  const native=join(root,'native/desktop');
  await cp(native,source,{recursive:true,dereference:false,filter:path=>{const part=relative(native,path).split('/');return !['node_modules','test'].includes(part[0])&&!['package-lock.json','README.md','.gitignore','transport-entry.ts'].includes(part.at(-1))&&!path.endsWith('.d.mts');}});
  await stampDesktopPackage(source,release.version);
  await rm(join(resources,'app.asar'),{force:true});await rm(join(resources,'app.asar.unpacked'),{recursive:true,force:true});
  await asar.createPackageWithOptions(source,join(resources,'app.asar'),desktopAsarOptions());
  const metadata={...await runtimeReleaseInfo({root,resources}),channel:'development',compatibility:descriptor.compatibility};
  await writeFile(join(resources,'cloustra-runtime-version.json'),JSON.stringify(metadata));
  const baseServer=join(host.root,'dist/server'),targetServer=join(root,'dist/server');
  if(host.root!==root){
   verifyDirectory(baseServer);
   verifyDirectory(join(host.root,'dist/client'));
  }
  assertBrainCapabilitiesPreserved(baseServer,targetServer,join(host.root,'.local/development'));
  if(metadata.buildId!==release.buildId||metadata.version!==release.version)throw Error('构建在打包期间已变更。');
  const baseRoots={shell:runtime.resources,client:join(host.root,'dist/client'),server:baseServer};
  const targetRoots={shell:resources,client:join(root,'dist/client'),server:targetServer};
  assertCoreOnlyUpdate(baseRoots.server,targetRoots.server);
  const buffer=await createDelta({baseRoots,targetRoots,privateKey,metadata});
  if(readRelease(targetServer).buildId!==release.buildId)throw Error('请用同一份构建生成云舱更新包。');
  const packagePath=join(directory,'desktop.cloustra-update');await writeFile(packagePath,buffer,{mode:0o600});
  const pointer=join(host.root,'.local/pending-desktop-runtime.json'),temp=pointer+'.tmp';
  await writeFile(temp,JSON.stringify({packagePath,buildId:metadata.buildId,runtimeBuildId:metadata.runtimeBuildId}),{mode:0o600});await rename(temp,pointer);
  return {packagePath,version:metadata.version,runtimeBuildId:metadata.runtimeBuildId,bytes:buffer.length,appUnchanged:true};
 }finally{await rm(source,{recursive:true,force:true});}
}
