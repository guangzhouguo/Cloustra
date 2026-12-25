import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SessionItem } from '../shared/types';
import { conversationEntries, SessionConversation } from './SessionConversation';
import { presentSessionDetail } from '../server/session-presentation';
import type { SessionDetail } from '../shared/types';
import { expandActivityItems } from '../shared/conversation';
import { activitySummary } from '../shared/conversation';
import { conversationDisplayEntries } from '../shared/conversation';

const item = (id: string, role: SessionItem['role'], turnId?: string, extra: Partial<SessionItem> = {}): SessionItem => ({
  id, role, turnId, text: id, kind: role === 'tool' ? 'commandExecution' : 'message', timestamp: null, ...extra,
});

it('shows generated artwork outside the collapsed process record, once, while preserving its tool identity',()=>{
  const generated=item('generated','tool','a',{kind:'imageGeneration',activityStatus:'completed',turnStatus:'completed',images:[{id:'generated-image',name:'generated.png',url:'/api/session-images/fixture-token'}]});
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item('request','user','a'),generated,item('reply','assistant','a')]}/>);
  expect(html.match(/aria-label="放大查看 generated.png"/g)).toHaveLength(1);
  const imageAt=html.indexOf('aria-label="放大查看 generated.png"'),detailsAt=html.indexOf('<details');
  expect(detailsAt).toBeGreaterThan(-1);
  expect(imageAt).toBeGreaterThan(html.indexOf('>reply<'));
  expect(generated.role).toBe('tool');
});

it('places generated images beneath their own final answer across steering, without moving the original records',()=>{
  const image=(id:string,turnId:string)=>item(id,'tool',turnId,{kind:'imageGeneration',activityStatus:'completed',turnStatus:'completed',
    images:[{id,name:id+'.png',url:'/api/session-images/'+id}]});
  const reply=(id:string,turnId:string)=>item(id,'assistant',turnId,{assistantPhase:'final',turnStatus:'completed'});
  const rows=[item('request','user','a'),image('first','a'),item('steer','user','a',{turnStatus:'completed'}),
    image('second','a'),reply('answer','a'),image('late','a'),item('next','user','b'),reply('other','b')];
  const original=structuredClone(rows);
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={rows}/>);
  const positions=['>steer<','>answer<','title="first.png"','title="second.png"','title="late.png"','>next<','>other<'].map(text=>html.indexOf(text));
  expect(positions.every((n,i)=>n>=0&&(!i||n>positions[i-1]))).toBe(true);
  expect(html.match(/class="generated-image-choices"/g)).toHaveLength(1);
  expect(html.match(/aria-label="放大查看 /g)).toHaveLength(1);
  expect(rows).toEqual(original);
});

it('groups standalone image results from app-server with their final message',()=>{
  const image=item('draw','assistant','a',{kind:'imageGeneration',text:'',images:[{id:'result',name:'output.png',url:'/api/session-images/fixture-token'}]});
  const items=[image,item('progress','assistant','a',{assistantPhase:'commentary'}),item('adjust','user','a'),item('done','assistant','a',{assistantPhase:'final'})];
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={items}/>);
  expect(html.indexOf('>done<')).toBeGreaterThan(html.indexOf('>adjust<'));
  expect(html.indexOf('放大查看 output.png')).toBeGreaterThan(html.indexOf('>done<'));
  expect(html.match(/放大查看 output.png/g)).toHaveLength(1);
});

it('keeps output visible in its own turn while the final answer is missing',()=>{
  const generated=item('pending','tool','a',{kind:'imageGeneration',images:[{id:'draft',name:'draft.png',url:'/api/session-images/draft'}]});
  const html=renderToStaticMarkup(<SessionConversation application="codex" items={[generated,item('elsewhere','assistant','b',{assistantPhase:'final'})]}/>);
  expect(html.indexOf('放大查看 draft.png')).toBeGreaterThan(-1);
  expect(html.indexOf('放大查看 draft.png')).toBeLessThan(html.indexOf('>elsewhere<'));
});

