import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {it,expect} from 'vitest';

it.skipIf(process.platform!=='linux')('keeps Linux TCP uplink helpers isolated and restartable',()=>{
 const result=execFileSync('/usr/bin/python3',[fileURLToPath(new URL('./computer-tunnel-recovery-checks.py',import.meta.url))],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe'],timeout:12000});
 expect(result).toBe('');
},15000);
