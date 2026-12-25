import { afterEach, expect, it, vi } from 'vitest';
import { setToken } from './api';
import { CodexDrafts, codexDraftNotice, codexSendFailure, dispatchCodexMessage } from './codex-sync';
import type { CodexDelivery } from '../shared/codex-sync';

afterEach(() => { setToken(''); vi.unstubAllGlobals(); });
const acknowledged: CodexDelivery = { id: 'delivery', requestId: 'request', threadId: 'daily', text: '你好', status: 'accepted', turnId: 'turn', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z', error: null };

it('treats a failed fetch as an unconfirmed send and recovers from the original server receipt without resending', async () => {
  setToken('test-token');
  let requests = 0;
  vi.stubGlobal('fetch', async () => { requests++; throw new TypeError('Network request failed'); });
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request');
  try { await dispatchCodexMessage(submission); throw new Error('expected transport failure'); }
  catch (error) {
    const failure = codexSendFailure(error);
    expect(failure.uncertain).toBe(true);
    drafts.fail(submission, failure.message, failure.uncertain);
  }
  expect(drafts.get('daily').awaitingConfirmation).toBe(true);
  expect(codexDraftNotice(drafts.get('daily'))).toBe('待送达');
  expect(codexDraftNotice(drafts.get('daily'))).not.toContain('草稿');
  drafts.reconcile('daily', [acknowledged]);
  expect(drafts.get('daily')).toMatchObject({ text: '', error: '', awaitingConfirmation: false });
  expect(requests).toBe(1);
});

it('also checks delivery if the connection is lost while reading an otherwise successful response body', async () => {
  setToken('test-token');
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => { throw new TypeError('body interrupted'); } }));
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  try { await dispatchCodexMessage(drafts.begin('daily', 'request')); throw new Error('expected interrupted response'); }
  catch (error) { expect(codexSendFailure(error).uncertain).toBe(true); }
});

it('distinguishes uncertain service failures from explicit rejected requests', async () => {
  setToken('test-token');
  for (const [status, uncertain] of [[503, true], [422, false]] as const) {
    vi.stubGlobal('fetch', async () => Response.json({ error: '服务返回的具体原因' }, { status }));
    const drafts = new CodexDrafts();
    drafts.edit('daily', '你好');
    try { await dispatchCodexMessage(drafts.begin('daily', 'request')); throw new Error('expected HTTP failure'); }
    catch (error) { expect(codexSendFailure(error).uncertain).toBe(uncertain); }
  }
});

it('keeps authoritative failure details when an older POST later reports a network error', () => {
  const drafts = new CodexDrafts();
  drafts.edit('daily', '你好');
  const submission = drafts.begin('daily', 'request');
  drafts.reconcile('daily', [{ ...acknowledged, status: 'failed', error: '原会话不可写' }]);
  drafts.fail(submission, '正在核对发送结果', true);
  expect(codexDraftNotice(drafts.get('daily'))).toBe('执行失败：原会话不可写');
  expect(drafts.get('daily')).toMatchObject({ text: '你好', awaitingConfirmation: false });
});
