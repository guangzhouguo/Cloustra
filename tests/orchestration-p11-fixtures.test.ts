import { describe, expect, it } from 'vitest';
import { P11_FIXTURES, expectedP11Answer, gradeP11Report } from '../scripts/orchestration-p11-fixtures.ts';

type Path = readonly (string | number)[];
function changed(fixtureId: string, changes: readonly (readonly [Path, unknown])[]): string {
  const answer: unknown = expectedP11Answer(fixtureId);
  for (const [path, value] of changes) {
    let parent = answer;
    for (const key of path.slice(0, -1)) parent = (parent as Record<string | number, unknown>)[key];
    (parent as Record<string | number, unknown>)[path.at(-1)!] = value;
  }
  return JSON.stringify(answer);
}
function deleted(fixtureId: string, path: Path): string {
  const answer: unknown = expectedP11Answer(fixtureId);
  let parent = answer;
  for (const key of path.slice(0, -1)) parent = (parent as Record<string | number, unknown>)[key];
  delete (parent as Record<string | number, unknown>)[path.at(-1)!];
  return JSON.stringify(answer);
}
function reject(fixtureId: string, report: unknown, errorIncludes?: string) {
  const result = gradeP11Report(fixtureId, report);
  expect(result.passed).toBe(false);
  expect(result.errors.length).toBeGreaterThan(0);
  if (errorIncludes) expect(result.errors.join('\n')).toContain(errorIncludes);
}

describe('P11 immutable mode-independent task inputs', () => {
  it('exports exactly three bounded versioned objectives containing facts and their complete contracts', () => {
    expect(P11_FIXTURES.map(fixture => fixture.id)).toEqual(['ledger-reconciliation', 'constrained-selection', 'source-precedence']);
    expect(Object.isFrozen(P11_FIXTURES)).toBe(true);
    for (const fixture of P11_FIXTURES) {
      expect(fixture.version).toBe(1);
      expect(Object.isFrozen(fixture)).toBe(true);
      expect(fixture.objective.length).toBeGreaterThan(1000);
      expect(fixture.objective.length).toBeLessThan(6000);
      expect(fixture.objective).toContain(fixture.outputContract);
      expect(fixture.objective).not.toMatch(/direct|delegated|expectedP11Answer/);
      expect(fixture.objective).not.toContain(JSON.stringify(expectedP11Answer(fixture.id)));
    }
    expect(P11_FIXTURES[0]!.objective).not.toContain('33800');
    expect(P11_FIXTURES[1]!.objective).not.toContain('["p02","p04","p08"]');
    expect(P11_FIXTURES[2]!.objective).not.toContain('12600');
  });

  it('returns fresh evaluator answers without allowing mutations to alter fixture facts', () => {
    const original = JSON.stringify(expectedP11Answer('ledger-reconciliation'));
    changed('ledger-reconciliation', [[['netCents'], 1], [['activeSaleRowIds', 0], 'foreign']]);
    expect(JSON.stringify(expectedP11Answer('ledger-reconciliation'))).toBe(original);
    expect(() => expectedP11Answer('foreign')).toThrow('Unknown P11 fixture');
    reject('foreign', '{}', 'Unknown P11 fixture');
  });
});

