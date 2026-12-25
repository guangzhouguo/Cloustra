import {cpSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {assertDevelopmentBuild,assertStablePackage} from './release-lib.mjs';
import {windowsProduct} from '../native/desktop/windows-product.mjs';
import {bootstrapWindows,pythonRoot} from './bootstrap-windows.mjs';
import {applicationFiles,assertDirectArtifacts,assertFileSearchRuntime} from './build-portable.mjs';
import {prepareWindowsDependencies} from './prepare-windows-dependencies.mjs';
import {bootstrapWindowsGit} from './bootstrap-windows-git.mjs';
import {prepareWindowsSigningRequest,signWindowsPackage,writeWindowsArchives} from './windows-update-package.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export async function packageWindows(){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('Build this package on Windows x64');
 const stable=process.argv.includes('--stable');
 const external=process.argv.includes('--external-signing');
 if(external&&(!stable||process.argv.includes('--resume')))throw Error('External Windows signing requires a fresh stable package.');
 const release=stable?assertStablePackage(root):assertDevelopmentBuild(root);
 const product=windowsProduct(release.channel);
 const origin=process.argv.find(arg=>arg.startsWith('--account-origin='))?.slice('--account-origin='.length)??(stable?'https://124.222.223.85':undefined);
 if(origin!==undefined){
  const parsed=new URL(origin);
  if(parsed.protocol!=='https:'||parsed.origin!==origin||parsed.username||parsed.password)throw Error('Expected a canonical HTTPS account origin.');
 }
 const out=join(root,'.local/windows-build',release.buildId);const resume=process.argv.includes('--resume');if(existsSync(out)&&!resume)throw Error('This build already has a package; keep it or make a new build');
 const appDirectory=join(out,product.name+'-win32-x64');
 if(resume){const staged=JSON.parse(readFileSync(join(appDirectory,'resources/host/dist/server/release-info.json'),'utf8'));if(staged.buildId!==release.buildId)throw Error('Resume build identity mismatch');}
 await bootstrapWindows();
 const icon=join(out,'cloustra.ico');
 mkdirSync(out,{recursive:true});
 copyFileSync(join(root,'native/branding/Cloustra.ico'),icon);
 execFileSync(process.execPath,[join(root,'scripts/prepare-desktop-browser.mjs')],{cwd:root,stdio:'inherit',windowsHide:true});
 const {packager}=await import('../native/desktop/node_modules/@electron/packager/dist/index.js');
 const {devDependencies}=JSON.parse(readFileSync(join(root,'native/desktop/package.json'),'utf8'));
 const {version}=release;
 const electronRoot=join(root,'native/desktop/node_modules/electron');
 if(JSON.parse(readFileSync(join(electronRoot,'package.json'),'utf8')).version!==devDependencies.electron)throw Error('Installed Electron does not match the pinned desktop version');
 // The pinned npm package includes official release checksums. Validate the
 // cached archive against these instead of fetching SHASUMS on every rebuild.
 const checksums=JSON.parse(readFileSync(join(electronRoot,'checksums.json'),'utf8'));
 const cacheRoot=process.env.CLOUSTRA_ELECTRON_CACHE;
 const paths=resume?[appDirectory]:await packager({dir:join(root,'native/desktop'),name:product.name,executableName:'Cloustra',appVersion:version,platform:'win32',arch:'x64',electronVersion:devDependencies.electron,download:{checksums,...(cacheRoot?{cacheRoot}:{})},out,asar:true,prune:true,overwrite:false,ignore:[/^\/test($|\/)/,/^\/transport-entry\.ts$/,/\.d\.mts$/,/^\/\.gitignore$/],win32metadata:{CompanyName:'Cloustra',FileDescription:product.title,ProductName:product.name},
  icon,extraResource:[icon],
  afterCopy:[async ({buildPath})=>{
   const file=join(buildPath,'package.json'),metadata=JSON.parse(readFileSync(file,'utf8'));
   writeFileSync(file,JSON.stringify({...metadata,main:'windows-bootstrap.mjs',productName:product.name,version,description:product.title},null,2));
  }]});
 const directory=paths[0],host=join(directory,'resources/host');mkdirSync(host,{recursive:true});
 for(const path of ['dist/client','dist/server','dist/chrome-extension'])cpSync(join(root,path),join(host,path),{recursive:true});
 // Runtime-only code: no checkout, tests, .local, account state or credentials.
 const runtimeScripts=[...applicationFiles.filter(path=>path.startsWith('scripts/')&&!path.endsWith('.sh')),'scripts/service-start.mjs'];
 for(const path of runtimeScripts){mkdirSync(dirname(join(host,path)),{recursive:true});copyFileSync(join(root,path),join(host,path));}
 mkdirSync(join(host,'native/desktop/updates'),{recursive:true});
 copyFileSync(join(root,'native/desktop/updates/independent-process.mjs'),join(host,'native/desktop/updates/independent-process.mjs'));
 mkdirSync(join(host,'src/shared'),{recursive:true});copyFileSync(join(root,'src/shared/private-files.mjs'),join(host,'src/shared/private-files.mjs'));
 if(release.channel==='development')copyFileSync(join(root,'dist/server/shared/windows-private-acl.cjs'),join(host,'src/shared/windows-private-acl.cjs'));
 copyFileSync(join(root,'package-lock.json'),join(host,'package-lock.json'));
 const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));delete pkg.devDependencies;delete pkg.scripts;
 writeFileSync(join(host,'package.json'),JSON.stringify(pkg,null,2));
 const npm=process.env.npm_execpath??process.argv.find(value=>value.startsWith('--npm-cli='))?.slice('--npm-cli='.length);
 if(!npm||!existsSync(npm))throw Error('Run with npm run package:windows, or pass --npm-cli=<npm-cli.js>');
 execFileSync(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:host,stdio:'inherit',windowsHide:true});
 const platformDir=join(host,'native/windows');
 mkdirSync(platformDir,{recursive:true});
 for(const filename of ['package.json','package-lock.json'])copyFileSync(join(root,'native/windows',filename),join(platformDir,filename));
 execFileSync(process.execPath,[npm,'ci','--omit=optional','--ignore-scripts','--no-audit','--no-fund'],{cwd:platformDir,stdio:'inherit',windowsHide:true});
 prepareWindowsDependencies(host);
 assertDirectArtifacts(host,process.platform,process.arch);
 assertFileSearchRuntime(host,process.platform,process.arch);
 mkdirSync(join(host,'runtime'),{recursive:true});copyFileSync(process.execPath,join(host,'runtime/node.exe'));cpSync(pythonRoot,join(host,'runtime/python'),{recursive:true});
 if(stable){
  for(const name of ['transaction','worker']){
   const file='windows-update-'+name+'.mjs';
   copyFileSync(join(root,'native/desktop/generated',file),join(host,'runtime',file));
  }
  copyFileSync(join(root,'scripts/windows/prepare-online.mjs'),join(host,'runtime/prepare-online.mjs'));
 }
 cpSync(bootstrapWindowsGit(root),join(host,'runtime/git'),{recursive:true});
 // Node's license includes its bundled third-party notices.
 const licenseArgs=['--fail','--location','--retry','2','--connect-timeout','15','--max-time','90','--silent','--show-error','--output',join(host,'runtime/NODE-LICENSE.txt')];
 try{execFileSync('curl.exe',[...licenseArgs,`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`],{stdio:'inherit',windowsHide:true});}
 catch{execFileSync('curl.exe',[...licenseArgs,'--header','Accept: application/vnd.github.raw+json',`https://api.github.com/repos/nodejs/node/contents/LICENSE?ref=${process.version}`],{stdio:'inherit',windowsHide:true});}
 writeFileSync(join(host,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:release.channel,buildId:release.buildId}));
 if(origin)writeFileSync(join(directory,'resources/cloustra-account.json'),JSON.stringify({origin}));
 writeFileSync(join(directory,'resources/cloustra-host.json'),JSON.stringify({layout:'windows-resources-v1',channel:release.channel}));
 copyFileSync(join(root,'scripts/windows/Install.ps1'),join(directory,'Install.ps1'));
 writeFileSync(join(directory,'Install.cmd'),'@echo off\r\npowershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install.ps1"\r\npause\r\n');
 copyFileSync(join(root,'docs/install',stable?'windows-stable.md':'windows-user.md'),join(directory,'README-Windows.md'));
 const result={format:1,platform:'win32',arch:'x64',minimumWindows:'10',release,node:process.version,entry:'Cloustra.exe',python:JSON.parse(execFileSync(join(host,'runtime/python/python.exe'),['-c','import sys,json;print(json.dumps(sys.version.split()[0]))'],{encoding:'utf8',windowsHide:true}))};
 writeFileSync(join(directory,'windows-build.json'),JSON.stringify(result,null,2));
 // Exercise the copied payload before signing. A resumed package may contain
 // different dependencies from those used to build its sealed server.
 const checkDir=mkdtempSync(join(tmpdir(),'cloustra-win-documents-'));
 try{
  const {checkDesktopDocuments}=await import(pathToFileURL(join(host,'dist/server/server/desktop-document-setup.js')));
  const status=await checkDesktopDocuments(host,checkDir);
  if(!status.documents||!status.layeredImages)throw Error('PDF 或图片组件验证失败。PDF or image validation failed.');
 }finally{rmSync(checkDir,{recursive:true,force:true});}
 if(external){
  const payload=await prepareWindowsSigningRequest(directory,release,version);
  console.log(JSON.stringify({directory,payload,buildId:release.buildId}));return {directory,payload};
 }
 await signWindowsPackage(root,directory,release,version);
 const {archive,updateArchive}=writeWindowsArchives(directory,out);
 console.log(JSON.stringify({directory,archive,updateArchive,buildId:release.buildId}));return {directory,archive,updateArchive};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))packageWindows().catch(error=>{console.error(error.message);process.exitCode=1;});
