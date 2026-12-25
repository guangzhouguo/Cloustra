import {build} from 'vite';
import {copyFileSync,chmodSync,mkdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
const root=dirname(dirname(fileURLToPath(import.meta.url))),args=process.argv.slice(2);
let platform=process.platform,arch=process.arch;
for(let i=0;i<args.length;i+=2){if(args[i]==='--platform')platform=args[i+1];else if(args[i]==='--arch')arch=args[i+1];else throw Error('Usage: --platform linux|darwin|win32 --arch x64|arm64');}
if(!['linux','darwin','win32'].includes(platform)||!['x64','arm64'].includes(arch))throw Error('Unsupported sync client target');
process.chdir(root);const generated=join(root,'native/sync-desktop/generated');mkdirSync(generated,{recursive:true});
await build({configFile:false,logLevel:'warn',build:{target:'node24',minify:false,emptyOutDir:true,outDir:generated,lib:{entry:join(root,'src/server/file-sync-manager.ts'),formats:['es'],fileName:()=> 'sync-manager.mjs'},rollupOptions:{external:id=>id.startsWith('node:')}}});
copyFileSync(join(root,'native/desktop/appearance.css'),join(generated,'appearance.css'));
copyFileSync(join(root,'native/branding/cloustra-octopus.png'),join(root,'native/sync-desktop/icon.png'));
const {packager}=await import('../native/desktop/node_modules/@electron/packager/dist/index.js');
const {version}=JSON.parse(readFileSync('native/sync-desktop/package.json','utf8'));
const {devDependencies}=JSON.parse(readFileSync('native/desktop/package.json','utf8'));
const checksums=JSON.parse(readFileSync('native/desktop/node_modules/electron/checksums.json','utf8'));
const paths=await packager({dir:'native/sync-desktop',name:'Cloustra Sync Development',executableName:'CloustraSync',appBundleId:'local.cloustra.sync.development',appVersion:version,platform,arch,electronVersion:devDependencies.electron,download:{checksums},out:'.local/sync-desktop-build',overwrite:true,asar:true,prune:true,...(process.env.BUTLER_ELECTRON_ZIP_DIR?{electronZipDir:process.env.BUTLER_ELECTRON_ZIP_DIR}:{}),ignore:[/^\/\.gitignore$/,/^\/README\.md$/]});
for(const path of paths){
 if(platform==='linux'){
  const launcher=join(path,'CloustraSync.sh');
  copyFileSync(join(root,'native/sync-desktop/launch.sh'),launcher);
  chmodSync(launcher,0o755);
 }
 console.log(path);
}