it('shows one activity entry for a turn even when progress messages separate tools, preserving every message', () => {
  const items = [item('request', 'user', 'a'), item('tool-1', 'tool', 'a'), item('progress', 'assistant', 'a'), item('tool-2', 'tool', 'a'), item('reply', 'assistant', 'a')];
  const entries = conversationEntries(items);
  expect(entries.map(entry => entry.type === 'message' ? entry.item.id : 'activity')).toEqual(['request', 'activity', 'progress', 'reply']);
  expect(entries.filter(entry => entry.type === 'activity').flatMap(entry => entry.items.map(record => record.id))).toEqual(['tool-1', 'tool-2']);
  expect(items.map(record => record.id)).toEqual(['request', 'tool-1', 'progress', 'tool-2', 'reply']);
});

it('starts a new group at user input and native turn boundaries, including reused item IDs', () => {
  const entries = conversationEntries([item('same', 'tool', 'a'), item('steering', 'user', 'a'), item('next', 'tool', 'a'), item('same', 'tool', 'b')]);
  expect(entries.map(entry => entry.type)).toEqual(['activity', 'message', 'activity', 'activity']);
  expect(new Set(entries.map(entry => entry.key)).size).toBe(4);
});

it('only merges adjacent activities when the source has no turn identity', () => {
  const entries = conversationEntries([item('first', 'tool'), item('second', 'tool'), item('reply', 'assistant'), item('third', 'tool')]);
  expect(entries.map(entry => entry.type)).toEqual(['activity', 'message', 'activity']);
  expect(entries[0].type === 'activity' && entries[0].items.map(record => record.id)).toEqual(['first', 'second']);
});

it('never deletes equal text from distinct messages and keeps group keys stable as records update', () => {
  const first = item('run', 'tool', 'a', { revision: 1 });
  const entries = conversationEntries([first]);
  const updated = conversationEntries([{ ...first, revision: 2, text: 'finished' }, item('new', 'tool', 'a')]);
  expect(entries[0].key).toBe(updated[0].key);
  const repeated = conversationEntries([item('one', 'assistant', 'a', { text: '你好' }), item('two', 'assistant', 'b', { text: '你好' })]);
  expect(repeated).toHaveLength(2);
});

it('keeps an activity disclosure mounted when older records scroll out of the history limit', () => {
  const before = conversationEntries([item('user', 'user', 'a'), item('old', 'tool', 'a'), item('newer', 'tool', 'a')]);
  const after = conversationEntries([item('newer', 'tool', 'a'), item('latest', 'tool', 'a')]);
  expect(before.find(entry => entry.type === 'activity')?.key).toBe(after[0].key);
});

it('renders many tools as a single closed disclosure, with all original summaries available inside', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={Array.from({ length: 20 }, (_, n) => item(`record-${n}`, 'tool', 'a'))}/>);
  expect(html.match(/<details/g)).toHaveLength(1);
  expect(html).not.toContain('<details open');
  expect(html).not.toContain('class="tool-message"');
  expect(html).toContain('20 项');
  expect(html).toContain('record-0');
  expect(html).toContain('record-19');
});

it('keeps tool failures and incomplete records in details without warning badges in the summary', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
    item('failed', 'tool', 'a', { activityStatus: 'failed', exitCode: 1 }),
    item('nonzero', 'tool', 'a', { exitCode: 2 }),
    item('bad-record', 'system', 'a', { readWarning: 'unreadable' }),
    item('ordinary', 'tool', 'a', { text: 'check for the word failed', activityStatus: 'completed' }),
  ]}/>);
  const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'));
  expect(summary).not.toContain('未成功');
  expect(summary).not.toContain('部分内容未展开');
  expect(html).toContain('2 项未成功');
  expect(summary).not.toContain('已完成');
  expect(html).toContain('bad-record');
});

it('keeps live activity visible while the group is collapsed and escapes source record text', () => {
  const html = renderToStaticMarkup(<SessionConversation application="zcode" items={[item('live', 'tool', 'a', { kind: 'unknownActivity', activityStatus: 'inProgress', text: '<script>private</script>' })]}/>);
  expect(html.slice(0, html.indexOf('</summary>'))).toContain('进行中');
  expect(html).toContain('&lt;script&gt;private&lt;/script&gt;');
  expect(html).not.toContain('<script>');
});

