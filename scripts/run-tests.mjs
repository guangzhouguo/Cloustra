import {spawn} from 'node:child_process';
import {lstat,chmod,readdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareLinuxDesktopSandbox} from './linux-desktop-sandbox.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url))),electron=join(root,'native/desktop/node_modules/electron/dist');
const screenshotAcceptance=process.argv[2]==='--screenshots';
if(screenshotAcceptance&&process.platform!=='linux')throw Error('Screenshot acceptance requires Linux and Xvfb.');
// npm can extract a group-writable directory under the caller's umask. Only
// normalize this checkout's owned directory before using the trusted helper.
if(process.platform==='linux'){
 const info=await lstat(electron);
 if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid())throw Error('Test Electron must be an owned project directory');
 if(info.mode&0o022)await chmod(electron,info.mode&0o777&~0o022);
}
const {env}=await prepareLinuxDesktopSandbox(electron);
async function run(args,command=process.execPath){
 const code=await new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:root,env,stdio:'inherit',windowsHide:true});child.once('error',reject);child.once('exit',(code,signal)=>resolve(code??(signal?1:0)));});
 if(code)process.exit(code);
}
await run(['scripts/prepare-desktop-browser.mjs']);
if(screenshotAcceptance){
 // Set the marker inside xvfb-run so neither Electron fixture uses the caller's desktop.
 delete env.WAYLAND_DISPLAY;
 env.XDG_SESSION_TYPE='x11';
 await run([
  '-a','-s','-screen 0 1440x1000x24 -nolisten tcp',
  'sh','-ec','export CLOUSTRA_SCREENSHOT_XVFB="$DISPLAY"; exec "$@"','screenshot-tests',
  process.execPath,'--test','--test-concurrency=1',
  'native/desktop/test/linux-about.test.mjs',
  'native/desktop/test/screenshot-electron.test.mjs',
  'native/desktop/test/system-screenshot-electron.test.mjs',
 ],'xvfb-run');
}else{
 const tests=(await readdir(join(root,'native/desktop/test'))).filter(name=>name.endsWith('.test.mjs')).sort().map(name=>'native/desktop/test/'+name);
 await run(['--test','--test-concurrency=2',...tests,'scripts/build-brain-body.test.mjs','scripts/build-brain-inference.test.mjs']);
 if(process.argv[2]!=='--native')await run(['node_modules/vitest/vitest.mjs','run',...process.argv.slice(2)]);
}
