// The installed Mac app uses the same Electron shell as development. Only the
// host location, distribution identity and update mechanism belong here.
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,readFileSync,statSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {desktopAsarOptions} from './desktop-runtime-lib.mjs';
import {fixedShellFuses} from '../native/desktop/updates/fuse-policy.mjs';
import {readPackageProduct} from './product-package-lib.mjs';
import {ensureSparkle} from './sparkle-runtime.mjs';
import {buildSparkleBridge} from './build-sparkle-bridge.mjs';

const json=file=>JSON.parse(readFileSync(file,'utf8'));
const writeJSON=(file,object)=>writeFileSync(file,JSON.stringify(object)+'\n');

export function macAccountOrigin(args,product){
 const values=args.flatMap((arg,i)=>arg==='--account-origin'?[args[i+1]]:arg.startsWith('--account-origin=')?[arg.slice('--account-origin='.length)]:[]);
 if(values.length>1||values.length&&!values[0])throw Error('Expected one account gateway');
 const signed=product?.product.origin;
 const origin=values[0]??signed??'https://124.222.223.85';
 if(signed&&signed!==origin)throw Error('Account gateway differs from signed product');
 return origin;
}

export function macDesktopSettings(release,origin,publicKey){
 if(release.channel!=='stable'||release.tag!=='v'+release.version||!/^\d+\.\d+\.\d+$/.test(release.version))throw Error('Expected a tagged stable macOS build');
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.origin!==origin)throw Error('Expected an HTTPS account origin');
 if(!/^[A-Za-z0-9+/]{43}=$/.test(publicKey))throw Error('Invalid updater public key');
 return {
  name:'Cloustra',appBundleId:'local.mac-butler.desktop',
  // The independent recovery worker identifies the installed process by path.
  executableName:'MacButler',appVersion:release.version,buildVersion:release.version,
  extendInfo:{
   LSMinimumSystemVersion:'13.0',NSAppTransportSecurity:{NSAllowsLocalNetworking:true},NSMicrophoneUsageDescription:'Allow microphone access for voice and video calls.',
   NSCameraUsageDescription:'Allow camera access for video calls.',
   CFBundleURLTypes:[{CFBundleURLName:'Cloustra applications',CFBundleURLSchemes:['macbutler'],CFBundleTypeRole:'Viewer'}],
   SUPublicEDKey:publicKey,SURequireSignedFeed:true,SUVerifyUpdateBeforeExtraction:true,
   SUSignedFeedFailureExpirationInterval:0,SUEnableAutomaticChecks:true,SUAllowsAutomaticUpdates:false,
  },
 };
}

