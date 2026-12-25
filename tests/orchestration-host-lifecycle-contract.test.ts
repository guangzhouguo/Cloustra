import {test,expect} from 'vitest';import {spawnSync} from 'node:child_process';
test('host lifecycle decisions and exact process binding honor the frozen contract',()=>{
 const r=spawnSync(process.execPath,['--test','--experimental-test-isolation=none','tests/code-host-lifecycle/plan.test.mjs','tests/code-host-lifecycle/identity.test.mjs'],{encoding:'utf8',timeout:15000});expect(r.status,r.stdout+r.stderr).toBe(0);
});