it('renders service-grouped activity with the same keys, messages and detail records as raw activity', () => {
  const items = [item('request', 'user', 'a'), item('one', 'tool', 'a'), item('progress', 'assistant', 'a'), item('two', 'tool', 'a'), item('reply', 'assistant', 'a')];
  const presented = presentSessionDetail({ items, session: { capabilities: {} } } as SessionDetail);
  expect(conversationEntries(presented.items)).toEqual(conversationEntries(items));
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={presented.items}/>);
  expect(html.match(/<details/g)).toHaveLength(1);
  expect(html).toContain('2 项');
  expect(html).toContain('<p>one</p>');
  expect(html).toContain('<p>two</p>');
});

it('shows a verified native action as the compact activity caption', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[item('reading', 'tool', 'a', { activityStatus: 'inProgress', activityLabel: '正在读取 types.ts' })]}/>);
  const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'));
  expect(summary).toContain('正在读取 types.ts');
  expect(summary).not.toContain('命令执行');
});

it('preserves invalid or nested activity containers instead of losing their contents', () => {
  const malformed = [
    item('empty', 'tool', 'a', { kind: 'activityGroup', activityItems: [] }),
    item('not-array', 'tool', 'a', { kind: 'activityGroup', activityItems: 'bad' as never }),
    item('has-message', 'tool', 'a', { kind: 'activityGroup', activityItems: [item('user', 'user', 'a')] }),
    item('nested', 'tool', 'a', { kind: 'activityGroup', activityItems: [item('inner', 'tool', 'a', { kind: 'activityGroup', activityItems: [item('leaf', 'tool', 'a')] })] }),
  ];
  expect(expandActivityItems(malformed)).toEqual(malformed);
});

it('expands individual file actions with readable command labels instead of technical summaries', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
    item('files', 'tool', 'a', { activityStatus: 'completed', text: '命令执行 · 退出码 0 · completed', activitySteps: [
      { kind: 'read', label: '已读取', fileName: 'ApplicationWorkspace.tsx', filePath: '/project/src/ApplicationWorkspace.tsx' },
      { kind: 'read', label: '已读取', fileName: 'CodexConnectionHelp.tsx', filePath: '/project/src/CodexConnectionHelp.tsx' },
      { kind: 'read', label: '已读取', fileName: 'styles.css', filePath: '/project/src/styles.css' },
      { kind: 'read', label: '已读取', fileName: 'styles.css', filePath: '/project/src/styles.css' },
    ] }),
    item('command', 'tool', 'a', { activityStatus: 'completed', exitCode: 0, text: '命令执行 · 退出码 0 · completed' }),
  ]}/>);
  expect(html.match(/<li/g)).toHaveLength(5);
  expect(html).toContain('5 项');
  expect(html).toContain('ApplicationWorkspace.tsx');
  expect(html).toContain('CodexConnectionHelp.tsx');
  expect(html).toContain('title="/project/src/styles.css"');
  expect(html).toContain('已运行命令');
  expect(html).not.toContain('退出码 0');
  expect(html).not.toContain('completed');
});

it('keeps failed action details accessible and escapes filenames and agent names', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
    item('command', 'tool', 'a', { activityStatus: 'failed', exitCode: 7, text: '命令执行 · 退出码 7 · failed' }),
    item('agent', 'tool', 'a', { kind: 'subAgentActivity', activitySteps: [{ kind: 'agent', label: '<audit> 开始工作' }] }),
    item('file', 'tool', 'a', { activitySteps: [{ kind: 'read', label: '已读取', fileName: '<script>.ts', filePath: '/project/<script>.ts' }] }),
  ]}/>);
  expect(html).toContain('命令运行失败');
  expect(html).toContain('退出码 7');
  expect(html).toContain('查看详情');
  expect(html).toContain('&lt;audit&gt; 开始工作');
  expect(html).toContain('&lt;script&gt;.ts');
  expect(html).not.toContain('<script>');
});

