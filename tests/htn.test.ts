import {expect,it} from 'vitest';
import {briefSchema,defaultExecutors,planHtn,receiptSchema,stepObjective,type Brief,type Receipt} from '../src/client/htn/planner';
import supplier from '../src/client/htn/supplier-example.json';
import originalReceipts from './fixtures/htn/supplier-fallback.receipts.json';

const brief=briefSchema.parse(supplier);
const receipts=receiptSchema.array().parse(originalReceipts);
function enter(b:Brief,history:Receipt[],outcome:Receipt['outcome'],evidence:string) {
  return [...history,{step:planHtn(b,history).next!,outcome,evidence}];
}
it('replays original Python receipts and keeps real evidence when a direct method fails',()=>{
  expect(planHtn(brief).steps.map(s=>s.action)).toEqual(['inspect_sources']);
  const p=planHtn(brief,receipts);
  expect(p.steps.map(s=>s.action)).toEqual(['build_matrix','write_decision','verify']);
  expect(p.facts.evidence_ready.evidence).toBe(receipts[0].evidence);
  expect(p.facts.deliverable).toBeUndefined();
  expect(stepObjective(brief,p)).toContain(receipts[0].evidence);
  expect(()=>planHtn(brief,[...receipts,receipts[0]])).toThrow();
});
it('requires a feasible final route and distinguishes missing evidence from uncertain delivery',()=>{
  const missing={...brief,executors:{'读取':['source.read']}};
  expect(planHtn(missing).steps).toEqual([]);
  const negative=planHtn(brief,enter(brief,[],'negative','报价缺项'));
  expect(negative.status).toBe('blocked');
  expect(negative.facts.evidence_ready.value).toBe(false);
  expect(planHtn(brief,enter(brief,[],'unconfirmed','回执未到')).status).toBe('needs_reconciliation');
  expect(planHtn({...brief,kind:'other'}).status).toBe('needs_method');
});
it.each(['collect','compare','produce','repair','transform'] as const)('requires actual receipts through final verification for %s',kind=>{
  const b={...brief,kind,executors:defaultExecutors(kind)};
  let history:Receipt[]=[];
  for(let i=0;i<12;i++){
    const p=planHtn(b,history);
    if(p.steps[0]?.action==='verify'){
      expect(planHtn(b,enter(b,history,'negative','验收缺项')).status).toBe('needs_revision');
      expect(planHtn(b,enter(b,history,'pass','逐项验收完成')).status).toBe('accepted');
      return;
    }
    expect(p.status).toBe('planned');history=enter(b,history,'pass','原始证据');
  }
  throw Error('未到达验收步骤');
});
