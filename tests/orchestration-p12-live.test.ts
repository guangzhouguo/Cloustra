import { expect, it } from 'vitest';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifest, snapshotFor } from './helpers/p12-evaluation.js';
import { parseP12Args,p12ExecutionHash,readP12Snapshots,withP12Evidence } from '../scripts/orchestration-p12-live.ts';
import { evaluateP12Trial } from '../scripts/orchestration-p12-evaluation.ts';
it('requires opt-in and caps all 36 planned trials without ambiguous arguments',()=>{
  const args=['--data-dir','/private/tmp/new','--codex','/absolute/codex','--model','fixture-model'];
  expect(parseP12Args(['--live',...args])).toMatchObject({stopAfter:36,resume:false,reportOnly:false});
  expect(parseP12Args(['--report-only',...args])).toMatchObject({reportOnly:true});
  for(const extra of [[],['--live','--report-only'],['--live','--live'],['--live','--stop-after','37'],['--live','--stop-after','0'],['--report-only','--stop-after','1'],['--live','--unknown','x']])expect(()=>parseP12Args([...extra,...args])).toThrow();
});
it('fingerprints transitive observer imports, filenames, lockfile and compiled assets',()=>{
  const dir=mkdtempSync(join(tmpdir(),'p12-identity-'));
  try{
    mkdirSync(join(dir,'scripts'));mkdirSync(join(dir,'dist'));writeFileSync(join(dir,'package-lock.json'),'{}');
    writeFileSync(join(dir,'dist/tools.js'),'one');writeFileSync(join(dir,'scripts/orchestration-p12-live.ts'),"import { x } from './helper.ts';");
    writeFileSync(join(dir,'scripts/helper.ts'),"export {x} from './transitive.ts';");writeFileSync(join(dir,'scripts/transitive.ts'),'export const x=1;');
    const one=p12ExecutionHash(dir);writeFileSync(join(dir,'scripts/transitive.ts'),'export const x=2;');expect(p12ExecutionHash(dir)).not.toBe(one);
    const two=p12ExecutionHash(dir);writeFileSync(join(dir,'dist/tools.js'),'two');expect(p12ExecutionHash(dir)).not.toBe(two);
    const three=p12ExecutionHash(dir);writeFileSync(join(dir,'package-lock.json'),'{"version":2}');expect(p12ExecutionHash(dir)).not.toBe(three);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('reports all absent runs without creating databases and retains quality when cleanup fails',()=>{
  expect(readP12Snapshots('/private/tmp/p12-absent-'+process.pid,manifest)).toEqual(Array(36).fill(null));
  const t=manifest.trials[0],r=evaluateP12Trial(manifest,t,snapshotFor(t),null,true);
  expect(withP12Evidence(r,false,true)).toMatchObject({eligible:false,classification:'infrastructure_failure',correctness:'correct'});
});