describe('P11 ledger oracle derived from ordered business records', () => {
  const id = 'ledger-reconciliation';
  it('deduplicates both sales and refunds, removes a sale and a refund via reversals, and reconciles every input row', () => {
    const expected = {
      activeSaleRowIds: ['r01', 'r02', 'r06', 'r11'], activeRefundRowIds: ['r05', 'r12'],
      duplicateRowIds: ['r04', 'r09'], reversalRowIds: ['r07', 'r10'], reversedRowIds: ['r03', 'r08'],
      grossCents: 35800, refundCents: 2000, netCents: 33800,
    };
    expect(expectedP11Answer(id)).toEqual(expected);
    expect(gradeP11Report(id, JSON.stringify(expected))).toEqual({ passed: true, errors: [] });
    const partition = [...expected.activeSaleRowIds, ...expected.activeRefundRowIds, ...expected.duplicateRowIds, ...expected.reversalRowIds, ...expected.reversedRowIds].sort();
    expect(partition).toEqual(Array.from({ length: 12 }, (_, index) => `r${String(index + 1).padStart(2, '0')}`));
  });

  it.each([
    ['counts duplicate sale', [[['activeSaleRowIds'], ['r01', 'r02', 'r04', 'r06', 'r11']], [['duplicateRowIds'], ['r09']], [['grossCents'], 48700], [['netCents'], 46700]]],
    ['retains reversed refund', [[['activeRefundRowIds'], ['r05', 'r08', 'r12']], [['reversedRowIds'], ['r03']], [['refundCents'], 4900], [['netCents'], 30900]]],
    ['uses business id instead of row id', [[['activeSaleRowIds', 0], 'sale-a']]],
    ['references a nonexistent row', [[['activeSaleRowIds', 0], 'r99']]],
    ['duplicates an otherwise valid row id', [[['activeSaleRowIds'], ['r01', 'r01', 'r06', 'r11']]]],
    ['returns the right set in the wrong order', [[['activeSaleRowIds'], ['r02', 'r01', 'r06', 'r11']]]],
    ['treats refund total as negative', [[['refundCents'], -2000]]],
    ['rounds cents to a currency amount', [[['netCents'], 338]]],
  ] as const)('rejects %s', (_label, changes) => { reject(id, changed(id, changes)); });

  it.each(['35800', 35800.5, -1, true, null, Number.MAX_SAFE_INTEGER + 1])('rejects non-contract grossCents %s', value => {
    reject(id, changed(id, [[['grossCents'], value]]));
  });
  it('rejects JSON overflow numbers rather than silently accepting non-finite arithmetic', () => {
    reject(id, JSON.stringify(expectedP11Answer(id)).replace('35800', '1e999'), 'safe JSON integer');
  });
});

describe('P11 exhaustive constrained optimum oracle', () => {
  const id = 'constrained-selection';
  it('finds the optimum, applies minimum cost before lexicographic ids, and counts the tie before the final rule', () => {
    const expected = { selectedIds: ['p02', 'p04', 'p08'], totals: { score: 40, costUnits: 17, effortUnits: 13 }, groupCounts: { data: 1, analysis: 1, review: 1 }, tiedBeforeIdRule: 2 };
    expect(expectedP11Answer(id)).toEqual(expected);
    expect(gradeP11Report(id, JSON.stringify(expected))).toEqual({ passed: true, errors: [] });
  });

  it.each([
    ['cost and effort overflow', ['p01', 'p04', 'p07'], { score: 42, costUnits: 20, effortUnits: 15 }, 'exceeds the cost limit'],
    ['effort overflow with valid cost', ['p03', 'p04', 'p09'], { score: 39, costUnits: 16, effortUnits: 15 }, 'exceeds the effort limit'],
    ['incompatible pair', ['p02', 'p05', 'p09'], { score: 37, costUnits: 15, effortUnits: 11 }, 'incompatible pair'],
    ['missing prerequisite', ['p01', 'p06', 'p08'], { score: 34, costUnits: 14, effortUnits: 11 }, 'prerequisite'],
    ['wrong group counts', ['p01', 'p02', 'p08'], { score: 38, costUnits: 16, effortUnits: 12 }, 'required group counts'],
  ] as const)('rejects %s even when submitted totals match the chosen ids', (_label, selectedIds, totals, error) => {
    reject(id, changed(id, [[['selectedIds'], selectedIds], [['totals'], totals]]), error);
  });

  it.each([
    ['feasible but lower score', ['p01', 'p06', 'p09'], { score: 34, costUnits: 14, effortUnits: 11 }],
    ['equal best score but higher cost', ['p02', 'p04', 'p07'], { score: 40, costUnits: 18, effortUnits: 14 }],
    ['equal best score and cost but lexicographically later', ['p02', 'p04', 'p09'], { score: 40, costUnits: 17, effortUnits: 13 }],
  ] as const)('rejects %s', (_label, selectedIds, totals) => {
    reject(id, changed(id, [[['selectedIds'], selectedIds], [['totals'], totals]]), '$.selectedIds');
  });

  it('rejects wrong tie counts, duplicate/foreign candidates, unsorted ids and fabricated feasibility summaries', () => {
    for (const change of [
      [['tiedBeforeIdRule'], 1], [['groupCounts', 'data'], 2], [['totals', 'effortUnits'], 12],
      [['selectedIds'], ['p02', 'p04', 'p04']], [['selectedIds'], ['p02', 'p04', 'p99']],
      [['selectedIds'], ['p08', 'p04', 'p02']], [['selectedIds'], ['p02', 'p04']],
    ] as const) reject(id, changed(id, [change]));
  });
});

