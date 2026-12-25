import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {developmentAppConfig,developmentAppHelp} from './development-app-config.mjs';
import {resourcesDirectory} from '../native/desktop/updates/layout.mjs';
import {createBootstrapDescriptor,runtimeReleaseInfo,stampDesktopPackage,writeLinuxRuntimeResources} from './desktop-runtime-lib.mjs';
import {fixedShellInstallation,buildDesktopRuntime} from './build-desktop-runtime.mjs';
import {assertDocumentEngine} from './stage-document-engine.mjs';
import {fixedShellFuses} from '../native/desktop/updates/fuse-policy.mjs';
const args=process.argv.slice(2);
if(process.platform==='win32'){await (await import('./package-windows.mjs')).packageWindows();process.exit(0);}
if(args.length===1&&['--help','-h'].includes(args[0])){console.log(developmentAppHelp);process.exit(0);}
const root=dirname(dirname(fileURLToPath(import.meta.url)));
let config;
try{config=developmentAppConfig(args,{root});}catch(error){console.error(error.message+'\n'+developmentAppHelp);process.exit(1);}
const {host,accountOrigin,publicKey,localInstall,signIdentity}=config;
assertDocumentEngine(root);
const installation=process.platform==='darwin'?await fixedShellInstallation(host.root):null;
if(installation&&!config.fullShell){console.log(JSON.stringify(await buildDesktopRuntime({root,...config,installation})));process.exit(0);}
if(host.root!==root){
 assertDocumentEngine(host.root);
 const {assertDevelopmentBuild}=await import('./release-lib.mjs');
 const installed=assertDevelopmentBuild(host.root);
 if(installed.revision!==config.release.revision||installed.version!==config.release.version)throw Error('完整外壳需要配套的主机后台构建。');
}
if(process.platform==='darwin'){
 const {runtimeEnvironment}=await import('./release-lib.mjs');
 const env=runtimeEnvironment(host.root,config.release);
 const {checkDesktopDocuments}=await import(pathToFileURL(join(host.root,'dist/server/server/desktop-document-setup.js')));
 console.log('正在检查 PDF 和图片组件… Checking PDF and image tools…');
 const status=await checkDesktopDocuments(host.root,env.MAC_BUTLER_DATA_DIR);
 if(!status.documents||!status.layeredImages)throw Error('PDF 或图片组件验证失败。PDF or image validation failed.');
}
const {packager}=await import('../native/desktop/node_modules/@electron/packager/dist/index.js');
const {flipFuses,FuseVersion,FuseV1Options}=await import('../native/desktop/node_modules/@electron/fuses/dist/index.js');
process.chdir(root);
execFileSync(process.execPath,['scripts/prepare-desktop-browser.mjs'],{stdio:'inherit'});
const {version}=config.release;
const appName='云舱 Cloustra·开发版';
const linux=process.platform==='linux';
const paths=await packager({
 dir:'native/desktop',name:appName,executableName:linux?'cloustra-development':'Butler Browser Dev',appBundleId:'local.mac-butler.desktop.development',
 appVersion:version,buildVersion:version,platform:process.platform,arch:process.arch,electronVersion:'45.0.0',
 ...(process.env.BUTLER_ELECTRON_ZIP_DIR?{electronZipDir:process.env.BUTLER_ELECTRON_ZIP_DIR}:{}),
 out:'.local/desktop-build',overwrite:true,asar:{unpack:'space-file-io'},prune:true,...(!linux?{icon:'native/MacButler.icns'}:{}),
 afterCopy:[async ({buildPath})=>{
  await stampDesktopPackage(buildPath,version);
  if(linux){
   const path=join(buildPath,'package.json'),pkg=JSON.parse(readFileSync(path,'utf8'));
   writeFileSync(path,JSON.stringify({...pkg,main:'main.mjs'}));
  }
 }],
 extraResource:['native/desktop/cli.mjs',linux?'native/desktop/linux/butler-browser':'native/desktop/butler-browser'],
 ignore:[/^\/test($|\/)/,/^\/transport-entry\.ts$/,/\.d\.mts$/,/^\/\.gitignore$/],
 extendInfo:{NSMicrophoneUsageDescription:'网站请求使用麦克风时会单独询问。',NSCameraUsageDescription:'网站请求使用摄像头时会单独询问。',MacButlerProjectRoot:host.root,CFBundleURLTypes:[{CFBundleURLName:'Cloustra Development',CFBundleURLSchemes:['macbutler-dev']}],CFBundleDocumentTypes:[{CFBundleTypeName:'Cloustra Update',CFBundleTypeExtensions:['cloustra-update'],CFBundleTypeRole:'Editor',LSHandlerRank:'Owner'}]},
});
// Reuse the configured development identity across updates. Signing alone is
// not notarization; an absent identity retains the existing ad-hoc fallback.
for(const directory of paths){
 if(linux){
  const resources=resourcesDirectory(directory);
  writeFileSync(join(resources,'cloustra-host.json'),JSON.stringify(host),{mode:0o600});
  if(localInstall)writeFileSync(join(resources,'cloustra-installation.json'),JSON.stringify({format:1,mode:'local-development',updates:false}));
  else writeFileSync(join(resources,'cloustra-update-public.pem'),publicKey);
  await writeLinuxRuntimeResources(resources,config.release,'45.0.0');
  if(accountOrigin)writeFileSync(join(resources,'cloustra-account.json'),JSON.stringify({origin:accountOrigin}));
  if(!localInstall)execFileSync('cc',['-O2','-Wall','-Wextra','-Werror','native/desktop/updates/swap.c','-o',join(resources,'cloustra-swap')]);
  console.log(directory);
  continue;
 }
 const path=join(directory,appName+'.app');
 // CFBundleName controls the macOS application menu and Electron helper lookup.
 // Packager gives helper bundles the same branded name. Keep only the main
 // executable stable for the existing CLI and external update worker.
 const plist=join(path,'Contents/Info.plist');
 execFileSync('/usr/libexec/PlistBuddy',['-c','Set :CFBundleDisplayName '+appName,plist]);
 if(accountOrigin)writeFileSync(join(path,'Contents/Resources/cloustra-account.json'),JSON.stringify({origin:accountOrigin}));
 {
  writeFileSync(join(path,'Contents/Resources/cloustra-host.json'),JSON.stringify(host),{mode:0o600});
  writeFileSync(join(path,'Contents/Resources/cloustra-update-public.pem'),publicKey);
  writeFileSync(join(path,'Contents/Resources/cloustra-bootstrap.json'),JSON.stringify(await createBootstrapDescriptor({root,node:host.node})));
  writeFileSync(join(path,'Contents/Resources/cloustra-runtime-version.json'),JSON.stringify(await runtimeReleaseInfo({root,resources:join(path,'Contents/Resources')})));
  const swap=join(path,'Contents/Resources/cloustra-swap');
  execFileSync('/usr/bin/clang',['-Os','native/desktop/updates/swap.c','-o',swap]);
  execFileSync('/usr/bin/codesign',['--force','--sign',signIdentity,swap]);
 }
 await flipFuses(path,{version:FuseVersion.V1,...Object.fromEntries(Object.entries(fixedShellFuses).map(([name,value])=>[FuseV1Options[name],value]))});
 execFileSync('/usr/bin/codesign',['--force','--deep','--sign',signIdentity,path],{stdio:'inherit'});
 console.log(path);
}
