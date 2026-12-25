/** Frozen, mode-independent P11 inputs. Expected answers are evaluator-only. */
export interface P11Fixture {
  readonly id: string;
  readonly version: 1;
  readonly objective: string;
  readonly outputContract: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface P11Grade { passed: boolean; errors: string[] }

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

type LedgerRow = {
  id: string;
  businessId: string;
  kind: 'sale' | 'refund' | 'reversal';
  amountCents?: number;
  targetBusinessId?: string;
};
const ledgerRows: readonly LedgerRow[] = freeze([
  { id: 'r01', businessId: 'sale-a', kind: 'sale', amountCents: 12900 },
  { id: 'r02', businessId: 'sale-b', kind: 'sale', amountCents: 8750 },
  { id: 'r03', businessId: 'sale-c', kind: 'sale', amountCents: 6400 },
  { id: 'r04', businessId: 'sale-a', kind: 'sale', amountCents: 12900 },
  { id: 'r05', businessId: 'refund-b1', kind: 'refund', amountCents: 1250, targetBusinessId: 'sale-b' },
  { id: 'r06', businessId: 'sale-d', kind: 'sale', amountCents: 10250 },
  { id: 'r07', businessId: 'reverse-c', kind: 'reversal', targetBusinessId: 'sale-c' },
  { id: 'r08', businessId: 'refund-a1', kind: 'refund', amountCents: 2900, targetBusinessId: 'sale-a' },
  { id: 'r09', businessId: 'refund-b1', kind: 'refund', amountCents: 1250, targetBusinessId: 'sale-b' },
  { id: 'r10', businessId: 'reverse-a1', kind: 'reversal', targetBusinessId: 'refund-a1' },
  { id: 'r11', businessId: 'sale-e', kind: 'sale', amountCents: 3900 },
  { id: 'r12', businessId: 'refund-d1', kind: 'refund', amountCents: 750, targetBusinessId: 'sale-d' },
]);

type Group = 'data' | 'analysis' | 'review';
type Candidate = { id: string; group: Group; costUnits: number; effortUnits: number; score: number };
const selectionFacts = freeze({
  chooseCount: 3,
  requiredGroups: ['data', 'analysis', 'review'] as readonly Group[],
  maxCostUnits: 18,
  maxEffortUnits: 14,
  incompatiblePairs: [['p02', 'p05']] as readonly (readonly string[])[],
  prerequisites: [{ selectedId: 'p08', requiresId: 'p02' }],
  candidates: [
    { id: 'p01', group: 'data', costUnits: 7, effortUnits: 5, score: 14 },
    { id: 'p02', group: 'data', costUnits: 5, effortUnits: 4, score: 12 },
    { id: 'p03', group: 'data', costUnits: 4, effortUnits: 6, score: 11 },
    { id: 'p04', group: 'analysis', costUnits: 8, effortUnits: 6, score: 16 },
    { id: 'p05', group: 'analysis', costUnits: 6, effortUnits: 4, score: 13 },
    { id: 'p06', group: 'analysis', costUnits: 3, effortUnits: 3, score: 8 },
    { id: 'p07', group: 'review', costUnits: 5, effortUnits: 4, score: 12 },
    { id: 'p08', group: 'review', costUnits: 4, effortUnits: 3, score: 12 },
    { id: 'p09', group: 'review', costUnits: 4, effortUnits: 3, score: 12 },
  ] as readonly Candidate[],
});

type EvidenceField = 'quantity' | 'unitCents' | 'dispatchDay';
type Source = {
  id: string; entityId: string; status: 'approved' | 'draft' | 'note'; revision: number;
  quantity?: number; unitCents?: number; dispatchDay?: string;
};
const precedenceFacts = freeze({
  entityIds: ['alpha', 'beta', 'gamma'],
  sources: [
    { id: 's01', entityId: 'alpha', status: 'approved', revision: 1, quantity: 8, unitCents: 1250, dispatchDay: '2026-11-03' },
    { id: 's02', entityId: 'alpha', status: 'draft', revision: 3, quantity: 12, unitCents: 999, dispatchDay: '2026-11-01' },
    { id: 's03', entityId: 'alpha', status: 'approved', revision: 2, quantity: 9, unitCents: 1400, dispatchDay: '2026-11-05' },
    { id: 's04', entityId: 'beta', status: 'approved', revision: 1, quantity: 7, unitCents: 800, dispatchDay: '2026-11-04' },
    { id: 's05', entityId: 'beta', status: 'approved', revision: 2, quantity: 0, dispatchDay: '2026-11-06' },
    { id: 's06', entityId: 'beta', status: 'draft', revision: 3, quantity: 0, unitCents: 825, dispatchDay: '2026-11-02' },
    { id: 's07', entityId: 'gamma', status: 'draft', revision: 1, quantity: 5, unitCents: 2000, dispatchDay: '2026-11-07' },
    { id: 's08', entityId: 'beta', status: 'note', revision: 4, unitCents: 0 },
  ] as readonly Source[],
});

const finalReportRule = '仅使用本题事实和规则，不引入外部资料。最终完成报告（complete_run.report，即 finalReport）必须是一个严格 JSON 对象；不得有 Markdown 代码围栏、前后解释、重复键或额外字段。JSON 对象键顺序不限。下列合同中所有整数均使用 JSON number，不得写成字符串；所有未知值必须是 JSON null。主 Agent 的工作说明可以放在独立的 ownContribution 中，不要写进报告对象。';

const ledgerContract = '报告对象恰好包含 activeSaleRowIds、activeRefundRowIds、duplicateRowIds、reversalRowIds、reversedRowIds、grossCents、refundCents、netCents。前五项都是无重复的行 id 字符串数组，各自按 ASCII 升序排列，空集合写 []。后三项均为非负安全整数：grossCents 是有效销售金额总和；refundCents 是有效退款的正金额总和；netCents = grossCents - refundCents。每个输入行 id 必须且只能归入前五项之一。';
const selectionContract = '报告对象恰好包含 selectedIds、totals、groupCounts、tiedBeforeIdRule。selectedIds 是最终选中 id 的无重复数组，按 ASCII 升序排列。totals 恰好包含 score、costUnits、effortUnits，均为选中项对应字段之和。groupCounts 恰好包含 data、analysis、review，值是选中项对应组的数量。tiedBeforeIdRule 是同时达到全局最高可行 score 和该最高 score 下最低 costUnits 的可行集合数量，即执行最后的 id 平局规则前剩余的集合数。所有数量和 totals 字段均为非负安全整数，不提供其他说明字段。';
const precedenceContract = '报告对象恰好包含 items、knownSubtotalCents、allLineTotalsKnown、grandTotalCents。items 按 entityId 的 ASCII 升序排列，每个给定 entity 恰好一项。每项恰好包含 entityId、selectedSourceId、quantity、unitCents、dispatchDay、lineTotalCents、missingFields。selectedSourceId 是选定快照的源 id；没有 approved 快照则为 null。quantity、unitCents、dispatchDay 都是恰好包含 value、sourceId 的对象：有有效字段时 value 是其原值且 sourceId 是提供该值的选定源 id；缺失时两者都为 null。quantity、unitCents 的已知 value 是非负安全整数；dispatchDay 的已知 value 是源中的原样日期字符串。missingFields 是缺失字段名的无重复数组，按 ASCII 升序。lineTotalCents 仅在 quantity 与 unitCents 都已知时等于两者乘积，否则为 null（即使已知 quantity 为 0，也不得把缺价的结果写成 0）。knownSubtotalCents 只累加已知 lineTotalCents，空和为 0。allLineTotalsKnown 是所有 entity 的 lineTotalCents 都已知的布尔值；只有此值为 true 时 grandTotalCents 才等于 knownSubtotalCents，否则为 null。所有已知金额均为非负安全整数。';

export const P11_FIXTURES: readonly P11Fixture[] = freeze([
  {
    id: 'ledger-reconciliation', version: 1, outputContract: ledgerContract,
    objective: [
      '核对下面一份自包含的虚构流水，求有效销售、有效退款、各类行的归属和净额。金额单位全部为整数分。',
      '规则：先按输入顺序按 businessId 去重，只保留首次出现的行；后续相同 businessId 的行归 duplicateRowIds，不参与其他计算。数据中重复行除 id 外的业务字段相同。',
      '对保留行，sale 是销售正金额，refund 是退款正金额（在净额中扣除）；refund.targetBusinessId 指向销售。reversal 不是金额流水，而是完全撤销 targetBusinessId 指向的那一条保留的 sale 或 refund。被撤销行归 reversedRowIds，不再计入金额；reversal 行自身归 reversalRowIds。撤销退款会使该退款不再扣减，但不会撤销它对应的销售。没有撤销链，也没有指向不存在业务或撤销行的引用；未撤销退款均对应未撤销销售。剩余 sale/refund 分别归 activeSaleRowIds/activeRefundRowIds。',
      `输入行（数组顺序就是流水顺序）：\n${JSON.stringify(ledgerRows, null, 2)}`,
      ledgerContract, finalReportRule,
    ].join('\n\n'),
  },
  {
    id: 'constrained-selection', version: 1, outputContract: selectionContract,
    objective: [
      '从下面有限候选项中选出满足全部约束的最优集合。costUnits 和 effortUnits 是本题的抽象资源单位；score 仅为给定整数。',
      '可行条件：恰好选择 chooseCount 个互不重复候选；requiredGroups 中每组恰好一个；总 costUnits 不超过 maxCostUnits，总 effortUnits 不超过 maxEffortUnits；任何 incompatiblePairs 中的一对都不能同时选；每条 prerequisites 仅表示选择 selectedId 时必须也选择 requiresId，反向不成立。',
      '比较规则依次为：先最大化总 score；总 score 相同则最小化总 costUnits；仍相同则把每个集合的 id 按 ASCII 升序排列，逐项比较并选择字典序最小的数组。effortUnits 只用于可行性限制，不作为额外平局规则。',
      `完整事实：\n${JSON.stringify(selectionFacts, null, 2)}`,
      selectionContract, finalReportRule,
    ].join('\n\n'),
  },
  {
    id: 'source-precedence', version: 1, outputContract: precedenceContract,
    objective: [
      '根据下面自包含的文档快照，为各 entity 生成有来源引用的出货数据汇总。需要区分有效零值、证据缺失和较新但未批准的文档。',
      '每个 entity 独立选取 status 为 approved 且 revision 最大的一份完整快照；若同 revision 有多份 approved，选择 id 按 ASCII 升序最小者。draft 和 note 均无权提供任何最终字段，无论其 revision 多大。',
      '选定的是整份快照，不是逐字段拼接：选定快照没有的字段必须保持未知，不得从更早 approved、其他 entity、draft 或 note 回填。没有任何 approved 快照的 entity，selectedSourceId 以及所有字段 value/sourceId 都为 null。只处理 quantity、unitCents、dispatchDay 三个业务字段。',
      `完整事实：\n${JSON.stringify(precedenceFacts, null, 2)}`,
      precedenceContract, finalReportRule,
    ].join('\n\n'),
  },
]);

function ledgerAnswer(): JsonValue {
  const retained = new Map<string, LedgerRow>();
  const duplicates: LedgerRow[] = [];
  for (const row of ledgerRows) {
    if (retained.has(row.businessId)) duplicates.push(row);
    else retained.set(row.businessId, row);
  }
  const rows = [...retained.values()];
  const reversals = rows.filter(row => row.kind === 'reversal');
  const reversedBusinessIds = new Set(reversals.map(row => row.targetBusinessId));
  const active = rows.filter(row => row.kind !== 'reversal' && !reversedBusinessIds.has(row.businessId));
  const sales = active.filter(row => row.kind === 'sale');
  const refunds = active.filter(row => row.kind === 'refund');
  const ids = (values: LedgerRow[]) => values.map(row => row.id).sort();
  const sum = (values: LedgerRow[]) => values.reduce((total, row) => total + row.amountCents!, 0);
  const grossCents = sum(sales);
  const refundCents = sum(refunds);
  return {
    activeSaleRowIds: ids(sales), activeRefundRowIds: ids(refunds), duplicateRowIds: ids(duplicates),
    reversalRowIds: ids(reversals), reversedRowIds: ids(rows.filter(row => reversedBusinessIds.has(row.businessId))),
    grossCents, refundCents, netCents: grossCents - refundCents,
  };
}

function selectionSummary(candidates: readonly Candidate[]) {
  const totals = candidates.reduce((sum, item) => ({ score: sum.score + item.score, costUnits: sum.costUnits + item.costUnits, effortUnits: sum.effortUnits + item.effortUnits }), { score: 0, costUnits: 0, effortUnits: 0 });
  const groupCounts = { data: 0, analysis: 0, review: 0 };
  for (const item of candidates) groupCounts[item.group] += 1;
  return { selectedIds: candidates.map(item => item.id).sort(), totals, groupCounts };
}

function selectionViolations(candidates: readonly Candidate[]): string[] {
  const { selectedIds, totals, groupCounts } = selectionSummary(candidates);
  const ids = new Set(selectedIds);
  const errors: string[] = [];
  if (ids.size !== candidates.length) errors.push('selectedIds must not contain duplicate ids');
  if (candidates.length !== selectionFacts.chooseCount) errors.push('selectedIds violates chooseCount');
  if (selectionFacts.requiredGroups.some(group => groupCounts[group] !== 1)) errors.push('selectedIds violates required group counts');
  if (totals.costUnits > selectionFacts.maxCostUnits) errors.push('selectedIds exceeds the cost limit');
  if (totals.effortUnits > selectionFacts.maxEffortUnits) errors.push('selectedIds exceeds the effort limit');
  if (selectionFacts.incompatiblePairs.some(pair => pair.every(id => ids.has(id)))) errors.push('selectedIds contains an incompatible pair');
  if (selectionFacts.prerequisites.some(rule => ids.has(rule.selectedId) && !ids.has(rule.requiresId))) errors.push('selectedIds violates a prerequisite');
  return errors;
}

function selectionAnswer(): JsonValue {
  const feasible: ReturnType<typeof selectionSummary>[] = [];
  for (let mask = 0; mask < 2 ** selectionFacts.candidates.length; mask += 1) {
    const chosen = selectionFacts.candidates.filter((_, index) => (mask & (1 << index)) !== 0);
    if (selectionViolations(chosen).length === 0) feasible.push(selectionSummary(chosen));
  }
  feasible.sort((a, b) => b.totals.score - a.totals.score || a.totals.costUnits - b.totals.costUnits || asciiCompare(a.selectedIds.join(','), b.selectedIds.join(',')));
  const best = feasible[0];
  if (!best) throw new Error('P11 selection fixture has no feasible solution');
  return { ...best, tiedBeforeIdRule: feasible.filter(value => value.totals.score === best.totals.score && value.totals.costUnits === best.totals.costUnits).length };
}

function asciiCompare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

function precedenceAnswer(): JsonValue {
  const fields: EvidenceField[] = ['dispatchDay', 'quantity', 'unitCents'];
  const items = [...precedenceFacts.entityIds].sort().map(entityId => {
    const source = precedenceFacts.sources.filter(value => value.entityId === entityId && value.status === 'approved')
      .sort((a, b) => b.revision - a.revision || asciiCompare(a.id, b.id))[0];
    const field = (name: EvidenceField) => {
      const value = source?.[name] ?? null;
      return { value, sourceId: value === null ? null : source!.id };
    };
    const quantity = field('quantity');
    const unitCents = field('unitCents');
    return {
      entityId, selectedSourceId: source?.id ?? null, quantity, unitCents, dispatchDay: field('dispatchDay'),
      lineTotalCents: typeof quantity.value === 'number' && typeof unitCents.value === 'number' ? quantity.value * unitCents.value : null,
      missingFields: fields.filter(name => source?.[name] === undefined),
    };
  });
  const knownSubtotalCents = items.reduce((sum, item) => sum + (item.lineTotalCents ?? 0), 0);
  const allLineTotalsKnown = items.every(item => item.lineTotalCents !== null);
  return { items, knownSubtotalCents, allLineTotalsKnown, grandTotalCents: allLineTotalsKnown ? knownSubtotalCents : null };
}

/** Evaluator/test API only. Never append this value to a model objective or prompt. */
export function expectedP11Answer(fixtureId: string): JsonValue {
  switch (fixtureId) {
    case 'ledger-reconciliation': return ledgerAnswer();
    case 'constrained-selection': return selectionAnswer();
    case 'source-precedence': return precedenceAnswer();
    default: throw new Error(`Unknown P11 fixture: ${fixtureId}`);
  }
}

/** JSON.parse accepts duplicate keys; separately reject them, including escaped aliases. */
export function parseExactJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  let cursor = 0;
  const whitespace = () => { while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor += 1; };
  const string = (): string => {
    const start = cursor++;
    while (cursor < text.length) {
      if (text[cursor] === '\\') cursor += 2;
      else if (text[cursor++] === '"') return JSON.parse(text.slice(start, cursor)) as string;
    }
    throw new Error('Unterminated JSON string');
  };
  const value = (): void => {
    whitespace();
    if (text[cursor] === '{') {
      cursor += 1; whitespace();
      const keys = new Set<string>();
      while (text[cursor] !== '}') {
        const key = string();
        if (keys.has(key)) throw new Error(`Duplicate JSON key: ${key}`);
        keys.add(key); whitespace(); cursor += 1; value(); whitespace();
        if (text[cursor] === ',') { cursor += 1; whitespace(); }
        else break;
      }
      cursor += 1;
    } else if (text[cursor] === '[') {
      cursor += 1; whitespace();
      while (text[cursor] !== ']') {
        value(); whitespace();
        if (text[cursor] === ',') { cursor += 1; whitespace(); }
        else break;
      }
      cursor += 1;
    } else if (text[cursor] === '"') string();
    else while (cursor < text.length && !/[\s,\]}]/.test(text[cursor]!)) cursor += 1;
  };
  value();
  return parsed;
}

