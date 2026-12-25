// Build on the target Linux architecture from a sealed stable release. Only the
// installed host and the Electron application are copied into the Debian tree.
import {execFileSync} from 'node:child_process';
import {createHash,createPublicKey} from 'node:crypto';
import {chmodSync,copyFileSync,createReadStream,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {assertStablePackage,assertStableBuild,readInstallation} from './release-lib.mjs';
import {assertDailyChromeArtifacts,installDependencies,stageApplication} from './build-portable.mjs';
import {assertDocumentEngine} from './stage-document-engine.mjs';
import {writeLinuxRuntimeResources,desktopAsarOptions} from './desktop-runtime-lib.mjs';

const source=dirname(dirname(fileURLToPath(import.meta.url)));
const hostRoot='/opt/cloustra/resources/host';
const readJSON=path=>JSON.parse(readFileSync(path,'utf8'));
const writeJSON=(path,value)=>writeFileSync(path,JSON.stringify(value)+'\n');
const run=(cmd,args,options={})=>execFileSync(cmd,args,{stdio:'inherit',cwd:source,...options});
const destination=(root,path)=>{const file=join(root,path);mkdirSync(dirname(file),{recursive:true});return file;};

export function linuxPackageSettings({release,origin,publicKey,arch=process.arch}){
 const debArch=arch==='x64'?'amd64':arch==='arm64'?'arm64':null;
 if(!debArch||release.channel!=='stable'||release.tag!=='v'+release.version||
  !/^\d+\.\d+\.\d+$/.test(release.version)||!/^stable-[a-zA-Z0-9._-]+$/.test(release.buildId))throw Error('Expected a tagged stable Linux build');
 // createPublicKey() also accepts private keys. Never copy the input as-is.
 if(!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(publicKey))throw Error('Expected only an update public key');
 const key=createPublicKey(publicKey);
 if(key.asymmetricKeyType!=='ed25519')throw Error('Expected an Ed25519 public key');
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.origin!==origin)throw Error('Expected an HTTPS account origin');
 return {
  name:'Cloustra-'+release.version+'-linux-'+debArch+'.deb',
  debArch,origin,publicKey:key.export({type:'spki',format:'pem'}),
  host:{root:hostRoot,node:hostRoot+'/runtime/bin/node',channel:'stable'},
  installation:{format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}
 };
}

export function writeLinuxPackageMetadata(tree,release,options){
 const {origin,publicKey,host,installation,debArch}=linuxPackageSettings({release,...options});
 const resources=join(tree,'opt/cloustra/resources');
 writeJSON(destination(tree,'opt/cloustra/resources/host/installation.json'),installation);
 writeJSON(join(resources,'cloustra-account.json'),{origin});
 writeJSON(join(resources,'cloustra-host.json'),host);
 writeFileSync(join(resources,'cloustra-stable-public.pem'),publicKey);
 // Keep the browser control profile separate from development, even when the
 // caller has an old development override in its shell.
 writeFileSync(join(resources,'butler-browser'),`#!/bin/sh
set -eu
unset NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE NODE_EXTRA_CA_CERTS
export BUTLER_BROWSER_PROFILE="\${XDG_CONFIG_HOME:-$HOME/.config}/Cloustra"
exec /opt/cloustra/resources/host/runtime/bin/node /opt/cloustra/resources/cli.mjs "$@"
`,{mode:0o755});
 copyFileSync(join(source,'native/desktop/cli.mjs'),join(resources,'cli.mjs'));
 copyFileSync(join(source,'native/desktop/octopus.png'),destination(tree,'usr/share/icons/hicolor/512x512/apps/cloustra.png'));
 writeFileSync(destination(tree,'usr/share/applications/cloustra.desktop'),`[Desktop Entry]
Type=Application
Name=Cloustra
Name[zh_CN]=云舱
Name[zh]=云舱
Exec=/usr/bin/cloustra
TryExec=/usr/bin/cloustra
Icon=cloustra
StartupWMClass=cloustra
Categories=Office;Network;
Terminal=false
`);
 writeFileSync(destination(tree,'usr/bin/cloustra'),`#!/bin/sh
set -eu
umask 077
unset NODE_OPTIONS NODE_PATH ELECTRON_RUN_AS_NODE BUTLER_NATIVE_CHANNEL MAC_BUTLER_PORT MAC_BUTLER_DATA_DIR
exec /opt/cloustra/cloustra "$@"
`,{mode:0o755});
 writeFileSync(destination(tree,'DEBIAN/control'),`Package: cloustra
Version: ${release.version}
Architecture: ${debArch}
Section: utils
Priority: optional
Maintainer: Cloustra
Depends: ca-certificates, git, openssh-client, tar, xz-utils, procps, xdg-utils, libasound2t64 | libasound2, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcups2t64 | libcups2, libdrm2, libgbm1, libgtk-3-0t64 | libgtk-3-0, libnss3, libsecret-1-0, libx11-xcb1, libxkbcommon0, libxss1, libxtst6
Recommends: libsecret-tools, bubblewrap, libreoffice-writer, libreoffice-calc, libreoffice-impress
Description: Cloustra
 Desktop workspace for projects, files and conversations.
`);
}