it('omits native technical status suffixes on edits and other known tools', () => {
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
    item('edit', 'tool', 'a', { kind: 'fileChange', activityStatus: 'completed', text: '文件修改 · 1 个文件 · completed' }),
    item('mcp', 'tool', 'a', { kind: 'mcpToolCall', activityStatus: 'completed', text: '工具调用 · test/tool · completed' }),
  ]}/>);
  expect(html).toContain('文件修改 · 1 个文件');
  expect(html).toContain('工具调用 · test/tool');
  expect(html).not.toContain('completed');
});

it('collapses explicit interim commentary with tools under elapsed time and leaves the final answer outside', () => {
  const meta = { turnStatus: 'completed', turnDurationMs: 607000 } as const;
  const source = [item('request', 'user', 'a', meta),
    item('first-progress', 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item('read', 'tool', 'a', meta),
    item('next-progress', 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item('final-answer', 'assistant', 'a', { ...meta, assistantPhase: 'final' })];
  const entries = conversationEntries(source);
  expect(entries.map(e => e.type === 'message' ? e.item.id : e.items.map(i => i.id))).toEqual([
    'request', ['first-progress', 'read', 'next-progress'], 'final-answer',
  ]);
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={source}/>);
  expect(html).toContain('用时 10分7秒');
  expect(html.match(/class="message assistant"/g)).toHaveLength(1);
  const end = html.lastIndexOf('</details>');
  expect(html.indexOf('first-progress')).toBeLessThan(end);
  expect(html.indexOf('next-progress')).toBeLessThan(end);
  expect(html.indexOf('final-answer')).toBeGreaterThan(end);
  expect(html).not.toContain('<details open');
});

it('appends late results and failure details to the original disclosure before the final reply', () => {
  const done = { turnStatus: 'completed', turnDurationMs: 1549000 } as const;
  const source = [
    item('before', 'tool', 'a', done),
    item('answer', 'assistant', 'a', { ...done, assistantPhase: 'final' }),
    item('after', 'tool', 'a', { ...done, activityStatus: 'failed', exitCode: 137, text: 'late error details' }),
    item('next', 'tool', 'b', done),
  ];
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={source}/>);
  const [before, after] = html.split('class="message assistant"');
  expect(before.match(/用时 25分49秒/g)).toHaveLength(1);
  expect(after.match(/用时 25分49秒/g)).toHaveLength(1);
  expect(html.match(/class="conversation-activity"/g)).toHaveLength(2);
  expect(html).not.toContain('后续操作');
  expect(before).toContain('1 项未成功');
  expect(before).toContain('<summary>查看详情</summary><pre>late error details</pre>');
  expect(after).not.toContain('late error details');
  expect(html).not.toContain('进行中');
});

it.each(['completed', 'failed', 'interrupted'] as const)('places a %s turn’s late records before its reply even with partial history', turnStatus => {
  const done = { turnStatus };
  const source = [
    item('reply', 'assistant', 'a', { ...done, assistantPhase: 'final' }),
    item('first-result', 'tool', 'a', { ...done, activityStatus: 'completed' }),
    item('next-request', 'user', 'b', { turnStatus: 'inProgress' }),
    item('running', 'tool', 'b', { turnStatus: 'inProgress', activityStatus: 'inProgress' }),
    item('last-result', 'tool', 'a', { ...done, activityStatus: 'failed' }),
  ];
  const original = structuredClone(source);
  const display = conversationDisplayEntries(source);
  expect(display.map(e => e.type === 'message' ? e.item.id : e.items.map(i => i.id))).toEqual([
    ['first-result', 'last-result'], 'reply', 'next-request', ['running'],
  ]);
  const projected = presentSessionDetail({ items: source, session: { capabilities: {} } } as SessionDetail);
  expect(conversationDisplayEntries(projected.items)).toEqual(display);
  expect(expandActivityItems(projected.items)).toEqual(original);
  expect(source).toEqual(original);
});

