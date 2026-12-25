import {createHash} from 'node:crypto';
import {copyFile,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile),digest=value=>createHash('sha256').update(value).digest('hex');
// ASAR matches absolute paths without dot:true. A basename pattern keeps the
// executable unpacked even when the build is under .local or another dot path.
export function desktopAsarOptions(){return {unpack:'space-file-io'};}
export const fixedBootstrapFiles=['bootstrap.mjs','updates/runtime.mjs','updates/delta.mjs','updates/raw-fs.mjs','updates/probe-config.mjs','updates/startup-events.mjs','updates/fuse-policy.mjs','updates/manager.mjs','updates/transaction.mjs','updates/prepare-runtime.mjs','updates/signing.mjs','updates/worker.mjs','cli.mjs','butler-browser','updates/swap.c'];
export async function dependencyFingerprint(path){
 const lock=JSON.parse(await readFile(path));delete lock.name;delete lock.version;
 if(lock.packages?.['']){delete lock.packages[''].name;delete lock.packages[''].version;}
 return digest(JSON.stringify(lock));
}
export async function createBootstrapDescriptor({root,node}){
 const hash=createHash('sha256');for(const path of fixedBootstrapFiles){hash.update(path+'\0');hash.update(await readFile(join(root,'native/desktop',path)));}
 const pkg=JSON.parse(await readFile(join(root,'native/desktop/package.json'))),electron=pkg.devDependencies?.electron;
 if(!/^\d+\.\d+\.\d+$/.test(electron??''))throw Error('Fixed Electron version required');
 const env={...process.env};delete env.NODE_OPTIONS;delete env.NODE_PATH;delete env.ELECTRON_RUN_AS_NODE;
 const {stdout}=await run(node,['-p','process.versions.node.split(".")[0]'],{env,timeout:5000});
 return {format:'cloustra-fixed-shell-v1',compatibility:{electron,nodeMajor:Number(stdout.trim()),dependencies:await dependencyFingerprint(join(root,'package-lock.json')),nativeDependencies:await dependencyFingerprint(join(root,'native/desktop/package-lock.json')),bootstrap:hash.digest('hex'),recoveryProtocol:1}};
}
// Electron reads the packaged app's version independently of its Info.plist.
export async function stampDesktopPackage(directory,version){
 const path=join(directory,'package.json');
 const pkg=JSON.parse(await readFile(path));
 await writeFile(path,JSON.stringify({...pkg,version},null,2)+'\n');
}
export async function writeLinuxRuntimeResources(resources,{version,buildId,revision},electron){
 // GTK reads a real file path and cannot resolve Electron's virtual app.asar paths.
 await copyFile(new URL('../native/desktop/octopus.png',import.meta.url),join(resources,'octopus.png'));
 await writeFile(join(resources,'cloustra-runtime.json'),JSON.stringify({version,buildId,revision,electron,platform:'linux',arch:process.arch}));
}
export async function runtimeReleaseInfo({root,resources}){
 const release=JSON.parse(await readFile(join(root,'dist/server/release-info.json')));
 return {version:release.version,buildId:release.buildId,runtimeBuildId:'development-runtime-'+digest(await readFile(join(resources,'app.asar'))).slice(0,20)};
}