export function compareExact(actual: unknown, expected: JsonValue, path: string, errors: string[]): void {
  if (expected === null) {
    if (actual !== null) errors.push(`${path}: must be null; missing evidence is not zero`);
  } else if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isSafeInteger(actual) || actual < 0) errors.push(`${path}: must be a nonnegative safe JSON integer`);
    else if (actual !== expected) errors.push(`${path}: expected ${expected}, received ${actual}`);
  } else if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) { errors.push(`${path}: must be an array`); return; }
    if (actual.length !== expected.length) errors.push(`${path}: expected ${expected.length} entries, received ${actual.length}`);
    expected.forEach((item, index) => compareExact(actual[index], item, `${path}[${index}]`, errors));
  } else if (typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) { errors.push(`${path}: must be an object`); return; }
    const record = actual as Record<string, unknown>;
    for (const key of Object.keys(record)) if (!Object.hasOwn(expected, key)) errors.push(`${path}.${key}: extra field`);
    for (const [key, item] of Object.entries(expected)) {
      if (!Object.hasOwn(record, key)) errors.push(`${path}.${key}: missing field`);
      else compareExact(record[key], item, `${path}.${key}`, errors);
    }
  } else if (actual !== expected) {
    errors.push(`${path}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
}

export function gradeP11Report(fixtureId: string, finalReport: unknown): P11Grade {
  if (!P11_FIXTURES.some(fixture => fixture.id === fixtureId)) return { passed: false, errors: [`Unknown P11 fixture: ${fixtureId}`] };
  if (typeof finalReport !== 'string' || finalReport.length === 0 || finalReport.length > 24000) return { passed: false, errors: ['finalReport must be a nonempty JSON text of at most 24000 characters'] };
  let actual: unknown;
  try { actual = parseExactJson(finalReport); }
  catch (error) { return { passed: false, errors: [`finalReport is not strict JSON: ${error instanceof Error ? error.message : String(error)}`] }; }
  const errors: string[] = [];
  compareExact(actual, expectedP11Answer(fixtureId), '$', errors);
  if (fixtureId === 'constrained-selection' && actual !== null && typeof actual === 'object' && 'selectedIds' in actual && Array.isArray(actual.selectedIds)) {
    const chosen: Candidate[] = [];
    for (const id of actual.selectedIds) {
      const candidate = selectionFacts.candidates.find(value => value.id === id);
      if (candidate) chosen.push(candidate);
      else errors.push(`selectedIds references an unknown candidate: ${JSON.stringify(id)}`);
    }
    errors.push(...selectionViolations(chosen));
  }
  return { passed: errors.length === 0, errors };
}
