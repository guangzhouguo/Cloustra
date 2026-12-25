import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lookupProject } from './projects.mjs';

const fields = {
  status: [],
  create: ['cwd', 'projectId', 'requestId', 'text', 'model', 'title'],
  send: ['cwd', 'id', 'requestId', 'text', 'model'],
  wait: ['cwd', 'id', 'operation'],
  stop: ['cwd', 'id', 'requestId', 'executionId'],
  open: ['cwd', 'id'],
  state: ['cwd', 'id'],
};

class SessionError extends Error {
  constructor(code, delivery = 'not-sent') {
    super(code);
    this.code = code;
    this.delivery = delivery;
  }
}

const identifier = s => typeof s === 'string' && s.length > 0 && s.length <= 4096 && !s.includes('\0') && s.trim() === s;
const nativeId = s => identifier(s) && /^(?:sess|session)_[A-Za-z0-9._-]+$/.test(s);
const local = ref => ref?.kind === 'app' && (ref.sourceServerId === undefined || ref.sourceServerId === 'local');
const matches = (ref, cwd, id) => local(ref) && !ref.workspaceIdentity && ref.workspacePath === cwd &&
  nativeId(ref.sessionId) && ref.sessionId === id && (!ref.project || local(ref.project));

function validate(req) {
  const op = req?.op;
  if (typeof op !== 'string' || !Object.hasOwn(fields, op) || (req.v !== undefined && req.v !== 1) ||
      Object.keys(req).some(k => k !== 'op' && k !== 'v' && !fields[op].includes(k))) throw new SessionError('FAILED');
  if (op === 'status') return;
  if (!identifier(req.cwd) || !isAbsolute(req.cwd) || realpathSync(req.cwd) !== req.cwd) throw new SessionError('PROJECT');
  if (op !== 'create' && !nativeId(req.id)) throw new SessionError('SESSION');
  if (req.projectId !== undefined && !identifier(req.projectId)) throw new SessionError('PROJECT');
  if (fields[op].includes('requestId') && !identifier(req.requestId)) throw new SessionError('FAILED');
  if (fields[op].includes('text') && (typeof req.text !== 'string' || !req.text.trim() || req.text.length > 1e6 ||
      (req.model !== undefined && !identifier(req.model)))) throw new SessionError('FAILED');
  if (req.title !== undefined && (!identifier(req.title) || req.title.length > 1024)) throw new SessionError('FAILED');
  if (op === 'wait' && (req.operation?.sessionId !== req.id || !identifier(req.operation.commandId) ||
      Object.keys(req.operation).length !== 2)) throw new SessionError('SESSION');
}

async function resolveProject(sessions, req, lookup) {
  // The public catalog exposes references, not paths. Never default to the
  // extension's private project or guess a root from an old session.
  const { projects } = await sessions.listProjects({});
  const id = lookup(req.cwd);
  if (!identifier(id) || (req.projectId && req.projectId !== id)) throw new SessionError('PROJECT');
  const found = projects.filter(({ project }) => local(project) && project.projectId === id);
  if (found.length !== 1) throw new SessionError('PROJECT');
  return found[0].project;
}

function operationFor(op, cwd, id) {
  if (op?.sessionId !== id || !identifier(op.commandId) || !matches(op.session, cwd, id)) return;
  return { sessionId: id, commandId: op.commandId };
}

async function submit(sessions, req, target) {
  const creating = req.op === 'create';
  const input = { requestId: req.requestId, prompt: req.text, ...(req.model && { model: req.model }) };
  // ZCode owns the permission mode of user projects. Do not override it.
  const result = creating
    ? await sessions.createSession({ project: target, ...input })
    : await sessions.sendToSession({ session: target, ...input });
  if (result.requestId !== req.requestId) throw new SessionError('FAILED', 'unknown');
  if (creating ? result.creation === 'rejected' : result.admission === 'rejected') throw new SessionError('FAILED');
  if (!result.session) throw new SessionError('FAILED', 'unknown');
  const id = creating ? result.session.sessionId : req.id;
  if (!matches(result.session, req.cwd, id) || (creating && result.session.project?.projectId !== target.projectId)) {
    throw new SessionError('SESSION', 'unknown');
  }
  const operation = operationFor(result.operation, req.cwd, id);
  const accepted = creating
    ? result.creation === 'created' && result.firstInput === 'accepted'
    : result.admission === 'accepted';
  if (!creating && (!accepted || !operation)) throw new SessionError('FAILED', 'unknown');
  if (creating && accepted && req.title) {
    try {
      await sessions.renameSession({ session: result.session, title: req.title, requestId: randomUUID() });
    } catch { /* A cosmetic rename must not cause another submission. */ }
  }
  // Keep the native identity on an uncertain first turn to avoid creating twice.
  return { id, ...(operation && { operation }), accepted: Boolean(accepted && operation) };
}

async function wait(sessions, req) {
  const { operations } = await sessions.waitSessions({ operations: [req.operation], mode: 'all', timeoutMs: 5000 });
  const row = operations?.[0];
  const op = operationFor(row?.operation, req.cwd, req.id);
  if (op?.commandId !== req.operation.commandId) return { state: 'unknown' };
  if (['accepted', 'queued', 'running', 'needs_attention'].includes(row.status)) return { state: 'running' };
  return { state: ['completed', 'interrupted', 'failed'].includes(row.status) ? row.status : 'unknown' };
}

export async function handleSessionRequest(ctx, req, lookup = lookupProject) {
  let delivery = 'not-sent';
  try {
    validate(req);
    const { sessions } = ctx;
    if (req.op === 'status') {
      // Verify a live desktop grant without opening a consent prompt.
      await sessions.listProjects({});
      const models = await ctx.models.list();
      return { models: models.map(({ id, label }) => ({ id, name: label })) };
    }
    if (req.op === 'create') {
      const project = await resolveProject(sessions, req, lookup);
      delivery = 'unknown';
      return await submit(sessions, req, project);
    }
    const { summary } = await sessions.readSession({ sessionId: req.id, view: 'summary' });
    const session = summary?.session;
    if (!matches(session, req.cwd, req.id)) throw new SessionError('SESSION');
    const { status, executionId, updatedAt } = summary;
    switch (req.op) {
      case 'state': {
        const state = ['idle', 'running', 'needs_attention'].includes(status) ? status : 'unknown';
        return { state, ...(updatedAt && { updatedAt }), ...(executionId && { executionId }) };
      }
      case 'wait':
        return await wait(sessions, req);
      case 'open': {
        const result = await sessions.openSession({ session });
        if (result.status !== 'opened') throw new SessionError('FAILED');
        return { opened: true };
      }
      case 'stop': {
        if (!identifier(executionId) || executionId !== req.executionId) throw new SessionError('SESSION');
        delivery = 'unknown';
        const result = await sessions.interruptSession({ session, expectedExecutionId: executionId, requestId: req.requestId });
        if (result.status !== 'applied') throw new SessionError('FAILED', result.status === 'rejected' ? 'not-sent' : 'unknown');
        return { stopped: true };
      }
      case 'send':
        if (summary.archived) throw new SessionError('SESSION');
        if (status === 'running' || status === 'needs_attention' || executionId) throw new SessionError('BUSY');
        delivery = 'unknown';
        return await submit(sessions, req, session);
    }
  } catch (error) {
    if (error instanceof SessionError) throw error;
    if (['not-granted', 'not-declared', 'forbidden'].includes(error?.code)) throw new SessionError('DENIED');
    throw new SessionError(error?.code === 'conflict' ? 'BUSY' : 'FAILED', delivery);
  }
}
