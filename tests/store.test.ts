import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';

const roots: string[] = [];
const stores: Store[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'butler-store-'));
  roots.push(root);
  const path = join(root, 'state.sqlite');
  const store = new Store(path); stores.push(store);
  return { store, path };
}
afterEach(() => { for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const request = { requestId: 'unique-message-123', text: '列出会话', model: 'deepseek-v4-flash' as const };

describe('persistent task ledger', () => {
  it('deduplicates one request without duplicating its user message', () => {
    const { store } = fixture();
    const a = store.createTask(request); const b = store.createTask(request);
    expect(a.created).toBe(true); expect(b.created).toBe(false);
    expect(b.task.id).toBe(a.task.id);
    expect(store.listMessages()).toHaveLength(1);
    expect(store.listTasks()).toHaveLength(1);
  });
  it('rejects reuse of an operation ID for a different command', () => {
    const { store } = fixture(); store.createTask(request);
    expect(() => store.createTask({ ...request, text: '执行另一个操作' })).toThrow(/请求/);
    expect(store.listMessages()[0].text).toBe('列出会话');
  });
  it('marks work interrupted on restart instead of re-executing it', () => {
    const { store, path } = fixture();
    const { task } = store.createTask(request); store.updateTask(task.id, 'running');
    store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(path); stores.push(reopened);
    reopened.recoverInterrupted();
    expect(reopened.getTask(task.id)?.status).toBe('interrupted');
    expect(reopened.createTask(request).created).toBe(false);
    expect(reopened.listMessages()).toHaveLength(1);
  });
  it('persists completed output and model settings across connections', () => {
    const { store, path } = fixture();
    const { task } = store.createTask(request);
    store.addMessage('assistant', '真实工具已返回结果', task.id);
    store.updateTask(task.id, 'succeeded'); store.setModel('deepseek-v4-pro');
    const second = new Store(path); stores.push(second);
    expect(second.listMessages().map(x => x.text)).toEqual(['列出会话', '真实工具已返回结果']);
    expect(second.getModel()).toBe('deepseek-v4-pro');
    expect(second.getTask(task.id)?.status).toBe('succeeded');
  });
});
