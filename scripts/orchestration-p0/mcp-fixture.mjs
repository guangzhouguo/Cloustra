#!/usr/bin/env node
// Synthetic, local-only MCP fixture. Never reads project files or calls a network.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';

const auditPath = process.env.BUTLER_P0_FIXTURE_AUDIT;
if (!auditPath || !isAbsolute(auditPath)) throw new Error('P0 audit path required');
const pending = new Map();
const audit = (event) => appendFileSync(auditPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
const error = (id, code, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
const schema = {
  type: 'object', properties: { nonce: { type: 'string', minLength: 1, maxLength: 100 } },
  required: ['nonce'], additionalProperties: false,
};
const tools = [
  { name: 'echo_nonce', description: 'Echo a synthetic nonce and return a freshly generated proof. No external actions.', inputSchema: schema },
  { name: 'wait_probe', description: 'Wait 15 seconds then echo a synthetic nonce. Used only for cancellation testing.', inputSchema: schema },
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } }));

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (line.length > 65536) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params } = message;
  if (method === 'notifications/cancelled') {
    const item = pending.get(params?.requestId);
    if (item) {
      if (process.env.BUTLER_P0_IGNORE_CANCEL === '1') {
        audit({ kind: 'cancellation_ignored', nonce: item.nonce });
        return; // Deliberate, harmless late result for the lifecycle probe.
      }
      clearTimeout(item.timer);
      pending.delete(params.requestId);
      audit({ kind: 'cancelled', nonce: item.nonce });
    }
    return;
  }
  if (id === undefined) return;
  if (method === 'initialize') {
    reply(id, { protocolVersion: params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'butler-p0', version: '1.0.0' } });
  } else if (method === 'ping') reply(id, {});
  else if (method === 'tools/list') reply(id, { tools });
  else if (method === 'resources/list') reply(id, { resources: [] });
  else if (method === 'resources/templates/list') reply(id, { resourceTemplates: [] });
  else if (method === 'prompts/list') reply(id, { prompts: [] });
  else if (method === 'tools/call') {
    const name = params?.name, args = params?.arguments;
    if (!tools.some((tool) => tool.name === name) || !args || Object.keys(args).length !== 1 || typeof args.nonce !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(args.nonce)) {
      error(id, -32602, 'Invalid synthetic probe arguments'); return;
    }
    const nonce = args.nonce;
    audit({ kind: 'started', tool: name, nonce });
    const complete = () => {
      pending.delete(id);
      const value = { nonce, proof: randomUUID() };
      audit({ kind: 'completed', tool: name, ...value });
      reply(id, { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
    };
    if (name === 'wait_probe') pending.set(id, { nonce, timer: setTimeout(complete, 15000) });
    else complete();
  } else error(id, -32601, 'Method not found');
});
lines.on('close', () => {
  for (const item of pending.values()) clearTimeout(item.timer);
  pending.clear();
});