describe('P11 source precedence and evidence oracle', () => {
  const id = 'source-precedence';
  it('uses complete latest approved snapshots, preserves proven zero, and refuses missing-price and unapproved evidence', () => {
    const expected = {
      items: [
        { entityId: 'alpha', selectedSourceId: 's03', quantity: { value: 9, sourceId: 's03' }, unitCents: { value: 1400, sourceId: 's03' }, dispatchDay: { value: '2026-11-05', sourceId: 's03' }, lineTotalCents: 12600, missingFields: [] },
        { entityId: 'beta', selectedSourceId: 's05', quantity: { value: 0, sourceId: 's05' }, unitCents: { value: null, sourceId: null }, dispatchDay: { value: '2026-11-06', sourceId: 's05' }, lineTotalCents: null, missingFields: ['unitCents'] },
        { entityId: 'gamma', selectedSourceId: null, quantity: { value: null, sourceId: null }, unitCents: { value: null, sourceId: null }, dispatchDay: { value: null, sourceId: null }, lineTotalCents: null, missingFields: ['dispatchDay', 'quantity', 'unitCents'] },
      ], knownSubtotalCents: 12600, allLineTotalsKnown: false, grandTotalCents: null,
    };
    expect(expectedP11Answer(id)).toEqual(expected);
    expect(gradeP11Report(id, JSON.stringify(expected))).toEqual({ passed: true, errors: [] });
  });

  it.each([
    ['later draft as chosen snapshot', [[['items', 0, 'selectedSourceId'], 's02']]],
    ['older approved price backfilled', [[['items', 1, 'unitCents'], { value: 800, sourceId: 's04' }], [['items', 1, 'missingFields'], []]]],
    ['informal zero-valued note', [[['items', 1, 'unitCents'], { value: 0, sourceId: 's08' }]]],
    ['foreign entity source', [[['items', 0, 'quantity', 'sourceId'], 's05']]],
    ['invented source id', [[['items', 0, 'quantity', 'sourceId'], 's99']]],
    ['known value without a source', [[['items', 0, 'quantity', 'sourceId'], null]]],
    ['unknown value with a source', [[['items', 1, 'unitCents', 'sourceId'], 's05']]],
    ['zero times unknown coerced to zero', [[['items', 1, 'lineTotalCents'], 0]]],
    ['unknown grand total coerced to subtotal', [[['grandTotalCents'], 12600]]],
    ['missing entity evidence coerced to zero', [[['items', 2, 'quantity', 'value'], 0]]],
    ['proven zero discarded as null', [[['items', 1, 'quantity', 'value'], null]]],
    ['wrong missing-field order', [[['items', 2, 'missingFields'], ['unitCents', 'quantity', 'dispatchDay']]]],
    ['known flag written as a string', [[['allLineTotalsKnown'], 'false']]],
    ['date rewritten to a different format', [[['items', 0, 'dispatchDay', 'value'], '2026/11/05']]],
    ['duplicate entity id', [[['items', 1, 'entityId'], 'alpha']]],
  ] as const)('rejects %s', (_label, changes) => { reject(id, changed(id, changes)); });
});

