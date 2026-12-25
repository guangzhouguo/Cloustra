import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const extensionPath = './fixtures/zcode-owner/sessions.mjs';
const { handleSessionRequest } = await import(/* @vite-ignore */ extensionPath);
const cwd = realpathSync(process.cwd());
const projectId = 'project_local';
const project = { kind: 'app', sourceServerId: 'local', projectId };
const id = 'sess_example';
const session = { kind: 'app', sourceServerId: 'local', sessionId: id, workspacePath: cwd, project };
const requestId = 'req_1';
const operation = { sessionId: id, commandId: 'cmd_1' };
const result = { requestId, session, operation: { ...operation, session }, delivery: 'start_now' };
const create = { op: 'create', cwd, projectId, requestId, text: 'hello', model: 'p/m', title: 'Title' };
const send = { op: 'send', cwd, id, requestId, text: 'again' };
const summary = { session, status: 'idle', availableActions: ['sendToSession'] };
const lookup = (path: string) => path === cwd ? projectId : undefined;

function desktop() {
  const sessions = {
    listProjects: vi.fn().mockResolvedValue({ projects: [{ project, title: 'Test' }] }),
    listSessions: vi.fn().mockResolvedValue({ sessions: [summary] }),
    createSession: vi.fn().mockResolvedValue({ ...result, creation: 'created', firstInput: 'accepted' }),
    readSession: vi.fn().mockResolvedValue({ view: 'summary', summary }),
    sendToSession: vi.fn().mockResolvedValue({ ...result, admission: 'accepted' }),
    waitSessions: vi.fn(),
    renameSession: vi.fn().mockResolvedValue({ status: 'applied' }),
    openSession: vi.fn().mockResolvedValue({ status: 'opened' }),
    interruptSession: vi.fn().mockResolvedValue({ status: 'applied' }),
  };
  const models = { list: vi.fn().mockResolvedValue([{ id: 'p/m', label: 'M', providerId: 'p', modelId: 'm' }]) };
  return { sessions, models };
}