it('appends only the tail of a turn with multiple final replies and leaves unrelated records alone', () => {
  const done = { turnStatus: 'completed' } as const;
  const source = [
    item('first', 'tool', 'a', done), item('one', 'assistant', 'a', { ...done, assistantPhase: 'final' }),
    item('second', 'tool', 'a', done), item('two', 'assistant', 'a', { ...done, assistantPhase: 'final' }),
    item('unowned', 'tool', undefined, done), item('late', 'tool', 'a', done),
  ];
  const display = conversationDisplayEntries(source);
  expect(display.map(e => e.type === 'message' ? e.item.id : e.items.map(i => i.id))).toEqual([
    ['first'], 'one', ['second', 'late'], 'two', ['unowned'],
  ]);
  expect(display[2].key).toBe(conversationEntries(source)[2].key);
  const consecutive = conversationDisplayEntries(source.filter(i => i.id !== 'second'));
  expect(consecutive.map(e => e.type === 'message' ? e.item.id : e.items.map(i => i.id))).toEqual([
    ['first'], 'one', ['late'], 'two', ['unowned'],
  ]);
});

it('does not move an active command or a new request back across an earlier answer', () => {
  const done = { turnStatus: 'completed' } as const;
  const answer = item('reply', 'assistant', 'a', { ...done, assistantPhase: 'final' });
  for (const source of [
    [answer, item('running', 'tool', 'a', { ...done, activityStatus: 'inProgress' })],
    [answer, item('request', 'user', 'a', done), item('command', 'tool', 'a', done)],
  ]) expect(conversationDisplayEntries(source)).toEqual(conversationEntries(source));
});

it('keeps a genuinely running tool after a final visible as live', () => {
  const live = { turnStatus: 'inProgress' } as const;
  const source = [
    item('before', 'tool', 'a', live),
    item('answer', 'assistant', 'a', { ...live, assistantPhase: 'final' }),
    item('after', 'tool', 'a', { ...live, activityStatus: 'inProgress' }),
  ];
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={source}/>);
  expect(html.match(/进行中/g)).toHaveLength(1);
  expect(html.indexOf('进行中')).toBeGreaterThan(html.indexOf('class="message assistant"'));
});