async function stageDesktop(tmp,release){
 const {packager}=await import('../native/desktop/node_modules/@electron/packager/dist/index.js');
 const {flipFuses,FuseVersion,FuseV1Options}=await import('../native/desktop/node_modules/@electron/fuses/dist/index.js');
 const desktop=join(source,'native/desktop');
 const electron=readJSON(join(desktop,'package.json')).devDependencies.electron;
 const electronDir=join(desktop,'node_modules/electron');
 if(readJSON(join(electronDir,'package.json')).version!==electron)throw Error('Electron version mismatch');
 run(process.execPath,['scripts/prepare-desktop-browser.mjs']);
 const [path]=await packager({
  dir:desktop,name:'Cloustra',executableName:'cloustra',appVersion:release.version,platform:'linux',
  arch:process.arch,electronVersion:electron,download:{checksums:readJSON(join(electronDir,'checksums.json'))},
  out:tmp,asar:desktopAsarOptions(),prune:true,
  ignore:[/^\/test($|\/)/,/\.ts$/,/\.d\.mts$/,/\.c$/,/^\/\.gitignore$/],
  afterCopy:[async({buildPath})=>{
   const file=join(buildPath,'package.json');
   writeJSON(file,{...readJSON(file),main:'main.mjs',name:'cloustra',productName:'Cloustra',description:'Cloustra',version:release.version});
  }]
 });
 await flipFuses(join(path,'cloustra'),{version:FuseVersion.V1,
  [FuseV1Options.RunAsNode]:false,[FuseV1Options.EnableNodeOptionsEnvironmentVariable]:false,
  [FuseV1Options.EnableNodeCliInspectArguments]:false,[FuseV1Options.OnlyLoadAppFromAsar]:true});
 await writeLinuxRuntimeResources(join(path,'resources'),release,electron);
 return path;
}

async function stageHost(host,tmp,release){
 stageApplication(source,host);
 for(const name of readdirSync(host))if(name.endsWith('.command')||['INSTALL.md','LINUX-CODEX.md'].includes(name))rmSync(join(host,name));
 copyFileSync(join(source,'scripts/service-start.mjs'),join(host,'scripts/service-start.mjs'));
 assertDailyChromeArtifacts(host);
 assertDocumentEngine(host,'linux-'+process.arch);
 installDependencies(host,'linux',process.arch);
 // Use the official Node distribution from the build job, including its license.
 const node=realpathSync(process.execPath);
 const [major,minor]=process.versions.node.split('.').map(Number);
 if(major<24||major===24&&minor<9)throw Error('Node 24.9+ required');
 copyFileSync(node,destination(host,'runtime/bin/node'));
 const license=join(dirname(node),'../LICENSE'),notice=join(host,'runtime/NODE-LICENSE.txt');
 if(existsSync(license))copyFileSync(license,notice);
 else run('curl',['--fail','--location','--proto','=https','--proto-redir','=https','--retry','2','--max-time','90','--output',notice,
  'https://raw.githubusercontent.com/nodejs/node/'+process.version+'/LICENSE']);
 const built=assertStableBuild(host);
 if(built.buildId!==release.buildId||!readInstallation(host,built))throw Error('Installed build identity mismatch');
 const {checkDesktopDocuments}=await import(pathToFileURL(join(host,'dist/server/server/desktop-document-setup.js')).href);
 const result=await checkDesktopDocuments(host,mkdtempSync(join(tmp,'document-test-')));
 if(!result.documents||!result.layeredImages)throw Error('PDF/image runtime check failed');
}

export async function packageLinux(args=process.argv.slice(2)){
 if(process.platform!=='linux')throw Error('Build the Linux package on the target Linux architecture');
 const {values}=parseArgs({args,options:{'account-origin':{type:'string'},'update-public-key':{type:'string'},out:{type:'string'}}});
 const release=assertStablePackage(source);
 const options={origin:values['account-origin'],publicKey:readFileSync(values['update-public-key'],'utf8')};
 const {name}=linuxPackageSettings({release,...options});
 const output=resolve(values.out??join(source,'.local/linux-build',release.buildId));
 mkdirSync(output,{recursive:true});
 const file=join(output,name);
 if(existsSync(file))throw Error('A package already exists in the output directory');
 const tmp=mkdtempSync(join(tmpdir(),'cloustra-deb-'));
 try{
  const tree=join(tmp,'package'),app=destination(tree,'opt/cloustra');
  renameSync(await stageDesktop(tmp,release),app);
  writeLinuxPackageMetadata(tree,release,options);
  await stageHost(join(tree,hostRoot),tmp,release);
  // Permissions in the deb are independent of the build account's umask. Only
  // Chromium's own sandbox helper needs the standard root-owned setuid bit.
  run('chmod',['-R','u+rwX,go+rX,go-w',tree]);
  const sandbox=join(app,'chrome-sandbox');
  if(!lstatSync(sandbox).isFile())throw Error('Missing Chromium sandbox');
  chmodSync(sandbox,0o4755);
  run('dpkg-deb',['--root-owner-group','-Zxz','-z3','--build',tree,join(tmp,name)]);
  run('dpkg-deb',['--info',join(tmp,name)]);
  copyFileSync(join(tmp,name),file);
  const digest=createHash('sha256');
  for await(const chunk of createReadStream(file))digest.update(chunk);
  const sha256=digest.digest('hex');
  writeFileSync(file+'.sha256',sha256+'  '+name+'\n');
  console.log(JSON.stringify({file,sha256,release}));
  return file;
 }finally{rmSync(tmp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await packageLinux();
