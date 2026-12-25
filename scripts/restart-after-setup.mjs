// Detached helper: give the local HTTP response time to finish before restarting.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const environment={...process.env,MAC_BUTLER_ROOT:root};
delete environment.NODE_OPTIONS;delete environment.NODE_PATH;
await new Promise(resolve=>setTimeout(resolve,1000));
for(const action of ['stop','start']) {
  const result=spawnSync(process.execPath,[resolve(root,'scripts/lifecycle.mjs'),action],{cwd:root,env:environment,stdio:'ignore',windowsHide:true,timeout:30000});
  if(result.error||result.status!==0){process.exitCode=1;break;}
}
