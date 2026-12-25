import {test,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
test('native immutable delivery contracts and host recovery pass',()=>{
 const r=spawnSync(process.execPath,['--test','tests/code-delivery/plan.test.mjs','tests/code-delivery/receipt.test.mjs','tests/code-delivery/host.test.mjs','tests/code-delivery/audit.test.mjs'],{cwd:resolve('.'),encoding:'utf8',timeout:40000});
 expect(r.status,r.stdout+'\n'+r.stderr).toBe(0);
},45000);
