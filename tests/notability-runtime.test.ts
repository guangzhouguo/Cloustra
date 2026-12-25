import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {convertNotability} from '../src/server/uw/notability-preview';
import {fixturePython} from './helpers/python';

const roots:string[]=[];
afterEach(async()=>{vi.unstubAllEnvs();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});

it('passes the installed converter path to the worker and allows an explicit override',async()=>{
 const root=await mkdtemp(join(tmpdir(),'notability-runtime-'));roots.push(root);
 const worker=join(root,'worker.py');
 await writeFile(worker,'import json,sys\nr=json.load(sys.stdin)\nprint(json.dumps({"ok":True,"result":{"kind":"note","warnings":[r["converter"]]}}))\n');
 vi.stubEnv('BUTLER_NOTABILITY_CONVERTER','/Installed App/runtime/notability/bin/notability-convert');
 expect((await convertNotability('source',root,fixturePython,{worker})).warnings).toEqual(['/Installed App/runtime/notability/bin/notability-convert']);
 expect((await convertNotability('source',root,fixturePython,{worker,converter:'/explicit/converter'})).warnings).toEqual(['/explicit/converter']);
});
