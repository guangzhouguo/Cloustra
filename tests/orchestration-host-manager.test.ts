import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const roots:string[]=[];
function run(body:string){const dir=mkdtempSync(join(tmpdir(),'butler-host-'));roots.push(dir);const r=spawnSync(process.execPath,['--input-type=module','-e',`import {DatabaseSync} from 'node:sqlite';import assert from 'node:assert/strict';import {mkdirSync,writeFileSync,readFileSync,chmodSync,symlinkSync} from 'node:fs';import {join} from 'node:path';import * as host from ${JSON.stringify(new URL('../scripts/orchestration-host.mjs',import.meta.url).href)};const dir=${JSON.stringify(dir)};${body}`],{encoding:'utf8'});expect(r.stderr+r.stdout).not.toContain('AssertionError');expect(r.status,r.stderr+r.stdout).toBe(0);}
afterEach(()=>{for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true});});
describe('managed host lifecycle boundaries',()=>{
 it('refuses a symlink inside the data inventory',()=>run(`symlinkSync('/does/not/exist',join(dir,'bad'));assert.throws(()=>host.scanManagedData(dir),{code:'HOST_PATH_SYMLINK'});`));
 it('rejects a typo before creating control or touching host data',()=>{const r=spawnSync(process.execPath,['scripts/orchestration-host.mjs','init','--control','/does/not/exist','--enabel'],{cwd:resolve('.'),encoding:'utf8'});expect(r.status).toBe(1);expect(r.stderr).toContain('HOST_ARGUMENTS_INVALID');});
});