it('keeps a public response to each input outside its completed process, in source order', () => {
  const meta = { turnStatus: 'completed', turnDurationMs: 5000 } as const;
  const entries = conversationEntries([item('user', 'user', 'a', meta),
    item('before', 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item('steer', 'user', 'a', meta), item('read', 'tool', 'a', meta),
    item('after', 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item('final', 'assistant', 'a', { ...meta, assistantPhase: 'final' })]);
  expect(entries.map(e => e.type === 'message' ? e.item.id : e.items.map(i => i.id))).toEqual([
    'user', 'before', 'steer', ['read'], 'after', 'final',
  ]);
});

it('keeps unclassified replies visible and does not invent duration from partial history timestamps', () => {
  const entries = conversationEntries([
    item('unknown', 'assistant', 'a'),
    item('no-turn', 'assistant', undefined, { assistantPhase: 'commentary' }),
  ]);
  expect(entries.every(e => e.type === 'message')).toBe(true);
  const summary = activitySummary([item('comment', 'assistant', 'a', { assistantPhase: 'commentary', turnStatus: 'completed', timestamp: '2026-10-10T00:00:00Z' })]);
  expect(summary.label).not.toContain('用时');
});

it('shows a running process before a final reply exists and exposes stopped or failed turns', () => {
  expect(activitySummary([item('comment', 'assistant', 'a', { assistantPhase: 'commentary', turnStatus: 'inProgress', turnDurationMs: 5000 })])).toMatchObject({ running: true, label: '正在处理' });
  expect(activitySummary([item('comment', 'assistant', 'a', { assistantPhase: 'commentary', turnStatus: 'interrupted' })]).label).toContain('已中断');
  expect(activitySummary([item('comment', 'assistant', 'a', { assistantPhase: 'commentary', turnStatus: 'failed' })]).label).toContain('未成功');
});

it('keeps distinct stable process identities when a native turn has several final replies', () => {
  const meta = { turnStatus: 'completed', turnDurationMs: 5000 } as const;
  const source = [item('user', 'user', 'a', meta), ...[1, 2, 3].flatMap(n => [
    item(`comment-${n}`, 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item(`final-${n}`, 'assistant', 'a', { ...meta, assistantPhase: 'final' }),
  ])];
  const entries = conversationEntries(source);
  expect(new Set(entries.map(e => e.key)).size).toBe(entries.length);
  expect(entries.filter(e => e.type === 'activity')).toHaveLength(3);
  const presented = presentSessionDetail({ items: source, session: { capabilities: {} } } as SessionDetail);
  expect(new Set(presented.items.map(i => i.id)).size).toBe(presented.items.length);
  expect(presentSessionDetail(presented)).toEqual(presented);
  expect(conversationEntries(presented.items)).toEqual(entries);
});

it('retains each live process segment where it happened around text and image steering', () => {
  const meta = { turnStatus: 'inProgress' } as const;
  const image = item('image-steer', 'user', 'a', { ...meta, text: '', images: [{ id: 'photo', name: 'photo.png', url: '/api/session-images/photo' }] });
  const source = [item('request', 'user', 'a', meta),
    item('before', 'assistant', 'a', { ...meta, assistantPhase: 'commentary' }),
    item('steer', 'user', 'a', meta), item('read', 'tool', 'a', meta), image];
  const before = structuredClone(source);
  const entries = conversationDisplayEntries(source);
  expect(entries.map(entry => entry.type === 'message' ? entry.item.id : entry.items.map(i => i.id))).toEqual([
    'request', ['before'], 'steer', ['read'], 'image-steer',
  ]);
  expect(entries[4].type === 'message' && entries[4].item).toBe(image);
  expect(source).toEqual(before);
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={source}/>);
  expect(html.indexOf('before')).toBeLessThan(html.indexOf('steer'));
  expect(html.indexOf('class="conversation-activity"')).toBeLessThan(html.indexOf('aria-label="放大查看 photo.png"'));
  expect(html).not.toMatch(/<details[^>]* open/);
});

it('keeps the running disclosure key stable across steering, history windows and service projection', () => {
  const meta = { turnStatus: 'inProgress' } as const;
  const source = [item('request', 'user', 'a', meta), item('tool', 'tool', 'a', meta)];
  const initial = conversationDisplayEntries(source);
  const steered = [...source, item('steer', 'user', 'a', meta), item('next', 'tool', 'a', meta)];
  const entries = conversationDisplayEntries(steered);
  expect(entries[1].key).toBe(initial.at(-1)?.key);
  expect(entries.at(-1)?.key).not.toBe(initial.at(-1)?.key);
  expect(conversationDisplayEntries(steered.slice(1)).at(-1)?.key).toBe(entries.at(-1)?.key);
  const projected = presentSessionDetail({ items: steered, session: { capabilities: {} } } as SessionDetail);
  expect(conversationDisplayEntries(projected.items)).toEqual(entries);
  expect(conversationDisplayEntries(presentSessionDetail(projected).items)).toEqual(entries);
});

it.each(['completed', 'interrupted', 'failed'] as const)('does not relocate a %s turn or change its process identity', status => {
  const meta = { turnStatus: status, turnDurationMs: 5000 };
  const source = [item('request', 'user', 'a', meta), item('tool', 'tool', 'a', meta),
    item('steer', 'user', 'a', meta), item('final', 'assistant', 'a', { ...meta, assistantPhase: 'final' })];
  expect(conversationDisplayEntries(source)).toEqual(conversationEntries(source));
  if (status === 'completed') {
    const html = renderToStaticMarkup(<SessionConversation application="codex" items={source}/>);
    expect(html.indexOf('用时 5秒')).toBeLessThan(html.indexOf('steer'));
    expect(html.indexOf('用时 5秒')).toBeLessThan(html.indexOf('final'));
  }
});

it('never brings stale running activity across a newer turn or an unknown history boundary', () => {
  const live = { turnStatus: 'inProgress' } as const;
  const prefix = [item('request', 'user', 'old', live), item('tool', 'tool', 'old', live), item('steer', 'user', 'old', live)];
  for (const tail of [item('new-request', 'user', 'new', live), item('unknown', 'user'),
    item('no-status', 'user', 'old'), item('done', 'assistant', 'old', { turnStatus: 'completed' })]) {
    const source = [...prefix, tail];
    expect(conversationDisplayEntries(source)).toEqual(conversationEntries(source));
  }
  const unknown = [item('tool', 'tool', 'a', { activityStatus: 'inProgress' }), item('steer', 'user', 'a', live)];
  expect(conversationDisplayEntries(unknown)).toEqual(conversationEntries(unknown));
});

it('preserves process order across a final followed by more steering', () => {
  const live = { turnStatus: 'inProgress' } as const;
  const closed = [item('request', 'user', 'a', live), item('earlier-tool', 'tool', 'a', live),
    item('earlier-final', 'assistant', 'a', { ...live, assistantPhase: 'final' })];
  const noProcess = [...closed, item('steer', 'user', 'a', live)];
  expect(conversationDisplayEntries(noProcess)).toEqual(conversationEntries(noProcess));
  const source = [...closed, item('next-tool', 'tool', 'a', live), item('steer', 'user', 'a', live)];
  const entries = conversationDisplayEntries(source);
  expect(entries.map(entry => entry.type === 'message' ? entry.item.id : entry.items.map(i => i.id))).toEqual([
    'request', ['earlier-tool'], 'earlier-final', ['next-tool'], 'steer',
  ]);
  expect(entries[3].key).toBe('activity:turn:a:after:final:earlier-final');
  const projected = presentSessionDetail({ items: source, session: { capabilities: {} } } as SessionDetail);
  expect(conversationDisplayEntries(projected.items)).toEqual(entries);
});

it('shows only public progress outside the collapsed tools while live, then folds everything after completion',()=>{
 for(const status of ['inProgress','completed','interrupted','failed'] as const){
   const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item('progress','assistant','a',{assistantPhase:'commentary',turnStatus:status,text:'正在检查连接'}),item('tool','tool','a',{turnStatus:status})]}/>);
   const tag=html.match(/<details[^>]*class="conversation-activity"[^>]*>/)?.[0];
   expect(tag?.includes('open=')).toBe(false);expect(html).toContain('正在检查连接');
   const detailsIndex=html.indexOf('<details');
   expect(html.indexOf('正在检查连接')<detailsIndex).toBe(status==='inProgress');
   expect(html.match(/正在检查连接/g)).toHaveLength(1);
 }
});
it('collapses the process when its final answer arrives even if turn metadata lags',()=>{
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={[item('tool','tool','a',{turnStatus:'inProgress'}),item('final','assistant','a',{assistantPhase:'final',turnStatus:'inProgress'})]}/>);
 expect(html).not.toMatch(/<details[^>]* open/);expect(html).toContain('final');
});

