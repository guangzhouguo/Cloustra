import {expect,test} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';

// Performance qualification runs alone on an idle Mac, not beside the full
// browser suite. The regular suite still runs all functional channel tests.
test.skipIf(process.env.BUTLER_STANDALONE_LATENCY!=='1')('controlled WS and native WebRTC: cold/hot >=5, source marker to usable receiver P95 <=200ms',async()=>{
 const output=resolve('.local/task-records/butler-cli-browser/benchmark-qualified.json');await mkdir(resolve(output,'..'),{recursive:true});await promisify(execFile)(process.execPath,['scripts/benchmark-butler-browser.mjs',output],{cwd:process.cwd(),env:{...process.env,BUTLER_BENCH_SAMPLES:'5'},timeout:110000,maxBuffer:1048576});const report=JSON.parse(await readFile(output,'utf8'));expect(report.samples).toHaveLength(20);for(const group of Object.values(report.summary) as any[]){expect(group.count).toBeGreaterThanOrEqual(5);expect(group.sourceToReceiverMs.p95).toBeLessThanOrEqual(200);}for(const row of report.samples){expect(row.browserHttpRpcs).toBe(0);expect(row.sourceStillLoading).toBe(true);}expect(report.samples.filter((r:any)=>r.cache==='hot').every((r:any)=>r.resourceBytes===0)).toBe(true);
},120000);
