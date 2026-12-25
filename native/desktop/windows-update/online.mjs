import {execFile} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm} from '../updates/raw-fs.mjs';
import {newerWindowsVersion,secureDirectory,updateDirectory,verifyManifest} from '../generated/windows-update-files.mjs';
import {pendingWindowsUpdate,startPreparedWindowsUpdate} from './controller.mjs';

const run = promisify(execFile);

// The shared stable downloader has verified the installer signature and digest.
// Its first-install path must never run over the live installation. Stage only
// into a fresh private directory, then give the signed inventory to the current
// version's transaction engine for verification, backup, restart and rollback.
export async function installWindowsOnline({app,host,dialog,getBrowser,window,installer,manifestPath}) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || host.channel !== 'stable'
    || !isAbsolute(installer) || !isAbsolute(manifestPath)) throw Error('Invalid Windows update.');
  const publicKey = await readFile(join(host.root,'../cloustra-windows-update-public.pem'));
  const manifest = verifyManifest(JSON.parse(await readFile(manifestPath,'utf8')),publicKey,'stable');
  if (!newerWindowsVersion(manifest.version,app.getVersion())) throw Error('Unexpected Windows version.');
  if (window.isDestroyed()) return;
  const updates = updateDirectory(host.dataDir);
  secureDirectory(updates);
  const staging = await mkdtemp(join(updates,'incoming-'));
  let config;
  try {
    const payload = join(staging,'Cloustra-Update-Payload');
    const options = {cwd:staging, windowsHide:true, timeout:15*60_000, env:{...process.env}};
    for (const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE']) delete options.env[key];
    await run(installer,['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/CLOUSTRA_STAGE=1','/DIR='+payload],options);
    if (window.isDestroyed()) return;
    const {stdout} = await run(host.node,[join(host.root,'runtime/prepare-online.mjs'),payload,manifestPath,
      host.dataDir,app.getPath('userData'),host.homeURL],options);
    config = await pendingWindowsUpdate(host);
    if (!config || config.id !== stdout.trim() || config.newBuild !== manifest.buildId || config.channel !== 'stable') {
      throw Error('Windows update changed while staging.');
    }
  } finally {
    await rm(staging,{force:true,recursive:true,maxRetries:3});
  }
  if (!window.isDestroyed()) await startPreparedWindowsUpdate({app,dialog,getBrowser,window,config});
}
