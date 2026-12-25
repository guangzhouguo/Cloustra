import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {z} from 'zod';
import {actions, checks, delivery, families, methods, type Action, type Family, type Method} from '../../shared/htn-catalog';

const text = z.string().min(1).max(6000).refine(v=>v.trim().length>0);
const lines = z.array(text).max(40);
const facts = new Set([...Object.values(actions).map(a => a.result), 'accepted']);
export const briefSchema = z.object({
  kind: text, goal: text, acceptance: lines.min(1), materials: lines, constraints: lines,
  facts: z.record(z.string().refine(k => facts.has(k)), z.object({value:z.boolean(), evidence:text}).strict()),
  executors: z.record(z.string().trim().min(1).max(100), z.array(z.string().min(1).max(100)).max(64))
    .refine(v => Object.keys(v).length <= 32),
}).strict();
export type Brief = z.infer<typeof briefSchema>;
export const outcomes = {pass:'完成并提供证据', negative:'观察条件不满足', failed:'执行失败并已结束', unconfirmed:'执行结果待核对'} as const;
export const receiptSchema = z.object({step:z.string().regex(/^[a-f0-9]{24}$/), outcome:z.enum(['pass','negative','failed','unconfirmed']), evidence:text}).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export interface Step extends Action {action:string; executor:string; path:string[]}
export interface Plan {
  status:'planned'|'accepted'|'blocked'|'needs_method'|'needs_revision'|'needs_reconciliation';
  steps:Step[]; deferred:Step[]; reason?:string; next?:string;
  facts:Brief['facts']; history:{step:Step;receipt:Receipt}[];
}

// Match the prototype's canonical JSON and SHA-256 so its case/receipt files can be replayed.
function canonical(value:unknown):string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const obj = value as Record<string,unknown>;
    return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k)+':'+canonical(obj[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
const digest = (value:unknown) => bytesToHex(sha256(new TextEncoder().encode(canonical(value))));
const pair = (action:string, executor:string) => JSON.stringify([action,executor]);
type Segment = Pick<Plan,'status'|'steps'|'deferred'|'reason'>;
const stop = (status:Segment['status'],reason?:string):Segment => ({status,reason,steps:[],deferred:[]});

function search(brief:Brief, observed:Brief['facts'], excluded:Set<string>):Segment {
  if (observed.accepted?.value) return stop('accepted');
  if (!Object.hasOwn(families,brief.kind)) return stop('needs_method','此类型需要新的拆解方法。可复制任务并选择合适的类型。');
  const kind = brief.kind as Family;
  const domain:Record<string,Method[]> = {...methods,deliverable:delivery[kind],accepted:[{label:'交付并验收',steps:['deliverable','verify']}]};
  const operators:Record<string,Action> = {...actions, verify:{label:checks[kind],capability:'verify.'+kind,
    result:'accepted',evidence:'每项验收要求的实际结果与证据',needs:['deliverable'],observe:true}};
  type Node = {task:string;path:string[]};
  const reasons = new Set<string>();
  function visit(agenda:Node[], state:Record<string,boolean>, prefix:Step[]):Step[]|null {
    if (!agenda.length) return prefix;
    const [{task,path},...rest] = agenda;
    if (Object.hasOwn(domain,task)) {
      if (state[task]) return visit(rest,state,prefix);
      for (const m of domain[task]) {
        if (m.when?.some(([k,v]) => (state[k] ?? null) !== v)) continue;
        const children = m.steps.map(task => ({task,path:[...path,m.label]}));
        const route = visit([...children,...rest],state,prefix);
        if (route) return route;
      }
      return null;
    }
    const op = operators[task];
    if (op.needs?.some(k => !state[k])) { reasons.add(op.label+'缺少前置证据'); return null; }
    if (op.uses_materials && !brief.materials.length) { reasons.add(op.label+'需要输入材料'); return null; }
    const eligible = Object.keys(brief.executors).filter(k => brief.executors[k].includes(op.capability)).sort();
    const executor = eligible.find(k => !excluded.has(pair(task,k)));
    if (!executor) {
      reasons.add(eligible.length?'已尝试所有能做「'+op.label+'」的执行器':'「'+op.label+'」缺少能力 '+op.capability);
      return null;
    }
    return visit(rest,{...state,[op.result]:true},[...prefix,{...op,action:task,executor,path}]);
  }
  const route = visit([{task:'accepted',path:[]}],Object.fromEntries(Object.entries(observed).map(([k,v])=>[k,v.value])),[]);
  if (!route) return stop('blocked',[...reasons].join('。') || '缺少适用的拆解方法');
  const checkpoint = route.findIndex(step => step.observe);
  const end = checkpoint < 0 ? route.length : checkpoint+1;
  return {status:'planned',steps:route.slice(0,end),deferred:route.slice(end)};
}

export function planHtn(brief:Brief,receipts:Receipt[]=[]):Plan {
  const known = {...brief.facts}, excluded = new Set<string>(), history:Plan['history'] = [];
  let chain = digest(['htn-v1',brief]);
  let segment = search(brief,known,excluded);
  const next = () => segment.steps.length ? digest([chain,segment.steps[0].action,segment.steps[0].executor]).slice(0,24) : undefined;
  for (const receipt of receipts) {
    const step = segment.steps[0];
    if (!step || receipt.step !== next()) throw Error('回执与当前步骤不匹配，请重新打开计划。');
    history.push({step,receipt});
    chain = digest([chain,receipt]);
    if (receipt.outcome === 'unconfirmed') {segment = stop('needs_reconciliation',receipt.evidence); continue;}
    if (receipt.outcome === 'negative' && !step.observe) throw Error('只有观察步骤可以登记为条件不满足。');
    if (receipt.outcome !== 'failed') known[step.result] = {value:receipt.outcome==='pass',evidence:receipt.evidence};
    if (receipt.outcome === 'negative' && step.action === 'verify') {segment=stop('needs_revision',receipt.evidence);continue;}
    if (receipt.outcome !== 'pass') excluded.add(pair(step.action,step.executor));
    segment = search(brief,known,excluded);
  }
  return {...segment,next:next(),facts:known,history};
}

export function defaultExecutors(kind:Family):Brief['executors'] {
  const caps = {collect:['source.read','source.search','source.organize'],compare:['criteria.resolve','source.read','source.search','report.compare','data.compare','text.compose'],
    produce:['artifact.create','text.outline','text.compose'],repair:['issue.reproduce','issue.diagnose','issue.repair'],transform:['format.inspect','data.convert']}[kind];
  return {'手动办理':caps,'人工核验':['verify.'+kind]};
}

export function stepObjective(brief:Brief,plan:Plan):string {
  const step=plan.steps[0];
  const evidence=Object.entries(plan.facts).map(([k,v])=>k+'（'+(v.value?'已确认':'不满足')+'） '+v.evidence);
  return ['本步骤：'+step.label,'所属目标：'+brief.goal,'本步应交付：'+step.evidence,
    '整体验收条件：'+brief.acceptance.join('\n'),...([['材料',brief.materials],['约束',brief.constraints],['已有证据',evidence]] as const)
      .filter(([,list])=>list.length).map(([title,list])=>title+'：\n'+list.join('\n'))].join('\n\n');
}
