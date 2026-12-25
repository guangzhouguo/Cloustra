import {expect,test} from 'vitest';
import {spawnSync} from 'node:child_process';

test('P21 frozen remote file regressions run against the current production source',()=>{
  const result=spawnSync(process.execPath,['--test','--experimental-test-isolation=none','tests/code-remote-files/links.test.mjs','tests/code-remote-files/download.test.mjs'],{encoding:'utf8',timeout:15000});
  expect(result.status,result.stdout+result.stderr).toBe(0);
});
