import {test,expect} from 'vitest';
import {spawnSync} from 'node:child_process';
test('repair policy and bounded feedback native contracts',()=>{const r=spawnSync(process.execPath,['--test','tests/code-repair/decision.test.mjs','tests/code-repair/feedback.test.mjs'],{encoding:'utf8',timeout:15000});expect(r.status,r.stdout+r.stderr).toBe(0);});
