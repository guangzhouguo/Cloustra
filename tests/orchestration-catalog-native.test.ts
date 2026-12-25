import {test,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
test('real catalog module contracts execute under native Node TypeScript',()=>{
 const r=spawnSync(process.execPath,['--test','tests/code-catalog/plan.test.mjs','tests/code-catalog/canonical.test.mjs','tests/code-catalog/bounds-plan.test.mjs','tests/code-catalog/bounds-canonical.test.mjs','tests/code-catalog/audit.test.mjs'],{encoding:'utf8',timeout:15000});expect(r.status,r.stdout+'\n'+r.stderr).toBe(0);
},20000);
