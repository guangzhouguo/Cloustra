import { describe, expect, it } from 'vitest';
import { manifest, options, snapshotFor, metricsFor } from './helpers/p12-evaluation.js';
import { P12_FIXTURES } from '../scripts/orchestration-p12-fixtures.ts';
import { assertP12Manifest, createP12Manifest, evaluateP12Trial, p12ExecutionContract, compareP12Strategies, renderP12Report } from '../scripts/orchestration-p12-evaluation.ts';

describe('frozen three-arm P12 evaluation',()=>{
  it('predeclares 36 unique identities with matched input and balanced positions',()=>{
    expect(createP12Manifest(options)).toEqual(manifest);expect(manifest.trials).toHaveLength(36);expect(Object.isFrozen(manifest.trials[0])).toBe(true);
    expect(new Set(manifest.trials.flatMap(t=>[t.runId,t.requestId])).size).toBe(72);
    const position:Record<string,number[]>={direct:[0,0,0],delegated:[0,0,0],autonomous:[0,0,0]};
    for(const fixture of P12_FIXTURES){
      const trials=manifest.trials.filter(t=>t.fixtureId===fixture.id);
      expect(trials.map(t=>t.mode).slice(3)).toEqual(trials.map(t=>t.mode).slice(0,3).reverse());
      expect(new Set(trials.map(t=>t.objectiveSha256)).size).toBe(1);expect(new Set(trials.map(t=>t.outputContractSha256)).size).toBe(1);
      for(const repeat of [1,2]){const group=trials.filter(t=>t.repeat===repeat);expect(new Set(group.map(t=>t.groupId)).size).toBe(1);expect(group.map(t=>t.mode).sort()).toEqual(['autonomous','delegated','direct']);group.forEach((t,i)=>position[t.mode][i]++);}
    }
    expect(position).toEqual({direct:[4,4,4],delegated:[4,4,4],autonomous:[4,4,4]});
  });
  it.each(['mode','order','hash','limit','extra','policy'] as const)('rejects changed %s on resume',kind=>{
    const copy=structuredClone(manifest) as any;
    if(kind==='mode')copy.trials[0].mode='autonomous';if(kind==='order')copy.trials.reverse();if(kind==='hash')copy.trials[0].objectiveSha256='0'.repeat(64);
    if(kind==='limit')copy.maxSubmissions++;if(kind==='extra')copy.extra=true;if(kind==='policy')copy.policy.version=3;
    expect(()=>assertP12Manifest(copy)).toThrow();
    expect(()=>assertP12Manifest(manifest,{buildSha256:'0'.repeat(64)})).toThrow();
  });
  it.each(manifest.trials.map(t=>[t.id,t] as const))('grades actual completed outcomes: %s',(_id,t)=>{
    const snapshot=snapshotFor(t),result=evaluateP12Trial(manifest,t,snapshot,metricsFor(snapshot),true);
    expect(result).toMatchObject({classification:'completed_correct',correctness:'correct',eligible:true,chosenMode:t.mode==='autonomous'?'direct':t.mode});
    expect(p12ExecutionContract(manifest,t)).toMatchObject({version:2,requiredMode:t.mode});
    expect(result.tokens).toBeNull();expect(result.coverage?.unavailable).toBe(snapshot.commands.length);
  });
  it.each(['direct','delegated'] as const)('does not grade autonomous %s as a strategy mismatch',chosen=>{
    const t=manifest.trials.find(t=>t.mode==='autonomous')!,s=snapshotFor(t,chosen),r=evaluateP12Trial(manifest,t,s,metricsFor(s),true);
    expect(r).toMatchObject({eligible:true,chosenMode:chosen,strategyReason:'frozen comparison',ownWork:'independent verification'});
    expect(r.reasons).not.toContain('STRATEGY_MISMATCH');
  });
  it('rejects forced-mode violations without erasing independent quality',()=>{
    const t=manifest.trials[0],s=snapshotFor(t,'delegated'),r=evaluateP12Trial(manifest,t,s,metricsFor(s),true);
    expect(r).toMatchObject({classification:'protocol_failure',correctness:'correct',eligible:false});expect(r.reasons).toContain('STRATEGY_MISMATCH');
  });
  it('retains a correct committed report with an unresolved native command',()=>{
    const t=manifest.trials[0],s=snapshotFor(t);s.commands[0].status='unknown';
    expect(evaluateP12Trial(manifest,t,s,metricsFor(s),true)).toMatchObject({classification:'unresolved',correctness:'correct',ledgerElapsedMs:null});
  });
  it.each([['SUBMISSION_LIMIT','budget_exhausted'],['RPC_CLOSED','infrastructure_failure'],['INVALID_AGENT_RESULT','protocol_failure']] as const)('retains %s failures', (code,classification)=>{
    const t=manifest.trials[0],s=snapshotFor(t);s.run.status='blocked';s.run.blockedReason=code;s.run.finalReport=null;s.commands[0].status='failed';s.commands[0].errorCode=code;
    expect(evaluateP12Trial(manifest,t,s,metricsFor(s),true)).toMatchObject({classification,correctness:'not_evaluated'});
  });
  it('compares all 12 triplets and separates quality from strategy hypotheses',()=>{
    const results=manifest.trials.map(t=>{const s=snapshotFor(t);return evaluateP12Trial(manifest,t,s,metricsFor(s),true);});
    const groups=compareP12Strategies(manifest,results);expect(groups).toHaveLength(12);
    expect(groups.filter(g=>g.split==='holdout')).toHaveLength(4);
    expect(groups[0].comparisons).toEqual([{baseline:'direct',quality:'equal_correct',recordedTokenDelta:null,ledgerSpanDeltaMs:0},{baseline:'delegated',quality:'equal_correct',recordedTokenDelta:null,ledgerSpanDeltaMs:-200}]);
    const auto=results.find(r=>r.mode==='autonomous')!;auto.correctness='incorrect';auto.classification='completed_incorrect';
    expect(compareP12Strategies(manifest,results)[0].comparisons.map(c=>c.quality)).toEqual(['autonomous_worse','autonomous_worse']);
    auto.eligible=false;expect(compareP12Strategies(manifest,results)[0].comparisons.every(c=>c.quality==='not_comparable')).toBe(true);
  });
  it('renders every missing planned sample and rejects duplicates or foreign results',()=>{
    const t=manifest.trials[0],s=snapshotFor(t),r=evaluateP12Trial(manifest,t,s,metricsFor(s),true),text=renderP12Report(manifest,[r]);
    expect((text.match(/not_started/g)??[]).length).toBe(35);
    expect(text).toContain('未提供');expect(text).toContain('不是外部盲测');expect(text).not.toContain('决策准确率：');
    for(const trial of manifest.trials)expect(text).toContain(trial.id);
    expect(()=>renderP12Report(manifest,[r,r])).toThrow();expect(()=>renderP12Report(manifest,[{...r,mode:'autonomous'}])).toThrow();
  });
  it('withholds token deltas for incomplete command coverage while retaining the observed counts',()=>{
    const rows=manifest.trials.map(t=>{const s=snapshotFor(t);return evaluateP12Trial(manifest,t,s,metricsFor(s),true);});
    for(const r of rows){r.tokens={inputTokens:90,cachedInputTokens:20,outputTokens:10,reasoningOutputTokens:0,totalTokens:100};r.coverage={observed:r.counts!.commands,unavailable:0,pending:0,notStarted:0};}
    expect(compareP12Strategies(manifest,rows)[0].comparisons[0].recordedTokenDelta).toBe(0);
    const auto=rows.find(r=>r.mode==='autonomous')!;auto.coverage={observed:0,unavailable:1,pending:0,notStarted:0};
    expect(compareP12Strategies(manifest,rows)[0].comparisons[0]).toMatchObject({quality:'equal_correct',recordedTokenDelta:null});
    expect(auto.tokens?.totalTokens).toBe(100);
  });
});
