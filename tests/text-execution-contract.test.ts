import {expect,it} from 'vitest';
import {resolveTextExecutionContract,assertTextExecutionAvailable} from '../src/shared/text-execution-contract.js';
import {resolveLeadPolicy} from '../src/server/orchestration/lead-policy.js';
const available={deepseek:true,codex:true};
it('resolves all six mode and independent verification combinations without confusing a lead with a reviewer',()=>{
  expect(resolveTextExecutionContract({leadMode:'auto'},available)).toMatchObject({leadAgent:'dsh-deepseek',expertPolicy:'codex',requiresVerification:false,verificationExecutor:null});
  expect(resolveTextExecutionContract({leadMode:'auto',requiresVerification:true},available)).toMatchObject({leadAgent:'dsh-deepseek',expertPolicy:'codex',requiresVerification:true,verificationExecutor:'codex'});
  expect(resolveTextExecutionContract({leadMode:'fast',expertPolicy:'none'},available)).toMatchObject({leadAgent:'dsh-deepseek',expertPolicy:'none',verificationExecutor:null});
  expect(resolveTextExecutionContract({leadMode:'fast',expertPolicy:'codex',requiresVerification:true},available)).toMatchObject({leadAgent:'dsh-deepseek',expertPolicy:'codex',verificationExecutor:'codex'});
  expect(resolveTextExecutionContract({leadMode:'deep'},available)).toMatchObject({leadAgent:'codex',expertPolicy:'none',verificationExecutor:null});
  expect(()=>resolveTextExecutionContract({leadMode:'deep',requiresVerification:true},available)).toThrow(expect.objectContaining({code:'TEXT_INDEPENDENT_VERIFICATION_UNAVAILABLE'}));
  expect(()=>resolveTextExecutionContract({leadMode:'fast',expertPolicy:'none',requiresVerification:true},available)).toThrow(expect.objectContaining({code:'TEXT_VERIFICATION_EXPERT_REQUIRED'}));
});
it('preserves explicit optional experts, blocks unavailable contracts and never mutates the saved capability snapshot',()=>{
  expect(resolveTextExecutionContract({leadMode:'fast',expertPolicy:'codex'},available)).toMatchObject({expertPolicy:'codex',requiresVerification:false});
  expect(resolveTextExecutionContract({leadMode:'auto'},{deepseek:true,codex:false})).toMatchObject({expertPolicy:'none'});
  for(const input of [{leadMode:'auto' as const,requiresVerification:true},{leadMode:'fast' as const,expertPolicy:'codex' as const},{leadMode:'deep' as const}])expect(()=>resolveTextExecutionContract(input,{deepseek:true,codex:false})).toThrow(expect.objectContaining({code:'EXECUTOR_UNAVAILABLE'}));
  const contract=resolveTextExecutionContract({leadMode:'auto'},available);
  expect(()=>assertTextExecutionAvailable(contract,{deepseek:true,codex:false})).toThrow();expect(contract.capabilitySnapshot).toEqual(available);
  expect(resolveTextExecutionContract({leadMode:'deep'},{deepseek:false,codex:true}).leadAgent).toBe('codex');
});
it('uses the same text decisions for the facade while keeping code contracts on Codex',()=>{
  expect(resolveLeadPolicy({kind:'text',objective:'复杂诊断',leadMode:'auto'})).toMatchObject({agent:'dsh-deepseek',mode:'fast'});
  expect(resolveLeadPolicy({kind:'text',objective:'核查',requiresVerification:true})).toMatchObject({agent:'dsh-deepseek',expertPolicy:'codex'});
  expect(resolveLeadPolicy({kind:'code',objective:'修复',expertPolicy:'deepseek'})).toMatchObject({agent:'codex',expertPolicy:'deepseek'});
});
