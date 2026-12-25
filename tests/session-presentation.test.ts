import { expect, it } from 'vitest';
import { presentSessionDetail } from '../src/server/session-presentation';
import { expandActivityItems } from '../src/shared/conversation';
import type { SessionDetail, SessionItem } from '../src/shared/types';

const item = (id: string, role: SessionItem['role'], turnId = 'turn-a', extra: Partial<SessionItem> = {}): SessionItem => ({
  id, role, turnId, kind: role === 'tool' ? 'commandExecution' : 'message', text: id, timestamp: null, ...extra,
});
const detail = (items: SessionItem[]): SessionDetail => ({
  session: { id: 'session', provider: 'codex', title: 'Example', cwd: '', model: null, updatedAt: '', archived: false,
    state: 'unknown', stateSource: 'persisted', capabilities: { read: true, send: false, interrupt: false } },
  items, totalItems: items.length, coverage: 'partial', coverageNote: 'Source window', observedAt: '',
  usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: '', note: '' },
});

it('sends one process record per turn to legacy clients while preserving messages and all source summaries', () => {
  const source = detail([item('request', 'user'), item('one', 'tool'), item('progress', 'assistant'),
    item('two', 'tool'), item('three', 'system'), item('reply', 'assistant')]);
  const before = structuredClone(source);
  const output = presentSessionDetail(source);
  expect(output.items.map(i => i.role)).toEqual(['user', 'tool', 'assistant', 'assistant']);
  expect(output.items[1].kind).toBe('activityGroup');
  expect(output.items[1].activityItems?.map(i => i.id)).toEqual(['one', 'two', 'three']);
  expect(output.items[1].text).toContain('3 项');
  expect(output.items[1].text).toContain('one');
  expect(output.items[1].text).toContain('three');
  expect(output.totalItems).toBe(6);
  expect(source).toEqual(before);
  expect(presentSessionDetail(output)).toEqual(output);
});

it('keeps user steering, native turn boundaries, and missing-turn adjacency intact', () => {
  const output = presentSessionDetail(detail([
    item('one', 'tool'), item('steer', 'user'), item('two', 'tool'), item('three', 'tool', 'turn-b'),
    item('four', 'tool', ''), item('progress', 'assistant', ''), item('five', 'tool', ''),
  ]));
  expect(output.items.map(i => i.role)).toEqual(['tool', 'user', 'tool', 'tool', 'tool', 'assistant', 'tool']);
  expect(new Set(output.items.map(i => i.id)).size).toBe(output.items.length);
});

it.each(['completed','failed','interrupted'] as const)('preserves the order and phase of steering replies in %s snapshots',turnStatus=>{
  const message=(id:string,role:SessionItem['role'],extra:Partial<SessionItem>={})=>item(id,role,'turn-a',{turnStatus,...extra});
  const progress={assistantPhase:'commentary'} as const;
  const source=detail([message('request','user'),message('start','tool'),message('steer-1','user'),
    message('answer-1','assistant',progress),message('check','tool'),message('steer-2','user'),
    message('answer-2','assistant',progress),message('update','assistant',progress),message('finish','tool')]);
  const snapshot=presentSessionDetail(source);
  expect(expandActivityItems(snapshot.items)).toEqual(source.items);
  expect(snapshot.items.filter(i=>i.role==='assistant').map(i=>[i.id,i.assistantPhase])).toEqual([
    ['answer-1','commentary'],['answer-2','commentary']]);
  expect(presentSessionDetail(snapshot)).toEqual(snapshot);
});

it('keeps failures, live status and incomplete warnings in the grouped process without inventing completion', () => {
  const output = presentSessionDetail(detail([
    item('failed', 'tool', 'turn-a', { activityStatus: 'failed', exitCode: 1 }),
    item('live', 'tool', 'turn-a', { activityStatus: 'inProgress' }),
    item('bad', 'system', 'turn-a', { readWarning: 'unreadable' }),
  ]));
  expect(output.items).toHaveLength(1);
  expect(output.items[0].text).toContain('1 项未成功');
  expect(output.items[0].text).toContain('进行中');
  expect(output.items[0].text).toContain('部分内容未展开');
  expect(output.items[0].text).not.toContain('已完成');
});

it('projects interim commentary and tools into a single elapsed process for old and new clients without losing source text', () => {
  const meta = { turnStatus: 'completed', turnDurationMs: 607000 } as const;
  const source = detail([item('request', 'user', 'turn-a', meta),
    item('progress-one', 'assistant', 'turn-a', { ...meta, assistantPhase: 'commentary' }),
    item('tool', 'tool', 'turn-a', meta),
    item('progress-two', 'assistant', 'turn-a', { ...meta, assistantPhase: 'commentary' }),
    item('final', 'assistant', 'turn-a', { ...meta, assistantPhase: 'final' })]);
  const before = structuredClone(source);
  const output = presentSessionDetail(source);
  expect(output.items.map(i => i.role)).toEqual(['user', 'tool', 'assistant']);
  expect(output.items[1].text).toContain('用时 10分7秒');
  expect(output.items[1].text).toContain('progress-one');
  expect(output.items[1].text).toContain('progress-two');
  expect(output.items[1].activityItems?.map(i => i.id)).toEqual(['progress-one', 'tool', 'progress-two']);
  expect(output.items[2].text).toBe('final');
  expect(presentSessionDetail(output)).toEqual(output);
  expect(source).toEqual(before);
});