export async function packageMacDesktop({root,bundle,arch,release,origin}){
 const settings=macDesktopSettings(release,origin,readFileSync(join(root,'native/UpdatePublicKey.txt'),'utf8').trim());
 const {packager}=await import('../native/desktop/node_modules/@electron/packager/dist/index.js');
 const {flipFuses,FuseVersion,FuseV1Options}=await import('../native/desktop/node_modules/@electron/fuses/dist/index.js');
 const desktop=join(root,'native/desktop'),electronDir=join(desktop,'node_modules/electron');
 const electronVersion=json(join(desktop,'package.json')).devDependencies.electron;
 if(json(join(electronDir,'package.json')).version!==electronVersion)throw Error('Electron version mismatch');
 execFileSync(process.execPath,['scripts/prepare-desktop-browser.mjs'],{cwd:root,stdio:'inherit'});
 const [dir]=await packager({
  ...settings,dir:desktop,platform:'darwin',arch,electronVersion,
  download:{checksums:json(join(electronDir,'checksums.json'))},
  ...(process.env.BUTLER_ELECTRON_ZIP_DIR?{electronZipDir:process.env.BUTLER_ELECTRON_ZIP_DIR}:{}),
  out:join(dirname(bundle),'electron'),icon:join(root,'native/MacButler.icns'),asar:desktopAsarOptions(),prune:true,
  ignore:[/^\/test($|\/)/,/\.ts$/,/\.d\.mts$/,/\.c$/,/^\/\.gitignore$/,/^\/bootstrap\.mjs$/,/^\/butler-browser$/],
  afterCopy:[async({buildPath})=>{
   const file=join(buildPath,'package.json');
   writeJSON(file,{...json(file),main:'main.mjs',cloustraChannel:'stable',name:'cloustra',productName:'Cloustra',description:'Cloustra',version:release.version});
  }],
 });
 renameSync(join(dir,'Cloustra.app'),bundle);
 const resources=join(bundle,'Contents/Resources'),sparkle=ensureSparkle(root);
 writeJSON(join(resources,'cloustra-host.json'),{layout:'macos-resources-v1',channel:'stable'});
 writeJSON(join(resources,'cloustra-account.json'),{origin});
 copyFileSync(join(desktop,'cli.mjs'),join(resources,'cli.mjs'));
 writeFileSync(join(resources,'butler-browser'),`#!/bin/sh
set -eu
resources=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
unset NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE NODE_EXTRA_CA_CERTS
export BUTLER_BROWSER_PROFILE="$HOME/Library/Application Support/Cloustra"
exec "$resources/app/runtime/bin/node" "$resources/cli.mjs" "$@"
`,{mode:0o755});
 for(const [locale,name] of [['en','Cloustra'],['zh-Hans','云舱']]){
  const folder=join(resources,locale+'.lproj');
  mkdirSync(folder,{recursive:true});
  const labels={CFBundleDisplayName:name,CFBundleName:name};
  if(locale==='zh-Hans')Object.assign(labels,{NSMicrophoneUsageDescription:'语音和视频通话需要使用麦克风。',NSCameraUsageDescription:'视频通话需要使用摄像头。'});
  writeFileSync(join(folder,'InfoPlist.strings'),Object.entries(labels).map(([key,value])=>JSON.stringify(key)+' = '+JSON.stringify(value)+';\n').join(''));
 }
 copyFileSync(join(dirname(sparkle),'LICENSE'),join(resources,'Sparkle-LICENSE'));
 execFileSync('/usr/bin/ditto',[sparkle,join(bundle,'Contents/Frameworks/Sparkle.framework')]);
 buildSparkleBridge({root,bundle,sparkle,arch});
 await flipFuses(bundle,{version:FuseVersion.V1,...Object.fromEntries(Object.entries(fixedShellFuses).map(([key,value])=>[FuseV1Options[key],value]))});
}

// Check the actual app twice, after packaging and again on the mounted image
// before signing the feed. A matching version string cannot identify the shell.
export async function verifyMacDesktop(bundle,{version,origin}){
 const {extractFile}=await import('../native/desktop/node_modules/@electron/asar/lib/asar.js');
 const {getCurrentFuseWire,FuseV1Options,FuseState}=await import('../native/desktop/node_modules/@electron/fuses/dist/index.js');
 const resources=join(bundle,'Contents/Resources'),asar=join(resources,'app.asar');
 const pkg=JSON.parse(extractFile(asar,'package.json').toString());
 if(pkg.main!=='main.mjs'||pkg.cloustraChannel!=='stable'||pkg.version!==version||pkg.productName!=='Cloustra')throw Error('Unexpected Cloustra desktop entry');
 for(const file of [pkg.main,'app.mjs','host.mjs','shell.js','shell.html','generated/transport.js']){
  if(!extractFile(asar,file).length)throw Error('Missing unified desktop module '+file);
 }
 const host=json(join(resources,'cloustra-host.json'));
 if(host.channel!=='stable'||host.layout!=='macos-resources-v1'||host.root||host.node)throw Error('Expected relocatable stable host');
 const gateway=json(join(resources,'cloustra-account.json')).origin;
 const expected=macAccountOrigin(['--account-origin',origin],readPackageProduct(join(resources,'app')));
 if(!gateway||gateway!==expected)throw Error('Desktop gateway does not match the update origin');
 const wire=await getCurrentFuseWire(bundle);
 for(const [name,enabled] of Object.entries(fixedShellFuses)){
  if(wire[FuseV1Options[name]]!==(enabled?FuseState.ENABLE:FuseState.DISABLE))throw Error('Unexpected Electron fuse '+name);
 }
 const libraries=execFileSync('/usr/bin/otool',['-L',join(bundle,'Contents/MacOS/MacButler')],{encoding:'utf8'});
 if(!libraries.includes('Electron Framework.framework/')||libraries.includes('/WebKit.framework/'))throw Error('Expected the unified Electron executable');
 for(const relative of ['cloustra-sparkle.node','app.asar.unpacked/generated/space-file-io','app/runtime/bin/node','app/scripts/service-start.mjs']){
  if(!statSync(join(resources,relative)).size)throw Error('Missing desktop file '+relative);
 }
}
