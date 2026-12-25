// Runs under the installed Node runtime, not Electron's virtual ASAR filesystem.
// The packaged helper imports only its adjacent, prebundled transaction engine.
import {join, resolve} from 'node:path';
import {prepareWindowsUpdate} from './windows-update-transaction.mjs';

const [packageDirectory, manifestPath, dataDir, profile, origin, ...extra] = process.argv.slice(2);
if (process.platform !== 'win32' || process.arch !== 'x64' || !origin || extra.length) {
  throw Error('Expected a Windows x64 update, user paths and local origin.');
}
const config = await prepareWindowsUpdate({
  install: resolve(import.meta.dirname, '../../..'), expectedChannel: 'stable',
  packageDirectory, manifestPath, dataDir, profile, origin,
  workerPath: join(import.meta.dirname, 'windows-update-worker.mjs'),
});
console.log(config.id);
