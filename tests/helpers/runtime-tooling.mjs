import {copyFileSync,mkdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const source=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
/** Keep subprocess fixtures faithful to the runtime tooling's local imports. */
export function stageRuntimeTooling(root){
 for(const file of ['native/desktop/updates/independent-process.mjs','src/shared/private-files.mjs','src/shared/desktop-update-work.mjs','scripts/lib/windows-process.mjs']){
  const target=join(root,file);mkdirSync(dirname(target),{recursive:true});copyFileSync(join(source,file),target);
 }
}
