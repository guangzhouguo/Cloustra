#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {assertStablePackage,assertDevelopmentBuild} from './release-lib.mjs';
import {packageProductOptions,readPackageProduct,writePackageProduct} from './product-package-lib.mjs';
import {assertDocumentEngine} from './stage-document-engine.mjs';
import {stageBundledDocuments} from './bundled-documents.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const nodeVersion='22.23.3';
const nodeChecksums={
  'darwin-arm64':'3f1cf157479c1480352083105e13faf9d008ede98e7e157746b6df940d197b94',
  'darwin-x64':'8a677b0219178efd6eb0e475457c4afb452b521a92f6e67845a73bd85727f2a8',
  'linux-arm64':'5ced2d48d1d7198739b7f86804de0171aefb6823b684b12341d3321afc3cb0b2',
  'linux-x64':'1084aa36196bba4c3a5e69a1ee388a6e4ff729dad09445fbcd434b28fe3c24af',
};
export const applicationFiles=['package.json','package-lock.json','dist/client','dist/server','dist/chrome-extension',
  'native/desktop/updates/independent-process.mjs','scripts/lib/windows-process.mjs',
  'scripts/install-chrome-bridge.mjs','scripts/chrome-bridge-setup.mjs',
  'scripts/lifecycle.mjs','scripts/release-lib.mjs','scripts/product-release-lib.mjs','scripts/product-package-lib.mjs','scripts/restart-after-setup.mjs','scripts/portable.sh','scripts/portable-environment.mjs','scripts/cloud-inbox-login.mjs','scripts/codex-shared-session.mjs',
  'scripts/host-setup.mjs','scripts/codex-discovery.mjs','scripts/desktop-update.mjs','scripts/desktop-update-lib.mjs','scripts/desktop-update-agent.mjs',
  'scripts/codex-connection-install.mjs','scripts/codex-connection-paths.mjs',
  'scripts/uw-document-worker.py','scripts/uw-office-worker.py','scripts/paint-patch.py','scripts/paint_layered.py','scripts/pdf-preview-worker.py',
  'scripts/notability/worker.py','scripts/notability/ntb.py','scripts/notability/INKTEROP-LICENSE','scripts/notability/UPSTREAM.md'];
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function run(command,args,options={}) {
  const result=spawnSync(command,args,{stdio:'inherit',...options});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`${command} exited ${result.status}`);
}
function safeCopy(source,destination) {
  if(source.endsWith('.map'))throw Error(`Source map is not allowed in application payload: ${source}`);
  if(/\.(?:sqlite3?(?:-(?:wal|shm|journal))?|keychain(?:-db)?)$/.test(basename(source))||/^(?:credentials|computer-enrollment|mobile-access|public-access)\.json$/.test(basename(source)))throw Error(`Private file in application payload: ${source}`);
  if(/^(?:\.env(?:\..*)?|\.local|\.codex|\.git|id_rsa|id_ed25519|cloud-inbox\.json|computer-admin\.json|public-entry\.json|desktop-updates-(?:app\.pem|token|github-app\.json))$/.test(basename(source)))throw Error(`Private file in application payload: ${source}`);
  const stat=lstatSync(source);
  if(stat.isSymbolicLink())throw Error(`Application symlink is not allowed: ${source}`);
  if(stat.isDirectory()){
    mkdirSync(destination,{recursive:true});
    for(const name of readdirSync(source).sort())safeCopy(join(source,name),join(destination,name));
  }else if(stat.isFile()){
    mkdirSync(dirname(destination),{recursive:true});cpSync(source,destination);
  }else throw Error(`Unsupported payload type: ${source}`);
}
export function stageApplication(source,destination) {
  for(const file of applicationFiles)safeCopy(join(source,file),join(destination,file));
  // The sealed server already includes this module. Keep the standalone launchers
  // relocatable without copying a second copy under a top-level source directory.
  const shared=join(destination,'dist/server/shared/private-files.mjs');
  if(!existsSync(shared))throw Error('Missing bundled private file helper');
  for(const helper of ['lifecycle.mjs','host-setup.mjs','release-lib.mjs','lib/windows-process.mjs']){
    const file=join(destination,'scripts',helper);
    const target=relative(dirname(file),shared).replaceAll('\\','/');
    const original=readFileSync(file,'utf8');
    const updated=original.replace(/(['"])(?:\.\.\/)+src\/shared\/private-files\.mjs\1/g,`'${target}'`);
    if(updated===original)throw Error('Missing runtime import in '+helper);
    writeFileSync(file,updated);
  }
  safeCopy(join(source,'docs/install/portable.md'),join(destination,'INSTALL.md'));
  safeCopy(join(source,'docs/linux-codex-setup.md'),join(destination,'LINUX-CODEX.md'));
  for(const [name,action,note] of [
    ['连接日常 Chrome.command','chrome-connect','仅注册本机桥接，随后在日常 Chrome 中一次加载扩展；不复制 Chrome 登录。'],
    ['准备 Codex 会话同步.command','codex-prepare','保持 Codex 正常运行；本步骤仅读取本机启动选项。'],
    ['启用 Codex 会话同步.command','codex-start','启用自动连接后，完成任务并正常退出、重新打开 Codex 一次。'],
    ['恢复 Codex 普通启动.command','codex-stop','请先保存任务并完全退出 Codex。停止后请从应用程序正常打开 Codex。'],
  ])writeFileSync(join(destination,name),`#!/bin/sh\nset -eu\nbutler_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\necho '${note}'\n/bin/sh "$butler_dir/scripts/portable.sh" ${action}\nif [ -t 0 ]; then printf '\n按回车关闭。'; read -r butler_done; fi\n`,{mode:0o755});
}
export function verifyNodeArchive(file,platform,arch) {
  const expected=nodeChecksums[`${platform}-${arch}`];
  if(!expected||hash(file)!==expected)throw Error(`Node archive checksum mismatch for ${platform}-${arch}`);
  return expected;
}
function runtime(payload,platform,arch,cache) {
  const macArm=platform==='darwin'&&arch==='arm64';
  const version=macArm?'24.19.0':nodeVersion;
  const filename=`node-v${version}-${platform}-${arch}.tar.${macArm?'xz':'gz'}`, archive=join(cache,filename);
  mkdirSync(cache,{recursive:true});
  if(!existsSync(archive)){
    const partial=archive+'.part';
    run('curl',['--fail','--location','--proto','=https','--tlsv1.2','--retry','2','--output',partial,`https://nodejs.org/dist/v${version}/${filename}`]);
    verifyNodeArchive(partial,platform,arch);renameSync(partial,archive);
  }
  verifyNodeArchive(archive,platform,arch);
  const temporary=mkdtempSync(join(tmpdir(),'butler-node-'));
  try {
    run('tar',['-xf',archive,'-C',temporary]);
    const extracted=join(temporary,`node-v${version}-${platform}-${arch}`);
    mkdirSync(join(payload,'runtime/bin'),{recursive:true});
    cpSync(join(extracted,'bin/node'),join(payload,'runtime/bin/node'));chmodSync(join(payload,'runtime/bin/node'),0o755);
    for(const name of ['LICENSE','README.md','CHANGELOG.md'])cpSync(join(extracted,name),join(payload,'runtime',name));
  }finally{rmSync(temporary,{recursive:true,force:true});}
  return {version,url:`https://nodejs.org/dist/v${version}/${filename}`,sha256:nodeChecksums[`${platform}-${arch}`]};
}
// Optional npm platform packages are mandatory in a distributable direct-capable payload.
// Runtime failure still stays isolated in the child if a user's installation loses the addon.
export function assertDirectArtifacts(payload,platform,arch) {
  const abi=platform==='linux'?'-gnu':platform==='win32'?'-msvc':'';
  const target=`${platform}-${arch}${abi}`;
  const native=`node_modules/@node-datachannel/${target}/node_datachannel.node`;
  for(const file of ['server/direct-worker.js','server/direct-worker-port.js','server/direct-config.js','shared/direct-protocol.js','shared/direct-frames.js','shared/private-files.mjs'].map(name=>`dist/server/${name}`).concat([
    'node_modules/node-datachannel/dist/esm/lib/index.mjs','node_modules/node-datachannel/LICENSE',native,
  ]))if(!existsSync(join(payload,file))||!lstatSync(join(payload,file)).isFile())throw Error(`Missing direct runtime artifact: ${file}`);
  return native;
}
export function assertDailyChromeArtifacts(payload){for(const file of ['dist/chrome-extension/background.js','dist/chrome-extension/popup.js','dist/chrome-extension/popup.html','dist/chrome-extension/manifest.json','dist/chrome-extension/build.json','dist/server/server/browser/daily-chrome/native-host.js','dist/server/server/browser/daily-chrome/native-host-entry.js','scripts/install-chrome-bridge.mjs','scripts/chrome-bridge-setup.mjs'])if(!existsSync(join(payload,file))||!lstatSync(join(payload,file)).isFile())throw Error(`Missing daily Chrome runtime artifact: ${file}`);}
// Check the target files without loading foreign native modules on the packaging host.
export function assertFileSearchRuntime(payload,platform,arch) {
  const requireFile=path=>{
    if (!existsSync(join(payload,path)) || !lstatSync(join(payload,path)).isFile()) throw Error('Missing bundled file search dependency: '+path);
  };
  for (const file of ['server/file-search-spotlight.js','server/file-search-builtin-index.js','server/file-search-pdf-worker.js','server/file-search-embedded-worker.js']) {
    requireFile('dist/server/'+file);
  }
  for (const file of ['legacy/build/pdf.mjs','legacy/build/pdf.worker.mjs','cmaps/78-EUC-H.bcmap','standard_fonts/LiberationSans-Regular.ttf']) {
    requireFile('node_modules/pdfjs-dist/'+file);
  }
  const suffix=platform==='win32' ? '-msvc' : platform==='linux' ? '-gnu' : '';
  const canvas='node_modules/@napi-rs/canvas-'+platform+'-'+arch+suffix;
  requireFile(canvas+'/'+JSON.parse(readFileSync(join(payload,canvas,'package.json'),'utf8')).main);
  for (const pkg of ['@img/sharp-'+platform+'-'+arch, ...(platform==='linux' ? [] : ['@koromix/koffi-'+platform+'-'+arch])]) {
    const directory='node_modules/'+pkg;
    if (!readdirSync(join(payload,directory),{recursive:true}).some(name=>name.endsWith('.node') && lstatSync(join(payload,directory,name)).isFile())) {
      throw Error('Missing bundled file search addon: '+pkg);
    }
  }
}

export function installDependencies(payload,platform,arch) {
  // npm's OS/CPU/libc filters install target prebuilds even on a different host.
  // Install scripts are disabled; all native runtime packages ship their prebuilds.
  run('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund',`--os=${platform}`,`--cpu=${arch}`,'--libc=glibc'],{cwd:payload});
  const pty=join(payload,'node_modules/node-pty/prebuilds');
  for(const target of readdirSync(pty))if(target!==`${platform}-${arch}`)rmSync(join(pty,target),{recursive:true,force:true});
  const helper=join(pty,`${platform}-${arch}/spawn-helper`);if(existsSync(helper))chmodSync(helper,0o755);
  for(const filename of [`node_modules/@img/sharp-${platform}-${arch}/package.json`,`node_modules/@deepseek-ai/node-addon-system-${platform}-${arch}/package.json`,`node_modules/node-pty/prebuilds/${platform}-${arch}/pty.node`]){
    if(!existsSync(join(payload,filename)))throw Error(`Missing target native dependency: ${filename}`);
  }
  assertDirectArtifacts(payload,platform,arch);
  assertFileSearchRuntime(payload,platform,arch);
  const packageFile=join(payload,'package.json'), pkg=JSON.parse(readFileSync(packageFile,'utf8'));
  delete pkg.devDependencies;delete pkg.scripts;writeFileSync(packageFile,JSON.stringify(pkg,null,2)+'\n');
  // Published dependency source maps are unnecessary for execution. Do not
  // follow links while trimming the private staged dependency tree.
  const trimMaps=directory=>{for(const name of readdirSync(directory)){const file=join(directory,name),stat=lstatSync(file);if(stat.isSymbolicLink())continue;if(stat.isDirectory())trimMaps(file);else if(name.endsWith('.map'))rmSync(file);}};
  trimMaps(join(payload,'node_modules'));
}
function inventory(directory) {
  const files=[];
  function walk(current) {
    for(const name of readdirSync(current).sort()){
      const file=join(current,name),path=relative(directory,file),stat=lstatSync(file);
      if(stat.isSymbolicLink()){
        const target=readlinkSync(file),resolved=relative(directory,realpathSync(file));
        if(isAbsolute(target)||resolved==='..'||resolved.startsWith('../'))throw Error(`Escaping package symlink: ${path}`);
        files.push({path,link:target});
      }else if(stat.isDirectory())walk(file);
      else if(stat.isFile())files.push({path,size:stat.size,sha256:hash(file)});
      else throw Error(`Unsupported file type in package: ${path}`);
    }
  }
  walk(directory);return files;
}
export function packageDataDirectory(platform,development) {
  return platform==='darwin'?`~/Library/Application Support/${development?'Mac Butler Dev':'Mac Butler'}`:`\${XDG_DATA_HOME:-~/.local/share}/${development?'mac-butler-development':'mac-butler'}`;
}
export function validatePortableBuild(source,development=false){
  if(!development)return assertStablePackage(source);
  const release=assertDevelopmentBuild(source);
  const git=args=>{const result=spawnSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']});if(result.status!==0)throw Error('Development packaging requires a source checkout');return result.stdout.trim();};
  if(git(['status','--porcelain','--untracked-files=normal']))throw Error('Development packaging requires a clean source checkout');
  if(git(['rev-parse','HEAD'])!==release.revision)throw Error('Development package source must match the build revision');
  return release;
}
export async function main(args=process.argv.slice(2)) {
  if(args.includes('--development'))throw Error('旧版独立开发安装包已停用。请按 docs/install/agent-development.md 使用 npm run app:development 构建统一云舱；Linux 需先适配统一应用，不分发旧外壳。');
  if(args.some(arg=>arg==='--office-app'||arg.startsWith('--office-app=')))throw Error('The --office-app option has been retired. Install LibreOfficeKit via Application Center.');
  const productOptions=packageProductOptions(args);
  function value(flag,fallback){const index=args.indexOf(flag);return index===-1?fallback:args[index+1];}
  const platform=value('--platform',process.platform),arch=value('--arch',process.arch);
  if(!nodeChecksums[`${platform}-${arch}`])throw Error('Supported platforms: darwin/linux; architectures: arm64/x64');
  if(platform==='darwin'&&process.platform!=='darwin')throw Error('Build the native macOS shell on macOS.');
  const output=resolve(value('--out',join(root,'output/portable'))), cache=join(homedir(),'.cache/mac-butler-build/node');
  const development=args.includes('--development');
  if(development&&args.includes('--tag'))throw Error('--development cannot be combined with a stable tag');
  if(!args.includes('--skip-build'))run('npm',development?['run','build']:['run','build:stable','--','--tag',value('--tag','')],{cwd:root});
  const release=validatePortableBuild(root,development);
  const product=productOptions?readPackageProduct(root,productOptions):null;
  mkdirSync(output,{recursive:true});
  // Keep staging outside user-visible/synchronised output folders: Finder can
  // attach bundle metadata while a large archive is still being assembled.
  const temporary=realpathSync(mkdtempSync(join(tmpdir(),`mac-butler-package-${platform}-${arch}-`)));
  try {
    const label=platform==='darwin'&&!development?`Cloustra-${release.version}-macOS-${arch}`:`Mac-Butler-${release.version}-${release.buildId}-${platform}-${arch}`, name=platform==='darwin'?'Cloustra.app':`Mac-Butler-${development?'Development-':''}${platform}-${arch}`;
    if(existsSync(join(output,label+'.manifest.json')))throw Error('This immutable package already exists; use another output directory');
    const bundle=join(temporary,name),payload=platform==='darwin'?join(bundle,'Contents/Resources/app'):bundle;
    let origin;
    if(platform==='darwin'){
      const {packageMacDesktop,macAccountOrigin}=await import('./package-mac-stable.mjs');
      origin=macAccountOrigin(args,product);
      await packageMacDesktop({root,bundle,arch,release,origin});
      safeCopy(join(root,'scripts/service-start.mjs'),join(payload,'scripts/service-start.mjs'));
    }
    stageApplication(root,payload);assertDailyChromeArtifacts(payload);
    if(platform==='linux')assertDocumentEngine(payload,'linux-'+arch);
    writePackageProduct(payload,product);
    writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:release.channel,buildId:release.buildId})+'\n');
    const node=runtime(payload,platform,arch,cache);
    installDependencies(payload,platform,arch);
    const documents=platform==='darwin'
      ?await stageBundledDocuments(payload,{platform,arch,cache:join(homedir(),'.cache/mac-butler-build/python'),proxy:value('--build-proxy',undefined)}):null;
    if(platform==='linux'){
      writeFileSync(join(payload,'mac-butler'),'#!/bin/sh\nset -eu\nbutler_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec /bin/sh "$butler_dir/scripts/portable.sh" "${@:-open}"\n',{mode:0o755});
    }
    for(const forbidden of ['.local','.codex','.env','output','src'])if(existsSync(join(payload,forbidden)))throw Error(`Private/unneeded payload: ${forbidden}`);
    if(platform==='darwin'){
      // Copies and extracted third-party runtimes can carry Finder/resource
      // metadata. Clean only this private assembled copy before sealing it.
      const {verifyMacDesktop}=await import('./package-mac-stable.mjs');
      await verifyMacDesktop(bundle,{version:release.version,origin});
      run('/usr/bin/xattr',['-cr',bundle]);
      run('/usr/bin/codesign',['--force','--deep','--sign','-',bundle]);
    }
    const manifest={format:1,fileSearchVersion:1,application:'mac-butler',version:release.version,channel:release.channel,buildId:release.buildId,revision:release.revision,platform,arch,node,bundleName:name,...(origin?{origin}:{}),
      dataDirectory:packageDataDirectory(platform,development),
      dependencyLockSHA256:hash(join(payload,'package-lock.json')),documents,
      optionalTools:documents?['Personal Codex/ChatGPT login','Google Chrome for browser automation']:['Codex login and shared app-server','LibreOffice and bubblewrap for Office PDF previews','Notability converter for .note files'],
      files:inventory(bundle)};
    // Keep the inventory outside the signed app so signatures stay valid.
    const manifestFile=join(output,label+'.manifest.json');writeFileSync(manifestFile,JSON.stringify(manifest,null,2)+'\n');
    const extension=platform==='darwin'?'.zip':'.tar.gz',archive=join(output,label+extension),partial=archive+'.partial';
    rmSync(partial,{force:true});
    if(platform==='darwin')run('/usr/bin/ditto',['-c','-k','--keepParent','--norsrc',bundle,partial]);
    else run('tar',['-czf',partial,'-C',temporary,name],{env:{...process.env,COPYFILE_DISABLE:'1'}});
    renameSync(partial,archive);
    writeFileSync(archive+'.sha256',`${hash(archive)}  ${label}${extension}\n`);
    let diskImage;
    if(platform==='darwin'&&(!development||args.includes('--dmg'))){
      const imageRoot=join(temporary,'disk-image');mkdirSync(imageRoot);
      // Reuse the sealed, metadata-free ZIP payload so both downloads contain
      // exactly the same App. Do not move a Finder-touched staging bundle.
      run('/usr/bin/ditto',['-x','-k',archive,imageRoot]);
      const imageBundle=join(imageRoot,name);
      run('/usr/bin/xattr',['-cr',imageBundle]);
      run('/usr/bin/codesign',['--verify','--deep','--strict',imageBundle]);
      symlinkSync('/Applications',join(imageRoot,'Applications'));
      diskImage=join(output,label+'.dmg');
      run('/usr/bin/hdiutil',['create','-fs','HFS+','-volname','Cloustra','-srcfolder',imageRoot,'-format','UDZO',diskImage]);
      writeFileSync(diskImage+'.sha256',`${hash(diskImage)}  ${label}.dmg\n`);
    }
    console.log(JSON.stringify({archive,manifest:manifestFile,diskImage},null,2));
    return {archive,manifest:manifestFile,diskImage};
  }finally{rmSync(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