it('retains steering replies in the transcript when the live process closes',()=>{
 const source=[item('request','user','a'),item('first','assistant','a',{assistantPhase:'commentary'}),item('steer','user','a'),item('read','tool','a'),item('second','assistant','a',{assistantPhase:'commentary'})];
 const live=source.map(i=>({...i,turnStatus:'inProgress' as const}));
 expect(conversationDisplayEntries(live).filter(e=>e.type==='activity')).toHaveLength(2);
 const completed=[...source.map(i=>({...i,turnStatus:'completed' as const})),item('final','assistant','a',{assistantPhase:'final',turnStatus:'completed'})];
 const groups=conversationDisplayEntries(completed).filter(e=>e.type==='activity');
 expect(groups).toHaveLength(1);expect(groups[0].items.map(i=>i.id)).toEqual(['read']);
 const html=renderToStaticMarkup(<SessionConversation application="codex" items={completed}/>);
 expect(html).not.toMatch(/<details[^>]* open/);
 const visible=html.replace(/<details[\s\S]*?<\/details>/g,'');
 expect(visible).toMatch(/>request<.*>first<.*>steer<.*>second<.*>final</s);
 expect(visible).not.toContain('>read<');
});

it('keeps the first reply per steer through paging, not the later updates or a second copy in details',()=>{
 const done={turnStatus:'completed',turnDurationMs:8000} as const;
 const progress=(id:string,text:string)=>item(id,'assistant','a',{...done,assistantPhase:'commentary',text});
 const source=[item('initial','user','a',done),item('work','tool','a',done),
   item('question','user','a',done),progress('empty',''),item('check','tool','a',done),
   progress('answer','Only the changed file is checked.'),progress('update','Checking another folder.'),
   item('followup','user','a',done),progress('ack','先修复重复提示。'),
   item('confirm','assistant','a',{...done,asyncQuestions:[{title:'Continue?',options:null}]}),
   progress('later','Running tests.'),item('end','assistant','a',{...done,assistantPhase:'final'})];
 const project=(items:SessionItem[])=>presentSessionDetail({items,session:{capabilities:{}}} as SessionDetail).items;
 const original=structuredClone(source);
 for(const rows of [source,project(source),[...project(source.slice(0,5)),...project(source.slice(5))]]){
   const entries=conversationDisplayEntries(rows);
   expect(entries.map(e=>e.type==='message'?e.item.id:e.items.map(i=>i.id))).toEqual([
     'initial',['work'],'question',['empty','check'],'answer',['update'],'followup','ack','confirm',['later'],'end']);
   const html=renderToStaticMarkup(<SessionConversation application="codex" items={rows}/>);
   expect(html.match(/Only the changed file is checked\./g)).toHaveLength(1);
   expect(html.match(/先修复重复提示。/g)).toHaveLength(1);
   expect(html.match(/用时 8秒/g)).toHaveLength(1);
   expect(html.replace(/<details[\s\S]*?<\/details>/g,'')).not.toMatch(/Checking another folder|Running tests/);
 }
 expect(source).toEqual(original);
});

