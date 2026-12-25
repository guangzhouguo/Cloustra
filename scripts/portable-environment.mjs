import {dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {readInstallation,readRelease,runtimeEnvironment} from './release-lib.mjs';
import {readPackageProduct} from './product-package-lib.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
try {
  const release=readRelease(join(root,'dist/server'));
  if(JSON.stringify(release)!==JSON.stringify(readRelease(join(root,'dist/client'))))throw Error('Installed client and server builds do not match');
  if(!readInstallation(root,release))throw Error('Installed runtime manifest is missing');
  readPackageProduct(root);
  if(process.env.BUTLER_NATIVE_CHANNEL&&process.env.BUTLER_NATIVE_CHANNEL!==release.channel)throw Error('Native application channel does not match installed runtime');
  const env=runtimeEnvironment(root,release);
  const userHome=process.env.HOME||homedir();
  const fallback=process.platform==='darwin'?join(userHome,'Library/Application Support/Mac Butler'):join(process.env.XDG_DATA_HOME||join(userHome,'.local/share'),'mac-butler');
  const values=[env.MAC_BUTLER_DATA_DIR||fallback,env.MAC_BUTLER_PORT||'4317',release.channel];
  if(values.some(value=>/[\r\n\0]/.test(value)))throw Error('Invalid installed runtime path');
  process.stdout.write(values.join('\n')+'\n');
}catch(error){console.error(error.message);process.exitCode=1;}
