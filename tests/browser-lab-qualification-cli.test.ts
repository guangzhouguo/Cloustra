import {expect,it} from 'vitest';import {spawnSync} from 'node:child_process';
it('the qualification CLI rejects ambiguous or unknown modes before launching a browser',()=>{const r=spawnSync(process.execPath,['experiments/remote-browser/qualify.mjs','--unknown'],{encoding:'utf8'});expect(r.status).toBe(2);expect(r.stderr).toContain('Usage:');expect(r.stdout).toBe('');});