it('does not carry late tools across a user steer that got a direct final reply',()=>{
 const done={turnStatus:'completed'} as const;
 const entries=conversationDisplayEntries([item('start','user','a',done),item('first','tool','a',done),
   item('steer','user','a',done),item('final','assistant','a',{...done,assistantPhase:'final'}),item('late','tool','a',done)]);
 expect(entries.map(e=>e.type==='message'?e.item.id:e.items.map(i=>i.id))).toEqual(['start',['first'],'steer',['late'],'final']);
});

it('keeps both late results when an async prompt separates them',()=>{
 const done={turnStatus:'completed'} as const;
 const entries=conversationDisplayEntries([item('start','user','a',done),
   item('final','assistant','a',{...done,assistantPhase:'final'}),item('one','tool','a',done),
   item('prompt','assistant','a',{...done,asyncQuestions:[{title:'Confirm?',options:null}]}),item('two','tool','a',done)]);
 expect(entries.flatMap(e=>e.type==='activity'?e.items.map(i=>i.id):[e.item.id])).toEqual(['start','one','two','final','prompt']);
});

it('does not count a system preamble as an earlier user request',()=>{
 const done={turnStatus:'completed'} as const;
 const entries=conversationEntries([item('preamble','system','a',{...done,kind:'contextCompaction'}),
   item('request','user','a',done),item('progress','assistant','a',{...done,assistantPhase:'commentary'}),
   item('answer','assistant','a',{...done,assistantPhase:'final'})]);
 expect(entries.filter(e=>e.type==='message').map(e=>e.item.id)).toEqual(['request','answer']);
});

it('keeps an acknowledged steer visible when the final reply precedes the completion event',()=>{
 const live={turnStatus:'inProgress'} as const;
 const entries=conversationDisplayEntries([item('request','user','a',live),item('steer','user','a',live),
   item('ack','assistant','a',{...live,assistantPhase:'commentary'}),
   item('answer','assistant','a',{...live,assistantPhase:'final'}),item('new-steer','user','a',live),
   item('new-progress','assistant','a',{...live,assistantPhase:'commentary'})]);
 expect(entries.map(e=>e.type==='message'?e.item.id:e.items.map(i=>i.id))).toEqual([
   'request','steer','ack','answer','new-steer',['new-progress']]);
});