describe('Existing ZCode owner protocol', () => {
  it('returns model choices without leaking project or provider records', async () => {
    const ctx = desktop();
    expect(await handleSessionRequest(ctx, { op: 'status' })).toEqual({ models: [{ id: 'p/m', name: 'M' }] });
    expect(ctx.sessions.listProjects).toHaveBeenCalledWith({});
  });

  it('creates with the real local project and desktop mode, retaining the operation even if rename fails', async () => {
    const ctx = desktop();
    ctx.sessions.renameSession.mockRejectedValueOnce(new Error('unavailable'));
    expect(await handleSessionRequest(ctx, create, lookup)).toEqual({ id, operation, accepted: true });
    expect(ctx.sessions.createSession).toHaveBeenCalledWith({ project, prompt: 'hello', requestId, model: 'p/m' });
    expect(ctx.sessions.renameSession).toHaveBeenCalledWith({ session, title: 'Title', requestId: expect.any(String) });
  });

  it('requires a unique local primary root even if discovery lists a matching old session', async () => {
    const ctx = desktop();
    await expect(handleSessionRequest(ctx, create, () => undefined)).rejects.toMatchObject({ code: 'PROJECT', delivery: 'not-sent' });
    expect(ctx.sessions.listSessions).not.toHaveBeenCalled();
    await expect(handleSessionRequest(ctx, create, () => 'other')).rejects.toMatchObject({ code: 'PROJECT' });
    ctx.sessions.listProjects.mockResolvedValueOnce({ projects: [{ project: { ...project, sourceServerId: 'remote' } }] });
    await expect(handleSessionRequest(ctx, create, lookup)).rejects.toMatchObject({ code: 'PROJECT' });
    expect(ctx.sessions.createSession).not.toHaveBeenCalled();
  });

  it('routes follow-ups and opens the same verified native session without returning its path', async () => {
    const ctx = desktop();
    expect(await handleSessionRequest(ctx, send)).toEqual({ id, operation, accepted: true });
    expect(ctx.sessions.readSession).toHaveBeenCalledWith({ sessionId: id, view: 'summary' });
    expect(ctx.sessions.sendToSession).toHaveBeenCalledWith({ session, prompt: 'again', requestId });
    expect(await handleSessionRequest(ctx, { op: 'open', cwd, id })).toEqual({ opened: true });
    expect(ctx.sessions.openSession).toHaveBeenCalledWith({ session });
    const updatedAt = '2026-12-23T04:00:00.000Z';
    ctx.sessions.readSession.mockResolvedValueOnce({ view: 'summary', summary: { ...summary, updatedAt } });
    expect(await handleSessionRequest(ctx, { op: 'state', cwd, id })).toEqual({ state: 'idle', updatedAt });
  });

  it('rejects a different folder, session or host even with a valid-looking ID', async () => {
    const ctx = desktop();
    for (const change of [{ workspacePath: dirname(cwd) }, { sessionId: 'sess_other' }, { kind: 'cli' },
      { sourceServerId: 'another' }, { project: { ...project, sourceServerId: 'another' } }]) {
      ctx.sessions.readSession.mockResolvedValueOnce({ view: 'summary', summary: { ...summary, session: { ...session, ...change } } });
      await expect(handleSessionRequest(ctx, send)).rejects.toMatchObject({ code: 'SESSION', delivery: 'not-sent' });
    }
    expect(ctx.sessions.sendToSession).not.toHaveBeenCalled();
  });

  it('validates inputs without forwarding arbitrary flags or another session’s operation', async () => {
    const ctx = desktop();
    for (const request of [{ ...create, mode: 'yolo' }, { ...send, text: ' ' }, { ...send, requestId: '' },
      { ...send, cwd: '.' }, { ...send, id: 'invalid' }, { ...send, model: 5 }, { ...send, text: ['hello'] },
      { op: 'wait', cwd, id, operation: { ...operation, sessionId: 'sess_other' } }, { op: 'stop', cwd, id }]) {
      await expect(handleSessionRequest(ctx, request, lookup)).rejects.toMatchObject({ delivery: 'not-sent' });
    }
    for (const fn of Object.values(ctx.sessions)) expect(fn).not.toHaveBeenCalled();
  });

  it('stops only the current execution and never sends over a busy session', async () => {
    const ctx = desktop();
    const req = { op: 'stop', cwd, id, requestId, executionId: 'exec_1' };
    await expect(handleSessionRequest(ctx, req)).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(ctx.sessions.interruptSession).not.toHaveBeenCalled();
    ctx.sessions.readSession.mockResolvedValue({ view: 'summary', summary: { ...summary, status: 'running', executionId: 'exec_1' } });
    await expect(handleSessionRequest(ctx, send)).rejects.toMatchObject({ code: 'BUSY', delivery: 'not-sent' });
    expect(ctx.sessions.sendToSession).not.toHaveBeenCalled();
    await expect(handleSessionRequest(ctx, { ...req, executionId: 'earlier' })).rejects.toMatchObject({delivery:'not-sent'});
    expect(ctx.sessions.interruptSession).not.toHaveBeenCalled();
    expect(await handleSessionRequest(ctx, req)).toEqual({ stopped: true });
    expect(ctx.sessions.interruptSession).toHaveBeenCalledWith({ session, expectedExecutionId: 'exec_1', requestId });
  });

  it('waits on the exact command, never equating a poll timeout or another result with completion', async () => {
    const ctx = desktop();
    const req = { op: 'wait', cwd, id, operation };
    for (const [status, state] of [['accepted', 'running'], ['queued', 'running'], ['running', 'running'],
      ['needs_attention', 'running'], ['completed', 'completed'], ['interrupted', 'interrupted'], ['failed', 'failed'], ['idle', 'unknown']]) {
      ctx.sessions.waitSessions.mockResolvedValueOnce({ status: 'timed_out', operations: [{ operation: result.operation, status }] });
      expect(await handleSessionRequest(ctx, req)).toEqual({ state });
    }
    expect(ctx.sessions.waitSessions).toHaveBeenCalledWith({ operations: [operation], mode: 'all', timeoutMs: 5000 });
    ctx.sessions.waitSessions.mockResolvedValueOnce({ status: 'completed',
      operations: [{ operation: { ...result.operation, commandId: 'different' }, status: 'completed' }] });
    expect(await handleSessionRequest(ctx, req)).toEqual({ state: 'unknown' });
  });

  it('retains the created ID when the initial prompt is uncertain, and sanitizes pre and post dispatch failures', async () => {
    const ctx = desktop();
    ctx.sessions.createSession.mockResolvedValueOnce({ ...result, creation: 'created', firstInput: 'unknown' });
    expect(await handleSessionRequest(ctx, create, lookup)).toEqual({ id, operation, accepted: false });
    ctx.sessions.readSession.mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'forbidden' }));
    await expect(handleSessionRequest(ctx, send)).rejects.toMatchObject({ code: 'DENIED', delivery: 'not-sent', message: 'DENIED' });
    ctx.sessions.sendToSession.mockRejectedValueOnce(new Error('private'));
    await expect(handleSessionRequest(ctx, send)).rejects.toMatchObject({ code: 'FAILED', delivery: 'unknown', message: 'FAILED' });
    ctx.sessions.sendToSession.mockResolvedValueOnce({ ...result, admission: 'rejected', delivery: 'none' });
    await expect(handleSessionRequest(ctx, send)).rejects.toMatchObject({ code: 'FAILED', delivery: 'not-sent' });
    ctx.sessions.createSession.mockResolvedValueOnce({ ...result, creation: 'created', firstInput: 'accepted',
      session: { ...session, workspacePath: dirname(cwd) } });
    await expect(handleSessionRequest(ctx, create, lookup)).rejects.toMatchObject({ code: 'SESSION', delivery: 'unknown' });
  });
});
