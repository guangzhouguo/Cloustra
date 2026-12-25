/** Verify saved real evidence, not a model's success claim. Private paths stay private. */
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),d=join(root,'.local/p21-live');
const load=name=>JSON.parse(readFileSync(join(d,name),'utf8'));
const pair=load('comparison.private.json'),results={};
for(const mode of ['direct','delegated']){
 const job=load(`job-${pair[mode]}.private.json`),run=load(`${mode==='delegated'?'delegated-v2':mode}-run.private.json`);
 const oracle=load(`${mode==='delegated'?'oracle-team-v3':'oracle-direct-v3'}/result.json`);
 assert.equal(job.detail.status,'completed');assert.equal(job.detail.final.verified,true);assert.equal(job.detail.acceptance.decision,'accept');
 assert.equal(job.measurements.counts.worker,mode==='direct'?0:1);assert.equal(job.measurements.counts.retries,0);
 assert(job.snapshot.commands.every(c=>c.status==='completed'&&c.threadId&&c.turnId));
 const native=job.snapshot.commands.filter(c=>c.role==='main');assert(native.every(c=>/^[a-f0-9-]{36}$/.test(c.threadId)&&/^[a-f0-9-]{36}$/.test(c.turnId)));
 assert.equal(job.audits.length,native.length*2);assert(job.audits.every(a=>a.identity&&a.absent&&a.closed));
 if(mode==='direct')assert.equal(job.requests.length,0);
 else{assert(job.requests.length>=1&&job.requests.length<=job.detail.preview.contract.repair.maxRounds);assert.equal(job.requests.length,job.detail.repairRounds.length);}
 assert(job.requests.every(r=>r.state==='completed'));
 assert.equal(job.measurements.usage.coverage.observed,job.snapshot.commands.length);
 const final=job.records.find(r=>r.key==='final'),test=job.records.find(r=>r.key===final.value.testReceipt);
 assert.equal(test.value.passed,true);assert.equal(test.value.treeHash,final.value.treeHash);assert.match(test.value.stdout,/tests 42/);assert.match(test.value.stdout,/pass 42/);
 assert.deepEqual([...job.detail.preview.contract.main.testFiles].sort(),[...job.detail.preview.contract.testFiles].sort());
 assert(oracle.passed&&oracle.checks===101&&oracle.cases.length===39&&oracle.privateHits===0);
 const tokens=job.measurements.usage.tokens,byProvider={};
 for(const c of job.measurements.commands){const p=byProvider[c.providerId]??={input:0,cachedInput:0,uncachedInput:0,output:0,total:0};p.input+=c.tokens.inputTokens;p.cachedInput+=c.tokens.cachedInputTokens;p.uncachedInput+=c.tokens.inputTokens-c.tokens.cachedInputTokens;p.output+=c.tokens.outputTokens;p.total+=c.tokens.totalTokens;}
 const repairRounds=job.detail.repairRounds??[];
 results[mode]={id:pair[mode],baseline:job.detail.preview.contract.baseline,commands:job.snapshot.commands.length,nativeTurns:native.length,deepseekRequests:job.requests.length,reviews:job.reviews.length,commandRetries:0,workerFirstProposalPassed:mode==='direct'?null:repairRounds[0]?.feedback?.passed??null,workerRepairs:repairRounds.filter(r=>r.decision==='repair').length,fullFinalTests:42,httpChecks:101,httpCases:39,wallMs:run.wallMs,ledgerSumMs:job.measurements.commands.reduce((n,c)=>n+c.ledgerElapsedMs,0),tokens:{...tokens,uncachedInputTokens:tokens.inputTokens-tokens.cachedInputTokens},byProvider,processGroupsAbsent:job.audits.length};
}
assert.equal(results.direct.baseline,results.delegated.baseline);
const summary={version:1,passed:true,results,pilotRetained:pair.pilot,ratios:{observedTokens:results.delegated.tokens.totalTokens/results.direct.tokens.totalTokens,wallTime:results.delegated.wallMs/results.direct.wallMs},limits:['One real bug; fixed order and unequal compute; no statistical/general benefit conclusion.','Observed response usage includes cached input, not billing cost. Reasoning tokens are already part of output.','Wall time includes API polling at 10-second intervals. Host restart and local load/cache differences were not controlled.','Browser origin access was declined by browser security policy; UI on this host not verified.','Direct and corrected team both require 42 native final tests; pilot team used 18 and is excluded from primary comparison.']};
writeFileSync(join(d,'verified-summary.private.json'),JSON.stringify(summary,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(summary));
