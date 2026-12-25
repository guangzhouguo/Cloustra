import { describe, expect, it, vi } from 'vitest';
import { CodexInteractions } from '../src/server/codex-interactions.js';
import type { CodexNotification, CodexServerRequest } from '../src/server/codex-bridge.js';

function fixture(requests: CodexServerRequest[]) {
  const listeners = new Set<(event: CodexNotification) => void>();
  const bridge = {
    subscribeThread: vi.fn(async (_threadId: string) => {}),
    pendingServerRequests: vi.fn((threadId: string) => requests.filter((request) => request.params.threadId === threadId)),
    respondToServerRequest: vi.fn(async (_threadId: string, _requestId: string, _result: unknown) => 'resolved' as const),
    onEvent: (fn: (event: CodexNotification) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  const onChange = vi.fn();
  const service = new CodexInteractions({ bridge, onChange });
  return { bridge, service, onChange, emit: (event: CodexNotification) => { for (const listener of listeners) listener(event); } };
}
function request(method: string, params: Record<string, unknown> = {}): CodexServerRequest {
  return { id: 'opaque-live-id', method, params: { threadId: 'day', turnId: 'turn-1', ...params }, responding: false };
}
const question = { id: 'choice', header: '方向', question: '要选哪种？', isOther: true, isSecret: false,
  options: [{ label: 'A', description: '第一个' }, { label: 'B', description: '第二个' }] };

describe('live Codex interactions', () => {
  it('subscribes before listing, preserves questions, and emits no implicit answer', async () => {
    const f = fixture([request('item/tool/requestUserInput', { questions: [question], isBlocking: false })]);
    expect(await f.service.list('day')).toMatchObject({ threadId: 'day', items: [{ id: 'opaque-live-id', kind: 'question', blocking: false, questions: [question] }] });
    expect(f.bridge.subscribeThread).toHaveBeenCalledWith('day');
    expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
    expect((await f.service.list('other')).items).toEqual([]);
  });

  it('maps selected and freeform answers to the exact server payload', async () => {
    const f = fixture([request('item/tool/requestUserInput', { questions: [question] })]);
    const response = await f.service.answer('day', { requestId: 'opaque-live-id', answers: { choice: ['A'] } });
    expect(response.status).toBe('resolved');
    expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('day', 'opaque-live-id', { answers: { choice: { answers: ['A'] } } });
    f.bridge.respondToServerRequest.mockClear();
    await f.service.answer('day', { requestId: 'opaque-live-id', answers: { choice: ['另一个具体要求'] } });
    expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('day', 'opaque-live-id', { answers: { choice: { answers: ['另一个具体要求'] } } });
  });

  it('rejects missing, injected and non-offered answers without dispatch', async () => {
    const f = fixture([request('item/tool/requestUserInput', { questions: [{ ...question, isOther: false }] })]);
    const cases: Record<string, string[]>[] = [{}, { choice: ['C'] }, { choice: ['A'], injected: ['B'] }];
    for (const answers of cases) {
      await expect(f.service.answer('day', { requestId: 'opaque-live-id', answers })).rejects.toMatchObject({ status: 400 });
    }
    expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  });

  it('keeps selectable answers within the HTTP limit and leaves oversized choices unsupported', async () => {
    const boundary = 'A'.repeat(12000);
    const valid = fixture([request('item/tool/requestUserInput', { questions: [{ ...question, options: [{ label: boundary, description: '' }] }] })]);
    expect((await valid.service.list('day')).items[0].kind).toBe('question');
    await valid.service.answer('day', { requestId: 'opaque-live-id', answers: { choice: [boundary] } });
    expect(valid.bridge.respondToServerRequest).toHaveBeenCalledWith('day', 'opaque-live-id', { answers: { choice: { answers: [boundary] } } });
    const oversized = fixture([request('item/tool/requestUserInput', { questions: [{ ...question, options: [{ label: boundary + 'A', description: '' }] }] })]);
    expect((await oversized.service.list('day')).items[0].kind).toBe('unsupported');
    await expect(oversized.service.answer('day', { requestId: 'opaque-live-id', answers: { choice: [boundary + 'A'] } })).rejects.toMatchObject({ status: 400 });
    expect(oversized.bridge.respondToServerRequest).not.toHaveBeenCalled();
    await expect(valid.service.answer('day', { requestId: 'opaque-live-id', answers: { choice: [boundary + 'A'] } })).rejects.toMatchObject({ status: 400 });
  });

  it('offers only server-provided approval decisions, including their exact policy amendment', async () => {
    const policy = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } };
    const f = fixture([request('item/commandExecution/requestApproval', { command: 'npm test', cwd: '/project', reason: 'run tests', availableDecisions: [policy, 'decline'] })]);
    const view = await f.service.list('day');
    expect(view.items[0]).toMatchObject({ kind: 'approval', detail: 'run tests\nnpm test\n目录：/project', decisions: [{ id: 'decision-0', label: '允许并记住规则：npm test' }, { id: 'decision-1', label: '拒绝' }] });
    await expect(f.service.answer('day', { requestId: 'opaque-live-id', decision: 'accept' })).rejects.toMatchObject({ status: 400 });
    await f.service.answer('day', { requestId: 'opaque-live-id', decision: 'decision-0' });
    expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('day', 'opaque-live-id', { decision: policy });
  });

  it('shows network host and only grants exactly requested permissions with explicit scope', async () => {
    const f = fixture([request('item/commandExecution/requestApproval', { networkApprovalContext: { host: 'example.com', protocol: 'https' }, availableDecisions: ['accept', 'decline'] })]);
    expect((await f.service.list('day')).items[0]).toMatchObject({ title: '允许网络访问？', detail: '网络：https example.com' });
    const p = fixture([request('item/permissions/requestApproval', { permissions: { network: { enabled: true }, fileSystem: null }, cwd: '/project' })]);
    await p.service.answer('day', { requestId: 'opaque-live-id', decision: 'allow-turn' });
    expect(p.bridge.respondToServerRequest).toHaveBeenCalledWith('day', 'opaque-live-id', { permissions: { network: { enabled: true } }, scope: 'turn' });
  });

  it('rejects stale, other-thread and already-submitted prompts', async () => {
    const pending = request('item/fileChange/requestApproval');
    const f = fixture([pending]);
    await expect(f.service.answer('other', { requestId: pending.id, decision: 'decision-0' })).rejects.toMatchObject({ status: 409 });
    await expect(f.service.answer('day', { requestId: 'old-id', decision: 'decision-0' })).rejects.toMatchObject({ status: 409 });
    pending.responding = true;
    expect((await f.service.list('day')).items[0].responding).toBe(true);
    await expect(f.service.answer('day', { requestId: pending.id, decision: 'decision-0' })).rejects.toMatchObject({ status: 409 });
    expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  });

  it('does not expose auth/host execution as approvals, and unknown human forms stay non-executable', async () => {
    const requests = ['item/tool/call', 'account/chatgptAuthTokens/refresh', 'attestation/generate', 'mcpServer/elicitation/request'].map((method, index) => ({ ...request(method), id: String(index) }));
    const f = fixture(requests);
    expect((await f.service.list('day')).items).toMatchObject([{ id: '3', kind: 'unsupported' }]);
    await expect(f.service.answer('day', { requestId: '3', decision: 'accept' })).rejects.toMatchObject({ status: 400 });
    expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  });

  it('refreshes clients after prompt arrival, resolution and connection invalidation', () => {
    const f = fixture([]);
    f.emit({ method: 'butler/serverRequestPending', params:{threadId:'day'} });
    f.emit({ method: 'serverRequest/resolved', params:{threadId:'night'} });
    f.emit({ method: 'butler/serverRequestsCleared' });
    f.emit({ method: 'item/agentMessage/delta' });
    expect(f.onChange.mock.calls.map(args=>args[0])).toEqual(['day','night',undefined]);
    f.service.close(); f.emit({ method: 'serverRequest/resolved' });
    expect(f.onChange).toHaveBeenCalledTimes(3);
  });
});

