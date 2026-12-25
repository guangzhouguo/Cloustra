import {it,expect} from 'vitest';
import {mkdtemp,rm,stat,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateProbeDirectory} from './helpers/direct-probe-artifacts';
it('initializes the explicit private probe artifact directory on a fresh checkout',async()=>{
 const root=await mkdtemp(join(tmpdir(),'direct-probe-artifacts-'));
 try{const target=join(root,'.superpowers/sdd/full-direct'),dir=await privateProbeDirectory(target);expect(dir).toBe(target);expect((await stat(dir)).mode&0o777).toBe(0o700);await writeFile(join(dir,'synthetic.json'),'{}',{mode:0o600});await privateProbeDirectory(target);expect(await readFile(join(dir,'synthetic.json'),'utf8')).toBe('{}');}finally{await rm(root,{recursive:true,force:true});}
});
