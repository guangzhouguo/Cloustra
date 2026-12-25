// Launch the actual packaged Electron shell with an isolated profile. The long
// transaction path reproduces real updater paths beyond macOS's socket limit.
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {applicationExecutable,desktopEnvironment} from '../native/desktop/updates/layout.mjs';
const [appInput,rootInput,...extra]=process.argv.slice(2);
if(!appInput||!rootInput||extra.length)throw Error('Usage: unified-shell-smoke.mjs APP ROOT');
const directory=await realpath(await mkdtemp(join(tmpdir(),'cloustra-packaged-shell-smoke-'+'long-'.repeat(16))));
try{
 const config=join(directory,'config.json'),appPath=await realpath(resolve(appInput));
 assert.ok(Buffer.byteLength(join(directory,'smoke-profile/control.sock'))>104);
 await writeFile(config,JSON.stringify({appPath,root:await realpath(resolve(rootInput))}),{mode:0o600});
 const env=desktopEnvironment();
 await promisify(execFile)(applicationExecutable(appPath),['--cloustra-update-smoke='+config],{env,timeout:30000,maxBuffer:1024*1024});
 console.log(JSON.stringify({packagedShellSmoke:'passed',longTransactionPath:true}));
}finally{await rm(directory,{recursive:true,force:true});}