it('maps legacy command/file approvals to their native wire decisions',async()=>{
  for(const method of ['execCommandApproval','applyPatchApproval']){
    const f=fixture([request(method,{command:['npm','test'],cwd:'/project',fileChanges:{'/project/a.txt':{type:'update'}}})]);
    expect((await f.service.list('day')).items[0].kind).toBe('approval');
    await f.service.answer('day',{requestId:'opaque-live-id',decision:'allow-once'});
    expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('day','opaque-live-id',{decision:'approved'});
  }
});
it('supports plain MCP consent but never exposes identity challenges or invents form answers',async()=>{
  const f=fixture([request('mcpServer/elicitation/request',{serverName:'Tool',mode:'form',message:'Allow this?',requestedSchema:{type:'object',properties:{}}})]);
  expect((await f.service.list('day')).items[0]).toMatchObject({kind:'approval',detail:'工具：Tool\nAllow this?'});
  await f.service.answer('day',{requestId:'opaque-live-id',decision:'allow-once'});
  expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('day','opaque-live-id',{action:'accept',content:{}});
  const identity=fixture([request('mcpServer/elicitation/request',{mode:'openai/userVerification',title:'Confirm device',description:'Approve on device',challenge:'private-proof'})]);
  const view=await identity.service.list('day');expect(view.items[0]).toMatchObject({kind:'unsupported',title:'需要设备身份验证'});expect(JSON.stringify(view)).not.toContain('private-proof');
});
