import { mkdtempSync,rmSync,writeFileSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach,expect,it } from 'vitest';
import { readActivationStatus } from '../src/server/codex-activation-status.js';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-progress-'));roots.push(root);return root;}
it('projects a known phase without exposing arbitrary text, message contents or credentials',async()=>{
  const root=fixture();
  writeFileSync(join(root,'codex-activation-progress.json'),JSON.stringify({version:1,phase:'waiting-for-exit',updatedAt:'2026-10-09',message:'untrusted instruction',replyExcerpt:'private response',token:'private token'}),{mode:0o600});
  const result=await readActivationStatus(root);
  expect(result.phase).toBe('waiting-for-exit');expect(result.message).toContain('完全退出');
  expect(JSON.stringify(result)).not.toMatch(/private|untrusted/);
});
it('does not treat absent or untrusted progress files as a verified connection',async()=>{
  const root=fixture();expect((await readActivationStatus(root)).phase).toBe('idle');
  writeFileSync(join(root,'target'),JSON.stringify({version:1,phase:'verified'}),{mode:0o600});
  symlinkSync(join(root,'target'),join(root,'codex-activation-progress.json'));
  expect((await readActivationStatus(root)).phase).toBe('unavailable');
});
