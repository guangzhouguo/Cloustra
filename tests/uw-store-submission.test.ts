import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { UwStore } from '../src/server/uw/store.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'butler-uw-submission-'));
  const filename = join(directory, 'uw.sqlite');
  let store = new UwStore(filename);
  cleanups.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    get store() { return store; },
    dispatch(threadId = 'thread-one') {
      const task = store.create(threadId, { requestId: randomUUID(), text: 'Forward this task' }, 'deepseek-v4-pro');
      const dispatched = store.decide(task, { kind: 'send', message: 'Work on the selected task' });
      store.markAttempted(dispatched.id);
      return dispatched;
    },
    restart() { store.close(); store = new UwStore(filename); },
  };
}

describe('UW durable submission receipts', () => {
  it('keeps submitted tasks available for receipt inspection without blocking later work', () => {
    const f = fixture();
    const first = f.dispatch();
    const submitted = f.store.finish(first, 'submitted', '已提交。');
    expect(f.store.next(first.threadId)).toBeNull();
    expect(f.store.pendingThreads()).toEqual([]);
    expect(f.store.submittedTasks()).toEqual([submitted]);

    const second = f.dispatch();
    expect(f.store.next(first.threadId)?.id).toBe(second.id);
    expect(f.store.pendingThreads()).toEqual([first.threadId]);
    expect(f.store.submittedTasks().map(task => task.id)).toEqual([first.id]);
  });

  it('settles only the selected task acknowledgement in place and retains message identity and order', () => {
    const f = fixture();
    const first = f.dispatch();
    f.store.addMessage(first, 'assistant', 'Earlier context');
    f.store.finish(first, 'submitted', '已提交。');
    const second = f.dispatch();
    f.store.finish(second, 'submitted', 'Another submission');
    const before = f.store.listMessages(first.threadId);

    const settled = f.store.settleSubmission(first.id, 'completed', '已发送。', 'native-turn');
    expect(settled).toMatchObject({ status: 'completed', turnId: 'native-turn', error: null,
      deliveryRequestId: first.deliveryRequestId });
    const after = f.store.listMessages(first.threadId);
    expect(after.map(message => message.id)).toEqual(before.map(message => message.id));
    expect(after.map(message => message.text)).toEqual([
      'Forward this task', 'Earlier context', '已发送。', 'Forward this task', 'Another submission',
    ]);
    expect(after[2]).toEqual({ ...before[2], text: '已发送。', sourceTurnId: 'native-turn' });
    expect(f.store.submittedTasks().map(task => task.id)).toEqual([second.id]);
  });

  it('does not overwrite a settled or stopped task when duplicate and late receipts arrive', () => {
    const f = fixture();
    const completed = f.dispatch();
    f.store.finish(completed, 'submitted', '已提交。');
    f.store.settleSubmission(completed.id, 'completed', '已发送。', 'verified-turn');
    const stopped = f.dispatch();
    f.store.finish(stopped, 'stopped', 'Stopped by user');
    const beforeTasks = f.store.listTasks(completed.threadId);
    const beforeMessages = f.store.listMessages(completed.threadId);

    expect(f.store.settleSubmission(completed.id, 'needs_input', 'Late failure')).toBeNull();
    expect(f.store.settleSubmission(stopped.id, 'completed', 'Late success', 'wrong-turn')).toBeNull();
    expect(f.store.settleSubmission('missing', 'completed', 'Missing')).toBeNull();
    expect(f.store.listTasks(completed.threadId)).toEqual(beforeTasks);
    expect(f.store.listMessages(completed.threadId)).toEqual(beforeMessages);
  });

  it('settles a rejected submission as needs_input without erasing an existing turn or appending a message', () => {
    const f = fixture();
    const task = f.dispatch();
    f.store.update(task.id, { turnId: 'known-turn' });
    f.store.finish(task, 'submitted', '已提交。');
    const ack = f.store.listMessages(task.threadId)[1];

    expect(f.store.settleSubmission(task.id, 'needs_input', '需要确认原会话。')).toMatchObject({
      status: 'needs_input', turnId: 'known-turn', error: null,
    });
    expect(f.store.listMessages(task.threadId)).toHaveLength(2);
    expect(f.store.listMessages(task.threadId)[1]).toEqual({ ...ack, text: '需要确认原会话。' });
    expect(f.store.pendingThreads()).toEqual([]);
  });

  it('preserves submission and acknowledgement identities across restart without duplicating confirmation', () => {
    const f = fixture();
    const dispatched = f.dispatch();
    const submitted = f.store.finish(dispatched, 'submitted', '已提交。');
    const before = f.store.listMessages(dispatched.threadId);
    f.restart();
    expect(f.store.submittedTasks()).toEqual([submitted]);
    expect(f.store.dispatch(submitted.id)).toEqual({ text: 'Work on the selected task', attempted: true });

    f.store.finish(dispatched, 'submitted', 'Duplicate submission');
    expect(f.store.listMessages(dispatched.threadId)).toEqual(before);
    f.store.settleSubmission(submitted.id, 'completed', '已发送。', 'late-turn');
    f.restart();
    expect(f.store.submittedTasks()).toEqual([]);
    expect(f.store.get(submitted.id)).toMatchObject({ status: 'completed', turnId: 'late-turn',
      deliveryRequestId: dispatched.deliveryRequestId });
    expect(f.store.listMessages(dispatched.threadId)[1]).toEqual({
      ...before[1], text: '已发送。', sourceTurnId: 'late-turn',
    });
  });

  it('includes later submissions even when more than a hundred older receipts remain unknown', () => {
    const f = fixture();
    const ids: string[] = [];
    for (let index = 0; index < 105; index++) {
      const task = f.dispatch(index % 2 ? 'thread-one' : 'thread-two');
      f.store.finish(task, 'submitted', '已提交。');
      ids.push(task.id);
    }
    expect(f.store.submittedTasks().map(task => task.id)).toEqual(ids);
    expect(f.store.pendingThreads()).toEqual([]);
  });
});
