import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { ButlerRuntime } from '../src/server/runtime.js';
import type { HarnessDriver, DriverFactory, DriverInput } from '../src/server/adapters/harness.js';
import { buildPromptBlocks } from '../src/server/adapters/harness.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });
function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture(factory?: DriverFactory) {
  const root = mkdtempSync(join(tmpdir(), 'butler-runtime-'));
  const store = new Store(join(root, 'state.sqlite'));
  const calls: Array<{ input: DriverInput; pending: ReturnType<typeof gate<string>> }> = [];
  let closes = 0;
  const driver: HarnessDriver = {
    run(input) { const pending = gate<string>(); calls.push({ input, pending }); return pending.promise; },
    async close() { closes++; for (const call of calls) call.pending.reject(new Error('runtime closed')); },
  };
  const runtime = new ButlerRuntime({ store, projectRoot: root, dataDir: root, onChange() {}, driverFactory: factory ?? (async () => driver) });
  cleanup.push(async () => { await runtime.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store, runtime, calls, get closes() { return closes; } };
}
const request = (id: string, text = id) => ({ requestId: id, text, model: 'deepseek-v4-flash' as const });

describe('butler-owned runtime queue', () => {
  it('accepts without waiting for a model, deduplicates, and runs tasks serially', async () => {
    const f = fixture();
    const first = await f.runtime.send(request('first'));
    const duplicate = await f.runtime.send(request('first'));
    const second = await f.runtime.send(request('second'));
    expect(first.id).toBe(duplicate.id);
    await expect.poll(() => f.calls.length).toBe(1);
    expect(f.store.getTask(second.id)?.status).toBe('queued');
    f.calls[0].pending.resolve('第一项完成');
    await expect.poll(() => f.calls.length).toBe(2);
    expect(f.store.getTask(first.id)?.status).toBe('succeeded');
    f.calls[1].pending.resolve('第二项完成');
    await expect.poll(() => f.store.getTask(second.id)?.status).toBe('succeeded');
    expect(f.store.listMessages().filter(m => m.role === 'user')).toHaveLength(2);
    expect(f.store.listMessages().filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['第一项完成', '第二项完成']);
  });

  it('skips a cancelled queued task without closing the active runtime', async () => {
    const f = fixture();
    const active = await f.runtime.send(request('active'));
    const queued = await f.runtime.send(request('queued'));
    await expect.poll(() => f.calls.length).toBe(1);
    await f.runtime.stop(queued.id);
    expect(f.store.getTask(queued.id)?.status).toBe('cancelled');
    expect(f.closes).toBe(0);
    f.calls[0].pending.resolve('完成');
    await expect.poll(() => f.store.getTask(active.id)?.status).toBe('succeeded');
    expect(f.calls).toHaveLength(1);
  });

  it('cancels its active runtime and never records the late model response as success', async () => {
    const f = fixture();
    const task = await f.runtime.send(request('active'));
    await expect.poll(() => f.calls.length).toBe(1);
    await f.runtime.stop(task.id);
    expect(f.closes).toBe(1);
    expect(f.store.getTask(task.id)?.status).toBe('cancelled');
    expect(f.store.listMessages().filter(m => m.role === 'assistant')).toHaveLength(0);
  });

  it('rebuilds on model change with bounded prior reference history, excluding the current and queued requests', async () => {
    const inputs: DriverInput[] = [];
    const f = fixture(async () => ({ async run(input) { inputs.push(input); return '已回答'; }, async close() {} }));
    const first = await f.runtime.send(request('first', '先前的问题'));
    await expect.poll(() => f.store.getTask(first.id)?.status).toBe('succeeded');
    const second = await f.runtime.send({ ...request('second', '当前的问题'), model: 'deepseek-v4-pro' });
    await f.runtime.send({ ...request('third', '尚在排队的问题'), model: 'deepseek-v4-pro' });
    await expect.poll(() => f.store.getTask(second.id)?.status).toBe('succeeded');
    expect(inputs[1].referenceHistory).toContain('先前的问题');
    expect(inputs[1].referenceHistory).toContain('参考');
    expect(inputs[1].referenceHistory).not.toContain('当前的问题');
    expect(inputs[1].referenceHistory).not.toContain('尚在排队的问题');
    expect(inputs[1].text).toBe('当前的问题');
    expect(inputs[2].referenceHistory).toBe('');
  });

  it('restores an earlier task reply that arrived after the next model-switch request was queued', async () => {
    const inputs: DriverInput[] = [];
    const firstReply = gate<string>();
    const f = fixture(async () => ({
      run(input) { inputs.push(input); return inputs.length === 1 ? firstReply.promise : Promise.resolve('下一项已回答'); },
      async close() {},
    }));
    const first = await f.runtime.send(request('earlier', '先检查系统状态'));
    await expect.poll(() => inputs.length).toBe(1);
    const second = await f.runtime.send({ ...request('switch', '根据刚才结果继续'), model: 'deepseek-v4-pro' });
    await f.runtime.send({ ...request('future', '未来排队消息'), model: 'deepseek-v4-pro' });
    firstReply.resolve('先前检查的真实结果：CPU 共 8 核');
    await expect.poll(() => f.store.getTask(second.id)?.status).toBe('succeeded');
    expect(f.store.getTask(first.id)?.status).toBe('succeeded');
    expect(inputs[1].referenceHistory).toContain('先检查系统状态');
    expect(inputs[1].referenceHistory).toContain('先前检查的真实结果：CPU 共 8 核');
    expect(inputs[1].referenceHistory).not.toContain('根据刚才结果继续');
    expect(inputs[1].referenceHistory).not.toContain('未来排队消息');
  });

  it('redacts model errors while allowing subsequent queued work to finish', async () => {
    let count = 0;
    const f = fixture(async () => ({ async run() { if (++count === 1) throw new Error('failed x-api-key: sk-private-secret'); return '已恢复'; }, async close() {} }));
    const first = await f.runtime.send(request('fail'));
    const second = await f.runtime.send(request('next'));
    await expect.poll(() => f.store.getTask(second.id)?.status).toBe('succeeded');
    expect(f.store.getTask(first.id)?.status).toBe('failed');
    expect(JSON.stringify(f.store.listTasks())).not.toContain('sk-private-secret');
    expect(JSON.stringify(f.store.listMessages())).not.toContain('sk-private-secret');
  });

  it('uses attachment records and never substitutes a caller-supplied path', async () => {
    const inputs: DriverInput[] = [];
    const f = fixture(async () => ({ async run(input) { inputs.push(input); return '已读取'; }, async close() {} }));
    const path = join(f.root, 'recorded.txt'); writeFileSync(path, 'small attachment');
    f.store.addAttachment({ id: 'file-1', name: 'notes.txt', size: 16, mimeType: 'text/plain', path });
    const task = await f.runtime.send({ ...request('attachment'), attachmentIds: ['file-1'] });
    await expect.poll(() => f.store.getTask(task.id)?.status).toBe('succeeded');
    expect(inputs[0].attachments[0].path).toBe(path);
    await expect(f.runtime.send({ ...request('bad-attachment'), attachmentIds: ['/etc/passwd'] })).rejects.toThrow(/附件/);
  });

  it('closes a driver created after cancellation without giving it the cancelled prompt', async () => {
    const creating = gate<HarnessDriver>();
    let ran = false; let closed = false;
    const f = fixture(() => creating.promise);
    const task = await f.runtime.send(request('startup'));
    await expect.poll(() => f.store.getTask(task.id)?.status).toBe('running');
    const stopping = f.runtime.stop(task.id);
    creating.resolve({ async run() { ran = true; return 'unexpected'; }, async close() { closed = true; } });
    await stopping;
    await expect.poll(() => closed).toBe(true);
    expect(ran).toBe(false);
    expect(f.store.getTask(task.id)?.status).toBe('cancelled');
  });

  it('finishes stopping the current task without waiting for the next queued task', async () => {
    const turns: Array<ReturnType<typeof gate<string>>> = [];
    const f = fixture(async () => {
      let pending: ReturnType<typeof gate<string>>;
      return { run() { pending = gate<string>(); turns.push(pending); return pending.promise; }, async close() { pending?.reject(new Error('closed')); } };
    });
    const first = await f.runtime.send(request('first'));
    const next = await f.runtime.send(request('next'));
    await expect.poll(() => turns.length).toBe(1);
    let stopped = false;
    const stopping = f.runtime.stop(first.id).then(() => { stopped = true; });
    await expect.poll(() => turns.length).toBe(2);
    await expect.poll(() => stopped, { timeout: 200 }).toBe(true);
    expect(f.store.getTask(next.id)?.status).toBe('running');
    turns[1].resolve('next finished');
    await stopping;
  });

  it('provides a PDF file reference to native tools without treating its ASCII header as extracted text', async () => {
    const f = fixture(); const path = join(f.root, 'document.pdf');
    writeFileSync(path, '%PDF-1.7\nThis is not extracted page content.');
    const blocks=await buildPromptBlocks({ text: 'read', referenceHistory: '', attachments: [
      { id: 'pdf', name: 'document.pdf', size: 43, mimeType: 'application/pdf', path, url: '/api/attachments/pdf' },
    ] });
    expect(JSON.stringify(blocks)).toContain(path);
    expect(JSON.stringify(blocks)).not.toContain('%PDF-1.7');
  });
  it('keeps a large attachment available to tools without putting its complete bytes in the model prompt',async()=>{
    const f=fixture(),path=join(f.root,'large.md');writeFileSync(path,'x'.repeat(300000));
    const blocks=await buildPromptBlocks({text:'read',referenceHistory:'',attachments:[{id:'large',name:'large.md',size:300000,mimeType:'text/markdown',path,url:'/api/attachments/large'}]});
    expect(JSON.stringify(blocks)).toContain(path);expect(JSON.stringify(blocks).length).toBeLessThan(1500);
  });
});