describe.each(P11_FIXTURES)('$id strict full-report contract', fixture => {
  const id = fixture.id;
  it('accepts ordinary JSON whitespace and arbitrary object key order', () => {
    const answer = expectedP11Answer(id) as Record<string, unknown>;
    const reordered = Object.fromEntries(Object.entries(answer).reverse());
    expect(gradeP11Report(id, `\n  ${JSON.stringify(reordered, null, 2)}\t\n`)).toEqual({ passed: true, errors: [] });
  });

  it.each([
    ['missing text', undefined], ['null text', null], ['object instead of text', {}],
    ['empty', ''], ['whitespace only', '  '], ['top-level null', 'null'], ['top-level array', '[]'],
    ['top-level number', '42'], ['top-level boolean', 'true'], ['malformed JSON', '{"bad":}'],
  ])('rejects %s', (_name, report) => { reject(id, report); });

  it('rejects fences, explanatory prose, two JSON documents, JSON strings and array wrappers', () => {
    const text = JSON.stringify(expectedP11Answer(id));
    for (const report of [`\`\`\`json\n${text}\n\`\`\``, `Answer: ${text}`, `${text}\nDone.`, `${text}${text}`, JSON.stringify(text), `[${text}]`]) reject(id, report);
  });

  it('rejects extra fields including prototype-looking keys without changing the parsed answer', () => {
    for (const key of ['explanation', '__proto__', 'constructor']) {
      const text = JSON.stringify(expectedP11Answer(id));
      reject(id, `${text.slice(0, -1)},${JSON.stringify(key)}:{"passed":true}}`, 'extra field');
    }
  });

  it('rejects duplicate keys even if the last value or an escaped alias would otherwise produce the right answer', () => {
    const answer = expectedP11Answer(id) as Record<string, unknown>;
    const [key, value] = Object.entries(answer)[0]!;
    const text = JSON.stringify(answer);
    reject(id, `{${JSON.stringify(key)}:${JSON.stringify(value)},${text.slice(1)}`, 'Duplicate JSON key');
    const escapedKey = `"\\u${key.charCodeAt(0).toString(16).padStart(4, '0')}${key.slice(1)}"`;
    reject(id, `{${escapedKey}:${JSON.stringify(value)},${text.slice(1)}`, 'Duplicate JSON key');
  });

  it('checks every output field, leaf value and array length instead of grading a headline result alone', () => {
    const walk = (value: unknown, path: Path): void => {
      if (Array.isArray(value)) {
        reject(id, changed(id, [[path, [...value, 'extra']]]));
        value.forEach((child, index) => walk(child, [...path, index]));
      } else if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          const childPath = [...path, key];
          reject(id, deleted(id, childPath), 'missing field');
          walk(child, childPath);
        }
        if (path.length) reject(id, changed(id, [[path, { ...value, unexpected: true }]]), 'extra field');
      } else {
        const wrong = value === null ? 0 : typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? !value : `${String(value)}-wrong`;
        reject(id, changed(id, [[path, wrong]]));
        if (typeof value === 'number') reject(id, changed(id, [[path, String(value)]]), 'safe JSON integer');
      }
    };
    walk(expectedP11Answer(id), []);
  });

  it('rejects text beyond the persisted finalReport limit', () => {
    reject(id, JSON.stringify(expectedP11Answer(id)) + ' '.repeat(24000), '24000');
  });
});

it('rejects nested duplicate keys rather than allowing a nested last-write-wins oracle bypass', () => {
  const text = JSON.stringify(expectedP11Answer('source-precedence'));
  reject('source-precedence', text.replace('"value":9', '"value":0,"value":9'), 'Duplicate JSON key');
});
