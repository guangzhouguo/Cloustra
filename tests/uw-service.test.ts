import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UwStore } from '../src/server/uw/store.js';
import { UwService } from '../src/server/uw/service.js';
import type { UwDecision, UwDecisionInput, UwDriver, UwDriverFactory } from '../src/shared/uw.js';
import type { CodexDelivery, CodexSendRequest } from '../src/shared/codex-sync.js';
import type { SessionDetail, SessionItem } from '../src/shared/types.js';

const thread = 'thread-one';
const other = 'thread-two';
const image = '11111111-1111-4111-8111-111111111111';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function item(text: string, turnId: string): SessionItem {
  return { id: randomUUID(), turnId, text, role: 'assistant', kind: 'agentMessage', assistantPhase: 'final', timestamp: null };
}
function detail(id: string): SessionDetail {
  return { session: { id, provider: 'codex', title: `Title ${id}`, cwd: '/selected/project', model: null,
    updatedAt: '', archived: false, state: 'idle', stateSource: 'persisted', capabilities: { read: true, send: true, interrupt: false } },
    items: [item(`History ${id}`, 'old-turn')], coverage: 'partial', coverageNote: 'bounded native history', totalItems: 1,
    usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null,
      observedAt: null, source: '', note: '' }, observedAt: '' };
}
function fixture(decide: (input: UwDecisionInput) => Promise<UwDecision> = async () => ({ kind: 'send', message: 'Do this in the selected session' }), documentsConfigured = true) {
  const root = mkdtempSync(join(tmpdir(), 'butler-uw-'));
  const filename = join(root, 'uw.sqlite');
  let store = new UwStore(filename);
  const deliveries: CodexDelivery[] = [];
  const turns = new Map<string, { status: string; items: SessionItem[] }>();
  const inputs: UwDecisionInput[] = [];
  const outgoing: Array<{ threadId: string; request: CodexSendRequest }> = [];
  let ready = true;
  let sends = 0;
  let factoryCloses = 0;
  const workspaces:string[]=[];
  let sendHook: (() => Promise<void>) | undefined;
  let openDocument: ((threadId:string,path:string)=>Promise<{id:string;name:string}>) | undefined;
  const adapter = { read: async (id: string) => detail(id), readTurn: async (id: string, turnId: string) => {
    const delivery = deliveries.find(value => value.threadId === id && value.turnId === turnId);
    return delivery ? turns.get(turnId) ?? { status: 'inProgress', items: [] } : { status: 'unknown', items: [] };
  } };
  const codexSync = {
    status: async () => ({ state: ready ? 'ready' as const : 'unavailable' as const, canSend: ready, reason: ready ? '' : 'offline' }),
    list: (id: string) => deliveries.filter(value => value.threadId === id),
    reconcile: async () => {},
    send: async (id: string, request: CodexSendRequest) => {
      sends++;
      outgoing.push({ threadId: id, request: structuredClone(request) });
      expect(store.listTasks(id).some(task => task.deliveryRequestId === request.requestId)).toBe(true);
      const delivery: CodexDelivery = { id: randomUUID(), threadId: id, ...request, status: 'running', turnId: `turn-${sends}`,
        queueId: null, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      deliveries.push(delivery);
      await sendHook?.();
      return delivery;
    },
  };
  const driverFactory:UwDriverFactory = async options => {workspaces.push(options.cwd??'');return ({ decide: async input => {
    inputs.push(structuredClone(input)); return decide(input);
  }, close: async () => { factoryCloses++; } });};
  const make = () => new UwService({ store, adapter, codexSync, driverFactory, projectRoot: root, dataDir: root,
    resolveAttachments: async ids => ids.map(id => `/managed/${id}.png`),...(documentsConfigured ? {openDocument:async(id:string,path:string)=>{
      if(!openDocument)throw new Error('document service not configured');return openDocument(id,path);
    }} : {}) });
  let service = make();
  cleanups.push(async () => { await service.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { get service() { return service; }, get store() { return store; }, adapter, codexSync, deliveries, turns, inputs, outgoing,
    setReady(value: boolean) { ready = value; }, setSendHook(value: () => Promise<void>) { sendHook = value; },
    setOpenDocument(value: (threadId:string,path:string)=>Promise<{id:string;name:string}>){openDocument=value;},
    get sends() { return sends; }, get closes() { return factoryCloses; },workspaces,
    async restart() { await service.close(); store.close(); store = new UwStore(filename); service = make(); },
    complete(index = 0, text = 'Original Codex result') {
      const delivery = deliveries[index]; delivery.status = 'completed';
      turns.set(delivery.turnId!, { status: 'completed', items: [item(text, delivery.turnId!)] });
    },
  };
}

describe('durable UW task control', () => {
  it('skips both idle scans on timer ticks only, waking for queued work and after a restart',async()=>{
    const f=fixture(async()=>({kind:'finish',message:'done'}));
    const receipts=vi.spyOn(f.store,'submittedTasks'),queue=vi.spyOn(f.store,'pendingThreads');
    for(let i=0;i<5;i++)await f.service.reconcile('timer');
    expect(receipts).toHaveBeenCalledOnce();expect(queue).toHaveBeenCalledOnce();
    await f.service.reconcile();
    expect(receipts).toHaveBeenCalledTimes(2);expect(queue).toHaveBeenCalledTimes(2);
    expect(f.service.modelBusy()).toBe(false);expect(queue).toHaveBeenCalledTimes(3);
    const first=f.store.create(thread,{requestId:randomUUID(),text:'new work'},'deepseek-v4-pro');
    await f.service.reconcile('timer');
    expect(f.store.get(first.id)?.status).toBe('completed');
    await f.service.reconcile('timer');queue.mockClear();receipts.mockClear();
    await f.service.reconcile('timer');
    expect(queue).not.toHaveBeenCalled();expect(receipts).not.toHaveBeenCalled();
    const second=f.store.create(other,{requestId:randomUUID(),text:'after restart'},'deepseek-v4-pro');
    await f.restart();await f.service.reconcile('timer');
    expect(f.store.get(second.id)?.status).toBe('completed');
    expect(f.inputs.map(input=>input.task.id)).toEqual([first.id,second.id]);
  });

  it('does not cache an empty queue when a task becomes submitted between the two scans',async()=>{
    const f=fixture();
    const task=f.store.create(thread,{requestId:randomUUID(),text:'handoff'},'deepseek-v4-pro');
    const dispatch=f.store.decide(task,{kind:'send',message:'payload'});
    const scan=f.service.reconcile('timer');
    f.store.finish(dispatch,'submitted','已提交。');
    await scan;
    const receipts=vi.spyOn(f.codexSync,'list');
    await f.service.reconcile('timer');await f.service.reconcile('timer');
    expect(receipts).toHaveBeenCalledTimes(2);
    f.deliveries.push({id:randomUUID(),threadId:thread,requestId:dispatch.deliveryRequestId!,text:'payload',
      status:'accepted',turnId:'late-turn',queueId:null,error:null,createdAt:'',updatedAt:''});
    await f.service.reconcile('timer');
    expect(f.store.get(task.id)).toMatchObject({status:'completed',turnId:'late-turn'});
    expect(f.sends).toBe(0);expect(f.inputs).toHaveLength(0);
  });

  it('does not replay tool side effects after a service shutdown before its final answer',async()=>{
    const entered=deferred<void>(),release=deferred<void>();let executions=0;
    const f=fixture(async()=>{executions++;entered.resolve();await release.promise;return{kind:'finish',message:'done'};});
    const task=await f.service.send(thread,{requestId:randomUUID(),text:'Execute once'});await entered.promise;
    const closing=f.service.close();release.resolve();await closing;await f.restart();await f.service.reconcile();
    expect(executions).toBe(1);expect(f.store.get(task.id)?.status).toBe('needs_input');
  });
  it('marks a crashed thinking task as unknown while keeping untouched queued work',async()=>{
    const f=fixture(async()=>({kind:'finish',message:'queued work done'}));
    const active=f.store.create(thread,{requestId:randomUUID(),text:'started'},'deepseek-v4-pro');f.store.update(active.id,{status:'thinking'});
    const queued=f.store.create(other,{requestId:randomUUID(),text:'queued'},'deepseek-v4-pro');
    await f.restart();expect(f.store.get(active.id)?.status).toBe('needs_input');expect(f.store.get(queued.id)?.status).toBe('queued');
    await f.service.reconcile();expect(f.inputs.map(input=>input.task.id)).toEqual([queued.id]);
  });
  it('runs full tools in the selected session workspace and accepts long natural answers',async()=>{
    const answer='Result '.repeat(3000),f=fixture(async()=>({kind:'finish',message:answer}));
    await f.service.send(thread,{requestId:randomUUID(),text:'Complete this task'});await f.service.reconcile();
    expect(f.workspaces).toEqual(['/selected/project']);expect(f.store.listMessages(thread).some(message=>message.text===answer.trim())).toBe(true);
  });
  it('persists a right-side user message, queues work, and rejects request ID reuse for different input or thread', async () => {
    const f = fixture();
    f.setReady(false);
    const request = { requestId: randomUUID(), text: 'Extra UW requirement', attachmentIds: [image] };
    const first = await f.service.send(thread, request);
    expect((await f.service.send(thread, request)).id).toBe(first.id);
    expect((await f.service.get(thread)).messages).toEqual([expect.objectContaining({ role: 'user', text: request.text, attachmentIds: [image] })]);
    await expect(f.service.send(other, request)).rejects.toMatchObject({ status: 409 });
    await expect(f.service.send(thread, { ...request, text: 'changed' })).rejects.toMatchObject({ status: 409 });
    await f.service.reconcile();
    expect(f.sends).toBe(0);
  });

  it('finishes after delivering the request and images without waiting for native execution or issuing a follow-up', async () => {
    const f = fixture(async input => input.results.length === 0 ? { kind: 'send', message: 'Inspect the attached picture' }
      : input.results.length === 1 ? { kind: 'send', message: 'Check the remaining detail' } : { kind: 'finish', message: 'Verified outcome' });
    await f.service.send(thread, { requestId: randomUUID(), text: 'Check this', attachmentIds: [image] });
    await f.service.reconcile();
    expect(f.outgoing).toEqual([expect.objectContaining({ threadId: thread, request: expect.objectContaining({ text: 'Inspect the attached picture', attachmentIds: [image] }) })]);
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect(f.store.listTasks(thread)[0].status).toBe('completed');
    expect(f.store.listMessages(thread).at(-1)?.text).toBe('已发送。');
    f.turns.set('unrelated-turn', { status: 'completed', items: [item('Wrong result', 'unrelated-turn')] });
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    f.complete(0, 'Image shows a blue square');
    await f.service.reconcile();
    expect(f.sends).toBe(1);expect(f.inputs).toHaveLength(1);
    expect(f.store.listMessages(thread).at(-1)?.text).not.toContain('Verified outcome');
  });

  it('serializes tasks in each session while another session can advance independently', async () => {
    const f = fixture(async input => input.results.length ? { kind: 'finish', message: 'Done' } : { kind: 'send', message: input.task.text });
    await f.service.send(thread, { requestId: randomUUID(), text: 'first' });
    const second = await f.service.send(thread, { requestId: randomUUID(), text: 'second' });
    await f.service.send(other, { requestId: randomUUID(), text: 'other thread' });
    await f.service.reconcile();
    expect(f.outgoing.map(value => value.request.text).sort()).toEqual(['first', 'other thread']);
    expect((await f.service.get(thread)).tasks.find(task => task.id === second.id)?.status).toBe('queued');
    f.complete(f.deliveries.findIndex(delivery => delivery.threadId === thread));
    await f.service.reconcile();
    await f.service.reconcile();
    expect(f.outgoing.filter(value => value.threadId === thread).map(value => value.request.text)).toEqual(['first', 'second']);
    expect(f.inputs.filter(value => value.task.threadId === other).every(value => !JSON.stringify(value).includes('History thread-one'))).toBe(true);
  });

  it('recovers an unknown receipt across restart without sending again and finishes upon acknowledgement', async () => {
    const f = fixture(async input => input.results.length ? { kind: 'finish', message: 'Recovered' } : { kind: 'send', message: 'One request' });
    f.setSendHook(async()=>{const delivery=f.deliveries[0];delivery.turnId=null;delivery.status='delivery_unknown';delivery.error='Unconfirmed';});
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    const delivery = f.deliveries[0];
    await f.service.reconcile();
    await f.restart();
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect((await f.service.get(thread)).tasks[0].status).toBe('submitted');
    delivery.turnId = 'turn-1'; delivery.status = 'accepted'; delivery.error = null;
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect((await f.service.get(thread)).tasks[0].status).toBe('completed');
  });

  it('finishes local submission and lets the next UW request proceed while its receipt is unknown', async()=>{
    const f=fixture(async input=>input.task.text==='first'?{kind:'send',message:'First payload'}:{kind:'finish',message:'收到你的下一条要求。'});
    f.setSendHook(async()=>{Object.assign(f.deliveries[0],{status:'delivery_unknown',turnId:null,queueId:'previous-queue'});});
    const first=await f.service.send(thread,{requestId:randomUUID(),text:'first'});
    await f.service.reconcile();
    expect(f.store.get(first.id)?.status).toBe('submitted');
    expect(f.store.listMessages(thread).at(-1)?.text).toBe('已提交。');
    const second=await f.service.send(thread,{requestId:randomUUID(),text:'second'});
    await f.service.reconcile();await f.service.reconcile();
    expect(f.store.get(second.id)?.status).toBe('completed');
    expect(f.sends).toBe(1);
    const count=f.store.listMessages(thread).length;
    Object.assign(f.deliveries[0],{status:'accepted',turnId:'confirmed-turn'});
    await f.service.reconcile();await f.service.reconcile();
    expect(f.store.get(first.id)?.status).toBe('completed');
    expect(f.store.listMessages(thread)).toHaveLength(count);
    expect(f.store.listMessages(thread).find(message=>message.taskId===first.id&&message.role==='assistant')?.text).toBe('已发送。');
  });

  it('releases UW after durable handoff while the native send remains in flight',async()=>{
    const f=fixture(async input=>input.task.text==='first'?{kind:'send',message:'First payload'}:{kind:'finish',message:'下一条已处理'});
    const prepared=deferred<void>(),release=deferred<void>();let nativeFinished=false;
    f.setSendHook(async()=>{Object.assign(f.deliveries[0],{status:'submitting',turnId:null});prepared.resolve();await release.promise;nativeFinished=true;});
    Object.assign(f.codexSync,{submit:async(id:string,request:CodexSendRequest)=>{
      const pending=f.codexSync.send(id,request);void pending.catch(()=>{});await prepared.promise;return {...f.deliveries[0]};
    },receipt:(id:string,requestId:string)=>f.deliveries.find(value=>value.threadId===id&&value.requestId===requestId)??null});
    const first=await f.service.send(thread,{requestId:randomUUID(),text:'first'});await f.service.reconcile();
    expect(f.store.get(first.id)?.status).toBe('submitted');expect(nativeFinished).toBe(false);
    const next=await f.service.send(thread,{requestId:randomUUID(),text:'second'});await f.service.reconcile();await f.service.reconcile();
    expect(f.store.get(next.id)?.status).toBe('completed');expect(f.inputs).toHaveLength(2);expect(f.sends).toBe(1);
    f.codexSync.list=()=>[];Object.assign(f.deliveries[0],{status:'accepted',turnId:'native-turn'});
    await f.service.reconcile();expect(f.store.get(first.id)?.status).toBe('completed');
    release.resolve();
  });

  it('does not run transport reconciliation before answering a new UW request',async()=>{
    const f=fixture(async()=>({kind:'finish',message:'你好'}));
    let transportLookups=0;f.codexSync.reconcile=async()=>{transportLookups++;};
    await f.service.send(thread,{requestId:randomUUID(),text:'你好'});await f.service.reconcile();
    expect(transportLookups).toBe(0);expect(f.store.listTasks(thread)[0].status).toBe('completed');
  });

  it('stopping while DeepSeek is deciding prevents its late send and does not interrupt unrelated native work', async () => {
    const decision = deferred<UwDecision>();
    const entered = deferred<void>();
    const f = fixture(async () => { entered.resolve(); return decision.promise; });
    const task = await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    const processing = f.service.reconcile();
    await entered.promise;
    const stopped = await f.service.stop(thread, task.id);
    expect(stopped.status).toBe('stopped');
    decision.resolve({ kind: 'send', message: 'Must never reach Codex' });
    await processing;
    expect(f.sends).toBe(0);
    await expect(f.service.stop(other, task.id)).rejects.toMatchObject({ status: 404 });
    expect(f.closes).toBeGreaterThan(0);
  });

  it('stopping during native dispatch preserves receipt tracking without letting a late result restart UW', async () => {
    const dispatched = deferred<void>();
    const release = deferred<void>();
    const f = fixture();
    f.setSendHook(async () => { dispatched.resolve(); await release.promise; });
    const task = await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    const processing = f.service.reconcile();
    await dispatched.promise;
    await f.service.stop(thread, task.id);
    release.resolve();
    await processing;
    f.complete();
    await f.service.reconcile();
    expect((await f.service.get(thread)).tasks[0]).toMatchObject({ status: 'stopped', turnId: 'turn-1' });
    expect(f.sends).toBe(1);
    expect(f.inputs).toHaveLength(1);
  });

  it('rejects model-invented routing fields, handles ask, and never leaks failure text', async () => {
    const f = fixture(async () => ({ kind: 'send', message: 'instruction', threadId: other } as UwDecision));
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    expect((await f.service.get(thread)).tasks[0].status).toBe('failed');
    expect(f.sends).toBe(0);
    const asking = fixture(async () => ({ kind: 'ask', message: 'Which output format?' }));
    await asking.service.send(thread, { requestId: randomUUID(), text: 'Another goal' });
    await asking.service.reconcile();
    expect((await asking.service.get(thread)).tasks[0].status).toBe('needs_input');
    expect((await asking.service.get(thread)).messages.at(-1)?.text).toBe('Which output format?');
    const failing = fixture(async () => { throw new Error('SECRET credential'); });
    await failing.service.send(thread, { requestId: randomUUID(), text: 'Another goal' });
    await failing.service.reconcile();
    expect(JSON.stringify(await failing.service.get(thread))).not.toContain('SECRET');
  });

  it('never automatically begins a second model round after acknowledged dispatch', async () => {
    const f = fixture();
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    for (let round = 0; round < 8; round++) {
      f.complete(0, `Result ${round + 1}`);
      await f.service.reconcile();
    }
    expect(f.sends).toBe(1);expect(f.inputs).toHaveLength(1);
    expect((await f.service.get(thread)).tasks[0]).toMatchObject({ status: 'completed', round: 1 });
  });

  it('keeps later queued goals out of the current model input while retaining earlier finished replies', async () => {
    const gate = deferred<void>();
    const f = fixture(async input => input.task.text === 'first goal' ? { kind: 'finish', message: 'First goal result' } : { kind: 'ask', message: 'Question for second' });
    const read = f.adapter.read;
    f.adapter.read = async id => { const value = await read(id); await gate.promise; return value; };
    const first = f.service.send(thread, { requestId: randomUUID(), text: 'first goal' });
    const later = f.service.send(thread, { requestId: randomUUID(), text: 'future goal must not alter first' });
    gate.resolve();
    await Promise.all([first, later]);
    await f.service.reconcile();
    expect(JSON.stringify(f.inputs[0].history)).not.toContain('future goal');
    await f.service.reconcile();
    expect(f.inputs[1].history).toContainEqual({ role: 'assistant', text: 'First goal result' });
  });

  it('preserves the recent final result when long tool records exhaust the model context budget', async () => {
    const f = fixture(async input => input.results.length ? { kind: 'finish', message: 'Read the final' } : { kind: 'send', message: 'Goal' });
    const originalRead = f.adapter.read;
    f.adapter.read = async id => ({ ...await originalRead(id), items: [
      ...Array.from({ length: 10 }, () => ({ ...item('old output '.repeat(1500), 'old-turn'), role: 'tool' as const })),
      item('LATEST FINAL IMPORTANT', 'old-turn'),
    ] });
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    expect(f.inputs[0].original.text).toContain('LATEST FINAL IMPORTANT');
    expect(f.inputs[0].original.text).toMatch(/截|省略/);
    f.complete();
    f.turns.set('turn-1', { status: 'completed', items: [
      ...Array.from({ length: 8 }, () => ({ ...item('tool output '.repeat(2000), 'turn-1'), role: 'tool' as const })),
      item('FINAL RESULT RETAINED', 'turn-1'),
    ] });
    await f.service.reconcile();
    expect(f.inputs).toHaveLength(1);
  });

  it('completes an old waiting task from its persisted native turn after the delivery ages out', async () => {
    const f = fixture(async input => input.results.length ? { kind: 'finish', message: 'Found persisted turn' } : { kind: 'send', message: 'Goal' });
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    f.store.update(f.store.listTasks(thread)[0].id,{status:'waiting'});
    f.codexSync.list = () => [];
    await f.restart();
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect((await f.service.get(thread)).tasks[0].status).toBe('completed');
  });

  it('finishes when Codex acknowledges the queue without claiming that the queued work executed', async () => {
    const f = fixture();
    f.setSendHook(async()=>{f.deliveries[0].status='queued';f.deliveries[0].turnId=null;f.deliveries[0].queueId='native-queue';});
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    await f.restart();
    await f.service.reconcile();
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect(f.inputs).toHaveLength(1);
    expect((await f.service.get(thread)).tasks[0].status).toBe('completed');
    expect(f.store.listMessages(thread).at(-1)?.text).toBe('已加入队列。');
  });

  it('ends a disconnected send with a short notice and keeps later UW chat usable', async () => {
    const f=fixture(async input=>input.task.text==='你好'?{kind:'finish',message:'你好，我是云舱'}:{kind:'send',message:'Goal'});
    f.setReady(false);
    const first=await f.service.send(thread,{requestId:randomUUID(),text:'send'});await f.service.reconcile();
    expect(f.sends).toBe(0);expect(f.store.get(first.id)?.status).toBe('needs_input');
    expect(f.store.listMessages(thread).at(-1)?.text).toContain('未发送');
    const next=await f.service.send(thread,{requestId:randomUUID(),text:'你好'});await f.service.reconcile();await f.service.reconcile();
    expect(f.store.get(next.id)?.status).toBe('completed');
    await f.restart();f.setReady(true);await f.service.reconcile();expect(f.sends).toBe(0);
  });

  it('does not retry when dispatch was attempted but its transport record remains unavailable after restart', async () => {
    const f = fixture();
    f.setSendHook(async()=>{throw new Error('receipt lost');});
    await f.service.send(thread, { requestId: randomUUID(), text: 'Goal' });
    await f.service.reconcile();
    const task = (await f.service.get(thread)).tasks[0];
    f.store.update(task.id, { status:'waiting', turnId: null });
    f.codexSync.list = () => [];
    await f.restart();
    await f.service.reconcile();
    await f.service.reconcile();
    expect(f.sends).toBe(1);
    expect((await f.service.get(thread)).tasks[0].status).toBe('needs_input');
  });

  it('finishes submission without claiming native delivery for an unacknowledged receipt',async()=>{
    for(const status of ['submitting','queued'] as const){
      const f=fixture();f.setSendHook(async()=>{Object.assign(f.deliveries[0],{status,turnId:null,queueId:null});});
      await f.service.send(thread,{requestId:randomUUID(),text:'Goal'});await f.service.reconcile();
      expect(f.store.listTasks(thread)[0].status).toBe('submitted');expect(f.sends).toBe(1);
      expect(f.store.listMessages(thread).at(-1)?.text).toBe('已提交。');
    }
  });

  it('opens a user-requested document in the selected session and persists the reader ID across restart',async()=>{
    const f=fixture(async()=>({kind:'open',message:'/selected/project/report.pdf'}));
    const opened:Array<{threadId:string;path:string}>=[];
    f.setOpenDocument(async(threadId,path)=>{opened.push({threadId,path});return {id:'document-one',name:'report.pdf'};});
    await f.service.send(thread,{requestId:randomUUID(),text:'打开 report.pdf'});await f.service.reconcile();
    expect(opened).toEqual([{threadId:thread,path:'/selected/project/report.pdf'}]);
    expect(f.store.listTasks(thread)[0].status).toBe('completed');expect(f.sends).toBe(0);
    expect((await f.service.get(thread)).messages.at(-1)).toMatchObject({role:'assistant',documentId:'document-one'});
    await f.restart();expect((await f.service.get(thread)).messages.at(-1)?.documentId).toBe('document-one');
    await f.service.reconcile();expect(opened).toHaveLength(1);
  });

  it('resolves a requested relative image under the selected cwd without losing user image attachments',async()=>{
    const f=fixture(async()=>({kind:'open',message:'figure.png'}));
    const opened:string[]=[];f.setOpenDocument(async(id,path)=>{expect(id).toBe(thread);opened.push(path);return {id:'figure-one',name:'figure.png'};});
    await f.service.send(thread,{requestId:randomUUID(),text:'查看 figure.png',attachmentIds:[image]});await f.service.reconcile();
    expect(opened).toEqual(['/selected/project/figure.png']);
    expect(f.store.listMessages(thread)[0].attachmentIds).toEqual([image]);expect(f.sends).toBe(0);
  });

  it('opens a document explicitly requested by reference only when its path is in current native history',async()=>{
    const f=fixture(async()=>({kind:'open',message:'/selected/project/source.pdf'}));
    f.adapter.read=async id=>({...detail(id),items:[item('报告：[PDF](/selected/project/source.pdf)','old-turn')]});
    let opens=0;f.setOpenDocument(async()=>{opens++;return {id:'source-id',name:'source.pdf'};});
    await f.service.send(thread,{requestId:randomUUID(),text:'打开刚才的PDF'});await f.service.reconcile();
    expect(opens).toBe(1);expect(f.store.listMessages(thread).at(-1)?.documentId).toBe('source-id');
  });

  it('rejects invented paths, greetings, scripts, filename prefixes, and relative paths outside cwd',async()=>{
    for(const [text,path] of [['打开报告','/invented/secret.pdf'],['你好','/selected/project/source.pdf'],['打开 run.sh','run.sh'],['打开 ../secret.pdf','../secret.pdf'],['打开 report.pdf.exe','report.pdf']]){
      const f=fixture(async()=>({kind:'open',message:path}));
      f.adapter.read=async id=>({...detail(id),items:[item('文件 /selected/project/source.pdf','old-turn')]});
      let opens=0;f.setOpenDocument(async()=>{opens++;return {id:'never',name:'never'};});
      await f.service.send(thread,{requestId:randomUUID(),text});await f.service.reconcile();
      expect(opens).toBe(0);expect(f.sends).toBe(0);expect(f.store.listMessages(thread).some(message=>message.documentId)).toBe(false);
    }
  });

  it('does not let a late document registration undo stopping the UW task',async()=>{
    const f=fixture(async()=>({kind:'open',message:'report.pdf'}));const entered=deferred<void>(),release=deferred<void>();
    f.setOpenDocument(async()=>{entered.resolve();await release.promise;return {id:'late-document',name:'report.pdf'};});
    const task=await f.service.send(thread,{requestId:randomUUID(),text:'打开 report.pdf'});const work=f.service.reconcile();
    await entered.promise;await f.service.stop(thread,task.id);release.resolve();await work;
    expect(f.store.get(task.id)?.status).toBe('stopped');expect(f.store.listMessages(thread).some(message=>message.documentId)).toBe(false);
  });

  it('matches a requested relative subfolder path when the model resolves it against cwd', async()=>{
    const f=fixture(async()=>({kind:'open',message:'/selected/project/figures/plot.webp'}));
    const paths:string[]=[];f.setOpenDocument(async(_thread,path)=>{paths.push(path);return {id:'plot-id',name:'plot.webp'};});
    await f.service.send(thread,{requestId:randomUUID(),text:'请打开 figures/plot.webp'});await f.service.reconcile();
    expect(paths).toEqual(['/selected/project/figures/plot.webp']);
  });

  it('ends with a useful response when document support is unavailable, instead of thinking forever',async()=>{
    const f=fixture(async()=>({kind:'open',message:'report.pdf'}),false);
    await f.service.send(thread,{requestId:randomUUID(),text:'打开 report.pdf'});await f.service.reconcile();
    expect(f.store.listTasks(thread)[0].status).toBe('needs_input');
    expect(f.store.listMessages(thread).at(-1)?.text).toContain('文档');
    await f.service.reconcile();expect(f.inputs).toHaveLength(1);expect(f.sends).toBe(0);
  });

  it('shows actionable document errors while redacting unexpected backend failures',async()=>{
    for(const [status,message] of [[404,'本机未找到该文件。'],[413,'仅支持不超过 50 MB 的文件。'],[503,'文档处理超时。'],[500,'SECRET private details']] as const){
      const f=fixture(async()=>({kind:'open',message:'report.pdf'}));
      f.setOpenDocument(async()=>{throw Object.assign(new Error(message),{status});});
      await f.service.send(thread,{requestId:randomUUID(),text:'打开 report.pdf'});await f.service.reconcile();
      const view=await f.service.get(thread);
      if(status===500){expect(JSON.stringify(view)).not.toContain('SECRET');expect(view.tasks[0].status).toBe('failed');}
      else {expect(view.messages.at(-1)?.text).toContain(message);expect(view.tasks[0].status).toBe('needs_input');}
    }
  });

  it('migrates an existing message database without losing messages or requiring a document ID',async()=>{
    const root=mkdtempSync(join(tmpdir(),'butler-uw-migration-')),filename=join(root,'uw.sqlite');
    const old=new DatabaseSync(filename);
    old.exec(`CREATE TABLE uw_messages (id TEXT PRIMARY KEY, threadId TEXT NOT NULL, taskId TEXT NOT NULL, role TEXT NOT NULL,
      text TEXT NOT NULL, attachmentIds TEXT NOT NULL, sourceTurnId TEXT, createdAt TEXT NOT NULL)`);
    old.prepare('INSERT INTO uw_messages VALUES(?,?,?,?,?,?,?,?)').run('old-message',thread,'old-task','user','旧消息',JSON.stringify([image]),null,'2026-10-10');
    old.close();const store=new UwStore(filename);
    cleanups.push(async()=>{store.close();rmSync(root,{recursive:true,force:true});});
    expect(store.listMessages(thread)).toEqual([expect.objectContaining({id:'old-message',text:'旧消息',attachmentIds:[image]})]);
    expect(store.listMessages(thread)[0]).not.toHaveProperty('documentId');
    const task=store.create(thread,{requestId:randomUUID(),text:'Open'},'deepseek-v4-pro');
    store.finish(task,'completed','已准备好文件','document-migrated');
    expect(store.listMessages(thread).at(-1)?.documentId).toBe('document-migrated');
  });
});
