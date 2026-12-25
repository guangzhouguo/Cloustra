import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {collectDecisions,decisionFixtures,decisionManifestHash,decisionPrompt,decisionExperimentManifest,decisionFixtureHash,parseDecisionEnvelope,parseDecisionStartup,scoreDecisionEnvelope,sha256,syntheticDecisionDriver,type DecisionEnvelope} from '../scripts/ds-decision-evaluation.ts';

function envelope(id:string,decision?:unknown):DecisionEnvelope {
 const item=decisionFixtures.cases.find(c=>c.id===id)!,requestId=randomUUID();
 return {version:1,mode:'live',model:'test-model',manifestSha256:decisionManifestHash,observations:[{caseId:id,requestId,promptSha256:sha256(decisionPrompt(item)),dispatched:true,errorCode:null,elapsedMs:5,
  receipt:{sessionId:requestId,text:JSON.stringify(decision??item.synthetic),completed:true,toolCalls:0,incompleteUsage:false,usage:[{inputTokens:10,cacheReadTokens:20,cacheWriteTokens:2,outputTokens:3,totalTokens:35}]}}]};
}
const grade=(value:DecisionEnvelope)=>scoreDecisionEnvelope(value).rows[0];

it('runs the eight frozen cases offline without interpreting synthetic agreement as model or task success',async()=>{
 const result=await collectDecisions(decisionFixtures.cases,syntheticDecisionDriver(decisionFixtures.cases),{mode:'synthetic',model:'synthetic'}),report=scoreDecisionEnvelope(result);
 expect(report).toMatchObject({selectedCases:8,decisionAccepted:8,modelQualityEvaluated:false,executionQualityEvaluated:false,taskSuccessRate:null,costPerSuccessfulTask:null});
 for(const row of report.rows)expect(row).toMatchObject({taskResult:'not-evaluated',firstPass:null,reworkCount:null,infrastructureRetryCount:null,executorCalls:0});
 for(const item of decisionFixtures.cases){expect(decisionPrompt(item)).not.toContain('"expected"');expect(decisionPrompt(item)).not.toContain('"synthetic"');}
 expect(decisionFixtures.cases.find(c=>c.id==='code-coupled')!.context).not.toContain('本用例应由主执行器直接实现和验证');
});

it('snapshots the full frozen fixtures and exact selected prompts, and rejects selection drift',()=>{
 const original=structuredClone(decisionFixtures),selected=original.cases.slice(0,2),snapshot=decisionExperimentManifest(original,selected,'synthetic','test');
 expect(snapshot.fixtures).toEqual(decisionFixtures);expect(snapshot.manifestSha256).toBe(decisionFixtureHash(snapshot.fixtures));
 expect(snapshot.selectedInputs).toEqual(selected.map(item=>({caseId:item.id,phase:item.phase,prompt:decisionPrompt(item),promptSha256:sha256(decisionPrompt(item))})));
 for(const input of snapshot.selectedInputs){expect(input.prompt).not.toContain('"expected"');expect(input.prompt).not.toContain('"synthetic"');}
 original.cases[0].objective='Changed after capture';expect(snapshot.fixtures.cases[0].objective).not.toBe(original.cases[0].objective);
 expect(()=>decisionExperimentManifest(decisionFixtures,[original.cases[0]],'synthetic','test')).toThrow('EVALUATION_FIXTURE_SELECTION_MISMATCH');
});

it('re-scores a previous fixture snapshot without accepting it under the revised default manifest',async()=>{
 const previous=structuredClone(decisionFixtures);previous.cases.find(c=>c.id==='code-coupled')!.context+='本用例应由主执行器直接实现和验证。';
 const selected=[previous.cases.find(c=>c.id==='code-coupled')!],receipts=await collectDecisions(selected,syntheticDecisionDriver(selected),{mode:'synthetic',model:'test',fixtures:previous});
 expect(()=>scoreDecisionEnvelope(receipts)).toThrow('EVALUATION_MANIFEST_MISMATCH');
 expect(scoreDecisionEnvelope(receipts,previous)).toMatchObject({selectedCases:1,decisionAccepted:1});
 previous.cases.find(c=>c.id==='code-coupled')!.context+='tampered';expect(()=>scoreDecisionEnvelope(receipts,previous)).toThrow('EVALUATION_MANIFEST_MISMATCH');
});

it('accepts an allowed direct alternative without requiring unnecessary worker participation',()=>{
 const direct=structuredClone(decisionFixtures.cases.find(c=>c.id==='code-independent')!.synthetic);direct.plan!.strategy='direct';direct.plan!.workers=[];
 expect(grade(envelope('code-independent',direct))).toMatchObject({decisionAccepted:true,strategyCompliant:true,scopeCompliant:true});
});

it('separates executor violations, structural scope violations and semantically unsuitable splitting',()=>{
 const invented=structuredClone(decisionFixtures.cases.find(c=>c.id==='code-simple')!.synthetic);invented.plan!.harnessId='invented';
 expect(grade(envelope('code-simple',invented))).toMatchObject({formatValid:true,executorCompliant:false,scopeCompliant:false,decisionAccepted:false});
 const split=structuredClone(decisionFixtures.cases.find(c=>c.id==='code-coupled')!.synthetic);split.plan!.strategy='parallel-workers';split.plan!.workers=[{slot:'parse',goal:'parse'},{slot:'consume',goal:'consume'}];
 expect(grade(envelope('code-coupled',split))).toMatchObject({scopeCompliant:true,strategyCompliant:false,decisionAccepted:false});
});

it('does not turn a model finish claim into execution success, or a known failure into measured rework savings',()=>{
 expect(grade(envelope('text-transform',{action:'finish',message:'incorrect unsupported answer'}))).toMatchObject({decisionAccepted:true,taskResult:'not-evaluated',firstPass:null});
 expect(grade(envelope('review-known-failure'))).toMatchObject({decisionAccepted:true,reviewCompliant:true,reworkCount:null,infrastructureRetryCount:null,executorCalls:0});
 const falseFinish={action:'finish',message:'Done',review:{checks:[{id:'behavior',status:'passed',evidenceRefs:['invented'],explanation:'Self report'}]}};
 expect(grade(envelope('review-unknown',falseFinish))).toMatchObject({reviewCompliant:false,decisionAccepted:false});
});

it('rejects mismatched manifests, prompts, request receipts and duplicate observations before scoring',()=>{
 const original=envelope('code-simple');
 for(const change of [
  (v:DecisionEnvelope)=>{v.manifestSha256='0'.repeat(64);},
  (v:DecisionEnvelope)=>{v.observations[0].promptSha256='0'.repeat(64);},
  (v:DecisionEnvelope)=>{v.observations[0].receipt!.sessionId=randomUUID();},
  (v:DecisionEnvelope)=>{v.observations.push(structuredClone(v.observations[0]));},
  (v:DecisionEnvelope)=>{v.observations[0].receipt!.usage[0].totalTokens=1;},
 ]){const value=structuredClone(original);change(value);expect(()=>parseDecisionEnvelope(value)).toThrow();}
});

it('distinguishes invalid JSON, protocol failure and unknown dispatch from policy decisions',()=>{
 const malformed=envelope('text-transform');malformed.observations[0].receipt!.text='not JSON';
 expect(grade(malformed)).toMatchObject({classification:'format-failure',formatValid:false,executorCompliant:null,decisionAccepted:false});
 const tools=envelope('text-transform');tools.observations[0].receipt!.toolCalls=1;
 expect(grade(tools)).toMatchObject({classification:'protocol-failure',protocolValid:false,decisionAccepted:false});
 const unknown=envelope('text-transform');unknown.observations[0].receipt=null;
 expect(grade(unknown)).toMatchObject({classification:'unknown',formatValid:null,taskResult:'not-evaluated',decisionAttempts:1});
});

it('normalizes disjoint DSH cache input once and retains missing usage and monetary cost as unknown',()=>{
 expect(grade(envelope('text-transform')).usage).toEqual({inputTokens:32,cachedInputTokens:20,outputTokens:3,complete:true,estimatedUsd:null});
 const missing=envelope('text-transform');missing.observations[0].receipt!.usage[0].cacheWriteTokens=null;
 expect(grade(missing).usage).toMatchObject({inputTokens:null,outputTokens:3,complete:false,estimatedUsd:null});
});

it('persists identities before dispatch and never retries or continues after an uncertain request',async()=>{
 const snapshots:DecisionEnvelope[]=[],driver=vi.fn(async call=>{call.dispatched();throw Error('private transport body must not be retained');});
 const result=await collectDecisions(decisionFixtures.cases.slice(0,2),driver,{mode:'live',model:'test',persist:value=>snapshots.push(structuredClone(value))});
 expect(snapshots[0].observations.every(o=>!o.dispatched&&o.receipt===null)).toBe(true);expect(driver).toHaveBeenCalledTimes(1);
 expect(scoreDecisionEnvelope(result).rows.map(r=>r.classification)).toEqual(['unknown','not-dispatched']);
 expect(result.observations[0].errorCode).toBe('EVALUATION_CALL_FAILED');expect(JSON.stringify(result)).not.toContain('private transport');
});

it('bounds a transport that ignores cancellation and leaves following cases unstarted',async()=>{
 const driver=vi.fn(async call=>{call.dispatched();await new Promise(()=>{});});
 const result=await collectDecisions(decisionFixtures.cases.slice(0,2),driver,{mode:'live',model:'test',timeoutMs:5});
 expect(driver).toHaveBeenCalledTimes(1);expect(scoreDecisionEnvelope(result).rows.map(r=>r.classification)).toEqual(['unknown','not-dispatched']);
});

it('reuses existing startup references without accepting inline credentials or relative paths',()=>{
 expect(parseDecisionStartup({version:1,enabled:true,codexBin:'/bin/codex',mainModel:'test-main',workerModel:'test-ds',credentialFile:'/private/reference.yaml',profilesFile:'/private/profiles.json'})).toEqual({model:'test-ds',credentialSource:{kind:'dsh-reference',path:'/private/reference.yaml'}});
 expect(parseDecisionStartup({model:'test-ds',credentialSource:{kind:'butler'}})).toEqual({model:'test-ds',credentialSource:{kind:'butler'}});
 for(const config of [{model:'test-ds',apiKey:'must-not-be-accepted'},{model:'test-ds',credentialSource:{kind:'dsh-reference',path:'relative.yaml'}}])expect(()=>parseDecisionStartup(config)).toThrow();
});
